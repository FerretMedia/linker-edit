// The agents' study tools on the "linker" MCP server: measuring finished videos (study_media), lining a finished
// video up with its raw footage (compare_cut) and finding the retakes in raw footage (find_retakes). None needs Resolve.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { VIDEO } from "../library/scan.ts";
import { findSilences } from "../resolve/media.ts";
import type { TranscriptResult } from "../transcribe/transcriber.ts";
import type { Transcript, Word } from "../transcribe/whisper.ts";
import { compareCut, normalize, tokens } from "./compare.ts";
import { type ContactSheet, type Cut, measureVideo, OPENING_SECONDS, type Shots, STUDY_VERSION, type Study } from "./measure.ts";
import { findRetakes } from "./retakes.ts";
import { perMinute, round, spread, windowSeconds } from "./stats.ts";

export const STUDY_MEDIA = "study_media";
export const COMPARE_CUT = "compare_cut";
export const FIND_RETAKES = "find_retakes";

export const STUDY_TOOLS = [
  {
    name: STUDY_MEDIA,
    description:
      "Measure finished videos, to learn how they are edited. Per video: length, aspect ratio, frame rate, loudness, loudness range and true peak, and how quiet it gets. Picture cuts: hard cuts to another shot and jump cuts within one (time cut out of a talking head, often with a punch-in) counted apart, shot lengths as a spread and a histogram, cuts per minute over time, and the first 10 seconds on their own. Speech: words per minute over time, the pauses between words and after sentences, how it opens and closes, and whether each picture cut lands between sentences, between words or under a word. Shows you two contact sheets of each: small frames across the whole video, and the first 10 seconds closer together. Pass video files or folders of them, at most 8 videos per call. Results are kept until a file changes. Limits: on real talking heads it found 45 of 48 jump cuts with a punch-in but 29 of 48 without one, and under half of those that took out 0.4 s or less: a cut that leaves the picture nearly the same (a still speaker, a short pause cut out) or that falls while the speaker moves doesn't show, so a low jump_cuts count doesn't mean the speech wasn't tightened; the speech rhythm and compare_cut against the raw footage show that. A cut between two similar-looking shots counts as a jump cut, a flash can count as one, and dissolves and fades aren't counted. Word times come from Whisper, a few hundredths of a second off and sometimes folding a short pause into a word. It can't tell music from other sound.",
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, description: "Absolute paths of video files, or of folders with videos in them." },
        transcribe: { type: "boolean", description: "Also transcribe each video, for words per minute and its opening and closing words. Defaults to true." },
      },
      required: ["files"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: COMPARE_CUT,
    description:
      "Line a finished video up with the raw footage it was cut from, by what is said in both. Shows what the editor kept (with times in both, and how much each part was tightened), what they cut and whether that was a retake or content left out, which take they used when something was said more than once, whether they reordered, and how much silence they left at cuts. Then how they tightened what they kept: pauses shortened between the same two words (microcuts) and the seconds taken out, the median pause in the raw footage and in the finished video, whether it was sped up (the same words' lengths compared), words per minute before and after, and trims of 1 to 5 words (fillers, stumbles) with the words dropped most. Needs speech in both; transcribes them first. Whisper's word times are a few hundredths of a second off and sometimes fold a pause into a word, so it gives medians and counts over a threshold, and the counts are a floor.",
    inputSchema: {
      type: "object",
      properties: {
        final: { type: "string", description: "Absolute path of the finished video." },
        raw: { type: "array", items: { type: "string" }, description: "Absolute paths of the raw footage files, or of folders with them." },
        language: { type: "string", description: 'Spoken language as a Whisper code such as "en" or "nl". Leave out to detect it per file.' },
      },
      required: ["final", "raw"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: FIND_RETAKES,
    description:
      'Find the false starts and retakes in media files on this computer: words said again, a cue such as "sorry, let me say that again" or "nog een keer", and sentences that stop and start over. Returns per file each retake\'s drop range (cut it out; it ends where the take kept in its place starts) and that kept take, in seconds from the file\'s start, with the words of both. Cut edges come from the pauses in the audio. Transcribes first and shares transcribe\'s cache, so pass the same files.',
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, description: "Absolute paths of video or audio files." },
        language: { type: "string", description: 'Spoken language as a Whisper code such as "en" or "nl". Leave out to detect it per file.' },
        threshold_db: { type: "number", description: "Quieter than this counts as a pause, in dB. Defaults to -35; use -45 for quiet rooms, -25 for noisy ones." },
      },
      required: ["files"],
    },
    annotations: { readOnlyHint: true },
  },
];

