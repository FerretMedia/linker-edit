import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { fileProjectStore, NEW_THREAD_SIDEBAR, type SavedThread } from "./store.ts";

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-projects-"));
  const root = path.join(home, "projects");
  const legacyDir = path.join(home, "workspace");
  const errors: unknown[] = [];
  const open = () => fileProjectStore({ root, legacyDir, onError: (error) => errors.push(error) });
  return { home, root, legacyDir, errors, open };
}

const thread = (fields: Partial<SavedThread> = {}): SavedThread => ({
  ...NEW_THREAD_SIDEBAR,
  id: "t1",
  title: "Cut the silences",
  provider: "codex",
  resumeId: "thread-1",
  items: [{ id: "1", kind: "user", text: "Cut the silences" }],
  context: null,
  createdAt: "2026-11-09T10:00:00.000Z",
  updatedAt: "2026-11-09T10:00:00.000Z",
  archivedAt: null,
  ...fields,
});

/** As load() finds it: the chat is still in its file. */
const listed = (fields: Partial<SavedThread> = {}) => ({ ...thread(fields), items: null });

describe("fileProjectStore", () => {
  it("makes the old workspace the first project, in place, with its chat as the first thread", () => {
    const { legacyDir, root, open } = setup();
    fs.mkdirSync(path.join(legacyDir, ".linker-edit"), { recursive: true });
    const chat = { provider: "claude", resumeId: "abc", items: [{ id: "1", kind: "user", text: "Rough cut\nof the interview" }], context: null };
    fs.writeFileSync(path.join(legacyDir, ".linker-edit", "chat.json"), JSON.stringify({ version: 1, chat }));

    const [first, ...rest] = open().load();
    expect(rest).toEqual([]);
    expect(first!.project).toMatchObject({ dir: legacyDir, name: null, link: null, local: {} });
    expect(first!.threads).toMatchObject([{ title: "Rough cut", provider: "claude", resumeId: "abc", archivedAt: null }]);
    expect(fs.existsSync(path.join(legacyDir, ".linker-edit", "chat.json"))).toBe(false);
    expect(fs.readFileSync(path.join(legacyDir, ".linker-edit", ".gitignore"), "utf8")).toBe("*\n");

    // The next start reads the registry and the migrated thread, and doesn't register the folder again.
    expect(open().load()).toMatchObject([{ project: { id: first!.project.id, dir: legacyDir }, threads: [{ resumeId: "abc" }] }]);
    expect(fs.existsSync(path.join(root, "projects.json"))).toBe(true);
  });

  it("creates a folder per project, in the root or a folder picked, keeping the link in linker-edit.json and this machine's side out of it", () => {
    const { home, root, legacyDir, open } = setup();
    const store = open();
    expect(store.load()).toEqual([]);
    expect(fs.existsSync(legacyDir)).toBe(false);
    const picked = path.join(home, "Clients");
    fs.mkdirSync(picked);
    const link = { kind: "cloud" as const, name: 'Client: "X"', projectId: null };
    const a = store.create({ name: null, kind: "video", link, local: { folder: ["Clients"] } });
    const b = store.create({ name: null, kind: "video", link, local: {} });
    const c = store.create({ name: null, kind: "video", link, local: {} }, picked);
    const d = store.create({ name: null, kind: "video", link, local: {} }, picked);
    expect([a.dir, b.dir, c.dir, d.dir]).toEqual([path.join(root, "Client X"), path.join(root, "Client X 2"), path.join(picked, "Client X"), path.join(picked, "Client X 2")]);
    expect(JSON.parse(fs.readFileSync(path.join(a.dir, "linker-edit.json"), "utf8"))).toEqual({ version: 1, name: null, kind: "video", resolve: link });

    store.saveThread(a, thread());
    store.saveThread(a, thread({ id: "t2", archivedAt: "2026-11-09T11:00:00.000Z" }));
    store.deleteThread(a, "t2");
    store.saveThread(c, thread());
    store.removeProject(b.id);
    store.removeProject(d.id);

    const loaded = open().load();
    expect(loaded).toEqual([
      { project: a, threads: [listed()] },
      { project: c, threads: [listed()] },
    ]);
    expect([b.dir, d.dir].filter((dir) => fs.existsSync(path.join(dir, "linker-edit.json")))).toEqual([b.dir, d.dir]);
  });

  it("adopts a cloned project folder with its link, and only once", () => {
    const { home, open } = setup();
    const store = open();
    const clone = path.join(home, "clone");
    fs.mkdirSync(clone);
    expect(() => store.adopt(clone)).toThrow("has no linker-edit.json");
    const link = { kind: "cloud", name: "Client X", projectId: "cx" };
    fs.writeFileSync(path.join(clone, "linker-edit.json"), JSON.stringify({ version: 1, name: "Client X edit", resolve: link }));

    expect(store.adopt(clone)).toMatchObject({ project: { dir: clone, name: "Client X edit", link, local: {} }, threads: [] });
    expect(() => store.adopt(clone)).toThrow("already a project");
  });

  it("keeps the project's workspace or series in linker-edit.json, and loads older files without one", () => {
    const { home, open } = setup();
    const store = open();
    const old = path.join(home, "old");
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, "linker-edit.json"), JSON.stringify({ version: 1, name: "Old", resolve: null }));
    const { project } = store.adopt(old);
    expect(project).toMatchObject({ name: "Old", link: null });
    expect(project.collection).toBeUndefined();

    store.saveProject({ ...project, collection: { id: "c1", name: "Podcast" } });
    expect(JSON.parse(fs.readFileSync(path.join(old, "linker-edit.json"), "utf8"))).toEqual({
      version: 1,
      name: "Old",
      kind: "video",
      resolve: null,
      collection: { id: "c1", name: "Podcast" },
    });
    expect(open().load().find((entry) => entry.project.dir === old)?.project.collection).toEqual({ id: "c1", name: "Podcast" });

    // Out of it again, the file is as it was.
    store.saveProject({ ...project, collection: null });
    expect(JSON.parse(fs.readFileSync(path.join(old, "linker-edit.json"), "utf8"))).toEqual({ version: 1, name: "Old", kind: "video", resolve: null });
  });

  it("knows a brand's setup project from its linker-edit.json, and keeps it one when saved", () => {
    const { home, open } = setup();
    const store = open();
    const adopt = (name: string, fields: object) => {
      const dir = path.join(home, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify({ version: 1, name, resolve: null, ...fields }));
      return store.adopt(dir).project;
    };
    const brand = adopt("Ferret setup", { collection: { id: "c1", name: "Ferret" }, setup: true });
    const episode = adopt("Episode 12", {});
    expect(brand.kind).toBe("setup");
    expect(episode.kind).toBe("video");

    store.saveProject({ ...brand, pinned: true });
    // An older Linker-Edit reads only setup.
    expect(JSON.parse(fs.readFileSync(path.join(brand.dir, "linker-edit.json"), "utf8"))).toMatchObject({ kind: "setup", setup: true });
    expect(open().load().find((entry) => entry.project.dir === brand.dir)?.project.kind).toBe("setup");
  });

  it("writes a graphic project as version 2, and ignores a project file of a version it doesn't know", () => {
    const { open } = setup();
    const graphic = open().create({ name: "Thumbnail", kind: "graphic", link: null, local: {} });
    const file = path.join(graphic.dir, "linker-edit.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ version: 2, name: "Thumbnail", kind: "graphic", resolve: null });
    expect(open().load()[0]!.project).toEqual(graphic);
    // A graphic design keeps its Figma file there too, for a teammate's copy.
    const figma = { file: "f1", name: "Channel art", key: null };
    const design = open().create({ name: "Banner", kind: "design", link: null, local: {}, figma });
    expect(JSON.parse(fs.readFileSync(path.join(design.dir, "linker-edit.json"), "utf8"))).toEqual({ version: 2, name: "Banner", kind: "design", resolve: null, figma });
    expect(open().load()[1]!.project).toEqual(design);

    // What a Linker-Edit from before graphics does with version 2, which it doesn't know: the file reads as nothing.
    fs.writeFileSync(file, JSON.stringify({ version: 3, name: "Thumbnail", kind: "graphic", resolve: null }));
    expect(open().load()[0]!.project).toMatchObject({ name: null, kind: "video", link: null });
  });

  it("keeps a project's Drive folder in linker-edit.json, and whether this computer mirrors it and its Resolve copy's id in local.json", () => {
    const { home, open } = setup();
    const store = open();
    const drive = { folderId: "f1", accountId: "a1" };
    const link = { kind: "local" as const, name: "Launch", projectId: "rig-id" };
    const project = store.create({ name: "Launch", kind: "video", link, local: { folder: ["Clients"] } });
    store.saveProject({ ...project, drive, mirrored: true });

    expect(JSON.parse(fs.readFileSync(path.join(project.dir, "linker-edit.json"), "utf8"))).toMatchObject({ drive, resolve: { ...link, projectId: null } });
    expect(JSON.parse(fs.readFileSync(path.join(project.dir, ".linker-edit", "local.json"), "utf8"))).toEqual({ folder: ["Clients"], projectId: "rig-id", mirror: { state: "mirrored" } });
    expect(open().load()[0]?.project).toMatchObject({ drive, mirrored: true, link, local: { folder: ["Clients"] } });

    // Another computer's linker-edit.json, synced down, is what reload reads. Resolve gave that computer's copy its own id.
    fs.writeFileSync(path.join(project.dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Launch v2", resolve: { ...link, projectId: "laptop-id" }, drive }));
    expect(store.reload(project)).toMatchObject({ name: "Launch v2", drive, mirrored: true, link });

    // A computer that mirrors it from Drive finds its own copy by name.
    const copy = path.join(home, "copy");
    fs.mkdirSync(copy);
    fs.copyFileSync(path.join(project.dir, "linker-edit.json"), path.join(copy, "linker-edit.json"));
    expect(store.adopt(copy, { mirrored: true }).project.link).toEqual({ ...link, projectId: null });
  });

  it("rebuilds a damaged project list from the project folders, keeping the damaged file", () => {
    const { root, open, errors } = setup();
    const store = open();
    const a = store.create({ name: "Doc", kind: "video", link: null, local: {} });
    store.saveThread(a, thread());
    fs.writeFileSync(path.join(root, "projects.json"), '{"version": 1, "proj');

    const loaded = open().load();
    expect(loaded.map(({ project }) => project.dir)).toEqual([a.dir]);
    expect(loaded[0]!.threads).toEqual([listed()]);
    expect(fs.readdirSync(root).filter((name) => name.startsWith("projects.json.bad-"))).toHaveLength(1);
    expect(String(errors[0])).toMatch(/rebuilt from the folders/);
    // The rebuilt list is a good one: the next start reads it as it is.
    expect(open().load().map(({ project }) => project.id)).toEqual(loaded.map(({ project }) => project.id));
  });

  it("skips a damaged thread file and says so", () => {
    const { open, errors } = setup();
    const store = open();
    const project = store.create({ name: "Doc", kind: "video", link: null, local: {} });
    store.saveThread(project, thread());
    fs.writeFileSync(path.join(project.dir, ".linker-edit", "threads", "t2.json"), '{"version": 1, "thread": {');
    expect(open().load()[0]!.threads).toEqual([listed()]);
    expect(errors).toHaveLength(1);
  });
  it("keeps the sidebar fields: a thread's pin, settle, snooze and read times, a project's icon, pin and archive", () => {
    const { root, open } = setup();
    const store = open();
    const project = store.create({ name: "Promo", kind: "video", link: null, local: {} });
    const sidebar = {
      pinnedAt: "2026-11-10T09:00:00.000Z",
      settledAt: "2026-11-11T09:00:00.000Z",
      unsettledAt: null,
      snoozedUntil: "2026-11-12T09:00:00.000Z",
      snoozedAt: "2026-11-11T08:00:00.000Z",
      lastReadAt: "2026-11-11T07:00:00.000Z",
      lastSentAt: "2026-11-11T06:00:00.000Z",
      turnEndedAt: "2026-11-11T06:30:00.000Z",
    };
    store.saveThread(project, thread(sidebar));
    const icon = { kind: "emoji" as const, emoji: "🎬" };
    store.saveProject({ ...project, icon, pinned: true, archived: true });

    const loaded = open().load()[0]!;
    expect(loaded.threads).toEqual([listed(sidebar)]);
    expect(loaded.project).toMatchObject({ icon, pinned: true, archived: true });
    // The icon goes with the project; the pin and archive are this machine's.
    expect(JSON.parse(fs.readFileSync(path.join(project.dir, "linker-edit.json"), "utf8"))).toMatchObject({ icon });
    expect(JSON.parse(fs.readFileSync(path.join(root, "projects.json"), "utf8")).projects[0]).toMatchObject({ pinned: true, archived: true });
  });

  it("loads files from before the sidebar fields with them empty, and ignores a malformed icon", () => {
    const { open } = setup();
    const store = open();
    const project = store.create({ name: "Old", kind: "video", link: null, local: {} });
    const old = { id: "t1", title: "Old thread", provider: "claude", resumeId: null, items: [], context: null, createdAt: "2026-11-01T10:00:00.000Z", updatedAt: "2026-11-01T10:00:00.000Z", archivedAt: null };
    fs.mkdirSync(path.join(project.dir, ".linker-edit", "threads"), { recursive: true });
    fs.writeFileSync(path.join(project.dir, ".linker-edit", "threads", "t1.json"), JSON.stringify({ version: 1, thread: { ...old, pinnedAt: "not a date" } }));
    fs.writeFileSync(path.join(project.dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Old", resolve: null, icon: { kind: "lucide", name: "rocket", color: "plaid" } }));

    const loaded = open().load()[0]!;
    expect(loaded.threads).toEqual([{ ...old, ...NEW_THREAD_SIDEBAR }]);
    expect(loaded.project).toMatchObject({ name: "Old", icon: null, pinned: false, archived: false });
  });
});

describe("a chat left in its file", () => {
  // Far over what load reads of a file; its text looks like the marks load looks for.
  const said = (text: string) => ({ id: text, kind: "user" as const, text: `${text} ✂️\n    ],\n    "context": null` });
  const items = Array.from({ length: 200 }, (_, i) => said(`message ${i}`));

  function saved(fields: Partial<SavedThread> = {}) {
    const { open, errors } = setup();
    const store = open();
    const project = store.create({ name: "Doc", kind: "video", link: null, local: {} });
    store.saveThread(project, thread({ items, ...fields }));
    const dir = path.join(project.dir, ".linker-edit", "threads");
    const file = path.join(dir, "t1.json");
    return { open, errors, store, project, dir, file, text: () => fs.readFileSync(file, "utf8"), threads: () => open().load()[0]!.threads };
  }

  it("lists the thread whole but for its chat, however the file is laid out", () => {
    const queue = [{ id: "q", text: "x".repeat(10_000) }];
    for (const fields of [{}, { title: "é✂️".repeat(3000) }, { queue }]) {
      const { store, project, file, text, threads, errors } = saved(fields);
      expect(threads()).toEqual([listed(fields)]);
      expect(store.readItems(project, "t1")).toEqual(items);
      fs.writeFileSync(file, JSON.stringify(JSON.parse(text())));
      expect(threads()).toEqual([listed(fields)]);
      expect(errors).toEqual([]);
    }
  });

  it("isn't read at the start, and a damaged one is never written over", () => {
    const { store, project, file, text, threads, errors } = saved();
    const damaged = text().replace("message 100", "message \0\n");
    fs.writeFileSync(file, damaged);
    // Were load to parse the chat, the thread would be skipped.
    expect(threads()).toEqual([listed()]);
    expect(() => store.readItems(project, "t1")).toThrow(/can't be read from .*t1\.json/);
    expect(store.saveThread(project, listed({ title: "Renamed" }))).toBe(false);
    expect(text()).toBe(damaged);
    expect(errors).toHaveLength(1);
  });

  it("isn't written over after a newer version took the file, or brought back once the file is gone", () => {
    const { store, project, file, text, threads } = saved();
    const newer = text().replace('"version": 1', '"version": 2');
    fs.writeFileSync(file, newer);
    expect(threads()).toEqual([]);
    expect(store.saveThread(project, listed())).toBe(false);
    expect(text()).toBe(newer);

    fs.rmSync(file);
    expect(() => store.readItems(project, "t1")).toThrow(/gone/);
    expect(store.saveThread(project, listed())).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("keeps what another Linker-Edit added to it when only the sidebar changes", () => {
    const { open, store, project, threads } = saved();
    const more = [...items, said("from the other one")];
    open().saveThread(project, thread({ items: more }));
    expect(store.saveThread(project, listed({ pinnedAt: "2026-11-10T09:00:00.000Z" }))).toBe(true);
    expect(store.readItems(project, "t1")).toEqual(more);
    expect(threads()).toEqual([listed({ pinnedAt: "2026-11-10T09:00:00.000Z" })]);
  });

  it("survives a save cut off midway, and skips a file cut short", () => {
    const { dir, file, text, threads, errors } = saved();
    fs.writeFileSync(`${file}.tmp`, text().slice(0, 9000));
    expect(threads()).toEqual([listed()]);
    fs.writeFileSync(path.join(dir, "t2.json"), text().slice(0, 9000));
    fs.writeFileSync(path.join(dir, "t3.json"), "");
    expect(threads()).toEqual([listed()]);
    expect(errors).toHaveLength(2);
  });

  it("comes along at the start when the file is a copy under another name", () => {
    const { dir, file, threads } = saved();
    fs.renameSync(file, path.join(dir, "t1 (copy).json"));
    expect(threads()).toEqual([thread({ items })]);
  });
});
