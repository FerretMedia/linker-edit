import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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

    const refused = await gimp.run("graphic_new", { name: "thumb", preset: "youtube_thumbnail" }, dir);
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining(GIMP_DOWNLOAD_URL) });
    expect(() => gimp.open(path.join(dir, "graphics", "thumb.xcf"))).toThrow(GIMP_DOWNLOAD_URL);
    expect(requests(log)).toEqual([]);

    installed = { state: "found", console: "gimp-console-3.exe", app: "gimp-3.exe", version: "3.2.8" };
    const made = await gimp.run("graphic_new", { name: "thumb", preset: "youtube_thumbnail" }, dir).finally(() => gimp.close());
    expect(made.isError, made.text).toBe(false);
    expect(gimp.status()).toEqual(installed);
    expect(requests(log).map((request) => request.op)).toEqual(["graphic_new"]);
  });
});