export const isStudyTool = (name: string) => name === STUDY_MEDIA || name === COMPARE_CUT || name === FIND_RETAKES;

const MAX_STUDIED = 8;
const MAX_CUTS = 400;
// What the sections of study_media's answer mean, said once for all its videos.
const TERMS = {
  shots:
    "Picture cuts, found from how much each frame differs from the one before. hard_cuts: the picture changes to another shot. jump_cuts: a smaller change in one frame that stands out from the frames around it: time cut out of one shot, often with a punch-in; a cut between two similar-looking shots lands here too. length: shot lengths in seconds. length_histogram: how many shots are at least from and under to seconds long. pace: cuts per minute in each window from the start. opening: the first seconds on their own.",
  rhythm:
    "From Whisper's word times, which are a few hundredths of a second off and sometimes fold a short pause into a word, so short pauses read shorter or as none. word_gap: seconds from one word's end to the next one's start. sentence_gap: the same after a word that ends a sentence. pauses_per_minute: gaps of 0.5 s or more per minute from the first word to the last. pace: words per minute in each window from the start.",
  cuts_vs_speech:
    "Where each picture cut falls in what is said: in the gap after a sentence, in the gap between two words of a sentence, under a word (the picture cuts while the word is said), or before the first word or after the last. Within 0.05 s of a word's edge counts as in the gap.",
  loudness_range_lu: "How far loudness swings over the video, in LU (EBU R128 LRA): about 3 to 6 for tightly compressed speech, more for dynamic sound.",
};
const MAX_RAW = 60;
const OPENING_WORDS = 40;
const CLOSING_WORDS = 25;

export interface StudyOptions {
  /** Where measurements and contact sheets are kept. */
  dir: string;
  ffmpeg: () => string;
  transcribe: (files: string[], language?: string) => Promise<TranscriptResult[]>;
  measure?: typeof measureVideo;
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : []);

/** The video files a list of files and folders stands for, folders read one level deep and in name order. */
export function videoFiles(paths: string[]): string[] {
  const files: string[] = [];
  for (const entry of paths) {
    const full = path.resolve(entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      throw new Error(`There is no file or folder ${entry} on this computer.`);
    }
    if (stat.isFile()) files.push(full);
    else {
      const names = fs.readdirSync(full, { withFileTypes: true });
      const inside = names
        .filter((name) => name.isFile() && !name.name.startsWith(".") && VIDEO.has(path.extname(name.name).toLowerCase()))
        .map((name) => path.join(full, name.name))
        .sort((a, b) => a.localeCompare(b));
      if (inside.length === 0) throw new Error(`${entry} has no video files in it. Folders inside it aren't read: pass them too.`);
      files.push(...inside);
    }
  }
  return [...new Set(files)];
}

interface Spoken extends Word {
  /** The word ends a sentence. */
  ends: boolean;
}

