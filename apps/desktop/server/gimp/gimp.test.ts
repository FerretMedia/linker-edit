import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GIMP_DOWNLOAD_URL, type FoundGimp } from "./find.ts";
import { createGimp } from "./gimp.ts";
import { fakeBridge, requests } from "./testing.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-gimp-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("GIMP for graphic projects", () => {
  it("refuses graphic tools until GIMP is installed, then finds it without a restart", async () => {
    let installed: FoundGimp = { state: "not_installed", download: GIMP_DOWNLOAD_URL };
    const log = path.join(dir, "requests.jsonl");
    const gimp = createGimp({ find: async () => installed, command: () => fakeBridge(log) });
    expect(gimp.status()).toEqual({ state: "checking" });
    expect(await gimp.check()).toEqual(installed);

    const refused = await gimp.run("graphic_new", { name: "thumb", preset: "youtube_thumbnail" }, { projectDir: dir, templates: [] });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining(GIMP_DOWNLOAD_URL) });
    expect(() => gimp.open(path.join(dir, "graphics", "thumb.xcf"))).toThrow(GIMP_DOWNLOAD_URL);
    expect(requests(log)).toEqual([]);

    installed = { state: "found", console: "gimp-console-3.exe", app: "gimp-3.exe", version: "3.2.8" };
    const made = await gimp.run("graphic_new", { name: "thumb", preset: "youtube_thumbnail" }, { projectDir: dir, templates: [] }).finally(() => gimp.close());
    expect(made.isError, made.text).toBe(false);
    expect(gimp.status()).toEqual(installed);
    expect(requests(log).map((request) => request.op)).toEqual(["graphic_new"]);
  });

  it("opens a graphic in the user's own GIMP, which isn't this server's child, so stopping the server leaves it open", async () => {
    // Node stands in for GIMP, and the "graphic" it opens is a script that says how it was started.
    const opened = path.join(dir, "opened.json");
    const graphic = path.join(dir, "graphic.cjs");
    fs.writeFileSync(graphic, `require("node:fs").writeFileSync(${JSON.stringify(opened)}, JSON.stringify({ argv: process.argv.slice(1), ppid: process.ppid }));`);
    const gimp = createGimp({ find: async () => ({ state: "found", console: "gimp-console-3.exe", app: process.execPath, version: "3.2.8" }) });
    await gimp.check();
    gimp.open(graphic);
    await vi.waitFor(() => expect(fs.existsSync(opened)).toBe(true), { timeout: 10_000 });
    const started = JSON.parse(fs.readFileSync(opened, "utf8")) as { argv: string[]; ppid: number };
    expect(started.argv).toEqual([graphic]);
    expect(started.ppid).not.toBe(process.pid);
  });
});
