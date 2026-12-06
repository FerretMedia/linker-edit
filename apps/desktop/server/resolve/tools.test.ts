// Linker-Edit's Resolve tools end to end: the Node side, Resolve's side as real Python against a stand-in
// Resolve (fixtures/DaVinciResolveScript.py), and ffmpeg on generated media.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { TimelineStudy } from "../study/timeline.ts";
import { findFfmpeg } from "../transcribe/tools.ts";
import { ResolveError } from "./connection.ts";
import { parseSilences } from "./media.ts";
import { runResolveTool, type ToolContext } from "./run.ts";
import { mainTimelineStills } from "./stills.ts";
import { hasPython, pythonConnection } from "./testing.ts";
import { recordOrigin } from "./versions.ts";

const FAKE = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "DaVinciResolveScript.py"), "utf8");

const STATE = {
  project: {
    name: "Doc",
    id: "doc-id",
    current: "Edit",
    timelines: [
      { id: "t1", name: "Edit", video: [[{ id: "i1", start: 90000, end: 90050, media: "m1" }]], audio: [] },
      {
        id: "t2",
        name: "AI - Cut",
        video: [[{ id: "i2", start: 90000, end: 90025, media: "m1" }, { id: "i3", start: 90025, end: 90050, media: "m1" }]],
        audio: [[]],
        markers: [
          { frame: 10, color: "Blue", name: "", note: "", duration: 1 },
          { frame: 20, color: "Red", name: "", note: "", duration: 1 },
          { frame: 30, color: "Red", name: "", note: "", duration: 1 },
        ],
      },
    ],
  },
  media: { name: "Master", clips: [{ id: "m1", name: "m1.mov", path: "D:/m1.mov" }], folders: [{ name: "Interviews", clips: [] }] },
};

