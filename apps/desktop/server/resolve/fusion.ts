// The compiler: a text design and its words as a FusionGraph, which graph.ts makes a macro like any other graph, so
// scripts/place_fusion.py pastes it whole into the Fusion comp of a Text+ title, and Resolve's Effects library lists a
// saved design's macro with sample words.
//
// Each part (a title's accent, text and subtitle; a caption) is its own chain: the part, a Transform that slides and
// scales it, and a Merge that fades it in over the parts before it, behind a mask when it slides from behind an edge.
// Keyframes animate what moves: an XYPath's X and Y (the Transform's Center), the Transform's Size, the Merge's Blend,
// and a title's Text+ Write On End or the accent's length. A caption is two Text+ layers with one text: the words, and
// over them the word being said, which Write On Start and End step through. A KeyStretcher before the output keeps the
// way in at the start and the way out at the end when the clip's length changes in Resolve: the keyframes between
// StretchStart and StretchEnd stretch, those outside keep their distance from the start and from the end.
import type { Caption, CaptionLimits } from "./captions.ts";
import type { CaptionDesign, CaptionMotion, Easing, Slide, TitleDesign, TitleMotion } from "./designs.ts";
import { serialize, type FusionGraph, type GraphTool, type Point, type Value } from "./graph.ts";

export interface Frame {
  width: number;
  height: number;
  fps: number;
}

export interface Compiled {
  graph: FusionGraph;
  /** The macro's name. */
  macro: string;
  /** How many frames it lasts. */
  frames: number;
  /** The frames, from its first, in which it stands still: in place after the way in, until the way out. */
  still: { from: number; to: number };
  /** Its lines of text, as they are broken. */
  lines: string[];
}


