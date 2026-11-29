// Animated titles as Resolve's own Fusion titles: Linker-Edit's two templates, "Linker Lower Third" and "Linker Title
// Card", and the plan that fills one in. A plan holds values for the template's tools and the keyframes of its
// animation; scripts/animated_title.py sets them on a title inserted from the template. The template files are written
// from a plan too, so the two can't disagree about a tool's name.
//
// Each part of a title (the accent, the text, the subtitle) has its own Merge, so it fades on its own, and three
// splines: <Part>Y moves it, <Part>Opacity fades it, <Part>Shown types it in (Text+ Write On) or draws the accent.
// A KeyStretcher before the output keeps the way in at the start and the way out at the end when the title's length
// changes in Resolve: the keyframes between StretchStart and StretchEnd stretch, those outside keep their distance from
// the start and from the end.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface Frame {
  width: number;
  height: number;
  fps: number;
}

export interface TitleStyle {
  /** A font family installed on this computer. Resolve brings Open Sans. */
  font: string;
  bold: boolean;
  /** The text's size as a share of the frame's shorter side. */
  size: number;
  uppercase: boolean;
  /** Colors are "#RRGGBB", or "#RRGGBBAA" with an opacity. */
  color: string;
  /** The outline's width as a share of size, 0 for none; with a box, the box's margin around the text. */
  outline: number;
  outline_color: string;
  shadow: boolean;
  /** A box behind each line, in this color, instead of the outline; null for none. */
  box: string | null;
  /** A bar beside a lower third, or a line under a title card, in this color; null for none. */
  accent: string | null;
  /** Where the title sits in the part of the frame that is safe for text: 0 at its top, 1 at its bottom. */
  position: number;
  /** The smaller line under the text: a lower third's role. */
  subtitle_font: string;
  subtitle_size: number;
  subtitle_color: string;
}

export const TITLE_STYLES = {
  lower_third: {
    font: "Open Sans",
    bold: true,
    size: 0.06,
    uppercase: false,
    color: "#FFFFFF",
    outline: 0.03,
    outline_color: "#000000",
    shadow: true,
    box: null,
    accent: "#FFD400",
    position: 0.85,
    subtitle_font: "Open Sans",
    subtitle_size: 0.038,
    subtitle_color: "#FFFFFF",
  },
  title: {
    font: "Open Sans",
    bold: true,
    size: 0.09,
    uppercase: true,
    color: "#FFFFFF",
    outline: 0.04,
    outline_color: "#000000",
    shadow: true,
    box: null,
    accent: null,
    position: 0.5,
    subtitle_font: "Open Sans",
    subtitle_size: 0.04,
    subtitle_color: "#FFFFFF",
  },
} satisfies Record<string, TitleStyle>;

export type TitleStyleName = keyof typeof TITLE_STYLES;

export const TITLE_STYLE_NAMES = Object.keys(TITLE_STYLES) as TitleStyleName[];

/** Each style's template: its name in Resolve, its tool id, where its text sits, and the Inspector's names for its texts. */
export const TEMPLATES: Record<TitleStyleName, { name: string; id: string; align: "left" | "center"; labels: [string, string] }> = {
  lower_third: { name: "Linker Lower Third", id: "LinkerLowerThird", align: "left", labels: ["Name", "Role"] },
  title: { name: "Linker Title Card", id: "LinkerTitleCard", align: "center", labels: ["Title", "Subtitle"] },
};

const COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

interface Field<T> {
  schema: { type: string; description: string };
  /** The value, or why it isn't one. */
  parse: (value: unknown) => T | { error: string };
}

const number = (min: number, max: number, description: string): Field<number> => ({
  schema: { type: "number", description: `${description} ${min} to ${max}.` },
  parse: (value) => (typeof value === "number" && value >= min && value <= max ? value : { error: `is a number from ${min} to ${max}` }),
});

const flag = (description: string): Field<boolean> => ({
  schema: { type: "boolean", description },
  parse: (value) => (typeof value === "boolean" ? value : { error: "is true or false" }),
});

const color = (description: string): Field<string> => ({
  schema: { type: "string", description: `${description} "#RRGGBB", or "#RRGGBBAA" with an opacity.` },
  parse: (value) => (typeof value === "string" && COLOR.test(value) ? value.toUpperCase() : { error: 'is a color like "#FFD400"' }),
});

