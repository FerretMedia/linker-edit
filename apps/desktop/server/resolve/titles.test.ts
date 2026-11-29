import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANIMATION_NAMES,
  fusionTitlesDir,
  installTitleTemplates,
  safeArea,
  TEMPLATES,
  TITLE_STYLE_NAMES,
  titlePlan,
  titleStyle,
  titleTemplate,
  type Frame,
  type TitlePlan,
} from "./titles.ts";

const WIDE = { width: 1920, height: 1080, fps: 25 };
const VERTICAL = { width: 1080, height: 1920, fps: 30 };
const NAME = { text: "Maya Jensen", subtitle: "Founder, Northwind Studio" };
const lowerThird = (animation: string, frames?: number) => titlePlan(NAME, "lower_third", titleStyle("lower_third"), animation, WIDE, frames);
const keys = (plan: TitlePlan, spline: string) => plan.splines[spline]!.keys;

/** Where a text part is at a moment of its Y spline, in pixels from the top: its middle, and its lines' top and bottom. */
function textAt(plan: TitlePlan, part: "Text" | "Subtitle", y: number, frame: Frame) {
  const middle = (1 - y) * frame.height;
  const lines = plan.inputs[part]!.StyledText!.toString().split("\n").length;
  const half = (lines * Number(plan.inputs[part]!.Size) * frame.width) / 2;
  return { middle, top: middle - half, bottom: middle + half };
}

/** The band a part's clip shows, in pixels from the top. */
function band(plan: TitlePlan, part: string, frame: Frame) {
  const middle = (1 - Number(plan.inputs[`${part}ClipPosition`]!.Y)) * frame.height;
  const half = (Number(plan.inputs[`${part}Clip`]!.Height) * frame.width) / 2;
  return { top: middle - half, bottom: middle + half };
}

const hasLuajit = spawnSync("luajit", ["-v"]).status === 0;

// Reads a .setting file the way Fusion does, as a Lua table, and lists its group's tools, the inputs each one sets, the
// tools those inputs come from, and what the Inspector and the output show.
const READ_SETTING = String.raw`
setmetatable(_G, { __index = function(_, kind) return function(t) t.__kind = kind; return t end end })
ordered = function() return function(t) return t end end
local setting = assert(loadstring("return " .. io.read("*a")))()
print("active " .. setting.ActiveTool)
local group = setting.Tools[setting.ActiveTool]
for name, tool in pairs(group.Tools) do
  print("tool " .. name .. " " .. tool.__kind)
  for input, value in pairs(tool.Inputs or {}) do
    print("input " .. name .. " " .. input)
    if value.SourceOp then print("wire " .. name .. " " .. input .. " " .. value.SourceOp) end
  end
end
for _, input in pairs(group.Inputs) do print("published " .. input.SourceOp .. " " .. input.Source) end
print("output " .. group.Outputs.MainOutput1.SourceOp .. " " .. group.Outputs.MainOutput1.Source)
`;

function readSetting(text: string) {
  const run = spawnSync("luajit", ["-e", READ_SETTING], { input: text, encoding: "utf8" });
  expect(run.stderr).toBe("");
  const lines = run.stdout.trim().split("\n").map((line) => line.split(" "));
  const rows = (kind: string) => lines.filter((line) => line[0] === kind).map((line) => line.slice(1));
  return {
    active: rows("active")[0]![0],
    tools: new Map(rows("tool").map(([name, kind]) => [name!, kind!])),
    inputs: new Set(rows("input").map(([tool, input]) => `${tool}.${input}`)),
    wires: rows("wire").map(([tool, input, from]) => ({ tool: `${tool}.${input}`, from: from! })),
    published: rows("published").map(([tool, input]) => `${tool}.${input}`),
    output: rows("output")[0]!.join("."),
  };
}