/** The part of the frame text keeps to: on a phone, the bottom fifth, the top tenth and the right edge are under buttons. */
export function safeArea({ width, height }: Pick<Frame, "width" | "height">) {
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

/** Pixels from the frame's top left. */
interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Part {
  /** Where it rests: what an edge slide hides it behind. */
  box: Box;
  /** What it scales around: a text's left edge or middle, at the middle of its lines; the accent's middle. */
  anchor: { x: number; y: number };
  /** Shows something: text, or an accent with a color. */
  present: boolean;
}

/** When a part moves, in frames from the title's first. */
interface Window {
  from: number;
  to: number;
  easing: Easing;
}

const round = (value: number, places = 5) => Number(value.toFixed(places));

/** Keyframes through points, each segment at the pace of the point it leaves. */
const curve = (points: { frame: number; value: number; next?: Easing }[]): Value => ({
  keys: points.map(({ frame, value, next }) => (next ? [frame, value, next] : [frame, value])),
});

/**
 * A channel's keyframes: from hidden to shown on the way in, back to hidden on the way out, still in between. Null when
 * neither moves it. Only a slide or a scale overshoots: a fade or a write-on past its end looks wrong.
 */
function keyframes(shown: number, enter: { window: Window; hidden: number } | null, exit: { window: Window; hidden: number } | null, overshoots: boolean): Value | null {
  if (!enter && !exit) return null;
  const pace = (easing: Easing): Easing => (easing === "overshoot" && !overshoots ? "ease_out" : easing);
  const points: { frame: number; value: number; next?: Easing }[] = [];
  if (enter) points.push({ frame: enter.window.from, value: enter.hidden, next: pace(enter.window.easing) }, { frame: enter.window.to, value: shown });
  if (exit) {
    const last = points.at(-1);
    if (last?.frame === exit.window.from) last.next = pace(exit.window.easing);
    else points.push({ frame: exit.window.from, value: shown, next: pace(exit.window.easing) });
    points.push({ frame: exit.window.to, value: exit.hidden });
  }
  return curve(points);
}

/** A value that jumps at frames: held until the frame before each jump. Null when it never changes. */
function steps(jumps: { frame: number; value: number }[]): Value | null {
  const points: { frame: number; value: number }[] = [];
  for (const { frame, value } of jumps) {
    const last = points.at(-1);
    // Words said in the same frame: the later one shows.
    if (last && frame <= last.frame) last.value = value;
    else {
      if (last && frame - 1 > last.frame) points.push({ frame: frame - 1, value: last.value });
      points.push({ frame, value });
    }
  }
  return new Set(points.map((point) => point.value)).size > 1 ? curve(points) : null;
}

/** "#RRGGBBAA" as four inputs from 0 to 1, named as Text+ (Red1…) or a Background (TopLeftRed…) names them. */
function colorInputs(hex: string, name: (channel: string) => string) {
  const at = (index: number) => round(Number.parseInt(hex.slice(index, index + 2), 16) / 255, 4);
  return { [name("Red")]: at(1), [name("Green")]: at(3), [name("Blue")]: at(5), [name("Alpha")]: hex.length === 9 ? at(7) : 1 };
}

/** How far a slide moves a part, in pixels: across or down the screen. */
function offset(slide: Slide, box: Box, short: number): { x: number; y: number } {
  const across = slide.from === "left" || slide.from === "right";
  const distance = "edge" in slide ? (across ? box.right - box.left : box.bottom - box.top) : slide.distance * short;
  const sign = slide.from === "left" || slide.from === "above" ? -1 : 1;
  return across ? { x: sign * distance, y: 0 } : { x: 0, y: sign * distance };
}

/** A motion set in frames takes that many of the timeline's. */
const inSeconds = <M extends CaptionMotion>(motion: M, fps: number): M => (motion.frames === null ? motion : { ...motion, seconds: motion.frames / fps });
const moves = (motion: CaptionMotion) => motion.seconds > 0 && (motion.fade || motion.slide !== null || motion.scale !== 1 || ("write_on" in motion && (motion as TitleMotion).write_on));
const stagger = (motion: CaptionMotion) => ("stagger" in motion ? (motion as TitleMotion).stagger : 0);
/** How long a motion of `count` parts takes, in seconds. */
const span = (motion: CaptionMotion, count: number) => (moves(motion) ? (count - 1) * stagger(motion) + motion.seconds : 0);

/**
 * When each of `count` parts comes in and goes out, in a clip `length` frames long: part `index` comes in after the
 * ones before it, and goes out after the ones after it. The motions take at most 60% of a short clip between them.
 */
function timing(enter: CaptionMotion, exit: CaptionMotion, count: number, length: number, fps: number) {
  const seconds = length / fps;
  const pace = Math.min(1, (0.6 * seconds) / Math.max(1e-9, span(enter, count) + span(exit, count)));
  const exitAt = seconds - pace * span(exit, count);
  const at = (second: number) => Math.min(length, Math.max(0, Math.round(second * fps)));
  return (index: number): { enter: Window | null; exit: Window | null } => {
    const into = { from: at(pace * index * stagger(enter)), to: at(pace * (index * stagger(enter) + enter.seconds)), easing: enter.easing };
    const back = count - 1 - index;
    const outFrom = Math.max(into.to, at(exitAt + pace * back * stagger(exit)));
    const out = { from: outFrom, to: Math.max(outFrom, at(exitAt + pace * (back * stagger(exit) + exit.seconds))), easing: exit.easing };
    // A move too short for a whole frame is left out: the part just shows.
    return { enter: moves(enter) && into.to > into.from ? into : null, exit: moves(exit) && out.to > out.from ? out : null };
  };
}

/** Fusion measures from the bottom left, positions as shares of the width and the height, sizes as shares of the width. */
const fusionUnits = (frame: Frame) => ({
  fx: (x: number) => round(x / frame.width),
  fy: (y: number) => round(1 - y / frame.height),
  fs: (size: number) => round(size / frame.width),
  point: (x: number, y: number): Point => [round(x / frame.width), round(1 - y / frame.height)],
});

/** A Text+ with a design's look: its font, outline, shadow and box. */
function textInputs(design: TitleDesign | CaptionDesign, font: string, size: number, fill: string, frame: Frame, left: boolean): Record<string, Value> {
  return {
    ...FORMAT,
    Font: font,
    Style: design.bold ? "Bold" : "Regular",
    Size: fusionUnits(frame).fs(size),
    HorizontalLeftCenterRight: left ? -1 : 0,
    ...colorInputs(fill, (channel) => `${channel}1`),
    Enabled2: design.box || design.outline === 0 ? 0 : 1,
    Thickness2: design.outline,
    ...colorInputs(design.outline_color, (channel) => `${channel}2`),
    Enabled3: design.shadow ? 1 : 0,
    Enabled4: design.box ? 1 : 0,
    Level4: 1,
    ExtendHorizontal4: design.outline,
    ExtendVertical4: design.outline,
    ...colorInputs(design.box ?? "#000000", (channel) => `${channel}4`),
  };
}

/** A graph as it is built: its tools, and each part's chain over the ones before it. */
function builder<M extends CaptionMotion>(frame: Frame, enter: M, exit: M) {
  const { fx, fy, fs, point } = fusionUnits(frame);
  const short = Math.min(frame.width, frame.height);
  const tools: Record<string, GraphTool> = { Canvas: { type: "Background", inputs: { ...FORMAT, TopLeftAlpha: 0 } } };
  const tool = (name: string, type: string, inputs: Record<string, Value>) => {
    tools[name] = { type, inputs };
  };
  const still = { from: 0, to: Number.POSITIVE_INFINITY };
  let below = "Canvas";

  /** A value, or its keyframes from hidden to shown and back. */
  const animate = (shown: number, hidden: (motion: M) => number | null, windows: { enter: Window | null; exit: Window | null }, overshoots: boolean): Value => {
    const side = (motion: M, window: Window | null) => {
      const value = window ? hidden(motion) : null;
      return window && value !== null ? { window, hidden: value } : null;
    };
    return keyframes(shown, side(enter, windows.enter), side(exit, windows.exit), overshoots) ?? shown;
  };

  /** A value that jumps at frames, or the one value it keeps. */
  const step = (jumps: { frame: number; value: number }[]): Value => steps(jumps) ?? round(jumps[0]?.value ?? 0);

  /** The source's move, mask and fade over the parts before it. */
  const chain = (name: string, source: string, part: Part, windows: { enter: Window | null; exit: Window | null }) => {
    if (windows.enter) still.from = Math.max(still.from, windows.enter.to);
    if (windows.exit) still.to = Math.min(still.to, windows.exit.from);
    const anchor = point(part.anchor.x, part.anchor.y);
    // A slide moves the Transform's Center from 0.5, 0.5; a scale its Size around the anchor.
    const slid = (motion: M) => (motion.slide ? offset(motion.slide, part.box, short) : null);
    const moveX = animate(0.5, (motion) => (slid(motion)?.x ? round(0.5 + slid(motion)!.x / frame.width) : null), windows, true);
    const moveY = animate(0.5, (motion) => (slid(motion)?.y ? round(0.5 - slid(motion)!.y / frame.height) : null), windows, true);
    const size = animate(1, (motion) => (motion.scale === 1 ? null : motion.scale), windows, true);
    const moved = typeof moveX !== "number" || typeof moveY !== "number";
    if (moved) tool(`${name}Path`, "XYPath", { X: moveX, Y: moveY });
    tool(`${name}Move`, "Transform", { Input: { from: source }, Center: moved ? { from: `${name}Path` } : [0.5, 0.5], Pivot: anchor, Size: size });

    // Behind its own edges when it slides from behind one.
    const edges = [windows.enter && enter.slide, windows.exit && exit.slide].filter((slide): slide is Slide => !!slide && "edge" in slide);
    const across = edges.some((slide) => slide.from === "left" || slide.from === "right");
    const down = edges.some((slide) => slide.from === "below" || slide.from === "above");
    if (edges.length) {
      const { box } = part;
      tool(`${name}Clip`, "RectangleMask", {
        ...MASK,
        Center: [fx((box.left + box.right) / 2), fy((box.top + box.bottom) / 2)],
        // Along an edge it doesn't slide from, the mask reaches past the frame.
        Width: across ? fs(box.right - box.left) : 4,
        Height: down ? fs(box.bottom - box.top) : 4,
      });
    }
    const blend = animate(1, (motion) => (motion.fade ? 0 : null), windows, false);
    tool(`${name}Merge`, "Merge", {
      Background: { from: below },
      Foreground: { from: `${name}Move` },
      PerformDepthMerge: 0,
      Blend: blend,
      ...(edges.length ? { EffectMask: { from: `${name}Clip` } } : {}),
    });
    below = `${name}Merge`;
  };

  /** The graph, `length` frames long, with these inputs in the Inspector, and when it stands still. */
  const finish = (length: number, controls: FusionGraph["controls"]) => {
    const stretch = { from: Math.min(still.from, length), to: Math.max(Math.min(still.to, length), Math.min(still.from, length)) };
    tool("Stretcher", "KeyStretcher", { Keyframes: { from: below }, SourceEnd: length, StretchStart: stretch.from, StretchEnd: stretch.to });
    return { graph: { tools, output: "Stretcher", controls }, still: stretch };
  };

  return { tool, animate, step, chain, finish, fs, point };
}

const COLOR = ["Red1", "Green1", "Blue1", "Alpha1"];

/**
 * A title as a macro `frames` long; by default long enough to read it twice. Throws a message for the agent when the
 * text doesn't fit.
 */
export function compileTitle(design: TitleDesign, content: { text: string; subtitle?: string }, frame: Frame, frames?: number): Compiled {
  design = { ...design, enter: inSeconds(design.enter, frame.fps), exit: inSeconds(design.exit, frame.fps) };
  const left = design.align === "left";

  // The layout, in pixels from the top left.
  const area = safeArea(frame);
  const short = Math.min(frame.width, frame.height);
  const font = { text: Math.round(design.size * short), subtitle: Math.round(design.subtitle_size * short) };
  const outline = (size: number) => (design.box ? 0 : design.outline * size);
  const step = (size: number) => (design.box ? size + 2 * design.outline * size : size);
  const charWidth = (size: number) => size * (design.uppercase ? CHAR_WIDTH.upper : CHAR_WIDTH.lower);
  const bar = { width: Math.max(2, Math.round(0.12 * font.text)), gap: Math.round(0.4 * font.text) };
  const x0 = left && design.accent ? area.left + bar.width + bar.gap : area.left;
  const x = left ? x0 : (area.left + area.right) / 2;
  const lines = { text: [] as string[], subtitle: [] as string[] };
  for (const key of ["text", "subtitle"] as const) {
    const words = (content[key] ?? "").split(/\s+/).filter(Boolean).map((word) => (design.uppercase ? word.toUpperCase() : word));
    if (words.length === 0) continue;
    const chars = Math.max(1, Math.floor((area.right - x0 - 2 * outline(font[key])) / charWidth(font[key])));
    const broken = breakLines(words, MAX_LINES[key], chars);
    if (!broken) throw new Error(`The ${key} doesn't fit on ${MAX_LINES[key]} lines at this size. Shorten it, or save a design with a smaller size.`);
    lines[key] = broken;
  }

  const textHeight = lines.text.length * step(font.text);
  const gap = Math.round(0.15 * font.text);
  const subtitleHeight = lines.subtitle.length * step(font.subtitle);
  const block = textHeight + (lines.subtitle.length ? gap + subtitleHeight : 0);
  const underline = { gap: Math.round(0.35 * font.text), width: Math.round(1.2 * font.text), height: Math.max(2, Math.round(0.08 * font.text)) };
  const total = block + (!left && design.accent ? underline.gap + underline.height : 0);
  const pad = outline(font.text);
  const top = area.top + pad + design.position * Math.max(0, area.bottom - area.top - total - 2 * pad);

  // A text's box reaches past its lines for descenders, the outline and the shadow.
  const textBox = (y: number, rows: string[], height: number, size: number): Box => {
    const width = Math.max(1, ...rows.map((row) => row.length)) * charWidth(size);
    const margin = outline(size) + 0.1 * size;
    return {
      left: (left ? x : x - width / 2) - margin,
      right: (left ? x + width : x + width / 2) + margin,
      top: y - height / 2 - 0.3 * size - outline(size),
      bottom: y + height / 2 + 0.3 * size + outline(size),
    };
  };
  const textY = top + textHeight / 2;
  // Without a subtitle, its part waits where one line of it would go, should the user type one in Resolve.
  const subtitleY = top + textHeight + gap + (lines.subtitle.length ? subtitleHeight : step(font.subtitle)) / 2;
  const accent = left
    ? { x: area.left + bar.width / 2, y: top + block / 2, width: bar.width, height: block }
    : { x, y: top + block + underline.gap + underline.height / 2, width: underline.width, height: underline.height };
  const parts: Record<PartName, Part> = {
    Accent: {
      box: { left: accent.x - accent.width / 2, right: accent.x + accent.width / 2, top: accent.y - accent.height / 2, bottom: accent.y + accent.height / 2 },
      anchor: accent,
      present: design.accent !== null,
    },
    Text: { box: textBox(textY, lines.text, textHeight, font.text), anchor: { x, y: textY }, present: true },
    Subtitle: {
      box: textBox(subtitleY, lines.subtitle, subtitleHeight || step(font.subtitle), font.subtitle),
      anchor: { x, y: subtitleY },
      present: lines.subtitle.length > 0,
    },
  };

  // The parts that show, in the order they come in; the way out goes the other way round. The others move with the text.
  const order = (left ? PARTS : (["Text", "Subtitle", "Accent"] as PartName[])).filter((name) => parts[name].present);
  const words = `${content.text} ${content.subtitle ?? ""}`.split(/\s+/).filter(Boolean).length;
  const length = frames ?? Math.round((span(design.enter, order.length) + 2 + words / 3 + span(design.exit, order.length)) * frame.fps);
  const windowsOf = timing(design.enter, design.exit, order.length, length, frame.fps);
  const windows = (name: PartName) => windowsOf(order.includes(name) ? order.indexOf(name) : order.indexOf("Text"));

  const macro = builder(frame, design.enter, design.exit);
  for (const name of PARTS) {
    const part = parts[name];
    const full = name === "Accent" ? macro.fs(left ? accent.height : accent.width) : 1;
    const shown = macro.animate(full, (motion) => (motion.write_on ? 0 : null), windows(name), false);
    if (name === "Accent") {
      macro.tool("Accent", "Background", { ...FORMAT, EffectMask: { from: "AccentShape" }, ...colorInputs(design.accent ?? "#FFFFFF00", (channel) => `TopLeft${channel}`) });
      macro.tool("AccentShape", "RectangleMask", {
        ...MASK,
        Center: macro.point(accent.x, accent.y),
        Width: left ? macro.fs(accent.width) : shown,
        Height: left ? shown : macro.fs(accent.height),
      });
    } else {
      const key = name === "Text" ? "text" : "subtitle";
      const fill = name === "Text" ? design.color : design.subtitle_color;
      macro.tool(name, "TextPlus", {
        ...textInputs(design, name === "Text" ? design.font : design.subtitle_font, font[key], fill, frame, left),
        StyledText: lines[key].join("\n"),
        Center: macro.point(part.anchor.x, part.anchor.y),
        End: shown,
      });
    }
    macro.chain(name, name, part, windows(name));
  }

  // The Inspector: each text with its font, size and color, and the accent's color.
  const labels = left ? ["Name", "Role"] : ["Title", "Subtitle"];
  const { graph, still } = macro.finish(length, [
    ...(["Text", "Subtitle"] as const).flatMap((tool, i) => [
      { tool, input: "StyledText", name: labels[i]! },
      { tool, input: ["Font", "Style"], name: `${labels[i]} Font` },
      { tool, input: "Size", name: `${labels[i]} Size` },
      { tool, input: COLOR, name: `${labels[i]} Color` },
    ]),
    { tool: "Accent", input: ["TopLeftRed", "TopLeftGreen", "TopLeftBlue", "TopLeftAlpha"], name: "Accent Color" },
  ]);
  return { graph, macro: TITLE_MACRO, frames: length, still, lines: [...lines.text, ...lines.subtitle] };
}

const TITLE_MACRO = "LinkerTitle";
const CAPTION_MACRO = "LinkerCaption";

/** Where captions go: their font size and line height in pixels, and how many characters fit on a line. */
function captionLayout(design: CaptionDesign, frame: Frame) {
  const area = safeArea(frame);
  const font = Math.round(design.size * Math.min(frame.width, frame.height));
  const outline = design.box ? 0 : design.outline * font;
  const charWidth = font * (design.uppercase ? CHAR_WIDTH.upper : CHAR_WIDTH.lower);
  // With a box, a line is its text and the box's margin above and below.
  const step = design.box ? font + 2 * design.outline * font : font;
  return { area, font, outline, charWidth, step, chars: Math.max(1, Math.floor((area.right - area.left - 2 * outline) / charWidth)) };
}

/** How many words and lines a caption in this design holds, and how many characters fit on a line. */
export function captionLimits(design: CaptionDesign, frame: Frame): CaptionLimits {
  return { words: design.words, lines: design.lines, chars: captionLayout(design, frame).chars };
}

/**
 * A caption as a macro, from its first frame on the timeline to its last: its words timed as they are said, the word
 * being said in the highlight color, and each word appearing as it is said when the design reveals them. `start` is
 * its first frame, counted from the timeline's first.
 */
export function compileCaption(design: CaptionDesign, caption: Caption, frame: Frame): Compiled & { start: number } {
  design = { ...design, enter: inSeconds(design.enter, frame.fps), exit: inSeconds(design.exit, frame.fps) };
  const start = Math.round(caption.start * frame.fps);
  const length = Math.max(1, Math.round(caption.end * frame.fps) - start);
  const { area, font, outline, charWidth, step } = captionLayout(design, frame);
  const rows = caption.lines.map((line) => line.map((word) => (design.uppercase ? word.text.toUpperCase() : word.text)));
  const text = rows.map((row) => row.join(" ")).join("\n");

  // Its lines keep to the safe area whatever their number; the middle of the block is the Text+'s Center.
  const half = (rows.length * step) / 2 + outline;
  const middle = area.top + half + design.position * Math.max(0, area.bottom - area.top - 2 * half);
  const x = (area.left + area.right) / 2;
  const width = Math.max(...rows.map((row) => row.join(" ").length)) * charWidth;
  const margin = outline + 0.1 * font;
  const part: Part = { box: { left: x - width / 2 - margin, right: x + width / 2 + margin, top: middle - half - 0.3 * font, bottom: middle + half + 0.3 * font }, anchor: { x, y: middle }, present: true };

  // Each word's characters, as shares of the text: Write On counts them, spaces and line breaks included.
  let at = 0;
  const said = rows.flatMap((row, r) =>
    row.map((word, w) => {
      const from = at;
      at += word.length + (w < row.length - 1 || r < rows.length - 1 ? 1 : 0);
      return { from: from / text.length, to: (from + word.length) / text.length, frame: Math.min(length - 1, Math.max(0, Math.round(caption.lines[r]![w]!.start * frame.fps) - start)) };
    }),
  );

  const macro = builder(frame, design.enter, design.exit);
  macro.tool("CaptionText", "PublishText", { Value: text });
  const reveal = design.reveal ? macro.step(said.map((word) => ({ frame: word.frame, value: word.to }))) : 1;
  macro.tool("Base", "TextPlus", { ...textInputs(design, design.font, font, design.color, frame, false), StyledText: { from: "CaptionText" }, Center: macro.point(x, middle), End: reveal });
  if (design.highlight) {
    // The same text in the same place, without outline, shadow or box, showing only the word being said.
    macro.tool("Highlight", "TextPlus", {
      ...textInputs({ ...design, outline: 0, shadow: false, box: null }, design.font, font, design.highlight, frame, false),
      Size: { expression: "Base.Size", value: macro.fs(font) },
      StyledText: { from: "CaptionText" },
      Center: macro.point(x, middle),
      Start: macro.step(said.map((word) => ({ frame: word.frame, value: word.from }))),
      End: macro.step(said.map((word) => ({ frame: word.frame, value: word.to }))),
    });
    macro.tool("Words", "Merge", { Background: { from: "Base" }, Foreground: { from: "Highlight" }, PerformDepthMerge: 0 });
  }
  macro.chain("Caption", design.highlight ? "Words" : "Base", part, timing(design.enter, design.exit, 1, length, frame.fps)(0));

  const { graph, still } = macro.finish(length, [
    { tool: "CaptionText", input: "Value", name: "Text" },
    { tool: "Base", input: "Size", name: "Size" },
    { tool: "Base", input: COLOR, name: "Color" },
    ...(design.highlight ? [{ tool: "Highlight", input: COLOR, name: "Highlight Color" }] : []),
  ]);
  return { graph, macro: CAPTION_MACRO, frames: length, still, lines: text.split("\n"), start };
}

/** A saved design's .setting for Resolve's Effects library: sample words, at the length a title or caption of them gets. */
export function librarySetting(design: TitleDesign | CaptionDesign): string {
  const frame = { width: 1920, height: 1080, fps: 30 };
  if (design.kind === "caption") {
    const words = ["Your", "caption", "here"].map((text, i) => ({ text, start: 0.5 * i, end: 0.5 * i + 0.4 }));
    const compiled = compileCaption(design, { start: 0, end: 2, lines: [words] }, frame);
    return serialize(compiled.graph, compiled.macro).setting;
  }
  const left = design.align === "left";
  const compiled = compileTitle(design, { text: left ? "Name" : "Title", ...(left ? { subtitle: "Role" } : {}) }, frame);
  return serialize(compiled.graph, compiled.macro).setting;
}

// Generators render at the timeline's size, for up to this many frames.
const FORMAT = { GlobalOut: 20000, Width: 1920, Height: 1080, UseFrameFormatSettings: 1 };
const MASK = { Filter: { fuid: "Fast Gaussian" }, MaskWidth: 1920, MaskHeight: 1080, UseFrameFormatSettings: 1, ClippingMode: { fuid: "None" } };
