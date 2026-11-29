// Linker-Edit's Resolve tools end to end: the Node side, Resolve's side as real Python against a stand-in
// Resolve (fixtures/DaVinciResolveScript.py), and ffmpeg on generated media.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg } from "../transcribe/tools.ts";
import { ResolveError } from "./connection.ts";
import { parseSilences } from "./media.ts";
import { runResolveTool, type ToolContext } from "./run.ts";
import { mainTimelineStills } from "./stills.ts";
import { titleTemplate } from "./titles.ts";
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
  const context: ToolContext = { dir: project, framesRoot: path.join(dir, "frames"), pollMs: 1, titlesDir: path.join(dir, "Titles") };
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

  it("imports a timeline file as a new AI timeline linked to the media pool", async () => {
    const { tool, project, calls } = setup();
    fs.writeFileSync(path.join(project, "rebuilt.otio"), "{}");
    const result = await tool<{ name: string; items: object }>("import_timeline", { path: "rebuilt.otio", name: "Rebuilt" });
    expect(result.json).toMatchObject({ name: "AI - Rebuilt", items: { video: 1, audio: 0 } });
    expect(calls()).toEqual([
      ["ImportTimelineFromFile", "rebuilt.otio", { timelineName: "AI - Rebuilt", importSourceClips: false, sourceClipsFolders: ["Master", "Interviews"] }],
      ["SetName", "Timeline 1", "AI - Rebuilt"],
      ["SetCurrentTimeline", "AI - Rebuilt"],
    ]);
    fs.writeFileSync(path.join(project, "clip.mp4"), "");
    expect(await refusal(tool("import_timeline", { path: "clip.mp4", name: "X" }))).toMatch(/reads \.otio/);
    expect(await refusal(tool("import_timeline", { path: "missing.otio", name: "X" }))).toMatch(/There is no file missing\.otio/);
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
  });

  it("names, switches and locks tracks of AI timelines only, adding missing ones", async () => {
    const { tool, calls } = setup();
    expect(await refusal(tool("set_tracks", { tracks: [{ type: "video", index: 1, name: "A" }] }))).toMatch(/isn't an AI timeline/);
    const result = await tool("set_tracks", {
      timeline: "AI - Cut",
      tracks: [{ type: "video", index: 2, name: "Titles", locked: true }, { type: "subtitle", index: 1, locked: true }],
    });
    expect(result.json).toMatchObject({ refused: ["subtitle 1: locked"] });
    expect(calls()).toEqual([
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

  it("adds a Text+ title with its text at a frame", async () => {
    const { tool, calls } = setup();
    const result = await tool("add_title", { timeline: "AI - Cut", text: "Hello", frame: 90100, size: 0.1 });
    expect(result.json).toMatchObject({ id: "title-1", track: 1, start: 90100, end: 90225 });
    expect(calls()).toEqual([
      ["SetCurrentTimeline", "AI - Cut"],
      ["SetCurrentTimecode", "AI - Cut", "01:00:04:00"],
      ["InsertFusionTitleIntoTimeline", "AI - Cut", "Text+", "01:00:04:00"],
      ["SetInput", "title-1", "StyledText", "Hello"],
      ["SetInput", "title-1", "Size", 0.1],
    ]);
    expect(await refusal(tool("add_title", { timeline: "AI - Cut", text: "Hi", title: "Nope" }))).toMatch(/couldn't insert the title "Nope"/);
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

  it("renders audio only, and with a preset", async () => {
    const { tool, calls } = setup();
    const audio = await tool<{ file: string }>("render_timeline", { timeline: "t2", audio_only: true, name: "mix" });
    expect(path.basename(audio.json.file)).toBe("mix.wav");
    expect(calls()).toContainEqual(["SetCurrentRenderFormatAndCodec", "wav", "LinearPCM"]);
    expect(calls().find((call) => call[0] === "SetRenderSettings")![1]).toMatchObject({ ExportVideo: false, ExportAudio: true });
    expect(await refusal(tool("render_timeline", { preset: "Nope" }))).toMatch(/no render preset "Nope"/);
    expect(await refusal(tool("render_timeline", { format: "mp4", codec: "ProRes" }))).toMatch(/no codec "ProRes" for mp4/);
  });

  it("detects scene cuts on AI timelines only", async () => {
    const { tool } = setup();
    expect(await refusal(tool("detect_scene_cuts", {}))).toMatch(/isn't an AI timeline/);
    expect((await tool("detect_scene_cuts", { timeline: "AI - Cut" })).json).toMatchObject({ timeline: "AI - Cut", clips_before: 2, clips_after: 2 });
  });

  describe("animated titles", () => {
    const lowerThird = { timeline: "AI - Cut", text: "Maya Jensen", subtitle: "Founder, Northwind Studio", frame: 90010, duration: 175 };
    const filled = (calls: unknown[][], kind: string) => calls.filter((call) => call[0] === kind).map((call) => call.slice(2));

    it("adds a lower third from Linker's template at the frame and length asked for, on a new Titles track on top, filled in", async () => {
      const { tool, dir, calls } = setup();
      const result = await tool<Record<string, unknown>>("add_animated_title", lowerThird);
      expect(result.json).toEqual({
        timeline: "AI - Cut",
        id: "title-1",
        track: 2,
        start: 90010,
        end: 90185,
        template: "Linker Lower Third",
        style: "lower_third",
        animation: "slide",
        lines: ["Maya Jensen", "Founder, Northwind Studio"],
        check: "Look with view_frames at 90028, 90097, 90173: in place after the way in, the middle, and the last frame before the way out.",
      });
      expect(fs.readFileSync(path.join(dir, "Titles", "Linker Lower Third.setting"), "utf8")).toBe(titleTemplate("lower_third"));
      expect(calls().slice(0, 7)).toEqual([
        ["AddTrack", "AI - Cut", "video"],
        ["SetTrackName", "video", 2, "Titles"],
        ["SetCurrentTimeline", "AI - Cut"],
        ["SetCurrentTimecode", "AI - Cut", "01:00:00:10"],
        ["InsertFusionTitleIntoTimeline", "AI - Cut", "Linker Lower Third", "01:00:00:10"],
        ["SetPosition", "title-1", { trackIndex: 2, startFrame: 90010 }],
        // Resolve made it 125 frames with 10000 to spare; 50 more leave 9950.
        ["SetRightOffset", "title-1", 9950],
      ]);
      const inputs = filled(calls(), "SetInput");
      expect(inputs).toContainEqual(["Text", "StyledText", "Maya Jensen"]);
      expect(inputs).toContainEqual(["Subtitle", "StyledText", "Founder, Northwind Studio"]);
      expect(inputs).toContainEqual(["Accent", "TopLeftGreen", 0.8314]);
      expect(inputs).toContainEqual(["Stretcher", "SourceEnd", 175]);
      const splines = new Map(filled(calls(), "SetKeyFrames").map(([name, keys, replace]) => [name, { keys, replace }]));
      expect(splines.size).toBe(9);
      expect(splines.get("TextOpacity")).toEqual({ keys: { 0: { 1: 1, Flags: { Linear: true } } }, replace: true });
      expect(Object.keys(splines.get("TextY")!.keys as object)).toEqual(["3", "15", "165", "174"]);
    });

    it("shares the Titles track on top with titles at other times, and adds a track for one at the same time", async () => {
      const state = structuredClone(STATE);
      const cut = state.project.timelines[1] as { video: object[][]; track_names?: object };
      cut.video.push([{ id: "earlier", start: 90000, end: 90100, media: "m1" }]);
      cut.track_names = { "video 2": "Titles" };
      const { tool, calls } = setup(state);
      const later = await tool<{ track: number }>("add_animated_title", { ...lowerThird, frame: 90100, animation: "fade" });
      expect(later.json.track).toBe(2);
      expect(calls().filter((call) => call[0] === "AddTrack")).toEqual([]);
      const during = await tool<{ track: number; template: string }>("add_animated_title", { ...lowerThird, frame: 90050, style: "title", text: "Day one" });
      expect(during.json).toMatchObject({ track: 3, template: "Linker Title Card" });
      expect(calls()).toContainEqual(["SetTrackName", "video", 3, "Titles"]);
    });

    it("says when Resolve doesn't know the template yet, so the user restarts it", async () => {
      const { tool, dir } = setup({ ...STATE, titles: ["Text+"] });
      const titles = path.join(dir, "Titles");
      expect(await refusal(tool("add_animated_title", lowerThird))).toBe(
        `Resolve doesn't know the title "Linker Lower Third" yet: it reads its titles folder (${titles}) when it starts, and Linker-Edit has just put its titles there. Ask the user to save their work and restart Resolve, then add the title again.`,
      );
      expect(fs.readdirSync(titles).sort()).toEqual(["Linker Lower Third.setting", "Linker Title Card.setting"]);
      expect(await refusal(tool("add_animated_title", lowerThird))).not.toMatch(/just put/);
    });

    it("says what Resolve didn't do: move the title, make it as long as asked, or find a tool of the template", async () => {
      const { tool } = setup({ ...STATE, title_extends: 0, no_set_position: true, missing_tools: ["SubtitleY"] });
      const result = await tool<{ notes: string[]; start: number; end: number }>("add_animated_title", lowerThird);
      expect(result.json).toMatchObject({ start: 90010, end: 90135 });
      expect(result.json.notes).toEqual([
        "Resolve didn't move the title to video track 2 at frame 90010, so it is where Resolve put it. Moving one needs Resolve 21.1.2 or later.",
        "Resolve made the title 125 frames long, not 175. It still comes in at its start and goes at its end: drag its end in Resolve for another length.",
        "The title's Fusion comp has no SubtitleY, so its text, look or animation may be off. Was the template changed?",
      ]);
    });

    it("refuses before installing or adding anything what it can't make, and says why", async () => {
      const { tool, dir, calls } = setup();
      expect(await refusal(tool("add_animated_title", { ...lowerThird, timeline: "Edit" }))).toMatch(/^"Edit" isn't an AI timeline/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, frame: undefined }))).toMatch(/^Pass frame/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, frame: 10 }))).toBe("frame counts on the timeline, which starts at frame 90000.");
      expect(await refusal(tool("add_animated_title", { ...lowerThird, duration: 0 }))).toMatch(/^duration is a whole number/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, animation: "spin" }))).toMatch(/^There is no animation "spin"/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, overrides: { align: "right" } }))).toMatch(/^align isn't a style field/);
      expect(await refusal(tool("add_animated_title", { ...lowerThird, text: "word ".repeat(60) }))).toMatch(/^The text doesn't fit/);
      expect(fs.existsSync(path.join(dir, "Titles"))).toBe(false);
    });
  });

  describe.skipIf(!ffmpeg)("captions", () => {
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
    const transcribe: ToolContext["transcribe"] = async (files) => {
      transcribed.push(files);
      return files.map((file) => ({
        file,
        textFile: "",
        jsonFile: "",
        transcript: { file, size: 0, modified: 0, engine: "test", language: "en", duration: 12, segments: [{ start: 0, end: 12, text: "", words }] },
      }));
    };

    it("makes Resolve's subtitles, corrects them there, and burns them in time with the words over the subtitle track, turned off", async () => {
      const { tool, project, calls } = setup(state);
      const result = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", style: "highlight", corrections: { farret: "Ferret" } }, { transcribe });
      expect(transcribed).toEqual([["D:/talk.mov"]]);
      expect(result.json).toMatchObject({
        timeline: "AI - Talk",
        bin: "Linker - Captions",
        track: 2,
        start: 90005,
        style: "highlight",
        subtitle_track: 1,
        subtitles_off: true,
        fonts: ["Montserrat Black → Montserrat-Black"],
        // The first caption ends with its subtitle.
        captions: ["90005-90032: Hello Ferret.", "90055-90090: And welcome."],
      });
      expect(result.json.subtitles).toMatch(/^made from the audio by Resolve\./);
      const file = result.json.file as string;
      expect(path.dirname(file)).toBe(path.join(project, "captions"));
      expect(path.basename(file)).toMatch(/^Talk captions-[0-9a-f]{12}\.mov$/);
      expect(fs.readFileSync(file.replace(/\.mov$/, ".ass"), "utf8")).toContain("FERRET.");
      // Resolve makes the subtitles in the language heard, at the style's line length. The empty "Captions" track on
      // top is used again rather than adding another.
      expect(calls()).toEqual([
        ["SetCurrentTimeline", "AI - Talk"],
        ["CreateSubtitlesFromAudio", "AI - Talk", { SUBTITLE_LANGUAGE: "AUTO_CAPTION_ENGLISH", SUBTITLE_CHARS_PER_LINE: 38, SUBTITLE_LINE_BREAK: "AUTO_CAPTION_LINE_SINGLE" }],
        ["SetName", "s1", "Hello Ferret."],
        ["AddSubFolder", "Master", "Linker - Captions"],
        ["SetCurrentFolder", "Linker - Captions"],
        ["AddItemListToMediaPool", "Linker - Captions", [file]],
        ["SetCurrentFolder", "Master"],
        ["SetCurrentTimeline", "AI - Talk"],
        ["AppendToTimeline", "AI - Talk", [{ mediaPoolItem: "imported-0", recordFrame: 90005, trackIndex: 2, mediaType: 1 }]],
        ["SetTrackEnable", "subtitle", 1, false],
      ]);
    });

    it("adds a track when the top one is in use, reads the subtitles it made when run again, and renders the same captions only once", async () => {
      const busy = structuredClone(state);
      delete busy.project.timelines[1]!.track_names;
      const { tool, calls } = setup(busy);
      const first = await tool<{ file: string; track: number; subtitles: string }>("add_captions", { timeline: "AI - Talk", style: "clean" }, { transcribe });
      const again = await tool<{ file: string; fonts?: string[]; subtitles: string }>("add_captions", { timeline: "AI - Talk", style: "clean" }, { transcribe });
      expect(first.json.subtitles).toMatch(/^made/);
      expect(again.json.subtitles).toMatch(/^kept/);
      expect(again.json.file).toBe(first.json.file);
      expect(again.json.fonts).toBeUndefined();
      expect(calls().filter((call) => call[0] === "CreateSubtitlesFromAudio")).toHaveLength(1);
      expect(calls().filter((call) => call[0] === "AddTrack")).toEqual([
        ["AddTrack", "AI - Talk", "video"],
        ["AddTrack", "AI - Talk", "video"],
      ]);
      expect(calls()).toContainEqual(["SetTrackName", "video", 3, "Captions"]);
    });

    it("burns in the user's edits to the subtitles, timed by the words they kept", async () => {
      const edited = structuredClone(state);
      edited.project.timelines[1]!.subtitle = [[{ id: "s1", start: 90004, end: 90032, name: "Hello, Ferret!" }, { id: "s2", start: 90054, end: 90090, name: "And welcome." }]];
      const { tool, calls } = setup(edited);
      const result = await tool<{ captions: string[]; subtitles: string; file: string }>("add_captions", { timeline: "AI - Talk", style: "clean" }, { transcribe });
      expect(result.json.captions).toEqual(["90005-90032: Hello, Ferret!", "90055-90090: And welcome."]);
      expect(result.json.subtitles).toMatch(/^kept, with any edits the user made\./);
      expect(fs.readFileSync(result.json.file.replace(/\.mov$/, ".ass"), "utf8")).toContain("Hello, Ferret!");
      expect(calls().map((call) => call[0])).not.toContain("CreateSubtitlesFromAudio");
    });

    it("with no style, stops at Resolve's own subtitles, corrected and turned on, and says how to animate them", async () => {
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
      expect(calls()).toContainEqual(["SetName", "s1", "Hello Ferret."]);
      expect(calls()).toContainEqual(["SetTrackEnable", "subtitle", 1, true]);
      expect(calls().map((call) => call[0])).not.toContain("AppendToTimeline");
      expect(fs.existsSync(path.join(project, "captions"))).toBe(false);
    });

    it("says when Resolve keeps a subtitle's old spelling, and still burns in the correction", async () => {
      const { tool } = setup({ ...structuredClone(state), refuse_rename: ["s1"] });
      const plain = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", corrections: { farret: "Ferret" } });
      expect(plain.json).toMatchObject({
        not_corrected: "1 of the subtitles kept their old spelling: Resolve didn't take the corrections.",
        captions: ["90004-90032: Hello farret.", "90054-90090: And welcome."],
      });
      const styled = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", style: "clean", corrections: { farret: "Ferret" } }, { transcribe });
      expect(styled.json.captions).toEqual(["90005-90032: Hello Ferret.", "90055-90090: And welcome."]);
      expect(styled.json.not_corrected).toMatch(/^1 of the subtitles kept their old spelling/);
    });

    it("without Resolve's subtitles, refuses plain captions but still burns styled ones from the transcript", async () => {
      const noSubtitles = structuredClone(state);
      delete noSubtitles.auto_captions;
      const { tool, calls } = setup(noSubtitles);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk" }))).toMatch(/^Resolve didn't make subtitles from the audio\. Making subtitles from speech needs/);
      const styled = await tool<Record<string, unknown>>("add_captions", { timeline: "AI - Talk", style: "clean", corrections: { farret: "Ferret" } }, { transcribe });
      expect(styled.json.captions).toEqual(["90005-90038: Hello Ferret.", "90055-90090: And welcome."]);
      expect(styled.json.subtitles).toMatch(/^none: Resolve didn't make subtitles from the audio\. These captions come from Linker-Edit's transcript/);
      expect(styled.json.subtitles_off).toBeUndefined();
      expect(calls().map((call) => call[0])).not.toContain("SetTrackEnable");
    });

    it("refuses timelines that aren't AI timelines before transcribing, and says when there is no speech", async () => {
      const { tool, project } = setup(state);
      transcribed.length = 0;
      expect(await refusal(tool("add_captions", { timeline: "Edit", style: "clean" }, { transcribe }))).toMatch(/^"Edit" isn't an AI timeline/);
      expect(transcribed).toEqual([]);
      expect(await refusal(tool("add_captions", { timeline: "Edit" }))).toMatch(/^refused: "Edit" isn't an AI timeline/);
      expect(fs.existsSync(path.join(project, "captions"))).toBe(false);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", style: "clean", from_frame: 90030, to_frame: 90040 }, { transcribe }))).toMatch(
        /^There is no speech on audio track 1 of "AI - Talk" there\./,
      );
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", style: "clean", track: 2 }, { transcribe }))).toMatch(/^Audio track 2 of "AI - Talk" has no clips/);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", overrides: { color: "red" } }, { transcribe }))).toMatch(/^color is a color/);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", corrections: { "two words": "x" } }, { transcribe }))).toMatch(/one word each/);
      expect(await refusal(tool("add_captions", { timeline: "AI - Talk", style: "clean" }))).toMatch(/Transcription is off/);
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

    // add_captions renders its overlays into the project's captions folder, at the timeline's size.
    it("leaves caption overlays out, and says to make again those made for another frame", async () => {
      const project = path.join(os.tmpdir(), "Talk");
      const overlay = (id: string, resolution: string) => ({ id, name: `${id}.mov`, path: path.join(project, "captions", `${id}.mov`), props: { Resolution: resolution } });
      const captions = (id: string, track: number) => [{ id, name: `${id}.mov`, start: 90000 + 10 * track, end: 90050, media: id }];
      const { tool, calls } = setup({
        ...short(),
        project: {
          ...STATE.project,
          timelines: [{ ...short().project.timelines[0]!, video: [[shot("v1", 90000)], captions("tall", 1), captions("wide", 2)] }],
        },
        media: { name: "Master", clips: [...short().media.clips, overlay("tall", "1080x1920"), overlay("wide", "1920x1080")] },
      });
      const result = await tool<Result & { captions?: string[] }>("reframe", { timeline: "AI - Short" }, { dir: project });
      expect(result.json.clips.map((clip) => clip.id)).toEqual(["v1"]);
      expect(changes(calls()).filter((call) => call[1] !== "v1")).toEqual([]);
      expect(result.json.captions).toEqual(["wide.mov (video track 3 at frame 90020), id wide"]);
      expect(result.json.note).toContain("Captions made for another frame size: take them off with remove_clips and call add_captions again on this timeline.");
    });

    it("refuses points outside the picture and shapes it doesn't make", async () => {
      const { tool, calls } = setup(short());
      expect(await refusal(tool("reframe", { timeline: "AI - Short", clips: [{ id: "v1", x: 1.5 }] }))).toMatch(/fractions of the picture/);
      expect(await refusal(tool("reframe", { shape: "wide" }))).toBe('shape is "vertical" or "square".');
      expect(calls()).toEqual([]);
    });
  });
});
