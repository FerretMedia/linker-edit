// Measures a video without a model: its size, shots, sound and loudness, and a contact sheet of its frames, with
// the ffmpeg Linker-Edit ships. This is what an agent studies a brand's example videos with, and what brings a render
// to a brand's loudness.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { parseSilences } from "../resolve/media.ts";
import { type Bucket, histogram, perMinute, round, type Spread, spread, windowSeconds } from "./stats.ts";

/** Bump when a Study changes shape or how it is measured, so cached ones are measured again. */
export const STUDY_VERSION = 3;

/** The opening, measured and shown on its own: what a viewer sees before they decide to stay. */
export const OPENING_SECONDS = 10;

export interface Cut {
  /** Seconds from the start: the first frame of the new picture. */
  at: number;
  /** "hard": the picture changes to another shot. "jump": a smaller change that stands out from the frames around it. */
  kind: "hard" | "jump";
}

export interface Shots {
  count: number;
  average_seconds: number;
  median_seconds: number;
  longest_seconds: number;
  cuts_per_minute: number;
  /** Where the picture changes, in seconds, hard and jump cuts both. */
  cuts: number[];
  hard_cuts: number;
  jump_cuts: number;
  /** Which of cuts are jump cuts. */
  jump_cut_times: number[];
  /** Shot lengths in seconds. */
  length: Spread;
  length_histogram: Bucket[];
  /** Cuts per minute in each window from the start. */
  pace: { window_seconds: number; cuts_per_minute: number[] };
  opening: { seconds: number; hard_cuts: number; jump_cuts: number; cuts_per_minute: number; first_cut_at: number | null };
}

export interface Sound {
  /** How much of the video is quiet, 0 to 1. Near 0 usually means music or ambience runs under everything. */
  quiet_share: number;
  /** Quiet stretches of 0.4 seconds or longer. */
  pauses: number;
  longest_pause_seconds: number;
  median_pause_seconds: number;
}

export interface ContactSheet {
  /** A JPEG of small frames, left to right and top to bottom. */
  file: string;
  frames: number;
  /** Frame n (from 0) is at about n × this many seconds. */
  step_seconds: number;
}

/** Where a study's contact sheets go. */
export interface SheetFiles {
  whole: string;
  opening: string;
}

export interface Study {
  version: number;
  file: string;
  /** Size and modification time when it was measured, to spot a changed file. */
  size: number;
  modified: number;
  duration: number;
  width: number | null;
  height: number | null;
  /** "16:9", "9:16", "1:1"… */
  aspect: string | null;
  fps: number | null;
  loudness_lufs: number | null;
  /** How far loudness swings over the video, in LU: about 3 to 6 for tightly compressed talk, more for dynamic sound. */
  loudness_range_lu: number | null;
  /** The loudest moment, between samples too. Above 0 it distorts. */
  true_peak_db: number | null;
  /** Null when the picture couldn't be read. */
  shots: Shots | null;
  /** Null when the file has no audio. */
  sound: Sound | null;
  sheet: ContactSheet | null;
  /** The first OPENING_SECONDS, denser. Null when the video is so short the whole sheet already shows it as close. */
  opening_sheet: ContactSheet | null;
}

function run(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<{ code: number; log: string }> {
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { windowsHide: true, timeout: 30 * 60_000, maxBuffer: 256 * 1024 * 1024, signal }, (error, _stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, log: String(stderr) }),
    );
  });
}

const COMMON_ASPECTS: [number, string][] = [
  [16 / 9, "16:9"],
  [9 / 16, "9:16"],
  [1, "1:1"],
  [4 / 5, "4:5"],
  [4 / 3, "4:3"],
  [3 / 4, "3:4"],
  [21 / 9, "21:9"],
  [2.39, "2.39:1"],
  [1.9, "1.9:1"],
];

export function aspectName(width: number, height: number): string {
  const ratio = width / height;
  const known = COMMON_ASPECTS.find(([value]) => Math.abs(value - ratio) / value < 0.02);
  return known ? known[1] : `${round(ratio)}:1`;
}

