import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { backupTemplate, restoreTemplate, templateBackups } from "./backups.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-backups-"));
  dirs.push(dir);
  return dir;
}

const at = (time: string) => new Date(`2026-11-29T${time}.000Z`);

describe("a template's copies in its Edit template project", () => {
  it("are made when it changed since the newest, and put back after copying what they replace", () => {
    const projectDir = tempDir();
    const template = path.join(tempDir(), "Thumbnail.xcf");
    fs.writeFileSync(template, "white title");
    expect(templateBackups(projectDir, template)).toEqual([]);

    expect(backupTemplate(projectDir, template, at("10:00:00"))).toBe(path.join(projectDir, "backups", "Thumbnail 2026-11-29T10-00-00.000Z.xcf"));
    expect(backupTemplate(projectDir, template, at("10:05:00"))).toBeNull();
    fs.writeFileSync(template, "red title");
    backupTemplate(projectDir, template, at("10:10:00"));
    expect(templateBackups(projectDir, template)).toEqual([
      { name: "Thumbnail 2026-11-29T10-10-00.000Z.xcf", savedAt: "2026-11-29T10:10:00.000Z" },
      { name: "Thumbnail 2026-11-29T10-00-00.000Z.xcf", savedAt: "2026-11-29T10:00:00.000Z" },
    ]);

    fs.writeFileSync(template, "red title, smaller");
    restoreTemplate(projectDir, template, "Thumbnail 2026-11-29T10-00-00.000Z.xcf", at("10:15:00"));
    expect(fs.readFileSync(template, "utf8")).toBe("white title");
    // Putting back is undone the same way: what it replaced is the newest copy.
    const [newest] = templateBackups(projectDir, template);
    expect(fs.readFileSync(path.join(projectDir, "backups", newest!.name), "utf8")).toBe("red title, smaller");
    expect(() => restoreTemplate(projectDir, template, "../Thumbnail.xcf")).toThrow("There is no copy ../Thumbnail.xcf of this template.");
    expect(templateBackups(projectDir, path.join(tempDir(), "Story.xcf"))).toEqual([]);
  });
});
