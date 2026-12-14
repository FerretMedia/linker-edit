// The agents' graphic tools in a Figma file, by the GIMP tools' names, run by Linker-Edit's plugin in the user's Figma.
// A graphic is a frame on the file's current page. The file lives in Figma, so the project folder keeps only what the
// tools make from it: renders/<graphic>.png to look at, exports/<file>.<ext> to upload.
import * as fs from "node:fs";
import * as path from "node:path";
import { GRAPHIC_PRESETS, type GraphicPreset } from "../../shared/protocol.ts";
import type { FigmaOp } from "../../shared/figma.ts";
import { below, color, COLOR, inputFile, outputFile, plainName, px, runTool, shown, size, type Property, type Tool } from "@linker-edit/gimp-mcp/tools.ts";
import type { FigmaBridge } from "./bridge.ts";

/** A project's Figma file, as its tools see it. */
export interface FigmaContext {
  projectDir: string;
  /** The file's id, as the plugin knows it. */
  file: string;
  bridge: Pick<FigmaBridge, "call">;
}

export type FigmaTool = Tool<FigmaContext>;

/** The most fonts list_fonts names at once: Figma has thousands. */
const LISTED_FONTS = 300;
/** The most of a figma_run result the agent gets. */
const RUN_RESULT_CHARS = 20_000;

const name: Property = { type: "string", description: 'The graphic, by name: a frame on the Figma file\'s current page, like "Thumbnail".' };
const layer: Property = { type: "string", description: "The layer's name, as graphic_layers lists it, or its id." };

/** A file name for a graphic's render or export: Figma names can hold slashes and other characters files can't. */
function fileNameOf(graphic: string): string {
  const cleaned = graphic.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "");
  return cleaned || "graphic";
}

/** A picture the agent names, as the base64 the plugin takes. */
function picture(projectDir: string, file: string): string {
  if (!/\.(png|jpe?g|gif)$/i.test(file)) throw new Error("Figma takes PNG, JPG and GIF pictures.");
  return fs.readFileSync(inputFile(projectDir, file)).toString("base64");
}

/** Runs the tool's own op in the file, with its input as the op's arguments. */
const op =
  (figmaOp: FigmaOp, extra: (input: Record<string, unknown>, projectDir: string) => Record<string, unknown> = () => ({})) =>
  async (input: Record<string, unknown>, { file, bridge, projectDir }: FigmaContext) => ({ result: await bridge.call(file, figmaOp, { ...input, ...extra(input, projectDir) }) });

