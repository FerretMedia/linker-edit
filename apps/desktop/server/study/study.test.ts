import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSilences } from "../resolve/media.ts";
import { findFfmpeg } from "../transcribe/tools.ts";
import type { TranscriptResult } from "../transcribe/transcriber.ts";
import { buildSegments, parseVadSegments, type Transcript, type WhisperJson } from "../transcribe/whisper.ts";
import { compareCut } from "./compare.ts";
import {
  type Cut,
  findCuts,
  measureVideo,
  parseLoudness,
  parseShots,
  parseSound,
  parseVideoInfo,
  sheetLayout,
  shotsOf,
  STUDY_VERSION,
  type Study,
} from "./measure.ts";
import { findRetakes } from "./retakes.ts";
import { createStudy, cutsAgainstSpeech, speechOf, videoFiles } from "./study.ts";

let ffmpeg: string | null = null;
try {
  ffmpeg = findFfmpeg();
} catch {
  // Without ffmpeg the tests on generated video are skipped.
}

/** A transcript of evenly spoken words; "|" is a two-second pause. */
function transcript(file: string, text: string): Transcript {
  let at = 0;
  const words = text.split(/\s+/).flatMap((word) => {
    if (word === "|") {
      at += 2;
      return [];
    }
    const start = at;
    at += 0.5;
    return [{ start, end: start + 0.4, text: word }];
  });
  return { file, size: 1, modified: 1, engine: "test", language: "en", duration: at, segments: [{ start: 0, end: at, text, words }] };
}

