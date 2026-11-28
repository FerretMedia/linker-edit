// Animated titles: a lower third (a name and a role) or a title card, laid out where nothing covers the frame and
// animated in and out, as an ASS file for the overlay renderer. An animation gives each part of a title a look at each
// moment; the file has one event per part for each run of frames in which it looks the same.
import { assColor, assFile, assStyle, assTime, lineChars, plainText, safeArea, sizes, type Frame } from "./ass.ts";
import { breakLines } from "./captions.ts";
import { TEXT_FIELDS, changesSchema, choice, color, colorOrNone, font, namedStyle, number, type Fields } from "./style.ts";

export interface TitleStyle {
  font: string;
  bold: boolean;
  /** The text's size as a share of the frame's shorter side. */
  size: number;
  uppercase: boolean;
  /** Colors are "#RRGGBB", or "#RRGGBBAA" with an opacity. */
  color: string;
  /** The outline's width as a share of size; with a box, the box's margin around the text. */
  outline: number;
  outline_color: string;
  /** The shadow's distance as a share of size. */
  shadow: number;
  /** A box behind each line, in this color, instead of the outline; null for none. */
  box: string | null;
  /** A bar beside left-aligned text, or a line under centered text, in this color; null for none. */
  accent: string | null;
  align: "left" | "center";
  /** Where the title sits in the part of the frame that is safe for text: 0 at its top, 1 at its bottom. */
  position: number;
  /** The smaller line under the text: a lower third's role. */
  subtitle_font: string;
  subtitle_size: number;
  subtitle_color: string;
}

export const TITLE_STYLES = {
  lower_third: {
    font: "Montserrat Black",
    bold: true,
    size: 0.06,
    uppercase: false,
    color: "#FFFFFF",
    outline: 0.03,
    outline_color: "#000000",
    shadow: 0.06,
    box: null,
    accent: "#FFD400",
    align: "left",
    position: 0.85,
    subtitle_font: "Montserrat",
    subtitle_size: 0.038,
    subtitle_color: "#FFFFFF",
  },
  title: {
    font: "Montserrat Black",
    bold: true,
    size: 0.09,
    uppercase: true,
    color: "#FFFFFF",
    outline: 0.04,
    outline_color: "#000000",
    shadow: 0.05,
    box: null,
    accent: null,
    align: "center",
    position: 0.5,
    subtitle_font: "Montserrat",
    subtitle_size: 0.04,
    subtitle_color: "#FFFFFF",
  },
} satisfies Record<string, TitleStyle>;

export const TITLE_STYLE_NAMES = Object.keys(TITLE_STYLES) as (keyof typeof TITLE_STYLES)[];

const FIELDS: Fields<TitleStyle> = {
  ...TEXT_FIELDS,
  accent: colorOrNone("A bar beside left-aligned text, or a line under centered text:"),
  align: choice(["left", "center"], "Left: from the left edge of the part of the frame that is safe for text. Center: in its middle."),
  subtitle_font: font("The subtitle's font family."),
  subtitle_size: number(0.02, 0.25, "The subtitle's font size as a share of the frame's shorter side;"),
  subtitle_color: color("The subtitle's color:"),
};

/** The schema of add_animated_title's changes to a style. */
export const TITLE_CHANGES_SCHEMA = changesSchema(FIELDS);

export const titleStyle = (name: string, changes?: unknown): TitleStyle => namedStyle("title style", TITLE_STYLES, FIELDS, name, changes);

/** How a part of a title looks, each from 0 to 1. */
interface Look {
  opacity: number;
  /** How far below its place it is, as a share of its height. What falls below its place is hidden. */
  rise: number;
  /** The share of its letters shown, or of a bar's length. */
  shown: number;
}

interface Timing {
  /** Seconds from the motion's start. */
  delay: number;
  seconds: number;
}