const colorOrNone = (description: string): Field<string | null> => ({
  schema: { type: "string", description: `${description} "#RRGGBB" or "#RRGGBBAA", or "none".` },
  parse: (value) => (value === null || value === "none" ? null : color("").parse(value)),
});

const font = (description: string): Field<string> => ({
  schema: { type: "string", description: `${description} It must be installed on this computer; Resolve brings Open Sans.` },
  parse: (value) => (typeof value === "string" && value.trim() && value.length <= 100 ? value.trim() : { error: "is a font family's name" }),
});

const FIELDS: { [K in keyof TitleStyle]: Field<TitleStyle[K]> } = {
  font: font("Font family."),
  bold: flag("Bold."),
  size: number(0.02, 0.25, "Font size as a share of the frame's shorter side;"),
  uppercase: flag("All capitals."),
  color: color("Text color:"),
  outline: number(0, 0.5, "Outline width as a share of size, 0 for none; with a box, the box's margin around the text;"),
  outline_color: color("Outline color:"),
  shadow: flag("A shadow under the text."),
  box: colorOrNone("A box behind each line instead of an outline:"),
  accent: colorOrNone("A bar beside a lower third, or a line under a title card:"),
  position: number(0, 1, "Where in the part of the frame that is safe for text: 0 its top, 1 its bottom;"),
  subtitle_font: font("The subtitle's font family."),
  subtitle_size: number(0.02, 0.25, "The subtitle's font size as a share of the frame's shorter side;"),
  subtitle_color: color("The subtitle's color:"),
};

/** The schema of add_animated_title's changes to a style. */
export const TITLE_CHANGES_SCHEMA = {
  type: "object",
  description: "What the brand's rules change in the style. Every field can be changed.",
  properties: Object.fromEntries(Object.entries<Field<unknown>>(FIELDS).map(([key, field]) => [key, field.schema])),
  additionalProperties: false,
};

/** A named style with a brand's changes on top, checked field by field. Throws a message for the agent when one is wrong. */
export function titleStyle(name: string, changes: unknown = {}): TitleStyle {
  if (!Object.hasOwn(TITLE_STYLES, name)) throw new Error(`There is no title style "${name}". The styles are ${TITLE_STYLE_NAMES.join(", ")}.`);
  const style: Record<string, unknown> = { ...TITLE_STYLES[name as TitleStyleName] };
  if (changes === undefined || changes === null) return style as unknown as TitleStyle;
  if (typeof changes !== "object" || Array.isArray(changes)) throw new Error("overrides is an object of style fields to change.");
  const problems: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const field = Object.hasOwn(FIELDS, key) ? (FIELDS as Record<string, Field<unknown>>)[key]! : undefined;
    if (!field) {
      problems.push(`${key} isn't a style field; they are ${Object.keys(FIELDS).join(", ")}`);
      continue;
    }
    const parsed = field.parse(value);
    if (parsed && typeof parsed === "object" && "error" in parsed) problems.push(`${key} ${parsed.error}`);
    else style[key] = parsed;
  }
  if (problems.length) throw new Error(`${problems.join(". ")}.`);
  return style as unknown as TitleStyle;
}

/** The part of the frame text keeps to: on a phone, the bottom fifth, the top tenth and the right edge are under buttons. */
export function safeArea({ width, height }: Frame) {
  return height > width
    ? { left: 0.14 * width, right: 0.86 * width, top: 0.1 * height, bottom: 0.8 * height }
    : { left: 0.05 * width, right: 0.95 * width, top: 0.05 * height, bottom: 0.95 * height };
}

// The average width of a character, spaces included, as a share of the font size: a little over Open Sans Bold's, so
// lines break before they leave the safe area.
const CHAR_WIDTH = { lower: 0.54, upper: 0.64 };

// Most lines for the text and for the subtitle.
const MAX_LINES = { text: 3, subtitle: 2 };

/** Words on as few lines of `chars` characters as they fit; two lines break where the longer one is shortest. */
function breakLines(words: string[], lines: number, chars: number): string[] | null {
  const length = (part: string[]) => part.join(" ").length;
  const greedy: string[][] = [];
  for (const word of words) {
    const line = greedy.at(-1);
    if (line && length([...line, word]) <= chars) line.push(word);
    else greedy.push([word]);
  }
  if (greedy.length > lines) return null;
  let best = greedy;
  if (greedy.length === 2) {
    for (let at = 1; at < words.length; at += 1) {
      const top = words.slice(0, at);
      const bottom = words.slice(at);
      const longest = Math.max(length(top), length(bottom));
      if (longest > chars) continue;
      const bestLongest = Math.max(length(best[0]!), length(best[1]!));
      if (longest < bestLongest || (longest === bestLongest && length(top) < length(best[0]!))) best = [top, bottom];
    }
  }
  return best.map((line) => line.join(" "));
}

