// Text designs: the look and motion of Linker-Edit's Fusion titles, lower thirds and title cards. The stock designs
// are built in; an agent saves its own with save_design, as JSON next to the .setting Resolve lists under "Linker AI"
// in its Effects library. The fields are both the save_design schema and the check on what an agent passes.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** "#RRGGBB", or "#RRGGBBAA" with an opacity, in capitals. */
export type Color = string & { readonly __color: unique symbol };

export type Easing = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "overshoot";
export type Direction = "below" | "above" | "left" | "right";

/** By a share of the frame's shorter side, or from behind the edge of its own place, hidden until it moves. */
export type Slide = { from: Direction; distance: number } | { from: Direction; edge: true };

/** How a design comes in or goes out: effects Fusion animates natively, together. No effects: it cuts in or out. */
export interface Motion {
  fade: boolean;
  slide: Slide | null;
  /** Grows from this size on the way in, or shrinks to it on the way out; 1, its own size, doesn't scale. */
  scale: number;
  /** Text+ Write On: types in letter by letter on the way in, and back out on the way out; draws the accent. */
  write_on: boolean;
  /** How long each part takes, in seconds. */
  seconds: number;
  easing: Easing;
  /** Seconds between one part and the next: the accent, the text and the subtitle. */
  stagger: number;
}

export interface TitleDesign {
  kind: "title";
  name: string;
  /** A font family installed on this computer. Resolve brings Open Sans. */
  font: string;
  bold: boolean;
  /** The text's size as a share of the frame's shorter side. */
  size: number;
  uppercase: boolean;
  color: Color;
  /** The outline's width as a share of size, 0 for none; with a box, the box's margin around the text. */
  outline: number;
  outline_color: Color;
  shadow: boolean;
  /** A box behind each line, in this color, instead of the outline; null for none. */
  box: Color | null;
  /** Where it sits in the part of the frame that is safe for text: 0 at its top, 1 at its bottom. */
  position: number;
  /** left: a lower third, with the accent as a bar beside it. center: a title card, with the accent as a line under it. */
  align: "left" | "center";
  accent: Color | null;
  /** The smaller line under the text: a lower third's role. */
  subtitle_font: string;
  subtitle_size: number;
  subtitle_color: Color;
  enter: Motion;
  exit: Motion;
}

export type TextDesign = TitleDesign;

const NONE: Motion = { fade: false, slide: null, scale: 1, write_on: false, seconds: 0, easing: "linear", stagger: 0 };

/** Named motions to start from, for the way in and the way out. */
export const MOTIONS = {
  // Each part rises into place from behind its own edge, one after another, and drops away at the end.
  slide: {
    enter: { ...NONE, slide: { from: "below", edge: true }, seconds: 0.5, easing: "ease_out", stagger: 0.1 },
    exit: { ...NONE, slide: { from: "below", edge: true }, seconds: 0.35, easing: "ease_in", stagger: 0.05 },
  },
  fade: {
    enter: { ...NONE, fade: true, seconds: 0.4 },
    exit: { ...NONE, fade: true, seconds: 0.4 },
  },
  // Types in letter by letter, a part at a time, and fades out.
  typewriter: {
    enter: { ...NONE, write_on: true, seconds: 0.6, stagger: 0.6 },
    exit: { ...NONE, fade: true, seconds: 0.3 },
  },
  // Pops in a little too big and settles; goes at once.
  pop: {
    enter: { ...NONE, fade: true, scale: 0.8, seconds: 0.2, easing: "overshoot" },
    exit: NONE,
  },
  none: { enter: NONE, exit: NONE },
} satisfies Record<string, { enter: Motion; exit: Motion }>;

type MotionName = keyof typeof MOTIONS;
const MOTION_NAMES = Object.keys(MOTIONS) as MotionName[];

const color = (hex: string) => hex as Color;

