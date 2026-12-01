import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { shortenText } from "../providers/shorten.ts";
import { findFfmpeg } from "../transcribe/tools.ts";
import { ResolveError, type ResolveConnection } from "./connection.ts";
import { findSilences, framesDir, mediaFrame, shrinkImage } from "./media.ts";
import { readSavedTimeline } from "../history/history.ts";
import { enlargement, frameClip, inputSizing, MIDDLE, parseResolution, SHAPES, type Point, type Shape } from "./reframe.ts";
import { renderTimeline } from "./render.ts";
import { changeDesign, designName, DESIGNS_FOLDER, findDesign, fusionTitlesDir, saveDesign, savedDesigns, STOCK, STOCK_NAMES } from "./designs.ts";
import { compileTitle, librarySetting, type Compiled } from "./fusion.ts";
import { correctText } from "./captions.ts";
import { findResolveTool } from "./tools.ts";
import { recordOrigin, type TimelineRef } from "./versions.ts";

export interface ToolContext {
  /** The project's working folder, for exports and renders. */
  dir: string;
  /** Where frames for view_frames go; temporary. */
  framesRoot?: string;
  /** The ffmpeg to use; found when left out. */
  ffmpeg?: () => string;
  /** How often long jobs are checked on. */
  pollMs?: number;
  /** Aborts when the user stops the turn: long jobs such as renders stop with it. */
  signal?: AbortSignal;
  /** Resolve's folder for Edit page titles, where saved designs go; this computer's when left out. */
  titlesDir?: string;
}

export interface ToolResult {
  text: string;
  /** Image files for the agent to see, sent with the text. */
  images?: string[];
}

type Input = Record<string, unknown>;
type Handler = (connection: ResolveConnection, input: Input, context: ToolContext) => Promise<unknown>;

const MAX_FRAMES = 12;
const EXTENSIONS: Record<string, string> = { otio: "otio", edl: "edl", fcpxml: "fcpxml", fcp7xml: "xml", aaf: "aaf", csv: "csv", drt: "drt" };
const IMPORTABLE = new Set([".otio", ".edl", ".fcpxml", ".xml", ".aaf"]);

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item)) : []);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, "-").trim() || "timeline";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ffmpegOf = (context: ToolContext) => (context.ffmpeg ?? findFfmpeg)();

/** A subtitle on a timeline's subtitle track, as subtitles.py reads it: timeline frames, and the text in Resolve. */
interface SubtitleItem {
  id: string;
  start: number;
  end: number;
  text: string;
}

interface SubtitlesRead {
  timeline: string;
  track: number | null;
  subtitles: SubtitleItem[];
  job: { JobStatus?: string; Error?: string };
  refused?: string;
}

/** The timeline's subtitles in Resolve, the captions' text of record, or why there are none. */
type TextOfRecord = (SubtitlesRead & { track: number; kept: boolean; uncorrected: number }) | { missing: string };

// Whisper's language codes, and Resolve's names for the same languages (AUTO_CAPTION_<name>).
const RESOLVE_LANGUAGES = new Map(
  [
    ...`af AFRIKAANS ar ARABIC hy ARMENIAN az AZERBAIJANI be BELARUSIAN bs BOSNIAN bg BULGARIAN yue CANTONESE ca CATALAN
    hr CROATIAN cs CZECH da DANISH nl DUTCH en ENGLISH et ESTONIAN fi FINNISH fr FRENCH gl GALICIAN de GERMAN el GREEK
    he HEBREW hi HINDI hu HUNGARIAN is ICELANDIC id INDONESIAN it ITALIAN ja JAPANESE kn KANNADA kk KAZAKH ko KOREAN
    lv LATVIAN lt LITHUANIAN mk MACEDONIAN ms MALAY zh MANDARIN_SIMPLIFIED mi MAORI mr MARATHI my MYANMAR ne NEPALI
    no NORWEGIAN nn NORWEGIAN fa PERSIAN pl POLISH pt PORTUGUESE ro ROMANIAN ru RUSSIAN sr SERBIAN sk SLOVAK
    sl SLOVENIAN es SPANISH sw SWAHILI sv SWEDISH tl TAGALOG ta TAMIL th THAI tr TURKISH uk UKRAINIAN ur URDU
    vi VIETNAMESE cy WELSH`.matchAll(/(\S+)\s+(\S+)/g),
  ].map(([, code, name]) => [code!, `AUTO_CAPTION_${name}`]),
);