type PartName = "Accent" | "Text" | "Subtitle";
const PARTS: PartName[] = ["Accent", "Text", "Subtitle"];
type Channel = "Y" | "Opacity" | "Shown";

/** Where a part of a title rests, in pixels from the top left, and the band of the frame a slide shows it in. */
interface Part {
  /** A text's left edge or middle, or the accent's middle. */
  x: number;
  /** The middle of its lines, or of the accent. */
  y: number;
  /** The band, top to bottom. */
  top: number;
  bottom: number;
  /** How far Shown goes: 1 for Text+ Write On, the accent's length in Fusion's units. */
  full: number;
  letters: number;
  /** Shows something: text, or an accent with a color. */
  present: boolean;
}

interface Timing {
  /** Seconds from the motion's start. */
  delay: number;
  seconds: number;
}

interface Motion {
  /** When each part starts to move, and for how long, from how many letters each one has. */
  timing: (letters: number[]) => Timing[];
  /** What changes: the way in goes from hidden to in place, the way out back. */
  channel: Channel;
}

const together =
  (seconds: number, stagger = 0) =>
  (letters: number[]): Timing[] =>
    letters.map((_, i) => ({ delay: i * stagger, seconds }));

// A letter every 45 ms: someone typing fast.
const LETTER = 0.045;

const typed = (letters: number[]): Timing[] => {
  let at = 0;
  return letters.map((count) => {
    const timing = { delay: at, seconds: Math.max(0.15, count * LETTER) };
    at += timing.seconds;
    return timing;
  });
};

export const ANIMATIONS = {
  slide: { enter: { timing: together(0.5, 0.1), channel: "Y" }, exit: { timing: together(0.35, 0.05), channel: "Y" } },
  fade: { enter: { timing: together(0.4), channel: "Opacity" }, exit: { timing: together(0.4), channel: "Opacity" } },
  typewriter: { enter: { timing: typed, channel: "Shown" }, exit: { timing: together(0.3), channel: "Opacity" } },
} satisfies Record<string, { enter: Motion; exit: Motion }>;

type AnimationName = keyof typeof ANIMATIONS;

export const ANIMATION_NAMES = Object.keys(ANIMATIONS) as AnimationName[];

export interface TitlePlan {
  /** The template's name in Resolve. */
  template: string;
  /** How many frames it lasts. */
  frames: number;
  /** What to set, by tool and input. */
  inputs: Record<string, Record<string, number | string>>;
  /** Each spline's keyframes as [frame, value]; a linear one moves at an even pace, the others ease. */
  splines: Record<string, { keys: [number, number][]; linear: boolean }>;
  /** The frames, from its first, in which it stands still: in place after the way in, until the way out. */
  still: { from: number; to: number };
  /** Its lines of text, as they are broken. */
  lines: string[];
}

const round = (value: number, places = 5) => Number(value.toFixed(places));

/** "#RRGGBBAA" as four inputs from 0 to 1, named as Text+ (Red1…) or a Background (TopLeftRed…) names them. */
function colorInputs(hex: string, name: (channel: string) => string) {
  const at = (index: number) => round(Number.parseInt(hex.slice(index, index + 2), 16) / 255, 4);
  return { [name("Red")]: at(1), [name("Green")]: at(3), [name("Blue")]: at(5), [name("Alpha")]: hex.length === 9 ? at(7) : 1 };
}

/**
 * A title as a plan for its template, `frames` long; by default long enough to read it twice. Throws a message for the
 * agent when the text doesn't fit.
 */
