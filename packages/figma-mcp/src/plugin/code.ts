// The Figma plugin, running in the file the user started it in. Its hidden UI (ui.html) holds the WebSocket to its
// server on this computer (Linker-Edit, or figma-mcp) and passes each request here, where it runs with Figma's plugin API. A graphic is a
// frame on the current page, or in a section on it, found by its name; positions are in pixels from its top left.
// Requests run one at a time, and each one is a step of the file's undo.
//
// The server writes this file as code.js with its types stripped, so it uses only syntax that strips away, and the
// JavaScript Figma's sandbox runs (ES2020).
import type { FigmaHello, FigmaOp, FigmaReply, FigmaRequest } from "../protocol.ts";

type Args = Record<string, unknown>;
type Box = { width: number; height: number };
type Point = { x: number; y: number };

figma.showUI(__html__, { visible: false });

function fail(message: string): never {
  throw new Error(message);
}

/** The frames that are graphics: on the current page, or in a section on it. */
function graphics(): FrameNode[] {
  return figma.currentPage.children
    .flatMap((node): readonly SceneNode[] => (node.type === "SECTION" ? node.children : [node]))
    .filter((node): node is FrameNode => node.type === "FRAME");
}

function graphic(name: string): FrameNode {
  const all = graphics();
  const found = all.find((frame) => frame.name === name);
  if (found) return found;
  const page = figma.currentPage.name;
  if (!all.length) fail(`The page "${page}" has no graphics yet. graphic_new makes one.`);
  fail(`There is no graphic named "${name}" on the page "${page}". There are: ${all.map((frame) => `"${frame.name}"`).join(", ")}.`);
}

/** A layer of a graphic by its name, the topmost of that name, or by its id. */
function layer(frame: FrameNode, name: string): SceneNode {
  const found = frame.findAll((node) => node.name === name).pop() ?? frame.findOne((node) => node.id === name);
  if (!found) fail(`The graphic "${frame.name}" has no layer named "${name}". graphic_layers lists them.`);
  return found;
}

/** Where a layer is, in pixels from the graphic's top left. */
function placeOf(node: SceneNode, frame: FrameNode): Point {
  return { x: node.absoluteTransform[0][2] - frame.absoluteTransform[0][2], y: node.absoluteTransform[1][2] - frame.absoluteTransform[1][2] };
}

/** Moves a layer to a place in the graphic. A layer in a group is placed in the frame around the group. */
function moveTo(node: SceneNode, frame: FrameNode, x: number, y: number) {
  const now = placeOf(node, frame);
  node.x += x - now.x;
  node.y += y - now.y;
}

function rgba(hex: string): { color: RGB; opacity: number } {
  const digits = hex.length <= 5 ? hex.slice(1).split("").map((digit) => digit + digit).join("") : hex.slice(1);
  const byte = (at: number) => parseInt(digits.slice(at, at + 2), 16) / 255;
  return { color: { r: byte(0), g: byte(2), b: byte(4) }, opacity: digits.length === 8 ? byte(6) : 1 };
}

const solid = (hex: string): SolidPaint => {
  const { color, opacity } = rgba(hex);
  return { type: "SOLID", color, opacity };
};

const hexByte = (value: number) => Math.round(value * 255).toString(16).padStart(2, "0");

function paints(node: SceneNode): readonly Paint[] {
  return "fills" in node && node.fills !== figma.mixed ? node.fills : [];
}

const fontLabel = (font: FontName) => `${font.family} ${font.style}`;

let fonts: Font[] | null = null;

async function available(): Promise<Font[]> {
  if (!fonts) fonts = await figma.listAvailableFontsAsync();
  return fonts;
}

/** A font by the name list_fonts gives, or by its family alone, loaded. */
async function fontNamed(name: string): Promise<FontName> {
  const wanted = name.trim().toLowerCase();
  const all = await available();
  const found =
    all.find(({ fontName }) => fontLabel(fontName).toLowerCase() === wanted) ??
    all.find(({ fontName }) => fontName.family.toLowerCase() === wanted && fontName.style === "Regular") ??
    all.find(({ fontName }) => fontName.family.toLowerCase() === wanted);
  if (!found) fail(`There is no font "${name}" on this computer. list_fonts lists them.`);
  await figma.loadFontAsync(found.fontName);
  return found.fontName;
}

