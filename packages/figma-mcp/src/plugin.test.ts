import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { writeFigmaPlugin } from "./plugin.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-figma-plugin-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the Figma plugin's folder", () => {
  it("is written for this server's port with a token that stays, and as Figma runs it", () => {
    const token = writeFigmaPlugin(dir, { port: 4380, version: "1.2.3" });
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ name: "Linker-Edit", id: "linker-edit", main: "code.js", ui: "ui.html", editorType: ["figma"], documentAccess: "dynamic-page" });
    expect(manifest.networkAccess).toMatchObject({ allowedDomains: ["ws://localhost:4380"], devAllowedDomains: ["ws://localhost:4380"] });

    // Figma runs code.js as a script: no types, imports or exports may be left.
    const code = fs.readFileSync(path.join(dir, "code.js"), "utf8");
    expect(() => new vm.Script(code)).not.toThrow();
    expect(code).toContain("figma.showUI(__html__, { visible: false })");
    const ui = fs.readFileSync(path.join(dir, "ui.html"), "utf8");
    expect(ui).toContain(`"ws://localhost:" + 4380 + "/figma?token=" + "${token}"`);
    expect(ui).toContain('const VERSION = "1.2.3"');
    expect(ui).not.toMatch(/__(PORT|TOKEN|VERSION|NAME)__/);

    const written = fs.statSync(path.join(dir, "code.js")).mtimeMs;
    expect(writeFigmaPlugin(dir, { port: 4381, version: "1.2.3" })).toBe(token);
    expect(fs.readFileSync(path.join(dir, "ui.html"), "utf8")).toContain(`"ws://localhost:" + 4381 + "/figma?token=" + "${token}"`);
    expect(fs.statSync(path.join(dir, "code.js")).mtimeMs).toBe(written);
  });
});
