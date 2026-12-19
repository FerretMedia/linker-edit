// Work on media files that needs no Resolve: silences and frames, with ffmpeg.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export function ffmpegOnPath(): string {
  const names = process.platform === "win32" ? ["ffmpeg.exe", "ffmpeg"] : ["ffmpeg"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const found = dir && names.map((name) => path.join(dir, name)).find((file) => fs.existsSync(file));
    if (found) return found;
  }
  throw new Error("This needs ffmpeg, and there is none on this computer's PATH. Install ffmpeg (https://ffmpeg.org/download.html) so it's on the PATH, then start your agent again.");
}

function run(ffmpeg: string, args: string[], timeout = 10 * 60_000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 }, (error, _stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, stderr: String(stderr) }),
    );
  });
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export interface Silences {
  file: string;
  /** Seconds. */
  duration: number;
  /** [start, end] in seconds from the file's start, already shrunk by the padding. */
  silences: [number, number][];
  /** What's between the silences. */
  speech: [number, number][];
  silent_seconds: number;
}

/** Reads ffmpeg's silencedetect log. A silence still open at the end runs to the end of the file. */
export function parseSilences(log: string, padding: number): Omit<Silences, "file"> {
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(log);
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0;
  const raw: [number, number][] = [];
  let open: number | null = null;
  for (const match of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const value = Math.max(0, Number(match[2]));
    if (match[1] === "start") open = value;
    else if (open !== null) {
      raw.push([open, value]);
      open = null;
    }
  }
  if (open !== null && duration > open) raw.push([open, duration]);
  // Keep a little of each pause next to speech, except at the very start and end of the file.
  const silences = raw
    .map(([start, end]): [number, number] => [start <= 0 ? 0 : start + padding, end >= duration ? duration : end - padding])
    .filter(([start, end]) => end - start > 0.01)
    .map(([start, end]): [number, number] => [round(start), round(end)]);
  const speech: [number, number][] = [];
  let at = 0;
  for (const [start, end] of silences) {
    if (start > at) speech.push([round(at), round(start)]);
    at = end;
  }
  if (duration > at) speech.push([round(at), round(duration)]);
  const silent = silences.reduce((sum, [start, end]) => sum + end - start, 0);
  return { duration: round(duration), silences, speech, silent_seconds: round(silent) };
}

// The voice's frequencies. Bass is far louder than a voice at its frequencies, so the low side is cut twice as steeply.
const SPEECH_BAND = "highpass=f=300,highpass=f=300,lowpass=f=3400,";

export async function findSilences(
  ffmpeg: string,
  file: string,
  { minSilence = 0.5, thresholdDb = -35, padding = 0.1, speechBand = false }: { minSilence?: number; thresholdDb?: number; padding?: number; speechBand?: boolean } = {},
): Promise<Silences> {
  const filter = `${speechBand ? SPEECH_BAND : ""}silencedetect=noise=${thresholdDb}dB:d=${minSilence}`;
  const { code, stderr } = await run(ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", filter, "-f", "null", "-"]);
  if (code !== 0 && !/silence|Duration/.test(stderr)) {
    throw new Error(`ffmpeg couldn't read ${file}: ${stderr.trim().split("\n").at(-1) ?? ""}`);
  }
  if (!/Audio:/.test(stderr)) throw new Error(`${file} has no audio.`);
  return { file, ...parseSilences(stderr, padding) };
}

/** Each channel's peak level in dB over the first `seconds` of a file's first sound, -Infinity for digital silence. */
export async function channelPeaks(ffmpeg: string, file: string, seconds = 120): Promise<number[]> {
  const { stderr } = await run(
    ffmpeg,
    ["-hide_banner", "-nostats", "-t", String(seconds), "-i", file, "-map", "0:a:0", "-af", "astats=measure_overall=none:measure_perchannel=Peak_level", "-f", "null", "-"],
    60_000,
  );
  return [...stderr.matchAll(/Peak level dB: (\S+)/g)].map((match) => (match[1] === "-inf" ? -Infinity : Number(match[1])));
}

/** The one channel with sound when the others are silent, as a mic plugged into one side records it; null otherwise. */
export function soundChannel(peaks: number[]): number | null {
  const heard = peaks.flatMap((peak, index) => (peak > -60 ? [index + 1] : []));
  return peaks.length > 1 && heard.length === 1 ? heard[0]! : null;
}

/** A frame of a media file as a JPEG at most 640 pixels wide. */
export async function mediaFrame(ffmpeg: string, file: string, seconds: number, out: string): Promise<boolean> {
  const { code } = await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(Math.max(0, seconds)), "-i", file, "-frames:v", "1", "-vf", "scale='min(640,iw)':-1", "-q:v", "4", out], 60_000);
  return code === 0 && fs.existsSync(out);
}

/** A still Resolve exported, made small: a JPEG at most `width` pixels wide. Keeps the original when ffmpeg can't, and
 * keeps Resolve's own JPEGs, which ExportFrame already sized. */
export async function shrinkImage(ffmpeg: string | null, file: string, width = 640): Promise<string> {
  if (!ffmpeg || file.endsWith(".jpg")) return file;
  const out = file.replace(/\.[^.]+$/, ".jpg");
  const { code } = await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vf", `scale='min(${width},iw)':-1`, "-q:v", "4", out], 60_000);
  if (code !== 0 || !fs.existsSync(out)) return file;
  fs.rmSync(file, { force: true });
  return out;
}

/** A fresh folder for frames, under one that drops folders older than an hour. */
export function framesDir(root: string): string {
  fs.mkdirSync(root, { recursive: true });
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory() && Date.now() - fs.statSync(full).mtimeMs > 60 * 60_000) fs.rmSync(full, { recursive: true, force: true });
  }
  return fs.mkdtempSync(path.join(root, "frames-"));
}