/** The picture's size as it is shown (phones record sideways and say so), frame rate and length, from ffmpeg's log. */
export function parseVideoInfo(log: string): Pick<Study, "duration" | "width" | "height" | "aspect" | "fps"> & { audio: boolean } {
  const input = log.split(/\nOutput #0|\nStream mapping:/)[0] ?? log;
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(input);
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0;
  const video = /Stream #\d+:\d+[^\n]*: Video: [^\n]*?\b(\d{2,5})x(\d{2,5})\b([^\n]*)/.exec(input);
  let width = video ? Number(video[1]) : null;
  let height = video ? Number(video[2]) : null;
  const rotation = /rotation of (-?[\d.]+) degrees/.exec(input);
  if (width && height && rotation && Math.abs(Math.round(Number(rotation[1]) / 90)) % 2 === 1) [width, height] = [height, width];
  const rate = video ? /([\d.]+) fps/.exec(video[3] ?? "") : null;
  return {
    duration: round(duration, 3),
    width,
    height,
    aspect: width && height ? aspectName(width, height) : null,
    fps: rate ? Number(rate[1]) : null,
    audio: /Stream #\d+:\d+[^\n]*: Audio:/.test(input),
  };
}

/** The cut pass's log, parsed. */
export interface FrameDiffs {
  times: number[];
  /** Mean absolute difference from the frame before, 0 to 100, from ffmpeg's scdet on a 320-pixel-wide picture. */
  diffs: number[];
  keyframes: boolean[];
}

/**
 * One pass over the picture, made small first: finding cuts doesn't need the full picture, and it is many times faster.
 * It prints every frame's difference from the one before, then which frames are keyframes.
 */
export const CUT_PASS_FILTER = "scale=320:-2,scdet=threshold=100,metadata=mode=print:key=lavfi.scd.mafd,select='eq(pict_type,I)',showinfo";

export function parseFrameDiffs(log: string): FrameDiffs {
  const times: number[] = [];
  const diffs: number[] = [];
  const keyTimes: number[] = [];
  let pending: number | null = null;
  for (const line of log.split("\n")) {
    const frame = /Parsed_metadata_\d+ @ [^\]]+\] frame:\d+\s+pts:\S+\s+pts_time:([\d.e+-]+)/.exec(line);
    if (frame) {
      pending = Number(frame[1]);
      continue;
    }
    const diff = /lavfi\.scd\.mafd=([\d.]+)/.exec(line);
    if (diff && pending !== null) {
      times.push(pending);
      diffs.push(Number(diff[1]));
      pending = null;
      continue;
    }
    const key = /Parsed_showinfo_\d+ @ [^\]]+\] n:\s*\d+ pts:\s*\S+ pts_time:([\d.e+-]+)/.exec(line);
    if (key) keyTimes.push(Number(key[1]));
  }
  const keys = new Set(keyTimes.map((time) => nearestFrame(times, time)));
  return { times, diffs, keyframes: times.map((_, i) => keys.has(i)) };
}

function nearestFrame(times: number[], time: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < time) low = middle + 1;
    else high = middle;
  }
  return low > 0 && time - times[low - 1]! < times[low]! - time ? low - 1 : low;
}

// Tuned on the real footage study.test.ts runs: a punch-in scored at most 12.7, a camera-angle change at least 19.8.
const HARD_CUT = 16;
// A jump cut stands out from the frames on either side by JUMP_RATIO and JUMP_MARGIN; movement raises several in a row.
const JUMP_RATIO = 2.25;
const JUMP_MARGIN = 0.5;
const AROUND = 2;

/** An encoder's scheduled keyframes, a small jump in low-bitrate video: the longest gap between keyframes, when it is also the commonest. */
function scheduledKeyframes(keyframes: boolean[]): Set<number> {
  const at = keyframes.flatMap((key, i) => (key ? [i] : []));
  const gaps = new Map<number, number>();
  for (let i = 1; i < at.length; i += 1) gaps.set(at[i]! - at[i - 1]!, (gaps.get(at[i]! - at[i - 1]!) ?? 0) + 1);
  const longest = Math.max(0, ...gaps.keys());
  const times = gaps.get(longest) ?? 0;
  if (times < 3 || [...gaps.values()].some((count) => count > times)) return new Set();
  return new Set(at.filter((frame, i) => i > 0 && frame - at[i - 1]! === longest));
}

