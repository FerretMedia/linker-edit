// False starts and retakes, found in a transcript's words: the same words said again, a cue such as "sorry, let me
// say that again", or a sentence that stops and is said anew. Whisper times a word next to a pause up to the whole
// pause off, so the cut edges come from the silences in the audio when there are any.
import type { Segment } from "../transcribe/whisper.ts";
import { normalize } from "./compare.ts";

/** Seconds from the start of the source file. */
export interface Range {
  start: number;
  end: number;
}

interface Found {
  /** What to cut out: from just before the abandoned take to just before the take that replaces it. */
  drop: Range;
  /** The take kept in its place, to the end of its sentence. */
  keep: Range;
  dropped: string;
  kept: string;
}

/**
 * "repeat": the kept take says the abandoned one's words again. "cue": the speaker says so, as in "sorry" or "nog een
 * keer". "cut-off": a sentence stops on a word that needs more, and the next one says the same thing anew.
 */
export type Retake = (Found & { reason: "repeat" | "cut-off" }) | (Found & { reason: "cue"; cue: string });

interface Token {
  /** As words are compared. */
  word: string;
  text: string;
  start: number;
  end: number;
  /** Starts a sentence or a Whisper segment. */
  opens: boolean;
  /** Ends a sentence. */
  ends: boolean;
  /** Followed by punctuation, such as a comma, a dash or a sentence end. */
  breaks: boolean;
}

// Words that lean on what comes after them, in English and Dutch. A sentence that stops on one was cut off.
const FUNCTION_WORDS = new Set(
  (
    "a an the and or but so because if that than of to for with about in on at from by into as is are was were be been am " +
    "has have had do does did will would can could should must my your our their his her its very " +
    "de het een en of maar want dus omdat als dat die dan van voor met over op aan bij naar uit door om te tot ben bent zijn " +
    "waren heb hebt heeft hebben wordt worden werd kan kun kunt kunnen wil wilt willen moet moeten zal zou mijn jouw uw ons onze hun heel erg"
  ).split(" "),
);

// Saying one of these again says little about what was meant.
const PRONOUNS = new Set("i you he she it we they me him us them this ik jij je hij zij ze wij we jullie mij me hem haar hen dit".split(" "));
const meaningful = (word: string) => !FUNCTION_WORDS.has(word) && !PRONOUNS.has(word);

// What speakers say before they start a sentence over. A strong cue is one on its own; a weak one only counts
// next to words said again, since "sorry" and "wait" mean other things too.
const CUES = [
  ...[
    "let me say that again", "let me start again", "let me start over", "let me try that again", "let me try again",
    "let me do that again", "let me rephrase that", "one more time", "start over", "take two", "scratch that",
    "nog een keer", "nog één keer", "opnieuw", "ik begin opnieuw", "ik zeg het opnieuw", "laat ik opnieuw beginnen",
  ].map((phrase) => ({ words: phrase.split(" "), strong: true })),
  ...["sorry", "oops", "wait", "no wait", "hold on", "oeps", "wacht", "nee wacht", "pardon"].map((phrase) => ({ words: phrase.split(" "), strong: false })),
];

const MIN_RUN = 2;
const LOOK_BACK = 40;
// Words of the abandoned take after the part said again; the kept take has to say them too.
const MAX_TAIL = 8;
const MAX_FRAGMENT = 8;
const MAX_KEPT = 40;
// Whisper times a word next to a pause early, sometimes wholly before the pause it follows.
const DRIFT = 0.5;
// A cut sits this long before the next word, inside the pause.
const LEAD = 0.12;
// Words timed faster than this weren't said: Whisper writes a phrase again, with no time to say it in, when it loops.
const MIN_WORD = 0.1;

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