describe("title templates", () => {
  it.each(TITLE_STYLE_NAMES)("writes the %s template as its golden file", async (name) => {
    await expect(titleTemplate(name)).toMatchFileSnapshot(`fixtures/${TEMPLATES[name].name}.setting`);
  });

  it.skipIf(!hasLuajit)("reads as Fusion settings in which every connection, every published input and every value a plan sets has its tool", () => {
    for (const name of TITLE_STYLE_NAMES) {
      const setting = readSetting(titleTemplate(name));
      expect(setting.active).toBe(TEMPLATES[name].id);
      expect(setting.output).toBe("Stretcher.Result");
      expect(setting.tools.get("Stretcher")).toBe("KeyStretcher");
      expect(setting.tools.get("Text")).toBe("TextPlus");
      for (const { tool, from } of setting.wires) expect(setting.tools.has(from), `${tool} comes from ${from}`).toBe(true);
      for (const input of setting.published) expect(setting.inputs.has(input), input).toBe(true);
      expect(setting.published).toContain("Text.StyledText");
      for (const animation of ANIMATION_NAMES) {
        for (const frame of [WIDE, VERTICAL]) {
          const plan = titlePlan({ text: "A name", subtitle: "A role" }, name, titleStyle(name, { box: "#000000B3" }), animation, frame, 90);
          for (const [tool, values] of Object.entries(plan.inputs)) {
            for (const input of Object.keys(values)) expect(setting.inputs.has(`${tool}.${input}`), `${tool}.${input}`).toBe(true);
          }
          for (const spline of Object.keys(plan.splines)) expect(setting.tools.get(spline), spline).toBe("BezierSpline");
        }
      }
    }
  });

  it("installs both into a folder once, and again where one differs", () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-titles-")), "Titles");
    expect(installTitleTemplates(dir)).toEqual(["Linker Lower Third", "Linker Title Card"]);
    expect(fs.readFileSync(path.join(dir, "Linker Title Card.setting"), "utf8")).toBe(titleTemplate("title"));
    expect(installTitleTemplates(dir)).toEqual([]);
    fs.writeFileSync(path.join(dir, "Linker Lower Third.setting"), "{}");
    expect(installTitleTemplates(dir)).toEqual(["Linker Lower Third"]);
    expect(fs.readdirSync(dir).sort()).toEqual(["Linker Lower Third.setting", "Linker Title Card.setting"]);
  });

  it("finds Resolve's titles folder on each system", () => {
    expect(fusionTitlesDir("win32", { APPDATA: "C:\\Users\\Ann\\AppData\\Roaming" }, "C:\\Users\\Ann")).toBe(
      "C:\\Users\\Ann\\AppData\\Roaming\\Blackmagic Design\\DaVinci Resolve\\Support\\Fusion\\Templates\\Edit\\Titles",
    );
    expect(fusionTitlesDir("darwin", {}, "/Users/ann")).toBe("/Users/ann/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles");
    expect(fusionTitlesDir("linux", {}, "/home/ann")).toBe("/home/ann/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles");
  });
});