/** Figma changes a text layer only with its fonts loaded. */
async function loadFonts(node: TextNode) {
  if (node.hasMissingFont) fail(`The text layer "${node.name}" uses a font this computer doesn't have. Give it one from list_fonts with font.`);
  const used = node.characters.length ? node.getRangeAllFontNames(0, node.characters.length) : node.fontName === figma.mixed ? [] : [node.fontName];
  await Promise.all(used.map((font) => figma.loadFontAsync(font)));
}

const fontSizeOf = (node: TextNode) => (node.fontSize === figma.mixed ? (node.getRangeFontSize(0, 1) as number) : node.fontSize);

/** The effects a layer has, by layer_effect's names. */
function effectsOf(node: SceneNode): string[] {
  const names: string[] = [];
  if ("effects" in node) {
    if (node.effects.some((effect) => effect.type === "DROP_SHADOW")) names.push("drop_shadow");
    if (node.effects.some((effect) => effect.type === "LAYER_BLUR")) names.push("blur");
  }
  if ("strokes" in node && node.strokes.length) names.push("outline");
  const filters = paints(node).flatMap((paint) => (paint.type === "IMAGE" && paint.filters ? [paint.filters] : []));
  if (filters.some((filter) => filter.exposure || filter.contrast)) names.push("brightness_contrast");
  if (filters.some((filter) => filter.saturation)) names.push("saturation");
  return names;
}

interface LayerView {
  name: string;
  id: string;
  kind: "text" | "image" | "group" | "shape";
  /** Figma's own kind of node, such as RECTANGLE or INSTANCE. */
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible?: false;
  opacity?: number;
  effects?: string[];
  text?: string;
  font?: string;
  size?: number;
  color?: string;
  box?: "fixed" | "dynamic";
  missingFont?: true;
  layers?: LayerView[];
}

function view(node: SceneNode, frame: FrameNode): LayerView {
  const { x, y } = placeOf(node, frame);
  const kind = node.type === "TEXT" ? "text" : paints(node).some((paint) => paint.type === "IMAGE") ? "image" : "children" in node ? "group" : "shape";
  const shown: LayerView = { name: node.name, id: node.id, kind, type: node.type, x: Math.round(x), y: Math.round(y), width: Math.round(node.width), height: Math.round(node.height) };
  if (!node.visible) shown.visible = false;
  if ("opacity" in node && node.opacity < 1) shown.opacity = Math.round(node.opacity * 100);
  const effects = effectsOf(node);
  if (effects.length) shown.effects = effects;
  if (node.type === "TEXT") {
    shown.text = node.characters;
    shown.font = node.fontName === figma.mixed ? fontLabel(node.getRangeFontName(0, 1) as FontName) : fontLabel(node.fontName);
    shown.size = fontSizeOf(node);
    const fill = paints(node).find((paint): paint is SolidPaint => paint.type === "SOLID");
    if (fill) shown.color = `#${hexByte(fill.color.r)}${hexByte(fill.color.g)}${hexByte(fill.color.b)}`;
    shown.box = node.textAutoResize === "WIDTH_AND_HEIGHT" ? "dynamic" : "fixed";
    if (node.hasMissingFont) shown.missingFont = true;
  } else if ("children" in node && node.type !== "INSTANCE") {
    shown.layers = [...node.children].reverse().map((child) => view(child, frame));
  }
  return shown;
}

/** A graphic's size and layers, top first. */
function graphicView(frame: FrameNode) {
  return { name: frame.name, id: frame.id, width: Math.round(frame.width), height: Math.round(frame.height), layers: [...frame.children].reverse().map((child) => view(child, frame)) };
}

