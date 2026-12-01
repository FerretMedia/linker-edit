import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Word } from "./captions.ts";
import { changeDesign, STOCK, STOCK_NAMES, type CaptionDesign, type TextDesign, type TitleDesign } from "./designs.ts";
import { captionLimits, compileCaption, compileTitle, librarySetting, safeArea, type Compiled, type Frame } from "./fusion.ts";

const WIDE = { width: 1920, height: 1080, fps: 25 };
const VERTICAL = { width: 1080, height: 1920, fps: 30 };
const NAME = { text: "Maya Jensen", subtitle: "Founder, Northwind Studio" };

const hasLuajit = spawnSync("luajit", ["-v"]).status === 0;

// Reads a .setting file the way Fusion does, as a Lua table, and prints it as JSON: each table keeps its keys, and a
// table made by a call such as TextPlus { … } gets the call's name as __kind.
const READ_SETTING = String.raw`
setmetatable(_G, { __index = function(_, kind) return function(t) t.__kind = kind; return t end end })
ordered = function() return function(t) return t end end
local function str(s) return '"' .. (s:gsub('[%c"\\]', function(c) return string.format("\\u%04x", c:byte()) end)) .. '"' end
local function enc(v)
  if type(v) == "table" then
    local parts = {}
    for k, x in pairs(v) do parts[#parts + 1] = str(tostring(k)) .. ":" .. enc(x) end
    return "{" .. table.concat(parts, ",") .. "}"
  elseif type(v) == "string" then return str(v)
  elseif type(v) == "boolean" then return tostring(v)
  else return string.format("%.10g", v) end
end
print(enc(assert(loadstring("return " .. io.read("*a")))()))
`;

type Input = { Value?: unknown; SourceOp?: string; Source?: string };
type Handle = { 1: number; 2: number };
interface Tool {
  __kind: string;
  Inputs?: Record<string, Input>;
  KeyFrames?: Record<string, { 1: number; LH?: Handle; RH?: Handle }>;
}

/** The macro in a .setting file: its tools, published inputs and output. */
function readMacro(setting: string) {
  const run = spawnSync("luajit", ["-e", READ_SETTING], { input: setting, encoding: "utf8" });
  expect(run.stderr).toBe("");
  const file = JSON.parse(run.stdout) as { ActiveTool: string; Tools: Record<string, Tool & { Tools: Record<string, Tool>; Inputs: Record<string, Input>; Outputs: Record<string, Input> }> };
  const group = file.Tools[file.ActiveTool]!;
  const tools = group.Tools;
  /** An input's value, or its spline's keyframes as [frame, value]. */
  const input = (tool: string, name: string): unknown => {
    const found = tools[tool]?.Inputs?.[name];
    if (found?.SourceOp && tools[found.SourceOp]?.__kind === "BezierSpline") return keys(found.SourceOp);
    return found?.Value;
  };
  const keys = (spline: string) =>
    Object.entries(tools[spline]!.KeyFrames!)
      .map(([frame, key]) => [Number(frame), key[1]] as [number, number])
      .sort((a, b) => a[0] - b[0]);
  return { active: file.ActiveTool, group, tools, input, keys };
}

const compile = (design: TitleDesign, content: { text: string; subtitle?: string } = NAME, frame: Frame = WIDE, frames?: number) => compileTitle(design, content, frame, frames);
const design = <D extends TextDesign>(base: D, changes: Record<string, unknown>) => changeDesign(base, "Test", changes);

/** Every connection, published input and value of a macro has its tool, and every key is in the clip. */
function expectWhole(compiled: Compiled) {
  const macro = readMacro(compiled.setting);
  expect(macro.active).toBe(compiled.macro);
  expect(macro.group.__kind).toBe("GroupOperator");
  expect(macro.group.Outputs.MainOutput1).toMatchObject({ SourceOp: "Stretcher", Source: "Result" });
  expect(macro.tools.Stretcher!.__kind).toBe("KeyStretcher");
  for (const [name, tool] of Object.entries(macro.tools)) {
    for (const [input, value] of Object.entries(tool.Inputs ?? {})) {
      if (value.SourceOp) expect(macro.tools[value.SourceOp], `${name}.${input} comes from ${value.SourceOp}`).toBeDefined();
    }
    for (const frame of Object.keys(tool.KeyFrames ?? {}).map(Number)) expect(frame >= 0 && frame <= compiled.frames, `${name} at ${frame}`).toBe(true);
  }
  for (const published of Object.values(macro.group.Inputs)) {
    expect(macro.tools[published.SourceOp!]?.Inputs?.[published.Source!], `${published.SourceOp}.${published.Source}`).toBeDefined();
  }
  return macro;
}

