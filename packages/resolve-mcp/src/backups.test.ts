// Backups, with the real scripts against the stand-in Resolve.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { backupProject, KEEP_BACKUPS } from "./backups.ts";
import { FAKE_RESOLVE_MODULE, hasPython, pythonConnection } from "./testing.ts";
const NOW = new Date(2026, 10, 12, 9, 30, 15);

function setup(extra: object = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resolve-mcp-backups-"));
  const file = path.join(dir, "state.json");
  const state = {
    project: {
      name: "Doc: final",
      id: "doc-id",
      current: "Edit",
      timelines: [
        { id: "t1", name: "Edit", video: [[]], audio: [] },
        { id: "t2", name: "AI - Edit tight", video: [[]], audio: [] },
        { id: "t3", name: "AI - Other", video: [[]], audio: [] },
      ],
    },
    media: { name: "Master", clips: [], folders: [] },
    ...extra,
  };
  fs.writeFileSync(file, JSON.stringify(state));
  const connection = pythonConnection(FAKE_RESOLVE_MODULE, { FAKE_RESOLVE: file });
  const calls = () =>
    fs.existsSync(`${file}.log`) ? fs.readFileSync(`${file}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown[]) : [];
  const workspace = path.join(dir, "workspace");
  fs.mkdirSync(workspace);
  return { connection, calls, workspace };
}

describe.skipIf(!hasPython)("backups", () => {
  it("saves and exports the open project into backups/, kept out of git", async () => {
    const { connection, calls, workspace } = setup();
    const file = await backupProject(connection, workspace, NOW);
    expect(file).toBe(path.join("backups", "Doc- final 2026-11-12 09-30-15.drp"));
    expect(fs.existsSync(path.join(workspace, file))).toBe(true);
    expect(fs.readFileSync(path.join(workspace, "backups", ".gitignore"), "utf8")).toBe("*\n");
    expect(calls()).toEqual([["SaveProject"], ["ExportProject", "Doc: final", "Doc- final 2026-11-12 09-30-15.drp", false]]);
  });

  it("finds the project in its Project Manager folder, wherever the Project Manager is", async () => {
    const library = { projects: ["Other"], folders: { Clients: { folders: { ASE: { projects: ["Doc: final"] } } } } };
    const { connection, workspace } = setup({ library });
    const file = await backupProject(connection, workspace, NOW);
    expect(fs.existsSync(path.join(workspace, file))).toBe(true);
  });

  it("fails when Resolve can't export", async () => {
    const { connection, workspace } = setup({ export_fails: true });
    await expect(backupProject(connection, workspace, NOW)).rejects.toThrow(/couldn't export "Doc: final"/);
  });

  it(`keeps the newest ${KEEP_BACKUPS}`, async () => {
    const { connection, workspace } = setup();
    const backups = path.join(workspace, "backups");
    fs.mkdirSync(backups);
    for (let i = 0; i < KEEP_BACKUPS + 2; i++) {
      const old = path.join(backups, `old ${i}.drp`);
      fs.writeFileSync(old, "drp");
      fs.utimesSync(old, new Date(2026, 0, 1, 0, i), new Date(2026, 0, 1, 0, i));
    }
    await backupProject(connection, workspace, NOW);
    const left = fs.readdirSync(backups).filter((name) => name.endsWith(".drp"));
    expect(left).toHaveLength(KEEP_BACKUPS);
    expect(left).toContain("Doc- final 2026-11-12 09-30-15.drp");
    expect(left).not.toContain("old 0.drp");
    expect(left).not.toContain("old 2.drp");
    expect(left).toContain("old 3.drp");
  });
});
