// The agents' graphic tools: typed edits of GIMP files, run by the one GIMP worker. A graphic is a file in the
// project folder: graphics/<name>.xcf to work on, renders/<name>.png to look at, exports/<file>.<ext> to upload.
// Every tool that changes a graphic saves it before it answers, so the user's own GIMP always opens the latest.
import * as fs from "node:fs";
import * as path from "node:path";
import { GRAPHIC_PRESETS, type GraphicPreset } from "./presets.ts";
import { cachedInfo, findTemplate, renderInfo, type Template } from "./templates.ts";
import type { BridgeArgs, BridgeOp, GimpWorker } from "./worker.ts";

export interface Property {
  type: "string" | "number" | "integer" | "boolean" | "object";
  description?: string;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  properties?: Record<string, Property>;
  required?: string[];
}

interface InputSchema {
  type: "object";
  properties: Record<string, Property>;
  required?: string[];
}

/** A tool's input once it matches the tool's schema. */
type Input = Record<string, unknown>;

/** Where a graphic project's graphics are. */
export interface GraphicPlace {
  /** The project's folder. */
  projectDir: string;
  /** The template it changes in place, which is its one graphic; its graphics are in graphics/ otherwise. */
  template?: string;
}

/** A graphic project, as its tools see it. */
export interface GraphicProject extends GraphicPlace {
  /** The templates a graphic here starts from: in Linker-Edit, Your own and its brand's, sub-brand's and series', stacked. */
  templates: readonly Template[];
  /** What list_templates tells the agent when there are none: where the user adds them. Linker-Edit's Brands page by default. */
  noTemplates?: string;
}

export interface GraphicContext extends GraphicProject {
  gimp: GimpWorker;
}

interface Answer {
  result: unknown;
  /** Image files for the agent to see. */
  images?: string[];
}

/** An agent's tool for a program it works in, run with that program's context. */
export interface Tool<Context> {
  name: string;
  description: string;
  inputSchema: InputSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  run: (input: Input, context: Context) => Promise<Answer>;
}

export type GraphicTool = Tool<GraphicContext>;

export const COLOR = "^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$";

const name: Property = { type: "string", description: 'The graphic, by name: "thumbnail" is graphics/thumbnail.xcf.' };
const layer: Property = { type: "string", description: "The layer's name, as graphic_layers lists it." };
export const color = (description: string): Property => ({ type: "string", pattern: COLOR, description: `${description} Like "#ffffff".` });
export const px = (description: string): Property => ({ type: "integer", minimum: -20_000, maximum: 20_000, description });
export const size = (description: string): Property => ({ type: "integer", minimum: 1, maximum: 20_000, description });
export const below: Property = { type: "string", description: "Put it right under this layer, like a shape behind a title." };

/** A file name the tools make, which stays inside its folder. */
export function plainName(value: string, what: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[<>:"/\\|?*\u0000-\u001f]/.test(trimmed) || trimmed.startsWith(".") || trimmed.endsWith(".")) {
    throw new Error(`${what} "${value}" isn't a plain file name: no folders, and no < > : " / \\ | ? *.`);
  }
  return trimmed;
}

function graphicFile(projectDir: string, graphic: string): string {
  return path.join(projectDir, "graphics", `${plainName(graphic.replace(/\.xcf$/i, ""), "The graphic name")}.xcf`);
}

const templateName = (template: string) => path.basename(template, path.extname(template));

/** A graphic's file: graphics/<name>.xcf, or in a project that changes a template, that template and nothing else. */
function graphicPath({ projectDir, template }: GraphicPlace, graphic: string): string {
  if (!template) return graphicFile(projectDir, graphic);
  const name = templateName(template);
  if (graphic.replace(/\.xcf$/i, "").trim().toLowerCase() !== name.toLowerCase()) throw new Error(`This project changes the template "${name}" and no other graphic.`);
  return template;
}

