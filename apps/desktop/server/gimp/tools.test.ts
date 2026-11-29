import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeBridge, gimpLabel, killProcess, pngPixel, pngSize, realGimp, requests } from "./testing.ts";
import { copyGraphic, GRAPHIC_TOOLS, latestGraphic, renderFile, runGraphicTool, type GraphicContext } from "./tools.ts";
import { createGimpWorker, type BridgeCommand } from "./worker.ts";
import { listTemplates } from "../templates/templates.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-gimp-tools-"));
  dirs.push(dir);
  return dir;
}

/** A graphic project with its own worker, and the tools to call on it. */
function project(command: (log: string) => BridgeCommand) {
  const state = {} as { context: GraphicContext; log: string };
  beforeAll(() => {
    const projectDir = tempDir();
    state.log = path.join(tempDir(), "requests.jsonl");
    state.context = { projectDir, templates: [], gimp: createGimpWorker({ command: command(state.log) }) };
  });
  afterAll(() => state.context.gimp.close());
  const tool = (name: string, input: Record<string, unknown>) => runGraphicTool(name, input, state.context);
  async function ok(name: string, input: Record<string, unknown>) {
    const reply = await tool(name, input);
    expect(reply.isError, reply.text).toBe(false);
    return JSON.parse(reply.text);
  }
  const file = (...parts: string[]) => path.join(state.context.projectDir, ...parts);
  return { state, tool, ok, file };
}

/** The tests every bridge passes: the stand-in and GIMP itself. */
function sharedTests(command: (log: string) => BridgeCommand) {
  const { state, tool, ok, file } = project(command);

  it("makes a graphic at a preset size and lists its layers", async () => {
    expect(await ok("graphic_new", { name: "thumb", preset: "youtube_thumbnail" })).toMatchObject({ file: "graphics/thumb.xcf", width: 1280, height: 720 });
    expect(fs.existsSync(file("graphics", "thumb.xcf"))).toBe(true);
    const { layers } = await ok("graphic_layers", { name: "thumb" });
    expect(layers.map((layer: { name: string }) => layer.name)).toEqual(["Background"]);
  });

  it("changes a text layer's words, and it stays a text layer", async () => {
    await ok("graphic_new", { name: "words", width: 640, height: 360 });
    await ok("add_layer", { name: "words", kind: "text", layer: "{title}", text: "OLD TITLE", x: 20, y: 20 });
    await ok("set_text", { name: "words", layer: "{title}", text: "NEW WORDS" });
    const { layers } = await ok("graphic_layers", { name: "words" });
    expect(layers[0]).toMatchObject({ name: "{title}", kind: "text", text: "NEW WORDS" });
  });

  it("loads a graphic again when the user saved it in their own GIMP", async () => {
    await ok("graphic_new", { name: "mine", width: 320, height: 180 });
    await ok("add_layer", { name: "mine", kind: "text", layer: "title", text: "AGENT" });
    await ok("graphic_new", { name: "theirs", width: 320, height: 180 });
    await ok("add_layer", { name: "theirs", kind: "text", layer: "title", text: "USER" });
    expect((await ok("graphic_layers", { name: "mine" })).layers[0].text).toBe("AGENT");
    fs.copyFileSync(file("graphics", "theirs.xcf"), file("graphics", "mine.xcf"));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(file("graphics", "mine.xcf"), later, later);
    expect((await ok("graphic_layers", { name: "mine" })).layers[0].text).toBe("USER");
  });

  it("starts GIMP again after it dies, with the graphic as it was saved", async () => {
    await ok("graphic_new", { name: "survivor", width: 320, height: 180 });
    await ok("add_layer", { name: "survivor", kind: "text", layer: "title", text: "STILL HERE" });
    const pid = state.context.gimp.pid()!;
    killProcess(pid);
    await vi.waitFor(() => expect(state.context.gimp.pid()).toBeNull(), { timeout: 10_000 });
    expect((await ok("graphic_layers", { name: "survivor" })).layers[0].text).toBe("STILL HERE");
    expect(state.context.gimp.pid()).not.toBe(pid);
  });

  it("refuses files outside the project folder, before GIMP sees them", async () => {
    const asked = requests(state.log).length;
    const outside = path.dirname(state.context.projectDir);
    const refusals = await Promise.all([
      tool("graphic_new", { name: "../escape", preset: "square" }),
      tool("graphic_new", { name: "copy", template: "../template.xcf" }),
      tool("place_image", { name: "words", layer: "{title}", image: "../photo.png" }),
      tool("add_layer", { name: "words", kind: "image", image: "../../photo.png" }),
      tool("export", { name: "words", file: "../escape" }),
      tool("export", { name: "..\\escape" }),
    ]);
    expect(refusals.map((reply) => reply.text)).toEqual([
      'The graphic name "../escape" isn\'t a plain file name: no folders, and no < > : " / \\ | ? *.',
      "../template.xcf is outside the project folder.",
      "../photo.png is outside the project folder.",
      "../../photo.png is outside the project folder.",
      'The file name "../escape" isn\'t a plain file name: no folders, and no < > : " / \\ | ? *.',
      'The graphic name "..\\escape" isn\'t a plain file name: no folders, and no < > : " / \\ | ? *.',
    ]);
    expect(refusals.every((reply) => reply.isError)).toBe(true);
    expect(fs.readdirSync(outside).filter((name) => name.startsWith("escape"))).toEqual([]);
    expect(requests(state.log)).toHaveLength(asked);
  });

  it("says which layers there are when one is missing", async () => {
    const reply = await tool("set_text", { name: "words", layer: "nope", text: "x" });
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^There is no layer named "nope"\./);
  });

  it("renders a PNG for the agent to see, also small", async () => {
    const reply = await tool("render", { name: "thumb", small: true });
    expect(reply.isError, reply.text).toBe(false);
    expect(JSON.parse(reply.text)).toMatchObject({ file: "renders/thumb.png", small: { file: "renders/thumb-small.png" } });
    expect(reply.images).toEqual([file("renders", "thumb.png"), file("renders", "thumb-small.png")]);
    for (const image of reply.images!) expect(fs.existsSync(image)).toBe(true);
  });

  it("lists fonts", async () => {
    expect(await ok("list_fonts", { query: "sans-serif" })).toContain("Sans-serif Bold");
  });
}

