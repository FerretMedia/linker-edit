import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg } from "../transcribe/tools.ts";
import { safeArea } from "./ass.ts";
import { renderOverlay } from "./render.ts";
import { ANIMATION_NAMES, titleAss, titleStyle } from "./titles.ts";

const WIDE = { width: 1920, height: 1080, fps: 25 };
const VERTICAL = { width: 1080, height: 1920, fps: 30 };
const NAME = { text: "Maya Jensen", subtitle: "Founder, Northwind Studio" };

/** ASS times as frames: "0:00:01.20" at 25 fps is frame 30. */
const frameAt = (time: string, fps: number) => {
  const [h, m, s] = time.split(":").map(Number) as [number, number, number];
  return Math.round((h * 3600 + m * 60 + s) * fps);
};

/** The file's events: when each starts and ends in frames, its style, and its text. */
function events(ass: string, fps: number) {
  return [...ass.matchAll(/^Dialogue: \d+,([^,]+),([^,]+),(\w+),,0,0,0,,(.*)$/gm)].map((match) => ({
    from: frameAt(match[1]!, fps),
    to: frameAt(match[2]!, fps),
    style: match[3]!,
    text: match[4]!,
  }));
}

describe("title files", () => {
  it.each(ANIMATION_NAMES)("writes a lower third that animates with %s as its golden file", async (animation) => {
    const file = titleAss(NAME, titleStyle("lower_third"), animation, WIDE, 50);
    await expect(file.ass).toMatchFileSnapshot(`fixtures/lower-third-${animation}.ass`);
  });

  it("writes a vertical title card with a line under it as its golden file", async () => {
    const file = titleAss({ text: "Your first cut is too long" }, titleStyle("title", { accent: "#FFD400" }), "fade", VERTICAL, 60);
    expect(file.lines).toEqual(["YOUR FIRST CUT", "IS TOO LONG"]);
    await expect(file.ass).toMatchFileSnapshot("fixtures/title-card.ass");
  });

  it("lasts exactly as long as asked, and by default long enough to read twice", () => {
    for (const animation of ANIMATION_NAMES) {
      for (const frames of [7 * 25, 12, 1]) {
        const file = titleAss(NAME, titleStyle("lower_third"), animation, WIDE, frames);
        const list = events(file.ass, WIDE.fps);
        expect(file.frames).toBe(frames);
        expect(Math.max(...list.map((event) => event.to))).toBe(frames);
        expect(Math.min(...list.map((event) => event.from))).toBe(0);
      }
    }
    // Five words: 2 seconds and 5 thirds of one, plus the slide in and out.
    expect(titleAss(NAME, titleStyle("lower_third"), "slide", WIDE).frames).toBe(Math.round((0.7 + 2 + 5 / 3 + 0.45) * 25));
  });

  it("stands still between the way in and the way out, which shrink to fit a short title", () => {
    const long = titleAss(NAME, titleStyle("lower_third"), "slide", WIDE, 7 * 25);
    expect(long.still).toEqual({ from: 17, to: 164 });
    const still = events(long.ass, WIDE.fps).filter((event) => event.from <= 17 && event.to >= 164);
    expect(still.map((event) => event.style)).toEqual(["Accent", "Title", "Subtitle"]);
    expect(still.every((event) => !event.text.includes("\\clip"))).toBe(true);

    const short = titleAss(NAME, titleStyle("lower_third"), "slide", WIDE, 20);
    expect(short.still.from).toBeLessThan(short.still.to);
    expect(short.still.to - short.still.from).toBeGreaterThanOrEqual(7);
  });

  it("rises into place from behind its edge on a slide, and stays hidden below it", () => {
    const { ass } = titleAss(NAME, titleStyle("lower_third"), "slide", WIDE, 7 * 25);
    const title = events(ass, WIDE.fps).filter((event) => event.style === "Title");
    const y = (event: { text: string }) => Number(/\\pos\([\d.]+,([\d.]+)\)/.exec(event.text)![1]);
    const rest = y(title.find((event) => !event.text.includes("\\clip"))!);
    const moving = title.slice(0, 5);
    for (const [i, event] of moving.entries()) {
      expect(y(event)).toBeGreaterThan(rest);
      if (i) expect(y(event)).toBeLessThan(y(moving[i - 1]!));
      const [, top, bottom] = /\\clip\(0,([\d.]+),\d+,([\d.]+)\)/.exec(event.text)!.map(Number);
      expect(top).toBeLessThan(rest);
      expect(bottom).toBeGreaterThan(rest);
    }
  });

  it("types letters in order without moving them, the name before the role", () => {
    const { ass } = titleAss(NAME, titleStyle("lower_third"), "typewriter", WIDE, 7 * 25);
    const list = events(ass, WIDE.fps);
    const typing = (style: string) => list.filter((event) => event.style === style && event.text.includes("{\\alpha&HFF&}"));
    const name = typing("Title").map((event) => event.text.replace(/^\{[^}]*\}/, ""));
    expect(name[0]).toBe("M{\\alpha&HFF&}aya Jensen");
    expect(name.at(-1)).toBe("Maya Jense{\\alpha&HFF&}n");
    expect(new Set(list.filter((event) => event.style === "Title").map((event) => /\\pos\([^)]*\)/.exec(event.text)![0])).size).toBe(1);
    expect(typing("Subtitle")[0]!.from).toBeGreaterThanOrEqual(typing("Title").at(-1)!.to);
  });

  it("keeps every line inside the safe area, at either end and on three lines", () => {
    const area = safeArea(VERTICAL);
    for (const position of [0, 1]) {
      for (const [name, text] of [
        ["lower_third", NAME],
        ["title", { text: "Six words that wrap onto three lines here", subtitle: "and a line under them" }],
      ] as const) {
        const style = titleStyle(name, { position });
        const file = titleAss(text, style, "fade", VERTICAL, 60);
        for (const event of events(file.ass, VERTICAL.fps).filter((item) => item.style !== "Accent")) {
          const font = Math.round((event.style === "Title" ? style.size : style.subtitle_size) * VERTICAL.width);
          const [, x, y] = /\\pos\(([\d.]+),([\d.]+)\)/.exec(event.text)!.map(Number);
          expect(y! - font / 2).toBeGreaterThanOrEqual(area.top);
          expect(y! + font / 2).toBeLessThanOrEqual(area.bottom);
          expect(x).toBeGreaterThanOrEqual(area.left);
        }
      }
    }
  });

  it("says when the text doesn't fit, and which animations and styles there are", () => {
    expect(() => titleAss({ text: "A title far too long to fit on three lines at this size at all" }, titleStyle("title"), "slide", VERTICAL)).toThrow(
      "The text doesn't fit on 3 lines at this size. Shorten it, or make it smaller with overrides.",
    );
    expect(() => titleAss(NAME, titleStyle("lower_third"), "bounce", WIDE)).toThrow('There is no animation "bounce". The animations are slide, fade, typewriter.');
    expect(() => titleStyle("toString")).toThrow('There is no title style "toString". The styles are lower_third, title.');
    expect(() => titleStyle("title", { align: "right", subtitle_size: 1, accent: "blue" })).toThrow(
      "align is one of left, center. subtitle_size is a number from 0.02 to 0.25. accent is a color like",
    );
    expect(titleStyle("lower_third", { accent: "none", font: "Poppins" })).toMatchObject({ accent: null, font: "Poppins", align: "left" });
  });
});

