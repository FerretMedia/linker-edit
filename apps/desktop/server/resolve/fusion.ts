// The compiler: a text design and its words as a Fusion macro, the .setting format Blackmagic's own titles use. Its
// GroupOperator holds the text, the layout and every keyframe, so scripts/place_titles.py pastes it whole into the
// Fusion comp of a Text+ title, and Resolve's Effects library lists a saved design's macro with sample words.
//
// Each part (a title's accent, text and subtitle; a caption) is its own chain: the part, a Transform that slides and
// scales it, and a Merge that fades it in over the parts before it, behind a mask when it slides from behind an edge.
// Splines animate what moves: <Part>X and <Part>Y (the Transform's Center), <Part>Size, <Part>Blend, and a title's
// <Part>Shown (Text+ Write On End, or the accent's length). A caption is two Text+ layers with one text: the words, and
// over them the word being said, which Write On Start and End step through. A KeyStretcher before the output keeps the
// way in at the start and the way out at the end when the clip's length changes in Resolve: the keyframes between
// StretchStart and StretchEnd stretch, those outside keep their distance from the start and from the end.
import type { Caption, CaptionLimits } from "./captions.ts";
import type { CaptionDesign, CaptionMotion, Easing, Slide, TitleDesign, TitleMotion } from "./designs.ts";

export interface Frame {
  width: number;
  height: number;
  fps: number;
}

export interface Compiled {
  /** The .setting file. */
  setting: string;
  /** Its GroupOperator's name, which the paste keeps. */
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

// Cubic Bézier handles for each pace, as shares of a move's time and distance: [x1, y1, x2, y2].
const CURVES: Record<Easing, [number, number, number, number]> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3],
  ease_in: [1 / 3, 0, 2 / 3, 1 / 3],
  ease_out: [1 / 3, 2 / 3, 2 / 3, 1],
  ease_in_out: [1 / 3, 0, 2 / 3, 1],
  overshoot: [0.34, 1.56, 0.64, 1],
};

interface Key {
  frame: number;
  value: number;
  /** Bézier handles, as [frame, value]. */
  lh?: [number, number];
  rh?: [number, number];
}

const round = (value: number, places = 5) => Number(value.toFixed(places));

/** Keyframes through points, each segment at the pace of the point it leaves, still where none is given. */
function curve(points: { frame: number; value: number; next?: Easing }[]): Key[] {
  const keys: Key[] = points.map(({ frame, value }) => ({ frame, value: round(value) }));
  points.forEach((point, i) => {
    const after = points[i + 1];
    if (!after) return;
    const [x1, y1, x2, y2] = CURVES[point.next ?? "linear"];
    const time = after.frame - point.frame;
    const change = after.value - point.value;
    keys[i]!.rh = [round(point.frame + x1 * time, 3), round(point.value + y1 * change)];
    keys[i + 1]!.lh = [round(point.frame + x2 * time, 3), round(point.value + y2 * change)];
  });
  return keys;
}

/**
 * A channel's keyframes: from hidden to shown on the way in, back to hidden on the way out, still in between. Null when
 * neither moves it. Only a slide or a scale overshoots: a fade or a write-on past its end looks wrong.
 */