describe("graphic tools on a stand-in bridge", () => {
  sharedTests(fakeBridge);

  const { state, ok, file } = project(fakeBridge);

  it("sends GIMP the graphic's path in place of its name, and loads it first", async () => {
    await ok("graphic_new", { name: "shape", width: 640, height: 360 });
    await ok("add_layer", { name: "shape", kind: "text", layer: "{title}", text: "OLD" });
    state.context.gimp.close();
    await ok("set_text", { name: "shape", layer: "{title}", text: "NEW", fit: "shrink", box: { width: 300, height: 100 } });
    const [open, setText] = requests(state.log).slice(-2);
    expect(open).toMatchObject({ op: "open", args: { xcf: file("graphics", "shape.xcf") } });
    expect(setText).toMatchObject({ op: "set_text", args: { xcf: file("graphics", "shape.xcf"), layer: "{title}", text: "NEW", fit: "shrink", box: { width: 300, height: 100 } } });
    expect(Object.keys(setText!.args).sort()).toEqual(["box", "fit", "layer", "text", "xcf"]);
  });

  it("lists the templates with their size, layers and preview, and starts a graphic from one by name, leaving it byte for byte as it was", async () => {
    const own = tempDir();
    const series = tempDir();
    const put = (dir: string, name: string, text: string) => {
      fs.writeFileSync(path.join(dir, `${name}.xcf`), JSON.stringify({ width: 1280, height: 720, layers: [{ name: "{title}", kind: "text", x: 0, y: 0, width: 600, height: 100, text }] }));
    };
    put(own, "Thumbnail", "YOURS");
    put(own, "Story", "STORY");
    put(series, "Thumbnail", "SERIES");
    const templates = listTemplates([
      { collectionId: null, label: "Your own", dir: own },
      { collectionId: "weekly", label: 'Series "Weekly"', dir: series },
    ]);
    const context: GraphicContext = { ...state.context, templates };

    const listed = await runGraphicTool("list_templates", {}, context);
    expect(listed.isError, listed.text).toBe(false);
    expect(JSON.parse(listed.text)).toEqual({
      templates: [
        { name: "Story", from: "Your own", width: 1280, height: 720, layers: [{ name: "{title}", kind: "text", text: "STORY" }], preview: path.join(own, ".previews", "Story.png") },
        { name: "Thumbnail", from: 'Series "Weekly"', width: 1280, height: 720, layers: [{ name: "{title}", kind: "text", text: "SERIES" }], preview: path.join(series, ".previews", "Thumbnail.png") },
      ],
    });
    expect(listed.images).toEqual([path.join(own, ".previews", "Story.png"), path.join(series, ".previews", "Thumbnail.png")]);

    const before = fs.readFileSync(path.join(series, "Thumbnail.xcf"));
    const made = await runGraphicTool("graphic_new", { name: "ep12", template: "thumbnail" }, context);
    expect(JSON.parse(made.text)).toMatchObject({ file: "graphics/ep12.xcf", layers: [{ text: "SERIES" }] });
    expect((await runGraphicTool("set_text", { name: "ep12", layer: "{title}", text: "EPISODE 12" }, context)).isError).toBe(false);
    expect(fs.readFileSync(path.join(series, "Thumbnail.xcf")).equals(before)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file("graphics", "ep12.xcf"), "utf8")).layers[0].text).toBe("EPISODE 12");
    expect(await runGraphicTool("graphic_new", { name: "ep13", template: "Banner" }, context)).toEqual({
      text: 'There is no template named "Banner". list_templates lists them.',
      isError: true,
    });
    expect(JSON.parse((await runGraphicTool("list_templates", {}, { ...context, templates: [] })).text)).toMatchObject({ templates: [], note: expect.stringContaining("Brands page") });
  });

  it("changes the template itself in a project that edits it, and nothing else", async () => {
    const template = path.join(tempDir(), "Thumbnail.xcf");
    fs.writeFileSync(template, JSON.stringify({ width: 1280, height: 720, layers: [{ name: "{title}", kind: "text", x: 0, y: 0, width: 600, height: 100, text: "TITLE" }] }));
    const projectDir = tempDir();
    const context: GraphicContext = { ...state.context, projectDir, template };

    expect((await runGraphicTool("set_text", { name: "thumbnail", layer: "{title}", text: "NEW TITLE" }, context)).isError).toBe(false);
    expect(JSON.parse(fs.readFileSync(template, "utf8")).layers[0].text).toBe("NEW TITLE");
    expect(JSON.parse((await runGraphicTool("render", { name: "Thumbnail" }, context)).text)).toMatchObject({ file: "renders/Thumbnail.png" });
    expect(fs.existsSync(path.join(projectDir, "renders", "Thumbnail.png"))).toBe(true);
    expect(fs.readdirSync(path.dirname(template))).toEqual(["Thumbnail.xcf"]);
    expect(await runGraphicTool("graphic_layers", { name: "Story" }, context)).toEqual({ text: 'This project changes the template "Thumbnail" and no other graphic.', isError: true });
    expect(await runGraphicTool("graphic_new", { name: "Story", preset: "story" }, context)).toEqual({
      text: 'This project changes the template "Thumbnail". New graphics are made in a graphic project of their own.',
      isError: true,
    });
    expect(latestGraphic(context)).toEqual({ name: "Thumbnail", renderedMs: expect.any(Number) });
  });
});

