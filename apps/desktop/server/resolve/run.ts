import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { shortenText } from "../providers/shorten.ts";
import { findFfmpeg } from "../transcribe/tools.ts";
import type { TranscriptResult } from "../transcribe/transcriber.ts";
import { ResolveError, type ResolveConnection } from "./connection.ts";
import { channelPeaks, findSilences, framesDir, mediaFrame, shrinkImage, soundChannel } from "./media.ts";
import { readSavedTimeline } from "../history/history.ts";
import { enlargement, frameClip, inputSizing, MIDDLE, parseResolution, SHAPES, type Point, type Shape } from "./reframe.ts";
import { renderTimeline } from "./render.ts";
import { changeDesign, designName, DESIGNS_FOLDER, findDesign, fusionTitlesDir, saveDesign, savedDesigns, STOCK, STOCK_NAMES, type TextDesign } from "./designs.ts";
import { captionLimits, compileCaption, compileTitle, librarySetting } from "./fusion.ts";
import { build, checkKeys, keyFrames, parseGraph, PICTURE, readsPicture, serialize, withValues, type FusionGraph } from "./graph.ts";
import { clipSpeech, correctText, groupCaptions, subtitleCaptions, type TimelineClip } from "./captions.ts";
import { findResolveTool } from "./tools.ts";
import { recordOrigin, type TimelineRef } from "./versions.ts";
import { analyzeTimeline } from "../study/timeline.ts";
import { normalizeLoudness, type LoudnessTarget } from "../study/measure.ts";

export interface ToolContext {
  /** The project's working folder, for exports and renders. */
  dir: string;
  /** Where frames for view_frames go; temporary. */
  framesRoot?: string;
  /** The ffmpeg to use; found when left out. */
  ffmpeg?: () => string;
  /** How often long jobs are checked on. */
  pollMs?: number;
  /** How long Resolve's subtitle job may sit at Initializing before it counts as stuck. */
  stuckMs?: number;
  /** Aborts when the user stops the turn: long jobs such as renders stop with it. */
  signal?: AbortSignal;
  /** Resolve's folder for Edit page titles, where saved designs go; this computer's when left out. */
  titlesDir?: string;
  /** The app's transcriber, for captions in a design; they can't follow the words without it. */
  transcribe?: (files: string[], language?: string) => Promise<TranscriptResult[]>;
}

export interface ToolResult {
  text: string;
  /** Image files for the agent to see, sent with the text. */
  images?: string[];
}

type Input = Record<string, unknown>;
type Handler = (connection: ResolveConnection, input: Input, context: ToolContext) => Promise<unknown>;

const MAX_FRAMES = 12;
// Captions placed per script, so a long video's stay inside the time Resolve gives a script: each is built from
// hundreds of calls into Fusion.
const CAPTIONS_PER_SCRIPT = 10;
const EXTENSIONS: Record<string, string> = { otio: "otio", edl: "edl", fcpxml: "fcpxml", fcp7xml: "xml", aaf: "aaf", csv: "csv", drt: "drt" };
const IMPORTABLE = new Set([".otio", ".edl", ".fcpxml", ".xml", ".aaf"]);

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const numbers = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item)) : []);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, "-").trim() || "timeline";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ffmpegOf = (context: ToolContext) => (context.ffmpeg ?? findFfmpeg)();

/** What get_timeline returns, as far as captions read it. */
interface TimelineRead {
  id: string;
  name: string;
  frame_rate: unknown;
  width: unknown;
  height: unknown;
  start_frame: number;
  audio: { items: (TimelineClip & { media: string | null; enabled?: boolean })[] }[];
  media: Record<string, { path: string; fps: unknown }>;
}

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

// The languages Resolve subtitles without its extended language support: the AUTO_CAPTION_* before AFRIKAANS.
const BASE_LANGUAGES = new Set(
  `DANISH DUTCH ENGLISH FINNISH FRENCH GERMAN HINDI INDONESIAN ITALIAN JAPANESE KOREAN MALAY MANDARIN_SIMPLIFIED NORWEGIAN
  POLISH PORTUGUESE ROMANIAN RUSSIAN SPANISH SWEDISH TAMIL THAI TURKISH VIETNAMESE`.split(/\s+/).map((name) => `AUTO_CAPTION_${name}`),
);