export const STOCK = {
  lower_third: {
    kind: "title",
    name: "lower_third",
    font: "Open Sans",
    bold: true,
    size: 0.06,
    uppercase: false,
    color: color("#FFFFFF"),
    outline: 0.03,
    outline_color: color("#000000"),
    shadow: true,
    box: null,
    position: 0.85,
    align: "left",
    accent: color("#FFD400"),
    subtitle_font: "Open Sans",
    subtitle_size: 0.038,
    subtitle_color: color("#FFFFFF"),
    ...MOTIONS.slide,
  },
  title: {
    kind: "title",
    name: "title",
    font: "Open Sans",
    bold: true,
    size: 0.09,
    uppercase: true,
    color: color("#FFFFFF"),
    outline: 0.04,
    outline_color: color("#000000"),
    shadow: true,
    box: null,
    position: 0.5,
    align: "center",
    accent: null,
    subtitle_font: "Open Sans",
    subtitle_size: 0.04,
    subtitle_color: color("#FFFFFF"),
    ...MOTIONS.slide,
  },
} satisfies Record<string, TextDesign>;

export type StockName = keyof typeof STOCK;
export const STOCK_NAMES = Object.keys(STOCK) as StockName[];

// Fields: each one's schema for the agent, and the check that turns what it passed into a value.

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

interface Field<T> {
  schema: Record<string, unknown>;
  /** The value, or why it isn't one. */
  parse: (value: unknown) => T | Problem;
}

class Problem {
  readonly error: string;
  constructor(error: string) {
    this.error = error;
  }
}

const number = (min: number, max: number, description: string): Field<number> => ({
  schema: { type: "number", description: `${description} ${min} to ${max}.` },
  parse: (value) => (typeof value === "number" && value >= min && value <= max ? value : new Problem(`is a number from ${min} to ${max}`)),
});

const flag = (description: string): Field<boolean> => ({
  schema: { type: "boolean", description },
  parse: (value) => (typeof value === "boolean" ? value : new Problem("is true or false")),
});

const oneOf = <T extends string>(values: readonly T[], description: string): Field<T> => ({
  schema: { type: "string", enum: values, description },
  parse: (value) => (values.includes(value as T) ? (value as T) : new Problem(`is one of ${values.join(", ")}`)),
});

const hex = (description: string): Field<Color> => ({
  schema: { type: "string", description: `${description} "#RRGGBB", or "#RRGGBBAA" with an opacity.` },
  parse: (value) => (typeof value === "string" && HEX.test(value) ? color(value.toUpperCase()) : new Problem('is a color like "#FFD400"')),
});

const hexOrNone = (description: string): Field<Color | null> => ({
  schema: { type: "string", description: `${description} "#RRGGBB" or "#RRGGBBAA", or "none".` },
  parse: (value) => (value === null || value === "none" ? null : hex("").parse(value)),
});

const font = (description: string): Field<string> => ({
  schema: { type: "string", description: `${description} It must be installed on this computer; Resolve brings Open Sans.` },
  parse: (value) => (typeof value === "string" && value.trim() && value.length <= 100 ? value.trim() : new Problem("is a font family's name")),
});

const DIRECTIONS = ["below", "above", "left", "right"] as const;
const EASINGS = ["linear", "ease_in", "ease_out", "ease_in_out", "overshoot"] as const;