export function titlePlan(title: { text: string; subtitle?: string }, styleName: TitleStyleName, style: TitleStyle, animation: string, frame: Frame, frames?: number): TitlePlan {
  if (!Object.hasOwn(ANIMATIONS, animation)) throw new Error(`There is no animation "${animation}". The animations are ${ANIMATION_NAMES.join(", ")}.`);
  const { enter, exit }: { enter: Motion; exit: Motion } = ANIMATIONS[animation as AnimationName];
  const template = TEMPLATES[styleName];
  const left = template.align === "left";

  // Fusion measures from the bottom left, positions as shares of the width and the height, sizes as shares of the width.
  const fx = (x: number) => round(x / frame.width);
  const fy = (y: number) => round(1 - y / frame.height);
  const fs = (size: number) => round(size / frame.width);

  // The layout, in pixels from the top left.
  const area = safeArea(frame);
  const short = Math.min(frame.width, frame.height);
  const font = { text: Math.round(style.size * short), subtitle: Math.round(style.subtitle_size * short) };
  const outline = (size: number) => (style.box ? 0 : style.outline * size);
  const step = (size: number) => (style.box ? size + 2 * style.outline * size : size);
  const bar = { width: Math.max(2, Math.round(0.12 * font.text)), gap: Math.round(0.4 * font.text) };
  const x0 = left && style.accent ? area.left + bar.width + bar.gap : area.left;
  const x = left ? x0 : (area.left + area.right) / 2;
  const chars = (size: number) =>
    Math.max(1, Math.floor((area.right - x0 - 2 * outline(size)) / (size * (style.uppercase ? CHAR_WIDTH.upper : CHAR_WIDTH.lower))));
  const lines = { text: [] as string[], subtitle: [] as string[] };
  for (const key of ["text", "subtitle"] as const) {
    const words = (title[key] ?? "").split(/\s+/).filter(Boolean).map((word) => (style.uppercase ? word.toUpperCase() : word));
    if (words.length === 0) continue;
    const broken = breakLines(words, MAX_LINES[key], chars(font[key]));
    if (!broken) throw new Error(`The ${key} doesn't fit on ${MAX_LINES[key]} lines at this size. Shorten it, or make it smaller with overrides.`);
    lines[key] = broken;
  }

  const textHeight = lines.text.length * step(font.text);
  const gap = Math.round(0.15 * font.text);
  const subtitleHeight = lines.subtitle.length * step(font.subtitle);
  const block = textHeight + (lines.subtitle.length ? gap + subtitleHeight : 0);
  const underline = { gap: Math.round(0.35 * font.text), width: Math.round(1.2 * font.text), height: Math.max(2, Math.round(0.08 * font.text)) };
  const total = block + (!left && style.accent ? underline.gap + underline.height : 0);
  const pad = outline(font.text);
  const top = area.top + pad + style.position * Math.max(0, area.bottom - area.top - total - 2 * pad);

  // A text's band reaches past its lines for descenders, the outline and the shadow.
  const band = (y: number, height: number, size: number) => ({ top: y - height / 2 - 0.3 * size - outline(size), bottom: y + height / 2 + 0.3 * size + outline(size) });
  const textY = top + textHeight / 2;
  // Without a subtitle, its part waits where one line of it would go, should the user type one in Resolve.
  const subtitleY = top + textHeight + gap + (lines.subtitle.length ? subtitleHeight : step(font.subtitle)) / 2;
  const accent = left
    ? { x: area.left + bar.width / 2, y: top + block / 2, width: bar.width, height: block }
    : { x, y: top + block + underline.gap + underline.height / 2, width: underline.width, height: underline.height };
  const parts: Record<PartName, Part> = {
    Accent: { x: accent.x, y: accent.y, top: accent.y - accent.height / 2, bottom: accent.y + accent.height / 2, full: fs(left ? accent.height : accent.width), letters: 0, present: style.accent !== null },
    Text: { x, y: textY, ...band(textY, textHeight, font.text), full: 1, letters: lines.text.join("").length, present: true },
    Subtitle: { x, y: subtitleY, ...band(subtitleY, subtitleHeight || step(font.subtitle), font.subtitle), full: 1, letters: lines.subtitle.join("").length, present: lines.subtitle.length > 0 },
  };

  // Timing: the parts that show, in the order they come in; the way out goes the other way round. The others move
  // with the text.
  const order = (left ? PARTS : (["Text", "Subtitle", "Accent"] as PartName[])).filter((name) => parts[name].present);
  const letters = order.map((name) => parts[name].letters);
  const timings = { enter: enter.timing(letters), exit: exit.timing(letters.toReversed()).toReversed() };
  const timing = (name: PartName) => {
    const index = order.includes(name) ? order.indexOf(name) : order.indexOf("Text");
    return { enter: timings.enter[index]!, exit: timings.exit[index]! };
  };
  const span = (list: Timing[]) => Math.max(...list.map((item) => item.delay + item.seconds));
  const words = `${title.text} ${title.subtitle ?? ""}`.split(/\s+/).filter(Boolean).length;
  const length = frames ?? Math.round((span(timings.enter) + 2 + words / 3 + span(timings.exit)) * frame.fps);
  const seconds = length / frame.fps;
  // The animations take at most 60% of a short title between them.
  const scale = Math.min(1, (0.6 * seconds) / (span(timings.enter) + span(timings.exit)));
  const exitAt = seconds - scale * span(timings.exit);
  const at = (second: number) => Math.min(length, Math.max(0, Math.round(second * frame.fps)));

  const splines: TitlePlan["splines"] = {};
  const still = { from: 0, to: length };
  for (const name of PARTS) {
    const part = parts[name];
    const { enter: enterTiming, exit: exitTiming } = timing(name);
    const inFrom = at(scale * enterTiming.delay);
    const inTo = at(scale * (enterTiming.delay + enterTiming.seconds));
    const outFrom = Math.max(inTo, at(exitAt + scale * exitTiming.delay));
    const outTo = at(exitAt + scale * (exitTiming.delay + exitTiming.seconds));
    const look = (channel: Channel, visible: boolean) =>
      channel === "Y" ? fy(visible ? part.y : part.y + part.bottom - part.top) : channel === "Opacity" ? (visible ? 1 : 0) : visible ? part.full : 0;
    // An animation too short for a whole frame is left out: the part just shows.
    const entering = inTo > inFrom;
    const leaving = outTo > outFrom;
    if (entering) still.from = Math.max(still.from, inTo);
    if (leaving) still.to = Math.min(still.to, outFrom);
    for (const channel of ["Y", "Opacity", "Shown"] as const) {
      const keys: [number, number][] = [];
      if (entering && enter.channel === channel) keys.push([inFrom, look(channel, false)], [inTo, look(channel, true)]);
      if (leaving && exit.channel === channel) {
        if (keys.at(-1)?.[0] !== outFrom) keys.push([outFrom, look(channel, true)]);
        keys.push([outTo, look(channel, false)]);
      }
      if (keys.length === 0) keys.push([0, look(channel, true)]);
      splines[`${name}${channel}`] = { keys, linear: channel !== "Y" };
    }
  }
  still.to = Math.max(still.to, still.from);

  // A slide clips each part to its band; the other animations clip nothing.
  const clip = (part: Part) =>
    animation === "slide"
      ? { size: { Width: 1.2, Height: fs(part.bottom - part.top) }, at: { X: 0.5, Y: fy((part.top + part.bottom) / 2) } }
      : { size: { Width: 2, Height: 2 }, at: { X: 0.5, Y: 0.5 } };
  const text = (key: "text" | "subtitle", fontName: string, fill: string) => ({
    StyledText: lines[key].join("\n"),
    Font: fontName,
    Style: style.bold ? "Bold" : "Regular",
    Size: fs(font[key]),
    HorizontalLeftCenterRight: left ? -1 : 0,
    ...colorInputs(fill, (channel) => `${channel}1`),
    Enabled2: style.box || style.outline === 0 ? 0 : 1,
    Thickness2: style.outline,
    ...colorInputs(style.outline_color, (channel) => `${channel}2`),
    Enabled3: style.shadow ? 1 : 0,
    Enabled4: style.box ? 1 : 0,
    Level4: 1,
    ExtendHorizontal4: style.outline,
    ExtendVertical4: style.outline,
    ...colorInputs(style.box ?? "#000000", (channel) => `${channel}4`),
  });
  const inputs: TitlePlan["inputs"] = {
    Text: text("text", style.font, style.color),
    Subtitle: text("subtitle", style.subtitle_font, style.subtitle_color),
    // Without an accent its color is clear, so the user can give it one in the Inspector.
    Accent: colorInputs(style.accent ?? "#FFFFFF00", (channel) => `TopLeft${channel}`),
    AccentShape: left ? { Width: fs(accent.width) } : { Height: fs(accent.height) },
    Stretcher: { SourceEnd: length, StretchStart: still.from, StretchEnd: still.to },
  };
  for (const name of PARTS) {
    const { size, at: center } = clip(parts[name]);
    inputs[`${name}Position`] = { X: fx(parts[name].x) };
    inputs[`${name}Clip`] = size;
    inputs[`${name}ClipPosition`] = center;
  }
  return { template: template.name, frames: length, inputs, splines, still, lines: [...lines.text, ...lines.subtitle] };
}