export function existingGraphic(place: GraphicPlace, graphic: string): string {
  const xcf = graphicPath(place, graphic);
  if (!fs.existsSync(xcf)) throw new Error(place.template ? `The template ${xcf} isn't there any more.` : `There is no graphic named "${graphic}". graphic_new makes one.`);
  return xcf;
}

/** A file the agent names to read: absolute, or relative to the project folder and inside it. */
export function inputFile(projectDir: string, file: string): string {
  const resolved = path.resolve(projectDir, file);
  if (!path.isAbsolute(file)) {
    const relative = path.relative(projectDir, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`${file} is outside the project folder.`);
  }
  if (!fs.statSync(resolved, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file at ${file}.`);
  return resolved;
}

/** A template by its name in list_templates, or a GIMP file the agent names. */
function templateFile(value: string, { projectDir, templates }: GraphicProject): string {
  const named = findTemplate(templates, value);
  if (named) return named.file;
  if (!/[\\/]/.test(value) && !/\.xcf$/i.test(value)) throw new Error(`There is no template named "${value}". list_templates lists them.`);
  const file = inputFile(projectDir, value);
  if (!/\.xcf$/i.test(file)) throw new Error("A template is a GIMP file (.xcf).");
  return file;
}

/** The templates list_templates shows the agent as images; past these it says where each preview is. */
const SHOWN_TEMPLATES = 8;

/** Where a tool writes: in the project's folder of that kind, made when missing. */
export function outputFile(projectDir: string, folder: "renders" | "exports", file: string): string {
  fs.mkdirSync(path.join(projectDir, folder), { recursive: true });
  return path.join(projectDir, folder, file);
}

export const shown = (projectDir: string, file: string) => path.relative(projectDir, file).split(path.sep).join("/");

/** Runs the tool's own op on its graphic, with the graphic's path in place of its name. */
function onGraphic(op: BridgeOp, extra: (input: Input, projectDir: string) => BridgeArgs = () => ({})) {
  return async ({ name: graphic, ...input }: Input, context: GraphicContext): Promise<Answer> => {
    const xcf = existingGraphic(context, graphic as string);
    return { result: await context.gimp.call(op, { ...input, ...extra(input, context.projectDir), xcf }) };
  };
}

const tools: GraphicTool[] = [
  {
    name: "graphic_new",
    description:
      "Makes a new graphic (a GIMP file in graphics/) at a preset size, at a width and height, or as a copy of a template, which stays as it is. Returns its layers, like graphic_layers.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'A short file name without extension, like "thumbnail".' },
        preset: { type: "string", enum: Object.keys(GRAPHIC_PRESETS), description: "youtube_thumbnail 1280×720, square 1080×1080, portrait 1080×1350, story 1080×1920." },
        width: size("Instead of a preset, in pixels."),
        height: size("Instead of a preset, in pixels."),
        template: {
          type: "string",
          description: "Instead of a size: a template's name from list_templates, or a GIMP file (.xcf), absolute or relative to the project folder.",
        },
        background: { type: "string", pattern: `${COLOR}|^transparent$`, description: 'With a preset or size: the background color, like "#ffffff" (the default), or "transparent".' },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, context) => {
      const { projectDir, gimp } = context;
      if (context.template) throw new Error(`This project changes the template "${templateName(context.template)}". New graphics are made in a graphic project of their own.`);
      const xcf = graphicFile(projectDir, input.name as string);
      if (fs.existsSync(xcf)) throw new Error(`${shown(projectDir, xcf)} already exists. Change it with the other tools, or pick another name.`);
      const ways = [input.template !== undefined, input.preset !== undefined, input.width !== undefined || input.height !== undefined];
      if (ways.filter(Boolean).length !== 1) throw new Error("Give one of: a template, a preset, or a width and height.");
      fs.mkdirSync(path.dirname(xcf), { recursive: true });
      if (input.template !== undefined) {
        fs.copyFileSync(templateFile(input.template as string, context), xcf, fs.constants.COPYFILE_EXCL);
        return { result: { file: shown(projectDir, xcf), ...(await gimp.call<object>("graphic_layers", { xcf })) } };
      }
      const [width, height] = input.preset ? GRAPHIC_PRESETS[input.preset as GraphicPreset] : [input.width, input.height];
      if (width === undefined || height === undefined) throw new Error("Give both width and height.");
      const layers = await gimp.call<object>("graphic_new", { xcf, width, height, background: input.background ?? "#ffffff" });
      return { result: { file: shown(projectDir, xcf), ...layers } };
    },
  },
  {
    name: "graphic_layers",
    description:
      'A graphic\'s size and layers, top first: name, kind (text, image or group), position and size in pixels, and when set: visible false, opacity, effects. Text layers add their words, font, size in pixels, color, and box: "fixed" (the text wraps inside the layer) or "dynamic" (the layer grows with the text). Names fonts this computer lacks. Template layers named like {photo} are slots for place_image.',
    inputSchema: { type: "object", properties: { name }, required: ["name"] },
    annotations: { readOnlyHint: true, destructiveHint: false },
    run: onGraphic("graphic_layers"),
  },
  {
    name: "set_text",
    description:
      'Changes a text layer\'s words, font, size or color; the layer stays editable text. fit "shrink" then steps the size down until the text fits: wrapped inside a fixed box, or as written (use \\n for line breaks) inside the box you give, which defaults to the layer\'s size before this change.',
    inputSchema: {
      type: "object",
      properties: {
        name,
        layer,
        text: { type: "string" },
        font: { type: "string", description: "A font name from list_fonts." },
        size: size("Font size in pixels."),
        color: color("Text color."),
        fit: { type: "string", enum: ["shrink"] },
        box: {
          type: "object",
          description: "For fit: the area the text must fit, in pixels. A fixed text box takes this size.",
          properties: { width: size("Pixels."), height: size("Pixels.") },
          required: ["width", "height"],
        },
      },
      required: ["name", "layer"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: onGraphic("set_text"),
  },
  {
    name: "place_image",
    description:
      'Puts a picture into an image layer, the slot: cover fills it and crops what sticks out, contain fits it whole. The slot keeps its place, size, mask and effects; its old pixels go. focus is the point of the picture to keep in view when cover crops, from {"x": 0, "y": 0} (top left) to {"x": 1, "y": 1}.',
    inputSchema: {
      type: "object",
      properties: {
        name,
        layer: { type: "string", description: "The slot: an image layer, like {photo} in a template." },
        image: { type: "string", description: "The picture file (PNG, JPG, WebP…): absolute, or relative to the project folder." },
        mode: { type: "string", enum: ["cover", "contain"], description: 'Defaults to "cover".' },
        focus: {
          type: "object",
          properties: { x: { type: "number", minimum: 0, maximum: 1 }, y: { type: "number", minimum: 0, maximum: 1 } },
          required: ["x", "y"],
        },
      },
      required: ["name", "layer", "image"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: onGraphic("place_image", (input, projectDir) => ({ image: inputFile(projectDir, input.image as string) })),
  },
  {
    name: "set_layer",
    description:
      "Moves, resizes, hides, shows, reorders, renames or changes the opacity of a layer. Resizing a text layer gives it a fixed box its text wraps in; other layers scale. Give width or height alone to keep the proportions.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        layer,
        x: px("Left edge, in pixels from the graphic's left."),
        y: px("Top edge, in pixels from the graphic's top."),
        width: size("Pixels."),
        height: size("Pixels."),
        visible: { type: "boolean" },
        opacity: { type: "number", minimum: 0, maximum: 100, description: "Percent." },
        position: { type: "string", enum: ["top", "bottom", "up", "down"], description: "In the layer order: top, bottom, or one step up or down." },
        below,
        rename: { type: "string", description: "A new name for the layer." },
      },
      required: ["name", "layer"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: onGraphic("set_layer"),
  },
  {
    name: "add_layer",
    description:
      "Adds a layer at the top, or under another layer: text, a picture (scaled to fit inside width and height when given), or a filled rectangle (with rounded corners for radius) or ellipse.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        kind: { type: "string", enum: ["text", "image", "rectangle", "ellipse"] },
        layer: { type: "string", description: "The new layer's name. Defaults to its kind." },
        x: px("Left edge, in pixels."),
        y: px("Top edge, in pixels."),
        width: size("Pixels. For text with height: a fixed box the text wraps in."),
        height: size("Pixels."),
        text: { type: "string" },
        font: { type: "string", description: 'A font name from list_fonts. Defaults to "Sans-serif Bold".' },
        size: size("Font size in pixels. Defaults to 64."),
        color: color("Text or fill color. Text defaults to white, shapes to black."),
        image: { type: "string", description: "For kind image: the picture file, absolute or relative to the project folder." },
        radius: size("For a rectangle: the corner radius in pixels."),
        below,
      },
      required: ["name", "kind"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, context) => {
      const needs = { text: ["text"], image: ["image"], rectangle: ["width", "height"], ellipse: ["width", "height"] }[input.kind as string] ?? [];
      const missing = needs.filter((key) => input[key] === undefined);
      if (missing.length) throw new Error(`A ${input.kind as string} layer needs ${missing.join(" and ")}.`);
      return onGraphic("add_layer", (rest, projectDir) => (rest.image === undefined ? {} : { image: inputFile(projectDir, rest.image as string) }))(input, context);
    },
  },
  {
    name: "delete_layer",
    description: "Removes a layer from the graphic.",
    inputSchema: { type: "object", properties: { name, layer }, required: ["name", "layer"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: onGraphic("delete_layer"),
  },
  {
    name: "layer_effect",
    description:
      "Adds an effect to a layer, or with remove takes it off. Text stays editable. A layer has at most one of each effect; adding one again replaces it. drop_shadow: x, y, size (blur), color, opacity. outline: size (width), color. blur: size. brightness_contrast: brightness and contrast, -100 to 100. saturation: saturation, -100 (gray) to 100.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        layer,
        effect: { type: "string", enum: ["drop_shadow", "outline", "blur", "brightness_contrast", "saturation"] },
        remove: { type: "boolean" },
        size: { type: "number", minimum: 0, maximum: 500, description: "Pixels. Shadow blur defaults to 12, outline and blur to 6." },
        x: { type: "number", minimum: -500, maximum: 500, description: "Shadow offset in pixels. Defaults to 8." },
        y: { type: "number", minimum: -500, maximum: 500, description: "Shadow offset in pixels. Defaults to 8." },
        color: color("Shadow or outline color. Defaults to black."),
        opacity: { type: "number", minimum: 0, maximum: 100, description: "Shadow or outline opacity in percent. The shadow's defaults to 60." },
        brightness: { type: "number", minimum: -100, maximum: 100 },
        contrast: { type: "number", minimum: -100, maximum: 100 },
        saturation: { type: "number", minimum: -100, maximum: 100 },
      },
      required: ["name", "layer", "effect"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: onGraphic("layer_effect"),
  },
  {
    name: "render",
    description:
      "Shows you the graphic as an image: saves renders/<name>.png and returns it. With small, also at 168×94, the size of a thumbnail in YouTube's sidebar, to check it still reads. Render before you export.",
    inputSchema: { type: "object", properties: { name, small: { type: "boolean" } }, required: ["name"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, context) => {
      const { projectDir, gimp } = context;
      const xcf = existingGraphic(context, input.name as string);
      const stem = templateName(xcf);
      const out = outputFile(projectDir, "renders", `${stem}.png`);
      const small = input.small ? outputFile(projectDir, "renders", `${stem}-small.png`) : undefined;
      const result = await gimp.call<{ width: number; height: number; small?: { width: number; height: number } }>("render", { xcf, out, ...(small ? { small } : {}) });
      return {
        result: {
          file: shown(projectDir, out),
          width: result.width,
          height: result.height,
          ...(small && result.small ? { small: { file: shown(projectDir, small), width: result.small.width, height: result.small.height } } : {}),
        },
        images: small ? [out, small] : [out],
      };
    },
  },
  {
    name: "export",
    description:
      "Writes the graphic as PNG, JPG or WebP to exports/, for the user to upload. max_bytes lowers JPG and WebP quality until the file fits, like YouTube's 2 MB thumbnail limit (2000000).",
    inputSchema: {
      type: "object",
      properties: {
        name,
        format: { type: "string", enum: ["png", "jpg", "webp"], description: 'Defaults to "png".' },
        max_bytes: { type: "integer", minimum: 1000, description: "The largest the file may be." },
        file: { type: "string", description: "The exported file's name without extension. Defaults to the graphic's name." },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, context) => {
      const { projectDir, gimp } = context;
      const xcf = existingGraphic(context, input.name as string);
      const format = (input.format as string | undefined) ?? "png";
      const stem = input.file === undefined ? templateName(xcf) : plainName(input.file as string, "The file name");
      const out = outputFile(projectDir, "exports", `${stem}.${format}`);
      const result = await gimp.call<Record<string, unknown>>("export", { xcf, out, format, ...(input.max_bytes === undefined ? {} : { max_bytes: input.max_bytes }) });
      return { result: { ...result, file: shown(projectDir, out) } };
    },
  },
  {
    name: "list_templates",
    description:
      "The templates a graphic here can start from: the user's own and those of this project's brand, sub-brand and series; of two with the same name, the more specific one is listed. Each with its size, its layers (text layers with their words and font; image layers named like {photo} are slots for place_image) and a preview PNG, shown to you for the first 8. Start a graphic from one with graphic_new and template set to its name.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
    run: async (_input, { templates, gimp, noTemplates = "The user adds GIMP files to theirs on Linker-Edit's Brands page." }) => {
      const listed: Record<string, unknown>[] = [];
      const images: string[] = [];
      for (const template of templates) {
        const about = { name: template.name, from: template.root.label };
        try {
          const info = cachedInfo(template) ?? (await renderInfo(template, (args) => gimp.call("preview", args)));
          listed.push({ ...about, width: info.width, height: info.height, layers: info.layers, preview: info.preview });
          if (images.length < SHOWN_TEMPLATES) images.push(info.preview);
        } catch (error) {
          listed.push({ ...about, error: `GIMP couldn't open it: ${error instanceof Error ? error.message : String(error)}` });
        }
      }
      if (!listed.length) return { result: { templates: [], note: `There are no templates yet. ${noTemplates}` } };
      return { result: { templates: listed }, images };
    },
  },
  {
    name: "list_fonts",
    description: "The fonts this computer's GIMP has, by the names the text tools take. query narrows them, ignoring case.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: 'Part of a name, like "bold" or "roboto".' } } },
    annotations: { readOnlyHint: true, destructiveHint: false },
    run: async (input, { gimp }) => ({ result: await gimp.call("list_fonts", input) }),
  },
];