/** Where a part's text is at a moment, in pixels from the top: its lines' top and bottom, moved by its Transform. */
function textAt(macro: ReturnType<typeof readMacro>, part: "Text" | "Subtitle", centerY: number, frame: Frame) {
  const center = macro.input(part, "Center") as { 2: number };
  const lines = String(macro.input(part, "StyledText")).split("\n").length;
  const middle = (1 - (center[2] + centerY - 0.5)) * frame.height;
  const half = (lines * Number(macro.input(part, "Size")) * frame.width) / 2;
  return { top: middle - half, bottom: middle + half };
}

/** The pixels a part's mask shows, from the top left. */
function clipOf(macro: ReturnType<typeof readMacro>, part: string, frame: Frame) {
  const center = macro.input(`${part}Clip`, "Center") as { 1: number; 2: number };
  const width = (Number(macro.input(`${part}Clip`, "Width")) * frame.width) / 2;
  const height = (Number(macro.input(`${part}Clip`, "Height")) * frame.width) / 2;
  return { left: center[1] * frame.width - width, right: center[1] * frame.width + width, top: (1 - center[2]) * frame.height - height, bottom: (1 - center[2]) * frame.height + height };
}

describe.skipIf(!hasLuajit)("compiled titles", () => {
  // Designs an agent might save: every effect, on both edges, in both frames.
  const designs = [
    STOCK.lower_third,
    STOCK.title,
    design(STOCK.lower_third, { enter: { motion: "pop" }, exit: { motion: "fade" }, box: "#000000B3", accent: "none" }),
    design(STOCK.title, { enter: { slide: { from: "left", edge: true }, write_on: true, easing: "overshoot" }, exit: { slide: { from: "above", distance: 0.2 }, scale: 0, fade: true } }),
    design(STOCK.lower_third, { enter: { motion: "typewriter" }, exit: { motion: "none" }, align: "center" }),
  ];

  it("reads as a Fusion macro in which every connection, published input and value has its tool, and every key is in the title", () => {
    for (const each of designs) {
      for (const frame of [WIDE, VERTICAL]) {
        const compiled = compile(each, NAME, frame, 90);
        expect(expectWhole(compiled).input("Text", "StyledText")).toBe(compiled.lines[0]);
      }
    }
  });

  it.each(STOCK_NAMES)("writes the %s design for Resolve's Effects library as its golden file", async (name) => {
    await expect(librarySetting(STOCK[name])).toMatchFileSnapshot(`fixtures/${name}.setting`);
  });

  it("keeps the words as typed, quotes, backslashes and control characters and all", () => {
    const text = 'Say "hi" \\ to Zoë';
    const macro = readMacro(compile(STOCK.lower_third, { text, subtitle: "bell\u0007" }).setting);
    expect(macro.input("Text", "StyledText")).toBe(text);
    expect(macro.input("Subtitle", "StyledText")).toBe("bell\u0007");
  });

  it("lasts exactly as long as asked, and by default long enough to read twice", () => {
    for (const each of designs) {
      for (const frames of [7 * 25, 12, 1]) {
        const compiled = compile(each, NAME, WIDE, frames);
        const macro = readMacro(compiled.setting);
        expect(compiled.frames).toBe(frames);
        expect(macro.input("Stretcher", "SourceEnd")).toBe(frames);
      }
    }
    // Five words: 2 seconds and 5 thirds of one, plus the slide in and out of three parts.
    expect(compile(STOCK.lower_third).frames).toBe(Math.round((0.7 + 2 + 5 / 3 + 0.45) * 25));
  });

  it("keeps the way in before StretchStart and the way out after StretchEnd, ending on the last frame", () => {
    for (const each of designs.filter((one) => one.exit.seconds > 0)) {
      const compiled = compile(each, NAME, WIDE, 7 * 25);
      const macro = readMacro(compiled.setting);
      const [from, to] = [macro.input("Stretcher", "StretchStart"), macro.input("Stretcher", "StretchEnd")] as [number, number];
      expect([from, to]).toEqual([compiled.still.from, compiled.still.to]);
      expect(from).toBeLessThan(to);
      const moving = Object.entries(macro.tools).flatMap(([name, tool]) => (tool.KeyFrames ? macro.keys(name).map(([frame]) => frame) : []));
      expect(moving.every((frame) => frame <= from || frame >= to)).toBe(true);
      expect(Math.max(...moving)).toBe(7 * 25);
    }
    expect(compile(STOCK.lower_third, NAME, WIDE, 7 * 25).still).toEqual({ from: 18, to: 164 });
  });

  it("shrinks the animations to fit a short title, and leaves them out of a one-frame one", () => {
    const short = compile(STOCK.lower_third, NAME, WIDE, 20);
    expect(short.still.to - short.still.from).toBeGreaterThanOrEqual(7);
    const one = readMacro(compile(STOCK.lower_third, NAME, WIDE, 1).setting);
    expect(Object.values(one.tools).filter((tool) => tool.__kind === "BezierSpline")).toEqual([]);
  });

  it("slides each part up from behind the bottom of its own place, the accent first, and drops it back at the end", () => {
    const macro = readMacro(compile(STOCK.lower_third, NAME, WIDE, 7 * 25).setting);
    for (const part of ["Text", "Subtitle"] as const) {
      const [[, hidden], [, rest], [, still], [end, gone]] = macro.keys(`${part}Y`) as [[number, number], [number, number], [number, number], [number, number]];
      const shows = clipOf(macro, part, WIDE);
      expect(textAt(macro, part, hidden, WIDE).top).toBeGreaterThanOrEqual(shows.bottom);
      expect(textAt(macro, part, rest, WIDE).top).toBeGreaterThan(shows.top);
      expect(textAt(macro, part, rest, WIDE).bottom).toBeLessThan(shows.bottom);
      expect([still, gone, end]).toEqual([rest, hidden, part === "Text" ? 174 : 173]);
    }
    expect(macro.keys("AccentY")[0]![0]).toBeLessThan(macro.keys("TextY")[0]![0]);
    expect(macro.input("TextMerge", "Blend")).toBe(1);
  });

  it("types the name in letter by letter, then the role, without moving them, and fades them out", () => {
    const macro = readMacro(compile(design(STOCK.lower_third, { enter: { motion: "typewriter" }, exit: { motion: "typewriter" } }), NAME, WIDE, 7 * 25).setting);
    const name = macro.input("Text", "End") as [number, number][];
    const role = macro.input("Subtitle", "End") as [number, number][];
    expect(name.map(([, shown]) => shown)).toEqual([0, 1]);
    expect(role[0]![0]).toBeGreaterThanOrEqual(name[1]![0]);
    // The accent draws in 0.6 s first, then the name in the next 0.6 s, at an even pace.
    expect(name).toEqual([[15, 0], [30, 1]]);
    expect(macro.tools.TextShown).toMatchObject({ KeyFrames: { 15: { RH: { 1: 20, 2: 0.33333 } }, 30: { LH: { 1: 25, 2: 0.66667 } } } });
    expect(macro.tools.TextY).toBeUndefined();
    expect(macro.keys("TextBlend").at(-1)).toEqual([175, 0]);
  });

  it("fades every part in and out together", () => {
    const macro = readMacro(compile(design(STOCK.lower_third, { enter: { motion: "fade" }, exit: { motion: "fade" } }), NAME, WIDE, 7 * 25).setting);
    for (const part of ["Accent", "Text", "Subtitle"]) expect(macro.keys(`${part}Blend`)).toEqual([[0, 0], [10, 1], [165, 1], [175, 0]]);
  });

  it("pops in past its size and settles, without fading past full", () => {
    const macro = readMacro(compile(design(STOCK.lower_third, { enter: { motion: "pop" } }), NAME, WIDE, 7 * 25).setting);
    expect(macro.input("TextMove", "Size")).toEqual([[0, 0.8], [5, 1]]);
    expect(macro.tools.TextSize!.KeyFrames![0]!.RH![2]).toBeGreaterThan(1);
    expect(macro.tools.TextBlend!.KeyFrames![0]!.RH![2]).toBeLessThanOrEqual(1);
  });

  it("slides in from the left behind its own left edge, and masks nothing it doesn't slide across", () => {
    const macro = readMacro(compile(design(STOCK.lower_third, { enter: { slide: { from: "left", edge: true } }, exit: { motion: "fade" } }), NAME, WIDE, 7 * 25).setting);
    const [[, hidden], [, rest]] = macro.keys("TextX") as [[number, number], [number, number]];
    expect(hidden).toBeLessThan(rest);
    expect(rest).toBe(0.5);
    // It moves by its own place's width, so it starts just outside the mask.
    const clip = clipOf(macro, "Text", WIDE);
    expect((rest - hidden) * WIDE.width).toBeCloseTo(clip.right - clip.left, 0);
    expect(macro.input("TextClip", "Height")).toBe(4);
    expect(macro.tools.TextY).toBeUndefined();
  });

  it("keeps every line inside the safe area, at either end and on three lines", () => {
    const area = safeArea(VERTICAL);
    for (const position of [0, 1]) {
      for (const [base, content] of [
        [STOCK.lower_third, NAME],
        [STOCK.title, { text: "Your first cut is too long", subtitle: "and a line under it" }],
      ] as const) {
        const macro = readMacro(compile(design(base, { position, enter: { motion: "fade" } }), content, VERTICAL, 60).setting);
        for (const part of ["Text", "Subtitle"] as const) {
          const at = textAt(macro, part, 0.5, VERTICAL);
          expect(at.top).toBeGreaterThanOrEqual(area.top);
          expect(at.bottom).toBeLessThanOrEqual(area.bottom);
          expect((macro.input(part, "Center") as { 1: number })[1] * VERTICAL.width).toBeGreaterThanOrEqual(area.left);
        }
      }
    }
    expect(compile(STOCK.title, { text: "Your first cut is too long" }, VERTICAL).lines).toEqual(["YOUR FIRST", "CUT IS TOO", "LONG"]);
  });

  it("sets the design's look on the tools", () => {
    const macro = readMacro(compile(design(STOCK.lower_third, { font: "Poppins", color: "#FF000080", box: "#000000", accent: "none" })).setting);
    for (const [input, value] of Object.entries({ Font: "Poppins", Style: "Bold", HorizontalLeftCenterRight: -1, Red1: 1, Green1: 0, Alpha1: 0.502, Enabled2: 0, Enabled4: 1 })) {
      expect(macro.input("Text", input), input).toBe(value);
    }
    expect(macro.input("Accent", "TopLeftAlpha")).toBe(0);
    const card = readMacro(compile(design(STOCK.title, { accent: "#FFD400" }), { text: "Day one" }).setting);
    expect(card.input("Text", "StyledText")).toBe("DAY ONE");
    expect(card.input("Text", "HorizontalLeftCenterRight")).toBe(0);
    expect(card.input("Subtitle", "StyledText")).toBe("");
    expect(card.input("Accent", "TopLeftAlpha")).toBe(1);
  });

  it("says when the text doesn't fit", () => {
    expect(() => compile(STOCK.title, { text: "A title far too long to fit on three lines at this size at all" }, VERTICAL)).toThrow(
      "The text doesn't fit on 3 lines at this size. Shorten it, or save a design with a smaller size.",
    );
  });
});