export function findCuts({ times, diffs, keyframes }: FrameDiffs): Cut[] {
  const scheduled = scheduledKeyframes(keyframes);
  const cuts: Cut[] = [];
  for (let i = 1; i < diffs.length; i += 1) {
    const diff = diffs[i]!;
    // ffmpeg's scene score: a change the frame before didn't also have.
    if (Math.min(diff, Math.abs(diff - diffs[i - 1]!)) >= HARD_CUT) {
      cuts.push({ at: round(times[i]!, 3), kind: "hard" });
      continue;
    }
    if (scheduled.has(i)) continue;
    let around = 0;
    for (let j = Math.max(0, i - AROUND); j <= Math.min(diffs.length - 1, i + AROUND); j += 1) if (j !== i) around = Math.max(around, diffs[j]!);
    if (diff >= JUMP_RATIO * around && diff - around >= JUMP_MARGIN) cuts.push({ at: round(times[i]!, 3), kind: "jump" });
  }
  return cuts;
}

// Shot lengths in seconds, as editors think of them: flash, quick, a sentence, a held shot.
const SHOT_BUCKETS = [0, 0.5, 1, 1.5, 2, 3, 4, 6, 10];

/** Shot lengths, pace and the opening, from where the picture cuts. */
export function shotsOf(cuts: Cut[], duration: number): Shots | null {
  if (duration <= 0) return null;
  const inside = cuts.filter((cut) => cut.at > 0 && cut.at < duration);
  const times = inside.map((cut) => cut.at);
  const edges = [0, ...times, duration];
  const lengths = edges.slice(1).map((end, index) => end - edges[index]!);
  const length = spread(lengths)!;
  const window = windowSeconds(duration);
  const opening = Math.min(OPENING_SECONDS, duration);
  const early = inside.filter((cut) => cut.at < opening);
  return {
    count: lengths.length,
    average_seconds: round(duration / lengths.length),
    median_seconds: length.median,
    longest_seconds: length.max,
    cuts_per_minute: round((times.length / duration) * 60, 1),
    cuts: times.map((time) => round(time)),
    hard_cuts: inside.filter((cut) => cut.kind === "hard").length,
    jump_cuts: inside.filter((cut) => cut.kind === "jump").length,
    jump_cut_times: inside.filter((cut) => cut.kind === "jump").map((cut) => round(cut.at)),
    length,
    length_histogram: histogram(lengths, SHOT_BUCKETS),
    pace: { window_seconds: window, cuts_per_minute: perMinute(times, duration, window) },
    opening: {
      seconds: round(opening),
      hard_cuts: early.filter((cut) => cut.kind === "hard").length,
      jump_cuts: early.filter((cut) => cut.kind === "jump").length,
      cuts_per_minute: round((early.length / opening) * 60, 1),
      first_cut_at: early[0] ? round(early[0].at) : null,
    },
  };
}

/** Shots from the cut pass's log. */
export function parseShots(log: string, duration: number): Shots | null {
  return shotsOf(findCuts(parseFrameDiffs(log)), duration);
}

/** How quiet the video gets, from ffmpeg's silencedetect log. */
export function parseSound(log: string): Sound {
  const { duration, silences, silent_seconds } = parseSilences(log, 0);
  const lengths = silences.map(([start, end]) => end - start).sort((a, b) => a - b);
  return {
    quiet_share: duration > 0 ? round(silent_seconds / duration) : 0,
    pauses: lengths.length,
    longest_pause_seconds: round(lengths.at(-1) ?? 0),
    median_pause_seconds: round(lengths[Math.floor(lengths.length / 2)] ?? 0),
  };
}

/** Integrated loudness, loudness range and true peak, from the summary ffmpeg's ebur128 ends its log with. */
export function parseLoudness(log: string): { loudness: number | null; range: number | null; peak: number | null } {
  const value = (pattern: RegExp) => {
    const match = pattern.exec(log);
    return match && Number.isFinite(Number(match[1])) ? Number(match[1]) : null;
  };
  return {
    loudness: value(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS/),
    range: value(/Loudness range:\s*\n\s*LRA:\s*(-?[\d.]+) LU/),
    peak: value(/True peak:\s*\n\s*Peak:\s*(-?[\d.]+) dBFS/),
  };
}

export interface LoudnessTarget {
  lufs: number;
  true_peak: number;
}

export interface Loudness {
  lufs: number | null;
  true_peak: number | null;
  range_lu: number | null;
}

