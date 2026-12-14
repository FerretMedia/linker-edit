import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findGimp, GIMP_DOWNLOAD_URL } from "./find.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-find-gimp-"));
  roots.push(root);
  return root;
}

function touch(...parts: string[]): string {
  const file = path.join(...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}

const version = (found: string | null) => async () => found;

describe("findGimp", () => {
  it("finds GIMP 3.2 in the user's programs on Windows", async () => {
    const local = folder();
    const consoleFile = touch(local, "Programs", "GIMP 3", "bin", "gimp-console-3.exe");
    const app = touch(local, "Programs", "GIMP 3", "bin", "gimp-3.exe");
    const status = await findGimp({ platform: "win32", env: { LOCALAPPDATA: local }, version: version("3.2.8") });
    expect(status).toEqual({ state: "found", console: consoleFile, app, version: "3.2.8" });
  });

  it("finds GIMP in Program Files when it isn't in the user's programs", async () => {
    const programs = folder();
    const consoleFile = touch(programs, "GIMP 3", "bin", "gimp-console.exe");
    const app = touch(programs, "GIMP 3", "bin", "gimp.exe");
    const status = await findGimp({ platform: "win32", env: { LOCALAPPDATA: folder(), ProgramFiles: programs }, version: version("3.4.0") });
    expect(status).toEqual({ state: "found", console: consoleFile, app, version: "3.4.0" });
  });

  it("says a GIMP older than 3.2 is too old", async () => {
    const local = folder();
    touch(local, "Programs", "GIMP 3", "bin", "gimp-console-3.exe");
    touch(local, "Programs", "GIMP 3", "bin", "gimp-3.exe");
    const status = await findGimp({ platform: "win32", env: { LOCALAPPDATA: local }, version: version("3.0.4") });
    expect(status).toEqual({ state: "not_installed", download: GIMP_DOWNLOAD_URL, tooOld: "3.0.4" });
  });

  it("isn't fooled by a gimp-console that doesn't run", async () => {
    const local = folder();
    touch(local, "Programs", "GIMP 3", "bin", "gimp-console-3.exe");
    touch(local, "Programs", "GIMP 3", "bin", "gimp-3.exe");
    const status = await findGimp({ platform: "win32", env: { LOCALAPPDATA: local }, version: version(null) });
    expect(status).toEqual({ state: "not_installed", download: GIMP_DOWNLOAD_URL });
  });

  it("finds GIMP.app in the user's Applications on macOS", async () => {
    const home = folder();
    const consoleFile = touch(home, "Applications", "GIMP.app", "Contents", "MacOS", "gimp-console");
    const app = touch(home, "Applications", "GIMP.app", "Contents", "MacOS", "gimp");
    const status = await findGimp({ platform: "darwin", env: {}, home, version: version("3.2.8") });
    expect(status).toEqual({ state: "found", console: consoleFile, app, version: "3.2.8" });
  });

  it("finds the distribution's GIMP on PATH on Linux", async () => {
    const elsewhere = folder();
    const bin = folder();
    const consoleFile = touch(bin, "gimp-console-3");
    const app = touch(bin, "gimp-3");
    const status = await findGimp({ platform: "linux", env: { PATH: [elsewhere, bin].join(path.delimiter) }, home: folder(), version: version("3.2.8") });
    expect(status).toEqual({ state: "found", console: consoleFile, app, version: "3.2.8" });
  });

  it("links to gimp.org when there is no GIMP", async () => {
    const empty = { LOCALAPPDATA: folder(), ProgramFiles: folder() };
    expect(await findGimp({ platform: "win32", env: empty, version: version("3.2.8") })).toEqual({ state: "not_installed", download: "https://www.gimp.org/downloads/" });
    expect(await findGimp({ platform: "linux", env: {}, home: folder(), version: version("3.2.8") })).toEqual({ state: "not_installed", download: GIMP_DOWNLOAD_URL });
  });
});
