// Linker-Edit's Resolve scripts, run in this computer's Python against a stand-in Resolve
// (resolve-mcp's fixtures/DaVinciResolveScript.py), the way Resolve's run_script runs them.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ResolveError } from "@linker-edit/resolve-mcp/connection.ts";
import { FAKE_RESOLVE_MODULE, hasPython, PYTHON, pythonConnection, RESOLVE_IS_UP } from "@linker-edit/resolve-mcp/testing.ts";
import { APP_TOOLS, RESOLVE_TOOLS } from "@linker-edit/resolve-mcp/tools.ts";
import { readResolveSnapshot } from "../history/history.ts";
import { createResolveProjects } from "../resolveProjects.ts";
import type { TimelineStudy } from "../study/timeline.ts";
import { NODE_TOOLS, runResolveTool } from "./runTool.ts";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.resolve("@linker-edit/resolve-mcp/scripts/common.py")));

const clip = (start: number, end: number, id: string, media = "m1") => ({ id, name: `${media}.mov`, start, end, source_start: 100, source_end: 100 + end - start, media });

const STATE = {
  project: {
    name: "Doc",
    id: "doc-id",
    current: "Edit",
    timelines: [
      { id: "t1", name: "Edit", video: [[clip(90000, 90050, "i1"), clip(90050, 90100, "i2", "m2")]], audio: [[clip(90000, 90100, "i3")]] },
      { id: "t2", name: "AI - Cut", video: [[clip(90000, 90025, "i4")]], audio: [], markers: [{ frame: 10, color: "Blue", name: "", note: "", duration: 1 }] },
    ],
  },
  media: {
    name: "Master",
    clips: [{ id: "m1", name: "m1.mov", path: "D:/Footage/m1.mov", props: { FPS: 25, Type: "Video", Resolution: "1920x1080" } }],
    folders: [{ name: "Interviews", clips: [{ id: "m2", name: "m2.mov", path: "D:/Footage/Interviews/m2.mov", props: { FPS: 25 } }] }],
  },
};