const METER = "ebur128=framelog=verbose:peak=true";

async function measureLoudness(ffmpeg: string, file: string, filter: string, signal?: AbortSignal) {
  const { code, log } = await run(ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", filter, "-f", "null", "-"], signal);
  if (signal?.aborted) throw new Error("Stopped.");
  if (code !== 0) throw new Error(`ffmpeg couldn't measure the sound of ${file}: ${log.trim().split("\n").at(-1) ?? ""}`);
  const { loudness, range, peak } = parseLoudness(log);
  return { log, loudness: { lufs: loudness, true_peak: peak, range_lu: range } satisfies Loudness };
}

/** The JSON loudnorm prints last. */
const loudnorm = (log: string) => JSON.parse([...log.matchAll(/\{\s*"input_i"[^}]*\}/g)].at(-1)?.[0] ?? "null") as Record<string, string> | null;

// ffmpeg's encoders for the codecs it reads under another name.
const ENCODERS: Record<string, string> = { mp3: "libmp3lame", opus: "libopus", vorbis: "libvorbis" };

// Within this many LU of the target is close enough, as EBU R128 allows; loudnorm gets this many tries at it.
const TOLERANCE_LU = 0.5;
const TRIES = 4;

/**
 * Makes a file meet a loudness target, which Resolve can't: measures it, evens out its first audio stream with
 * ffmpeg's loudnorm from what it measured (one gain change when that keeps true peaks under the target, a limiter
 * otherwise), and measures the result. The picture and any other streams are copied untouched; the sound is encoded
 * again in its own codec, and replaces the file.
 */
