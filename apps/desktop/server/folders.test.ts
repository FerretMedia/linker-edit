import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { browseFolders, expandHome, listRoots } from "./folders.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-folders-"));
for (const dir of ["Promo", "b-roll", ".git", "Clip 10", "Clip 9"]) fs.mkdirSync(path.join(root, dir));
fs.writeFileSync(path.join(root, "Promo", "linker-edit.json"), "{}");
fs.writeFileSync(path.join(root, "notes.txt"), "");
fs.writeFileSync(path.join(root, "Take 10.mov"), "");
fs.writeFileSync(path.join(root, "Take 9.mov"), "");
fs.writeFileSync(path.join(root, "desktop.ini"), "");
fs.writeFileSync(path.join(root, "linker-edit.json"), "{}");
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("browseFolders", () => {
  it("lists the files apart, sorted the same way, without the ones Windows leaves around", async () => {
    expect((await browseFolders(root)).files).toEqual(["linker-edit.json", "notes.txt", "Take 9.mov", "Take 10.mov"]);
  });

  it("lists folders, sorted the way people count, marking project folders", async () => {
    const listing = await browseFolders(root);
    expect(listing.dir).toBe(root + path.sep);
    expect(listing.isProject).toBe(true);
    // Dot-folders are sent too: the picker shows them once a dot is typed.
    expect(listing.entries).toEqual([
      { name: ".git", isProject: false },
      { name: "b-roll", isProject: false },
      { name: "Clip 9", isProject: false },
      { name: "Clip 10", isProject: false },
      { name: "Promo", isProject: true },
    ]);
    expect(listing.roots.length).toBeGreaterThan(0);
  });

  it("starts in the home folder for an empty path and expands ~", async () => {
    expect((await browseFolders("", root)).dir).toBe(root + path.sep);
    expect((await browseFolders(`~${path.sep}Promo`, root)).dir).toBe(path.join(root, "Promo") + path.sep);
    expect((await browseFolders("~", root)).home).toBe(root + path.sep);
  });

  it("lists a network folder that's slow to answer without waiting for it, and doesn't ask it again meanwhile", async () => {
    const stat = fs.promises.stat;
    const slow = path.join(root, "b-roll", "linker-edit.json");
    const spy = vi.spyOn(fs.promises, "stat").mockImplementation(((file: fs.PathLike) => (file === slow ? new Promise(() => {}) : stat(file))) as typeof stat);
    const asked = () => spy.mock.calls.filter(([file]) => file === slow).length;
    try {
      const [{ entries }] = await Promise.all([browseFolders(root), browseFolders(root)]);
      expect(asked()).toBe(1);
      expect(entries.find((entry) => entry.name === "b-roll")).toEqual({ name: "b-roll", isProject: false });
      expect(entries.find((entry) => entry.name === "Promo")).toEqual({ name: "Promo", isProject: true });
    } finally {
      spy.mockRestore();
    }
  }, 3_000);

  it("refuses relative paths and says when a folder is missing or a file", async () => {
    await expect(browseFolders("Promo", root)).rejects.toThrow(/Start the path/);
    await expect(browseFolders(path.join(root, "missing"))).rejects.toThrow(/There's no folder/);
    await expect(browseFolders(path.join(root, "notes.txt"))).rejects.toThrow(/is a file/);
  });
});

describe("expandHome", () => {
  it("expands only a leading ~", () => {
    expect(expandHome("~", "/home/me")).toBe("/home/me");
    expect(expandHome(" ~/Videos ", "/home/me")).toBe(path.join("/home/me", "Videos"));
    expect(expandHome("D:/~media", "/home/me")).toBe("D:/~media");
  });
});

describe("listRoots", () => {
  it("includes the drive or root this folder is on", async () => {
    const own = path.parse(root).root;
    expect((await listRoots()).map((entry) => entry.toUpperCase())).toContain(own.toUpperCase());
  });
});
