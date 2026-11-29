import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg } from "../transcribe/tools.ts";
import { captionLimits, captionsAss, safeArea } from "./ass.ts";
import { breakLines, clipSpeech, correctText, groupCaptions, subtitleCaptions, type Speech, type Word } from "./captions.ts";
import { filterPath, frameRate, parseFonts, renderOverlay } from "./render.ts";
import { CAPTION_STYLE_NAMES, captionStyle } from "./style.ts";

/** Words said one after another, each `length` seconds with `gap` between, from `at`. */
function said(text: string, at = 0, length = 0.3, gap = 0.05): Word[] {
  return text.split(" ").map((word, i) => ({ text: word, start: at + i * (length + gap), end: at + i * (length + gap) + length }));
}

const VERTICAL = { width: 1080, height: 1920, fps: 30 };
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
  const timed = (captions: ReturnType<typeof subtitleCaptions>) =>
    captions.map((caption) => ({ start: caption.start, end: caption.end, words: caption.lines.flat().map((word) => [word.text, word.start, word.end]) }));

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

  it("prefers the user's edits: a changed word takes the time between its neighbours, and capitals and punctuation still match", () => {
    const subtitles = [
      { start: 0.9, end: 2.5, text: "HELLO, Ferret!" },
      { start: 2.9, end: 4.5, text: "So going to cut" },
    ];
    expect(timed(subtitleCaptions(subtitles, [{ words: heard, end: 9 }], limits))).toEqual([
      { start: 1, end: 2.5, words: [["HELLO,", 1, 1.4], ["Ferret!", 1.4, 2.5]] },
      { start: 3, end: 4.5, words: [["So", 3, 3.2], ["going", 3.2, 3.55], ["to", 3.55, 3.9], ["cut", 3.9, 4.2]] },
    ]);
  });

  it("spreads a rewritten subtitle's words over its own time", () => {
    const captions = subtitleCaptions([{ start: 0.9, end: 2.5, text: "Something else entirely" }], [{ words: heard, end: 9 }], limits);
    const words = timed(captions).flatMap((caption) => caption.words);
    expect(words.map(([text]) => text)).toEqual(["Something", "else", "entirely"]);
    expect(words.map(([, start]) => start)).toEqual([0.9, 0.9 + 1.6 / 3, 0.9 + 3.2 / 3]);
    expect(captions.at(-1)!.end).toBe(2.5);
  });

  it("keeps to the style's limits inside a long subtitle", () => {
    const words = said("one two three four five six", 0, 0.3, 0.05);
    const captions = subtitleCaptions([{ start: 0, end: 3, text: "one two three four five six" }], [{ words, end: 9 }], { words: 4, lines: 1, chars: 40 });
    expect(captions.map((caption) => caption.lines.map(lineText).join(" / "))).toEqual(["one two three four", "five six"]);
  });
});

describe("caption styles", () => {
  it("takes a brand's changes to any field", () => {
    const style = captionStyle("boxed", { highlight: "#ff0000cc", font: "Poppins", words: 3, box: "none" });
    expect(style).toMatchObject({ highlight: "#FF0000CC", font: "Poppins", words: 3, box: null, uppercase: false });
  });

  it("names every field that is wrong", () => {
    expect(() => captionStyle("loud")).toThrow('There is no caption style "loud". The styles are clean, highlight, pop, boxed.');
    expect(() => captionStyle("clean", { color: "yellow", words: 0, size: 2, colour: "#FFFFFF", font: "A, B" })).toThrow(
      'color is a color like "#FFD400". words is a whole number from 1 to 20. size is a number from 0.02 to 0.25. colour isn\'t a style field',
    );
  });

  it("fits fewer characters on a line in bigger, capital styles", () => {
    expect(captionLimits(captionStyle("clean"), VERTICAL)).toEqual({ words: 10, lines: 2, chars: 28 });
    expect(captionLimits(captionStyle("highlight"), VERTICAL)).toEqual({ words: 4, lines: 1, chars: 17 });
    expect(captionLimits(captionStyle("pop"), { width: 1920, height: 1080, fps: 25 })).toEqual({ words: 3, lines: 1, chars: 31 });
  });
});

/** Captions of a short talking-head take, for the golden files and the render test. */
const TAKE = [...said("So here's the thing nobody tells you.", 0.2, 0.28, 0.06), ...said("Your first cut is always too long.", 3.1, 0.28, 0.06)];

