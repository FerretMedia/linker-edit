// Named styles an agent picks from, and the changes a brand's rules make to one. Every field can be changed, and a
// style's fields are both the tool's schema for those changes and the check on them. Caption styles live here.

export interface CaptionStyle {
  /** A font family: Montserrat and Montserrat Black come with Linker-Edit; others must be installed. */
  font: string;
  bold: boolean;
  /** The font size as a share of the frame's shorter side. */
  size: number;
  uppercase: boolean;
  /** Colors are "#RRGGBB", or "#RRGGBBAA" with an opacity. */
  color: string;
  /** The word being said, in this color; null leaves it in color. */
  highlight: string | null;
  /** The outline's width as a share of size; with a box, the box's margin around the text. */
  outline: number;
  outline_color: string;
  /** The shadow's distance as a share of size. */
  shadow: number;
  /** A box behind each line, in this color, instead of the outline; null for none. */
  box: string | null;
  /** Where captions sit in the part of the frame that is safe for text: 0 at its top, 1 at its bottom. */
  position: number;
  /** The most words on screen at once. */
  words: number;
  /** The most lines on screen at once. */
  lines: number;
  /** Words appear as they are said. */
  reveal: boolean;
  /** Each caption pops in. */
  pop: boolean;
}

export const CAPTION_STYLES = {
  clean: {
    font: "Montserrat",
    bold: true,
    size: 0.065,
    uppercase: false,
    color: "#FFFFFF",
    highlight: null,
    outline: 0.06,
    outline_color: "#000000",
    shadow: 0.04,
    box: null,
    position: 1,
    words: 10,
    lines: 2,
    reveal: false,
    pop: false,
  },
  highlight: {
    font: "Montserrat Black",
    bold: true,
    size: 0.09,
    uppercase: true,
    color: "#FFFFFF",
    highlight: "#FFD400",
    outline: 0.09,
    outline_color: "#000000",
    shadow: 0.05,
    box: null,
    position: 0.85,
    words: 4,
    lines: 1,
    reveal: false,
    pop: false,
  },
  pop: {
    font: "Montserrat Black",
    bold: true,
    size: 0.11,
    uppercase: true,
    color: "#FFFFFF",
    highlight: "#39FF6A",
    outline: 0.1,
    outline_color: "#000000",
    shadow: 0.06,
    box: null,
    position: 0.65,
    words: 3,
    lines: 1,
    reveal: false,
    pop: true,
  },
  boxed: {
    font: "Montserrat",
    bold: true,
    size: 0.065,
    uppercase: false,
    color: "#FFFFFF",
    highlight: null,
    outline: 0.25,
    outline_color: "#000000",
    shadow: 0,
    box: "#000000B3",
    position: 1,
    words: 7,
    lines: 2,
    reveal: false,
    pop: false,
  },
} satisfies Record<string, CaptionStyle>;

export type CaptionStyleName = keyof typeof CAPTION_STYLES;

export const CAPTION_STYLE_NAMES = Object.keys(CAPTION_STYLES) as CaptionStyleName[];

const COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

interface Field<T> {
  schema: { type: string; description: string; enum?: readonly string[] };
  /** The value, or why it isn't one. */
  parse: (value: unknown) => T | { error: string };
}

export type Fields<S> = { [K in keyof S]: Field<S[K]> };

export const number = (min: number, max: number, description: string): Field<number> => ({
  schema: { type: "number", description: `${description} ${min} to ${max}.` },
  parse: (value) => (typeof value === "number" && value >= min && value <= max ? value : { error: `is a number from ${min} to ${max}` }),
});

const count = (max: number, description: string): Field<number> => ({
  schema: { type: "integer", description: `${description} 1 to ${max}.` },
  parse: (value) => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max ? (value as number) : { error: `is a whole number from 1 to ${max}` }),
});

const flag = (description: string): Field<boolean> => ({
  schema: { type: "boolean", description },
  parse: (value) => (typeof value === "boolean" ? value : { error: "is true or false" }),
});