/** Puts a layer right under another, in that one's group. */
function putBelow(node: SceneNode, other: SceneNode) {
  const parent = other.parent;
  if (!parent || !("insertChild" in parent)) fail(`"${other.name}" isn't in a group.`);
  parent.insertChild(parent.children.indexOf(other), node);
  // Moving a layer down within its group can land it one place too high.
  if (parent.children.indexOf(node) > parent.children.indexOf(other)) parent.insertChild(parent.children.indexOf(other), node);
}

/** An image paint for a slot: cover fills it, cropped around focus; contain fits it whole. */
async function imagePaint(image: Image, slot: Box, mode: unknown, focus: Point | undefined): Promise<ImagePaint> {
  if (mode === "contain") return { type: "IMAGE", imageHash: image.hash, scaleMode: "FIT" };
  if (!focus) return { type: "IMAGE", imageHash: image.hash, scaleMode: "FILL" };
  const size = await image.getSizeAsync();
  const scale = Math.max(slot.width / size.width, slot.height / size.height);
  // The part of the picture in view, as fractions of its width and height.
  const [width, height] = [slot.width / (size.width * scale), slot.height / (size.height * scale)];
  const left = Math.min(Math.max(focus.x - width / 2, 0), 1 - width);
  const top = Math.min(Math.max(focus.y - height / 2, 0), 1 - height);
  return {
    type: "IMAGE",
    imageHash: image.hash,
    scaleMode: "CROP",
    imageTransform: [
      [width, 0, left],
      [0, height, top],
    ],
  };
}

const MIN_FONT_SIZE = 6;

/** Steps a text layer's size down until it fits the box: wrapped inside it, or as written for a dynamic one. */
function shrink(node: TextNode, box: Box) {
  const was = node.textAutoResize;
  if (was !== "WIDTH_AND_HEIGHT") {
    node.textAutoResize = "HEIGHT";
    node.resize(box.width, node.height);
  }
  const fits = () => node.width <= box.width + 0.5 && node.height <= box.height + 0.5;
  let size = fontSizeOf(node);
  while (!fits() && size > MIN_FONT_SIZE) {
    size = Math.max(MIN_FONT_SIZE, size > 24 ? Math.floor(size * 0.95) : size - 1);
    node.fontSize = size;
  }
  if (was === "NONE" || was === "TRUNCATE") {
    node.textAutoResize = was;
    node.resize(box.width, box.height);
  }
}

/** Runs a script with the plugin API, with `graphic` set to the named graphic. Figma's sandbox has eval, but not the AsyncFunction constructor. */
// oxlint-disable-next-line no-unused-vars -- the script reads graphic through eval
function runScript(code: string, graphic: FrameNode | null): Promise<unknown> {
  // oxlint-disable-next-line no-eval -- running the agent's script is this op's job
  return eval(`(async function () {\n${code}\n})()`);
}

/** A script's result as JSON can carry it: nodes as their id, type and name, and bytes as their count. */
function plain(value: unknown, depth = 0): unknown {
  if (value === undefined) return null;
  if (typeof value === "symbol") return value === figma.mixed ? "mixed" : String(value);
  if (typeof value === "function" || typeof value === "bigint") return String(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  if (depth > 8) return "…";
  if (Array.isArray(value)) return value.slice(0, 1000).map((item) => plain(item, depth + 1));
  const node = value as Partial<BaseNode>;
  if (typeof node.id === "string" && typeof node.type === "string" && "parent" in node) return { id: node.id, type: node.type, name: node.name };
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item, depth + 1)]));
}

interface LayerArgs {
  name: string;
  layer: string;
}

