// Brings a render to a loudness target with ffmpeg, which Resolve can't do itself: render_timeline's loudness.
import { execFile } from "node:child_process";
import * as fs from "node:fs";

function run(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<{ code: number; log: string }> {
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { windowsHide: true, timeout: 30 * 60_000, maxBuffer: 256 * 1024 * 1024, signal }, (error, _stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, log: String(stderr) }),
    );
  });
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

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

interface Loudness {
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