export const choice = <T extends string>(values: readonly T[], description: string): Field<T> => ({
  schema: { type: "string", enum: values, description },
  parse: (value) => (values.includes(value as T) ? (value as T) : { error: `is one of ${values.join(", ")}` }),
});

export const color = (description: string): Field<string> => ({
  schema: { type: "string", description: `${description} "#RRGGBB", or "#RRGGBBAA" with an opacity.` },
  parse: (value) => (typeof value === "string" && COLOR.test(value) ? value.toUpperCase() : { error: 'is a color like "#FFD400"' }),
});

export const colorOrNone = (description: string): Field<string | null> => ({
  schema: { type: "string", description: `${description} "#RRGGBB" or "#RRGGBBAA", or "none".` },
  parse: (value) => (value === null || value === "none" ? null : color("").parse(value)),
});

export const font = (description: string): Field<string> => ({
  schema: { type: "string", description: `${description} Montserrat and Montserrat Black come with Linker-Edit; another must be installed on this computer.` },
  // A comma would end the font's field in the subtitle file.
  parse: (value) => (typeof value === "string" && value.trim() && value.length <= 100 && !value.includes(",") ? value.trim() : { error: "is a font family's name" }),
});

/** The fields captions and titles share. */
export const TEXT_FIELDS = {
  font: font("Font family."),
  bold: flag("Bold."),
  size: number(0.02, 0.25, "Font size as a share of the frame's shorter side;"),
  uppercase: flag("All capitals."),
  color: color("Text color:"),
  outline: number(0, 0.5, "Outline width as a share of size; with a box, the box's margin around the text;"),
  outline_color: color("Outline color:"),
  shadow: number(0, 0.3, "Shadow distance as a share of size;"),
  box: colorOrNone("A box behind each line instead of an outline:"),
  position: number(0, 1, "Where in the part of the frame that is safe for text: 0 its top, 1 its bottom;"),
};

const FIELDS: Fields<CaptionStyle> = {
  ...TEXT_FIELDS,
  highlight: colorOrNone("The word being said, in this color:"),
  words: count(20, "Most words on screen at once:"),
  lines: count(3, "Most lines on screen at once:"),
  reveal: flag("Words appear as they are said."),
  pop: flag("Each caption pops in."),
};

/** The schema of a tool's changes to a style. */
export function changesSchema<S>(fields: Fields<S>) {
  return {
    type: "object",
    description: "What the brand's rules change in the style. Every field can be changed.",
    properties: Object.fromEntries(Object.entries<Field<unknown>>(fields).map(([key, field]) => [key, field.schema])),
    additionalProperties: false,
  };
}

/** A named style with changes on top, checked field by field. Throws a message for the agent when one is wrong. */
export function namedStyle<S extends object>(kind: string, styles: Record<string, S>, fields: Fields<S>, name: string, changes: unknown = {}): S {
  if (!Object.hasOwn(styles, name)) throw new Error(`There is no ${kind} "${name}". The styles are ${Object.keys(styles).join(", ")}.`);
  const base = styles[name]!;
  if (changes === undefined || changes === null) return { ...base };
  if (typeof changes !== "object" || Array.isArray(changes)) throw new Error("overrides is an object of style fields to change.");
  const style = { ...base } as Record<string, unknown>;
  const problems: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const field = Object.hasOwn(fields, key) ? (fields as Record<string, Field<unknown>>)[key] : undefined;
    if (!field) {
      problems.push(`${key} isn't a style field; they are ${Object.keys(fields).join(", ")}`);
      continue;
    }
    const parsed = field.parse(value);
    if (parsed && typeof parsed === "object" && "error" in parsed) problems.push(`${key} ${parsed.error}`);
    else style[key] = parsed;
  }
  if (problems.length) throw new Error(`${problems.join(". ")}.`);
  return style as S;
}

/** The schema of add_captions' changes to a style. */
export const STYLE_CHANGES_SCHEMA = changesSchema(FIELDS);

export const captionStyle = (name: string, changes?: unknown): CaptionStyle => namedStyle("caption style", CAPTION_STYLES, FIELDS, name, changes);