const MOTION_FIELDS: { [K in keyof Motion]: Field<Motion[K]> } = {
  fade: flag("Fades."),
  slide: {
    schema: {
      type: "object",
      description: 'Moves in from a direction, or out to it: by distance, or from behind the edge of its own place, hidden until it moves: {"from": "below", "edge": true}. {"from": "none"} for no slide.',
      properties: {
        from: { type: "string", enum: [...DIRECTIONS, "none"] },
        distance: { type: "number", description: "A share of the frame's shorter side, 0.01 to 1." },
        edge: { type: "boolean" },
      },
      additionalProperties: false,
    },
    parse: (value) => {
      const { from, distance, edge, ...rest } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
      if (value === null || (from === "none" && distance === undefined && edge === undefined && Object.keys(rest).length === 0)) return null;
      const direction = DIRECTIONS.includes(from as Direction) && Object.keys(rest).length === 0 ? (from as Direction) : null;
      if (direction && edge === true && distance === undefined) return { from: direction, edge: true };
      if (direction && edge === undefined && typeof distance === "number" && distance >= 0.01 && distance <= 1) return { from: direction, distance };
      return new Problem(`is {"from": ${DIRECTIONS.join(" | ")}, and "distance": 0.01 to 1 or "edge": true}, or {"from": "none"}`);
    },
  },
  scale: {
    schema: { type: "number", description: "Grows from this size on the way in, or shrinks to it on the way out: 0 to 3. 1, its own size, for no scaling." },
    parse: (value) => (typeof value === "number" && value >= 0 && value <= 3 ? value : new Problem("is a size from 0 to 3")),
  },
  write_on: flag("Types the text in letter by letter (on the way out, back out), and draws the accent."),
  seconds: number(0, 3, "How long each part takes, in seconds;"),
  easing: oneOf(EASINGS, "The pace. overshoot goes a little past and settles back, on a slide or a scale."),
  stagger: number(0, 2, "Seconds between one part and the next (accent, text, subtitle); the way out goes the other way round;"),
};

/** Changes to the design's own motion, or to a named one, as a function of the design's. */
const motion = (word: "enter" | "exit"): Field<(base: Motion) => Motion> => ({
  schema: {
    type: "object",
    description: `How it ${word === "enter" ? "comes in" : "goes out"}: changes to this design's, or with motion, to a named one (${MOTION_NAMES.join(", ")}).`,
    properties: {
      motion: { type: "string", enum: MOTION_NAMES, description: "Start from this motion instead of the design's." },
      ...Object.fromEntries(Object.entries<Field<unknown>>(MOTION_FIELDS).map(([key, field]) => [key, field.schema])),
    },
    additionalProperties: false,
  },
  parse: (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return new Problem('is an object: {"motion": "fade"}, or effects such as {"seconds": 0.8}');
    const { motion: named, ...rest } = value as Record<string, unknown>;
    if (named !== undefined && !Object.hasOwn(MOTIONS, named as string)) return new Problem(`motion is one of ${MOTION_NAMES.join(", ")}`);
    const changed = changes(MOTION_FIELDS, rest, `a field of ${word}`);
    if (changed instanceof Problem) return changed;
    return (base) => ({ ...(named === undefined ? base : MOTIONS[named as MotionName][word]), ...changed });
  },
});

const DESIGN_FIELDS: { [K in Exclude<keyof TitleDesign, "kind" | "name">]: Field<TitleDesign[K] | ((base: TitleDesign[K]) => TitleDesign[K])> } = {
  font: font("Font family."),
  bold: flag("Bold."),
  size: number(0.02, 0.25, "Font size as a share of the frame's shorter side;"),
  uppercase: flag("All capitals."),
  color: hex("Text color:"),
  outline: number(0, 0.5, "Outline width as a share of size, 0 for none; with a box, the box's margin around the text;"),
  outline_color: hex("Outline color:"),
  shadow: flag("A shadow under the text."),
  box: hexOrNone("A box behind each line instead of an outline:"),
  position: number(0, 1, "Where in the part of the frame that is safe for text: 0 its top, 1 its bottom;"),
  align: oneOf(["left", "center"] as const, "left: a lower third, its accent a bar beside it. center: a title card, its accent a line under it."),
  accent: hexOrNone("The accent's color:"),
  subtitle_font: font("The subtitle's font family."),
  subtitle_size: number(0.02, 0.25, "The subtitle's font size as a share of the frame's shorter side;"),
  subtitle_color: hex("The subtitle's color:"),
  enter: motion("enter"),
  exit: motion("exit"),
};