function tokenize(segments: Segment[]): Token[] {
  const tokens: Token[] = [];
  for (const segment of segments) {
    let first = true;
    for (const { text, start, end } of segment.words) {
      const ends = /[.?!]["')\]]*$/.test(text) && !/(\.\.\.|…)["')\]]*$/.test(text);
      const breaks = /[,;:.?!…\-–—]["')\]]*$/.test(text);
      const last = tokens.at(-1);
      const word = normalize(text);
      if (!word) {
        if (last) {
          last.ends ||= ends;
          last.breaks ||= breaks;
        }
        continue;
      }
      tokens.push({ word, text, start, end, opens: first || last!.ends, ends, breaks });
      first = false;
    }
  }
  return tokens;
}

/** Runs of cue phrases, longest phrase first, with phrases next to each other as one run. */
function cueRuns(tokens: Token[]): { from: number; to: number; strong: boolean }[] {
  const runs: { from: number; to: number; strong: boolean }[] = [];
  for (let at = 0; at < tokens.length; ) {
    const cue = CUES.filter((phrase) => phrase.words.every((word, i) => tokens[at + i]?.word === word)).sort((a, b) => b.words.length - a.words.length)[0];
    if (!cue) {
      at += 1;
      continue;
    }
    const last = runs.at(-1);
    if (last?.to === at) {
      last.to += cue.words.length;
      last.strong ||= cue.strong;
    } else runs.push({ from: at, to: at + cue.words.length, strong: cue.strong });
    at += cue.words.length;
  }
  return runs;
}

/**
 * The retakes in a transcript, in order. `silences` are [start, end] in seconds, in order, as find_silences gives
 * them with no padding; without them the cuts fall on the word times.
 */
export function findRetakes(segments: Segment[], silences: [number, number][] = []): Retake[] {
  const tokens = tokenize(segments);
  const count = tokens.length;
  const cues = cueRuns(tokens);
  const inCue = new Array<boolean>(count).fill(false);
  for (const run of cues) inCue.fill(true, run.from, run.to);

  /**
   * The longest pause between the word before `at` starting and `at` ending, give or take Whisper's drift. A word
   * with punctuation after it keeps the pause that follows it.
   */
  function pauseBefore(at: number): [number, number] | undefined {
    const after = at > 0 ? tokens[at - 1]!.start : -Infinity;
    const before = tokens[at]!.end + (tokens[at]!.breaks ? 0 : DRIFT);
    let longest: [number, number] | undefined;
    for (const silence of silences) {
      if (silence[0] >= before) break;
      if (silence[0] >= after && (!longest || silence[1] - silence[0] > longest[1] - longest[0])) longest = silence;
    }
    return longest;
  }
  const cutBefore = (at: number) => {
    const pause = pauseBefore(at);
    return pause ? Math.max(pause[0], pause[1] - LEAD) : tokens[at]!.start;
  };
  const cutAfter = (at: number) => {
    const { start, end } = tokens[at]!;
    return silences.find(([from]) => from >= start && from < end + DRIFT)?.[0] ?? end;
  };
  const sentenceStart = (at: number) => {
    while (at > 0 && !tokens[at]!.opens) at -= 1;
    return at;
  };
  /** Is each of these words that carries meaning said in the window? A word cut off counts when one starts with it. */
  const saidIn = (words: Token[], window: Token[]) =>
    words.every(({ word }) => !meaningful(word) || window.some((token) => token.word === word || (word.length >= 3 && token.word.startsWith(word))));

  // Each found stretch to drop runs from `from` to where the kept take starts, `to`.
  const found: { from: number; to: number; reason: "repeat" | "cut-off" }[] = [];

  // The same words said again: the nearest earlier run of at least two that the kept take goes on from.
  for (let to = MIN_RUN; to < count; to += 1) {
    for (let from = to - MIN_RUN; from >= Math.max(0, to - LOOK_BACK); from -= 1) {
      let run = 0;
      while (run < to - from && to + run < count && tokens[from + run]!.word === tokens[to + run]!.word) run += 1;
      if (run < MIN_RUN || tokens[to + run - 1]!.end - tokens[to]!.start < MIN_WORD * run) continue;
      const tail = tokens.slice(from + run, to).filter((_, i) => !inCue[from + run + i]);
      const cued = to - from - run > tail.length;
      if (tail.length > MAX_TAIL) continue;
      // A finished sentence said again is a retake only when it comes straight after and is long; otherwise it was meant.
      if (!cued && tokens.slice(from, to).some((token) => token.ends) && (tail.length > 0 || run < 4)) continue;
      if (!saidIn(tail, tokens.slice(to + run, to + run + tail.length + 4))) continue;
      found.push({ from, to, reason: "repeat" });
      to += run - 1;
      break;
    }
  }

  // A sentence that stops on a word that needs more, after which its meaningful words are said again.
  for (let stop = 1; stop < count - 1; stop += 1) {
    if (!FUNCTION_WORDS.has(tokens[stop]!.word) || !tokens[stop]!.breaks || tokens[stop]!.ends) continue;
    const cue = cues.find((run) => run.from === stop + 1);
    const to = cue?.to ?? stop + 1;
    const window = tokens.slice(to, to + MAX_FRAGMENT + 6);
    for (let from = Math.max(sentenceStart(stop), stop - MAX_FRAGMENT + 1); from < stop; from += 1) {
      const fragment = tokens.slice(from, stop + 1);
      if (!fragment.some(({ word }) => meaningful(word)) || !saidIn(fragment, window)) continue;
      found.push({ from, to, reason: "cut-off" });
      break;
    }
  }

  // A strong cue on its own, after a sentence it abandons.
  for (const cue of cues) {
    if (!cue.strong || cue.from === 0 || cue.to >= count) continue;
    const before = tokens[cue.from - 1]!;
    const from = sentenceStart(cue.from - 1);
    if (before.breaks && !before.ends && tokens[cue.to - 1]!.breaks && cue.from - from <= LOOK_BACK / 2) found.push({ from, to: cue.to, reason: "cut-off" });
  }

  // One stretch per place: overlapping ones, and one whose kept take is dropped again, become one.
  const merged: { from: number; to: number; reason: "repeat" | "cut-off" }[] = [];
  for (const next of found.sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && next.from <= last.to) {
      last.to = Math.max(last.to, next.to);
      if (next.reason === "repeat") last.reason = "repeat";
    } else merged.push({ ...next });
  }

  const text = (from: number, to: number) =>
    tokens
      .slice(from, to)
      .map((token) => token.text)
      .join(" ");
  const retakes: Retake[] = [];
  merged.forEach(({ from, to, reason }, index) => {
    const limit = Math.min(merged[index + 1]?.from ?? count, to + MAX_KEPT, count);
    let last = to;
    while (last + 1 < limit && !tokens[last]!.ends) last += 1;
    const drop = { start: round(cutBefore(from)), end: round(cutBefore(to)) };
    if (drop.end <= drop.start) return;
    const take: Found = { drop, keep: { start: drop.end, end: round(cutAfter(last)) }, dropped: text(from, to), kept: text(to, last + 1) };
    const cue = cues.find((run) => run.from >= from && run.to <= to);
    retakes.push(cue ? { ...take, reason: "cue", cue: text(cue.from, cue.to) } : { ...take, reason });
  });
  return retakes;
}