describe.skipIf(!hasLuajit)("compiled captions", () => {
  /** Words said one after another from `at` seconds, each 0.4 s with 0.1 s between. */
  const said = (text: string, at = 2): Word[] => text.split(" ").map((word, i) => ({ text: word, start: at + 0.5 * i, end: at + 0.5 * i + 0.4 }));
  const caption = (lines: Word[][]) => ({ start: lines[0]![0]!.start, end: lines.at(-1)!.at(-1)!.end + 0.3, lines });

  const designs = [
    ...Object.values<TextDesign>(STOCK).filter((one): one is CaptionDesign => one.kind === "caption"),
    design(STOCK.clean, { reveal: true, highlight: "#FF0000", enter: { slide: { from: "below", edge: true }, fade: true, seconds: 0.3 }, exit: { motion: "fade" } }),
    design(STOCK.pop, { reveal: true, exit: { scale: 0, seconds: 0.2 } }),
  ];

  it("reads as a Fusion macro in which every connection, published input and value has its tool, and every key is in the caption", () => {
    for (const each of designs) {
      for (const frame of [WIDE, VERTICAL]) expectWhole(compileCaption(each, caption([said("one two three"), said("four five", 3.5)]), frame));
    }
  });

  it("starts at the frame of the caption's first word and lasts until its end", () => {
    const compiled = compileCaption(STOCK.highlight, caption([said("Hello Ferret.", 3.6)]), WIDE);
    // From 3.6 s to 0.3 s after "Ferret." ends at 4.5 s, at 25 fps.
    expect([compiled.start, compiled.frames]).toEqual([90, 30]);
    expect(readMacro(compiled.setting).input("Stretcher", "SourceEnd")).toBe(30);
  });

  it("gives both layers one text, which the Inspector edits", () => {
    const macro = readMacro(compileCaption(STOCK.highlight, caption([said("Hello Ferret.")]), WIDE).setting);
    expect(macro.tools.CaptionText).toMatchObject({ __kind: "PublishText", Inputs: { Value: { Value: "HELLO FERRET." } } });
    for (const layer of ["Base", "Highlight"]) expect(macro.tools[layer]!.Inputs!.StyledText).toMatchObject({ SourceOp: "CaptionText", Source: "Value" });
    expect(Object.values(macro.group.Inputs)).toContainEqual(expect.objectContaining({ SourceOp: "CaptionText", Source: "Value", Name: "Text" }));
    // The word being said keeps the words' place and size, over their outline.
    expect(macro.tools.Highlight!.Inputs!.Size).toMatchObject({ Expression: "Base.Size" });
    expect(macro.input("Highlight", "Center")).toEqual(macro.input("Base", "Center"));
    expect([macro.input("Highlight", "Enabled2"), macro.input("Highlight", "Enabled3"), macro.input("Highlight", "Enabled4")]).toEqual([0, 0, 0]);
  });

  it("shows the word being said in the highlight color, from the frame it is said, line breaks counted", () => {
    // "HELLO FERRET.\nAND WELCOME." is 26 characters: the words are 0-5, 6-13, 14-17 and 18-26.
    const macro = readMacro(compileCaption(STOCK.highlight, caption([said("Hello Ferret."), said("And welcome.", 3)]), WIDE).setting);
    expect(macro.input("Highlight", "Red1")).toBe(1);
    const share = (chars: number) => Number((chars / 26).toFixed(5));
    // Said at 2, 2.5, 3 and 3.5 s: frames 0, 13, 25 and 38 of the caption.
    expect(macro.input("Highlight", "Start")).toEqual([[0, 0], [12, 0], [13, share(6)], [24, share(6)], [25, share(14)], [37, share(14)], [38, share(18)]]);
    expect(macro.input("Highlight", "End")).toEqual([[0, share(5)], [12, share(5)], [13, share(13)], [24, share(13)], [25, share(17)], [37, share(17)], [38, 1]]);
    // Without reveal, every word shows from the start.
    expect(macro.input("Base", "End")).toBe(1);
  });

  it("shows each word from when it is said, when the design reveals them", () => {
    const macro = readMacro(compileCaption(design(STOCK.clean, { reveal: true }), caption([said("one two")]), WIDE).setting);
    expect(macro.input("Base", "End")).toEqual([[0, 0.42857], [12, 0.42857], [13, 1]]);
    expect(macro.tools.Highlight).toBeUndefined();
  });

  it("pops in past its size and settles", () => {
    const macro = readMacro(compileCaption(STOCK.pop, caption([said("one two three")]), WIDE).setting);
    expect(macro.input("CaptionMove", "Size")).toEqual([[0, 0.8], [5, 1]]);
    expect(macro.tools.CaptionSize!.KeyFrames![0]!.RH![2]).toBeGreaterThan(1);
  });

  it("keeps every line inside the safe area, at either end, and says how much fits on a line", () => {
    const area = safeArea(VERTICAL);
    for (const position of [0, 1]) {
      for (const base of [STOCK.clean, STOCK.boxed, STOCK.pop]) {
        const macro = readMacro(compileCaption(design(base, { position }), caption([said("one two"), said("three four", 3)]), VERTICAL).setting);
        const center = macro.input("Base", "Center") as { 2: number };
        const half = Number(macro.input("Base", "Size")) * VERTICAL.width;
        expect((1 - center[2]) * VERTICAL.height - half).toBeGreaterThanOrEqual(area.top);
        expect((1 - center[2]) * VERTICAL.height + half).toBeLessThanOrEqual(area.bottom);
      }
    }
    expect(captionLimits(STOCK.clean, VERTICAL)).toEqual({ words: 10, lines: 2, chars: 20 });
    expect(captionLimits(STOCK.highlight, VERTICAL)).toEqual({ words: 4, lines: 1, chars: 12 });
    expect(captionLimits(STOCK.pop, WIDE)).toEqual({ words: 3, lines: 1, chars: 22 });
  });
});
