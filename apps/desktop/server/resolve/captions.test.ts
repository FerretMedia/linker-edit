import { describe, expect, it } from "vitest";
import { breakLines, clipSpeech, correctText, groupCaptions, subtitleCaptions, type Speech, type Word } from "./captions.ts";

/** Words said one after another, each `length` seconds with `gap` between, from `at`. */
function said(text: string, at = 0, length = 0.3, gap = 0.05): Word[] {
  return text.split(" ").map((word, i) => ({ text: word, start: at + i * (length + gap), end: at + i * (length + gap) + length }));
}

const lineText = (line: Word[]) => line.map((word) => word.text).join(" ");

describe("grouping words into captions", () => {
  it("keeps every line within its characters, and every caption within its words and lines", () => {
    const words = said("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen");
    const limits = { words: 5, lines: 2, chars: 12 };
    const captions = groupCaptions([{ words, end: 99 }], limits);
    expect(captions.flatMap((caption) => caption.lines).map(lineText)).toEqual([
      "one two",
      "three four",
      "five six",
      "seven eight",
      "nine ten",
      "eleven",
      "twelve",
      "thirteen",
      "fourteen",
      "fifteen",
      "sixteen",
      "seventeen",
    ]);
    for (const caption of captions) {
      expect(caption.lines.flat().length).toBeLessThanOrEqual(limits.words);
      expect(caption.lines.length).toBeLessThanOrEqual(limits.lines);
      for (const line of caption.lines) expect(lineText(line).length).toBeLessThanOrEqual(limits.chars);
    }
  });

  it("never runs a caption across a cut, and ends it at the cut", () => {
    const first: Speech = { words: said("before the cut", 0), end: 1.1 };
    const second: Speech = { words: said("after it", 1.1), end: 5 };
    const captions = groupCaptions([first, second], { words: 10, lines: 2, chars: 40 });
    expect(captions.map((caption) => caption.lines.map(lineText).join(" / "))).toEqual(["before the cut", "after it"]);
    expect(captions[0]!.end).toBe(1.1);
  });

  it("ends a caption at a sentence, at a pause, and at a comma once it is half full", () => {
    const words = [...said("Short one. Then a", 0), ...said("pause, and more words after, the comma", 2)];
    const captions = groupCaptions([{ words, end: 9 }], { words: 4, lines: 1, chars: 40 });
    expect(captions.map((caption) => lineText(caption.lines[0]!))).toEqual(["Short one.", "Then a", "pause, and more words", "after, the comma"]);
  });

  it("stays a moment after its last word, but never into the next caption", () => {
    const captions = groupCaptions([{ words: [...said("one.", 0), ...said("two.", 0.4), ...said("three.", 3)], end: 9 }], { words: 4, lines: 1, chars: 40 });
    expect(captions.map((caption) => [caption.start, caption.end])).toEqual([
      [0, 0.4],
      [0.4, 1],
      [3, 3.6],
    ]);
  });

  it("uses one line when it fits, and breaks two evenly, the top one shorter on a tie", () => {
    expect(breakLines(said("aa bb cc dd"), 2, 12)?.map(lineText)).toEqual(["aa bb cc dd"]);
    expect(breakLines(said("a bb ccc dddd ee"), 2, 12)?.map(lineText)).toEqual(["a bb ccc", "dddd ee"]);
    expect(breakLines(said("aa bb cc dd"), 2, 8)?.map(lineText)).toEqual(["aa bb", "cc dd"]);
    expect(breakLines(said("aa bb cc dd ee"), 2, 9)?.map(lineText)).toEqual(["aa bb", "cc dd ee"]);
    expect(breakLines(said("much too long for this"), 1, 10)).toBeNull();
  });
});

describe("words on the timeline", () => {
  const timeline = { start_frame: 90000, fps: 25 };

  it("moves a clip's words to where it plays, keeping only words it plays", () => {
    // Plays seconds 2 to 4 of a 25 fps file, from one second into the timeline.
    const clip = { start: 90025, end: 90075, source_start: 50, source_end: 100 };
    const words = [
      { text: "cut", start: 1.5, end: 1.9 },
      { text: " kept", start: 2.0, end: 2.5 },
      { text: "edge", start: 3.7, end: 4.1 },
      { text: "next", start: 3.9, end: 4.3 },
      { text: "after", start: 4.5, end: 4.8 },
    ];
    expect(clipSpeech(clip, words, 25, timeline)).toEqual({
      words: [
        { text: "kept", start: 1, end: 1.5 },
        { text: "edge", start: 2.7, end: 3 },
      ],
      end: 3,
    });
  });

  it("stretches words with a clip played at another speed or frame rate", () => {
    // 2 seconds of a 50 fps file played over 1 second.
    const clip = { start: 90000, end: 90025, source_start: 0, source_end: 100 };
    expect(clipSpeech(clip, [{ text: "fast", start: 1, end: 1.5 }], 50, timeline).words).toEqual([{ text: "fast", start: 0.5, end: 0.75 }]);
  });

  it("corrects misheard words, keeping case-free matches, punctuation and line breaks", () => {
    expect(correctText("Farret's video, farret.\nCafé", { "farret's": "Ferret's", farret: "Ferret", café: "Cafe" })).toBe("Ferret's video, Ferret.\nCafe");
  });
});