function resolve(state: object = STATE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-scripts-"));
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, JSON.stringify(state));
  const connection = pythonConnection(FAKE_RESOLVE_MODULE, { FAKE_RESOLVE: file });
  const calls = () =>
    fs.existsSync(`${file}.log`)
      ? fs.readFileSync(`${file}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown[])
      : [];
  const tool = <T = Record<string, unknown>>(name: string, input: object = {}) => connection.runScript<T>(`tool_${name}`, input);
  return { connection, calls, tool };
}

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ResolveError ? `${error.kind}: ${error.message}` : String(error)),
  );

// Blackmagic Cloud's terms (31.5) don't allow scripts to use the service: no code of ours, and no script it sends
// Resolve, may touch it. The agent's run_script is held to the same rule by server/policy.ts, which names the calls
// to refuse them, so it is the one file left out.
describe("Blackmagic Cloud", () => {
  it("is never used by Linker-Edit's code", () => {
    const app = path.join(import.meta.dirname, "..", "..");
    const roots = ["server", "shared", "src", "desktop", "scripts", "e2e", "../../packages"].map((dir) => path.join(app, dir));
    const files = roots
      .flatMap((root) => fs.readdirSync(root, { recursive: true, encoding: "utf8" }).map((file) => path.join(root, file)))
      .filter((file) => /\.(ts|py|svelte|mjs|cjs)$/.test(file) && !/node_modules|\.test\.ts$/.test(file) && file !== path.join(app, "server", "policy.ts"));
    expect(files.length).toBeGreaterThan(300);
    for (const file of files) {
      expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/(Create|Load|Import|Restore)CloudProject|\bCLOUD_[A-Z_]|(?<!static\.)cloud\.blackmagicdesign\.com/);
    }
  });
});

describe.skipIf(!hasPython)("Resolve scripts", () => {
  it("has a script or a Node handler for every tool", () => {
    for (const tool of RESOLVE_TOOLS) {
      const script = fs.existsSync(path.join(SCRIPTS, `tool_${tool.name}.py`));
      expect(script || NODE_TOOLS.has(tool.name) || APP_TOOLS.has(tool.name), tool.name).toBe(true);
    }
  });

  it("reads the status", async () => {
    const { connection } = resolve();
    expect(await connection.runScript("status")).toEqual({
      state: "connected",
      product: "DaVinci Resolve Studio",
      version: "21.1.2",
      project: "Doc",
      projectId: "doc-id",
      database: { type: "Disk", name: "Local Database" },
      timeline: "Edit",
      page: "edit",
      activity: expect.stringContaining("01:00:00:00"),
    });
  });

  it("lists timelines, marking the current one", async () => {
    const timelines = await resolve().tool<{ name: string; current: boolean }[]>("list_timelines");
    expect(timelines.map(({ name, current }) => ({ name, current }))).toEqual([
      { name: "Edit", current: true },
      { name: "AI - Cut", current: false },
    ]);
    expect(timelines[1]).not.toHaveProperty("ai");
  });

  it("reads a timeline's clips with their media, narrowed to a track type and frame range", async () => {
    const timeline = await resolve().tool<{ video: { items: { id: string }[] }[]; audio: unknown[]; media: object }>("get_timeline", {
      track_type: "video",
      from_frame: 90060,
    });
    expect(timeline.video[0]!.items).toEqual([{ id: "i2", name: "m2.mov", start: 90050, end: 90100, source_start: 100, source_end: 150, media: "m2" }]);
    expect(timeline.audio).toEqual([]);
    expect(timeline.media).toEqual({ m2: { name: "m2.mov", path: "D:/Footage/Interviews/m2.mov", fps: 25 } });
  });

  it("reads each clip's details with properties, as far as this Resolve answers", async () => {
    const detailed = {
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [
          {
            id: "t1",
            name: "Edit",
            tracks_off: ["video 2"],
            track_formats: { "audio 1": "mono" },
            video: [
              [{ ...clip(90000, 90050, "i1"), speed: 150, linked: ["i3"], color: "Orange", properties: { ZoomX: 1.2 }, effects: [{ category: "ofx", name: "Film Grain" }] }],
              [{ id: "t", name: "Text+", start: 90000, end: 90025, title: true }],
            ],
            audio: [[{ ...clip(90000, 90100, "i3"), linked: ["i1"] }]],
          },
        ],
      },
    };
    type Read = { video: { enabled?: boolean; items: object[] }[]; audio: { format?: string; items: object[] }[]; media: object };
    const timeline = await resolve(detailed).tool<Read>("get_timeline", { properties: true });
    expect(timeline.video[0]!.items[0]).toEqual({
      ...clip(90000, 90050, "i1"),
      properties: { ZoomX: 1.2 },
      type: "video",
      speed: 150,
      linked: ["i3"],
      color: "Orange",
      effects: ["Film Grain"],
    });
    expect(timeline.video[1]).toMatchObject({ enabled: false, items: [{ id: "t", type: "generator", fusion_comps: 1, media: null }] });
    expect(timeline.audio[0]).toMatchObject({ format: "mono", items: [{ id: "i3", type: "audio", speed: 100, linked: ["i1"] }] });
    expect(timeline.media).toEqual({ m1: { name: "m1.mov", path: "D:/Footage/m1.mov", fps: 25, type: "Video" } });

    // Before 21.1, the properties come from GetProperty.
    const older = await resolve({ ...detailed, resolve_before_21_1: true }).tool<Read>("get_timeline", { properties: true, track_type: "video", track: 1 });
    expect(older.video[0]!.items[0]).toEqual({ ...clip(90000, 90050, "i1"), properties: { ZoomX: 1.2 }, linked: ["i3"], color: "Orange" });
  });

  it("studies how any timeline is cut, reading it once and changing nothing", async () => {
    // At 25 fps: a 0.2 s pause and then 2 s taken out of one take, the third clip's sound starting 0.4 s early, a title.
    const take = (id: string, start: number, end: number, from: number, linked: string) => ({ id, name: "m1.mov", start, end, source_start: from, source_end: from + end - start, media: "m1", linked: [linked] });
    const state = {
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [
          {
            id: "t1",
            name: "Edit",
            video: [[{ ...take("v1", 90000, 90100, 0, "a1"), color: "Orange" }, take("v2", 90100, 90200, 105, "a2"), take("v3", 90200, 90300, 255, "a3")], [{ id: "t", name: "Text+", start: 90000, end: 90050, title: true }]],
            audio: [[take("a1", 90000, 90100, 0, "v1"), take("a2", 90100, 90190, 105, "v2"), take("a3", 90190, 90300, 245, "v3")]],
          },
        ],
      },
      media: { name: "Master", clips: [{ id: "m1", name: "m1.mov", path: "D:/m1.mov", props: { FPS: 25, Frames: 1500, Type: "Video + Audio" } }] },
    };
    const studied = async (from: object) => {
      const { connection, calls } = resolve(from);
      const { text } = await runResolveTool(connection, "study_timeline", { timeline: "Edit" }, { dir: os.tmpdir() });
      return { json: JSON.parse(text) as TimelineStudy, calls };
    };
    const { json, calls } = await studied(state);
    expect(json.timeline).toMatchObject({ name: "Edit", seconds: 12 });
    // What needs the reader's media, source frames and linked items to arrive as the study expects them.
    expect(json.jump_cuts.examples).toEqual([
      { at: 4, removed: 0.2 },
      { at: 8, removed: 2 },
    ]);
    expect(json.audio.j_and_l_cuts).toMatchObject({ j: 1, l: 0 });
    expect(json.could_not_read.join(" ")).not.toMatch(/Clip speed|Clip types/);
    expect(calls()).toEqual([]);

    // Every clip of a long timeline counts, not only those get_timeline would list for the agent.
    const cuts = Array.from({ length: 300 }, (_, i) => take(`v${i}`, 90000 + 100 * i, 90100 + 100 * i, 105 * i, "none"));
    const long = await studied({ ...state, project: { ...state.project, timelines: [{ id: "t1", name: "Edit", video: [cuts], audio: [] }] } });
    expect(long.json).toMatchObject({ timeline: { video_clips: 300 }, jump_cuts: { count: 299 } });

    // Resolve reads tracks as on or off only on the timeline it has open, and every one as off on another: the study
    // opens "Edit" to read them, then the timeline that was open again.
    const [edit] = state.project.timelines;
    const elsewhere = await studied({
      ...state,
      project: { ...state.project, current: "AI - Cut", timelines: [{ ...edit!, tracks_off: ["video 2"] }, { id: "t2", name: "AI - Cut", video: [[]], audio: [[]] }] },
    });
    const study = elsewhere.json;
    // The title on V2, which is off, isn't counted.
    expect(study.timeline).toMatchObject({ video_clips: 3, audio_clips: 3 });
    expect(study.disabled.tracks_off).toEqual(["V2"]);
    expect(elsewhere.calls()).toEqual([
      ["SetCurrentTimeline", "Edit"],
      ["SetCurrentTimeline", "AI - Cut"],
    ]);
  });

  it("relinks only the clips whose files aren't on this computer to the project's folder, and names those still offline", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-relink-"));
    fs.writeFileSync(path.join(dir, "m1.mov"), "");
    const here = path.join(dir, "here.mov");
    fs.writeFileSync(here, "");
    const gone = (name: string) => path.join(dir, "computer-1", name);
    const media = {
      name: "Master",
      clips: [
        { id: "m1", name: "m1.mov", path: gone("m1.mov") },
        { id: "m3", name: "here.mov", path: here },
      ],
      folders: [{ name: "Interviews", clips: [{ id: "m2", name: "m2.mov", path: gone("m2.mov") }] }],
    };
    const { connection, calls } = resolve({ ...STATE, media });
    expect(await createResolveProjects(connection, 1, RESOLVE_IS_UP).relinkMedia(dir)).toEqual({ relinked: 1, offline: ["m2.mov"] });
    expect(calls()).toEqual([["RelinkClips", ["m1", "m2"], dir], ["SaveProject"]]);
  });

  it("lists media with bins, filtered by bin", async () => {
    const media = await resolve().tool<{ bins: string[]; clips: { id: string; bin: string; file_path: string }[] }>("list_media", { bin: "Interviews" });
    expect(media.bins).toEqual(["Master", "Master/Interviews"]);
    expect(media.clips).toEqual([expect.objectContaining({ id: "m2", bin: "Master/Interviews", file_path: "D:/Footage/Interviews/m2.mov" })]);
  });

  it("names new timelines as given, unique and without slashes, sets their size and frame rate, and opens them", async () => {
    const { tool, calls } = resolve({ ...STATE, project: { ...STATE.project, timelines: [...STATE.project.timelines, { id: "t3", name: "AI - Cut 2" }] } });
    const made = await tool("create_timeline", { name: "AI - Cut", width: 1080, height: 1920, frame_rate: 59.94 });
    expect(made).toMatchObject({ name: "AI - Cut 3", width: "1080", height: "1920", frame_rate: 59.94 });
    expect(made).not.toHaveProperty("refused_settings");
    expect(calls()).toContainEqual(["CreateEmptyTimeline", "AI - Cut 3"]);
    expect(calls().at(-1)).toEqual(["SetCurrentTimeline", "AI - Cut 3"]);
    expect(calls()).toContainEqual(["SetSetting", "AI - Cut 3", "timelineResolutionWidth", "1080"]);
    expect(await tool("create_timeline", { name: "Odd", frame_rate: 31 })).toMatchObject({ frame_rate: 25, refused_settings: ["timelineFrameRate"] });
    expect(await tool("create_timeline", { name: "Rough/cut" })).toMatchObject({ name: "Rough-cut" });
    expect(await refusal(resolve().tool("create_timeline", { name: " " }))).toBe("refused: Give the timeline a name.");
  });

  it("copies any timeline, saying its clips have new ids", async () => {
    const { tool, calls } = resolve();
    expect(await tool("duplicate_timeline", {})).toMatchObject({
      name: "Edit copy",
      copied_from: { id: "t1", name: "Edit" },
      note: expect.stringMatching(/new id.*get_timeline/),
    });
    expect(calls()[0]).toEqual(["DuplicateTimeline", "Edit", "Edit copy"]);
  });

  it("reframes a copy of a timeline at the new size, set to fill its frame, and says which clip each came from", async () => {
    const { connection, calls } = resolve();
    const result = await connection.runScript<{ clips: unknown[] }>("reframe_prepare", { width: 1080, height: 1920, shape: "vertical" });
    expect(result).toMatchObject({ name: "Edit vertical", width: "1080", height: "1920", in_place: false, sizing: "scaleToCrop", copied_from: { id: "t1", name: "Edit" } });
    expect(result.clips).toEqual([
      { id: "i1-copy", source_id: "i1", name: "m1.mov", track: 1, start: 90000, end: 90050, resolution: "1920x1080" },
      { id: "i2-copy", source_id: "i2", name: "m2.mov", track: 1, start: 90050, end: 90100, resolution: null },
    ]);
    expect(calls()).toEqual([
      ["DuplicateTimeline", "Edit", "Edit vertical"],
      ["SetSetting", "Edit vertical", "useCustomSettings", "1"],
      ["SetSetting", "Edit vertical", "timelineResolutionWidth", "1080"],
      ["SetSetting", "Edit vertical", "timelineResolutionHeight", "1920"],
      ["SetSetting", "Edit vertical", "timelineInputResMismatchBehavior", "scaleToCrop"],
      ["SetCurrentTimeline", "Edit vertical"],
    ]);
  });

  it("reframes a timeline already at the size itself, and copies any other", async () => {
    const vertical = { timelineResolutionWidth: "1080", timelineResolutionHeight: "1920" };
    const timelines = [
      { id: "t3", name: "Short", settings: vertical, video: [[clip(90000, 90050, "v1")]], audio: [] },
      { id: "t4", name: "Wide", video: [[clip(90000, 90050, "v2")]], audio: [] },
    ];
    const { connection, calls } = resolve({ ...STATE, project: { ...STATE.project, timelines } });
    const inPlace = await connection.runScript<{ clips: { id: string; source_id: string }[] }>("reframe_prepare", { timeline: "Short", width: 1080, height: 1920, shape: "vertical" });
    expect(inPlace).toMatchObject({ name: "Short", in_place: true, clips: [{ id: "v1", source_id: "v1" }] });
    expect(calls()).toEqual([
      ["SetSetting", "Short", "useCustomSettings", "1"],
      ["SetSetting", "Short", "timelineInputResMismatchBehavior", "scaleToCrop"],
      ["SetCurrentTimeline", "Short"],
    ]);
    expect(await connection.runScript("reframe_prepare", { timeline: "Wide", width: 1080, height: 1920, shape: "vertical" })).toMatchObject({ name: "Wide vertical", in_place: false });
  });

  it("changes any timeline, whatever its name", async () => {
    const { tool, calls } = resolve();
    await tool("set_clip_properties", { item_ids: ["i1"], properties: { ZoomX: 2 } });
    await tool("add_markers", { markers: [{ frame: 1 }] });
    await tool("add_clips", { clips: [{ media: "m1" }] });
    await tool("remove_clips", { item_ids: ["i2"] });
    expect(calls()).toEqual(
      expect.arrayContaining([
        ["SetProperty", "i1", "ZoomX", 2],
        ["AddMarker", "Edit", 1, "Blue", "", "", 1],
        ["AppendToTimeline", "Edit", [{ mediaPoolItem: "m1" }]],
        ["DeleteClips", "Edit", ["i2"], false],
      ]),
    );
  });

  it("says a clip's track is locked and how to unlock it, before changing anything", async () => {
    const locked = {
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [{ id: "t2", name: "AI - Cut", tracks_locked: ["video 2"], video: [[clip(90000, 90025, "free")], [clip(90000, 90025, "held")]], audio: [] }],
      },
    };
    const { tool, calls } = resolve(locked);
    const unlock = 'refused: Resolve changes no clip on a locked track, so nothing was changed. These are locked; set_tracks unlocks them: [{"type": "video", "index": 2, "locked": false}].';
    expect(await refusal(tool("set_clip_properties", { timeline: "AI - Cut", item_ids: ["free", "held"], properties: { ZoomX: 2 } }))).toBe(unlock);
    expect(await refusal(tool("remove_clips", { timeline: "AI - Cut", item_ids: ["held"] }))).toBe(unlock);
    // Each opens the timeline, where Resolve reads its locks, and changes nothing.
    const opened = ["SetCurrentTimeline", "AI - Cut"];
    expect(calls()).toEqual([opened, opened]);
    await tool("set_clip_properties", { timeline: "AI - Cut", item_ids: ["free"], properties: { ZoomX: 2 } });
    expect(calls()).toEqual([opened, opened, opened, ["SetProperty", "free", "ZoomX", 2]]);
  });

  it("puts history rows back on a timeline as they are, adding missing tracks", async () => {
    const { tool, calls } = resolve();
    const result = await tool<{ added: { track: number; start: number }[] }>("add_clips", {
      timeline: "AI - Cut",
      clips: [
        { id: "old", name: "m1.mov", media: "m1", source_start: 10, source_end: 60, start: 90100, end: 90150, track: 2, type: "video" },
        { media: "m2", type: "audio" },
      ],
    });
    expect(result.added).toEqual([
      expect.objectContaining({ type: "video", track: 2, start: 90100, end: 90150 }),
      expect.objectContaining({ type: "audio", track: 1 }),
    ]);
    expect(calls()).toEqual([
      ["AddTrack", "AI - Cut", "video"],
      ["SetCurrentTimeline", "AI - Cut"],
      [
        "AppendToTimeline",
        "AI - Cut",
        [
          { mediaPoolItem: "m1", startFrame: 10, endFrame: 60, recordFrame: 90100, mediaType: 1, trackIndex: 2 },
          { mediaPoolItem: "m2", mediaType: 2 },
        ],
      ],
    ]);
  });

  it("makes a still image as long as its source range asks, before the clip after it goes on", async () => {
    const state = structuredClone(STATE);
    state.media.clips.push({ id: "m3", name: "logo.png", path: "D:/Footage/logo.png", props: { Type: "Still" } } as (typeof state.media.clips)[number]);
    const { tool, calls } = resolve(state);
    const result = await tool<{ added: { start: number; end: number }[] }>("add_clips", {
      timeline: "AI - Cut",
      clips: [{ media: "m3", source_start: 0, source_end: 50, start: 90100 }, { media: "m1", source_start: 10, source_end: 60, start: 90150 }],
    });
    expect(result.added.map(({ start, end }) => [start, end])).toEqual([[90100, 90150], [90150, 90200]]);
    expect(calls()).toEqual([
      ["SetCurrentTimeline", "AI - Cut"],
      ["AppendToTimeline", "AI - Cut", [{ mediaPoolItem: "m3", startFrame: 0, endFrame: 50, recordFrame: 90100 }]],
      // Resolve made the still its standard 125 frames, with any length to spare.
      ["SetRightOffset", "added-0", 10075],
      ["AppendToTimeline", "AI - Cut", [{ mediaPoolItem: "m1", startFrame: 10, endFrame: 60, recordFrame: 90150 }]],
    ]);
  });

  it("places a subtitle file at the frame and subtitle track asked, and reads and removes subtitles like clips", async () => {
    const srt = { id: "srt", name: "captions.srt", path: "D:/captions.srt", props: { Type: "Subtitle" }, cues: [{ text: "Hi", start: 0, end: 50 }, { text: "there", start: 60, end: 100 }] };
    const subtitled = {
      ...STATE,
      project: { ...STATE.project, timelines: [{ ...STATE.project.timelines[1]!, subtitle: [[{ id: "s1", name: "Hello there", start: 90000, end: 90020 }]] }] },
      media: { ...STATE.media, clips: [...STATE.media.clips, srt] },
    };
    const { tool, calls } = resolve(subtitled);
    const placed = await tool("add_clips", { timeline: "AI - Cut", clips: [{ media: "srt", start: 90100, track: 2 }] });
    expect(placed.added).toEqual([
      { id: "srt-1", name: "Hi", type: "subtitle", track: 2, start: 90100, end: 90150, media: null },
      { id: "srt-2", name: "there", type: "subtitle", track: 2, start: 90160, end: 90200, media: null },
    ]);
    expect(calls()).toEqual([
      ["AddTrack", "AI - Cut", "subtitle"],
      ["SetCurrentTimeline", "AI - Cut"],
      ["AppendToTimeline", "AI - Cut", [{ mediaPoolItem: "srt" }]],
      ["MoveItems", "AI - Cut", ["srt-1", "srt-2"], { trackIndex: 2, startFrame: 90100 }],
    ]);
    const unmoved = await resolve({ ...subtitled, no_move_items: true }).tool("add_clips", { timeline: "AI - Cut", clips: [{ media: "srt", start: 90100 }] });
    expect(unmoved).toMatchObject({ added: [{ start: 90025 }, { start: 90085 }], notes: [expect.stringContaining("where Resolve put them")] });

    expect(await tool("get_timeline", { timeline: "AI - Cut", track_type: "subtitle" })).toMatchObject({
      video: [],
      subtitle: [{ track: 1, items: [{ id: "s1", start: 90000, end: 90020, text: "Hello there" }] }],
    });
    expect(await tool("remove_clips", { timeline: "AI - Cut", item_ids: ["s1", "i4"] })).toMatchObject({ removed: 2 });
    expect(calls()).toContainEqual(["DeleteClips", "AI - Cut", ["s1", "i4"], false]);
  });

  it("lays clips without a start back to back from exact times: 50 pieces of a 25 fps file on a 59.94 drop-frame timeline don't drift", async () => {
    const fps = 59.94;
    // Speech between silences, in seconds of the file, with lengths that fall between frames.
    const speech = Array.from({ length: 50 }, (_, i) => [i * 3.1 + 0.013 * i, i * 3.1 + 0.7 + ((i * 0.377) % 1.9)] as const);
    const timeline = { id: "t2", name: "AI - Cut", settings: { timelineFrameRate: "59.94 DF" }, video: [[clip(90000, 90060, "first")]], audio: [[]] };
    const media = { ...STATE.media, clips: [{ ...STATE.media.clips[0]!, props: { ...STATE.media.clips[0]!.props, Frames: "6000" } }] };
    const { tool, calls } = resolve({ ...STATE, project: { ...STATE.project, timelines: [timeline] }, media });
    const { added } = await tool<{ added: { start: number; end: number }[] }>("add_clips", {
      timeline: "AI - Cut",
      clips: speech.map(([from, to]) => ({ media: "m1", source_start: from * 25, source_end: to * 25 })),
    });
    let elapsed = 0;
    added.forEach((piece, i) => {
      const [from, to] = speech[i]!;
      expect(Math.abs(piece.start - (90060 + elapsed * fps))).toBeLessThanOrEqual(0.5);
      elapsed += to - from;
      expect(piece.end).toBe(added[i + 1]?.start ?? 90060 + Math.round(elapsed * fps));
    });
    // Each goes on by itself, then is trimmed to end where the next starts.
    const infos = calls().flatMap(([name, , batch]) => (name === "AppendToTimeline" ? (batch as { startFrame: number }[]) : []));
    expect(infos).toHaveLength(50);
    infos.forEach((info, i) => {
      expect(Number.isInteger(info.startFrame)).toBe(true);
      expect(Math.abs(info.startFrame - speech[i]![0] * 25)).toBeLessThanOrEqual(0.5);
    });
  });

  it("turns every frame into a timecode and back at every frame rate Resolve reports", () => {
    // The pattern repeats every ten minutes on a drop-frame timeline and every minute on others, so one repeat of every
    // frame, plus each minute's turn up to 24 hours, reaches every case. Prints only failures, a few per rate.
    const check = String.raw`
import json

class Timeline:
    def __init__(self, settings):
        self.settings = settings
    def GetSetting(self, key):
        return self.settings.get(key)

def failures(settings):
    t = Timeline(settings)
    base, dropped = timecode_counting(t)
    per_minute = base * 60 - dropped  # frames in a minute that drops some
    frames = list(range((per_minute * 10 + dropped if dropped else per_minute) + 1))
    for m in range(1, 24 * 60 + 1):
        turn = m * per_minute + dropped * -(-m // 10)  # the frame minute m starts on
        frames += range(max(frames[-1] + 1, turn - 2), turn + 3)
    found, previous = [], (-2, "")
    for f in frames:
        tc = frame_timecode(t, f)
        wrong = []
        if timecode_frame(t, tc) != f:
            wrong.append(f"reads back as frame {timecode_frame(t, tc)}")
        if previous[0] == f - 1 and tc <= previous[1]:
            wrong.append(f"doesn't come after frame {f - 1}'s {previous[1]}")
        if tc[8] != (";" if dropped else ":"):
            wrong.append("has the wrong separator")
        if dropped and tc[4] != "0" and tc[6:8] == "00" and int(tc[9:]) < dropped:
            wrong.append("names a dropped frame")
        if wrong and len(found) < 3:
            found.append(f"frame {f} is {tc}, which " + " and ".join(wrong))
        previous = (f, tc)
    return found

RATES = [{"timelineFrameRate": r} for r in ("23.976", "24", "25", "29.97", "29.97 DF", "30", "50", "59.94", "59.94 DF", "60")]
RATES.append({"timelineFrameRate": "29.97", "timelineDropFrameTimecode": "1"})
print(json.dumps({json.dumps(s): found for s in RATES if (found := failures(s))}))
`;
    const common = fs.readFileSync(path.join(SCRIPTS, "common.py"), "utf8");
    const run = spawnSync(PYTHON, ["-"], { input: `${common}\n${check}`, encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual({});
  });

  it("says which media or clips don't exist", async () => {
    const { tool } = resolve();
    expect(await refusal(tool("add_clips", { timeline: "AI - Cut", clips: [{ media: "m1", start: 90000 }, { media: "m1", start: "50" }] }))).toBe(
      "refused: A clip can't start at frame 50: this timeline's first frame is 90000. Nothing was added.",
    );
    expect(await refusal(tool("add_clips", { timeline: "AI - Cut", clips: [{ media: "gone" }] }))).toMatch(/^refused: These media ids aren't in the media pool: gone/);
    expect(await refusal(tool("remove_clips", { timeline: "AI - Cut", item_ids: ["i1"] }))).toMatch(/^refused: These clips aren't on the timeline: i1/);
    expect(await refusal(tool("get_timeline", { timeline: "Nope" }))).toMatch(/^refused: There is no timeline "Nope"/);
  });

  it("sets properties and markers, reporting what Resolve refused", async () => {
    const { tool, calls } = resolve();
    expect(await tool("set_clip_properties", { timeline: "t2", item_ids: ["i4"], properties: { ZoomX: 1.2, Nonsense: 1 }, enabled: false })).toMatchObject({
      refused: ["i4: Nonsense"],
    });
    await tool("set_clip_properties", { timeline: "t2", item_ids: ["i4"], fade_out: 12 });
    expect(calls()).toContainEqual(["SetFades", "i4", { FadeIn: 5, FadeOut: 12 }]);
    expect(await tool("add_markers", { timeline: "AI - Cut", markers: [{ frame: 10 }, { frame: 20, color: "Red", name: "Here" }] })).toMatchObject({
      added: 1,
      refused_frames: [10],
    });
    expect(calls()).toContainEqual(["SetClipEnabled", "i4", false]);
    expect(calls()).toContainEqual(["AddMarker", "AI - Cut", 20, "Red", "Here", "", 1]);
  });

  it("changes clips' speed, trimming each to play the same part of its media", async () => {
    const cut = {
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [{ id: "t2", name: "AI - Cut", video: [[clip(90000, 90025, "a"), clip(90025, 90075, "b"), clip(90075, 90100, "c")]], audio: [] }],
      },
    };
    type Retimed = { retimed: { id: string; start: number; end: number }[]; short?: string[] };
    const { tool, calls } = resolve(cut);
    expect(await tool<Retimed>("set_clip_properties", { timeline: "AI - Cut", item_ids: ["a", "b"], speed: 250 })).toMatchObject({
      retimed: [
        { id: "a", start: 90000, end: 90010 },
        { id: "b", start: 90025, end: 90045 },
      ],
    });
    expect(calls()).toEqual([
      ["SetCurrentTimeline", "AI - Cut"],
      ["SetSpeed", "a", { Percentage: 250, RippleTimeline: false }],
      ["SetRightOffset", "a", 15],
      ["SetSpeed", "b", { Percentage: 250, RippleTimeline: false }],
      ["SetRightOffset", "b", 30],
    ]);

    // Slower without ripple, a clip keeps its length and says so.
    const slower = await tool<Retimed>("set_clip_properties", { timeline: "AI - Cut", item_ids: ["c"], speed: 50 });
    expect(slower.retimed).toEqual([{ id: "c", start: 90075, end: 90100 }]);
    expect(slower.short).toEqual(["c: plays the first 25 of the 50 frames it needs at this speed; ripple: true lengthens it"]);

    // With ripple, Resolve fits the length itself and moves the clips after it.
    const rippled = resolve(cut);
    expect(await rippled.tool<Retimed>("set_clip_properties", { timeline: "AI - Cut", item_ids: ["b"], speed: 50, ripple: true })).toMatchObject({
      retimed: [{ id: "b", start: 90025, end: 90125 }],
    });
    expect(rippled.calls()).toEqual([
      ["SetCurrentTimeline", "AI - Cut"],
      ["SetSpeed", "b", { Percentage: 50, RippleTimeline: true }],
    ]);
    expect(await refusal(tool("set_clip_properties", { timeline: "AI - Cut", item_ids: ["a"], speed: 0 }))).toMatch(/^refused: speed is a percentage above 0/);
  });

  it("plays a mic recorded on one channel on both sides of an audio clip", async () => {
    const mixed = {
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [
          {
            id: "t2",
            name: "AI - Cut",
            video: [[clip(90000, 90025, "v")]],
            audio: [[clip(90000, 90025, "a"), { ...clip(90025, 90050, "two"), audio_mapping: { track_mapping: { "1": {}, "2": {} } } }]],
          },
        ],
      },
    };
    const { tool, calls } = resolve(mixed);
    expect(await tool("set_clip_properties", { timeline: "AI - Cut", item_ids: ["a", "v", "two"], audio_channel: 1 })).toMatchObject({
      refused: ["v: audio_channel", "two: audio_channel"],
    });
    expect(calls()).toEqual([
      ["SetCurrentTimeline", "AI - Cut"],
      ["SetSourceAudioChannelMapping", "a", { track_mapping: { "1": { channel_idx: [1, 1], mute: false, type: "Stereo" } } }],
    ]);
  });

  it("says how far one unit of Tilt moves a clip on a timeline whose shape isn't the project's", async () => {
    // Measured in Resolve 21.1.2, stills and video alike: Pan moves a clip one timeline pixel a unit on any timeline, and
    // Tilt does on one of the project's shape; on a 1080 x 1920 timeline in a 1920 x 1080 project, 0.316 of one.
    const shaped = (width: string, height: string) => ({
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [{ id: "t2", name: "AI - Cut", settings: { timelineResolutionWidth: width, timelineResolutionHeight: height }, video: [[clip(90000, 90025, "photo", "s1"), clip(90025, 90050, "video")]], audio: [] }],
      },
    });
    const move = { timeline: "AI - Cut", item_ids: ["photo", "video"], properties: { Pan: 100, Tilt: 100 } };
    expect(await resolve(shaped("1080", "1920")).tool("set_clip_properties", move)).toMatchObject({ tilt_pixels_per_unit: 0.3164 });
    expect(await resolve(shaped("1080", "1080")).tool("set_clip_properties", move)).toMatchObject({ tilt_pixels_per_unit: 0.5625 });
    expect(await resolve(shaped("1280", "720")).tool("set_clip_properties", move)).not.toHaveProperty("tilt_pixels_per_unit");
    expect(await resolve(shaped("1080", "1920")).tool("set_clip_properties", { ...move, properties: { Pan: 100 } })).not.toHaveProperty("tilt_pixels_per_unit");
  });

  it("imports into a bin it makes, then goes back to the bin that was open", async () => {
    const { tool, calls } = resolve();
    expect(await tool("import_media", { paths: ["D:/Music/song.wav"], bin: "AI imports/Music" })).toEqual({
      bin: "Music",
      imported: [{ id: "imported-0", name: "song.wav", file_path: "D:/Music/song.wav" }],
    });
    expect(calls()).toEqual([
      ["AddSubFolder", "Master", "AI imports"],
      ["AddSubFolder", "AI imports", "Music"],
      ["SetCurrentFolder", "Music"],
      ["AddItemListToMediaPool", "Music", ["D:/Music/song.wav"]],
      ["SetCurrentFolder", "Master"],
    ]);
  });

  it("saves the history in pages when a project takes long to read", async () => {
    const { connection } = resolve();
    const pages: unknown[] = [];
    const snapshot = await readResolveSnapshot({
      ...connection,
      runScript: <T>(name: string, args?: unknown) => {
        // A budget of 0 reads one timeline per run.
        pages.push(args);
        return connection.runScript<T>(name, { ...(args as object), budget: 0 });
      },
    });
    expect(pages).toEqual([{ ids: null, current_only: false, budget: 40 }, { ids: ["t2"], budget: 40 }]);
    expect(snapshot).toMatchObject({ project: "Doc", project_id: "doc-id", current_timeline: "Edit" });
    expect(snapshot.timelines.map((timeline) => timeline.name)).toEqual(["Edit", "AI - Cut"]);
    expect(snapshot.timelines[0]!.video[0]!.items[0]).toMatchObject({ id: "i1", media: { id: "m1", path: "D:/Footage/m1.mov" } });
    expect(snapshot.timelines[1]!.markers).toEqual([{ frame: 10, color: "Blue", name: "", note: "", duration: 1 }]);
  });

  it("reads only the timeline the preview asks for", async () => {
    const { connection } = resolve();
    const names = async (only: string | null) => (await readResolveSnapshot(connection, { only })).timelines.map((timeline) => timeline.name);
    expect(await names(null)).toEqual(["Edit"]);
    expect(await names("t2")).toEqual(["AI - Cut"]);
  });

  it("has Resolve export stills at times in seconds from the timeline's start, leaving the playhead and page alone", async () => {
    const { connection, calls } = resolve();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-stills-"));
    const result = await connection.runScript<{ stills: { frame: number; file: string; ok: boolean }[] }>("timeline_stills", {
      timeline: "t2",
      seconds: [0.4, 0.47, 2],
      dir,
      size: 960,
    });
    // 25 fps, starting at one hour: 0.4 s in is frame 90010, and 0.47 s is still frame 90011, which shows until 0.48 s, as
    // the player shows it; 2 s in is past the timeline's end at 90025.
    expect(result.stills.map(({ frame, ok }) => ({ frame, ok }))).toEqual([
      { frame: 90010, ok: true },
      { frame: 90011, ok: true },
      { frame: 90050, ok: false },
    ]);
    expect(fs.existsSync(result.stills[0]!.file)).toBe(true);
    expect(calls()).toEqual([
      ["ExportFrame", "AI - Cut", 10, { outputType: "file", maxDimension: 960, quality: 90 }],
      ["ExportFrame", "AI - Cut", 11, { outputType: "file", maxDimension: 960, quality: 90 }],
      ["ExportFrame", "AI - Cut", 50, { outputType: "file", maxDimension: 960, quality: 90 }],
    ]);
  });

  it("moves the playhead to export stills on a Resolve without ExportFrame, and puts it back", async () => {
    const { connection, calls } = resolve({ ...STATE, resolve_before_21_1_2: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-stills-"));
    const result = await connection.runScript<{ stills: { frame: number; ok: boolean }[] }>("timeline_stills", { timeline: "t2", seconds: [0.6], dir });
    // 25 fps, starting at one hour: 0.6 s in is frame 90015.
    expect(result.stills.map(({ frame, ok }) => ({ frame, ok }))).toEqual([{ frame: 90015, ok: true }]);
    expect(calls().filter((call) => call[0] === "SetCurrentTimecode").map((call) => call[2])).toEqual(["01:00:00:15", "01:00:00:00"]);
  });
});