/** Checks each field of an object of changes: their values, or every problem at once. */
function changes<T>(fields: { [K in keyof T]: Field<T[K]> }, value: unknown, what: string): Partial<T> | Problem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return new Problem("is an object");
  const problems: string[] = [];
  const values: Partial<T> = {};
  for (const [key, given] of Object.entries(value)) {
    const field = Object.hasOwn(fields, key) ? fields[key as keyof T] : undefined;
    if (!field) {
      problems.push(`${key} isn't ${what}; they are ${Object.keys(fields).join(", ")}`);
      continue;
    }
    const parsed = field.parse(given);
    if (parsed instanceof Problem) problems.push(`${key} ${parsed.error}`);
    else values[key as keyof T] = parsed;
  }
  return problems.length ? new Problem(problems.join(". ")) : values;
}

/** save_design's fields besides name and based_on. */
export const DESIGN_SCHEMA = Object.fromEntries(Object.entries<Field<unknown>>(DESIGN_FIELDS).map(([key, field]) => [key, field.schema]));

/** A design with changes on top, checked field by field. Throws a message for the agent when one is wrong. */
export function changeDesign(base: TextDesign, name: string, given: unknown): TextDesign {
  const changed = changes(DESIGN_FIELDS, given, "a design field");
  if (changed instanceof Problem) throw new Error(`${changed.error}.`);
  const design: Record<string, unknown> = { ...base, name };
  for (const [key, value] of Object.entries(changed)) design[key] = typeof value === "function" ? (value as (motion: unknown) => unknown)(base[key as keyof TextDesign]) : value;
  return design as unknown as TextDesign;
}

// Saved designs: <name>.json, and the <name>.setting Resolve lists, in Linker-Edit's folder of Resolve's titles.

export const DESIGNS_FOLDER = "Linker AI";

/** Resolve's folder for the user's own Edit page titles on this computer. */
export function fusionTitlesDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (platform === "win32") {
    return path.win32.join(env.APPDATA ?? path.win32.join(home, "AppData", "Roaming"), "Blackmagic Design", "DaVinci Resolve", "Support", "Fusion", "Templates", "Edit", "Titles");
  }
  const fusion = platform === "darwin" ? ["Library", "Application Support", "Blackmagic Design", "DaVinci Resolve", "Fusion"] : [".local", "share", "DaVinciResolve", "Fusion"];
  return path.posix.join(home, ...fusion, "Templates", "Edit", "Titles");
}

/** A design's name: Resolve shows it in its Effects library, so it is its files' name too. */
export function designName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 60 || /[\\/:*?"<>|]/.test(name) || name.startsWith(".")) {
    throw new Error('name is up to 60 characters, without \\ / : * ? " < > | and not starting with a dot: Resolve shows it in its Effects library.');
  }
  return name;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The designs saved in titlesDir. A file that isn't one is left out. */
export function savedDesigns(titlesDir: string): TextDesign[] {
  const dir = path.join(titlesDir, DESIGNS_FOLDER);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort() : [];
  return files.flatMap((file) => {
    try {
      const { kind, name, ...fields } = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Record<string, unknown>;
      return kind === "title" ? [changeDesign(STOCK.lower_third, designName(name), fields)] : [];
    } catch {
      return [];
    }
  });
}

/** A stock or saved design by name, in any case. Throws a message that lists the designs there are. */
export function findDesign(titlesDir: string, name: string): TextDesign {
  const all = [...Object.values<TextDesign>(STOCK), ...savedDesigns(titlesDir)];
  const found = all.find((design) => sameName(design.name, name));
  if (!found) throw new Error(`There is no design "${name}". The designs are ${all.map((design) => design.name).join(", ")}.`);
  return found;
}

/** Writes a design and its .setting, in place of one of the same name in any case. Returns the two files. */
export function saveDesign(titlesDir: string, design: TextDesign, setting: string): { json: string; setting: string } {
  const dir = path.join(titlesDir, DESIGNS_FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    const base = file.replace(/\.(json|setting)$/, "");
    if (base !== file && base !== design.name && sameName(base, design.name)) fs.rmSync(path.join(dir, file));
  }
  const write = (file: string, text: string) => {
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
    return file;
  };
  return {
    json: write(path.join(dir, `${design.name}.json`), `${JSON.stringify(design, null, 2)}\n`),
    setting: write(path.join(dir, `${design.name}.setting`), setting),
  };
}