/** One handler per op. The server checks each request's arguments against its tool's schema first. */
const ops: { [op in FigmaOp]: (args: never) => Promise<unknown> } = {
  async graphic_new(a: { name: string; width?: number; height?: number; background?: string; template?: string }) {
    if (graphics().some((frame) => frame.name === a.name)) fail(`There is a graphic named "${a.name}" already. Change it with the other tools, or pick another name.`);
    const page = figma.currentPage;
    const frame = a.template === undefined ? figma.createFrame() : graphic(a.template).clone();
    page.appendChild(frame);
    frame.name = a.name;
    if (a.template === undefined) {
      frame.resize(a.width ?? 1280, a.height ?? 720);
      frame.fills = a.background === "transparent" ? [] : [solid(a.background ?? "#ffffff")];
    }
    // To the right of what is on the page already, so it covers nothing.
    const others = page.children.filter((node) => node !== frame);
    frame.x = others.length ? Math.max(...others.map((node) => node.x + node.width)) + 100 : 0;
    frame.y = others.length ? Math.min(...others.map((node) => node.y)) : 0;
    figma.viewport.scrollAndZoomIntoView([frame]);
    return graphicView(frame);
  },

  async graphic_layers(a: { name?: string }) {
    if (a.name !== undefined) return graphicView(graphic(a.name));
    return { page: figma.currentPage.name, graphics: graphics().map((frame) => ({ name: frame.name, width: Math.round(frame.width), height: Math.round(frame.height) })) };
  },

  async set_text(a: LayerArgs & { text?: string; font?: string; size?: number; color?: string; fit?: "shrink"; box?: Box }) {
    const frame = graphic(a.name);
    const node = layer(frame, a.layer);
    if (node.type !== "TEXT") fail(`"${a.layer}" isn't a text layer.`);
    const before = { width: node.width, height: node.height };
    if (a.font !== undefined) node.fontName = await fontNamed(a.font);
    await loadFonts(node);
    if (a.text !== undefined) node.characters = a.text;
    if (a.size !== undefined) node.fontSize = a.size;
    if (a.color !== undefined) node.fills = [solid(a.color)];
    if (a.fit === "shrink") shrink(node, a.box ?? before);
    else if (a.box) {
      node.textAutoResize = "NONE";
      node.resize(a.box.width, a.box.height);
    }
    return view(node, frame);
  },

  async place_image(a: LayerArgs & { image: string; mode?: "cover" | "contain"; focus?: Point }) {
    const frame = graphic(a.name);
    const node = layer(frame, a.layer);
    if (node.type === "TEXT" || !("fills" in node)) fail(`"${a.layer}" can't hold a picture. Pick a shape or frame layer, like a {photo} slot.`);
    node.fills = [await imagePaint(figma.createImage(figma.base64Decode(a.image)), node, a.mode, a.focus)];
    return view(node, frame);
  },

  async set_layer(
    a: LayerArgs & { x?: number; y?: number; width?: number; height?: number; visible?: boolean; opacity?: number; position?: "top" | "bottom" | "up" | "down"; below?: string; rename?: string },
  ) {
    const frame = graphic(a.name);
    const node = layer(frame, a.layer);
    if (node.type === "TEXT") await loadFonts(node);
    const parent = node.parent;
    if (a.below !== undefined) putBelow(node, layer(frame, a.below));
    else if (a.position !== undefined && parent && "insertChild" in parent) {
      const at = parent.children.indexOf(node);
      const to = { top: parent.children.length - 1, bottom: 0, up: Math.min(at + 1, parent.children.length - 1), down: Math.max(at - 1, 0) }[a.position];
      parent.insertChild(to, node);
    }
    if (a.width !== undefined || a.height !== undefined) {
      if (!("resize" in node)) fail(`"${a.layer}" can't be resized.`);
      const width = a.width ?? (node.width * a.height!) / node.height;
      const height = a.height ?? (node.height * a.width!) / node.width;
      if (node.type === "TEXT") node.textAutoResize = a.height === undefined ? "HEIGHT" : "NONE";
      node.resize(width, node.type === "TEXT" && a.height === undefined ? node.height : height);
    }
    if (a.x !== undefined || a.y !== undefined) {
      const now = placeOf(node, frame);
      moveTo(node, frame, a.x ?? now.x, a.y ?? now.y);
    }
    if (a.visible !== undefined) node.visible = a.visible;
    if (a.opacity !== undefined) {
      if (!("opacity" in node)) fail(`"${a.layer}" has no opacity.`);
      node.opacity = a.opacity / 100;
    }
    if (a.rename !== undefined) node.name = a.rename;
    return view(node, frame);
  },

  async add_layer(a: {
    name: string;
    kind: "text" | "image" | "rectangle" | "ellipse";
    layer?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    text?: string;
    font?: string;
    size?: number;
    color?: string;
    image?: string;
    radius?: number;
    below?: string;
  }) {
    const frame = graphic(a.name);
    let node: SceneNode;
    if (a.kind === "text") {
      const text = figma.createText();
      text.fontName = await fontNamed(a.font ?? "Inter Bold");
      text.characters = a.text ?? "";
      text.fontSize = a.size ?? 64;
      text.fills = [solid(a.color ?? "#ffffff")];
      if (a.width !== undefined) {
        text.textAutoResize = a.height === undefined ? "HEIGHT" : "NONE";
        text.resize(a.width, a.height ?? text.height);
      }
      node = text;
    } else if (a.kind === "image") {
      const image = figma.createImage(figma.base64Decode(a.image ?? ""));
      const size = await image.getSizeAsync();
      const scale = Math.min(a.width === undefined ? Infinity : a.width / size.width, a.height === undefined ? Infinity : a.height / size.height);
      const fit = Number.isFinite(scale) ? scale : 1;
      const rectangle = figma.createRectangle();
      rectangle.resize(Math.max(1, Math.round(size.width * fit)), Math.max(1, Math.round(size.height * fit)));
      rectangle.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: "FILL" }];
      node = rectangle;
    } else {
      const shape = a.kind === "rectangle" ? figma.createRectangle() : figma.createEllipse();
      shape.resize(a.width ?? 100, a.height ?? 100);
      shape.fills = [solid(a.color ?? "#000000")];
      if (shape.type === "RECTANGLE" && a.radius !== undefined) shape.cornerRadius = a.radius;
      node = shape;
    }
    node.name = a.layer ?? a.kind;
    if (a.below !== undefined) putBelow(node, layer(frame, a.below));
    else frame.appendChild(node);
    moveTo(node, frame, a.x ?? 0, a.y ?? 0);
    return view(node, frame);
  },

  async delete_layer(a: LayerArgs) {
    layer(graphic(a.name), a.layer).remove();
    return null;
  },

  async layer_effect(
    a: LayerArgs & {
      effect: "drop_shadow" | "outline" | "blur" | "brightness_contrast" | "saturation";
      remove?: boolean;
      size?: number;
      x?: number;
      y?: number;
      color?: string;
      opacity?: number;
      brightness?: number;
      contrast?: number;
      saturation?: number;
    },
  ) {
    const frame = graphic(a.name);
    const node = layer(frame, a.layer);
    if (a.effect === "drop_shadow" || a.effect === "blur") {
      if (!("effects" in node)) fail(`"${a.layer}" can't have effects.`);
      const type = a.effect === "drop_shadow" ? "DROP_SHADOW" : "LAYER_BLUR";
      const kept = node.effects.filter((effect) => effect.type !== type);
      if (a.remove) node.effects = kept;
      else if (a.effect === "blur") node.effects = [...kept, { type: "LAYER_BLUR", blurType: "NORMAL", radius: a.size ?? 6, visible: true }];
      else {
        const { color } = rgba(a.color ?? "#000000");
        const shadow: DropShadowEffect = {
          type: "DROP_SHADOW",
          color: { ...color, a: (a.opacity ?? 60) / 100 },
          offset: { x: a.x ?? 8, y: a.y ?? 8 },
          radius: a.size ?? 12,
          spread: 0,
          visible: true,
          blendMode: "NORMAL",
        };
        node.effects = [...kept, shadow];
      }
    } else if (a.effect === "outline") {
      if (!("strokes" in node)) fail(`"${a.layer}" can't have an outline.`);
      if (a.remove) node.strokes = [];
      else {
        const { color } = rgba(a.color ?? "#000000");
        node.strokes = [{ type: "SOLID", color, opacity: (a.opacity ?? 100) / 100 }];
        node.strokeWeight = a.size ?? 6;
        node.strokeAlign = "OUTSIDE";
      }
    } else {
      if (!("fills" in node) || !paints(node).some((paint) => paint.type === "IMAGE")) {
        fail(`In Figma, ${a.effect} changes a picture, and "${a.layer}" has none. Put one in with place_image.`);
      }
      const keys: (keyof ImageFilters)[] = a.effect === "saturation" ? ["saturation"] : ["exposure", "contrast"];
      const values: ImageFilters = a.effect === "saturation" ? { saturation: (a.saturation ?? 0) / 100 } : { exposure: (a.brightness ?? 0) / 100, contrast: (a.contrast ?? 0) / 100 };
      node.fills = paints(node).map((paint) => {
        if (paint.type !== "IMAGE") return paint;
        const filters: { -readonly [key in keyof ImageFilters]: ImageFilters[key] } = { ...paint.filters };
        for (const key of keys) delete filters[key];
        return { ...paint, filters: a.remove ? filters : { ...filters, ...values } };
      });
    }
    return view(node, frame);
  },

  async render(a: { name: string; small?: boolean }) {
    const frame = graphic(a.name);
    const png = await frame.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: 1 } });
    const small = a.small ? await frame.exportAsync({ format: "PNG", constraint: { type: "WIDTH", value: 168 } }) : null;
    return { png: figma.base64Encode(png), ...(small ? { small: figma.base64Encode(small) } : {}) };
  },

  async export(a: { name: string; format: "png" | "jpg" }) {
    const bytes = await graphic(a.name).exportAsync({ format: a.format === "jpg" ? "JPG" : "PNG", constraint: { type: "SCALE", value: 1 } });
    return { data: figma.base64Encode(bytes) };
  },

  async list_fonts(a: { query?: string }) {
    const query = (a.query ?? "").trim().toLowerCase();
    const names = new Set((await available()).map(({ fontName }) => fontLabel(fontName)));
    return [...names].filter((name) => name.toLowerCase().includes(query)).sort();
  },

  async figma_run(a: { code: string; name?: string }) {
    return plain(await runScript(a.code, a.name === undefined ? null : graphic(a.name)));
  },
};