const languageSetting = (code: string | undefined): Record<string, string> => {
  const name = code && RESOLVE_LANGUAGES.get(code.trim().toLowerCase());
  return name ? { SUBTITLE_LANGUAGE: name } : {};
};

/**
 * The timeline's own Resolve subtitles: those already on it, with the user's edits, or new ones Resolve makes from its
 * audio. Corrections are made on the subtitle track itself, so it stays the text of record.
 */
async function textOfRecord(
  connection: ResolveConnection,
  args: { timeline: unknown; settings: Record<string, string | number>; enabled?: boolean },
  fixes: Record<string, string>,
  context: ToolContext,
): Promise<TextOfRecord> {
  let read = await connection.runScript<SubtitlesRead>("subtitles", { ...args, make: true }, 30);
  const kept = read.subtitles.length > 0;
  // Resolve makes them in the background; a stopped turn only stops waiting for them.
  const deadline = Date.now() + 30 * 60_000;
  const running = () => /^(Initializing|Analyzing|Cancelling)$/.test(read.job.JobStatus ?? "");
  while (read.subtitles.length === 0 && running() && Date.now() < deadline) {
    if (context.signal?.aborted) throw new Error("Stopped by the user while Resolve was still making subtitles.");
    await sleep(context.pollMs ?? 2000);
    read = await connection.runScript<SubtitlesRead>("subtitles", args, 30);
  }
  if (read.subtitles.length === 0 || read.track === null) {
    const why = read.refused ?? read.job.Error ?? (running() ? "Resolve was still making subtitles after 30 minutes." : "Resolve found no speech to subtitle.");
    return { missing: why };
  }
  const track = read.track;
  const fixed = (item: SubtitleItem) => correctText(item.text, fixes);
  const renames = Object.fromEntries(read.subtitles.filter((item) => fixed(item) !== item.text).map((item) => [item.id, fixed(item)]));
  if (Object.keys(renames).length) read = await connection.runScript<SubtitlesRead>("subtitles", { ...args, renames }, 30);
  // Subtitles that kept the old spelling: Resolve didn't take the correction.
  return { ...read, track, kept, uncorrected: read.subtitles.filter((item) => fixed(item) !== item.text).length };
}

/** A Fusion title place_titles.py made, from the Text+ it inserted. pasted: false when the design didn't take. */
interface PlacedTitle {
  id: string;
  track: number;
  start: number;
  end: number;
  pasted: boolean;
  notes: string[];
}

/**
 * Places compiled titles on a timeline with place_titles.py. Each macro goes to a .setting file of its own for Fusion
 * to read, deleted once Resolve has it.
 */