// The template files: Fusion's settings format, a Lua table.

type Value = number | string | { from: string; output: string } | { fuid: string };

const lua = (value: Value): string => {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if ("fuid" in value) return `FuID { ${JSON.stringify(value.fuid)} }`;
  return `{ SourceOp = ${JSON.stringify(value.from)}, Source = ${JSON.stringify(value.output)}, }`;
};

const wire = (from: string, output = "Output") => ({ from, output });

/** A tool, at a place in the Fusion page's node view when it is a node rather than a modifier. */
function tool(name: string, kind: string, inputs: Record<string, Value>, place?: [number, number], extra: string[] = []): string {
  const lines = Object.entries(inputs).map(([key, value]) =>
    typeof value === "object" && "from" in value ? `\t\t\t\t\t\t${key} = Input ${lua(value)},` : `\t\t\t\t\t\t${key} = Input { Value = ${lua(value)}, },`,
  );
  return [
    `\t\t\t\t${name} = ${kind} {`,
    ...extra.map((line) => `\t\t\t\t\t${line}`),
    "\t\t\t\t\tInputs = {",
    ...lines,
    "\t\t\t\t\t},",
    ...(place ? [`\t\t\t\t\tViewInfo = OperatorInfo { Pos = { ${place[0]}, ${place[1]} } },`] : []),
    "\t\t\t\t},",
  ].join("\n");
}