describe("graphic tool input", () => {
  const context: GraphicContext = {
    projectDir: os.tmpdir(),
    templates: [],
    gimp: { call: () => Promise.reject(new Error("GIMP must not be called.")), pid: () => null, close: () => {} },
  };
  const tool = (name: string, input: Record<string, unknown>) => runGraphicTool(name, input, context);

  it("is checked against the tool's schema before GIMP sees it", async () => {
    expect(await tool("set_text", { name: "x" })).toEqual({ text: "set_text needs layer.", isError: true });
    expect(await tool("set_text", { name: "x", layer: "t", size: "big" })).toEqual({ text: "size must be a number.", isError: true });
    expect(await tool("set_text", { name: "x", layer: "t", size: 12.5 })).toEqual({ text: "size must be a whole number.", isError: true });
    expect(await tool("set_text", { name: "x", layer: "t", fit: "grow" })).toEqual({ text: "fit must be one of shrink.", isError: true });
    expect(await tool("set_text", { name: "x", layer: "t", color: "red" })).toEqual({ text: 'color "red" isn\'t valid. Text color. Like "#ffffff".', isError: true });
    expect(await tool("set_text", { name: "x", layer: "t", box: { width: 10 } })).toEqual({ text: "box needs height.", isError: true });
    expect((await tool("set_text", { name: "x", layer: "t", colour: "#fff" })).text).toMatch(/^set_text has no colour\. It takes name, layer, text/);
    expect(await tool("place_image", { name: "x", layer: "t", image: "a.png", focus: { x: 2, y: 0 } })).toEqual({ text: "x must be at most 1.", isError: true });
    expect(await tool("add_layer", { name: "x", kind: "ellipse", width: 10 })).toEqual({ text: "A ellipse layer needs height.", isError: true });
    expect(await tool("graphic_new", { name: "x", preset: "square", width: 10 })).toEqual({ text: "Give one of: a template, a preset, or a width and height.", isError: true });
    expect(await tool("paint", {})).toEqual({ text: "There is no graphic tool called paint.", isError: true });
  });

  it("leaves out the nulls agents send for inputs they don't use", async () => {
    expect(await tool("graphic_layers", { name: "nothing-here", unused: null })).toEqual({ text: 'There is no graphic named "nothing-here". graphic_new makes one.', isError: true });
  });

  it("lists every tool the plan names, once, as MCP tools", () => {
    const names = GRAPHIC_TOOLS.map((tool) => tool.name);
    expect(names).toEqual(["graphic_new", "graphic_layers", "set_text", "place_image", "set_layer", "add_layer", "delete_layer", "layer_effect", "render", "export", "list_templates", "list_fonts"]);
    for (const { inputSchema } of GRAPHIC_TOOLS) expect(inputSchema.type).toBe("object");
    expect(JSON.parse(JSON.stringify(GRAPHIC_TOOLS[0]))).toEqual(expect.objectContaining({ name: "graphic_new", annotations: { readOnlyHint: false, destructiveHint: false } }));
  });
});