/** The width and height a PNG says it is. */
function pngSize(data: Buffer): { width: number; height: number } {
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

const tools: FigmaTool[] = [
  {
    name: "graphic_new",
    description:
      "Makes a new graphic, a frame on the Figma file's current page next to the others: at a preset size, at a width and height, or as a copy of another graphic in the file, which stays as it is. Returns its layers, like graphic_layers.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'The new frame\'s name, like "Thumbnail".' },
        preset: { type: "string", enum: Object.keys(GRAPHIC_PRESETS), description: "youtube_thumbnail 1280×720, square 1080×1080, portrait 1080×1350, story 1080×1920." },
        width: size("Instead of a preset, in pixels."),
        height: size("Instead of a preset, in pixels."),
        template: { type: "string", description: "Instead of a size: the name of a graphic in this file to copy, such as one the user made as a template." },
        background: { type: "string", pattern: `${COLOR}|^transparent$`, description: 'With a preset or size: the background color, like "#ffffff" (the default), or "transparent".' },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, { file, bridge }) => {
      const ways = [input.template !== undefined, input.preset !== undefined, input.width !== undefined || input.height !== undefined];
      if (ways.filter(Boolean).length !== 1) throw new Error("Give one of: a template, a preset, or a width and height.");
      if (input.template !== undefined) return { result: await bridge.call(file, "graphic_new", { name: input.name, template: input.template }) };
      const [width, height] = input.preset ? GRAPHIC_PRESETS[input.preset as GraphicPreset] : [input.width, input.height];
      if (width === undefined || height === undefined) throw new Error("Give both width and height.");
      return { result: await bridge.call(file, "graphic_new", { name: input.name, width, height, background: input.background ?? "#ffffff" }) };
    },
  },
  {
    name: "graphic_layers",
    description:
      'A graphic\'s size and layers, top first: name, id, kind (text, image, group or shape), Figma\'s node type, position and size in pixels from the graphic\'s top left, and when set: visible false, opacity, effects. Text layers add their words, font, size in pixels, color, and box: "fixed" (the text wraps inside the layer) or "dynamic" (the layer grows with the text), and missingFont when this computer lacks its font. Layers named like {photo} are slots for place_image. Without name: the graphics on the file\'s current page.',
    inputSchema: { type: "object", properties: { name } },
    annotations: { readOnlyHint: true, destructiveHint: false },
    run: op("graphic_layers"),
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
        font: { type: "string", description: 'A font name from list_fonts, like "Inter Bold".' },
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
    run: op("set_text"),
  },
  {
    name: "place_image",
    description:
      'Puts a picture into a layer, the slot (a shape or frame): cover fills it and crops what sticks out, contain fits it whole. The slot keeps its place, size and effects; what filled it before goes. focus is the point of the picture to keep in view when cover crops, from {"x": 0, "y": 0} (top left) to {"x": 1, "y": 1}.',
    inputSchema: {
      type: "object",
      properties: {
        name,
        layer: { type: "string", description: "The slot: a shape or frame layer, like {photo} in a template." },
        image: { type: "string", description: "The picture file (PNG, JPG or GIF): absolute, or relative to the project folder." },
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
    run: op("place_image", (input, projectDir) => ({ image: picture(projectDir, input.image as string) })),
  },
  {
    name: "set_layer",
    description:
      "Moves, resizes, hides, shows, reorders, renames or changes the opacity of a layer. Resizing a text layer gives it a fixed box its text wraps in. Give width or height alone to keep the proportions.",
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
        position: { type: "string", enum: ["top", "bottom", "up", "down"], description: "In the layer order of its group: top, bottom, or one step up or down." },
        below,
        rename: { type: "string", description: "A new name for the layer." },
      },
      required: ["name", "layer"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: op("set_layer"),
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
        width: size("Pixels. For text: a box the text wraps in, fixed when height is given too."),
        height: size("Pixels."),
        text: { type: "string" },
        font: { type: "string", description: 'A font name from list_fonts. Defaults to "Inter Bold".' },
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
      return op("add_layer", (rest, projectDir) => (rest.image === undefined ? {} : { image: picture(projectDir, rest.image as string) }))(input, context);
    },
  },
  {
    name: "delete_layer",
    description: "Removes a layer from the graphic.",
    inputSchema: { type: "object", properties: { name, layer }, required: ["name", "layer"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: op("delete_layer"),
  },
  {
    name: "layer_effect",
    description:
      "Adds an effect to a layer, or with remove takes it off. Text stays editable. A layer has at most one of each effect; adding one again replaces it. drop_shadow: x, y, size (blur), color, opacity. outline: size (width), color. blur: size. brightness_contrast: brightness and contrast, -100 to 100, and saturation: saturation, -100 (gray) to 100, change the picture in an image layer.",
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
    run: op("layer_effect"),
  },
  {
    name: "render",
    description:
      "Shows you the graphic as an image: saves renders/<name>.png and returns it. With small, also 168 pixels wide, the size of a thumbnail in YouTube's sidebar, to check it still reads. Render before you export.",
    inputSchema: { type: "object", properties: { name, small: { type: "boolean" } }, required: ["name"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, { projectDir, file, bridge }) => {
      const rendered = await bridge.call<{ png: string; small?: string }>(file, "render", { name: input.name, small: input.small === true });
      const stem = fileNameOf(input.name as string);
      const saved = (suffix: string, base64: string) => {
        const out = outputFile(projectDir, "renders", `${stem}${suffix}.png`);
        const data = Buffer.from(base64, "base64");
        fs.writeFileSync(out, data);
        return { out, ...pngSize(data) };
      };
      const small = rendered.small === undefined ? null : saved("-small", rendered.small);
      // Written last: the panel shows the render saved last.
      const full = saved("", rendered.png);
      return {
        result: {
          file: shown(projectDir, full.out),
          width: full.width,
          height: full.height,
          ...(small ? { small: { file: shown(projectDir, small.out), width: small.width, height: small.height } } : {}),
        },
        images: small ? [full.out, small.out] : [full.out],
      };
    },
  },
  {
    name: "export",
    description:
      "Writes the graphic as PNG or JPG to exports/, for the user to upload. With max_bytes, a file bigger than that is refused and not kept: a PNG over YouTube's 2 MB thumbnail limit (2000000) usually fits as JPG.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        format: { type: "string", enum: ["png", "jpg"], description: 'Defaults to "png".' },
        max_bytes: { type: "integer", minimum: 1000, description: "The largest the file may be." },
        file: { type: "string", description: "The exported file's name without extension. Defaults to the graphic's name." },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (input, { projectDir, file, bridge }) => {
      const format = (input.format as "png" | "jpg" | undefined) ?? "png";
      const stem = input.file === undefined ? fileNameOf(input.name as string) : plainName(input.file as string, "The file name");
      const { data } = await bridge.call<{ data: string }>(file, "export", { name: input.name, format });
      const bytes = Buffer.from(data, "base64");
      const out = `exports/${stem}.${format}`;
      if (input.max_bytes !== undefined && bytes.length > (input.max_bytes as number)) {
        throw new Error(`As ${format.toUpperCase()} it is ${bytes.length.toLocaleString("en-US")} bytes, over max_bytes, so ${out} wasn't written.${format === "png" ? " Export it as jpg." : ""}`);
      }
      fs.writeFileSync(outputFile(projectDir, "exports", `${stem}.${format}`), bytes);
      return { result: { file: out, format, bytes: bytes.length, ...(format === "png" ? pngSize(bytes) : {}) } };
    },
  },
  {
    name: "list_fonts",
    description: `The fonts Figma has on this computer, by the names the text tools take, like "Inter Bold". query narrows them, ignoring case; at most ${LISTED_FONTS} are listed.`,
    inputSchema: { type: "object", properties: { query: { type: "string", description: 'Part of a name, like "bold" or "roboto".' } } },
    annotations: { readOnlyHint: true, destructiveHint: false },
    run: async (input, { file, bridge }) => {
      const fonts = await bridge.call<string[]>(file, "list_fonts", input);
      if (fonts.length <= LISTED_FONTS) return { result: fonts };
      return { result: { fonts: fonts.slice(0, LISTED_FONTS), more: fonts.length - LISTED_FONTS, note: "Narrow them with query." } };
    },
  },
  {
    name: "figma_run",
    description:
      "Runs a short script with Figma's plugin API (the figma global) in the file, for what the other tools can't do: components, variables, auto layout, styles, other pages. It runs as the body of an async function: await what returns a promise, and return what you want back, as JSON (nodes come back as their id, type and name). With name, the graphic's frame is the variable graphic. The file's pages other than the current one load with await page.loadAsync(). Each run is one step of Figma's undo. Prefer the other tools: they're checked and say what went wrong.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "JavaScript, as the body of an async function." },
        name: { type: "string", description: "A graphic, by name, given to the script as graphic." },
      },
      required: ["code"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (input, { file, bridge }) => {
      const result = JSON.stringify(await bridge.call(file, "figma_run", input)) ?? "null";
      if (result.length <= RUN_RESULT_CHARS) return { result: JSON.parse(result) as unknown };
      return { result: { cut: `The result is ${result.length.toLocaleString("en-US")} characters; here are the first ${RUN_RESULT_CHARS.toLocaleString("en-US")}. Return less.`, start: result.slice(0, RUN_RESULT_CHARS) } };
    },
  },
];

export const FIGMA_TOOLS: readonly FigmaTool[] = tools;

/** The graphic rendered last, by its render's name in renders/, and when; null before the first render. */
export function latestRender(projectDir: string): { name: string; renderedMs: number } | null {
  let latest: { name: string; renderedMs: number } | null = null;
  let files: string[] = [];
  try {
    files = fs.readdirSync(path.join(projectDir, "renders"));
  } catch {
    return null;
  }
  for (const file of files) {
    if (!/\.png$/i.test(file) || /-small\.png$/i.test(file)) continue;
    const renderedMs = fs.statSync(path.join(projectDir, "renders", file), { throwIfNoEntry: false })?.mtimeMs;
    if (renderedMs !== undefined && (!latest || renderedMs > latest.renderedMs)) latest = { name: file.slice(0, -".png".length), renderedMs };
  }
  return latest;
}

export const runFigmaTool = (toolName: string, input: Record<string, unknown>, context: FigmaContext) => runTool(tools, toolName, input, context);