function setup(state: object = STATE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-tools-"));
  const stateFile = path.join(dir, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const connection = pythonConnection(FAKE, { FAKE_RESOLVE: stateFile });
  const project = path.join(dir, "project");
  fs.mkdirSync(project);
  const context: ToolContext = { dir: project, framesRoot: path.join(dir, "frames"), pollMs: 1, stuckMs: 0, titlesDir: path.join(dir, "Titles") };
  const calls = () =>
    fs.existsSync(`${stateFile}.log`)
      ? fs.readFileSync(`${stateFile}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown[])
      : [];
  const tool = async <T = Record<string, unknown>>(name: string, input: Record<string, unknown> = {}, extra: Partial<ToolContext> = {}) => {
    const result = await runResolveTool(connection, name, input, { ...context, ...extra });
    return { ...result, json: JSON.parse(result.text) as T };
  };
  return { dir, project, calls, tool, connection };
}

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ResolveError ? `${error.kind}: ${error.message}` : error instanceof Error ? error.message : String(error)),
  );

type Comp = {
  /** Each tool's RegID by name. */
  tools: Record<string, string>;
  /** "Tool.Input" → the tool it reads. */
  links: Record<string, string>;
  values: Record<string, unknown>;
  /** "Tool.Input" → its value by frame. */
  keys: Record<string, Record<string, unknown>>;
  /** A spline's keyframes by frame, with their handles. */
  splines: Record<string, Record<string, unknown>>;
  expressions: Record<string, string>;
  tags: Record<string, Record<string, string>>;
};
/** A clip's Fusion comp as the stand-in Resolve holds it after the tools ran (with "persist" in its state). */
function compOf(dir: string, id: string): Comp {
  const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) as { project: { timelines: { video?: { id: string; comp: [string, string][] }[][] }[] } };
  const item = state.project.timelines.flatMap((timeline) => timeline.video ?? []).flat().find((each) => each.id === id)!;
  return { ...(item as unknown as Comp), tools: Object.fromEntries(item.comp) };
}
/** Calls that build a Fusion graph, left out to read how a title was placed. */
const BUILDING = new Set(["AddTool", "AddModifier", "SetInput", "ConnectInput", "SetKeyFrames", "SetExpression", "Execute"]);

let ffmpeg: string | null = null;
try {
  ffmpeg = findFfmpeg();
} catch {
  // Without ffmpeg the media tests are skipped.
}

describe("parseSilences", () => {
  const log = (body: string) => `  Duration: 00:00:10.00, start: 0.000000, bitrate: 1 kb/s\n${body}`;

  it("pads silences next to speech, and lists the speech between them", () => {
    const parsed = parseSilences(log("[silencedetect] silence_start: 2\n[silencedetect] silence_end: 4 | silence_duration: 2\n"), 0.25);
    expect(parsed).toEqual({ duration: 10, silences: [[2.25, 3.75]], speech: [[0, 2.25], [3.75, 10]], silent_seconds: 1.5 });
  });

  it("keeps silences at the very start and end of a file whole, and closes one still open", () => {
    const parsed = parseSilences(log("silence_start: -0.01\nsilence_end: 1 | x\nsilence_start: 8.5\n"), 0.1);
    expect(parsed.silences).toEqual([[0, 0.9], [8.6, 10]]);
    expect(parsed.speech).toEqual([[0.9, 8.6]]);
  });
});

describe.skipIf(!hasPython)("Resolve tools", () => {
  it("exports a timeline into the working folder, named after it", async () => {
    const { tool, project, calls } = setup();
    const otio = await tool<{ path: string; relative: string }>("export_timeline", { timeline: "AI - Cut" });
    expect(otio.json.relative).toBe("exports/AI - Cut.otio");
    expect(fs.readFileSync(path.join(project, "exports", "AI - Cut.otio"), "utf8")).toBe("exported");
    const edl = await tool<{ relative: string }>("export_timeline", { format: "edl", name: "cut: list" });
    expect(edl.json.relative).toBe("exports/cut- list.edl");
    expect(calls()).toEqual([
      ["Export", "AI - Cut", "AI - Cut.otio", "otio", "none"],
      ["Export", "Edit", "cut- list.edl", "edl", "none"],
    ]);
    expect(await refusal(tool("export_timeline", { format: "mp4" }))).toMatch(/^Export formats are otio/);
  });

  it("imports a timeline file as a new timeline linked to the media pool", async () => {
    const { tool, project, calls } = setup();
    fs.writeFileSync(path.join(project, "rebuilt.otio"), "{}");
    const result = await tool<{ name: string; items: object }>("import_timeline", { path: "rebuilt.otio", name: "Rebuilt" });
    expect(result.json).toMatchObject({ name: "Rebuilt", items: { video: 1, audio: 0 } });
    expect(calls()).toEqual([
      ["ImportTimelineFromFile", "rebuilt.otio", { timelineName: "Rebuilt", importSourceClips: false, sourceClipsFolders: ["Master", "Interviews"] }],
      ["SetName", "Timeline 1", "Rebuilt"],
      ["SetCurrentTimeline", "Rebuilt"],
    ]);
    fs.writeFileSync(path.join(project, "clip.mp4"), "");
    expect(await refusal(tool("import_timeline", { path: "clip.mp4", name: "X" }))).toMatch(/reads \.otio/);
    expect(await refusal(tool("import_timeline", { path: "missing.otio", name: "X" }))).toMatch(/There is no file missing\.otio/);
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
    const { tool, calls } = setup(state);
    const { json } = await tool<TimelineStudy>("study_timeline", { timeline: "Edit" });
    expect(json.timeline).toMatchObject({ name: "Edit", seconds: 12 });
    // What needs the reader's media, source frames and linked items to arrive as the study expects them.
    expect(json.jump_cuts.examples).toEqual([
      { at: 4, removed: 0.2 },
      { at: 8, removed: 2 },
    ]);
    expect(json.audio.j_and_l_cuts).toMatchObject({ j: 1, l: 0 });
    expect(json.could_not_read.join(" ")).not.toMatch(/Clip speed|Clip types/);
    expect(calls()).toEqual([]);

    // Resolve reads tracks as on or off only on the timeline it has open, and every one as off on another: the study
    // opens "Edit" to read them, then the timeline that was open again.
    const [edit] = state.project.timelines;
    const elsewhere = setup({
      ...state,
      project: { ...state.project, current: "AI - Cut", timelines: [{ ...edit!, tracks_off: ["video 2"] }, { id: "t2", name: "AI - Cut", video: [[]], audio: [[]] }] },
    });
    const study = (await elsewhere.tool<TimelineStudy>("study_timeline", { timeline: "Edit" })).json;
    // The title on V2, which is off, isn't counted.
    expect(study.timeline).toMatchObject({ video_clips: 3, audio_clips: 3 });
    expect(study.disabled.tracks_off).toEqual(["V2"]);
    expect(elsewhere.calls()).toEqual([
      ["SetCurrentTimeline", "Edit"],
      ["SetCurrentTimeline", "AI - Cut"],
    ]);
  });

  it("shows timeline frames as small JPEGs, leaving the playhead alone", async () => {
    const { tool, calls } = setup();
    const result = await tool<{ frames: { frame: number; ok: boolean; file: string }[] }>("view_frames", { timeline: "AI - Cut", frames: [90000, 90030] });
    expect(result.json.frames.map(({ frame, ok }) => ({ frame, ok }))).toEqual([
      { frame: 90000, ok: true },
      { frame: 90030, ok: true },
    ]);
    expect(result.images).toHaveLength(2);
    for (const image of result.images!) {
      expect(image.endsWith(".jpg")).toBe(true);
      expect(fs.existsSync(image)).toBe(true);
      expect(fs.existsSync(image.replace(/\.jpg$/, ".png"))).toBe(false);
    }
    expect(calls()).toEqual([
      ["ExportFrame", "AI - Cut", 0, { outputType: "file", maxDimension: 640, quality: 90 }],
      ["ExportFrame", "AI - Cut", 30, { outputType: "file", maxDimension: 640, quality: 90 }],
    ]);
  });

  it("takes stills spread over the main timeline for a thumbnail, and puts the timeline and playhead back", async () => {
    const { connection, project, dir, calls } = setup({ ...STATE, project: { ...STATE.project, current: "AI - Cut" } });
    recordOrigin(project, "t2", { id: "t1", name: "Edit" });
    const stills = path.join(dir, "stills");
    fs.mkdirSync(stills);
    // "AI - Cut" is open, a new version of the main timeline "Edit".
    const taken = await mainTimelineStills(connection, project, stills, 6);
    expect(taken.timeline).toBe("Edit");
    expect(taken.files.map((file) => path.relative(stills, file))).toEqual(["frame-0-90004.jpg", "frame-1-90012.jpg", "frame-2-90020.jpg", "frame-3-90029.jpg", "frame-4-90037.jpg", "frame-5-90045.jpg"]);
    for (const file of taken.files) expect(fs.statSync(file).size).toBeGreaterThan(0);
    // Edit is 50 frames from 90000 at 25 fps: the middle of each sixth, big enough for a thumbnail, and nothing moved.
    expect(calls().filter((call) => call[0] === "ExportFrame")).toEqual(
      [4, 12, 20, 29, 37, 45].map((offset) => ["ExportFrame", "Edit", offset, { outputType: "file", maxDimension: 1920, quality: 90 }]),
    );
    expect(calls().filter((call) => call[0] === "SetCurrentTimecode" || call[0] === "SetCurrentTimeline")).toEqual([]);
  });

  it("takes a thumbnail's stills at the playhead on a Resolve without ExportFrame, and puts the timeline and playhead back", async () => {
    const { connection, project, dir, calls } = setup({ ...STATE, resolve_before_21_1_2: true, project: { ...STATE.project, current: "AI - Cut" } });
    recordOrigin(project, "t2", { id: "t1", name: "Edit" });
    const stills = path.join(dir, "stills");
    fs.mkdirSync(stills);
    const taken = await mainTimelineStills(connection, project, stills, 6);
    expect(taken.files.map((file) => path.relative(stills, file))).toEqual(["frame-0-90004.png", "frame-1-90012.png", "frame-2-90020.png", "frame-3-90029.png", "frame-4-90037.png", "frame-5-90045.png"]);
    // The middle of each sixth, then the playhead back where it was.
    expect(calls().filter((call) => call[0] === "SetCurrentTimecode").map((call) => call[2])).toEqual([
      "01:00:00:04",
      "01:00:00:12",
      "01:00:00:20",
      "01:00:01:04",
      "01:00:01:12",
      "01:00:01:20",
      "01:00:00:00",
    ]);
    expect(calls().filter((call) => call[0] === "SetCurrentTimeline")).toEqual([
      ["SetCurrentTimeline", "Edit"],
      ["SetCurrentTimeline", "AI - Cut"],
    ]);
    // With the main timeline open, its stills are its own.
    expect((await mainTimelineStills(setup().connection, project, stills, 1)).timeline).toBe("Edit");
  });

  it.skipIf(!ffmpeg)("shows moments of a media file, and finds its silences", async () => {
    const { tool, dir } = setup();
    const file = path.join(dir, "talk.mkv");
    // One second of tone, two of silence, one of tone, with a picture.
    execFileSync(ffmpeg!, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=4",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-filter_complex", "[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]",
      "-map", "0:v", "-map", "[a]", "-shortest", file,
    ]);
    const frames = await tool<{ frames: { ok: boolean }[] }>("view_frames", { file, seconds: [0.5, 3] });
    expect(frames.json.frames.map((frame) => frame.ok)).toEqual([true, true]);
    expect(frames.images).toHaveLength(2);

    const silences = await tool<{ duration: number; silences: [number, number][]; speech: [number, number][] }[]>("find_silences", { files: [file, path.join(dir, "gone.wav")] });
    const [found, missing] = silences.json;
    expect(found!.silences).toHaveLength(1);
    const [start, end] = found!.silences[0]!;
    expect(start).toBeCloseTo(1.1, 1);
    expect(end).toBeCloseTo(2.9, 1);
    expect(found!.speech).toHaveLength(2);
    expect(missing).toMatchObject({ error: expect.stringContaining("There is no file") });

    // The same talk at a festival: bass under it all the time, its peaks 18 dB over the silence threshold.
    const festival = path.join(dir, "festival.wav");
    execFileSync(ffmpeg!, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=1000:duration=1",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
      "-f", "lavfi", "-i", "sine=frequency=1000:duration=1",
      "-f", "lavfi", "-i", "anoisesrc=color=brown:amplitude=1:sample_rate=44100:duration=4:seed=7",
      "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[talk];[3:a]lowpass=f=150,volume=-12dB[bass];[talk][bass]amix=inputs=2:normalize=0[a]",
      "-map", "[a]", festival,
    ]);
    type Found = { silences: [number, number][] }[];
    expect((await tool<Found>("find_silences", { files: [festival] })).json[0]!.silences).toEqual([]);
    const [band] = (await tool<Found>("find_silences", { files: [festival], speech_band: true })).json;
    expect(band!.silences).toHaveLength(1);
    expect(band!.silences[0]![0]).toBeCloseTo(1.1, 1);
    expect(band!.silences[0]![1]).toBeCloseTo(2.9, 1);
  });

  it.skipIf(!ffmpeg)("says which clips it added have their sound on one channel only, as a mic plugged into one side records it", async () => {
    const media = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-mic-"));
    const stereo = (file: string, right: string) =>
      execFileSync(ffmpeg!, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-f", "lavfi", "-i", right, "-filter_complex", "[0:a][1:a]amerge=inputs=2", path.join(media, file)]);
    stereo("mic.wav", "anullsrc=r=44100:cl=mono:d=1");
    stereo("both.wav", "sine=frequency=300:duration=1");
    const clips = ["mic", "both"].map((id) => ({ id, name: `${id}.wav`, path: path.join(media, `${id}.wav`) }));
    const { tool } = setup({ ...STATE, media: { name: "Master", clips } });
    const added = await tool("add_clips", { timeline: "AI - Cut", clips: [{ media: "mic", type: "audio" }, { media: "both", type: "audio" }, { media: "mic", type: "audio" }] });
    expect(added.json).toMatchObject({ one_channel: [{ media: "mic", channel: 1, item_ids: ["added-0", "added-2"] }] });
  });

  it("finds media however an accent is spelled, without unicodedata, which Resolve's Python can't load", async () => {
    // "é" as one character, and as "e" and an accent, as macOS spells file names.
    const cafe = { id: "m3", name: "Cafe\u0301.wav", path: "D:/Music/Cafe\u0301.wav", props: { Type: "Audio" } };
    const { tool } = setup({ ...STATE, media: { ...STATE.media, clips: [...STATE.media.clips, cafe] } });
    for (const search of ["caf\u00e9", "Cafe\u0301"]) {
      expect((await tool<{ clips: { id: string }[] }>("list_media", { search })).json.clips.map((clip) => clip.id)).toEqual(["m3"]);
    }
  });

  it("names, switches and locks tracks, adding missing ones", async () => {
    const { tool, calls } = setup();
    const result = await tool("set_tracks", {
      timeline: "AI - Cut",
      tracks: [{ type: "video", index: 2, name: "Titles", locked: true }, { type: "subtitle", index: 1, locked: true }],
    });
    expect(result.json).toMatchObject({ refused: ["subtitle 1: locked"] });
    expect(calls()).toEqual([
      // Resolve turns tracks on or off and locks them only on the timeline it has open.
      ["SetCurrentTimeline", "AI - Cut"],
      ["AddTrack", "AI - Cut", "video"],
      ["SetTrackName", "video", 2, "Titles"],
      ["SetTrackLock", "video", 2, true],
      ["AddTrack", "AI - Cut", "subtitle"],
      ["SetTrackLock", "subtitle", 1, true],
    ]);
  });

  it("removes markers by frame and by color", async () => {
    const { tool } = setup();
    expect((await tool("remove_markers", { timeline: "AI - Cut", frames: [10, 99], color: "Red" })).json).toEqual({
      timeline: "AI - Cut",
      removed: 3,
      no_marker_at: [99],
    });
  });

  describe("titles", () => {
    type Read = { video: { name: string; items: { id: string; start: number; end: number }[] }[] };
    /** Each video track's name and its clips as [id, start, end], read back from Resolve. */
    const videoOf = async (tool: ReturnType<typeof setup>["tool"], timeline: string) =>
      (await tool<Read>("get_timeline", { timeline, track_type: "video" })).json.video.map((track) => [track.name, track.items.map(({ id, start, end }) => [id, start, end])]);

    it("adds a Text+ title with its text from a frame for a length, on a Titles track on top, moving no other clip", async () => {
      const { tool, calls } = setup({ ...STATE, persist: true });
      const result = await tool("add_title", { timeline: "AI - Cut", text: "Hello", frame: 90010, duration: 50, size: 0.1 });
      expect(result.json).toMatchObject({ id: "title-1", track: 2, start: 90010, end: 90060 });
      expect(await videoOf(tool, "AI - Cut")).toEqual([
        ["Video 1", [["i2", 90000, 90025], ["i3", 90025, 90050]]],
        ["Titles", [["title-1", 90010, 90060]]],
      ]);
      expect(calls()).toContainEqual(["SetInput", "title-1", "StyledText", "Hello"]);
      expect(calls()).toContainEqual(["SetInput", "title-1", "Size", 0.1]);
      // The playhead is back where it was.
      expect(calls().at(-1)).toEqual(["SetCurrentTimecode", "AI - Cut", "01:00:00:00"]);
    });

    it("adds a title to a new, empty timeline, at a frame past its end, for Resolve's standard 5 seconds", async () => {
      const { tool } = setup({ ...STATE, persist: true });
      const created = await tool<{ id: string }>("create_timeline", { name: "Promo" });
      const result = await tool("add_title", { timeline: created.json.id, text: "Soon", frame: 90100 });
      expect(result.json).toMatchObject({ timeline: "Promo", start: 90100, end: 90225 });
      expect(await videoOf(tool, "Promo")).toEqual([
        ["Video 1", []],
        ["Titles", [["title-1", 90100, 90225]]],
      ]);
    });

    it("says when the title isn't installed, apart from when no title goes in at all, and leaves nothing behind", async () => {
      const { tool } = setup({ ...STATE, persist: true });
      expect(await refusal(tool("add_title", { timeline: "AI - Cut", text: "Hi", title: "Brand Lower Third" }))).toBe(
        'refused: Resolve has no Fusion title "Brand Lower Third". Install it, or pass the name its Effects library lists under Titles.',
      );
      expect(await videoOf(tool, "AI - Cut")).toEqual([["Video 1", [["i2", 90000, 90025], ["i3", 90025, 90050]]]]);
      expect(await refusal(setup({ ...STATE, titles: [] }).tool("add_title", { timeline: "AI - Cut", text: "Hi", title: "Brand Lower Third" }))).toBe(
        "refused: Resolve couldn't insert a title, not even Text+. Is a video track locked?",
      );
    });

    it("puts a title over a locked Titles track on a new Titles track, moving nothing", async () => {
      const state = structuredClone(STATE);
      Object.assign(state.project.timelines[1]!, { video: [...state.project.timelines[1]!.video, []], track_names: { "video 2": "Titles" }, tracks_locked: ["video 2"] });
      for (const [name, text] of [["add_title", "Hello"], ["add_animated_title", "Maya Jensen"]]) {
        const { tool } = setup({ ...state, persist: true });
        expect((await tool(name!, { timeline: "AI - Cut", text, frame: 90010, duration: 175 })).json, name).toMatchObject({ track: 3, start: 90010, end: 90185 });
        expect(await videoOf(tool, "AI - Cut")).toEqual([
          ["Video 1", [["i2", 90000, 90025], ["i3", 90025, 90050]]],
          ["Titles", []],
          ["Titles", [["title-1", 90010, 90185]]],
        ]);
      }
    });

    it("places titles where asked on a drop-frame timeline, at 29.97 and 59.94, from the frame or the playhead, moving nothing", async () => {
      // SMPTE drop-frame timecode skips the first 2 frame numbers (4 at 59.94) of each minute but every tenth: 01:00:00;00
      // is frame 107892 at 29.97 and 215784 at 59.94. The cut is 3000 frames (6000) long, ending at 01:01:40;02 (;04).
      const rates = [
        { settings: { timelineFrameRate: 29.97, timelineDropFrameTimecode: "1" }, start: 107892, end: 110892, last: "01:01:40;02", playhead: "01:01:00;02", at: 109692, five: 150 },
        { settings: { timelineFrameRate: "59.94 DF" }, start: 215784, end: 221784, last: "01:01:40;04", playhead: "01:01:00;04", at: 219384, five: 300 },
      ];
      for (const { settings, start, end, last, playhead, at, five } of rates) {
        const state = structuredClone(STATE);
        Object.assign(state.project.timelines[1]!, { settings, start_timecode: "01:00:00;00", playhead, video: [[{ id: "i2", start, end, media: "m1" }]] });
        const { tool, calls } = setup({ ...state, persist: true });
        expect((await tool("add_title", { timeline: "AI - Cut", text: "Hello", frame: start + 10, duration: 50 })).json).toMatchObject({ start: start + 10, end: start + 60 });
        // In at the cut's end, where it pushes nothing later.
        expect(calls()).toContainEqual(["InsertFusionTitleIntoTimeline", "AI - Cut", "Text+", last]);
        expect((await tool("add_title", { timeline: "AI - Cut", text: "Here" })).json).toMatchObject({ start: at, end: at + five });
        expect(await videoOf(tool, "AI - Cut")).toEqual([
          ["Video 1", [["i2", start, end]]],
          ["Titles", [["title-1", start + 10, start + 60], ["title-2", at, at + five]]],
        ]);
      }
    });
  });

  it("grades clips with a LUT, a CDL, or another clip's grade", async () => {
    const { tool, calls } = setup();
    const result = await tool("set_color", {
      timeline: "AI - Cut",
      item_ids: ["i3"],
      copy_from: "i2",
      lut: "Film.3dl",
      cdl: { slope: 1.1, offset: [0, 0, 0.01], saturation: 0.9 },
    });
    expect(result.json).toMatchObject({ refused: ["i3: lut"] });
    expect(calls()).toEqual([
      ["CopyGrades", "i2", ["i3"]],
      ["SetLUT", "i3", 1, "Film.3dl"],
      ["SetCDL", "i3", { NodeIndex: 1, Slope: "1.1 1.1 1.1", Offset: "0.0 0.0 0.01", Power: "1 1 1", Saturation: 0.9 }],
    ]);
  });

  it("files media into a bin and labels it, without deleting", async () => {
    const { tool, calls } = setup();
    const result = await tool("organize_media", { media_ids: ["m1"], bin: "Selects/Best", clip_color: "Rainbow", flag: "Green", metadata: { Comments: "Good" } });
    expect(result.json).toMatchObject({ clips: 1, moved_to: "Best", refused: ["m1: clip_color"] });
    expect(calls()).toEqual([
      ["AddSubFolder", "Master", "Selects"],
      ["AddSubFolder", "Selects", "Best"],
      ["MoveClips", ["m1"], "Best"],
      ["SetClipColor", "m1", "Rainbow"],
      ["AddFlag", "m1", "Green"],
      ["SetMetadata", "m1", { Comments: "Good" }],
    ]);
  });

  it("lists render options", async () => {
    const { tool } = setup();
    expect((await tool("render_options", { format: "mp4" })).json).toMatchObject({
      presets: ["H.264 Master", "YouTube - 1080p"],
      codecs: { format: "mp4", codecs: { "H.264": "H264" } },
    });
  });

  it("renders into the working folder, named after the timeline, and puts Resolve back", async () => {
    const { tool, project, calls } = setup();
    const result = await tool<{ file: string; timeline: string }>("render_timeline", { timeline: "AI - Cut", width: 1080, height: 1920, from_frame: 90000, to_frame: 90024 });
    expect(result.json).toMatchObject({ file: path.join(project, "renders", "AI - Cut.mp4"), timeline: "AI - Cut" });
    expect(fs.readFileSync(result.json.file, "utf8")).toBe("rendered");
    const log = calls();
    expect(log).toContainEqual(["SetCurrentRenderFormatAndCodec", "mp4", "H264"]);
    expect(log).toContainEqual([
      "SetRenderSettings",
      { TargetDir: path.join(project, "renders"), CustomName: "AI - Cut", SelectAllFrames: false, MarkIn: 90000, MarkOut: 90024, ExportVideo: true, ExportAudio: true, FormatWidth: 1080, FormatHeight: 1920 },
    ]);
    // Back to the timeline and render format that were set before.
    expect(log.slice(-4)).toEqual([
      ["DeleteRenderJob", "job-1"],
      ["LoadRenderPreset", "Linker-Edit restore"],
      ["SetCurrentRenderFormatAndCodec", "mov", "ProRes422HQ"],
      ["SetCurrentTimeline", "Edit"],
    ]);
  });

  it("stops a render when the user stops the turn, and still puts Resolve back", async () => {
    const { tool, project, calls } = setup();
    const stopped = new AbortController();
    stopped.abort();
    expect(await refusal(tool("render_timeline", { timeline: "AI - Cut" }, { signal: stopped.signal }))).toBe("Render stopped by the user.");
    expect(calls().map((call) => call[0])).toContain("StopRendering");
    expect(calls().at(-1)).toEqual(["SetCurrentTimeline", "Edit"]);
    expect(fs.existsSync(path.join(project, "renders", "AI - Cut.mp4"))).toBe(false);
  });

  it.skipIf(!ffmpeg)("meets a loudness target after rendering, with a limiter where peaks need one, and the picture untouched", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-loudness-"));
    const make = (name: string, audio: string) => {
      const file = path.join(dir, name);
      execFileSync(ffmpeg!, [
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=10",
        "-f", "lavfi", "-i", `aevalsrc='${audio}':s=48000:d=10`,
        "-map", "0:v", "-map", "1:a", "-ac", "2", "-c:v", "libx264", "-c:a", "aac", "-b:a", "192k",
        // A timecode track, as Resolve's renders have.
        "-timecode", "01:00:00:00", "-write_tmcd", "1", file,
      ]);
      return file;
    };
    const picture = (file: string) => execFileSync(ffmpeg!, ["-hide_banner", "-loglevel", "error", "-i", file, "-map", "0:v", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    type Measured = { lufs: number; true_peak: number };
    type Rendered = { file: string; loudness: { before: Measured; after: Measured; normalization: string } };

    // A quiet tone that gets louder every three seconds: one gain change brings it to -14 LUFS.
    const quiet = make("quiet.mp4", "0.02*(1+gt(mod(t,6),3))*sin(2*PI*440*t)");
    const evened = await setup({ ...STATE, render_source: quiet }).tool<Rendered>("render_timeline", { timeline: "AI - Cut", loudness: { lufs: -14 } });
    const { before, after, normalization } = evened.json.loudness;
    expect(before.lufs).toBeLessThan(-30);
    expect(Math.abs(after.lufs - -14)).toBeLessThanOrEqual(0.5);
    expect(after.true_peak).toBeLessThanOrEqual(-1);
    expect(normalization).toBe("linear");
    expect(picture(evened.json.file)).toBe(picture(quiet));

    // A quiet bed with a loud click every two seconds: one gain change would push the clicks past -1 dBTP.
    const clicks = make("clicks.mp4", "0.03*sin(2*PI*440*t)+lt(mod(t,2),0.01)*0.9*sin(2*PI*2000*t)");
    const limited = await setup({ ...STATE, render_source: clicks }).tool<Rendered>("render_timeline", { timeline: "AI - Cut", loudness: { lufs: -14, true_peak: -1 } });
    const loud = limited.json.loudness.before;
    expect(loud.true_peak + (-14 - loud.lufs)).toBeGreaterThan(-1);
    expect(Math.abs(limited.json.loudness.after.lufs - -14)).toBeLessThanOrEqual(0.5);
    expect(limited.json.loudness.after.true_peak).toBeLessThanOrEqual(-1);
    expect(limited.json.loudness.normalization).toBe("dynamic");
    expect(picture(limited.json.file)).toBe(picture(clicks));

    expect(await refusal(setup().tool("render_timeline", { loudness: { lufs: 3 } }))).toMatch(/^loudness takes lufs/);
  }, 60_000);

  it("renders audio only, and with a preset", async () => {
    const { tool, calls } = setup();
    const audio = await tool<{ file: string }>("render_timeline", { timeline: "t2", audio_only: true, name: "mix" });
    expect(path.basename(audio.json.file)).toBe("mix.wav");
    expect(calls()).toContainEqual(["SetCurrentRenderFormatAndCodec", "wav", "LinearPCM"]);
    expect(calls().find((call) => call[0] === "SetRenderSettings")![1]).toMatchObject({ ExportVideo: false, ExportAudio: true });
    expect(await refusal(tool("render_timeline", { preset: "Nope" }))).toMatch(/no render preset "Nope"/);
    expect(await refusal(tool("render_timeline", { format: "mp4", codec: "ProRes" }))).toMatch(/no codec "ProRes" for mp4/);
  });

  it("detects scene cuts", async () => {
    const { tool } = setup();
    expect((await tool("detect_scene_cuts", { timeline: "AI - Cut" })).json).toMatchObject({ timeline: "AI - Cut", clips_before: 2, clips_after: 2 });
  });

  describe("animated titles", () => {
    const lowerThird = { timeline: "AI - Cut", text: "Maya Jensen", subtitle: "Founder, Northwind Studio", frame: 90010, duration: 175 };

    it("adds a lower third as a Text+ title at the frame and length asked for, on a new Titles track on top, with the design built in", async () => {
      const { tool, calls, dir } = setup({ ...STATE, persist: true });
      const result = await tool<Record<string, unknown>>("add_animated_title", lowerThird);
      expect(result.json).toEqual({
        timeline: "AI - Cut",
        id: "title-1",
        track: 2,
        start: 90010,
        end: 90185,
        design: "lower_third",
        lines: ["Maya Jensen", "Founder, Northwind Studio"],
        check: "Look with view_frames at 90028, 90097, 90173: in place after the way in, the middle, and the last frame before the way out.",
      });
      expect(calls().filter((call) => !BUILDING.has(call[0] as string))).toEqual([
        ["SetCurrentTimeline", "AI - Cut"],
        ["AddTrack", "AI - Cut", "video"],
        ["SetTrackName", "video", 2, "Titles"],
        // In at the timeline's end, where it pushes nothing later, then made its length and moved into place.
        ["SetCurrentTimecode", "AI - Cut", "01:00:02:00"],
        ["InsertFusionTitleIntoTimeline", "AI - Cut", "Text+", "01:00:02:00"],
        // Resolve made it 125 frames with 10000 to spare; 50 more leave 9950.
        ["SetRightOffset", "title-1", 9950],
        ["MoveItems", "AI - Cut", ["title-1"], { trackIndex: 2, startFrame: 90010 }],
        ["Delete", "title-1", "Template"],
        ["SetCurrentTimecode", "AI - Cut", "01:00:00:00"],
      ]);
      const read = await tool<{ video: { items: { id: string; start: number; end: number }[] }[] }>("get_timeline", { timeline: "AI - Cut", track_type: "video" });
      expect(read.json.video.map((track) => track.items.map(({ id, start, end }) => [id, start, end]))).toEqual([
        [["i2", 90000, 90025], ["i3", 90025, 90050]],
        [["title-1", 90010, 90185]],
      ]);
      // The design's tools, each by its name, in place of the Text+ the title came with, and showing in MediaOut1.
      const comp = compOf(dir, "title-1");
      expect(comp.tools).toMatchObject({ Text: "TextPlus", Subtitle: "TextPlus", Stretcher: "KeyStretcher", MediaOut1: "MediaOut" });
      expect(comp.tools.Template).toBeUndefined();
      expect(comp.links).toMatchObject({ "MediaOut1.Input": "Stretcher", "TextMove.Input": "Text", "TextMerge.Foreground": "TextMove" });
      expect(comp.values).toMatchObject({ "Text.StyledText": "Maya Jensen", "Subtitle.StyledText": "Founder, Northwind Studio", "Stretcher.SourceEnd": 175 });
      // It slides in: the text's Center moves along a path, whose Y has the keyframes.
      expect(comp.tools[comp.links["TextMove.Center"]!]).toBe("XYPath");
      expect(comp.tools[comp.links[`${comp.links["TextMove.Center"]}.Y`]!]).toBe("BezierSpline");
      expect(new Set(Object.values(comp.tags).map((tag) => tag.LinkerEdit))).toEqual(new Set(["LinkerTitle"]));
    });

    it("uses a design saved a moment before, without Resolve restarting, and keeps it in Resolve's titles for the user", async () => {
      const { tool, dir, calls } = setup({ ...STATE, persist: true });
      const saved = await tool<{ design: Record<string, unknown>; files: { json: string; setting: string } }>("save_design", {
        name: "Northwind Card",
        based_on: "title",
        font: "Poppins",
        accent: "#1E90FF",
        enter: { motion: "pop" },
      });
      expect(saved.json.design).toMatchObject({ kind: "title", name: "Northwind Card", font: "Poppins", align: "center", accent: "#1E90FF", enter: { scale: 0.8 } });
      expect(saved.json.files).toEqual({ json: path.join(dir, "Titles", "Linker AI", "Northwind Card.json"), setting: path.join(dir, "Titles", "Linker AI", "Northwind Card.setting") });
      expect(fs.readFileSync(saved.json.files.setting, "utf8")).toContain('Font = Input { Value = "Poppins", },');
      expect(calls()).toEqual([]);

      const result = await tool<Record<string, unknown>>("add_animated_title", { ...lowerThird, design: "northwind card", text: "Day one", subtitle: undefined });
      expect(result.json).toMatchObject({ design: "Northwind Card", lines: ["DAY ONE"] });
      const comp = compOf(dir, "title-1");
      expect(comp.values["Text.Font"]).toBe("Poppins");
      expect(comp.tools[comp.links["TextMove.Size"]!]).toBe("BezierSpline");
      // Changing it keeps what it had and changes what is passed.
      const changed = await tool<{ design: Record<string, unknown> }>("save_design", { name: "Northwind Card", size: 0.07 });
      expect(changed.json.design).toMatchObject({ font: "Poppins", size: 0.07, accent: "#1E90FF" });
    });

    it("shares the Titles track on top with titles at other times, and adds a track for one at the same time", async () => {
      const state = structuredClone(STATE);
      const cut = state.project.timelines[1] as { video: object[][]; track_names?: object };
      cut.video.push([{ id: "earlier", start: 90000, end: 90100, media: "m1" }]);
      cut.track_names = { "video 2": "Titles" };
      const { tool, calls } = setup(state);
      const later = await tool<{ track: number }>("add_animated_title", { ...lowerThird, frame: 90100 });
      expect(later.json.track).toBe(2);
      expect(calls().filter((call) => call[0] === "AddTrack")).toEqual([]);
      const during = await tool<{ track: number; design: string }>("add_animated_title", { ...lowerThird, frame: 90050, design: "title", text: "Day one" });
      expect(during.json).toMatchObject({ track: 3, design: "title" });
      expect(calls()).toContainEqual(["SetTrackName", "video", 3, "Titles"]);
    });

    it("says when Resolve didn't make the title as long as asked, and refuses when it can't move it into place or the design didn't take", async () => {
      const { tool } = setup({ ...STATE, title_extends: 0 });
      const result = await tool<{ notes: string[]; start: number; end: number }>("add_animated_title", lowerThird);
      expect(result.json).toMatchObject({ start: 90010, end: 90135 });
      expect(result.json.notes).toEqual([
        "Resolve made the title at frame 90010 125 frames long, not 175. It still comes in at its start and goes at its end: drag its end in Resolve for another length.",
      ]);
      // A Resolve that can't move clips: the title it put at the timeline's end is taken off again.
      const { tool: old, calls: oldCalls } = setup({ ...STATE, resolve_before_21_1_2: true });
      expect(await refusal(old("add_animated_title", lowerThird))).toBe(
        "refused: Resolve couldn't move a title to frame 90010 on video track 2, so it isn't added. That needs Resolve 21.1.2 or later, and room on the track.",
      );
      expect(oldCalls()).toContainEqual(["DeleteClips", "AI - Cut", ["title-1"], false]);
      // A Fusion without the design's last tool: the title stays the Text+ it came as, without the tools that were made.
      const { tool: other, calls, dir } = setup({ ...STATE, persist: true, unknown_types: ["KeyStretcher"] });
      expect(await refusal(other("add_animated_title", lowerThird))).toBe(
        "Resolve added a Text+ title at frame 90010 (id title-1) but didn't take the design into it. Fusion didn't make Stretcher. Take it off with remove_clips.",
      );
      expect(calls()).not.toContainEqual(["Delete", "title-1", "Template"]);
      expect(compOf(dir, "title-1").links).toEqual({ "MediaOut1.Input": "Template" });
    });

    it("says which of the design's tools and inputs the Fusion it went into doesn't have", async () => {
      const { tool } = setup({ ...STATE, unknown_types: ["RectangleMask"], lacking: { TextPlus: ["ExtendHorizontal4", "Level4"] } });
      const result = await tool<Record<string, unknown>>("add_animated_title", lowerThird);
      expect(result.json).toMatchObject({
        missing_tools: ["AccentShape", "AccentClip", "TextClip", "SubtitleClip"],
        unknown_inputs: { Text: ["Level4", "ExtendHorizontal4"], Subtitle: ["Level4", "ExtendHorizontal4"] },
      });
      const { tool: whole } = setup();
      expect(Object.keys((await whole<Record<string, unknown>>("add_animated_title", lowerThird)).json)).not.toContain("missing_tools");
    });

    it("refuses before adding or saving anything what it can't make, and says why", async () => {
      const { tool, dir, calls } = setup();
      expect(await refusal(tool("add_animated_title", { ...lowerThird, frame: undefined }))).toMatch(/^Pass frame/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, frame: 10 }))).toBe("frame counts on the timeline, which starts at frame 90000.");
      expect(await refusal(tool("add_animated_title", { ...lowerThird, duration: 0 }))).toMatch(/^duration is a whole number/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, design: "spin" }))).toBe('There is no design "spin". Titles: lower_third, title. Captions: clean, highlight, pop, boxed.');
      expect(await refusal(tool("add_animated_title", { ...lowerThird, position: 2 }))).toBe("position is a number from 0 to 1.");
      expect(await refusal(tool("add_animated_title", { ...lowerThird, text: "word ".repeat(60) }))).toMatch(/^The text doesn't fit/);
      expect(await refusal(tool("save_design", { name: "Title", font: "Poppins" }))).toBe('Title is a stock design. Give yours its own name, with based_on: "Title".');
      expect(await refusal(tool("save_design", { name: "a/b" }))).toMatch(/^name is up to 60 characters/);
      expect(await refusal(tool("save_design", { name: "Mine", based_on: "nope" }))).toMatch(/^There is no design "nope"/);
      expect(await refusal(tool("save_design", { name: "Mine", enter: { motion: "spin" } }))).toMatch(/^enter motion is one of/);
      expect(calls().filter((call) => call[0] !== "SetCurrentTimeline")).toEqual([]);
      expect(fs.existsSync(path.join(dir, "Titles"))).toBe(false);
    });
  });

  describe("Fusion graphs", () => {
    // A card that grows in over a background, on a clip of its own.
    const card = {
      tools: {
        Back: { type: "Background", inputs: { TopLeftRed: 0.1, TopLeftGreen: 0.1, TopLeftBlue: 0.2, Gradient: { gradient: [[0, [0, 0, 0, 1]], [1, [1, 1, 1, 1]]] } } },
        Box: { type: "sRectangle", inputs: { Width: { keys: [[0, 0], [12, 0.6]], ease: "ease_out" }, Height: 0.2, Red: 1 } },
        Shape: { type: "sRender", inputs: { Input: { from: "Box" } } },
        Over: { type: "Merge", inputs: { Background: { from: "Back" }, Foreground: { from: "Shape" } } },
      },
      output: "Over",
      controls: [{ tool: "Box", input: "Red", name: "Box red" }],
    };
    // A zoom into a clip's own picture.
    const punchIn = {
      tools: { Zoom: { type: "Transform", inputs: { Input: { from: "MediaIn1" }, Size: { keys: [[0, 1], [12, 1.2]] } } } },
      output: "Zoom",
      controls: [{ tool: "Zoom", input: "Angle", name: "Tilt" }],
    };

    it("builds a graph tool by tool on a Fusion clip of its own, at the frame and length asked for, on a new Graphics track on top", async () => {
      const { tool, calls, dir } = setup({ ...STATE, persist: true });
      const result = await tool<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", graph: card, target: { frame: 90010, duration: 60 } });
      expect(result.json).toEqual({
        timeline: "AI - Cut",
        id: "title-1",
        track: 2,
        start: 90010,
        end: 90070,
        check: "Look with view_frames at 90010, 90022, 90069: the first frame, the keyframes and the last.",
      });
      expect(calls().filter((call) => !BUILDING.has(call[0] as string))).toEqual([
        ["SetCurrentTimeline", "AI - Cut"],
        ["AddTrack", "AI - Cut", "video"],
        ["SetTrackName", "video", 2, "Graphics"],
        ["SetCurrentTimecode", "AI - Cut", "01:00:02:00"],
        ["InsertFusionTitleIntoTimeline", "AI - Cut", "Text+", "01:00:02:00"],
        ["SetRightOffset", "title-1", 10065],
        ["MoveItems", "AI - Cut", ["title-1"], { trackIndex: 2, startFrame: 90010 }],
        ["Delete", "title-1", "Template"],
        ["SetCurrentTimecode", "AI - Cut", "01:00:00:00"],
      ]);
      const comp = compOf(dir, "title-1");
      expect(comp.tools).toEqual({ MediaOut1: "MediaOut", Back: "Background", Box: "sRectangle", Shape: "sRender", Over: "Merge", BezierSpline1: "BezierSpline" });
      expect(comp.links).toEqual({ "MediaOut1.Input": "Over", "Shape.Input": "Box", "Over.Background": "Back", "Over.Foreground": "Shape", "Box.Width": "BezierSpline1" });
      // A generator renders at the timeline's size, for as long as the clip.
      expect(comp.values).toMatchObject({ "Back.TopLeftRed": 0.1, "Box.Height": 0.2, "Back.UseFrameFormatSettings": 1, "Shape.GlobalOut": 20000 });
      // Keyframes at their frames, easing out: the handles leave the first key fast and reach the last slowly.
      expect(comp.keys["Box.Width"]).toEqual({ 0: 0, 12: 0.6 });
      expect(comp.splines.BezierSpline1).toEqual({ 0: { 1: 0, RH: { 1: 4, 2: 0.4 } }, 12: { 1: 0.6, LH: { 1: 8, 2: 0.6 } } });
      expect(comp.tags.Over).toEqual({ LinkerEdit: "LinkerFusion" });
      // Only Fusion's Lua makes a gradient.
      expect(calls()).toContainEqual(["Execute", "title-1", 'comp:FindTool("Back"):SetInput("Gradient", Gradient { Colors = { [0] = { 0, 0, 0, 1 }, [1] = { 1, 1, 1, 1 } } })']);
    });

    it("builds a graph into a clip's own comp between its picture and MediaOut1", async () => {
      const { tool, dir } = setup({ ...STATE, persist: true });
      const added = await tool<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", graph: punchIn, values: { Tilt: 4 }, target: { clip: "i2" } });
      expect(added.json).toEqual({
        timeline: "AI - Cut",
        id: "i2",
        effect: "added",
        start: 90000,
        end: 90025,
        check: "Look with view_frames at 90000, 90012, 90024: the first frame, the keyframes and the last.",
      });
      // The picture reaches the graph through its PipeRouter, ClipIn.
      const comp = compOf(dir, "i2");
      expect(comp.tools).toMatchObject({ MediaIn1: "MediaIn", MediaOut1: "MediaOut", ClipIn: "PipeRouter", Zoom: "Transform" });
      expect(comp.links).toMatchObject({ "ClipIn.Input": "MediaIn1", "Zoom.Input": "ClipIn", "MediaOut1.Input": "Zoom" });
      expect(comp.values["Zoom.Angle"]).toBe(4);
      expect(comp.keys["Zoom.Size"]).toEqual({ 0: 1, 12: 1.2 });
      // A graph that doesn't read the picture covers it, and says so.
      const covering = await tool<{ notes: string[] }>("add_fusion", { timeline: "AI - Cut", graph: card, target: { clip: "i3" } });
      expect(covering.json.notes).toEqual(["The graph doesn't read MediaIn1, so the clip's own picture doesn't show."]);
    });

    it("replaces the clip's earlier effect where it was, after the user's own tools", async () => {
      const state = structuredClone(STATE);
      // The user graded the clip in its comp, then an earlier add_fusion put its zoom after the grade.
      Object.assign(state.project.timelines[1]!.video[0]![0]!, {
        fusion: true,
        comp: [["MediaIn1", "MediaIn"], ["Grade", "ColorCorrector"], ["ClipIn", "PipeRouter"], ["Zoom", "Transform"], ["MediaOut1", "MediaOut"]],
        links: { "Grade.Input": "MediaIn1", "ClipIn.Input": "Grade", "Zoom.Input": "ClipIn", "MediaOut1.Input": "Zoom" },
        tags: { ClipIn: { LinkerEdit: "LinkerFusion" }, Zoom: { LinkerEdit: "LinkerFusion" } },
      });
      const { tool, calls, dir } = setup({ ...state, persist: true });
      const again = await tool<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", graph: punchIn, target: { clip: "i2" } });
      expect(again.json).toMatchObject({ effect: "replaced the clip's earlier add_fusion effect" });
      expect(calls().filter((call) => call[0] === "Delete")).toEqual([
        ["Delete", "i2", "ClipIn"],
        ["Delete", "i2", "Zoom"],
      ]);
      const comp = compOf(dir, "i2");
      expect(comp.tools).toEqual({ MediaIn1: "MediaIn", Grade: "ColorCorrector", MediaOut1: "MediaOut", ClipIn: "PipeRouter", Zoom: "Transform", BezierSpline1: "BezierSpline" });
      expect(comp.links).toMatchObject({ "Grade.Input": "MediaIn1", "ClipIn.Input": "Grade", "Zoom.Input": "ClipIn", "MediaOut1.Input": "Zoom" });
      // v2026.12.04 pasted its effect as one untagged group under the graph's name.
      const older = structuredClone(STATE);
      Object.assign(older.project.timelines[1]!.video[0]![0]!, {
        fusion: true,
        comp: [["MediaIn1", "MediaIn"], ["Grade", "ColorCorrector"], ["LinkerFusion", "GroupOperator"], ["MediaOut1", "MediaOut"]],
        links: { "Grade.Input": "MediaIn1", "LinkerFusion.Input": "Grade", "MediaOut1.Input": "LinkerFusion" },
      });
      const { tool: upgraded, dir: upgradedDir } = setup({ ...older, persist: true });
      const replaced = await upgraded<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", graph: punchIn, target: { clip: "i2" } });
      expect(replaced.json).toMatchObject({ effect: "replaced the clip's earlier add_fusion effect" });
      const upgradedComp = compOf(upgradedDir, "i2");
      expect(upgradedComp.tools).toEqual({ MediaIn1: "MediaIn", Grade: "ColorCorrector", MediaOut1: "MediaOut", ClipIn: "PipeRouter", Zoom: "Transform", BezierSpline1: "BezierSpline" });
      expect(upgradedComp.links).toMatchObject({ "ClipIn.Input": "Grade", "MediaOut1.Input": "Zoom" });
      // When Fusion doesn't take the new one, the picture goes back to MediaOut1 rather than leaving the clip black.
      const { tool: failing, dir: failedDir } = setup({ ...state, persist: true, unknown_types: ["Transform"] });
      expect(await refusal(failing("add_fusion", { timeline: "AI - Cut", graph: punchIn, target: { clip: "i2" } }))).toBe(
        "Resolve didn't take the graph into clip i2's Fusion composition. Fusion didn't make Zoom. Its earlier add_fusion effect is gone; the clip shows its picture as it was before that.",
      );
      const left = compOf(failedDir, "i2");
      expect(left.tools).toEqual({ MediaIn1: "MediaIn", Grade: "ColorCorrector", MediaOut1: "MediaOut" });
      expect(left.links).toEqual({ "Grade.Input": "MediaIn1", "MediaOut1.Input": "Grade" });
    });

    it("says which tools Fusion didn't make and which inputs it doesn't have", async () => {
      const { tool } = setup({ ...STATE, unknown_types: ["Fuse.Glitchy"], lacking: { Transform: ["Sizee"] } });
      const graph = {
        tools: {
          Glitch: { type: "Fuse.Glitchy", inputs: { Input: { from: "MediaIn1" } } },
          Move: { type: "Transform", inputs: { Input: { from: "Glitch" }, Sizee: 1.2, Angle: 3 } },
        },
        output: "Move",
      };
      const result = await tool<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", graph, target: { clip: "i2" } });
      expect(result.json).toMatchObject({ missing_tools: ["Glitch"], unknown_inputs: { Move: ["Sizee"] } });
    });

    it("saves a graph as a design, in Resolve's effects when it reads a clip's picture, and places it by name with values", async () => {
      const { tool, dir, calls } = setup({ ...STATE, persist: true });
      const saved = await tool<Record<string, unknown>>("save_design", { name: "Punch In", graph: punchIn });
      expect(saved.json).toMatchObject({
        design: "Punch In",
        kind: "graph",
        controls: ["Tilt"],
        files: { json: path.join(dir, "Titles", "Linker AI", "Punch In.json"), setting: path.join(dir, "Effects", "Linker AI", "Punch In.setting") },
      });
      expect(calls()).toEqual([]);
      const placed = await tool<Record<string, unknown>>("add_fusion", { timeline: "AI - Cut", design: "punch in", values: { tilt: -6 }, target: { clip: "i3" } });
      expect(placed.json).toMatchObject({ id: "i3", design: "Punch In", effect: "added" });
      expect(compOf(dir, "i3").values["Zoom.Angle"]).toBe(-6);
      expect(await refusal(tool("add_fusion", { timeline: "AI - Cut", design: "Punch In", values: { Spin: 1 }, target: { clip: "i3" } }))).toBe("values.Spin isn't a control; they are Tilt.");
      expect(await refusal(tool("add_fusion", { timeline: "AI - Cut", design: "title", target: { clip: "i3" } }))).toMatch(/^"title" is a design for add_animated_title/);
      expect(await refusal(tool("save_design", { name: "Punch In", graph: punchIn, font: "Poppins" }))).toBe("A graph design is its name and graph, without font.");
      expect(await refusal(tool("save_design", { name: "Punch Out", based_on: "Punch In" }))).toBe('"Punch In" is a graph design: pass graph to save one.');
    });

    it("refuses before changing anything what it can't place", async () => {
      const { tool, calls } = setup();
      const on = (target: object, extra: object = {}) => refusal(tool("add_fusion", { timeline: "AI - Cut", graph: punchIn, target, ...extra }));
      expect(await on({ frame: 90000, duration: 30 })).toMatch(/^The graph reads MediaIn1, a clip's picture, so it is a clip's effect/);
      expect(await on({ clip: "nope" })).toBe('There is no video clip nope on "AI - Cut". get_timeline lists its clips.');
      expect(await on({ clip: "i2", frame: 90000 })).toMatch(/^target is/);
      expect(await on({ clip: "i2" }, { design: "Punch In" })).toBe("Pass graph, or design: a graph design saved with save_design.");
      expect(await refusal(tool("add_fusion", { timeline: "AI - Cut", graph: card, target: { frame: 10, duration: 30 } }))).toBe("frame counts on the timeline, which starts at frame 90000.");
      const late = { ...punchIn, tools: { Zoom: { ...punchIn.tools.Zoom, inputs: { Input: { from: "MediaIn1" }, Size: { keys: [[0, 1], [30, 1.2]] } } } } };
      expect(await refusal(tool("add_fusion", { timeline: "AI - Cut", graph: late, target: { clip: "i2" } }))).toMatch(/^Keyframes past the clip's end, frame 25: Zoom\.Size at 30/);
      expect(await refusal(tool("add_fusion", { timeline: "AI - Cut", graph: { tools: {}, output: "X" }, target: { clip: "i2" } }))).toMatch(/^The graph isn't one/);
      expect(calls()).toEqual([]);
    });
  });

  describe("captions", () => {
    // Two cuts from one talk: seconds 1 to 3 and 8 to 10 of the file, with an empty "Captions" track left on top. Resolve
    // makes the subtitles in auto_captions from the audio.
    const state = {
      project: {
        name: "Doc",
        id: "doc-id",
        current: "Edit",
        timelines: [
          { id: "t1", name: "Edit", video: [[]], audio: [[{ id: "e1", start: 90000, end: 90050, source_start: 25, source_end: 75, media: "m1" }]] },
          {
            id: "t2",
            name: "AI - Talk",
            video: [[{ id: "v1", start: 90000, end: 90100, media: "m1" }], []],
            audio: [[
              { id: "a1", start: 90000, end: 90050, source_start: 25, source_end: 75, media: "m1" },
              { id: "a2", start: 90050, end: 90100, source_start: 200, source_end: 250, media: "m1" },
            ]],
            track_names: { "video 2": "Captions" },
          } as Record<string, unknown>,
        ],
      },
      media: { name: "Master", clips: [{ id: "m1", name: "talk.mov", path: "D:/talk.mov", props: { FPS: 25 } }], folders: [] },
      auto_captions: [
        { id: "s1", start: 90004, end: 90032, name: "Hello farret." },
        { id: "s2", start: 90054, end: 90090, name: "And welcome." },
      ] as unknown,
    };
    const words = [
      { text: " Hello", start: 1.2, end: 1.6 },
      { text: " farret.", start: 1.7, end: 2.2 },
      { text: " Not", start: 5, end: 5.3 },
      { text: " And", start: 8.2, end: 8.5 },
      { text: " welcome.", start: 8.6, end: 9.3 },
    ];
    const transcribed: string[][] = [];
    const transcriber =
      (heard = words): ToolContext["transcribe"] =>
      async (files) => {
        transcribed.push(files);
        return files.map((file) => ({
          file,
          textFile: "",
          jsonFile: "",
          transcript: { file, size: 0, modified: 0, engine: "test", language: "en", duration: 999, segments: [{ start: 0, end: 999, text: "", words: heard }] },
        }));
      };
    const transcribe = transcriber();

    it("makes Resolve's subtitles, corrects them there, and adds them as Fusion titles in a design, in time with the words, over the subtitle track, turned off", async () => {
      const { tool, project, calls, dir } = setup({ ...state, persist: true });
      transcribed.length = 0;
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", design: "highlight", corrections: { farret: "Ferret" } }, { transcribe });
      expect(transcribed).toEqual([["D:/talk.mov"]]);
      expect(result.json).toMatchObject({
        timeline: "AI - Talk",
        design: "highlight",
        track: 2,
        ids: ["title-1", "title-2"],
        subtitle_track: 1,
        captions: ["90005-90038: Hello Ferret.", "90055-90090: And welcome."],
      });
      expect(result.json.subtitles).toMatch(/^made from the audio by Resolve\./);
      // Resolve makes the subtitles in the language heard, at the design's line length. The empty "Captions" track on top
      // is used again rather than adding another, and the subtitles go off once the captions are there.
      expect(calls()[1]).toEqual(["CreateSubtitlesFromAudio", "AI - Talk", { SUBTITLE_LANGUAGE: "AUTO_CAPTION_ENGLISH", SUBTITLE_CHARS_PER_LINE: 27, SUBTITLE_LINE_BREAK: "AUTO_CAPTION_LINE_SINGLE" }]);
      expect(calls()).toContainEqual(["SetName", "s1", "Hello Ferret."]);
      expect(calls().filter((call) => call[0] === "MoveItems")).toEqual([
        ["MoveItems", "AI - Talk", ["title-1"], { trackIndex: 2, startFrame: 90005 }],
        ["MoveItems", "AI - Talk", ["title-2"], { trackIndex: 2, startFrame: 90055 }],
      ]);
      expect(calls().filter((call) => call[0] === "InsertFusionTitleIntoTimeline").map((call) => call[2])).toEqual(["Text+", "Text+"]);
      expect(calls().map((call) => call[0])).not.toContain("AddTrack");
      expect(calls().at(-1)).toEqual(["SetTrackEnable", "subtitle", 1, false]);
      // Each caption's words are its CaptionText, which its Text+ tools read; the word said is keyed in Highlight.
      const [first, second] = [compOf(dir, "title-1"), compOf(dir, "title-2")];
      expect(first.values["CaptionText.Value"]).toBe("HELLO FERRET.");
      expect(second.values["CaptionText.Value"]).toBe("AND WELCOME.");
      expect(first.links).toMatchObject({ "Base.StyledText": "CaptionText", "Highlight.StyledText": "CaptionText" });
      expect(first.tools[first.links["Highlight.Start"]!]).toBe("BezierSpline");
      expect(fs.readdirSync(project)).toEqual([]);
    });

    it("uses a caption design saved a moment before", async () => {
      const { tool, dir } = setup({ ...state, persist: true });
      await tool("save_design", { name: "Northwind captions", based_on: "pop", highlight: "#1E90FF", reveal: true });
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", design: "northwind captions" }, { transcribe });
      expect(result.json).toMatchObject({ design: "Northwind captions", ids: ["title-1", "title-2"] });
      const comp = compOf(dir, "title-1");
      expect(comp.tools[comp.links["Base.End"]!]).toBe("BezierSpline");
      // #1E90FF
      expect(comp.values["Highlight.Green1"]).toBe(0.5647);
    });

    it("places a long video's captions over several scripts, all on one new track when the Captions track on top is in use where a later one goes, and reads the subtitles it made when run again", async () => {
      // 45 one-word sentences, a subtitle each, 10 frames apart. The Captions track has a clip where the 31st goes.
      const long = structuredClone(state);
      const talk = long.project.timelines[1] as { audio: object[][]; video: object[][] };
      talk.audio = [[{ id: "a1", start: 90000, end: 90500, source_start: 0, source_end: 500, media: "m1" }]];
      talk.video = [[{ id: "v1", start: 90000, end: 90500, media: "m1" }], [{ id: "late", start: 90300, end: 90305, media: "m1" }]];
      long.auto_captions = Array.from({ length: 45 }, (_, i) => ({ id: `s${i}`, start: 90000 + 10 * i, end: 90008 + 10 * i, name: `Word${i}.` }));
      const heard = Array.from({ length: 45 }, (_, i) => ({ text: ` Word${i}.`, start: (10 * i + 1) / 25, end: (10 * i + 6) / 25 }));
      const { tool, calls } = setup({ ...long, persist: true });
      const first = await tool<{ ids: string[]; subtitles: string }>("add_captions", { timeline: "AI - Talk", design: "clean" }, { transcribe: transcriber(heard) });
      expect(first.json.ids).toHaveLength(45);
      expect(first.json.subtitles).toMatch(/^made/);
      expect(calls().filter((call) => call[0] === "AddTrack")).toEqual([["AddTrack", "AI - Talk", "video"]]);
      expect(new Set(calls().flatMap((call) => (call[0] === "MoveItems" ? [(call[3] as { trackIndex: number }).trackIndex] : [])))).toEqual(new Set([3]));
      const again = await tool<{ subtitles: string }>("add_captions", { timeline: "AI - Talk", design: "clean" }, { transcribe: transcriber(heard) });
      expect(again.json.subtitles).toMatch(/^kept/);
      expect(calls().filter((call) => call[0] === "CreateSubtitlesFromAudio")).toHaveLength(1);
    });

    it("shows the user's edits to the subtitles, timed by the words they kept", async () => {
      const edited = structuredClone(state);
      edited.project.timelines[1]!.subtitle = [[{ id: "s1", start: 90004, end: 90032, name: "Hello, Ferret!" }, { id: "s2", start: 90054, end: 90090, name: "And welcome." }]];
      const { tool, calls, dir } = setup({ ...edited, persist: true });
      const result = await tool<{ captions: string[]; subtitles: string }>("add_captions", { timeline: "AI - Talk", design: "clean" }, { transcribe });
      expect(result.json.captions).toEqual(["90005-90041: Hello, Ferret!", "90055-90090: And welcome."]);
      expect(result.json.subtitles).toMatch(/^kept, with any edits the user made\./);
      expect(compOf(dir, "title-1").values["CaptionText.Value"]).toBe("Hello, Ferret!");
      expect(calls().map((call) => call[0])).not.toContain("CreateSubtitlesFromAudio");
    });

    it("without Resolve's subtitles, makes captions in a design from the transcript alone", async () => {
      const noSubtitles = structuredClone(state);
      delete noSubtitles.auto_captions;
      const { tool, calls } = setup(noSubtitles);
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", design: "clean", corrections: { farret: "Ferret" } }, { transcribe });
      expect(result.json.captions).toEqual(["90005-90038: Hello Ferret.", "90055-90090: And welcome."]);
      expect(result.json.subtitles).toMatch(/^none: Resolve didn't make subtitles from the audio\. These captions come from Linker-Edit's transcript/);
      expect(calls().map((call) => call[0])).not.toContain("SetTrackEnable");
    });

    it("stops waiting for a subtitle job stuck at Initializing: a design's captions come from the transcript", async () => {
      const stuck = { ...structuredClone(state), stuck_captions: true };
      const { tool, calls } = setup(stuck);
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", design: "clean" }, { transcribe });
      expect(result.json.captions).toEqual(["90005-90038: Hello farret.", "90055-90090: And welcome."]);
      expect(result.json.subtitles).toMatch(/^none: Resolve's subtitle job stayed at Initializing.* the user cancels it there\./);
      expect(calls().filter((call) => call[0] === "CreateSubtitlesFromAudio")).toHaveLength(1);
      expect(await refusal(setup(stuck).tool("add_captions", { timeline: "AI - Talk" }))).toMatch(/^Resolve's subtitle job stayed at Initializing/);
    });

    it("refuses before transcribing or adding anything what it can't make, and says why", async () => {
      const { tool, calls } = setup(state);
      transcribed.length = 0;
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", design: "lower_third" }, { transcribe }))).toMatch(/^"lower_third" is a design for add_animated_title\. Titles: lower_third, title\. Captions: clean/);
      expect(await refusal(tool("add_animated_title", { timeline: "AI - Talk", text: "Sam", frame: 90000, design: "pop" }))).toMatch(/^"pop" is a design for add_captions\./);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", design: "clean" }))).toMatch(/Transcription is off/);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", design: "clean", track: 2 }, { transcribe }))).toMatch(/^Audio track 2 of "AI - Talk" has no clips/);
      expect(transcribed).toEqual([]);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", design: "clean", from_frame: 90030, to_frame: 90040 }, { transcribe }))).toMatch(
        /^There is no speech on audio track 1 of "AI - Talk" there\./,
      );
      expect(calls().map((call) => call[0])).not.toContain("InsertFusionTitleIntoTimeline");
    });

    it("makes Resolve's own subtitles, corrected and turned on, and says how to animate them", async () => {
      const { tool, project, calls } = setup(state);
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", language: "nl", corrections: { farret: "Ferret" } });
      expect(result.json).toMatchObject({
        timeline: "AI - Talk",
        subtitle_track: 1,
        subtitles: "made from the audio by Resolve",
        captions: ["90004-90032: Hello Ferret.", "90054-90090: And welcome."],
      });
      expect(result.json.tell_user).toMatch(/drag one of Resolve's animated subtitle styles, such as Word Highlight/);
      expect(calls()).toContainEqual(["CreateSubtitlesFromAudio", "AI - Talk", { SUBTITLE_LANGUAGE: "AUTO_CAPTION_DUTCH" }]);
      // Czech is one of the languages Resolve 21 subtitles only with its extended language support.
      const czech = setup(state);
      await czech.tool("add_captions", { timeline: "AI - Talk", language: "cs" });
      expect(czech.calls()).toContainEqual(["CreateSubtitlesFromAudio", "AI - Talk", { SUBTITLE_LANGUAGE: "AUTO_CAPTION_CZECH", SUBTITLE_EXTENDED_LANGUAGE_SUPPORT: true }]);
      expect(calls()).toContainEqual(["SetName", "s1", "Hello Ferret."]);
      expect(calls().at(-1)).toEqual(["SetTrackEnable", "subtitle", 1, true]);
      expect(calls().map((call) => call[0])).not.toContain("AppendToTimeline");
      expect(fs.readdirSync(project)).toEqual([]);
    });

    it("keeps the subtitles the user edited, and lists only those in the frames asked for", async () => {
      const edited = structuredClone(state);
      edited.project.timelines[1]!.subtitle = [[{ id: "s1", start: 90004, end: 90032, name: "Hello, Ferret!" }, { id: "s2", start: 90054, end: 90090, name: "And welcome." }]];
      const { tool, calls } = setup(edited);
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", from_frame: 90050 });
      expect(result.json).toMatchObject({ subtitles: "kept: they were on the timeline already, with any edits the user made", captions: ["90054-90090: And welcome."] });
      expect(calls().map((call) => call[0])).not.toContain("CreateSubtitlesFromAudio");
    });

    it("says when Resolve keeps a subtitle's old spelling", async () => {
      const { tool } = setup({ ...structuredClone(state), refuse_rename: ["s1"] });
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", corrections: { farret: "Ferret" } });
      expect(result.json).toMatchObject({
        not_corrected: "1 of the subtitles kept their old spelling: Resolve didn't take the corrections.",
        captions: ["90004-90032: Hello farret.", "90054-90090: And welcome."],
      });
    });

    it("refuses when Resolve makes no subtitles, and corrections of more than a word", async () => {
      const noSubtitles = structuredClone(state);
      delete noSubtitles.auto_captions;
      expect(await refusal(setup(noSubtitles).tool("add_captions", { timeline: "AI - Talk" }))).toMatch(/^Resolve didn't make subtitles from the audio\. Making subtitles from speech needs/);
      const { tool } = setup(state);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", corrections: { "two words": "x" } }))).toMatch(/one word each/);
    });
  });

  describe("reframe", () => {
    const shot = (id: string, start: number, fields = {}) => ({ id, name: `${id}.mov`, start, end: start + 50, media: "m1", ...fields });
    const short = (fields = {}) => ({
      ...STATE,
      project: {
        ...STATE.project,
        timelines: [
          {
            id: "t3",
            name: "AI - Short",
            settings: { timelineResolutionWidth: "1080", timelineResolutionHeight: "1920" },
            video: [[shot("v1", 90000, fields), shot("v2", 90050)], [{ id: "title", name: "Text+", start: 90000, end: 90025 }]],
            audio: [],
          },
        ],
      },
      media: { name: "Master", clips: [{ id: "m1", name: "m1.mov", path: "D:/m1.mov", props: { Resolution: "1920x1080" } }] },
    });
    type Result = { clips: { id: string; placed: string; properties: object }[]; frames: { frame: number; ok: boolean }[]; kept_as_is?: string[]; note: string };
    const changes = (log: unknown[][]) => log.filter((call) => ["SetProperty", "SmartReframe"].includes(call[0] as string));

    it("fills the frame and lets Smart Reframe follow each subject, showing every clip's middle frame", async () => {
      const { tool, calls } = setup(short());
      const result = await tool<Result>("reframe", { timeline: "AI - Short" });
      expect(result.json.clips.map(({ id, placed, properties }) => ({ id, placed, properties }))).toEqual([
        { id: "v1", placed: "smart reframe", properties: { ZoomX: 1, ZoomY: 1 } },
        { id: "v2", placed: "smart reframe", properties: { ZoomX: 1, ZoomY: 1 } },
      ]);
      expect(result.json.kept_as_is).toEqual(["Text+ (video track 2 at frame 90000)"]);
      expect(result.json.note).toContain("soft: v1, v2");
      expect(result.json.frames).toEqual([
        { frame: 90025, ok: true },
        { frame: 90075, ok: true },
      ]);
      expect(result.images).toHaveLength(2);
      expect(calls().filter((call) => ["ExportFrame", "SetCurrentTimecode"].includes(call[0] as string))).toEqual([
        ["ExportFrame", "AI - Short", 25, { outputType: "file", maxDimension: 640, quality: 90 }],
        ["ExportFrame", "AI - Short", 75, { outputType: "file", maxDimension: 640, quality: 90 }],
      ]);
      expect(changes(calls())).toEqual([
        ...["v1", "v2"].flatMap((id) => [["SetProperty", id, "ZoomX", 1], ["SetProperty", id, "ZoomY", 1], ["SetProperty", id, "Pan", 0], ["SetProperty", id, "Tilt", 0]]),
        ["SmartReframe", "v1"],
        ["SmartReframe", "v2"],
      ]);
    });

    // The timeline keeps fitting pictures to its frame, as before: the clips around v2 are zoomed for that.
    it("moves only the clips placed by hand when the timeline is already vertical, keeping its sizing", async () => {
      const { tool, calls } = setup(short());
      const result = await tool<Result>("reframe", { timeline: "AI - Short", clips: [{ id: "v2", x: 0.25 }, { id: "gone", x: 0.5 }] });
      expect(result.json.clips).toEqual([expect.objectContaining({ id: "v2", placed: "subject", properties: { ZoomX: 3.1605, ZoomY: 3.1605, Pan: 853.33, Tilt: 0 } })]);
      expect(result.json).toMatchObject({ sizing: "scaleToFit", unknown_clips: ["gone"] });
      expect(calls().filter((call) => call[0] === "SetSetting")).toEqual([]);
      expect(changes(calls())).toEqual([
        ["SetProperty", "v2", "ZoomX", 3.1605],
        ["SetProperty", "v2", "ZoomY", 3.1605],
        ["SetProperty", "v2", "Pan", 853.33],
        ["SetProperty", "v2", "Tilt", 0],
      ]);
    });

    it("centres the clips when this Resolve has no Smart Reframe, and asks it only once", async () => {
      const { tool, calls } = setup(short({ smart_reframe: null }));
      const result = await tool<Result>("reframe", { timeline: "AI - Short" });
      expect(result.json.clips.map((clip) => clip.placed)).toEqual(["middle", "middle"]);
      expect(result.json.note).toContain("no Smart Reframe");
      expect(calls().filter((call) => call[0] === "SmartReframe")).toEqual([["SmartReframe", "v1"]]);
    });

    it("refuses points outside the picture and shapes it doesn't make", async () => {
      const { tool, calls } = setup(short());
      expect(await refusal(tool("reframe", { timeline: "AI - Short", clips: [{ id: "v1", x: 1.5 }] }))).toMatch(/fractions of the picture/);
      expect(await refusal(tool("reframe", { shape: "wide" }))).toBe('shape is "vertical" or "square".');
      expect(calls()).toEqual([]);
    });
  });
});