describe("ASS files", () => {
  it.each(CAPTION_STYLE_NAMES)("writes the %s style as its golden file", async (name) => {
    const style = captionStyle(name);
    const file = captionsAss(groupCaptions([{ words: TAKE, end: 6 }], captionLimits(style, VERTICAL)), style, VERTICAL);
    expect(file.from).toBe(6);
    await expect(file.ass).toMatchFileSnapshot(`fixtures/${name}.ass`);
  });

  it("keeps every caption inside the safe area, at either end and with three lines", () => {
    const area = safeArea(VERTICAL);
    for (const position of [0, 1]) {
      const style = captionStyle("clean", { position, lines: 3, words: 20 });
      const { ass } = captionsAss(groupCaptions([{ words: said("a few words that wrap onto three lines when the lines are short"), end: 9 }], { words: 20, lines: 3, chars: 20 }), style, VERTICAL);
      const ys = [...ass.matchAll(/\\pos\((\d+),(\d+)\)/g)].map((match) => Number(match[2]));
      expect(ys.length).toBeGreaterThan(0);
      const font = Math.round(style.size * VERTICAL.width);
      for (const y of ys) {
        expect(y - font / 2).toBeGreaterThanOrEqual(area.top);
        expect(y + font / 2).toBeLessThanOrEqual(area.bottom);
      }
    }
  });

  it("escapes what ASS would read as tags", () => {
    const style = captionStyle("clean");
    const { ass } = captionsAss([{ start: 0, end: 1, lines: [said("{\\b1}bold")] }], style, VERTICAL);
    expect(ass).toContain("}(/b1)bold\n");
  });
});

describe("rendering", () => {
  it("passes frame rates and paths to ffmpeg exactly", () => {
    expect([23.976, 29.97, 59.94, 25, 24, 30].map(frameRate)).toEqual(["24000/1001", "30000/1001", "60000/1001", "25", "24", "30"]);
    expect(filterPath("C:\\Program Files\\Linker-Edit\\fonts")).toBe("C\\\\:/Program Files/Linker-Edit/fonts");
    expect(filterPath("/home/o'neil/a,b")).toBe("/home/o\\\\\\'neil/a\\,b");
  });

  it("reads which fonts libass used", () => {
    const log = [
      "[Parsed_ass_0 @ 0x1] fontselect: (Montserrat Black, 700, 0) -> Montserrat-Black, 0, Montserrat-Black",
      "[Parsed_ass_0 @ 0x1] fontselect: (Poppins, 700, 0) -> /usr/share/fonts/liberation/LiberationSans-Bold.ttf, 0, LiberationSans-Bold",
    ].join("\n");
    expect(parseFonts(log)).toEqual({ fonts: ["Montserrat Black → Montserrat-Black", "Poppins → LiberationSans-Bold.ttf"], missingGlyphs: false });
    expect(parseFonts("[Parsed_ass_0] Glyph 0x1F600 not found, selecting one more font").missingGlyphs).toBe(true);
  });

  let ffmpeg: string | null = null;
  try {
    ffmpeg = findFfmpeg();
  } catch {
    // Without ffmpeg the render is skipped.
  }

  it.skipIf(!ffmpeg)("renders a transparent overlay where the highlight moves along with the words, and reuses it", async () => {
    const frame = { width: 360, height: 640, fps: 25 };
    const style = captionStyle("highlight");
    const words = said("one two three", 0, 0.4, 0.1);
    const file = captionsAss(groupCaptions([{ words, end: 2 }], captionLimits(style, frame)), style, frame);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-overlay-"));
    // Named after a timeline, with what a filter graph would read as syntax.
    const name = "Ferret's vlog, [ep 3]; captions";
    const overlay = await renderOverlay(ffmpeg!, file.ass, { ...frame, frames: file.frames }, dir, name);
    expect(overlay).toMatchObject({ cached: false, missingGlyphs: false, fonts: ["Montserrat Black → Montserrat-Black"] });
    expect(fs.readdirSync(dir).sort()).toEqual([path.basename(overlay.file).replace(".mov", ".ass"), path.basename(overlay.file)]);

    /** The frame's pixels, as RGBA. */
    const pixels = (n: number) =>
      execFileSync(ffmpeg!, ["-v", "error", "-i", overlay.file, "-vf", `select='eq(n\\,${n})',format=rgba`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    /** Where the yellow is across the frame, from 0 to 1. */
    const yellowAt = (rgba: Buffer) => {
      const xs: number[] = [];
      for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! > 200 && rgba[i + 1]! > 170 && rgba[i + 2]! < 90 && rgba[i + 3]! > 200) xs.push((i / 4) % frame.width);
      return xs.reduce((sum, x) => sum + x, 0) / xs.length / frame.width;
    };
    const atOne = pixels(Math.round(0.2 * 25));
    const atThree = pixels(Math.round(1.2 * 25));
    expect(atOne.length).toBe(frame.width * frame.height * 4);
    expect(atOne[3]).toBe(0);
    expect(yellowAt(atOne)).toBeLessThan(0.4);
    expect(yellowAt(atThree)).toBeGreaterThan(0.6);

    expect(await renderOverlay(ffmpeg!, file.ass, { ...frame, frames: file.frames }, dir, name)).toEqual({ ...overlay, fonts: [], cached: true });
  });
});
