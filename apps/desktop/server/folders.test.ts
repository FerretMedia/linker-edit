import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("refuses relative paths and says when a folder is missing or a file", async () => {
    await expect(browseFolders("Promo", root)).rejects.toThrow(/Start the path/);
    await expect(browseFolders(path.join(root, "missing"))).rejects.toThrow(/There's no folder/);
    await expect(browseFolders(path.join(root, "notes.txt"))).rejects.toThrow(/is a file/);
  });
});

describe("browseFolders with sleeping folders", () => {
  const home = path.join(root, "Clip 9", "home");
  const names = ["Asleep 1", "Asleep 2", "Asleep 3", "Asleep 4", "Asleep 5", "Promo", "Stock"];
  for (const name of names) fs.mkdirSync(path.join(home, name), { recursive: true });
  for (const name of ["Asleep 1", "Promo"]) fs.writeFileSync(path.join(home, name, "linker-edit.json"), "{}");
  /** Resolves the calls that hang now, on folders that sleep. */
  let hanging: (() => void)[] = [];
  let sleeping: string;
  let reading = 0;

  beforeEach(() => {
    sleeping = "Asleep";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const name of ["stat", "readdir", "access"] as const) {
      const real = fs.promises[name] as (...args: unknown[]) => Promise<never>;
      vi.spyOn(fs.promises, name).mockImplementation(async (...args: unknown[]) => {
        if (String(args[0]).includes(sleeping)) await new Promise<void>((resolve) => hanging.push(resolve));
        reading += 1;
        return real(...args).finally(() => (reading -= 1));
      });
    }
  });
  afterEach(async () => {
    sleeping = "nothing sleeps";
    await wake();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function wake() {
    for (const resolve of hanging.splice(0)) resolve();
    await answered();
  }
  /** Until this disk has answered everything, with no time passing for the picker. */
  async function answered() {
    for (let quiet = 0; quiet < 5; quiet = reading ? 0 : quiet + 1) await setImmediate();
  }
  /** What a listing says once the picker's patience is over, or "waiting". */
  async function inTime(listing: Promise<unknown>) {
    await answered();
    await vi.advanceTimersByTimeAsync(1000);
    return Promise.race([listing, answered().then(() => "waiting")]);
  }

  it("shows one that doesn't answer unmarked, and still marks the projects after it", async () => {
    sleeping = "Asleep 1";
    expect(await inTime(browseFolders(home))).toMatchObject({ entries: names.map((name) => ({ name, isProject: name === "Promo" })) });
  });

  it.skipIf(process.platform === "win32")("keeps a link to a place that doesn't answer", async () => {
    const links = path.join(home, "Stock");
    fs.symlinkSync(path.join(home, "Asleep 1"), path.join(links, "Asleep link"));
    fs.symlinkSync(path.join(root, "notes.txt"), path.join(links, "File link"));
    expect(await inTime(browseFolders(links))).toMatchObject({ entries: [{ name: "Asleep link", isProject: false }], files: [] });
  });

  it("leaves workers free however often it's opened, and opens other folders meanwhile", async () => {
    for (let i = 0; i < 3; i += 1) expect(await inTime(Promise.all([browseFolders(home), browseFolders(home)]))).not.toBe("waiting");
    expect(hanging).toHaveLength(2);
    expect(await inTime(browseFolders(path.join(home, "Promo")))).toMatchObject({ isProject: true });

    // Opened itself, a sleeping folder waits for its answer, and typing on inside it asks nothing more.
    const opened = browseFolders(path.join(home, "Asleep 1"));
    const inside = browseFolders(path.join(home, "Asleep 1", "Footage")).catch(() => "gone");
    expect(await inTime(Promise.race([opened, inside]))).toBe("waiting");
    expect(hanging).toHaveLength(2);
    expect(await inTime(browseFolders(root))).toMatchObject({ isProject: true });

    sleeping = "nothing sleeps";
    await wake();
    expect(await opened).toMatchObject({ isProject: true });
    expect(await inside).toBe("gone");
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