describe("title plans", () => {
  it("lasts exactly as long as asked, and by default long enough to read twice", () => {
    for (const animation of ANIMATION_NAMES) {
      for (const frames of [7 * 25, 12, 1]) {
        const plan = lowerThird(animation, frames);
        expect(plan.frames).toBe(frames);
        expect(plan.inputs.Stretcher!.SourceEnd).toBe(frames);
        for (const { keys } of Object.values(plan.splines)) {
          for (const [frame] of keys) expect(frame >= 0 && frame <= frames).toBe(true);
        }
      }
    }
    // Five words: 2 seconds and 5 thirds of one, plus the slide in and out.
    expect(lowerThird("slide").frames).toBe(Math.round((0.7 + 2 + 5 / 3 + 0.45) * 25));
  });

  it("keeps the way in before StretchStart and the way out after StretchEnd, ending on the last frame", () => {
    for (const animation of ANIMATION_NAMES) {
      const plan = lowerThird(animation, 7 * 25);
      const { StretchStart, StretchEnd } = plan.inputs.Stretcher as { StretchStart: number; StretchEnd: number };
      expect([StretchStart, StretchEnd]).toEqual([plan.still.from, plan.still.to]);
      expect(StretchStart).toBeLessThan(StretchEnd);
      const moving = Object.values(plan.splines).flatMap((spline) => spline.keys.map(([frame]) => frame));
      expect(moving.every((frame) => frame <= StretchStart || frame >= StretchEnd)).toBe(true);
      expect(Math.max(...moving)).toBe(7 * 25);
    }
    expect(lowerThird("slide", 7 * 25).still).toEqual({ from: 18, to: 164 });
  });

  it("shrinks the animations to fit a short title, and leaves them out of a one-frame one", () => {
    const short = lowerThird("slide", 20);
    expect(short.still.to - short.still.from).toBeGreaterThanOrEqual(7);
    const one = lowerThird("slide", 1);
    expect(Object.values(one.splines).every((spline) => spline.keys.length === 1)).toBe(true);
  });

  it("slides each part up from behind the bottom of its band, the accent first, and drops it back at the end", () => {
    const plan = lowerThird("slide", 7 * 25);
    for (const part of ["Text", "Subtitle"] as const) {
      const [[, hidden], [, rest], [, still], [end, gone]] = keys(plan, `${part}Y`) as [[number, number], [number, number], [number, number], [number, number]];
      const shows = band(plan, part, WIDE);
      expect(textAt(plan, part, hidden, WIDE).top).toBeGreaterThanOrEqual(shows.bottom);
      expect(textAt(plan, part, rest, WIDE).top).toBeGreaterThan(shows.top);
      expect(textAt(plan, part, rest, WIDE).bottom).toBeLessThan(shows.bottom);
      expect([still, gone, end]).toEqual([rest, hidden, part === "Text" ? 174 : 173]);
    }
    expect(keys(plan, "AccentY")[0]![0]).toBeLessThan(keys(plan, "TextY")[0]![0]);
    expect(keys(plan, "TextOpacity")).toEqual([[0, 1]]);
  });

  it("types the name letter by letter at an even pace, then the role, without moving them, and fades them out", () => {
    const plan = lowerThird("typewriter", 7 * 25);
    const name = keys(plan, "TextShown");
    const role = keys(plan, "SubtitleShown");
    expect(plan.splines.TextShown!.linear).toBe(true);
    expect(name.map(([, shown]) => shown)).toEqual([0, 1]);
    expect(role[0]![0]).toBeGreaterThanOrEqual(name[1]![0]);
    // The accent draws in 0.15 s first, then a letter every 45 ms: "Maya Jensen" is 11.
    expect(name).toEqual([[Math.round(0.15 * 25), 0], [Math.round((0.15 + 11 * 0.045) * 25), 1]]);
    expect(keys(plan, "TextY")).toHaveLength(1);
    expect(keys(plan, "TextOpacity").at(-1)).toEqual([175, 0]);
  });

  it("fades every part in and out together", () => {
    const plan = lowerThird("fade", 7 * 25);
    for (const part of ["Accent", "Text", "Subtitle"]) expect(keys(plan, `${part}Opacity`)).toEqual([[0, 0], [10, 1], [165, 1], [175, 0]]);
  });

  it("keeps every line inside the safe area, at either end and on three lines", () => {
    const area = safeArea(VERTICAL);
    for (const position of [0, 1]) {
      for (const [name, text] of [
        ["lower_third", NAME],
        ["title", { text: "Your first cut is too long", subtitle: "and a line under it" }],
      ] as const) {
        const plan = titlePlan(text, name, titleStyle(name, { position }), "fade", VERTICAL, 60);
        for (const part of ["Text", "Subtitle"] as const) {
          const at = textAt(plan, part, keys(plan, `${part}Y`)[0]![1], VERTICAL);
          expect(at.top).toBeGreaterThanOrEqual(area.top);
          expect(at.bottom).toBeLessThanOrEqual(area.bottom);
          expect(Number(plan.inputs[`${part}Position`]!.X) * VERTICAL.width).toBeGreaterThanOrEqual(area.left);
        }
      }
    }
    expect(titlePlan({ text: "Your first cut is too long" }, "title", titleStyle("title"), "fade", VERTICAL).lines).toEqual(["YOUR FIRST", "CUT IS TOO", "LONG"]);
  });

  it("sets the brand's look on the template's tools", () => {
    const plan = titlePlan(NAME, "lower_third", titleStyle("lower_third", { font: "Poppins", color: "#FF000080", box: "#000000", accent: "none" }), "fade", WIDE);
    expect(plan.template).toBe("Linker Lower Third");
    expect(plan.inputs.Text).toMatchObject({ Font: "Poppins", Style: "Bold", HorizontalLeftCenterRight: -1, Red1: 1, Green1: 0, Alpha1: 0.502, Enabled2: 0, Enabled4: 1 });
    expect(plan.inputs.Accent!.TopLeftAlpha).toBe(0);
    const card = titlePlan({ text: "Day one" }, "title", titleStyle("title", { accent: "#FFD400" }), "slide", WIDE);
    expect(card.lines).toEqual(["DAY ONE"]);
    expect(card.inputs.Text).toMatchObject({ StyledText: "DAY ONE", HorizontalLeftCenterRight: 0 });
    expect(card.inputs.Subtitle!.StyledText).toBe("");
    expect(card.inputs.Accent!.TopLeftAlpha).toBe(1);
  });

  it("says when the text doesn't fit, and which animations and styles there are", () => {
    expect(() => titlePlan({ text: "A title far too long to fit on three lines at this size at all" }, "title", titleStyle("title"), "slide", VERTICAL)).toThrow(
      "The text doesn't fit on 3 lines at this size. Shorten it, or make it smaller with overrides.",
    );
    expect(() => lowerThird("bounce")).toThrow('There is no animation "bounce". The animations are slide, fade, typewriter.');
    expect(() => titleStyle("toString")).toThrow('There is no title style "toString". The styles are lower_third, title.');
    expect(() => titleStyle("title", { align: "right", subtitle_size: 1, accent: "blue" })).toThrow(
      "align isn't a style field; they are font, bold, size, uppercase, color, outline, outline_color, shadow, box, accent, position, subtitle_font, subtitle_size, subtitle_color. subtitle_size is a number from 0.02 to 0.25. accent is a color like",
    );
    expect(titleStyle("lower_third", { accent: "none", font: "Poppins" })).toMatchObject({ accent: null, font: "Poppins" });
  });
});