describe("a graphic project's files", () => {
  it("copies the GIMP file a project starts from into graphics/, and leaves it byte for byte as it was", () => {
    const source = path.join(tempDir(), "Channel template.xcf");
    fs.writeFileSync(source, Buffer.from("gimp xcf v011\0layers", "latin1"));
    const before = fs.readFileSync(source);
    const projectDir = tempDir();
    expect(copyGraphic(projectDir, source)).toBe("Channel template");
    expect(fs.readFileSync(path.join(projectDir, "graphics", "Channel template.xcf")).equals(before)).toBe(true);
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    expect(() => copyGraphic(projectDir, source)).toThrow("already exists");
    expect(() => copyGraphic(projectDir, path.join(tempDir(), "photo.png"))).toThrow("Pick a GIMP file (.xcf).");
    expect(() => copyGraphic(projectDir, path.join(tempDir(), "gone.xcf"))).toThrow("There is no file at");
  });

  it("knows the graphic rendered last, else the one saved last", () => {
    const projectDir = tempDir();
    expect(latestGraphic({ projectDir })).toBeNull();
    const write = (file: string, secondsAgo: number) => {
      fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
      fs.writeFileSync(path.join(projectDir, file), "");
      const at = new Date(Date.now() - secondsAgo * 1000);
      fs.utimesSync(path.join(projectDir, file), at, at);
    };
    write("graphics/square.xcf", 30);
    write("graphics/thumb.xcf", 20);
    expect(latestGraphic({ projectDir })).toEqual({ name: "thumb", renderedMs: null });
    write("renders/square.png", 10);
    expect(latestGraphic({ projectDir })).toEqual({ name: "square", renderedMs: fs.statSync(path.join(projectDir, "renders", "square.png")).mtimeMs });
    expect(renderFile(projectDir, "../escape")).toBeNull();
  });
});