describe("measuring a video", () => {
  it("reads the picture as it is shown, the frame rate and whether there is sound", () => {
    const log = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'reel.mp4':
  Duration: 00:00:34.50, start: 0.000000, bitrate: 8000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 7800 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
    Side data:
      displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s (default)`;
    // A phone records sideways and says so: the video is tall.
    expect(parseVideoInfo(log)).toEqual({ duration: 34.5, width: 1080, height: 1920, aspect: "9:16", fps: 29.97, audio: true });
    expect(parseVideoInfo(log.replace(/\n {4}Side data:\n.*degrees/, "").replace(/\n.*Audio:.*/, ""))).toMatchObject({
      width: 1920,
      height: 1080,
      aspect: "16:9",
      audio: false,
    });
    expect(parseVideoInfo("reel.mp4: Invalid data found when processing input").duration).toBe(0);
  });

  it("turns cuts into shot lengths, pace over time and the opening", () => {
    const cuts: Cut[] = [
      { at: 2, kind: "hard" },
      { at: 3, kind: "jump" },
      { at: 3.5, kind: "jump" },
      { at: 12, kind: "hard" },
      { at: 25, kind: "jump" },
    ];
    expect(shotsOf(cuts, 31)).toEqual({
      count: 6,
      average_seconds: 5.17,
      median_seconds: 6,
      longest_seconds: 13,
      cuts_per_minute: 9.7,
      cuts: [2, 3, 3.5, 12, 25],
      hard_cuts: 2,
      jump_cuts: 3,
      jump_cut_times: [3, 3.5, 25],
      length: { min: 0.5, p10: 1, p25: 1, median: 6, p75: 8.5, p90: 13, max: 13, mean: 5.17 },
      length_histogram: [
        { from: 0, to: 0.5, count: 0 },
        { from: 0.5, to: 1, count: 1 },
        { from: 1, to: 1.5, count: 1 },
        { from: 1.5, to: 2, count: 0 },
        { from: 2, to: 3, count: 1 },
        { from: 3, to: 4, count: 0 },
        { from: 4, to: 6, count: 0 },
        { from: 6, to: 10, count: 2 },
        { from: 10, to: null, count: 1 },
      ],
      // The last second is counted with the window before it.
      pace: { window_seconds: 10, cuts_per_minute: [18, 6, 5.5] },
      opening: { seconds: 10, hard_cuts: 1, jump_cuts: 2, cuts_per_minute: 18, first_cut_at: 2 },
    });
    // One shot, start to end.
    expect(parseShots("", 12)).toMatchObject({ count: 1, average_seconds: 12, cuts: [], pace: { cuts_per_minute: [0] }, opening: { first_cut_at: null } });
    expect(parseShots("", 0)).toBeNull();
  });

  it("says how quiet a video gets", () => {
    const log = `  Duration: 00:00:20.00, start: 0.000000
[silencedetect @ 1] silence_start: 4
[silencedetect @ 1] silence_end: 5 | silence_duration: 1
[silencedetect @ 1] silence_start: 10
[silencedetect @ 1] silence_end: 13 | silence_duration: 3`;
    expect(parseSound(log)).toEqual({ quiet_share: 0.2, pauses: 2, longest_pause_seconds: 3, median_pause_seconds: 3 });
    // Music under everything: never quiet.
    expect(parseSound("  Duration: 00:00:20.00")).toEqual({ quiet_share: 0, pauses: 0, longest_pause_seconds: 0, median_pause_seconds: 0 });
  });

  it("reads loudness, its range and the true peak from the ebur128 summary", () => {
    const log = `[Parsed_ebur128_1 @ 0x1] Summary:

  Integrated loudness:
    I:         -16.2 LUFS
    Threshold: -26.5 LUFS

  Loudness range:
    LRA:         4.7 LU
    Threshold:   -36.4 LUFS

  True peak:
    Peak:        -1.3 dBFS`;
    expect(parseLoudness(log)).toEqual({ loudness: -16.2, range: 4.7, peak: -1.3 });
    expect(parseLoudness("")).toEqual({ loudness: null, range: null, peak: null });
  });

  it("lays a tall video's contact sheet out in more, narrower frames", () => {
    expect(sheetLayout(1920, 1080)).toEqual({ columns: 6, rows: 4, cellWidth: 320, cellHeight: 180 });
    expect(sheetLayout(1080, 1920)).toEqual({ columns: 8, rows: 3, cellWidth: 180, cellHeight: 320 });
  });
});

/** Expected cuts against found ones: one found within 0.06 s (a frame and a half at 25 fps) counts. */
function score(found: Cut[], expected: Cut[]) {
  const left = [...found];
  let hits = 0;
  let wrongKind = 0;
  for (const cut of expected) {
    const i = left.findIndex((candidate) => Math.abs(candidate.at - cut.at) <= 0.06);
    if (i < 0) continue;
    hits += 1;
    if (left[i]!.kind !== cut.kind) wrongKind += 1;
    left.splice(i, 1);
  }
  return { found: hits, wrongKind, extra: left.map((cut) => `${cut.kind} at ${cut.at}`) };
}

const RATE = 25;
// Drawn four times as big and scaled down, so things move smoothly rather than a whole pixel at a time.
const X = 4;

/** A stand-in talking head: a textured wall drifting like a handheld camera, a body and a head that sway, a mouth that moves. */
function head(label: string, seconds: number, { sway = 6, period = 5, drift = 6, hue = 0 } = {}) {
  const at = (base: number, amount: number, every: number) => `'${base * X}+${amount * X}*sin(2*PI*t/${every})'`;
  const box = (name: string, color: string, width: number, height: number) => `color=c=${color}:s=${width * X}x${height * X}:r=${RATE}:d=${seconds}[${label}${name}]`;
  return [
    `mandelbrot=s=${480 * X}x${270 * X}:maxiter=200:start_scale=0.6:end_scale=0.6,trim=end_frame=1,gblur=sigma=${1.2 * X},hue=h=${hue},loop=loop=-1:size=1,trim=duration=${seconds},setpts=N/${RATE}/TB,crop=${320 * X}:${180 * X}:x=${at(80, drift, 9)}:y=${at(45, drift / 2, 12.6)}[${label}wall]`,
    box("body", "0x2c3e60", 150, 70),
    box("face", "0xd09a7a", 64, 84),
    box("mouth", "0x5a1e1e", 22, 6),
    `[${label}wall][${label}body]overlay=x=${at(85, sway, period)}:y=${112 * X}:eval=frame[${label}1]`,
    `[${label}1][${label}face]overlay=x=${at(128, sway, period)}:y=${at(30, sway / 3, period * 0.7)}:eval=frame[${label}2]`,
    `[${label}2][${label}mouth]overlay=x=${at(149, sway, period)}:y='${92 * X}+${3 * X}*abs(sin(2*PI*t*3.1))':eval=frame,scale=320:180:flags=area,noise=alls=4:allf=t,format=yuv420p,fps=${RATE},setsar=1[${label}]`,
  ].join(";");
}

/** Keeps pieces of a shot and joins them: a jump cut where each piece starts. */
function pieces(shot: string, keep: [number, number][], each: (i: number) => string = () => "null") {
  const graph = [
    shot,
    `[s]split=${keep.length}${keep.map((_, i) => `[s${i}]`).join("")}`,
    ...keep.map(([from, to], i) => `[s${i}]trim=start=${from}:end=${to},setpts=PTS-STARTPTS,${each(i)},setsar=1[p${i}]`),
    `${keep.map((_, i) => `[p${i}]`).join("")}concat=n=${keep.length}:v=1:a=0`,
  ].join(";");
  let at = 0;
  const cuts = keep.slice(0, -1).map(([from, to]): Cut => ({ at: (at += to - from), kind: "jump" }));
  return { graph, cuts };
}

const KEEP: [number, number][] = [
  [0, 2.2],
  [3, 4.6],
  [5.4, 7],
  [7.36, 9.2],
  [10.4, 11.6],
  [12, 14.4],
  [15.3, 17],
];
const SCENES = [
  head("h", 2.5),
  `testsrc2=s=320x180:r=${RATE}:d=2.5,format=yuv420p`,
  `mandelbrot=s=320x180:r=${RATE}:maxiter=150:start_scale=2:end_scale=0.5:end_pts=60,trim=duration=2.5,setpts=N/${RATE}/TB,format=yuv420p`,
  `smptehdbars=s=320x180:r=${RATE}:d=2.5,format=yuv420p`,
  head("g", 2.5, { hue: 140, sway: 20 }),
  `gradients=s=320x180:r=${RATE}:d=2.5:c0=0x1e90ff:c1=0xffd700:nb_colors=2:seed=1:speed=0.05,format=yuv420p`,
];

/** Generated videos with known cuts, and at least how many of them the detector has to find. */
const GENERATED: { name: string; graph: string; cuts: Cut[]; least: number; encode?: string[] }[] = [
  // Two of the six land where the swaying head is back about where it was: the picture hardly changes.
  { name: "a slow talking head with pieces cut out", ...pieces(head("s", 18), KEEP), least: 4 },
  { name: "the same with a 115% punch-in on every other piece", ...pieces(head("s", 18), KEEP, (i) => (i % 2 ? "crop=278:156,scale=320:180" : "null")), least: 6 },
  { name: "a fast-moving shot with no cuts", graph: `${head("s", 22, { sway: 45, period: 1.6, drift: 60 })};[s]null`, cuts: [], least: 0 },
  {
    name: "hard cuts between different scenes",
    graph: `${SCENES.map((scene, i) => (scene.endsWith("]") ? scene.replace(/\[(h|g)\]$/, `[c${i}]`) : `${scene}[c${i}]`)).join(";")};${SCENES.map((_, i) => `[c${i}]`).join("")}concat=n=${SCENES.length}:v=1:a=0`,
    cuts: [2.5, 5, 7.5, 10, 12.5].map((at): Cut => ({ at, kind: "hard" })),
    least: 5,
  },
  { name: "a one-second dissolve", graph: `${head("s", 6)};testsrc2=s=320x180:r=${RATE}:d=6,format=yuv420p[t];[s][t]xfade=transition=fade:duration=1:offset=4`, cuts: [], least: 0 },
  {
    name: "a low-bitrate talking head with a keyframe every half second",
    graph: `${head("s", 10)};[s]null`,
    cuts: [],
    least: 0,
    encode: ["-crf", "38", "-g", "12", "-keyint_min", "12"],
  },
];

describe("finding cuts in the picture", () => {
  it.skipIf(!ffmpeg)(
    "finds hard and jump cuts in generated videos, and none in movement, a dissolve or keyframes",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-cuts-"));
      const results = await Promise.all(
        GENERATED.map(async (fixture, i) => {
          const file = path.join(dir, `${i}.mp4`);
          await new Promise<void>((resolve, reject) =>
            execFile(
              ffmpeg!,
              ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", fixture.graph, "-preset", "veryfast", ...(fixture.encode ?? ["-crf", "23"]), "-pix_fmt", "yuv420p", file],
              (error) => (error ? reject(error) : resolve()),
            ),
          );
          const study = await measureVideo(ffmpeg!, file, { whole: path.join(dir, `${i}.jpg`), opening: path.join(dir, `${i}-opening.jpg`) });
          const jumps = new Set(study.shots!.jump_cut_times);
          const found = study.shots!.cuts.map((at): Cut => ({ at, kind: jumps.has(at) ? "jump" : "hard" }));
          return { name: fixture.name, ...score(found, fixture.cuts), study };
        }),
      );
      for (const [i, result] of results.entries()) {
        const fixture = GENERATED[i]!;
        expect({ name: result.name, extra: result.extra, wrongKind: result.wrongKind }).toEqual({ name: fixture.name, extra: [], wrongKind: 0 });
        expect(result.found, fixture.name).toBeGreaterThanOrEqual(fixture.least);
      }
      // A video of 20 seconds or more gets a second, denser sheet of its first 10 seconds.
      expect(results[2]!.study.opening_sheet).toMatchObject({ frames: 24, step_seconds: 0.42 });
      expect(results[0]!.study.opening_sheet).toBeNull();
    },
    60_000,
  );

  /**
   * Real talking heads (public-domain White House weekly addresses) with pieces cut out at known places, the same with
   * punch-ins, re-encoded at a low bitrate with a keyframe every half second, untouched, and their own edits. See
   * fixtures/real-cuts.json for how each was made.
   */
  const real = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "real-cuts.json"), "utf8")) as {
    series: { name: string; start: number; frame_seconds: number; diffs: number[]; keyframes: number[]; cuts: Cut[] }[];
  };
  // At least this many found, at most this many extra. A cut that leaves the picture nearly as it was can't be seen.
  const REAL: Record<string, [number, number]> = {
    "jump cuts": [8, 0],
    "jump cuts, low bitrate, keyframe every half second": [6, 0],
    "punch-ins": [12, 0],
    "punch-ins, low bitrate, keyframe every half second": [11, 2],
    "untouched, very low bitrate, keyframe every half second": [0, 0],
    untouched: [0, 0],
    "the published edit's punch-in": [1, 0],
    "camera angles": [4, 0],
  };

  it.each(real.series.map((series) => [series.name, series] as const))("finds the cuts in real footage: %s", (name, series) => {
    const keyframes = new Set(series.keyframes);
    const found = findCuts({
      times: series.diffs.map((_, i) => series.start + i * series.frame_seconds),
      diffs: series.diffs.map((diff) => diff / 100),
      keyframes: series.diffs.map((_, i) => keyframes.has(i)),
    });
    const result = score(found, series.cuts);
    const [least, most] = REAL[name]!;
    expect(result.found).toBeGreaterThanOrEqual(least);
    expect(result.extra.length).toBeLessThanOrEqual(most);
    expect(result.wrongKind).toBe(0);
  });
});

describe("raw footage against the finished video", () => {
  const raw = transcript(
    "/shoot/a.mov",
    "Hello, and welcome to the show today we talk about cameras | um let me start again | hello and welcome to the show today we talk about lenses and tripods | this part is boring nobody cares about my cat at all really",
  );

  it("finds what was kept, which take it was, and what was cut and why", () => {
    const result = compareCut(transcript("/final.mp4", "Hello and welcome to the show. Today we talk about lenses and tripods!"), [raw]);
    expect(result.kept).toEqual([
      {
        final: [0, 6.4],
        raw_file: "/shoot/a.mov",
        raw: [12, 18.4],
        raw_seconds: 6.4,
        final_seconds: 6.4,
        tightened: 0,
        words: 13,
        text: "hello and welcome to the show today we talk about lenses and tripods",
        // Said twice in the raw footage; the editor used the second take.
        take: { used: 2, of: 2 },
      },
    ]);
    expect(result).toMatchObject({ raw_words: 41, kept_share: 0.32, not_from_raw_share: 0, parts: 1, reordered: 0 });
    expect(result.cut.map((part) => [part.kind, part.words, part.raw])).toEqual([
      ["retake", 16, [0, 9.9]],
      ["content", 12, [20.5, 26.4]],
    ]);
  });

  it("counts jumps back in the raw footage as reordering, and words from elsewhere as not from it", () => {
    const final = transcript("/final.mp4", "nobody cares about my cat | and now a word from our sponsor | hello and welcome to the show today we talk about lenses");
    const result = compareCut(final, [raw]);
    expect(result.kept.map((part) => part.text)).toEqual(["nobody cares about my cat", "hello and welcome to the show today we talk about lenses"]);
    expect(result).toMatchObject({ parts: 2, reordered: 1, not_from_raw_share: 0.3 });
    // The silence left where the two parts meet, sponsor read included.
    expect(result.median_gap_at_cuts_seconds).toBeGreaterThan(2);
  });

  it("keeps apart raw files, and joins a part split by one misheard word", () => {
    const b = transcript("/shoot/b.mov", "the second camera angle shows the product from the side");
    const final = transcript("/final.mp4", "hello and welcome to the snow today we talk about lenses the second camera angle shows the product");
    const result = compareCut(final, [raw, b]);
    expect(result.kept.map((part) => [path.basename(part.raw_file), part.words])).toEqual([
      ["a.mov", 11],
      ["b.mov", 7],
    ]);
    expect(result.reordered).toBe(1);
  });
});

const SCRIPT =
  "So today we are testing three new lenses for this camera. The first one is a wide prime that is very sharp. It costs about four hundred euros in most shops right now. The second lens is a zoom that covers most of what you need. It is heavier but the range makes up for that weight. The last one is a small portrait lens with a lovely soft background. Let me show you some pictures from each of them now.";
// Seven sentences, 81 words.
const SENTENCE_PAUSES = 6;
const GAPS = 80;

/**
 * Words `word` seconds long and `gap` apart, `pause` after a sentence, from `from` on; every time scaled by `scale`.
 * Each word edge is moved by up to 0.025 s, the same way every time, as Whisper's word times are off.
 */
function said(
  file: string,
  text: string,
  { word = 0.3, gap = 0.06, pause = gap, from = 0, scale = 1, wobble = 0.025 }: { word?: number; gap?: number; pause?: number; from?: number; scale?: number; wobble?: number } = {},
): Transcript {
  const off = (n: number) => ((((n * 7919) % 11) - 5) / 5) * wobble;
  let at = from;
  const words = text.split(/\s+/).map((piece, i) => {
    const start = at;
    at += word + (/[.!?]$/.test(piece) ? pause : gap);
    return { start: (start + off(2 * i)) * scale, end: (start + word + off(2 * i + 1)) * scale, text: piece };
  });
  const duration = (at + 1) * scale;
  return { file, size: 1, modified: 1, engine: "test", language: "en", duration, segments: [{ start: words[0]!.start, end: words.at(-1)!.end, text, words }] };
}

describe("the rhythm of speech", () => {
  it("has no pauses at sentence ends in tight speech", () => {
    const { rhythm } = speechOf(said("/tight.mp4", SCRIPT, { gap: 0.05, wobble: 0 }));
    expect(rhythm).toMatchObject({ gaps_over_0_3_share: 0, pauses_per_minute: 0, longest_pause_seconds: 0.05 });
    expect(rhythm.sentence_gap).toMatchObject({ min: 0.05, median: 0.05, max: 0.05 });
  });

  it("pauses after sentences in natural speech", () => {
    const { rhythm } = speechOf(said("/natural.mp4", SCRIPT, { pause: 0.8, wobble: 0 }));
    const span = 81 * 0.3 + (GAPS - SENTENCE_PAUSES) * 0.06 + SENTENCE_PAUSES * 0.8;
    expect(rhythm.sentence_gap).toMatchObject({ min: 0.8, median: 0.8, max: 0.8 });
    expect(rhythm.word_gap).toMatchObject({ median: 0.06, max: 0.8 });
    // 6 of 80.
    expect(rhythm.gaps_over_0_3_share).toBe(0.08);
    expect(rhythm.pauses_per_minute).toBeCloseTo((SENTENCE_PAUSES / span) * 60, 1);
    expect(rhythm.longest_pause_seconds).toBe(0.8);
    // A sentence of 11 words every 4.7 seconds: 24 words in each 10 seconds, then 9 in the last 5.3.
    expect(rhythm.pace).toEqual({ window_seconds: 10, words_per_minute: [144, 144, 144, 101.1] });
  });

  it("says where picture cuts fall in what is said", () => {
    // From 1 s on: "So" 1–1.3, "today" 1.36–1.66 … "camera." ends at 4.9, then 0.8 s to "The" at 5.7.
    const transcript = said("/natural.mp4", SCRIPT, { pause: 0.8, from: 1, wobble: 0 });
    // Whisper often gives the first word after a pause no length and starts the next one right after it: "The"
    // 5.7–5.7, then "first" from 5.76. A cut at 5.74 is before "The", not before "first".
    const [the, first] = transcript.segments[0]!.words.slice(11, 13);
    the!.end = the!.start;
    first!.start = 5.76;
    const cuts: Cut[] = [
      { at: 5.74, kind: "hard" },
      { at: 0.5, kind: "hard" },
      { at: 5.3, kind: "jump" },
      { at: 1.33, kind: "jump" },
      { at: 1.5, kind: "hard" },
      { at: 5.68, kind: "jump" },
      { at: 40, kind: "hard" },
    ];
    expect(cutsAgainstSpeech(transcript, cuts)).toEqual({
      hard: { between_sentences: 1, between_words: 0, under_a_word: 1, outside_speech: 2 },
      // 5.68 is 0.02 s before "The" starts: in the gap.
      jump: { between_sentences: 2, between_words: 1, under_a_word: 0, outside_speech: 0 },
    });
  });
});

describe("how the kept parts were tightened", () => {
  const filler = SCRIPT.replace("one is a wide", "one is uh a wide")
    .replace("costs about four", "costs um about four")
    .replace("lens is a zoom", "lens is um a zoom")
    .replace("heavier but the", "heavier but uh you know the");
  const raw = said("/shoot/a.mov", SCRIPT, { pause: 0.8 });

  it.each([
    ["natural speech, kept as it was", raw, said("/final.mp4", SCRIPT, { pause: 0.8, wobble: 0.02 }), { microcuts: 0, word_length_ratio: 1 }],
    ["tight speech, kept as it was", said("/shoot/a.mov", SCRIPT), said("/final.mp4", SCRIPT, { wobble: 0.02 }), { microcuts: 0, word_length_ratio: 1 }],
    ["the pauses after sentences cut out", raw, said("/final.mp4", SCRIPT, { wobble: 0.02 }), { microcuts: SENTENCE_PAUSES, word_length_ratio: 1 }],
    ["sped up to 125%", raw, said("/final.mp4", SCRIPT, { pause: 0.8, scale: 0.8, wobble: 0.02 }), { microcuts: 0, word_length_ratio: 0.8 }],
  ])("%s", (_name, rawTake, final, expected) => {
    const { tightening } = compareCut(final, [rawTake]);
    expect(tightening!.microcuts).toBe(expected.microcuts);
    expect(tightening!.word_length_ratio).toBeCloseTo(expected.word_length_ratio, 1);
    expect(tightening!.small_trims.count).toBe(0);
    expect(tightening!.pauses_compared).toBe(GAPS);
  });

  it("adds up the time taken out of pauses, and how fast the kept words are said", () => {
    const { tightening, kept } = compareCut(said("/final.mp4", SCRIPT, { wobble: 0.02 }), [raw]);
    // Six pauses of 0.8 s cut to 0.06 s: 6 × 0.74. The hundredths the word times are off elsewhere don't add up.
    expect(tightening!.seconds_taken_from_pauses).toBe(4.4);
    expect(tightening!.median_pause_raw_seconds).toBeCloseTo(0.06, 1);
    expect(tightening!.words_per_minute_raw).toBeLessThan(tightening!.words_per_minute_final);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.raw_seconds - kept[0]!.final_seconds).toBeCloseTo(SENTENCE_PAUSES * 0.74, 0);
    expect(kept[0]!.tightened).toBeCloseTo((SENTENCE_PAUSES * 0.74) / kept[0]!.raw_seconds, 2);
  });

  it("counts the fillers trimmed from inside kept parts", () => {
    const { tightening, cut } = compareCut(said("/final.mp4", SCRIPT, { pause: 0.8, wobble: 0.02 }), [said("/shoot/a.mov", filler, { pause: 0.8 })]);
    expect(tightening!.small_trims).toEqual({
      count: 4,
      words: 6,
      most_dropped: [
        { word: "uh", times: 2 },
        { word: "um", times: 2 },
        { word: "know", times: 1 },
        { word: "you", times: 1 },
      ],
    });
    // Too small to list as cuts.
    expect(cut).toEqual([]);
    expect(tightening!.microcuts).toBe(0);
  });
});

/**
 * A talking-head take spoken by a synthetic voice, with false starts put in on purpose, through the real whisper-cli
 * (large-v3-turbo, voice detection on) and ffmpeg's silencedetect at -35 dB and 0.2 s, as find_retakes runs them.
 * `truth` is where each piece of speech starts and ends in the audio, and which pieces a good cut leaves out.
 */
function take(name: string) {
  const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "transcribe", "fixtures", name), "utf8")) as {
    truth: { text: string; start: number; end: number; role?: "drop" }[];
    log: string;
    silences: string;
    json: WhisperJson;
  };
  const cuts: number[] = [];
  fixture.truth.forEach((piece, i) => {
    const previous = fixture.truth[i - 1];
    if (piece.role === "drop" && previous?.role !== "drop") cuts.push(piece.start);
    if (piece.role !== "drop" && previous?.role === "drop") cuts.push(piece.start);
  });
  return { segments: buildSegments(fixture.json, parseVadSegments(fixture.log)), silences: parseSilences(fixture.silences, 0).silences, cuts };
}

// A cut sits 0.12 seconds before the word after it, as cutting-speech asks, and lands on the right frame at 30 fps.
const LEAD = 0.12;
const onFrames = (seconds: number[]) => seconds.map((value) => Math.round(value * 30));

describe("finding retakes", () => {
  it.each([
    [
      "retakes-en.json",
      [
        ["repeat", "Today I want to show you,"],
        ["cue", "The battery lasts for about, sorry, let me say that again."],
        ["cut-off", "And the screen is,"],
        ["repeat", "The lens is sharp,"],
      ],
      "sorry, let me say that again.",
    ],
    [
      "retakes-nl.json",
      [
        ["repeat", "Vandaag laat ik je,"],
        ["cue", "De batterij gaat ongeveer, nog een keer,"],
        ["cut-off", "En het scherm is,"],
        ["repeat", "De lens is scherp,"],
      ],
      "nog een keer,",
    ],
  ])("drops each false start in %s, cut in the pauses to the frame", (name, expected, cue) => {
    const { segments, silences, cuts } = take(name);
    const retakes = findRetakes(segments, silences);

    expect(retakes.map((retake) => [retake.reason, retake.dropped])).toEqual(expected);
    expect(retakes[1]).toMatchObject({ cue });
    expect(onFrames(retakes.flatMap((retake) => [retake.drop.start, retake.drop.end]))).toEqual(onFrames(cuts.map((cut) => cut - LEAD)));
  });

  it("finds the same retakes without the pauses, cut on the word times", () => {
    const { segments, silences } = take("retakes-en.json");
    const withPauses = findRetakes(segments, silences);
    const without = findRetakes(segments);

    expect(without.map((retake) => retake.dropped)).toEqual(withPauses.map((retake) => retake.dropped));
    // Whisper times "today" at 5.14, in the pause; it is said at 5.56.
    expect(without[0]!.drop.end).toBe(5.14);
  });

  it("leaves a phrase Whisper writes again with no time to say it in", () => {
    const { segments } = transcript("take.mov", "She went home. I shall drive out at five.");
    const looped = segments[0]!.words.slice(3).map((word) => ({ ...word, start: 4, end: 4 }));
    expect(findRetakes([{ ...segments[0]!, words: [...segments[0]!.words, ...looped] }])).toEqual([]);
  });

  it("cuts before the kept take's first word, also when a longer pause follows that word", () => {
    const { segments } = transcript("take.mov", "Today, I want to show you, | today, | I want to show you three things.");
    const [retake] = findRetakes(segments, [
      [2.95, 4.95],
      [5.45, 7.5],
    ]);
    expect(retake).toMatchObject({ drop: { end: 4.83 }, kept: "today, I want to show you three things." });
  });

  it("leaves words said twice on purpose, and drops the takes a speaker abandons", () => {
    const dropped = (text: string) => findRetakes(transcript("take.mov", text).segments).map((retake) => retake.dropped);

    expect(dropped("You can use it for photos, you can use it for video.")).toEqual([]);
    expect(dropped("We have a red one, we have a blue one, and we have a green one.")).toEqual([]);
    expect(dropped("If you like it, like and subscribe.")).toEqual([]);
    expect(dropped("It is very, very bright. No, no, no.")).toEqual([]);
    expect(dropped("Now the camera. The camera has a big sensor.")).toEqual([]);
    expect(dropped("Now the camera. So the camera has a big sensor.")).toEqual([]);
    expect(dropped("What do you make of that? asked Holmes. The name of the maker, no doubt.")).toEqual([]);
    expect(dropped("Before I knew where I was, I found myself at the altar.")).toEqual([]);
    expect(dropped("And she will do it. I know that she will do it. I know her.")).toEqual([]);
    expect(dropped("Ik wil het nog een keer proberen.")).toEqual([]);

    expect(dropped("The battery lasts four hours. The battery lasts four hours on one charge.")).toEqual(["The battery lasts four hours."]);
    expect(dropped("I think that, I think that's right.")).toEqual(["I think that,"]);
    expect(dropped("The lens is, the lens is, the lens is sharp.")).toEqual(["The lens is, the lens is,"]);
    expect(dropped("So the thing is, let me start again. Today we test the lens.")).toEqual(["So the thing is, let me start again."]);
  });
});

describe("the study tools", () => {
  function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-study-"));
    const videos = path.join(root, "videos");
    fs.mkdirSync(path.join(videos, "inside"), { recursive: true });
    for (const name of ["b.mp4", "a.MOV", "notes.txt", ".hidden.mp4", "inside/c.mp4"]) fs.writeFileSync(path.join(videos, name), name);
    const measured: string[] = [];
    const study = createStudy({
      dir: path.join(root, "cache"),
      ffmpeg: () => "ffmpeg",
      transcribe: async (files): Promise<TranscriptResult[]> =>
        files.map((file) =>
          file.endsWith("b.mp4")
            ? { file, error: "No audio." }
            : {
                file,
                transcript: transcript(file, file.endsWith("retake.mov") ? "so today we are | so today we are testing three lenses" : "so today we are testing three lenses"),
                textFile: `${file}.txt`,
                jsonFile: `${file}.json`,
              },
        ),
      measure: async (_ffmpeg, file, sheets): Promise<Study> => {
        measured.push(path.basename(file));
        if (file.endsWith("broken.mp4")) throw new Error("ffmpeg couldn't read it.");
        fs.writeFileSync(sheets.whole, "jpeg");
        // Only a.MOV is long enough for a sheet of its opening.
        const opening = file.endsWith("a.MOV");
        if (opening) fs.writeFileSync(sheets.opening, "jpeg");
        const stat = fs.statSync(file);
        return {
          version: STUDY_VERSION,
          file,
          size: stat.size,
          modified: stat.mtimeMs,
          duration: 30,
          width: 1080,
          height: 1920,
          aspect: "9:16",
          fps: 30,
          loudness_lufs: -14,
          loudness_range_lu: 4,
          true_peak_db: -1,
          shots: shotsOf(
            [
              { at: 0.7, kind: "hard" },
              { at: 1.45, kind: "jump" },
              { at: 5, kind: "jump" },
            ],
            30,
          ),
          sound: null,
          sheet: { file: sheets.whole, frames: 24, step_seconds: 1.25 },
          opening_sheet: opening ? { file: sheets.opening, frames: 24, step_seconds: 0.42 } : null,
        };
      },
    });
    return { root, videos, study, measured };
  }

  it("lists a folder's videos in name order, one level deep", () => {
    const { videos } = setup();
    expect(videoFiles([videos]).map((file) => path.basename(file))).toEqual(["a.MOV", "b.mp4"]);
    expect(() => videoFiles([path.join(videos, "gone")])).toThrow(/no file or folder/);
    expect(() => videoFiles([path.join(videos, "inside", "..", "inside", "..", "..", "cache")])).toThrow(/no file or folder/);
  });

  it("measures each video once, shows its contact sheets, and says what a failed one failed on", async () => {
    const { videos, study, measured } = setup();
    fs.writeFileSync(path.join(videos, "broken.mp4"), "x");
    const first = await study.run("study_media", { files: [videos] });
    const result = JSON.parse(first.text) as { videos: Record<string, unknown>[] };
    expect(result.videos.map((video) => path.basename(String(video.file)))).toEqual(["a.MOV", "b.mp4", "broken.mp4"]);
    expect(result.videos[0]).toMatchObject({
      aspect: "9:16",
      duration: 30,
      contact_sheet: { image: 1, frames: 24, step_seconds: 1.25 },
      opening_sheet: { image: 2, frames: 24, step_seconds: 0.42, seconds: 10 },
      speech: { words: 7, words_per_minute: 120, first_word_at_seconds: 0, opens_with: "so today we are testing three lenses" },
      // The hard cut at 0.7 s is under "today" (0.5–0.9), the jump cut at 1.45 between "we" and "are", the one at 5 after the talk.
      cuts_vs_speech: {
        hard: { between_sentences: 0, between_words: 0, under_a_word: 1, outside_speech: 0 },
        jump: { between_sentences: 0, between_words: 1, under_a_word: 0, outside_speech: 1 },
      },
    });
    // What a cached measurement is checked against stays out of the agent's context.
    expect(result.videos[0]).not.toHaveProperty("modified");
    expect(result.videos[1]).toMatchObject({ speech: null, transcript_problem: "No audio.", contact_sheet: { image: 3 }, opening_sheet: null });
    expect(result.videos[1]).not.toHaveProperty("cuts_vs_speech");
    expect(result.videos[2]).toEqual({ file: path.join(videos, "broken.mp4"), error: "ffmpeg couldn't read it." });
    expect(first.images).toHaveLength(3);

    // Asked again, only the one that failed is measured again; a changed file is too.
    await study.run("study_media", { files: [videos], transcribe: false });
    expect(measured).toEqual(["a.MOV", "b.mp4", "broken.mp4", "broken.mp4"]);
    fs.writeFileSync(path.join(videos, "a.MOV"), "a longer file now");
    await study.run("study_media", { files: [path.join(videos, "a.MOV")], transcribe: false });
    expect(measured.at(-1)).toBe("a.MOV");
  });

  it("studies eight videos a call and names the rest", async () => {
    const { root, study } = setup();
    const many = path.join(root, "many");
    fs.mkdirSync(many);
    for (let i = 0; i < 10; i += 1) fs.writeFileSync(path.join(many, `v${i}.mp4`), "x");
    const result = JSON.parse((await study.run("study_media", { files: [many], transcribe: false })).text) as { videos: unknown[]; not_studied_yet: string[] };
    expect(result.videos).toHaveLength(8);
    expect(result.not_studied_yet.map((file) => path.basename(file))).toEqual(["v8.mp4", "v9.mp4"]);
  });

  it("compares a finished video with its raw footage, and says what it needs when it can't", async () => {
    const { videos, study } = setup();
    const compared = JSON.parse((await study.run("compare_cut", { final: path.join(videos, "a.MOV"), raw: [path.join(videos, "inside")] })).text) as { kept_share: number };
    expect(compared.kept_share).toBe(1);
    await expect(study.run("compare_cut", { final: path.join(videos, "b.mp4"), raw: [path.join(videos, "inside")] })).rejects.toThrow(/Couldn't transcribe/);
    await expect(study.run("compare_cut", { final: path.join(videos, "a.MOV"), raw: [] })).rejects.toThrow(/raw footage/);
  });

  it("finds the retakes in each file it transcribes, and says which it couldn't", async () => {
    const { videos, study } = setup();
    const result = JSON.parse((await study.run("find_retakes", { files: [path.join(videos, "retake.mov"), path.join(videos, "b.mp4")] })).text) as { files: unknown[] };
    // These files hold no sound, so the cuts fall on the word times.
    expect(result.files).toEqual([
      {
        file: path.join(videos, "retake.mov"),
        cuts: "on word times",
        retakes: [{ reason: "repeat", drop: { start: 0, end: 4 }, keep: { start: 4, end: 7.4 }, dropped: "so today we are", kept: "so today we are testing three lenses" }],
      },
      { file: path.join(videos, "b.mp4"), error: "No audio." },
    ]);
    await expect(study.run("find_retakes", { files: [] })).rejects.toThrow(/file path/);
  });
});