describe("captions from Resolve's subtitles", () => {
  const limits = { words: 10, lines: 2, chars: 40 };
  const heard: Word[] = [
    { text: "Hello", start: 1, end: 1.4 },
    { text: "farret.", start: 1.5, end: 2 },
    { text: "So", start: 3, end: 3.2 },
    { text: "gonna", start: 3.3, end: 3.8 },
    { text: "cut", start: 3.9, end: 4.2 },
    { text: "Dropped", start: 6, end: 6.5 },
  ];
  const round = (seconds: number) => Math.round(seconds * 100) / 100;
  const timed = (captions: ReturnType<typeof subtitleCaptions>) =>
    captions.map((caption) => ({ start: caption.start, end: caption.end, words: caption.lines.flat().map((word) => [word.text, round(word.start), round(word.end)]) }));

  it("shows the subtitles' words at the times they were said, cut at a cut, and leaves out speech with no subtitle", () => {
    const subtitles = [
      { start: 0.9, end: 2.5, text: "Hello farret." },
      { start: 2.9, end: 4.5, text: "So gonna cut" },
    ];
    // A cut at 3.85 s, between "gonna" and "cut".
    const speech: Speech[] = [
      { words: heard.slice(0, 4), end: 3.85 },
      { words: heard.slice(4), end: 9 },
    ];
    expect(timed(subtitleCaptions(subtitles, speech, limits))).toEqual([
      { start: 1, end: 2.3, words: [["Hello", 1, 1.4], ["farret.", 1.5, 2]] },
      { start: 3, end: 3.85, words: [["So", 3, 3.2], ["gonna", 3.3, 3.8]] },
      { start: 3.9, end: 4.5, words: [["cut", 3.9, 4.2]] },
    ]);
  });

  it("times captions by the words heard when Resolve's subtitles are seconds off the audio", () => {
    // The first test's subtitles, 2.3 s late, as Resolve 21.2 made them.
    const subtitles = [
      { start: 3.2, end: 4.8, text: "Hello farret." },
      { start: 5.2, end: 6.8, text: "So gonna cut" },
    ];
    expect(timed(subtitleCaptions(subtitles, [{ words: heard, end: 9 }], limits))).toEqual([
      { start: 1, end: 2.3, words: [["Hello", 1, 1.4], ["farret.", 1.5, 2]] },
      { start: 3, end: 4.5, words: [["So", 3, 3.2], ["gonna", 3.3, 3.8], ["cut", 3.9, 4.2]] },
    ]);
  });

  it("prefers the user's edits: a changed word keeps its place between the words heard, and capitals and punctuation still match", () => {
    const subtitles = [
      { start: 0.9, end: 2.5, text: "HELLO, Ferret!" },
      { start: 2.9, end: 4.5, text: "So going to cut" },
    ];
    // "Ferret!" is the second half of its subtitle, moved 0.1 s as the words heard around it were.
    expect(timed(subtitleCaptions(subtitles, [{ words: heard, end: 9 }], limits))).toEqual([
      { start: 1, end: 2.9, words: [["HELLO,", 1, 1.4], ["Ferret!", 1.8, 2.6]] },
      { start: 3, end: 4.5, words: [["So", 3, 3.2], ["going", 3.3, 3.6], ["to", 3.6, 3.9], ["cut", 3.9, 4.2]] },
    ]);
  });

  it("spreads a rewritten subtitle's words over its own time", () => {
    const captions = subtitleCaptions([{ start: 0.9, end: 2.5, text: "Something else entirely" }], [{ words: heard, end: 9 }], limits);
    const words = timed(captions).flatMap((caption) => caption.words);
    expect(words.map(([text]) => text)).toEqual(["Something", "else", "entirely"]);
    expect(words.map(([, start]) => start)).toEqual([0.9, 1.43, 1.97]);
    expect(captions.at(-1)!.end).toBe(2.8);
  });

  it("keeps to the design's limits inside a long subtitle", () => {
    const words = said("one two three four five six", 0, 0.3, 0.05);
    const captions = subtitleCaptions([{ start: 0, end: 3, text: "one two three four five six" }], [{ words, end: 9 }], { words: 4, lines: 1, chars: 40 });
    expect(captions.map((caption) => caption.lines.map(lineText).join(" / "))).toEqual(["one two three four", "five six"]);
  });
});