async function placeTitles(connection: ResolveConnection, target: { timeline: string; track_name: string }, titles: { start: number; compiled: Compiled }[]): Promise<PlacedTitle[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-titles-"));
  try {
    const files = titles.map(({ start, compiled }, i) => {
      const file = path.join(dir, `${i}.setting`);
      fs.writeFileSync(file, compiled.setting);
      return { start, frames: compiled.frames, setting: file, macro: compiled.macro };
    });
    const placed = await connection.runScript<{ titles: PlacedTitle[] }>("place_titles", { ...target, titles: files }, 60);
    return placed.titles;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** add_captions' corrections: heard → written, one word each. */
function corrections(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : null;
  if (!entries || entries.some(([heard, written]) => typeof written !== "string" || /\s/.test(heard.trim()))) {
    throw new Error('corrections maps a word as heard to how it is written, one word each: {"farret": "Ferret"}.');
  }
  return Object.fromEntries(entries.map(([heard, written]) => [heard.trim(), (written as string).trim()]));
}

function existingFile(file: string, base: string): string {
  const full = path.resolve(base, file);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(`There is no file ${file} on this computer.`);
  return full;
}

/** reframe's clips: where the agent saw each one's subject. */
function subjectsOf(value: unknown): Map<string, Point> {
  const subjects = new Map<string, Point>();
  for (const clip of Array.isArray(value) ? (value as Record<string, unknown>[]) : []) {
    const point = { x: clip?.x, y: clip?.y ?? 0.5 };
    const fraction = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
    if (typeof clip?.id !== "string" || !fraction(point.x) || !fraction(point.y)) {
      throw new Error("Each of clips is {id, x, y}: x and y are fractions of the picture from its top left, 0 to 1.");
    }
    subjects.set(clip.id, point as Point);
  }
  return subjects;
}

/** Timeline frames as Resolve renders them, made small for the agent to see. */
async function timelineStills(connection: ResolveConnection, context: ToolContext, timeline: unknown, frames: number[]) {
  const dir = framesDir(context.framesRoot ?? path.join(os.tmpdir(), "linker-edit-frames"));
  const stills = await connection.runScript<{ timeline: string; stills: { frame: number; file: string; ok: boolean }[] }>(
    "timeline_stills",
    { timeline, frames, dir: dir.replaceAll("\\", "/") },
    60,
  );
  let ffmpeg: string | null = null;
  try {
    ffmpeg = ffmpegOf(context);
  } catch {
    // Without ffmpeg the agent gets Resolve's full-size stills.
  }
  const shown = [];
  for (const still of stills.stills) {
    const exported = still.ok && fs.existsSync(still.file);
    shown.push({ frame: still.frame, ok: exported, file: exported ? await shrinkImage(ffmpeg, still.file) : null });
  }
  return { timeline: stills.timeline, frames: shown };
}

/** Runs Resolve's Smart Reframe on one clip and waits for it: "done", "unavailable" in this Resolve, or what went wrong. */
async function smartReframe(connection: ResolveConnection, timeline: string, item: string, context: ToolContext): Promise<string> {
  type Status = { JobStatus?: string; Error?: string };
  if (context.signal?.aborted) throw new Error("Stopped by the user while Resolve's Smart Reframe was running.");
  let started: { ok: boolean | null; status: Status } | null = null;
  try {
    started = await connection.runScript("smart_reframe_start", { timeline, item_id: item }, 60);
  } catch (error) {
    // Resolve may still be analysing when the script runs out of time; the status below says.
    if (!(error instanceof ResolveError && error.kind === "timeout")) throw error;
  }
  if (started?.ok === null) return "unavailable";
  if (started?.ok === false) return "Resolve couldn't reframe this clip";
  const deadline = Date.now() + 10 * 60_000;
  let status: Status = started?.status ?? {};
  for (;;) {
    if (!/^(Initializing|Analyzing)$/.test(status.JobStatus ?? "Analyzing")) break;
    if (context.signal?.aborted) throw new Error("Stopped by the user while Resolve's Smart Reframe was running.");
    if (Date.now() > deadline) return "still running after 10 minutes";
    await sleep(context.pollMs ?? 2000);
    status = await connection.runScript<Status>("smart_reframe_status", {}, 10);
  }
  return /^(Complete|Inactive)$/.test(status.JobStatus ?? "") ? "done" : (status.Error ?? `it ended ${status.JobStatus}`);
}

/** Tools that do part or all of their work in Node, around Resolve's scripts. */
const HANDLERS: Record<string, Handler> = {
  // Both remember what the new AI timeline is a version of, so the user can make it the main one later.
  async duplicate_timeline(connection, input, context) {
    const result = await connection.runScript<{ id: string; copied_from: TimelineRef }>("tool_duplicate_timeline", input, 30);
    recordOrigin(context.dir, result.id, result.copied_from);
    return result;
  },

  async create_timeline(connection, input, context) {
    const result = await connection.runScript<{ id: string; replaces?: TimelineRef }>("tool_create_timeline", input, 30);
    if (result.replaces) recordOrigin(context.dir, result.id, result.replaces);
    return result;
  },

  async restore_timeline(connection, input, context) {
    const commit = text(input.commit);
    const ref = text(input.timeline);
    if (!commit || !ref) throw new Error("Pass the save's commit and the timeline's id or exact name in that save.");
    const saved = await readSavedTimeline(context.dir, commit.trim(), ref);
    if (!saved) {
      throw new Error(`The save ${commit} has no timeline "${ref}". git log -- resolve lists the saves, and git show --stat <commit> their timelines.`);
    }
    const { metadata, cuts, audio, markers } = saved.timeline;

    // The saved timeline, if it's still there: the restored one is a new version of it.
    const existing = await connection.runScript<{ id: string }[]>("tool_list_timelines", {}, 30);
    const original = existing.some((timeline) => timeline.id === metadata.id) ? metadata.id : null;
    const created = (await HANDLERS.create_timeline!(
      connection,
      {
        name: `${metadata.name.replace(/^AI - /, "")} (restored ${commit.trim().slice(0, 7)})`,
        width: metadata.width,
        height: metadata.height,
        frame_rate: metadata.frame_rate,
        start_timecode: metadata.start_timecode,
        ...(original ? { replaces: original } : {}),
      },
      context,
    )) as { id: string; name: string };

    const rows = [...cuts.map((clip) => ({ clip, type: "video" as const })), ...audio.map((clip) => ({ clip, type: "audio" as const }))];
    const placeable = rows.filter(({ clip }) => clip.media);
    const leftOut = rows.filter(({ clip }) => !clip.media).map(({ clip, type }) => `${clip.name} (${type} track ${clip.track}, a title or generator)`);
    type Added = { id: string; type: string | null; track: number | null; start: number | null };
    const added: Added[] = [];
    const key = (type: string | null, track: number | null, start: number | null) => `${type}:${track}:${start}`;
    // A few hundred clips per script, so a long timeline stays inside Resolve's 60 seconds.
    for (let at = 0; at < placeable.length; at += 200) {
      const chunk = placeable.slice(at, at + 200);
      try {
        const result = await connection.runScript<{ added: Added[] }>(
          "tool_add_clips",
          {
            timeline: created.id,
            clips: chunk.map(({ clip, type }) => ({
              media: clip.media,
              source_start: clip.source_start,
              source_end: clip.source_end,
              start: clip.start,
              track: clip.track,
              type,
            })),
          },
          60,
        );
        added.push(...result.added);
      } catch (error) {
        if (!(error instanceof ResolveError && error.kind === "refused")) throw error;
      }
    }
    const placed = new Map(added.map((item) => [key(item.type, item.track, item.start), item.id]));
    const missing = placeable
      .filter(({ clip, type }) => !placed.has(key(type, clip.track, clip.start)))
      .map(({ clip, type }) => `${clip.name} (${type} track ${clip.track} at frame ${clip.start}: its media isn't in the media pool any more)`);

    // Clip properties and disabled clips, one call per distinct set of values.
    const groups = new Map<string, { properties: Record<string, unknown>; enabled?: boolean; ids: string[] }>();
    for (const { clip, type } of placeable) {
      const id = placed.get(key(type, clip.track, clip.start));
      if (!id || (!clip.properties && clip.enabled !== false)) continue;
      const change = { properties: clip.properties ?? {}, ...(clip.enabled === false ? { enabled: false } : {}) };
      const group = groups.get(JSON.stringify(change)) ?? { ...change, ids: [] };
      group.ids.push(id);
      groups.set(JSON.stringify(change), group);
    }
    const refused: string[] = [];
    for (const { ids, ...change } of groups.values()) {
      const result = await connection.runScript<{ refused?: string[] }>("tool_set_clip_properties", { timeline: created.id, item_ids: ids, ...change }, 30);
      refused.push(...(result.refused ?? []));
    }
    if (markers.length) await connection.runScript("tool_add_markers", { timeline: created.id, markers }, 30);

    return {
      timeline: created.name,
      id: created.id,
      replaces: original,
      clips: { saved: rows.length, placed: added.length },
      properties_set: [...groups.values()].reduce((sum, group) => sum + group.ids.length, 0),
      markers: markers.length,
      ...(leftOut.length || missing.length ? { left_out: [...leftOut, ...missing] } : {}),
      ...(refused.length ? { refused_properties: refused } : {}),
      note: "Color grades, effects, titles and generators aren't in the edit history, so they aren't restored. Read the timeline back with get_timeline.",
    };
  },

  async add_animated_title(connection, input, context) {
    const words = text(input.text);
    if (!words) throw new Error("Pass the title's text.");
    const titlesDir = context.titlesDir ?? fusionTitlesDir();
    const found = findDesign(titlesDir, text(input.design) ?? "lower_third");
    const position = input.position === undefined ? {} : { position: input.position };
    const design = changeDesign(found, found.name, position);
    const start = num(input.frame);
    if (start === undefined || !Number.isInteger(start)) throw new Error("Pass frame: the timeline frame the title starts at.");
    const duration = num(input.duration);
    if (duration !== undefined && !(Number.isInteger(duration) && duration > 0)) throw new Error("duration is a whole number of frames.");
    // The timeline's size and frame rate, and a refusal before anything is added.
    type Read = { id: string; name: string; width: unknown; height: unknown; frame_rate: unknown; start_frame: number };
    const read = await connection.runScript<Read>("tool_get_timeline", { timeline: input.timeline, track_type: "video", from_frame: start, to_frame: start }, 30);
    if (!read.name.startsWith("AI - ")) {
      throw new Error(`"${read.name}" isn't an AI timeline, so Linker-Edit won't change it. Copy it with duplicate_timeline and work on the copy.`);
    }
    const frame = { width: Number(read.width), height: Number(read.height), fps: Number.parseFloat(String(read.frame_rate)) };
    if (!(frame.width > 0 && frame.height > 0 && frame.fps > 0)) throw new Error("Resolve didn't say this timeline's size and frame rate.");
    if (start < read.start_frame) throw new Error(`frame counts on the timeline, which starts at frame ${read.start_frame}.`);
    const compiled = compileTitle(design, { text: words, subtitle: text(input.subtitle) }, frame, duration);

    const title = (await placeTitles(connection, { timeline: read.id, track_name: "Titles" }, [{ start, compiled }]))[0]!;
    if (!title.pasted) {
      throw new Error(`Resolve added a Text+ title at frame ${start} (id ${title.id}) but didn't take the design into it. Take it off with remove_clips.`);
    }
    const check = [compiled.still.from, Math.floor(compiled.frames / 2), compiled.still.to - 1].map((offset) => start + offset);
    return {
      timeline: read.name,
      id: title.id,
      track: title.track,
      start: title.start,
      end: title.end,
      design: design.name,
      lines: compiled.lines,
      ...(title.notes.length ? { notes: title.notes } : {}),
      check: `Look with view_frames at ${check.join(", ")}: in place after the way in, the middle, and the last frame before the way out.`,
    };
  },

  async save_design(_connection, input, context) {
    const name = designName(input.name);
    if (STOCK_NAMES.some((stock) => stock.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is a stock design. Give yours its own name, with based_on: "${name}".`);
    const titlesDir = context.titlesDir ?? fusionTitlesDir();
    const based = text(input.based_on);
    const { name: _name, based_on: _based, ...fields } = input;
    // Without based_on, a saved design of that name changes, or a new one starts from the stock lower third.
    const saved = savedDesigns(titlesDir).find((design) => design.name.toLowerCase() === name.toLowerCase());
    const base = based ? findDesign(titlesDir, based) : (saved ?? STOCK.lower_third);
    const design = changeDesign(base, name, fields);
    const files = saveDesign(titlesDir, design, librarySetting(design));
    return {
      design,
      files,
      note: `add_animated_title takes design "${name}" from now on, in every project on this computer. Resolve lists it under "${DESIGNS_FOLDER}" in its Effects library, Titles, after its next restart, for the user to drag in by hand.`,
    };
  },

  async import_media(connection, input) {
    const paths = strings(input.paths);
    if (paths.length === 0) throw new Error("Pass the files to import in paths.");
    const bad = paths.filter((file) => !path.isAbsolute(file) || !fs.existsSync(file));
    if (bad.length) throw new Error(`These aren't files on this computer: ${bad.join(", ")}. Pass absolute paths.`);
    return connection.runScript("tool_import_media", input, 60);
  },

  async add_captions(connection, input, context) {
    const fixes = corrections(input.corrections);
    const from = num(input.from_frame) ?? Number.NEGATIVE_INFINITY;
    const to = num(input.to_frame) ?? Number.POSITIVE_INFINITY;
    const record = await textOfRecord(connection, { timeline: input.timeline, settings: languageSetting(text(input.language)), enabled: true }, fixes, context);
    if ("missing" in record) throw new Error(`${record.missing} Making subtitles from speech needs DaVinci Resolve Studio's AI features.`);
    return {
      timeline: record.timeline,
      subtitle_track: record.track,
      subtitles: record.kept ? "kept: they were on the timeline already, with any edits the user made" : "made from the audio by Resolve",
      ...(record.uncorrected ? { not_corrected: `${record.uncorrected} of the subtitles kept their old spelling: Resolve didn't take the corrections.` } : {}),
      tell_user: `The captions are Resolve's own subtitles on subtitle track ${record.track}: they can edit the text there. For animated captions they can drag one of Resolve's animated subtitle styles, such as Word Highlight, from the Effects library onto the subtitle track's header. No script can do that for them.`,
      captions: record.subtitles.filter((item) => item.start >= from && item.start <= to).map((item) => `${item.start}-${item.end}: ${item.text.replace(/\s*\n\s*/g, " / ")}`),
    };
  },

  async find_silences(_connection, input, context) {
    const files = strings(input.files);
    if (files.length === 0) throw new Error("Pass at least one file path in files.");
    const ffmpeg = ffmpegOf(context);
    const options = { minSilence: num(input.min_silence) ?? 0.5, thresholdDb: num(input.threshold_db) ?? -35, padding: num(input.padding) ?? 0.1 };
    return Promise.all(
      files.map(async (file) => {
        try {
          return await findSilences(ffmpeg, existingFile(file, context.dir), options);
        } catch (error) {
          return { file, error: error instanceof Error ? error.message : String(error) };
        }
      }),
    );
  },

  async view_frames(connection, input, context) {
    const root = context.framesRoot ?? path.join(os.tmpdir(), "linker-edit-frames");
    const file = text(input.file);
    if (file) {
      const seconds = numbers(input.seconds).slice(0, MAX_FRAMES);
      if (seconds.length === 0) throw new Error("Pass the moments to see in seconds.");
      const ffmpeg = ffmpegOf(context);
      const source = existingFile(file, context.dir);
      const dir = framesDir(root);
      const frames = await Promise.all(
        seconds.map(async (second, index) => {
          const out = path.join(dir, `frame-${index}.jpg`);
          return { seconds: second, file: out, ok: await mediaFrame(ffmpeg, source, second, out) };
        }),
      );
      return { result: { file: source, frames }, images: frames.filter((frame) => frame.ok).map((frame) => frame.file) };
    }
    const frames = numbers(input.frames).slice(0, MAX_FRAMES);
    if (frames.length === 0) throw new Error("Pass timeline frames, or a file with seconds.");
    const stills = await timelineStills(connection, context, input.timeline, frames);
    const missing = stills.frames.some((still) => !still.ok);
    return {
      result: { ...stills, ...(missing ? { note: "Resolve exported no still for some frames: outside the timeline, or Resolve is busy." } : {}) },
      images: stills.frames.flatMap((still) => (still.file ? [still.file] : [])),
    };
  },

  async reframe(connection, input, context) {
    const shape = text(input.shape) ?? "vertical";
    if (!Object.hasOwn(SHAPES, shape)) throw new Error('shape is "vertical" or "square".');
    const subjects = subjectsOf(input.clips);
    type Clip = { id: string; source_id: string; name: string; track: number; start: number; end: number; resolution: unknown };
    const target = await connection.runScript<{
      id: string;
      name: string;
      width: unknown;
      height: unknown;
      sizing: unknown;
      in_place: boolean;
      copied_from?: TimelineRef;
      clips: Clip[];
    }>("reframe_prepare", { timeline: input.timeline, name: text(input.name), shape, ...SHAPES[shape as Shape], by_hand: subjects.size > 0 }, 60);
    const frame = { width: Number(target.width), height: Number(target.height) };
    const sizing = inputSizing(target.sizing);
    // Reframing a vertical timeline again changes only the clips named, so the others keep what Smart Reframe did.
    const named = target.in_place && subjects.size > 0 ? target.clips.filter((clip) => subjects.has(clip.source_id)) : target.clips;
    const unknown = [...subjects.keys()].filter((id) => !target.clips.some((clip) => clip.source_id === id));
    const framed = named.flatMap((clip) => {
      const source = parseResolution(clip.resolution);
      const subject = subjects.get(clip.source_id);
      return source ? [{ clip, source, subject, properties: frameClip(source, frame, sizing, subject ?? MIDDLE) }] : [];
    });
    const keptAsIs = named.filter((clip) => !parseResolution(clip.resolution)).map((clip) => `${clip.name} (video track ${clip.track} at frame ${clip.start})`);
    const refused = framed.length
      ? (await connection.runScript<{ refused: string[] }>("reframe_apply", { timeline: target.id, clips: framed.map(({ clip, properties }) => ({ id: clip.id, properties })) }, 60)).refused
      : [];

    let smart = input.smart_reframe !== false;
    const clips = [];
    for (const { clip, source, subject, properties } of framed) {
      let placed = subject ? "subject" : "middle";
      let error: string | undefined;
      if (!subject && smart) {
        const outcome = await smartReframe(connection, target.id, clip.id, context);
        if (outcome === "done") placed = "smart reframe";
        else if (outcome === "unavailable") smart = false;
        else error = `Smart Reframe: ${outcome}`;
      }
      // Smart Reframe moves the picture itself, over the clip: only the zoom is ours.
      const set = placed === "smart reframe" ? { ZoomX: properties.ZoomX, ZoomY: properties.ZoomY } : properties;
      clips.push({ id: clip.id, name: clip.name, start: clip.start, end: clip.end, source: `${source.width}x${source.height}`, properties: set, placed, ...(error ? { error } : {}) });
    }

    const middles = clips.slice(0, MAX_FRAMES).map((clip) => clip.start + Math.floor((clip.end - clip.start) / 2));
    const stills = middles.length ? await timelineStills(connection, context, target.id, middles) : null;
    const soft = framed.filter(({ source }) => enlargement(source, frame) > 1).map(({ clip }) => clip.id);
    const notes = [
      clips.length > MAX_FRAMES ? `The images show the middle frame of the first ${MAX_FRAMES} clips; view_frames shows the rest.` : "The images show each clip's middle frame, in order.",
      ...(soft.length ? [`Enlarged past their own size, so soft: ${soft.join(", ")}.`] : []),
      ...(input.smart_reframe !== false && !smart ? ["This Resolve has no Smart Reframe: clips without a subject are centred."] : []),
    ];
    return {
      result: {
        timeline: target.name,
        id: target.id,
        ...(target.copied_from ? { copied_from: target.copied_from } : {}),
        width: frame.width,
        height: frame.height,
        sizing,
        clips,
        frames: stills?.frames.map(({ frame, ok }) => ({ frame, ok })) ?? [],
        ...(keptAsIs.length ? { kept_as_is: keptAsIs } : {}),
        ...(unknown.length ? { unknown_clips: unknown } : {}),
        ...(refused.length ? { refused } : {}),
        note: notes.join(" "),
      },
      images: stills?.frames.flatMap((still) => (still.file ? [still.file] : [])) ?? [],
    };
  },

  async export_timeline(connection, input, context) {
    const format = text(input.format) ?? "otio";
    const extension = EXTENSIONS[format];
    if (!extension) throw new Error(`Export formats are ${Object.keys(EXTENSIONS).join(", ")}.`);
    const dir = path.join(context.dir, "exports");
    fs.mkdirSync(dir, { recursive: true });
    const name = text(input.name);
    const result = await connection.runScript<{ path: string }>(
      "tool_export_timeline",
      { timeline: input.timeline, format, dir: dir.replaceAll("\\", "/"), extension, ...(name ? { name: safeName(name) } : {}) },
      60,
    );
    const file = path.resolve(result.path);
    if (!fs.existsSync(file)) throw new Error("Resolve said it exported the timeline, but the file isn't there.");
    return { ...result, path: file, relative: path.relative(context.dir, file).replaceAll("\\", "/") };
  },

  async import_timeline(connection, input, context) {
    const file = existingFile(text(input.path) ?? "", context.dir);
    if (!IMPORTABLE.has(path.extname(file).toLowerCase())) throw new Error("import_timeline reads .otio, .edl, .fcpxml, .xml and .aaf files.");
    return connection.runScript("tool_import_timeline", { ...input, path: file }, 60);
  },

  async detect_scene_cuts(connection, input, context) {
    type Status = { status: { JobStatus?: string; CompletionPercentage?: number }; clips: number; name: string };
    let started: { timeline_id: string; before: number } | null = null;
    try {
      started = await connection.runScript("scene_cuts_start", input, 60);
    } catch (error) {
      // Resolve may still be cutting when the script runs out of time; the status below says.
      if (!(error instanceof ResolveError && error.kind === "timeout")) throw error;
    }
    const timeline = started?.timeline_id ?? input.timeline;
    const deadline = Date.now() + 15 * 60_000;
    let status: Status;
    for (;;) {
      status = await connection.runScript<Status>("scene_cuts_status", { timeline }, 10);
      const job = status.status.JobStatus ?? "";
      if (!/^(Initializing|Analyzing|Processing|Running|InProgress|In Progress|Cutting)$/i.test(job) || Date.now() > deadline) break;
      // Resolve finishes the cut by itself; a stopped turn only stops waiting for it.
      if (context.signal?.aborted) throw new Error("Stopped by the user while Resolve was still detecting scene cuts.");
      await sleep(context.pollMs ?? 2000);
    }
    return { timeline: status.name, clips_before: started?.before ?? null, clips_after: status.clips, status: status.status };
  },

  async render_timeline(connection, input, context) {
    const audioOnly = input.audio_only === true;
    const dir = text(input.dir) ?? path.join(context.dir, "renders");
    if (!path.isAbsolute(dir)) throw new Error("dir must be an absolute folder.");
    const job = renderTimeline(
      connection,
      {
        timelineId: text(input.timeline) ?? null,
        dir,
        name: text(input.name),
        preset: text(input.preset),
        format: text(input.format) ?? (audioOnly ? "wav" : undefined),
        codec: text(input.codec),
        width: num(input.width),
        height: num(input.height),
        fromFrame: num(input.from_frame),
        toFrame: num(input.to_frame),
        ...(audioOnly ? { audio: true, video: false } : {}),
      },
      () => {},
      context.pollMs ?? 1000,
    );
    // An hour at most, so a stuck render doesn't hold Resolve forever; stopping the turn stops it too.
    const timer = setTimeout(job.stop, 60 * 60_000);
    if (context.signal?.aborted) job.stop();
    context.signal?.addEventListener("abort", job.stop, { once: true });
    const started = Date.now();
    const result = await job.finished.finally(() => {
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", job.stop);
    });
    if (result.event === "error" && result.stopped && context.signal?.aborted) throw new Error("Render stopped by the user.");
    if (result.event !== "done") throw new Error(result.event === "error" ? result.message : "The render didn't finish.");
    return { file: result.file, timeline: result.timeline.name, seconds: Math.round((Date.now() - started) / 1000) };
  },
};

/** Tools whose work starts in Node rather than in a tool_<name>.py script of their own. */
export const NODE_TOOLS = new Set(Object.keys(HANDLERS));

/** Runs one of Linker-Edit's Resolve tools. Its result is compact JSON, shortened when long. */
export async function runResolveTool(connection: ResolveConnection, name: string, input: Input, context: ToolContext): Promise<ToolResult> {
  const tool = findResolveTool(name);
  if (!tool) throw new Error(`There is no Resolve tool called ${name}.`);
  const handler = HANDLERS[name];
  const output = handler ? await handler(connection, input, context) : await connection.runScript(`tool_${name}`, input, tool.timeout ?? 30);
  const withImages = output && typeof output === "object" && "images" in output && "result" in output ? (output as { result: unknown; images: string[] }) : null;
  const json = JSON.stringify(withImages ? withImages.result : output);
  return { text: shortenText(json) ?? json, ...(withImages?.images.length ? { images: withImages.images } : {}) };
}