const languageSetting = (code: string | undefined): Record<string, string | boolean> => {
  const name = code && RESOLVE_LANGUAGES.get(code.trim().toLowerCase());
  if (!name) return {};
  return BASE_LANGUAGES.has(name) ? { SUBTITLE_LANGUAGE: name } : { SUBTITLE_LANGUAGE: name, SUBTITLE_EXTENDED_LANGUAGE_SUPPORT: true };
};

/**
 * The timeline's own Resolve subtitles: those already on it, with the user's edits, or new ones Resolve makes from its
 * audio. Corrections are made on the subtitle track itself, so it stays the text of record.
 */
async function textOfRecord(
  connection: ResolveConnection,
  args: { timeline: unknown; settings: Record<string, string | number | boolean>; enabled?: boolean },
  fixes: Record<string, string>,
  context: ToolContext,
): Promise<TextOfRecord> {
  let read = await connection.runScript<SubtitlesRead>("subtitles", { ...args, make: true }, 30);
  const kept = read.subtitles.length > 0;
  // Resolve makes them in the background; a stopped turn only stops waiting for them. No script can cancel the job.
  const started = Date.now();
  const stuckMs = context.stuckMs ?? 60_000;
  const running = () => /^(Initializing|Analyzing|Cancelling)$/.test(read.job.JobStatus ?? "");
  while (read.subtitles.length === 0 && running() && Date.now() < started + 30 * 60_000) {
    if (context.signal?.aborted) throw new Error("Stopped by the user while Resolve was still making subtitles.");
    // Resolve 21.2 kept one at Initializing behind its dialog for minutes.
    if (read.job.JobStatus === "Initializing" && Date.now() - started >= stuckMs) {
      return {
        missing: `Resolve's subtitle job stayed at Initializing for ${Math.round(stuckMs / 1000)} seconds, so Linker-Edit stopped waiting for it. No script can cancel it: if Resolve shows its subtitle dialog, the user cancels it there. Subtitles it still makes go on a subtitle track: under captions in a design, turn that track off so the words don't show twice.`,
      };
    }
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

/** Where a graph goes: on top of the timeline from a frame for a length, or into a clip as its effect. */
type Where = { start: number; frames: number } | { item: string };

/**
 * A graph place_fusion.py placed: a new clip with it (on a track), or a clip it is the effect of. built: false when
 * Fusion didn't make its output. missing, unknown and unread: the graph's tools Fusion didn't make, the inputs the ones
 * it made don't have, and those whose inputs Resolve didn't list.
 */
interface Placed {
  id: string;
  track?: number;
  start: number;
  end: number;
  built: boolean;
  /** An effect that replaced the clip's earlier one of the same name. */
  replaced?: boolean;
  notes: string[];
  missing?: string[];
  unknown?: Record<string, string[]>;
  unread?: string[];
}

/**
 * Builds graphs on a timeline with place_fusion.py, tool by tool, each under its name. Overlays go on the track `track`,
 * or on the top track named track_name.
 */
async function placeFusion(
  connection: ResolveConnection,
  target: { timeline: string; track_name?: string; track?: number; spans?: [number, number][] },
  placements: ({ graph: FusionGraph; macro: string } & Where)[],
): Promise<{ track: number | null; placed: Placed[] }> {
  const built = placements.map(({ graph, ...rest }) => ({ ...rest, build: build(graph) }));
  return connection.runScript<{ track: number | null; placed: Placed[] }>("place_fusion", { ...target, placements: built }, 60);
}

/** Fusion didn't make these of a graph's tools, as a sentence; empty when it made them all. */
const notMade = (placed: Placed) => (placed.missing?.length ? ` Fusion didn't make ${placed.missing.join(", ")}.` : "");

/** add_fusion's graph: a clip has one, which the next add_fusion on it replaces. */
const GRAPH_MACRO = "LinkerFusion";

/** add_fusion's target: a clip by id, or a new clip from a frame for a length on a named track. */
function fusionTarget(value: unknown): { clip: string } | { frame: number; duration: number; track: string } {
  const { clip, frame, duration, track, ...rest } = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const name = track === undefined ? "Graphics" : typeof track === "string" && track.trim() && track.length <= 60 ? track.trim() : null;
  if (typeof clip === "string" && clip && frame === undefined && duration === undefined && track === undefined && !Object.keys(rest).length) return { clip };
  if (clip === undefined && Number.isInteger(frame) && Number.isInteger(duration) && (duration as number) > 0 && name && !Object.keys(rest).length) {
    return { frame: frame as number, duration: duration as number, track: name };
  }
  throw new Error('target is {"clip": a video clip\'s id}, or {"frame": timeline frame, "duration": frames, "track": a track name}.');
}

/** Up to six frames to look at, from the first: the first, each keyframe, and the last. */
function framesToCheck(graph: FusionGraph, length: number) {
  const all = [...new Set([0, ...keyFrames(graph).filter((frame) => frame < length), length - 1])].sort((a, b) => a - b);
  return all.length <= 6 ? all : [0, 1, 2, 3, 4, 5].map((i) => all[Math.round((i * (all.length - 1)) / 5)]!);
}

/** What Fusion didn't take of placed macros, for the agent to fix; empty when it took everything. */
function notTaken(placed: Placed[]) {
  const missing = [...new Set(placed.flatMap((each) => each.missing ?? []))];
  const unknown = Object.fromEntries(placed.flatMap((each) => Object.entries(each.unknown ?? {})));
  const unread = [...new Set(placed.flatMap((each) => each.unread ?? []))];
  return {
    ...(missing.length ? { missing_tools: missing } : {}),
    ...(Object.keys(unknown).length ? { unknown_inputs: unknown } : {}),
    ...(unread.length ? { inputs_not_checked: unread } : {}),
  };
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
  // Reads the timeline as get_timeline does, with every clip's details, and works the numbers out here.
  // Resolve's Python can't load unicodedata, so the search goes in both of Unicode's spellings of an accented letter.
  async list_media(connection, input) {
    const search = text(input.search);
    return connection.runScript("tool_list_media", { ...input, ...(search ? { search: [...new Set([search.normalize("NFC"), search.normalize("NFD")])] } : {}) }, 30);
  },
  async study_timeline(connection, input) {
    return analyzeTimeline(await connection.runScript("tool_get_timeline", { timeline: input.timeline, properties: true }, 60));
  },
  // A mic plugged into one side of a camera plays on one side only: says which clips' files have sound on one channel.
  async add_clips(connection, input, context) {
    type Added = { added: { id: string; type: string | null; media: string | null }[]; files: Record<string, string | null> };
    const { files, ...result } = await connection.runScript<Added>("tool_add_clips", input, 60);
    const heard = Map.groupBy(
      result.added.filter((item) => item.type === "audio" && item.media),
      (item) => item.media!,
    );
    let ffmpeg: string;
    try {
      ffmpeg = ffmpegOf(context);
    } catch {
      return result;
    }
    const found = await Promise.all(
      [...heard].map(async ([media, items]) => {
        const file = files[media];
        const channel = file && fs.existsSync(file) ? soundChannel(await channelPeaks(ffmpeg, file)) : null;
        return channel ? [{ media, channel, item_ids: items.map((item) => item.id) }] : [];
      }),
    );
    const oneChannel = found.flat();
    if (oneChannel.length === 0) return result;
    return { ...result, one_channel: oneChannel, note: "These clips' sound is on one channel only, so it plays on one side. set_clip_properties with their item_ids and audio_channel plays it on both." };
  },
    // Both remember what the new timeline is a version of, so the user can make it the main one later.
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
        name: `${metadata.name} (restored ${commit.trim().slice(0, 7)})`,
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
    const found = findDesign(titlesDir, text(input.design) ?? "lower_third", "title");
    const position = input.position === undefined ? {} : { position: input.position };
    const design = changeDesign(found, found.name, position);
    const start = num(input.frame);
    if (start === undefined || !Number.isInteger(start)) throw new Error("Pass frame: the timeline frame the title starts at.");
    const duration = num(input.duration);
    if (duration !== undefined && !(Number.isInteger(duration) && duration > 0)) throw new Error("duration is a whole number of frames.");
    type Read = { id: string; name: string; width: unknown; height: unknown; frame_rate: unknown; start_frame: number };
    const read = await connection.runScript<Read>("tool_get_timeline", { timeline: input.timeline, track_type: "video", from_frame: start, to_frame: start }, 30);
    const frame = { width: Number(read.width), height: Number(read.height), fps: Number.parseFloat(String(read.frame_rate)) };
    if (!(frame.width > 0 && frame.height > 0 && frame.fps > 0)) throw new Error("Resolve didn't say this timeline's size and frame rate.");
    if (start < read.start_frame) throw new Error(`frame counts on the timeline, which starts at frame ${read.start_frame}.`);
    const compiled = compileTitle(design, { text: words, subtitle: text(input.subtitle) }, frame, duration);

    const title = (await placeFusion(connection, { timeline: read.id, track_name: "Titles" }, [{ graph: compiled.graph, macro: compiled.macro, start, frames: compiled.frames }])).placed[0]!;
    if (!title.built) {
      throw new Error(`Resolve added a Text+ title at frame ${start} (id ${title.id}) but didn't take the design into it.${notMade(title)} Take it off with remove_clips.`);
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
      ...notTaken([title]),
      check: `Look with view_frames at ${check.join(", ")}: in place after the way in, the middle, and the last frame before the way out.`,
    };
  },

  async save_design(_connection, input, context) {
    const name = designName(input.name);
    if (STOCK_NAMES.some((stock) => stock.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is a stock design. Give yours its own name, with based_on: "${name}".`);
    const titlesDir = context.titlesDir ?? fusionTitlesDir();
    const based = text(input.based_on);
    const { name: _name, based_on: _based, ...fields } = input;
    if (input.graph !== undefined) {
      const { graph: _graph, ...others } = fields;
      if (based || Object.keys(others).length) throw new Error(`A graph design is its name and graph, without ${[...(based ? ["based_on"] : []), ...Object.keys(others)].join(", ")}.`);
      const graph = parseGraph(input.graph);
      const files = saveDesign(titlesDir, { kind: "graph", name, graph }, serialize(graph, GRAPH_MACRO).setting);
      const controls = graph.controls.map((control) => control.name);
      return {
        design: name,
        kind: "graph",
        ...(controls.length ? { controls } : {}),
        files,
        note: `add_fusion takes design "${name}" from now on, in every project on this computer${controls.length ? ", with values for its controls" : ""}. Resolve lists it under "${DESIGNS_FOLDER}" in its Effects library, ${readsPicture(graph) ? "Effects" : "Titles"}, after its next restart, for the user to drag in by hand.`,
      };
    }
    // Without based_on, a saved design of that name changes, or a new one starts from the stock lower third.
    const saved = savedDesigns(titlesDir).find((design): design is TextDesign => design.kind !== "graph" && design.name.toLowerCase() === name.toLowerCase());
    const base = based ? findDesign(titlesDir, based) : (saved ?? STOCK.lower_third);
    if (base.kind === "graph") throw new Error(`"${base.name}" is a graph design: pass graph to save one.`);
    const design = changeDesign(base, name, fields);
    const files = saveDesign(titlesDir, design, librarySetting(design));
    return {
      design,
      files,
      note: `add_animated_title takes design "${name}" from now on, in every project on this computer. Resolve lists it under "${DESIGNS_FOLDER}" in its Effects library, Titles, after its next restart, for the user to drag in by hand.`,
    };
  },

  async add_fusion(connection, input, context) {
    if ((input.graph === undefined) === (input.design === undefined)) throw new Error("Pass graph, or design: a graph design saved with save_design.");
    const name = text(input.design);
    const design = name ? findDesign(context.titlesDir ?? fusionTitlesDir(), name, "graph") : null;
    const graph = withValues(design ? design.graph : parseGraph(input.graph), input.values);
    const target = fusionTarget(input.target);
    const onClip = "clip" in target;
    if (!onClip && readsPicture(graph)) throw new Error(`The graph reads ${PICTURE}, a clip's picture, so it is a clip's effect: pass target {"clip": its id}.`);

    type Read = { id: string; name: string; start_frame: number; video: { items: { id: string; start: number; end: number }[] }[] };
    const read = await connection.runScript<Read>("tool_get_timeline", { timeline: input.timeline, track_type: "video", ...(onClip ? {} : { from_frame: target.frame, to_frame: target.frame }) }, 30);
    let where: Where;
    let start: number;
    if (onClip) {
      const clip = read.video.flatMap((track) => track.items).find((item) => item.id === target.clip);
      if (!clip) throw new Error(`There is no video clip ${target.clip} on "${read.name}". get_timeline lists its clips.`);
      where = { item: clip.id };
      start = clip.start;
      checkKeys(graph, clip.end - clip.start);
    } else {
      if (target.frame < read.start_frame) throw new Error(`frame counts on the timeline, which starts at frame ${read.start_frame}.`);
      where = { start: target.frame, frames: target.duration };
      start = target.frame;
      checkKeys(graph, target.duration);
    }

    const result = await placeFusion(connection, { timeline: read.id, track_name: onClip ? undefined : target.track }, [{ graph, macro: GRAPH_MACRO, ...where }]);
    const placed = result.placed[0]!;
    if (!placed.built) {
      throw new Error(
        onClip
          ? `Resolve didn't take the graph into clip ${placed.id}'s Fusion composition.${notMade(placed)}${placed.replaced ? " Its earlier add_fusion effect is gone; the clip shows its picture as it was before that." : ""}`
          : `Resolve added a Text+ title at frame ${start} (id ${placed.id}) but didn't take the graph into it.${notMade(placed)} Take it off with remove_clips.`,
      );
    }
    const notes = [...placed.notes, ...(onClip && !readsPicture(graph) ? [`The graph doesn't read ${PICTURE}, so the clip's own picture doesn't show.`] : [])];
    const check = framesToCheck(graph, placed.end - placed.start).map((offset) => placed.start + offset);
    return {
      timeline: read.name,
      id: placed.id,
      ...(onClip ? { effect: placed.replaced ? "replaced the clip's earlier add_fusion effect" : "added" } : { track: placed.track }),
      start: placed.start,
      end: placed.end,
      ...(design ? { design: design.name } : {}),
      ...(notes.length ? { notes } : {}),
      ...notTaken([placed]),
      check: `Look with view_frames at ${check.join(", ")}: the first frame, the keyframes and the last.`,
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
    const inRange = (at: number) => at >= from && at <= to;

    // No design asked for: Resolve's own subtitles are the captions.
    const name = text(input.design);
    if (!name) {
      const record = await textOfRecord(connection, { timeline: input.timeline, settings: languageSetting(text(input.language)), enabled: true }, fixes, context);
      if ("missing" in record) throw new Error(`${record.missing} Making subtitles from speech needs DaVinci Resolve Studio's AI features.`);
      return {
        timeline: record.timeline,
        subtitle_track: record.track,
        subtitles: record.kept ? "kept: they were on the timeline already, with any edits the user made" : "made from the audio by Resolve",
        ...(record.uncorrected ? { not_corrected: `${record.uncorrected} of the subtitles kept their old spelling: Resolve didn't take the corrections.` } : {}),
        tell_user: `The captions are Resolve's own subtitles on subtitle track ${record.track}: they can edit the text there. For animated captions they can drag one of Resolve's animated subtitle styles, such as Word Highlight, from the Effects library onto the subtitle track's header. No script can do that for them.`,
        captions: record.subtitles.filter((item) => inRange(item.start)).map((item) => `${item.start}-${item.end}: ${item.text.replace(/\s*\n\s*/g, " / ")}`),
      };
    }

    const design = findDesign(context.titlesDir ?? fusionTitlesDir(), name, "caption");
    if (!context.transcribe) throw new Error("Transcription is off here, so captions in a design can't follow the words. Leave out design for Resolve's own subtitles.");
    const track = num(input.track) ?? 1;
    const read = await connection.runScript<TimelineRead>(
      "tool_get_timeline",
      { timeline: input.timeline, track_type: "audio", track, from_frame: num(input.from_frame), to_frame: num(input.to_frame) },
      30,
    );
    const frame = { width: Number(read.width), height: Number(read.height), fps: Number.parseFloat(String(read.frame_rate)) };
    if (!(frame.width > 0 && frame.height > 0 && frame.fps > 0)) throw new Error("Resolve didn't say this timeline's size and frame rate.");
    const clips = (read.audio[0]?.items ?? []).filter((clip) => clip.media && read.media[clip.media]?.path && clip.enabled !== false);
    if (clips.length === 0) throw new Error(`Audio track ${track} of "${read.name}" has no clips with media there. Pass track: the audio track with the speech.`);

    const files = [...new Set(clips.map((clip) => read.media[clip.media!]!.path))];
    const results = await context.transcribe(files, text(input.language));
    const failed = results.flatMap((result) => ("error" in result ? [`${result.file}: ${result.error}`] : []));
    const timeline = { start_frame: read.start_frame, fps: frame.fps };
    const speech = clips.flatMap((clip) => {
      const media = read.media[clip.media!]!;
      const result = results[files.indexOf(media.path)];
      if (!result || "error" in result) return [];
      const part = clipSpeech(clip, result.transcript.segments.flatMap((segment) => segment.words), Number.parseFloat(String(media.fps)) || frame.fps, timeline);
      return [{ ...part, words: part.words.map((word) => ({ ...word, text: correctText(word.text, fixes) })) }];
    });
    const limits = captionLimits(design, frame);
    const heardLanguage = results.flatMap((result) => ("error" in result ? [] : [result.transcript.language]))[0];
    const record = await textOfRecord(
      connection,
      {
        timeline: read.id,
        settings: {
          ...languageSetting(text(input.language) ?? heardLanguage),
          SUBTITLE_CHARS_PER_LINE: Math.min(60, limits.chars),
          SUBTITLE_LINE_BREAK: design.lines > 1 ? "AUTO_CAPTION_LINE_DOUBLE" : "AUTO_CAPTION_LINE_SINGLE",
        },
      },
      fixes,
      context,
    );
    const seconds = (at: number) => (at - read.start_frame) / frame.fps;
    // Without Resolve's subtitles, the captions come from the transcript alone.
    const captions =
      "missing" in record
        ? groupCaptions(
            speech.map((part) => ({ ...part, words: part.words.filter((word) => inRange(read.start_frame + word.start * frame.fps)) })),
            limits,
          )
        : subtitleCaptions(
            record.subtitles.filter((item) => inRange(item.start)).map((item) => ({ start: seconds(item.start), end: seconds(item.end), text: correctText(item.text, fixes) })),
            speech,
            limits,
          );
    if (captions.length === 0) {
      throw new Error(`There is no speech on audio track ${track} of "${read.name}" there.${failed.length ? ` Not transcribed: ${failed.join("; ")}` : ""}`);
    }

    // One Fusion title per caption, on a "Captions" track the first script picks, free where every caption goes, and the
    // others keep to.
    const compiled = captions.map((caption) => compileCaption(design, caption, frame));
    const spans = compiled.map((caption): [number, number] => [read.start_frame + caption.start, read.start_frame + caption.start + caption.frames]);
    const placed: Placed[] = [];
    let captionTrack: number | undefined;
    for (let i = 0; i < compiled.length; i += CAPTIONS_PER_SCRIPT) {
      if (context.signal?.aborted) throw new Error(`Stopped by the user after ${placed.length} of ${compiled.length} captions: ${placed.map((title) => title.id).join(", ")}.`);
      const batch = compiled.slice(i, i + CAPTIONS_PER_SCRIPT).map((caption) => ({ graph: caption.graph, macro: caption.macro, start: read.start_frame + caption.start, frames: caption.frames }));
      const result = await placeFusion(connection, { timeline: read.id, track_name: "Captions", ...(captionTrack ? { track: captionTrack } : { spans }) }, batch);
      captionTrack = result.track ?? undefined;
      placed.push(...result.placed);
    }
    if (!("missing" in record)) await connection.runScript("subtitles", { timeline: read.id, enabled: false }, 30);
    const plain = placed.filter((title) => !title.built).map((title) => title.id);
    const notes = placed.flatMap((title) => title.notes);
    const frameOf = (at: number) => read.start_frame + Math.round(at * frame.fps);
    return {
      timeline: read.name,
      design: design.name,
      track: captionTrack,
      ids: placed.map((title) => title.id),
      ...("missing" in record
        ? { subtitles: `none: ${record.missing} These captions come from Linker-Edit's transcript, so there is no text to edit in Resolve.` }
        : {
            subtitle_track: record.track,
            subtitles: `${record.kept ? "kept, with any edits the user made" : "made from the audio by Resolve"}. They hold the captions' text and are turned off so the captions don't show twice. When the user edits them, take the caption clips off with remove_clips and call add_captions again with the same design.`,
            ...(record.uncorrected ? { not_corrected: `${record.uncorrected} of the subtitles kept their old spelling: Resolve didn't take the corrections. The captions have them.` } : {}),
          }),
      ...(plain.length ? { not_designed: `Resolve didn't take the design into ${plain.length} of the clips, which are plain Text+ titles: ${plain.join(", ")}. Take them off with remove_clips.` } : {}),
      ...(notes.length ? { notes: notes.length > 5 ? [...notes.slice(0, 5), `And ${notes.length - 5} more like these.`] : notes } : {}),
      ...notTaken(placed),
      ...(failed.length ? { not_transcribed: failed } : {}),
      check: "Look with view_frames at a few word times. Check names and numbers below: fix them with corrections.",
      captions: captions.map((caption) => `${frameOf(caption.start)}-${frameOf(caption.end)}: ${caption.lines.map((line) => line.map((word) => word.text).join(" ")).join(" / ")}`),
    };
  },

  async find_silences(_connection, input, context) {
    const files = strings(input.files);
    if (files.length === 0) throw new Error("Pass at least one file path in files.");
    const ffmpeg = ffmpegOf(context);
    const options = {
      minSilence: num(input.min_silence) ?? 0.5,
      thresholdDb: num(input.threshold_db) ?? -35,
      padding: num(input.padding) ?? 0.1,
      speechBand: input.speech_band === true,
    };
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
    const loudness = loudnessTarget(input.loudness);
    const ffmpeg = loudness ? ffmpegOf(context) : null;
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
    const rendered = { file: result.file, timeline: result.timeline.name, seconds: Math.round((Date.now() - started) / 1000) };
    if (!loudness || !ffmpeg) return rendered;
    try {
      return { ...rendered, loudness: await normalizeLoudness(ffmpeg, result.file, loudness, context.signal) };
    } catch (error) {
      throw new Error(`Rendered ${result.file}, but its loudness is as Resolve made it: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

/** render_timeline's loudness, within what ffmpeg's loudnorm takes; null when there is none. */
function loudnessTarget(value: unknown): LoudnessTarget | null {
  if (value === undefined || value === null) return null;
  const raw = typeof value === "object" ? (value as Input) : {};
  const lufs = num(raw.lufs);
  const truePeak = num(raw.true_peak) ?? -1;
  if (lufs === undefined || lufs < -70 || lufs > -5 || truePeak < -9 || truePeak > 0) {
    throw new Error("loudness takes lufs, from -70 to -5 such as -14, and true_peak in dBTP, from -9 to 0, by default -1.");
  }
  return { lufs, true_peak: truePeak };
}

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
  return { text: shortenText(json, tool.maxChars) ?? json, ...(withImages?.images.length ? { images: withImages.images } : {}) };
}