describe.skipIf(!realGimp)(`graphic tools in ${gimpLabel}`, { timeout: 120_000 }, () => {
  sharedTests(() => realGimp!);

  const { tool, ok, file } = project(() => realGimp!);
  const BLUE = [26, 61, 124, 255];
  const GREEN = [32, 192, 96, 255];
  const WHITE = [255, 255, 255, 255];

  /** A 4:3 photo outside the project: green with a white circle in the middle. */
  let photo: string;
  beforeAll(async () => {
    await ok("graphic_new", { name: "photo", width: 800, height: 600, background: "#20c060" });
    await ok("add_layer", { name: "photo", kind: "ellipse", x: 250, y: 150, width: 300, height: 300, color: "#ffffff" });
    await ok("export", { name: "photo" });
    photo = path.join(tempDir(), "photo.png");
    fs.copyFileSync(file("exports", "photo.png"), photo);
    // It starts this suite's second GIMP, which the default 10 s for a hook doesn't always cover beside the other tests.
  }, 120_000);

  async function thumbnail(name: string) {
    await ok("graphic_new", { name, preset: "youtube_thumbnail", background: "#1a3d7c" });
    await ok("add_layer", { name, kind: "rectangle", layer: "{photo}", x: 740, y: 110, width: 500, height: 500, color: "#e0a030" });
    await ok("add_layer", { name, kind: "text", layer: "{title}", text: "OLD TITLE", x: 60, y: 260, size: 96 });
  }

  it("shrinks a long title until it fits its box on one line", async () => {
    await thumbnail("fit");
    const fitted = await ok("set_text", { name: "fit", layer: "{title}", text: "I TRIED A GIMP MCP FOR A WEEK", fit: "shrink", box: { width: 640, height: 200 } });
    expect(fitted).toMatchObject({ kind: "text", text: "I TRIED A GIMP MCP FOR A WEEK", box: "dynamic" });
    expect(fitted.size).toBeLessThan(96);
    expect(fitted.width).toBeLessThanOrEqual(640);
    // One size up no longer fits.
    const bigger = await ok("set_text", { name: "fit", layer: "{title}", size: fitted.size + 1 });
    expect(bigger.width).toBeGreaterThan(640);
  });

  it("wraps a long title inside a fixed text box and shrinks it until it fits", async () => {
    await ok("graphic_new", { name: "wrap", preset: "youtube_thumbnail" });
    await ok("add_layer", { name: "wrap", kind: "text", layer: "title", text: "SHORT", x: 60, y: 60, width: 600, height: 220, size: 96 });
    const fitted = await ok("set_text", { name: "wrap", layer: "title", text: "THIS LONG TITLE WRAPS INSIDE ITS OWN BOX", fit: "shrink" });
    expect(fitted).toMatchObject({ box: "fixed", width: 600, height: 220, text: "THIS LONG TITLE WRAPS INSIDE ITS OWN BOX" });
    expect(fitted.lines.length).toBeGreaterThan(1);
    expect(fitted.size).toBeLessThan(96);
    expect(fitted.size).toBeGreaterThan(40);
  });

  it("covers a slot with a 4:3 photo, cropped to the slot", async () => {
    await thumbnail("cover");
    const placed = await ok("place_image", { name: "cover", layer: "{photo}", image: photo });
    expect(placed).toMatchObject({ x: 740, y: 110, width: 500, height: 500, picture: { width: 667, height: 500 } });
    const slot = (await ok("graphic_layers", { name: "cover" })).layers.find((layer: { name: string }) => layer.name === "{photo}");
    expect(slot).toMatchObject({ kind: "image", x: 740, y: 110, width: 500, height: 500 });
    const { images } = await tool("render", { name: "cover" });
    expect(pngPixel(images![0]!, 990, 360)).toEqual(WHITE);
    expect(pngPixel(images![0]!, 745, 115)).toEqual(GREEN);
    // Cropped: nothing of the photo outside the slot.
    expect(pngPixel(images![0]!, 735, 360)).toEqual(BLUE);
  });

  it("keeps the focus point in view when it covers, and fits the whole photo when it contains", async () => {
    await thumbnail("focus");
    expect((await ok("place_image", { name: "focus", layer: "{photo}", image: photo, focus: { x: 0, y: 0.5 } })).picture.x).toBe(740);
    expect((await ok("place_image", { name: "focus", layer: "{photo}", image: photo, focus: { x: 1, y: 0.5 } })).picture.x).toBe(740 + 500 - 667);
    const contained = await ok("place_image", { name: "focus", layer: "{photo}", image: photo, mode: "contain" });
    expect(contained).toMatchObject({ width: 500, height: 500, picture: { x: 740, y: 110 + 62, width: 500, height: 375 } });
    const { images } = await tool("render", { name: "focus" });
    expect(pngPixel(images![0]!, 990, 140)).toEqual(BLUE);
    expect(pngPixel(images![0]!, 990, 360)).toEqual(WHITE);
  });

  it("moves, resizes, hides, reorders and renames layers", async () => {
    await thumbnail("arrange");
    await ok("set_layer", { name: "arrange", layer: "{photo}", x: 100, y: 50, width: 250, opacity: 50 });
    await ok("set_layer", { name: "arrange", layer: "{title}", visible: false, position: "bottom" });
    await ok("set_layer", { name: "arrange", layer: "Background", position: "top" });
    await ok("set_layer", { name: "arrange", layer: "Background", below: "{photo}", rename: "Backdrop" });
    const { layers } = await ok("graphic_layers", { name: "arrange" });
    expect(layers.map((layer: { name: string }) => layer.name)).toEqual(["{photo}", "Backdrop", "{title}"]);
    expect(layers[0]).toMatchObject({ x: 100, y: 50, width: 250, height: 250, opacity: 50 });
    expect(layers[2]).toMatchObject({ kind: "text", visible: false });
  });

  it("adds shapes, text and pictures, and deletes layers but not the last one", async () => {
    await ok("graphic_new", { name: "shapes", width: 400, height: 300, background: "#1a3d7c" });
    await ok("add_layer", { name: "shapes", kind: "rectangle", layer: "badge", x: 20, y: 20, width: 120, height: 60, radius: 12, color: "#20c060" });
    await ok("add_layer", { name: "shapes", kind: "ellipse", layer: "dot", x: 200, y: 100, width: 100, height: 100, color: "#ffffff", below: "badge" });
    await ok("add_layer", { name: "shapes", kind: "image", layer: "pic", image: photo, x: 0, y: 200, width: 80 });
    const { layers } = await ok("graphic_layers", { name: "shapes" });
    expect(layers.map((layer: { name: string; width: number; height: number }) => [layer.name, layer.width, layer.height])).toEqual([
      ["pic", 80, 60],
      ["badge", 120, 60],
      ["dot", 100, 100],
      ["Background", 400, 300],
    ]);
    const { images } = await tool("render", { name: "shapes" });
    expect(pngPixel(images![0]!, 80, 50)).toEqual(GREEN);
    expect(pngPixel(images![0]!, 250, 150)).toEqual(WHITE);
    expect(pngPixel(images![0]!, 22, 22)).toEqual(BLUE);
    for (const layer of ["pic", "badge", "dot"]) await ok("delete_layer", { name: "shapes", layer });
    expect(await tool("delete_layer", { name: "shapes", layer: "Background" })).toEqual({ text: "It's the only layer, so it stays.", isError: true });
  });

  it("adds, replaces and removes effects, and the text stays editable in the saved file", async () => {
    await thumbnail("effects");
    await ok("layer_effect", { name: "effects", layer: "{title}", effect: "drop_shadow", size: 10 });
    await ok("layer_effect", { name: "effects", layer: "{title}", effect: "drop_shadow", size: 20, color: "#000000" });
    await ok("layer_effect", { name: "effects", layer: "{title}", effect: "outline", size: 6 });
    await ok("layer_effect", { name: "effects", layer: "{photo}", effect: "saturation", saturation: -100 });
    await ok("layer_effect", { name: "effects", layer: "{title}", effect: "drop_shadow", remove: true });
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(file("graphics", "effects.xcf"), later, later);
    const { layers } = await ok("graphic_layers", { name: "effects" });
    expect(layers.find((layer: { name: string }) => layer.name === "{title}")).toMatchObject({ kind: "text", text: "OLD TITLE", effects: ["outline"] });
    const { images } = await tool("render", { name: "effects" });
    const [r, g, b] = pngPixel(images![0]!, 990, 360) as [number, number, number];
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(2);
  });

  it("renders at full size and at 168×94, and exports a JPG under a byte limit", async () => {
    await thumbnail("sizes");
    await ok("place_image", { name: "sizes", layer: "{photo}", image: photo });
    const { images } = await tool("render", { name: "sizes", small: true });
    expect(pngSize(images![0]!)).toEqual({ width: 1280, height: 720 });
    expect(pngSize(images![1]!)).toEqual({ width: 167, height: 94 });
    const best = await ok("export", { name: "sizes", format: "jpg" });
    expect(best).toMatchObject({ file: "exports/sizes.jpg", width: 1280, height: 720, quality: 0.92 });
    const limited = await ok("export", { name: "sizes", format: "jpg", max_bytes: best.bytes - 1, file: "sizes-small" });
    expect(limited.file).toBe("exports/sizes-small.jpg");
    expect(limited.quality).toBeLessThan(0.92);
    expect(fs.statSync(file("exports", "sizes-small.jpg")).size).toBe(limited.bytes);
    expect(limited.bytes).toBeLessThan(best.bytes);
    expect(await tool("export", { name: "sizes", format: "png", max_bytes: 1_000 })).toMatchObject({ isError: true, text: expect.stringContaining("Try jpg or webp.") });
    expect(fs.existsSync(file("exports", "sizes.png"))).toBe(false);
    await ok("export", { name: "sizes", format: "png" });
    expect(pngSize(file("exports", "sizes.png"))).toEqual({ width: 1280, height: 720 });
  });

  it("starts from a copy of a template and leaves the template as it was", async () => {
    await thumbnail("template");
    const template = path.join(tempDir(), "template.xcf");
    fs.copyFileSync(file("graphics", "template.xcf"), template);
    const before = fs.readFileSync(template);
    const copy = await ok("graphic_new", { name: "from-template", template });
    expect(copy.layers.map((layer: { name: string }) => layer.name)).toEqual(["{title}", "{photo}", "Background"]);
    await ok("set_text", { name: "from-template", layer: "{title}", text: "MY VIDEO" });
    expect(fs.readFileSync(template).equals(before)).toBe(true);
    expect(await tool("graphic_new", { name: "from-template", template })).toMatchObject({ isError: true, text: expect.stringContaining("already exists") });
  });

  it("names the fonts a graphic asks for that this computer lacks", async () => {
    await thumbnail("fonts");
    // Turn the title's font into one no computer has: same lengths, so the XCF stays valid.
    const xcf = file("graphics", "fonts.xcf");
    let wanted = "";
    const patched = fs
      .readFileSync(xcf, "latin1")
      .replace(/\(fonthash "([0-9a-f]+)"\)/g, (_, hash: string) => `(fonthash "${"0".repeat(hash.length)}")`)
      .replace(/\((fullname|family|psname) "([^"]*)"\)/g, (_, key: string, value: string) => {
        const scrambled = value.replace(/[A-Za-z]/g, "Q");
        if (key === "fullname") wanted = scrambled;
        return `(${key} "${scrambled}")`;
      });
    fs.writeFileSync(xcf, patched, "latin1");
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(xcf, later, later);
    const listed = await ok("graphic_layers", { name: "fonts" });
    expect(listed.missing_fonts).toEqual([wanted]);
    expect(listed.layers[0]).toMatchObject({ name: "{title}", font: wanted, font_missing: true });
    expect(await tool("set_text", { name: "fonts", layer: "{title}", font: "No Such Font" })).toEqual({
      text: 'There is no font "No Such Font" on this computer. list_fonts lists them.',
      isError: true,
    });
  });
});