export async function normalizeLoudness(ffmpeg: string, file: string, target: LoudnessTarget, signal?: AbortSignal) {
  const first = await measureLoudness(ffmpeg, file, `${METER},loudnorm=I=${target.lufs}:TP=${target.true_peak}:print_format=json`, signal);
  const measured = loudnorm(first.log);
  const input = first.log.split(/\nOutput #0|\nStream mapping:/)[0] ?? "";
  const audio = /Stream #\d+:\d+[^\n]*: Audio: (\w+)[^\n]*?, (\d+) Hz/.exec(input);
  if (!measured || !audio) throw new Error(`ffmpeg couldn't measure the sound of ${file}.`);
  const [, codec, rate] = audio as unknown as [string, string, string];
  // A loudness range under the target's lets loudnorm use one gain change rather than compress.
  const range = Math.min(50, Math.max(7, Math.ceil(Number(measured.input_lra))));
  const parsed = /^(.*)(\.[^.]+)$/.exec(file);
  const temp = parsed ? `${parsed[1]}.loudness${parsed[2]}` : `${file}.loudness`;
  try {
    let aim = target.lufs;
    let ceiling = target.true_peak;
    let after: Loudness = first.loudness;
    let normalization: string | null = null;
    for (let tries = 0; tries < TRIES; tries += 1) {
      const filter = [
        `loudnorm=I=${aim}:TP=${ceiling}:LRA=${range}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}`,
        `measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:print_format=json`,
      ].join(":");
      const encoded = await run(
        ffmpeg,
        [
          // Not the timecode track Resolve writes: ffmpeg can't copy it into an mp4 again.
          "-hide_banner", "-nostats", "-y", "-i", file, "-map", "0", "-map", "-0:d?", "-c", "copy",
          "-c:a:0", ENCODERS[codec] ?? codec,
          // A high bitrate, not the source's average: each lossy encode loses a little, and less loses less.
          ...(/^(pcm_|flac|alac)/.test(codec) ? [] : ["-b:a:0", "320k"]),
          // loudnorm works at 192 kHz; the file keeps its own rate.
          "-filter:a:0", filter, "-ar:a:0", rate,
          temp,
        ],
        signal,
      );
      if (signal?.aborted) throw new Error("Stopped.");
      if (encoded.code !== 0) throw new Error(`ffmpeg couldn't change the loudness of ${file}: ${encoded.log.trim().split("\n").at(-1) ?? ""}`);
      after = (await measureLoudness(ffmpeg, temp, METER, signal)).loudness;
      normalization = loudnorm(encoded.log)?.normalization_type ?? null;
      // The limiter takes loudness out of the peaks, so its result lands under the target: aim higher by what it missed.
      const missed = normalization === "dynamic" ? target.lufs - (after.lufs ?? target.lufs) : 0;
      // A lossy codec overshoots the peaks loudnorm left: hold them lower by as much.
      const over = Math.max(0, (after.true_peak ?? target.true_peak) - target.true_peak);
      if (Math.abs(missed) <= TOLERANCE_LU && over === 0) break;
      aim = Math.min(-5, round(aim + missed, 2));
      ceiling = Math.max(-9, round(ceiling - over, 2));
    }
    fs.renameSync(temp, file);
    return { target, before: first.loudness, after, normalization };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** The contact sheet's grid: wide videos get 6 across, tall ones 8, so both end up about as big. */
export function sheetLayout(width: number | null, height: number | null): { columns: number; rows: number; cellWidth: number; cellHeight: number } {
  const tall = !!width && !!height && height > width;
  const cellWidth = tall ? 180 : 320;
  const ratio = width && height ? height / width : 9 / 16;
  // Even, as JPEG encoders want.
  const cellHeight = Math.max(2, Math.round((cellWidth * ratio) / 2) * 2);
  return tall ? { columns: 8, rows: 3, cellWidth, cellHeight } : { columns: 6, rows: 4, cellWidth, cellHeight };
}

/** A contact sheet of the first `seconds` of a video, as many frames as its layout holds, evenly apart. */
async function contactSheet(ffmpeg: string, file: string, seconds: number, layout: ReturnType<typeof sheetLayout>, out: string, signal?: AbortSignal) {
  const frames = layout.columns * layout.rows;
  const made = await run(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-t",
      String(seconds),
      "-i",
      file,
      "-an",
      "-vf",
      `fps=${frames}/${seconds},scale=${layout.cellWidth}:${layout.cellHeight},tile=${layout.columns}x${layout.rows}`,
      "-frames:v",
      "1",
      "-q:v",
      "4",
      out,
    ],
    signal,
  );
  return made.code === 0 && fs.existsSync(out) ? { file: out, frames, step_seconds: round(seconds / frames) } : null;
}

/** Measures one video, and makes its contact sheets where `sheets` says. */
export async function measureVideo(ffmpeg: string, file: string, sheets: SheetFiles, signal?: AbortSignal): Promise<Study> {
  const stat = fs.statSync(file);
  const header = await run(ffmpeg, ["-hide_banner", "-i", file], signal);
  const info = parseVideoInfo(header.log);
  if (info.duration <= 0) throw new Error(`ffmpeg couldn't read ${file}: ${header.log.trim().split("\n").at(-1) ?? ""}`);

  let sound: Sound | null = null;
  let loudness: number | null = null;
  let range: number | null = null;
  let peak: number | null = null;
  if (info.audio) {
    const audio = await run(
      ffmpeg,
      ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", "silencedetect=noise=-35dB:d=0.4,ebur128=framelog=verbose:peak=true", "-f", "null", "-"],
      signal,
    );
    sound = parseSound(audio.log);
    ({ loudness, range, peak } = parseLoudness(audio.log));
  }

  let shots: Shots | null = null;
  let sheet: ContactSheet | null = null;
  let openingSheet: ContactSheet | null = null;
  if (info.width && info.height) {
    const cuts = await run(ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-an", "-vf", CUT_PASS_FILTER, "-f", "null", "-"], signal);
    shots = cuts.code === 0 ? parseShots(cuts.log, info.duration) : null;
    const layout = sheetLayout(info.width, info.height);
    sheet = await contactSheet(ffmpeg, file, info.duration, layout, sheets.whole, signal);
    if (info.duration >= 2 * OPENING_SECONDS) openingSheet = await contactSheet(ffmpeg, file, OPENING_SECONDS, layout, sheets.opening, signal);
  }

  if (signal?.aborted) throw new Error("Stopped.");
  return {
    version: STUDY_VERSION,
    file,
    size: stat.size,
    modified: stat.mtimeMs,
    duration: info.duration,
    width: info.width,
    height: info.height,
    aspect: info.aspect,
    fps: info.fps,
    loudness_lufs: loudness,
    loudness_range_lu: range,
    true_peak_db: peak,
    shots,
    sound,
    sheet,
    opening_sheet: openingSheet,
  };
}
