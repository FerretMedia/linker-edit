// reframe's arithmetic: how far to zoom and move a clip so its picture fills a frame of another shape, with its
// subject as near the middle as the picture allows.

export interface Size {
  width: number;
  height: number;
}

/** A point in a clip's picture, as fractions of its width and height from the top left: 0.5, 0.5 is the middle. */
export interface Point {
  x: number;
  y: number;
}

export const MIDDLE: Point = { x: 0.5, y: 0.5 };

export const SHAPES = {
  vertical: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
} satisfies Record<string, Size>;

export type Shape = keyof typeof SHAPES;

/** What Resolve does with a picture of another size than the timeline's (its timelineInputResMismatchBehavior), per axis. */
const SIZING = {
  scaleToCrop: (x, y) => [Math.max(x, y), Math.max(x, y)],
  scaleToFit: (x, y) => [Math.min(x, y), Math.min(x, y)],
  centerCrop: () => [1, 1],
  stretch: (x, y) => [x, y],
} satisfies Record<string, (x: number, y: number) => [number, number]>;

export type InputSizing = keyof typeof SIZING;

/** Resolve's setting as the timeline reports it; Resolve's own default when it reports none. */
export function inputSizing(value: unknown): InputSizing {
  return typeof value === "string" && Object.hasOwn(SIZING, value) ? (value as InputSizing) : "scaleToFit";
}

/** A clip's Resolution as Resolve gives it ("1920x1080"); null for clips without a picture size, such as titles. */
export function parseResolution(value: unknown): Size | null {
  const match = typeof value === "string" ? /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(value) : null;
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Clip properties by Resolve's names: Pan and Tilt in timeline pixels, right and up positive. */
export interface Framing {
  ZoomX: number;
  ZoomY: number;
  Pan: number;
  Tilt: number;
}

/** Above 1 the picture is enlarged, and soft. */
export function enlargement(source: Size, frame: Size): number {
  return Math.max(frame.width / source.width, frame.height / source.height);
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places || 0;

export function frameClip(source: Size, frame: Size, sizing: InputSizing, subject: Point = MIDDLE): Framing {
  const fill = enlargement(source, frame);
  const [x, y] = SIZING[sizing](frame.width / source.width, frame.height / source.height);
  const width = source.width * fill;
  const height = source.height * fill;
  const clamp = (value: number, room: number) => Math.min(room, Math.max(-room, value));
  return {
    ZoomX: round(fill / x, 4),
    ZoomY: round(fill / y, 4),
    Pan: round(clamp((0.5 - subject.x) * width, (width - frame.width) / 2), 2),
    Tilt: round(clamp((subject.y - 0.5) * height, (height - frame.height) / 2), 2),
  };
}
