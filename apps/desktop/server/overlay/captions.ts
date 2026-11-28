// Captions from word times: the words of each clip on a timeline, grouped into what is on screen at once.
import type { Word as SourceWord } from "../transcribe/whisper.ts";

/** A word on the timeline, in seconds from the timeline's first frame. */
export interface Word {
  text: string;
  start: number;
  end: number;
}

/** The words of one clip. A caption never runs past its end: that is a cut. */
export interface Speech {
  words: Word[];
  end: number;
}

/** What is on screen at once, line by line. */
export interface Caption {
  start: number;
  end: number;
  lines: Word[][];
}

export interface CaptionLimits {
  words: number;
  lines: number;
  /** Characters that fit on a line. */
  chars: number;
}

/** A clip as get_timeline returns it: timeline frames, and frames in its media. */
export interface TimelineClip {
  start: number;
  end: number;
  source_start: number;
  source_end: number;
}

// A pause this long ends a caption.
const PAUSE = 0.6;
// A caption stays this long after its last word, unless the next one comes first.
const LINGER = 0.3;
// And at least this long in all.
const SHORTEST = 0.6;

const endsSentence = (text: string) => /[.!?…]["')\]]*$/.test(text);
const endsClause = (text: string) => /[,;:]["')\]]*$/.test(text);

/**
 * The transcript words a clip plays, on the timeline. A word belongs to the clip that plays its middle; its times are
 * kept inside the clip. A clip played faster or slower stretches its words along with it.
 */
export function clipSpeech(clip: TimelineClip, words: SourceWord[], mediaFps: number, timeline: { start_frame: number; fps: number }): Speech {
  const scale = (clip.end - clip.start) / (clip.source_end - clip.source_start);
  const onTimeline = (seconds: number) => {
    const frame = clip.start + (seconds * mediaFps - clip.source_start) * scale;
    return (Math.min(Math.max(frame, clip.start), clip.end) - timeline.start_frame) / timeline.fps;
  };
  const kept = words.filter((word) => {
    const middle = ((word.start + word.end) / 2) * mediaFps;
    return word.text.trim() && middle >= clip.source_start && middle < clip.source_end;
  });
  return {
    words: kept.map((word) => ({ text: word.text.trim(), start: onTimeline(word.start), end: onTimeline(word.end) })),
    end: (clip.end - timeline.start_frame) / timeline.fps,
  };
}

/**
 * Spelling fixes, as heard → as written: one word each, matched without case or punctuation. A name heard wrong is
 * the commonest mistake in a transcript, and on screen it is the most visible.
 */
export function correctWords(words: Word[], corrections: Record<string, string>): Word[] {
  const fixes = new Map(Object.entries(corrections).map(([heard, written]) => [heard.toLowerCase(), written]));
  if (fixes.size === 0) return words;
  return words.map((word) => {
    const [, before = "", core = "", after = ""] = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(word.text) ?? [];
    const fix = fixes.get(core.toLowerCase());
    return fix === undefined ? word : { ...word, text: `${before}${fix}${after}` };
  });
}

/** Words split into at most `lines` lines of at most `chars` characters, as even as they go; null when they don't fit. */
export function breakLines<W extends { text: string }>(words: W[], lines: number, chars: number): W[][] | null {
  const length = (part: W[]) => part.reduce((sum, word, i) => sum + word.text.length + (i ? 1 : 0), 0);
  // The fewest lines they fit on, greedily.
  const greedy: W[][] = [];
  for (const word of words) {
    const line = greedy.at(-1);
    if (line && length([...line, word]) <= chars) line.push(word);
    else greedy.push([word]);
  }
  if (greedy.length > lines) return null;
  if (greedy.length !== 2) return greedy;
  // Two lines: the break that makes the longer one shortest, the top one the shorter on a tie.
  let best = greedy;
  for (let at = 1; at < words.length; at += 1) {
    const top = words.slice(0, at);
    const bottom = words.slice(at);
    const longest = Math.max(length(top), length(bottom));
    if (longest > chars) continue;
    const bestLongest = Math.max(length(best[0]!), length(best[1]!));
    if (longest < bestLongest || (longest === bestLongest && length(top) < length(best[0]!))) best = [top, bottom];
  }
  return best;
}

/**
 * Groups words into captions: at most `words` words on at most `lines` lines that fit. A caption ends at the end of a
 * sentence, at a pause, at a comma once it is half full, and at a cut. It stays a moment after its last word.
 */
export function groupCaptions(speech: Speech[], limits: CaptionLimits): Caption[] {
  const groups: { words: Word[]; cut: number }[] = [];
  for (const part of speech) {
    let current: Word[] = [];
    const close = () => {
      if (current.length) groups.push({ words: current, cut: part.end });
      current = [];
    };
    for (const word of part.words) {
      const last = current.at(-1);
      if (last) {
        const full = current.length >= limits.words || !breakLines([...current, word], limits.lines, limits.chars);
        const pause = word.start - last.end >= PAUSE;
        const clause = endsClause(last.text) && current.length >= Math.ceil(limits.words / 2);
        if (full || pause || endsSentence(last.text) || clause) close();
      }
      current.push(word);
    }
    close();
  }
  return groups.map((group, i) => {
    const first = group.words[0]!;
    const last = group.words.at(-1)!;
    const next = groups[i + 1]?.words[0]!.start ?? Number.POSITIVE_INFINITY;
    const end = Math.min(Math.max(last.end + LINGER, first.start + SHORTEST), next, group.cut);
    return { start: first.start, end, lines: breakLines(group.words, limits.lines, limits.chars) ?? [group.words] };
  });
}