const SENTENCE_END = /[.!?…]["'”’)\]]*$/;

/** The words, with which of them end a sentence; a word that is only punctuation marks the word before it. */
function spokenWords(transcript: Transcript): Spoken[] {
  const words: Spoken[] = [];
  for (const word of transcript.segments.flatMap((segment) => segment.words)) {
    const ends = SENTENCE_END.test(word.text);
    if (normalize(word.text)) words.push({ ...word, ends });
    else if (ends && words.length) words.at(-1)!.ends = true;
  }
  return words;
}

// Gaps from Whisper's word times: it is a few hundredths of a second off, so a gap counts from these.
const NOTICEABLE_GAP = 0.3;
const PAUSE = 0.5;

/** Words per minute of talk, the rhythm of the pauses between words, and the first and last words, from a transcript. */
export function speechOf(transcript: Transcript, duration = transcript.duration) {
  const words = tokens(transcript);
  const spoken = spokenWords(transcript);
  const talk = transcript.segments.reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
  const all = transcript.segments.flatMap((segment) => segment.words.map((word) => word.text));
  const gaps = spoken.slice(1).map((word, i) => ({ seconds: Math.max(0, word.start - spoken[i]!.end), afterSentence: spoken[i]!.ends }));
  const span = spoken.length ? spoken.at(-1)!.end - spoken[0]!.start : 0;
  const window = windowSeconds(duration);
  return {
    language: transcript.language,
    words: words.length,
    words_per_minute: talk > 0 ? Math.round((words.length / talk) * 60) : 0,
    /** How much of the video someone is talking, 0 to 1. */
    speech_share: transcript.duration > 0 ? round(Math.min(1, talk / transcript.duration)) : 0,
    first_word_at_seconds: words[0] ? round(words[0].start) : null,
    rhythm: {
      word_gap: spread(gaps.map((gap) => gap.seconds)),
      sentence_gap: spread(gaps.filter((gap) => gap.afterSentence).map((gap) => gap.seconds)),
      gaps_over_0_3_share: gaps.length ? round(gaps.filter((gap) => gap.seconds > NOTICEABLE_GAP).length / gaps.length) : 0,
      pauses_per_minute: span > 0 ? round((gaps.filter((gap) => gap.seconds >= PAUSE).length / span) * 60, 1) : 0,
      longest_pause_seconds: round(Math.max(0, ...gaps.map((gap) => gap.seconds))),
      pace: { window_seconds: window, words_per_minute: perMinute(spoken.map((word) => word.start), duration, window) },
    },
    opens_with: all.slice(0, OPENING_WORDS).join(" "),
    ...(all.length > OPENING_WORDS + CLOSING_WORDS ? { closes_with: all.slice(-CLOSING_WORDS).join(" ") } : {}),
  };
}

// A cut this close to a word's edge is at the edge: word times are a few hundredths of a second off.
const EDGE = 0.05;

type Place = "between_sentences" | "between_words" | "under_a_word" | "outside_speech";

/** Where each picture cut falls in the speech, counted per kind of cut. */
export function cutsAgainstSpeech(transcript: Transcript, cuts: Cut[]) {
  const words = spokenWords(transcript);
  const place = (at: number): Place => {
    const last = words.at(-1);
    if (!last || at < words[0]!.start - EDGE || at > last.end - EDGE) return "outside_speech";
    // An editor cuts just before a word, so a cut this close to a word's start is in the gap before it. Whisper often
    // gives the first word after a pause no length, which puts its start next to the next word's: take the earlier.
    let next = words.findIndex((word) => round(Math.abs(word.start - at)) <= EDGE);
    if (next < 0) {
      if (words.some((word) => at > word.start && at < word.end - EDGE)) return "under_a_word";
      next = words.findIndex((word) => word.start > at);
    }
    const before = words[next - 1];
    if (!before) return "outside_speech";
    return before.ends ? "between_sentences" : "between_words";
  };
  const count = (kind: Cut["kind"]) => {
    const counts: Record<Place, number> = { between_sentences: 0, between_words: 0, under_a_word: 0, outside_speech: 0 };
    for (const cut of cuts) if (cut.kind === kind) counts[place(cut.at)] += 1;
    return counts;
  };
  return { hard: count("hard"), jump: count("jump") };
}

const cutsOf = (shots: Shots): Cut[] => {
  const jumps = new Set(shots.jump_cut_times);
  return shots.cuts.map((at) => ({ at, kind: jumps.has(at) ? "jump" : "hard" }));
};

export type StudyService = ReturnType<typeof createStudy>;

export function createStudy(options: StudyOptions) {
  // One at a time: each measurement decodes a whole video.
  let queue: Promise<unknown> = Promise.resolve();

  function cacheFiles(file: string) {
    const key = createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex").slice(0, 12);
    const name = path.parse(file).name.replace(/[^\w.-]+/g, "_").slice(0, 60);
    const base = path.join(options.dir, `${name}-${key}`);
    return { json: `${base}.json`, sheets: { whole: `${base}.jpg`, opening: `${base}-opening.jpg` } };
  }

  function cached(file: string): Study | null {
    try {
      const study = JSON.parse(fs.readFileSync(cacheFiles(file).json, "utf8")) as Study;
      const stat = fs.statSync(file);
      if (study.version !== STUDY_VERSION || study.size !== stat.size || study.modified !== stat.mtimeMs) return null;
      if ([study.sheet, study.opening_sheet].some((sheet) => sheet && !fs.existsSync(sheet.file))) return null;
      return study;
    } catch {
      return null;
    }
  }

  function measure(file: string, signal?: AbortSignal): Promise<Study> {
    const hit = cached(file);
    if (hit) return Promise.resolve(hit);
    const job = queue.then(async () => {
      if (signal?.aborted) throw new Error("Stopped.");
      fs.mkdirSync(options.dir, { recursive: true });
      const files = cacheFiles(file);
      const study = await (options.measure ?? measureVideo)(options.ffmpeg(), file, files.sheets, signal);
      fs.writeFileSync(files.json, JSON.stringify(study));
      return study;
    });
    queue = job.catch(() => {});
    return job;
  }

  async function studyMedia(input: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; images: string[] }> {
    const files = videoFiles(strings(input.files));
    if (files.length === 0) throw new Error("Pass video files or folders in files.");
    const now = files.slice(0, MAX_STUDIED);
    const transcripts = input.transcribe === false ? [] : await options.transcribe(now);
    const images: string[] = [];
    const videos = [];
    for (const [index, file] of now.entries()) {
      try {
        const { version: _version, size: _size, modified: _modified, sheet, opening_sheet: opening, shots, ...study } = await measure(file, signal);
        const transcript = transcripts[index];
        const shown = (made: ContactSheet | null) => {
          if (!made) return null;
          images.push(made.file);
          return { image: images.length, frames: made.frames, step_seconds: made.step_seconds };
        };
        videos.push({
          ...study,
          shots: shots && { ...shots, cuts: shots.cuts.slice(0, MAX_CUTS), jump_cut_times: shots.jump_cut_times.slice(0, MAX_CUTS) },
          ...(transcript && "transcript" in transcript
            ? {
                speech: speechOf(transcript.transcript, study.duration),
                ...(shots ? { cuts_vs_speech: cutsAgainstSpeech(transcript.transcript, cutsOf(shots)) } : {}),
                transcript: transcript.textFile,
              }
            : transcript
              ? { speech: null, transcript_problem: transcript.error }
              : {}),
          contact_sheet: shown(sheet),
          opening_sheet: opening ? { ...shown(opening)!, seconds: OPENING_SECONDS } : null,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        videos.push({ file, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const left = files.slice(MAX_STUDIED);
    return {
      text: JSON.stringify({
        videos,
        note: `contact_sheet.image is which of the attached images shows that video, counted from 1, and opening_sheet.image which shows its first ${OPENING_SECONDS} seconds, frames closer together. Frame n of a sheet (from 0) is at about n × step_seconds.`,
        terms: TERMS,
        ...(left.length ? { not_studied_yet: left, more: `${left.length} more videos: call again with these.` } : {}),
      }),
      images,
    };
  }

  async function compare(input: Record<string, unknown>): Promise<{ text: string }> {
    const final = typeof input.final === "string" ? videoFiles([input.final]) : [];
    if (final.length !== 1) throw new Error("Pass the one finished video in final.");
    const raw = videoFiles(strings(input.raw)).filter((file) => file !== final[0]);
    if (raw.length === 0) throw new Error("Pass the raw footage files or folders in raw.");
    if (raw.length > MAX_RAW) throw new Error(`That is ${raw.length} raw files; pass at most ${MAX_RAW}, the ones this video was cut from.`);
    const language = typeof input.language === "string" ? input.language : undefined;
    const [finalResult, ...rawResults] = await options.transcribe([final[0]!, ...raw], language);
    if (!finalResult || "error" in finalResult) throw new Error(`Couldn't transcribe ${final[0]}: ${finalResult?.error ?? "no result"}`);
    const usable = rawResults.filter((result): result is Extract<TranscriptResult, { transcript: Transcript }> => "transcript" in result);
    const failed = rawResults.filter((result) => "error" in result).map((result) => result.file);
    if (usable.length === 0) throw new Error("None of the raw files could be transcribed.");
    if (tokens(finalResult.transcript).length === 0) throw new Error("Nobody speaks in the finished video, so there is nothing to line up.");
    const comparison = compareCut(
      finalResult.transcript,
      usable.map((result) => result.transcript),
    );
    return { text: JSON.stringify({ ...comparison, ...(failed.length ? { raw_not_transcribed: failed } : {}) }) };
  }

  async function retakes(input: Record<string, unknown>): Promise<{ text: string }> {
    const files = strings(input.files);
    if (files.length === 0) throw new Error("Pass at least one file path in files.");
    const language = typeof input.language === "string" ? input.language : undefined;
    const thresholdDb = typeof input.threshold_db === "number" ? input.threshold_db : -35;
    const results = await options.transcribe(files, language);
    const found = await Promise.all(
      results.map(async (result) => {
        if ("error" in result) return { file: result.file, error: result.error };
        let silences: [number, number][] = [];
        try {
          silences = (await findSilences(options.ffmpeg(), result.file, { minSilence: 0.2, thresholdDb, padding: 0 })).silences;
        } catch {
          // The cuts fall on the word times then, and the result says so.
        }
        return { file: result.file, cuts: silences.length ? "in pauses" : "on word times", retakes: findRetakes(result.transcript.segments, silences) };
      }),
    );
    return { text: JSON.stringify({ files: found }) };
  }

  return {
    /** Runs one of the study tools; signal stops a measurement when the turn is stopped. */
    run(tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; images?: string[] }> {
      if (tool === STUDY_MEDIA) return studyMedia(input, signal);
      return tool === COMPARE_CUT ? compare(input) : retakes(input);
    },
  };
}
