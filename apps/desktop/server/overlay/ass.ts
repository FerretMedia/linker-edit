// Captions as an ASS subtitle file, the format libass renders: one event per state of a caption (which word is being
// said), placed inside the part of the frame where nothing covers it.
import type { Caption, CaptionLimits, Word } from "./captions.ts";
import type { CaptionStyle } from "./style.ts";

export interface Frame {
  width: number;
  height: number;
  fps: number;
}

export interface CaptionsFile {
  ass: string;
  /** The timeline frame the captions start at, counted from the timeline's first frame. */
  from: number;
  /** How many frames they last. */
  frames: number;
}

// The average width of a character as a share of the font size: Montserrat measures 0.35 and 0.42, and other fonts
// get a little room. libass wraps a line that still doesn't fit.
const CHAR_WIDTH = { lower: 0.38, upper: 0.46 };

/**
 * Where text can go. On a phone the app's buttons cover the bottom fifth, the top tenth and the right edge, so vertical
 * video keeps to the middle; other frames keep inside the middle 90%.
 */
export function safeArea({ width, height }: Frame) {
  return height > width
    ? { left: 0.14 * width, right: 0.86 * width, top: 0.1 * height, bottom: 0.8 * height }
    : { left: 0.05 * width, right: 0.95 * width, top: 0.05 * height, bottom: 0.95 * height };
}

/** A style's font size, outline and shadow in pixels. */
export function sizes(style: Pick<CaptionStyle, "size" | "outline" | "shadow">, frame: Frame) {
  const font = Math.round(style.size * Math.min(frame.width, frame.height));
  const tenth = (value: number) => Math.round(value * 10) / 10;
  return { font, outline: tenth(style.outline * font), shadow: tenth(style.shadow * font) };
}

/** How many words and lines fit, and how many characters on a line. */
export function captionLimits(style: CaptionStyle, frame: Frame): CaptionLimits {
  const area = safeArea(frame);
  const { font, outline } = sizes(style, frame);
  return { words: style.words, lines: style.lines, chars: lineChars(area.right - area.left - 2 * outline, font, style.uppercase) };
}

/** How many characters of a font size fit in a width. */
export function lineChars(width: number, font: number, uppercase: boolean): number {
  return Math.max(1, Math.floor(width / (font * (uppercase ? CHAR_WIDTH.upper : CHAR_WIDTH.lower))));
}

/** "#RRGGBBAA" as ASS writes it: &HAABBGGRR, with AA counting transparency instead of opacity. */
export function assColor(hex: string): { color: string; alpha: string } {
  const pair = (at: number) => hex.slice(at, at + 2).toUpperCase();
  const opacity = hex.length === 9 ? Number.parseInt(hex.slice(7), 16) : 255;
  return { color: `${pair(5)}${pair(3)}${pair(1)}`, alpha: (255 - opacity).toString(16).toUpperCase().padStart(2, "0") };
}

const styleColor = (hex: string) => {
  const { color, alpha } = assColor(hex);
  return `&H${alpha}${color}`;
};