function spline(name: string, { keys, linear }: TitlePlan["splines"][string]): string {
  const flags = linear ? ", Flags = { Linear = true }" : "";
  return [
    `\t\t\t\t${name} = BezierSpline {`,
    "\t\t\t\t\tSplineColor = { Red = 240, Green = 105, Blue = 156 },",
    "\t\t\t\t\tNameSet = true,",
    "\t\t\t\t\tKeyFrames = {",
    ...keys.map(([at, value]) => `\t\t\t\t\t\t[${at}] = { ${value}${flags} },`),
    "\t\t\t\t\t},",
    "\t\t\t\t},",
  ].join("\n");
}

// Generators render at the timeline's size, for up to this many frames.
const FORMAT = { GlobalOut: 20000, Width: 1920, Height: 1080, UseFrameFormatSettings: 1 };
const MASK = { Filter: { fuid: "Fast Gaussian" }, MaskWidth: 1920, MaskHeight: 1080, UseFrameFormatSettings: 1, ClippingMode: { fuid: "None" } };
const PATH = ["ShowKeyPoints = false,", 'DrawMode = "ModifyOnly",'];

/** A template's .setting file: its tools filled in with the plan of a sample title. */
export function titleTemplate(styleName: TitleStyleName): string {
  const template = TEMPLATES[styleName];
  const [textLabel, subtitleLabel] = template.labels;
  const sample = titlePlan(
    { text: textLabel, subtitle: styleName === "lower_third" ? subtitleLabel : undefined },
    styleName,
    TITLE_STYLES[styleName],
    "slide",
    { width: 1920, height: 1080, fps: 30 },
  );
  const set = (name: string) => sample.inputs[name] ?? {};

  // The merges run left to right; each part's image sits above its merge and its clip below.
  const tools: string[] = [tool("Canvas", "Background", { ...FORMAT, TopLeftAlpha: 0 }, [0, 0])];
  let below = "Canvas";
  PARTS.forEach((part, i) => {
    const x = 220 * (i + 1);
    if (part === "Accent") {
      tools.push(
        tool("Accent", "Background", { ...FORMAT, EffectMask: wire("AccentShape", "Mask"), ...set("Accent") }, [x, -66]),
        tool("AccentShape", "RectangleMask", { ...MASK, Center: wire("AccentPosition", "Value"), ...set("AccentShape"), [template.align === "left" ? "Height" : "Width"]: wire("AccentShown", "Value") }, [x - 110, -66]),
      );
    } else {
      tools.push(tool(part, "TextPlus", { ...FORMAT, Center: wire(`${part}Position`, "Value"), End: wire(`${part}Shown`, "Value"), ...set(part) }, [x, -66], ["NameSet = true,"]));
    }
    tools.push(
      tool(`${part}Position`, "XYPath", { ...set(`${part}Position`), Y: wire(`${part}Y`, "Value") }, undefined, PATH),
      tool(`${part}Clip`, "RectangleMask", { ...MASK, Center: wire(`${part}ClipPosition`, "Value"), ...set(`${part}Clip`) }, [x, 66]),
      tool(`${part}ClipPosition`, "XYPath", set(`${part}ClipPosition`), undefined, PATH),
      tool(`${part}Merge`, "Merge", { Background: wire(below), Foreground: wire(part), PerformDepthMerge: 0, Blend: wire(`${part}Opacity`, "Value"), EffectMask: wire(`${part}Clip`, "Mask") }, [x, 0]),
      ...(["Y", "Opacity", "Shown"] as const).map((channel) => spline(`${part}${channel}`, sample.splines[`${part}${channel}`]!)),
    );
    below = `${part}Merge`;
  });
  tools.push(tool("Stretcher", "KeyStretcher", { Keyframes: wire(below), ...set("Stretcher") }, [220 * (PARTS.length + 1), 0]));

  // The Inspector: each text with its font, size and color, and the accent's color. The controls of a row share the
  // ControlGroup of its first one, which is that control's InputN.
  const published: { op: string; input: string; name?: string; group?: number }[] = [];
  const row = (op: string, inputs: string[], name: string) => {
    const group = published.length + 1;
    inputs.forEach((input, i) => published.push({ op, input, group, ...(i === 0 ? { name } : {}) }));
  };
  for (const [part, label] of [["Text", textLabel], ["Subtitle", subtitleLabel]] as const) {
    published.push({ op: part, input: "StyledText", name: label });
    row(part, ["Font", "Style"], `${label} Font`);
    published.push({ op: part, input: "Size", name: `${label} Size` });
    row(part, ["Red1", "Green1", "Blue1", "Alpha1"], `${label} Color`);
  }
  row("Accent", ["TopLeftRed", "TopLeftGreen", "TopLeftBlue", "TopLeftAlpha"], "Accent Color");
  const inputs = published.map(({ op, input, name, group }, i) =>
    [
      `\t\t\t\tInput${i + 1} = InstanceInput {`,
      `\t\t\t\t\tSourceOp = ${JSON.stringify(op)},`,
      `\t\t\t\t\tSource = ${JSON.stringify(input)},`,
      ...(name ? [`\t\t\t\t\tName = ${JSON.stringify(name)},`] : []),
      ...(group ? [`\t\t\t\t\tControlGroup = ${group},`] : []),
      "\t\t\t\t},",
    ].join("\n"),
  );

  return [
    "{",
    "\tTools = ordered() {",
    `\t\t${template.id} = GroupOperator {`,
    "\t\t\tCtrlWZoom = false,",
    "\t\t\tInputs = ordered() {",
    ...inputs,
    "\t\t\t},",
    "\t\t\tOutputs = {",
    '\t\t\t\tMainOutput1 = InstanceOutput { SourceOp = "Stretcher", Source = "Result", },',
    "\t\t\t},",
    "\t\t\tViewInfo = GroupInfo { Pos = { 0, 0 } },",
    "\t\t\tTools = ordered() {",
    ...tools,
    "\t\t\t},",
    "\t\t},",
    "\t},",
    `\tActiveTool = ${JSON.stringify(template.id)},`,
    "}",
    "",
  ].join("\n");
}

/** Resolve's folder for the user's own Edit page titles on this computer. */
export function fusionTitlesDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (platform === "win32") {
    return path.win32.join(env.APPDATA ?? path.win32.join(home, "AppData", "Roaming"), "Blackmagic Design", "DaVinci Resolve", "Support", "Fusion", "Templates", "Edit", "Titles");
  }
  const fusion = platform === "darwin" ? ["Library", "Application Support", "Blackmagic Design", "DaVinci Resolve", "Fusion"] : [".local", "share", "DaVinciResolve", "Fusion"];
  return path.posix.join(home, ...fusion, "Templates", "Edit", "Titles");
}

/** Writes Linker-Edit's templates into dir where they aren't there as they are now. Returns the names of those it wrote. */
export function installTitleTemplates(dir: string): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const name of TITLE_STYLE_NAMES) {
    const file = path.join(dir, `${TEMPLATES[name].name}.setting`);
    const text = titleTemplate(name);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue;
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
    written.push(TEMPLATES[name].name);
  }
  return written;
}
