import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { swapArgs, zipFor } from "./macUpdater.ts";

describe("zipFor", () => {
  // As in a release's latest-mac.yml, which lists both Macs' builds.
  const files = ["arm64.dmg", "arm64.zip", "x64.dmg", "x64.zip"].map((end) => ({ info: { url: `Linker-Edit-2026.12.08-mac-${end}` } }));

  it("picks the zip for this Mac's architecture", () => {
    expect(zipFor(files, "arm64")?.info.url).toBe("Linker-Edit-2026.12.08-mac-arm64.zip");
    expect(zipFor(files, "x64")?.info.url).toBe("Linker-Edit-2026.12.08-mac-x64.zip");
    expect(zipFor(files.slice(0, 2), "x64")).toBeUndefined();
  });
});

// The script runs with /bin/sh, which Windows doesn't have.
describe.skipIf(process.platform === "win32")("the install script", () => {
  let tmp = "";
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** An app whose executable, when run, leaves a file next to itself. */
  function makeApp(bundle: string, version: string) {
    fs.mkdirSync(path.join(bundle, "Contents", "MacOS"), { recursive: true });
    fs.writeFileSync(path.join(bundle, "Contents", "version"), version);
    fs.writeFileSync(path.join(bundle, "Contents", "MacOS", "Linker Edit"), '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n', { mode: 0o755 });
  }

  function install(app: string, update: string) {
    // A process that has already quit, like the app by the time the script moves it.
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    const result = spawnSync("/bin/sh", swapArgs({ pid: pid!, app, update, relaunch: true, executable: "Linker Edit" }), { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  }

  it("moves the update in and opens it, with spaces and quotes in the paths", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mac-swap-"));
    const folder = path.join(tmp, "My Apps");
    const app = path.join(folder, `Linker "Edit".app`);
    const update = path.join(tmp, "update cache", "Linker-Edit.app");
    makeApp(app, "old");
    makeApp(update, "new");
    install(app, update);
    expect(fs.readFileSync(path.join(app, "Contents", "version"), "utf8")).toBe("new");
    expect(fs.existsSync(path.join(app, "Contents", "MacOS", "ran"))).toBe(true);
    // The old app is gone, not left beside it.
    expect(fs.readdirSync(folder)).toEqual([`Linker "Edit".app`]);
    expect(fs.existsSync(update)).toBe(false);
  });

  it("puts the old app back when the update can't move in", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mac-swap-"));
    const app = path.join(tmp, "Applications", "Linker-Edit.app");
    makeApp(app, "old");
    install(app, path.join(tmp, "gone", "Linker-Edit.app"));
    expect(fs.readFileSync(path.join(app, "Contents", "version"), "utf8")).toBe("old");
    expect(fs.readdirSync(path.dirname(app))).toEqual(["Linker-Edit.app"]);
  });
});