/** A frame's time, rounded down to the hundredth of a second ASS counts in, so the frame shows the event. */
export function assTime(frame: number, fps: number): string {
  const hundredths = Math.floor((frame / fps) * 100 + 1e-6);
  const h = Math.floor(hundredths / 360_000);
  const m = Math.floor(hundredths / 6000) % 60;
  const s = Math.floor(hundredths / 100) % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(hundredths % 100).padStart(2, "0")}`;
}

// Braces start ASS tags and a backslash starts an escape.
export const plainText = (text: string) => text.replaceAll("\\", "/").replaceAll("{", "(").replaceAll("}", ")");

const POP = "\\fscx80\\fscy80\\t(0,80,\\fscx108\\fscy108)\\t(80,160,\\fscx100\\fscy100)";

/** A caption's lines while word `now` is being said (-1: no word stands out). */
function captionLines(lines: Word[][], now: number, style: CaptionStyle): string[] {
  const tint = (hex: string) => {
    const { color, alpha } = assColor(hex);
    const withAlpha = style.color.length === 9 || (style.highlight?.length ?? 0) === 9;
    return `\\1c&H${color}&${withAlpha ? `\\1a&H${alpha}&` : ""}`;
  };
  let index = 0;
  return lines.map((line) =>
    line
      .map((word, place) => {
        const i = index++;
        let text = plainText(style.uppercase ? word.text.toUpperCase() : word.text);
        if (i === now && style.highlight) text = `{${tint(style.highlight)}}${text}{${tint(style.color)}}`;
        // Words still to come keep their place, so the line doesn't move as they appear.
        if (style.reveal && now >= 0 && i > now && (i === now + 1 || place === 0)) text = `{\\alpha&HFF&}${text}`;
        return text;
      })
      .join(" "),
  );
}

/** The captions as an ASS file the size of the frame, timed from the first caption's first frame. */
export function captionsAss(captions: Caption[], style: CaptionStyle, frame: Frame): CaptionsFile {
  if (captions.length === 0) throw new Error("There are no captions to write.");
  const { fps } = frame;
  const from = Math.round(captions[0]!.start * fps);
  const at = (seconds: number) => Math.round(seconds * fps) - from;
  const area = safeArea(frame);
  const size = sizes(style, frame);
  const x = Math.round((area.left + area.right) / 2);
  // Each line is its own event, so the boxes of two lines stack instead of overlapping.
  const gap = style.box ? size.font + 2 * size.outline : size.font;

  const events: string[] = [];
  for (const caption of captions) {
    // Captions keep to the safe area whatever their number of lines.
    const half = (caption.lines.length * gap) / 2 + (style.box ? 0 : size.outline);
    const middle = area.top + half + style.position * Math.max(0, area.bottom - area.top - 2 * half);
    const ys = caption.lines.map((_, i) => Math.round(middle + (i - (caption.lines.length - 1) / 2) * gap));
    const words = caption.lines.flat();
    const states =
      style.highlight || style.reveal
        ? words.map((word, i) => ({ now: i, start: i ? word.start : caption.start, end: words[i + 1]?.start ?? caption.end }))
        : [{ now: -1, start: caption.start, end: caption.end }];
    let first = true;
    for (const state of states) {
      const start = at(state.start);
      const end = at(state.end);
      if (end <= start) continue;
      const time = `${assTime(start, fps)},${assTime(end, fps)}`;
      captionLines(caption.lines, state.now, style).forEach((text, i) => {
        events.push(`Dialogue: 0,${time},Caption,,0,0,0,,{\\pos(${x},${ys[i]})${first && style.pop ? POP : ""}}${text}`);
      });
      first = false;
    }
  }

  const ass = assFile("Captions", frame, [
    assStyle("Caption", {
      font: style.font,
      size: size.font,
      color: style.color,
      border: style.box ?? style.outline_color,
      bold: style.bold,
      box: style.box !== null,
      outline: size.outline,
      shadow: size.shadow,
      alignment: 5,
      margins: { left: Math.round(area.left), right: Math.round(frame.width - area.right) },
    }),
  ], events);
  return { ass, from, frames: at(captions.at(-1)!.end) };
}

/** One line of an ASS file's styles. */
export function assStyle(
  name: string,
  style: {
    font: string;
    size: number;
    color: string;
    /** The outline's color, or the box's. */
    border: string;
    bold: boolean;
    box: boolean;
    outline: number;
    shadow: number;
    /** Where \pos anchors the text, as on a keypad: 4 its left middle, 5 its middle. */
    alignment: number;
    margins: { left: number; right: number };
  },
): string {
  return [
    `Style: ${name}`,
    style.font,
    style.size,
    styleColor(style.color),
    "&H000000FF",
    styleColor(style.border),
    "&H80000000",
    style.bold ? -1 : 0,
    0,
    0,
    0,
    100,
    100,
    0,
    0,
    style.box ? 3 : 1,
    style.outline,
    style.shadow,
    style.alignment,
    style.margins.left,
    style.margins.right,
    0,
    1,
  ].join(",");
}

/** An ASS file the size of the frame. */
export function assFile(what: string, frame: Frame, styles: string[], events: string[]): string {
  return [
    "[Script Info]",
    `; ${what} by Linker-Edit`,
    "ScriptType: v4.00+",
    `PlayResX: ${frame.width}`,
    `PlayResY: ${frame.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: None",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...styles,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}