function keyframes(shown: number, enter: { window: Window; hidden: number } | null, exit: { window: Window; hidden: number } | null, overshoots: boolean): Key[] | null {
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
function steps(jumps: { frame: number; value: number }[]): Key[] | null {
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
  point: (x: number, y: number) => ({ point: [round(x / frame.width), round(1 - y / frame.height)] as [number, number] }),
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

/** A macro as it is built: its tools, the splines that animate them, and each part's chain over the ones before it. */
function builder<M extends CaptionMotion>(frame: Frame, enter: M, exit: M) {
  const { fx, fy, fs, point } = fusionUnits(frame);
  const short = Math.min(frame.width, frame.height);
  const tools: string[] = [tool("Canvas", "Background", { ...FORMAT, TopLeftAlpha: 0 }, [0, 0])];
  const splines: string[] = [];
  const still = { from: 0, to: Number.POSITIVE_INFINITY };
  let below = "Canvas";

  /** A value, or the spline that animates it from hidden to shown and back. */
  const animate = (name: string, shown: number, hidden: (motion: M) => number | null, windows: { enter: Window | null; exit: Window | null }, overshoots: boolean): Value => {
    const side = (motion: M, window: Window | null) => {
      const value = window ? hidden(motion) : null;
      return window && value !== null ? { window, hidden: value } : null;
    };
    const keys = keyframes(shown, side(enter, windows.enter), side(exit, windows.exit), overshoots);
    if (!keys) return shown;
    splines.push(spline(name, keys));
    return wire(name, "Value");
  };

  /** A value that jumps at frames, or the one value it keeps. */
  const step = (name: string, jumps: { frame: number; value: number }[]): Value => {
    const keys = steps(jumps);
    if (!keys) return round(jumps[0]?.value ?? 0);
    splines.push(spline(name, keys));
    return wire(name, "Value");
  };

  /** The source's move, mask and fade over the parts before it. */
  const chain = (name: string, source: string, part: Part, windows: { enter: Window | null; exit: Window | null }, x: number) => {
    if (windows.enter) still.from = Math.max(still.from, windows.enter.to);
    if (windows.exit) still.to = Math.min(still.to, windows.exit.from);
    const anchor = point(part.anchor.x, part.anchor.y);
    // A slide moves the Transform's Center from 0.5, 0.5; a scale its Size around the anchor.
    const slid = (motion: M) => (motion.slide ? offset(motion.slide, part.box, short) : null);
    const moveX = animate(`${name}X`, 0.5, (motion) => (slid(motion)?.x ? round(0.5 + slid(motion)!.x / frame.width) : null), windows, true);
    const moveY = animate(`${name}Y`, 0.5, (motion) => (slid(motion)?.y ? round(0.5 - slid(motion)!.y / frame.height) : null), windows, true);
    const size = animate(`${name}Size`, 1, (motion) => (motion.scale === 1 ? null : motion.scale), windows, true);
    const moved = typeof moveX !== "number" || typeof moveY !== "number";
    if (moved) tools.push(tool(`${name}Path`, "XYPath", { X: moveX, Y: moveY }, undefined, PATH));
    tools.push(tool(`${name}Move`, "Transform", { Input: wire(source), Center: moved ? wire(`${name}Path`, "Value") : { point: [0.5, 0.5] }, Pivot: anchor, Size: size }, [x, -33]));

    // Behind its own edges when it slides from behind one.
    const edges = [windows.enter && enter.slide, windows.exit && exit.slide].filter((slide): slide is Slide => !!slide && "edge" in slide);
    const across = edges.some((slide) => slide.from === "left" || slide.from === "right");
    const down = edges.some((slide) => slide.from === "below" || slide.from === "above");
    if (edges.length) {
      const { box } = part;
      tools.push(
        tool(
          `${name}Clip`,
          "RectangleMask",
          {
            ...MASK,
            Center: { point: [fx((box.left + box.right) / 2), fy((box.top + box.bottom) / 2)] },
            // Along an edge it doesn't slide from, the mask reaches past the frame.
            Width: across ? fs(box.right - box.left) : 4,
            Height: down ? fs(box.bottom - box.top) : 4,
          },
          [x - 110, 33],
        ),
      );
    }
    const blend = animate(`${name}Blend`, 1, (motion) => (motion.fade ? 0 : null), windows, false);
    tools.push(
      tool(
        `${name}Merge`,
        "Merge",
        { Background: wire(below), Foreground: wire(`${name}Move`), PerformDepthMerge: 0, Blend: blend, ...(edges.length ? { EffectMask: wire(`${name}Clip`, "Mask") } : {}) },
        [x, 33],
      ),
    );
    below = `${name}Merge`;
  };

  /** The .setting file, `length` frames long, with these inputs in the Inspector. */
  const finish = (name: string, length: number, published: Published[], x: number) => {
    const stretch = { from: Math.min(still.from, length), to: Math.max(Math.min(still.to, length), Math.min(still.from, length)) };
    tools.push(tool("Stretcher", "KeyStretcher", { Keyframes: wire(below), SourceEnd: length, StretchStart: stretch.from, StretchEnd: stretch.to }, [x, 33]));
    return { setting: macro(name, published, [...tools, ...splines]), still: stretch };
  };

  return { tools, animate, step, chain, finish, fs, point };
}

/** The Inspector's controls; those of a row share the ControlGroup of its first one, which is that control's InputN. */
type Published = { op: string; input: string; name?: string; group?: number };

function inspector(rows: { op: string; inputs: string[]; name: string }[]): Published[] {
  const published: Published[] = [];
  for (const { op, inputs, name } of rows) {
    const group = published.length + 1;
    inputs.forEach((input, i) => published.push({ op, input, ...(inputs.length > 1 ? { group } : {}), ...(i === 0 ? { name } : {}) }));
  }
  return published;
}

const COLOR = ["Red1", "Green1", "Blue1", "Alpha1"];

/**
 * A title as a macro `frames` long; by default long enough to read it twice. Throws a message for the agent when the
 * text doesn't fit.
 */
export function compileTitle(design: TitleDesign, content: { text: string; subtitle?: string }, frame: Frame, frames?: number): Compiled {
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
  PARTS.forEach((name, i) => {
    const part = parts[name];
    const at = 220 * (i + 1);
    const full = name === "Accent" ? macro.fs(left ? accent.height : accent.width) : 1;
    const shown = macro.animate(`${name}Shown`, full, (motion) => (motion.write_on ? 0 : null), windows(name), false);
    if (name === "Accent") {
      macro.tools.push(
        tool("Accent", "Background", { ...FORMAT, EffectMask: wire("AccentShape", "Mask"), ...colorInputs(design.accent ?? "#FFFFFF00", (channel) => `TopLeft${channel}`) }, [at, -99]),
        tool(
          "AccentShape",
          "RectangleMask",
          { ...MASK, Center: macro.point(accent.x, accent.y), Width: left ? macro.fs(accent.width) : shown, Height: left ? shown : macro.fs(accent.height) },
          [at - 110, -99],
        ),
      );
    } else {
      const key = name === "Text" ? "text" : "subtitle";
      const fill = name === "Text" ? design.color : design.subtitle_color;
      const inputs = { ...textInputs(design, name === "Text" ? design.font : design.subtitle_font, font[key], fill, frame, left), StyledText: lines[key].join("\n"), Center: macro.point(part.anchor.x, part.anchor.y), End: shown };
      macro.tools.push(tool(name, "TextPlus", inputs, [at, -99], ["NameSet = true,"]));
    }
    macro.chain(name, name, part, windows(name), at);
  });

  // The Inspector: each text with its font, size and color, and the accent's color.
  const labels = left ? ["Name", "Role"] : ["Title", "Subtitle"];
  const published = inspector([
    ...(["Text", "Subtitle"] as const).flatMap((op, i) => [
      { op, inputs: ["StyledText"], name: labels[i]! },
      { op, inputs: ["Font", "Style"], name: `${labels[i]} Font` },
      { op, inputs: ["Size"], name: `${labels[i]} Size` },
      { op, inputs: COLOR, name: `${labels[i]} Color` },
    ]),
    { op: "Accent", inputs: ["TopLeftRed", "TopLeftGreen", "TopLeftBlue", "TopLeftAlpha"], name: "Accent Color" },
  ]);
  const { setting, still } = macro.finish(TITLE_MACRO, length, published, 220 * (PARTS.length + 1));
  return { setting, macro: TITLE_MACRO, frames: length, still, lines: [...lines.text, ...lines.subtitle] };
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
  macro.tools.push(tool("CaptionText", "PublishText", { Value: text }));
  const reveal = design.reveal ? macro.step("BaseEnd", said.map((word) => ({ frame: word.frame, value: word.to }))) : 1;
  const base = { ...textInputs(design, design.font, font, design.color, frame, false), StyledText: wire("CaptionText", "Value"), Center: macro.point(x, middle), End: reveal };
  macro.tools.push(tool("Base", "TextPlus", base, [220, -165], ["NameSet = true,"]));
  if (design.highlight) {
    // The same text in the same place, without outline, shadow or box, showing only the word being said.
    const over = {
      ...textInputs({ ...design, outline: 0, shadow: false, box: null }, design.font, font, design.highlight, frame, false),
      Size: { value: macro.fs(font), expression: "Base.Size" },
      StyledText: wire("CaptionText", "Value"),
      Center: macro.point(x, middle),
      Start: macro.step("HighlightStart", said.map((word) => ({ frame: word.frame, value: word.from }))),
      End: macro.step("HighlightEnd", said.map((word) => ({ frame: word.frame, value: word.to }))),
    };
    macro.tools.push(
      tool("Highlight", "TextPlus", over, [330, -165], ["NameSet = true,"]),
      tool("Words", "Merge", { Background: wire("Base"), Foreground: wire("Highlight"), PerformDepthMerge: 0 }, [220, -99]),
    );
  }
  macro.chain("Caption", design.highlight ? "Words" : "Base", part, timing(design.enter, design.exit, 1, length, frame.fps)(0), 220);

  const published = inspector([
    { op: "CaptionText", inputs: ["Value"], name: "Text" },
    { op: "Base", inputs: ["Size"], name: "Size" },
    { op: "Base", inputs: COLOR, name: "Color" },
    ...(design.highlight ? [{ op: "Highlight", inputs: COLOR, name: "Highlight Color" }] : []),
  ]);
  const { setting, still } = macro.finish(CAPTION_MACRO, length, published, 330);
  return { setting, macro: CAPTION_MACRO, frames: length, still, lines: text.split("\n"), start };
}

/** A saved design's .setting for Resolve's Effects library: sample words, at the length a title or caption of them gets. */
export function librarySetting(design: TitleDesign | CaptionDesign): string {
  const frame = { width: 1920, height: 1080, fps: 30 };
  if (design.kind === "caption") {
    const words = ["Your", "caption", "here"].map((text, i) => ({ text, start: 0.5 * i, end: 0.5 * i + 0.4 }));
    return compileCaption(design, { start: 0, end: 2, lines: [words] }, frame).setting;
  }
  const left = design.align === "left";
  return compileTitle(design, { text: left ? "Name" : "Title", ...(left ? { subtitle: "Role" } : {}) }, frame).setting;
}

// The .setting file: Fusion's settings format, a Lua table.

type Value = number | string | { point: [number, number] } | { from: string; output: string } | { fuid: string } | { value: number; expression: string };

/** A Lua string: Fusion reads .setting files as Lua 5.1, which has no \u escapes. */
const luaString = (text: string) =>
  `"${text.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, "\\n").replace(/[\x00-\x1f\x7f]/g, (c) => `\\${String(c.charCodeAt(0)).padStart(3, "0")}`)}"`;

const lua = (value: Value): string => {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return luaString(value);
  if ("point" in value) return `{ ${value.point[0]}, ${value.point[1]} }`;
  if ("fuid" in value) return `FuID { ${luaString(value.fuid)} }`;
  if ("expression" in value) return `${value.value}, Expression = ${luaString(value.expression)}`;
  return `{ SourceOp = ${luaString(value.from)}, Source = ${luaString(value.output)}, }`;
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

function spline(name: string, keys: Key[]): string {
  const handle = (label: string, at?: [number, number]) => (at ? `, ${label} = { ${at[0]}, ${at[1]} }` : "");
  return [
    `\t\t\t\t${name} = BezierSpline {`,
    "\t\t\t\t\tSplineColor = { Red = 240, Green = 105, Blue = 156 },",
    "\t\t\t\t\tNameSet = true,",
    "\t\t\t\t\tKeyFrames = {",
    ...keys.map((key) => `\t\t\t\t\t\t[${key.frame}] = { ${key.value}${handle("LH", key.lh)}${handle("RH", key.rh)} },`),
    "\t\t\t\t\t},",
    "\t\t\t\t},",
  ].join("\n");
}

// Generators render at the timeline's size, for up to this many frames.
const FORMAT = { GlobalOut: 20000, Width: 1920, Height: 1080, UseFrameFormatSettings: 1 };
const MASK = { Filter: { fuid: "Fast Gaussian" }, MaskWidth: 1920, MaskHeight: 1080, UseFrameFormatSettings: 1, ClippingMode: { fuid: "None" } };
const PATH = ["ShowKeyPoints = false,", 'DrawMode = "ModifyOnly",'];

function macro(name: string, published: Published[], tools: string[]): string {
  const inputs = published.map(({ op, input, name, group }, i) =>
    [
      `\t\t\t\tInput${i + 1} = InstanceInput {`,
      `\t\t\t\t\tSourceOp = ${luaString(op)},`,
      `\t\t\t\t\tSource = ${luaString(input)},`,
      ...(name ? [`\t\t\t\t\tName = ${luaString(name)},`] : []),
      ...(group ? [`\t\t\t\t\tControlGroup = ${group},`] : []),
      "\t\t\t\t},",
    ].join("\n"),
  );
  return [
    "{",
    "\tTools = ordered() {",
    `\t\t${name} = GroupOperator {`,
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
    `\tActiveTool = ${luaString(name)},`,
    "}",
    "",
  ].join("\n");
}