export const GRAPHIC_TOOLS: readonly GraphicTool[] = tools;

export const isGraphicTool = (toolName: string) => tools.some((tool) => tool.name === toolName);

/** Why a file can't be a project's graphic, or null when it can. */
export function notAGimpFile(file: string): string | null {
  if (!/\.xcf$/i.test(file)) return "Pick a GIMP file (.xcf).";
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return `There is no file at ${file}.`;
  return null;
}

/** Copies a GIMP file into the project's graphics/ and leaves it as it is; the graphic's name. */
export function copyGraphic(projectDir: string, file: string): string {
  const problem = notAGimpFile(file);
  if (problem) throw new Error(problem);
  const xcf = graphicFile(projectDir, path.basename(file));
  fs.mkdirSync(path.dirname(xcf), { recursive: true });
  fs.copyFileSync(file, xcf, fs.constants.COPYFILE_EXCL);
  return path.basename(xcf, ".xcf");
}

/** Where render saves a graphic's latest look; null for a name that isn't a graphic's. */
export function renderFile(projectDir: string, graphic: string): string | null {
  try {
    return path.join(projectDir, "renders", `${path.basename(graphicFile(projectDir, graphic), ".xcf")}.png`);
  } catch {
    return null;
  }
}

const modified = (file: string | null) => (file ? (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null) : null);