interface Motion {
  /** When each part starts to move, and for how long, from how many letters each one has. */
  timing: (letters: number[]) => Timing[];
  /** How a part looks part of the way in: 0 is hidden, 1 in place. The way out plays it backwards. */
  look: (p: number) => Partial<Look>;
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

const easeOut = (p: number) => 1 - (1 - p) ** 3;

export const ANIMATIONS = {
  slide: {
    enter: { timing: together(0.5, 0.1), look: (p) => ({ rise: 1 - easeOut(p) }) },
    exit: { timing: together(0.35, 0.05), look: (p) => ({ rise: 1 - easeOut(p) }) },
  },
  fade: {
    enter: { timing: together(0.4), look: (p) => ({ opacity: p }) },
    exit: { timing: together(0.4), look: (p) => ({ opacity: p }) },
  },
  typewriter: {
    enter: { timing: typed, look: (p) => ({ shown: p }) },
    exit: { timing: together(0.3), look: (p) => ({ opacity: p }) },
  },
} satisfies Record<string, { enter: Motion; exit: Motion }>;

type AnimationName = keyof typeof ANIMATIONS;

export const ANIMATION_NAMES = Object.keys(ANIMATIONS) as AnimationName[];

/** A part of a title in pixels: a line of text centered on y, or a bar with y its top and x its left (vertical) or middle. */
type Part =
  | { kind: "line"; style: "Title" | "Subtitle"; text: string; x: number; y: number; height: number; shadow: number }
  | { kind: "bar"; x: number; y: number; width: number; height: number; vertical: boolean };

const tenth = (value: number) => Math.round(value * 10) / 10;

// Most lines for the text and for the subtitle.
const MAX_LINES = { text: 3, subtitle: 2 };

/** The parts of a title, top to bottom, inside the safe area. Throws when the text doesn't fit. */
function layout(title: { text: string; subtitle?: string }, style: TitleStyle, frame: Frame): Part[] {
  const area = safeArea(frame);
  const main = sizes(style, frame);
  const sub = sizes({ ...style, size: style.subtitle_size }, frame);
  const left = style.align === "left";
  const bar = style.accent ? { width: Math.max(2, Math.round(0.12 * main.font)), gap: Math.round(0.4 * main.font) } : null;
  const x0 = left && bar ? area.left + bar.width + bar.gap : area.left;
  const pad = (size: typeof main) => (style.box ? 0 : size.outline);

  const lines: { style: "Title" | "Subtitle"; text: string; size: typeof main }[] = [];
  for (const [key, size, styleName] of [["text", main, "Title"], ["subtitle", sub, "Subtitle"]] as const) {
    const words = (title[key] ?? "").split(/\s+/).filter(Boolean).map((word) => ({ text: style.uppercase ? word.toUpperCase() : word }));
    if (words.length === 0) continue;
    const broken = breakLines(words, MAX_LINES[key], lineChars(area.right - x0 - 2 * size.outline, size.font, style.uppercase));
    if (!broken) {
      throw new Error(`The ${key} doesn't fit on ${MAX_LINES[key]} lines at this size. Shorten it, or make it smaller with overrides.`);
    }
    lines.push(...broken.map((line) => ({ style: styleName, text: line.map((word) => word.text).join(" "), size })));
  }

  // Top to bottom from 0, then moved into place.
  const parts: Part[] = [];
  let y = 0;
  lines.forEach((line, i) => {
    if (i && line.style !== lines[i - 1]!.style) y += Math.round(0.15 * main.font);
    const height = line.size.font + 2 * line.size.outline;
    const step = style.box ? height : line.size.font;
    parts.push({ kind: "line", style: line.style, text: line.text, x: left ? x0 : Math.round((area.left + area.right) / 2), y: y + step / 2, height, shadow: line.size.shadow });
    y += step;
  });
  if (bar && left) parts.unshift({ kind: "bar", x: area.left, y: 0, width: bar.width, height: y, vertical: true });
  else if (bar) {
    y += Math.round(0.35 * main.font);
    const height = Math.max(2, Math.round(0.08 * main.font));
    parts.push({ kind: "bar", x: Math.round((area.left + area.right) / 2), y, width: Math.round(1.2 * main.font), height, vertical: false });
    y += height;
  }

  const top = area.top + pad(main) + style.position * Math.max(0, area.bottom - area.top - y - 2 * pad(main));
  return parts.map((part) => ({ ...part, y: tenth(part.y + top) }));
}

/** ASS's transparency for a color, or for a transparency, at an opacity: 00 opaque, FF clear. */
function alpha(hex: string | number, opacity: number): string {
  const base = typeof hex === "number" ? hex : Number.parseInt(assColor(hex).alpha, 16);
  return `&H${Math.round(255 - (255 - base) * opacity).toString(16).toUpperCase().padStart(2, "0")}&`;
}

/** A part's override tags and text at a look, or null when nothing of it shows. */
function partEvent(part: Part, look: Look, style: TitleStyle, frame: Frame): string | null {
  if (look.opacity <= 0 || look.rise >= 1 || look.shown <= 0) return null;
  if (part.kind === "bar") {
    const drop = look.rise * part.height;
    const tags = [`\\an${part.vertical ? 7 : 8}`, `\\pos(${part.x},${tenth(part.y + drop)})`];
    if (look.rise > 0) tags.push(`\\clip(0,${part.y},${frame.width},${tenth(part.y + part.height)})`);
    if (look.shown < 1) tags.push(part.vertical ? `\\fscy${tenth(100 * look.shown)}` : `\\fscx${tenth(100 * look.shown)}`);
    if (look.opacity < 1) tags.push(`\\1a${alpha(style.accent!, look.opacity)}`);
    return `{${tags.join("")}\\p1}m 0 0 l ${part.width} 0 ${part.width} ${part.height} 0 ${part.height}{\\p0}`;
  }
  const slot = part.height + part.shadow;
  const tags = ["\\q2", `\\pos(${part.x},${tenth(part.y + look.rise * slot)})`];
  if (look.rise > 0) tags.push(`\\clip(0,${tenth(part.y - part.height / 2)},${frame.width},${tenth(part.y + part.height / 2 + part.shadow)})`);
  if (look.opacity < 1) {
    const fill = part.style === "Title" ? style.color : style.subtitle_color;
    tags.push(`\\1a${alpha(fill, look.opacity)}\\3a${alpha(style.box ?? style.outline_color, look.opacity)}\\4a${alpha(0x80, look.opacity)}`);
  }
  const letters = [...plainText(part.text)];
  const shown = Math.round(look.shown * letters.length);
  if (shown === 0) return null;
  const text = shown < letters.length ? `${letters.slice(0, shown).join("")}{\\alpha&HFF&}${letters.slice(shown).join("")}` : letters.join("");
  return `{${tags.join("")}}${text}`;
}

export interface TitleFile {
  ass: string;
  /** How many frames it lasts. */
  frames: number;
  /** The frames, from its first, in which it stands still: in place after the way in, until the way out. */
  still: { from: number; to: number };
  /** Its lines of text, as they are broken. */
  lines: string[];
}

/** A title as an ASS file the size of the frame, `frames` long; by default long enough to read it twice. */
export function titleAss(title: { text: string; subtitle?: string }, style: TitleStyle, animation: string, frame: Frame, frames?: number): TitleFile {
  if (!Object.hasOwn(ANIMATIONS, animation)) throw new Error(`There is no animation "${animation}". The animations are ${ANIMATION_NAMES.join(", ")}.`);
  const { enter, exit }: { enter: Motion; exit: Motion } = ANIMATIONS[animation as AnimationName];
  const parts = layout(title, style, frame);
  const letters = parts.map((part) => (part.kind === "line" ? [...part.text].length : 0));
  // The way out goes in the opposite order: the last part in is the first out.
  const timings = { enter: enter.timing(letters), exit: exit.timing(letters.toReversed()).toReversed() };
  const span = (list: Timing[]) => Math.max(...list.map((timing) => timing.delay + timing.seconds));
  const words = `${title.text} ${title.subtitle ?? ""}`.split(/\s+/).filter(Boolean).length;
  const length = frames ?? Math.round((span(timings.enter) + 2 + words / 3 + span(timings.exit)) * frame.fps);
  const seconds = length / frame.fps;
  // The animations take at most 60% of a short title between them.
  const scale = Math.min(1, (0.6 * seconds) / (span(timings.enter) + span(timings.exit)));
  const exitAt = seconds - scale * span(timings.exit);
  // To a thousandth, so rounding errors don't split a still part into events that look the same.
  const progress = (t: number, timing: Timing) => Math.round(1000 * Math.min(1, Math.max(0, (t - scale * timing.delay) / (scale * timing.seconds)))) / 1000;
  const firstFrameFrom = (seconds: number) => Math.ceil(seconds * frame.fps - 0.5 - 1e-9);

  const events: string[] = [];
  parts.forEach((part, i) => {
    let run: { text: string | null; from: number } = { text: null, from: 0 };
    const close = (to: number) => {
      const layer = part.kind === "bar" ? 0 : 1;
      const styleName = part.kind === "bar" ? "Accent" : part.style;
      if (run.text !== null) events.push(`Dialogue: ${layer},${assTime(run.from, frame.fps)},${assTime(to, frame.fps)},${styleName},,0,0,0,,${run.text}`);
    };
    for (let f = 0; f < length; f += 1) {
      // Frame f shows the moment (f + 0.5) / fps, so the first and the last frame show a little of the title.
      const t = (f + 0.5) / frame.fps;
      const look =
        t >= exitAt ? exit.look(1 - progress(t - exitAt, timings.exit[i]!)) : enter.look(progress(t, timings.enter[i]!));
      const text = partEvent(part, { opacity: 1, rise: 0, shown: 1, ...look }, style, frame);
      if (text === run.text) continue;
      close(f);
      run = { text, from: f };
    }
    close(length);
  });

  const area = safeArea(frame);
  const margins = { left: Math.round(area.left), right: Math.round(frame.width - area.right) };
  const main = sizes(style, frame);
  const sub = sizes({ ...style, size: style.subtitle_size }, frame);
  const textStyle = (name: string, fontName: string, size: typeof main, fill: string) =>
    assStyle(name, {
      font: fontName,
      size: size.font,
      color: fill,
      border: style.box ?? style.outline_color,
      bold: style.bold,
      box: style.box !== null,
      outline: size.outline,
      shadow: size.shadow,
      alignment: style.align === "left" ? 4 : 5,
      margins,
    });
  const styles = [textStyle("Title", style.font, main, style.color), textStyle("Subtitle", style.subtitle_font, sub, style.subtitle_color)];
  if (style.accent) {
    styles.push(assStyle("Accent", { font: style.font, size: main.font, color: style.accent, border: style.accent, bold: false, box: false, outline: 0, shadow: 0, alignment: 7, margins }));
  }
  return {
    ass: assFile("Title", frame, styles, events),
    frames: length,
    still: { from: firstFrameFrom(scale * span(timings.enter)), to: firstFrameFrom(exitAt) },
    lines: parts.flatMap((part) => (part.kind === "line" ? [part.text] : [])),
  };
}