let ffmpeg: string | null = null;
try {
  ffmpeg = findFfmpeg();
} catch {
  // Without ffmpeg the render is skipped.
}

describe.skipIf(!ffmpeg)("rendering a title", () => {
  const frame = { width: 640, height: 360, fps: 25 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-title-"));

  /** The white pixels of frame n: how many, and their mean height from 0 (top) to 1. */
  async function white(animation: string, n: number) {
    const file = titleAss(NAME, titleStyle("lower_third"), animation, frame, 50);
    const overlay = await renderOverlay(ffmpeg!, file.ass, { ...frame, frames: file.frames }, dir, `lower third ${animation}`);
    const rgba = execFileSync(ffmpeg!, ["-v", "error", "-i", overlay.file, "-vf", `select='eq(n\\,${n})',format=rgba`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    const ys: number[] = [];
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! > 220 && rgba[i + 1]! > 220 && rgba[i + 2]! > 220 && rgba[i + 3]! > 220) ys.push(Math.floor(i / 4 / frame.width));
    return { count: ys.length, y: ys.reduce((sum, y) => sum + y, 0) / Math.max(1, ys.length) / frame.height, still: file.still };
  }

  it("slides up into place, stands still, and is gone by its last frame", async () => {
    const still = await white("slide", 25);
    const rising = await white("slide", 6);
    expect(still.count).toBeGreaterThan(500);
    expect(rising.y).toBeGreaterThan(still.y);
    expect(rising.count).toBeLessThan(still.count);
    expect((await white("slide", 49)).count).toBeLessThan(still.count / 4);
  });

  it("types in, showing more letters frame by frame", async () => {
    const counts = [];
    for (const n of [4, 10, 16, 25]) counts.push((await white("typewriter", n)).count);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(counts[0]).toBeLessThan(counts[3]! / 2);
  });
});
