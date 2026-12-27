import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createHistory, writeAction } from "./history.ts";
import type { RawSnapshot, RawTimeline } from "./model.ts";

const item = (id: string, start: number, properties: Record<string, unknown> = {}) => ({
  id,
  name: `clip ${id}`,
  start,
  end: start + 48,
  source_start: 0,
  source_end: 48,
  media: { id: `m-${id}`, name: `${id}.mov`, path: `D:\\footage\\${id}.mov` },
  enabled: true,
  properties: { ZoomX: 1, Opacity: 100, ...properties },
});

const rawTimeline = (id: string, name: string, items: ReturnType<typeof item>[]): RawTimeline => ({
  id,
  name,
  frame_rate: "24",
  width: "1920",
  height: "1080",
  start_frame: 86400,
  end_frame: 86400 + items.length * 48,
  start_timecode: "01:00:00:00",
  video: [{ index: 1, name: "Video 1", items }],
  audio: [{ index: 1, name: "Audio 1", items: [] }],
  markers: [],
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-history-"));
  let snapshot: RawSnapshot = { project: "Doc: Final?", current_timeline: null, timelines: [] };
  const history = createHistory({ dir, readSnapshot: async () => snapshot });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  return {
    dir,
    history,
    git,
    show: (timelines: RawTimeline[]) => (snapshot = { ...snapshot, timelines }),
    read: (file: string) => fs.readFileSync(path.join(dir, "resolve", "Doc_ Final_", file), "utf8"),
  };
}

describe("edit history", () => {
  it("commits a snapshot only when Resolve changed, attributing agent turns to the agent", async () => {
    const { history, git, show, read, dir } = setup();
    show([rawTimeline("t1", "Interview", [item("a", 86400), item("b", 86448, { ZoomX: 1.5 })])]);

    expect(await history.record()).toMatchObject({ changes: ['"Interview": new timeline, 2 clips, 0:04'] });
    expect(await history.record()).toBeNull();
    expect(read("Interview/cuts.json")).toBe(
      [
        '{ "items": [',
        '  {"track":1,"id":"a","name":"clip a","start":86400,"end":86448,"source_start":0,"source_end":48,"media":"m-a"},',
        '  {"track":1,"id":"b","name":"clip b","start":86448,"end":86496,"source_start":0,"source_end":48,"media":"m-b","properties":{"ZoomX":1.5}}',
        "] }",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(read("media.json")).media).toHaveLength(2);

    show([
      rawTimeline("t1", "Interview", [item("a", 86400), item("b", 86448, { ZoomX: 1.5 })]),
      rawTimeline("t2", "AI - Tight", [item("b", 86400)]),
    ]);
    const saved = await history.record({
      provider: "claude",
      prompt: "Make a tighter cut\nwith only clip b",
      actions: ['timeline.create_empty {"name":"AI - Tight"}'],
      summary: "Built AI - Tight with clip b.",
      thread: "thread-1",
    });
    expect(saved).toMatchObject({ changes: ['"AI - Tight": new timeline, 1 clip, 0:02'] });
    expect(git("log", "-1", "--format=%an%n%B")).toBe(
      [
        "Claude",
        "Make a tighter cut with only clip b",
        "",
        "Prompt: Make a tighter cut",
        "with only clip b",
        "",
        "Resolve actions:",
        '- timeline.create_empty {"name":"AI - Tight"}',
        "",
        "Changes:",
        '- "AI - Tight": new timeline, 1 clip, 0:02',
        "",
        "Agent summary:",
        "Built AI - Tight with clip b.",
        "",
        "Thread: thread-1",
        "",
        "",
      ].join("\n"),
    );

    const tightSave = (await history.log(1))[0]!.commit;

    show([rawTimeline("t1", "Interview", [item("a", 86400), item("b", 86448, { ZoomX: 1.5 })])]);
    expect(await history.record()).toMatchObject({ changes: ['"AI - Tight": timeline removed'] });
    // A removed timeline still plays from the save that had it; the live one comes from Resolve.
    expect(await history.timeline("t2", tightSave)).toMatchObject({
      name: "AI - Tight",
      commit: tightSave,
      duration: 2,
      video: [{ name: "clip b", start: 0, end: 2, media: "m-b" }],
    });
    expect(await history.timeline("t2", "--output=x")).toBeNull();
    expect(await history.timeline("t2", null)).toBeNull();
    expect(await history.timeline(null, null)).toBeNull();
    expect(await history.timeline("t1", null)).toMatchObject({ commit: null, video: [{ name: "clip a" }, { name: "clip b", look: { ZoomX: 1.5 } }] });
    expect(history.mediaFile("m-a")).toBeNull();
    expect(fs.existsSync(path.join(dir, "resolve", "Doc_ Final_", "AI_Tight"))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");

    expect((await history.recentContext()).replace(/ \d{4}-\d\d-\d\d \d\d:\d\d /g, " DATE ")).toMatch(
      new RegExp(
        [
          String.raw`^\w+ DATE .+: Changes made in Resolve`,
          '  - "AI - Tight": timeline removed',
          String.raw`\w+ DATE Claude: Make a tighter cut with only clip b`,
          '  - "AI - Tight": new timeline, 1 clip, 0:02',
          String.raw`\w+ DATE .+: Changes made in Resolve`,
          '  - "Interview": new timeline, 2 clips, 0:04$',
        ].join("\n"),
      ),
    );
    expect(await history.log()).toMatchObject([
      { agent: null, subject: "Changes made in Resolve", prompt: null, thread: null, actions: [], changes: ['"AI - Tight": timeline removed'], timelines: [] },
      {
        author: "Claude",
        agent: "claude",
        subject: "Make a tighter cut with only clip b",
        prompt: "Make a tighter cut\nwith only clip b",
        actions: ['timeline.create_empty {"name":"AI - Tight"}'],
        changes: ['"AI - Tight": new timeline, 1 clip, 0:02'],
        thread: "thread-1",
        timelines: [{ name: "AI - Tight", state: "new", tiles: [{ kind: "clip", name: "clip b", media: "m-b", image: false, change: null }] }],
        date: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/),
      },
      { agent: null, changes: ['"Interview": new timeline, 2 clips, 0:04'], timelines: [{ name: "Interview", state: "new" }] },
    ]);
  });

  it("refuses to save another Resolve project into this history, and commits the project file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-history-"));
    const snapshot: RawSnapshot = {
      project: "Promo",
      project_id: "p-2",
      current_timeline: null,
      timelines: [rawTimeline("t1", "Cut", [item("a", 86400)])],
    };
    const history = createHistory({
      dir,
      readSnapshot: async () => snapshot,
      checkProject: (open) => (open.id === "p-1" ? null : `Resolve has "${open.name}" open.`),
    });
    // The project's own file is saved once with a save, as the turn's agent, also when Resolve's side is refused.
    fs.writeFileSync(path.join(dir, "PROJECT.md"), "# Promo\n");
    fs.writeFileSync(path.join(dir, "SCRIPT.md"), "One.\n");
    await expect(history.record({ provider: "claude", prompt: "Log the footage", actions: [], summary: "" })).rejects.toThrow('Resolve has "Promo" open.');
    await expect(history.record()).rejects.toThrow('Resolve has "Promo" open.');
    expect(fs.existsSync(path.join(dir, "resolve"))).toBe(false);

    fs.writeFileSync(path.join(dir, "linker-edit.json"), "{}\n");
    await history.commitProjectFile("Link to Resolve project Doc");
    await history.commitProjectFile("Link to Resolve project Doc");
    expect(execFileSync("git", ["log", "--format=%an: %s"], { cwd: dir, encoding: "utf8" })).toMatch(
      /^.+: Link to Resolve project Doc\nClaude: Update PROJECT\.md: Log the footage\n(?!Claude).+: Update SCRIPT\.md\n$/,
    );
  });

  it("keeps one history when the project is renamed in Resolve", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-history-"));
    let snapshot: RawSnapshot = {
      project: "Promo",
      project_id: "p-1",
      current_timeline: null,
      timelines: [rawTimeline("t1", "Cut", [item("a", 86400)])],
    };
    const history = createHistory({ dir, readSnapshot: async () => snapshot });
    await history.record();
    snapshot = { ...snapshot, project: "Promo v2" };
    expect(await history.record()).toMatchObject({ changes: ['Resolve project renamed from "Promo" to "Promo v2"'] });
    expect(fs.readdirSync(path.join(dir, "resolve"))).toEqual(["Promo v2"]);
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).toBe("");
    // The timeline itself didn't change, so the history of its cuts goes on.
    expect(execFileSync("git", ["log", "--format=%s", "--follow", "--", "resolve/Promo v2/Cut/cuts.json"], { cwd: dir, encoding: "utf8" }).trim().split("\n")).toHaveLength(2);
    expect(await history.record()).toBeNull();
  });

  it("lists saves it listed before as a new start would, after new saves, a relinked file and a rewritten history", async () => {
    const { dir, history, git, show } = setup();
    const matchesNewStart = async () => {
      const log = await history.log();
      expect(log).toEqual(await createHistory({ dir, readSnapshot: () => Promise.reject(new Error("Not asked for.")) }).log());
      return log.map(({ timelines }) => timelines.map(({ state, tiles }) => `${state}: ${tiles.map((tile) => (tile.kind === "clip" ? `${tile.name} ${tile.change} ${tile.image}` : "")).join(", ")}`));
    };
    const [a, b] = [item("a", 86400), item("b", 86448)];
    show([rawTimeline("t1", "Cut", [a])]);
    await history.record();
    show([rawTimeline("t1", "Cut", [a, b])]);
    await history.record();
    // One of the last save's files can't be read, as while another program still copies the folder in.
    const blob = path.join(dir, ".git", "objects", git("rev-parse", "HEAD:resolve/Doc_ Final_/Cut/cuts.json").trim().replace(/^../, "$&/"));
    fs.renameSync(blob, `${blob}.away`);
    expect(await matchesNewStart()).toEqual([["changed: clip a removed false"], ["new: clip a null false"]]);
    fs.renameSync(`${blob}.away`, blob);
    expect(await matchesNewStart()).toEqual([["changed: clip a null false, clip b added false"], ["new: clip a null false"]]);
    // A listed save isn't read again.
    fs.renameSync(blob, `${blob}.away`);
    expect((await history.log())[0]).toMatchObject({ timelines: [{ tiles: [{ name: "clip a" }, { name: "clip b", change: "added" }] }] });
    fs.renameSync(`${blob}.away`, blob);

    show([rawTimeline("t1", "Cut", [{ ...a, media: { ...a.media, path: "D:\\footage\\a.png" } }, b])]);
    await history.record();
    expect(await matchesNewStart()).toEqual([[], ["changed: clip a null true, clip b added false"], ["new: clip a null true"]]);

    git("reset", "-q", "--hard", "HEAD~2");
    show([rawTimeline("t1", "Cut", [a, { ...b, name: "clip c" }])]);
    await history.record();
    expect(await matchesNewStart()).toEqual([["changed: clip a null false, clip c added false"], ["new: clip a null false"]]);
  });

  it("saves nothing for a project without timelines", async () => {
    const { history } = setup();
    expect(await history.record()).toBeNull();
    expect(await history.recentContext()).toBe("");
  });
});

describe("writeAction", () => {
  it.each([
    ["mcp__linker__create_timeline", { name: "Cut" }, 'create_timeline {"name":"Cut"}'],
    ["mcp__linker__set_text", { name: "Thumbnail", layer: "title", color: "#ff0000" }, 'set_text {"name":"Thumbnail","layer":"title","color":"#ff0000"}'],
    ["mcp__linker__render", { name: "Thumbnail" }, 'render {"name":"Thumbnail"}'],
    ["mcp__linker__graphic_layers", { name: "Thumbnail" }, null],
    ["mcp__linker__add_markers", {}, "add_markers"],
    ["mcp__linker__get_timeline", { timeline: "AI - Cut" }, null],
    ["mcp__linker__set_current_timeline", { timeline: "AI - Cut" }, null],
    ["mcp__linker__transcribe", { files: ["a.mov"] }, null],
    ["mcp__resolve__run_script", { script: "x = 1" }, 'run_script {"script":"x = 1"}'],
    ["mcp__resolve__search_scripting_api", { pattern: "Marker" }, null],
    ["Write", { file_path: "notes.md" }, null],
    [undefined, {}, null],
  ])("%s %j → %s", (tool, input, expected) => {
    expect(writeAction(tool, input)).toBe(expected);
  });
});