/** The project's graphics, by name: graphics/<name>.xcf, or the template it changes. */
export function graphicNames({ projectDir, template }: GraphicPlace): string[] {
  if (template) return fs.existsSync(template) ? [templateName(template)] : [];
  try {
    return fs
      .readdirSync(path.join(projectDir, "graphics"))
      .filter((file) => /\.xcf$/i.test(file))
      .map((file) => file.slice(0, -".xcf".length));
  } catch {
    return [];
  }
}

/** The graphic rendered last, else the one saved last, with when its render was saved; null before the first. */
export function latestGraphic(place: GraphicPlace): { name: string; renderedMs: number | null } | null {
  const graphics = graphicNames(place).map((name) => ({
    name,
    renderedMs: modified(renderFile(place.projectDir, name)),
    savedMs: modified(graphicPath(place, name)) ?? 0,
  }));
  graphics.sort((a, b) => (b.renderedMs ?? -1) - (a.renderedMs ?? -1) || b.savedMs - a.savedMs);
  const latest = graphics[0];
  return latest ? { name: latest.name, renderedMs: latest.renderedMs } : null;
}

/** Why a value doesn't match its schema, or null when it does. */
function mismatch(schema: Property | InputSchema, value: unknown, where: string): string | null {
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return `${where} must be an object.`;
    const missing = (schema.required ?? []).find((key) => !(key in value));
    if (missing) return `${where} needs ${missing}.`;
    for (const [key, item] of Object.entries(value)) {
      const property = schema.properties?.[key];
      if (!property) return `${where} has no ${key}. It takes ${Object.keys(schema.properties ?? {}).join(", ")}.`;
      const problem = mismatch(property, item, key);
      if (problem) return problem;
    }
    return null;
  }
  if (schema.type === "boolean") return typeof value === "boolean" ? null : `${where} must be true or false.`;
  if (schema.type === "string") {
    if (typeof value !== "string") return `${where} must be a string.`;
    if (schema.enum && !schema.enum.includes(value)) return `${where} must be one of ${schema.enum.join(", ")}.`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${where} "${value}" isn't valid. ${schema.description ?? ""}`.trim();
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return `${where} must be a number.`;
  if (schema.type === "integer" && !Number.isInteger(value)) return `${where} must be a whole number.`;
  if (schema.minimum !== undefined && value < schema.minimum) return `${where} must be at least ${schema.minimum}.`;
  if (schema.maximum !== undefined && value > schema.maximum) return `${where} must be at most ${schema.maximum}.`;
  return null;
}

/** Leaves out the nulls some agents send for inputs they don't use. */
function withoutNulls(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null));
}

/** Runs one of tools with input checked against its schema; what it answers, or why it failed, for the agent. */
export async function runTool<Context>(
  all: readonly Tool<Context>[],
  toolName: string,
  input: Record<string, unknown>,
  context: Context,
): Promise<{ text: string; isError: boolean; images?: string[] }> {
  const tool = all.find((candidate) => candidate.name === toolName);
  if (!tool) return { text: `There is no graphic tool called ${toolName}.`, isError: true };
  const parsed = withoutNulls(input);
  const problem = mismatch(tool.inputSchema, parsed, toolName);
  if (problem) return { text: problem, isError: true };
  try {
    const { result, images } = await tool.run(parsed, context);
    return { text: JSON.stringify(result), isError: false, ...(images ? { images } : {}) };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

export const runGraphicTool = (toolName: string, input: Record<string, unknown>, context: GraphicContext) => runTool(tools, toolName, input, context);