async function answer({ id, op, args }: FigmaRequest): Promise<FigmaReply> {
  if (!Object.prototype.hasOwnProperty.call(ops, op)) return { id, error: `This copy of the plugin can't do ${op}. Import the plugin again from its folder, then run it.` };
  try {
    const ok = await (ops[op] as (args: Args) => Promise<unknown>)(args);
    figma.commitUndo();
    return { id, ok };
  } catch (error) {
    return { id, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The id this plugin keeps in the file. A copy of the file keeps the original's, so a new key makes a new one. */
function fileId(key: string | null): string {
  const fresh = () => `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  try {
    const known = figma.root.getPluginData("key");
    let id = figma.root.getPluginData("file");
    if (!id || (key !== null && known !== "" && known !== key)) {
      id = fresh();
      figma.root.setPluginData("file", id);
    }
    if (key !== null && known !== key) figma.root.setPluginData("key", key);
    return id;
  } catch {
    // A file the user may only view: it can't keep an id, nor be changed.
    return fresh();
  }
}

type FromUi = FigmaRequest | { notify: string; error?: boolean };

let queue: Promise<void> = Promise.resolve();
figma.ui.onmessage = (message: FromUi) => {
  if ("notify" in message) {
    figma.notify(message.notify, { error: message.error === true });
    return;
  }
  queue = queue.then(() => answer(message).then((reply) => figma.ui.postMessage(reply)));
};

const key = figma.fileKey ?? null;
const hello: Omit<FigmaHello["hello"], "version"> = { file: fileId(key), name: figma.root.name, key };
figma.ui.postMessage({ hello });
