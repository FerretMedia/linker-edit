import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cachedInfo, renderInfo, type RenderPreview, type Template } from "@linker-edit/gimp-mcp/templates.ts";
import { fakeBridge, gimpLabel, pngSize, realGimp, requests } from "@linker-edit/gimp-mcp/testing.ts";
import { runGraphicTool } from "@linker-edit/gimp-mcp/tools.ts";
import { createGimpWorker, type BridgeCommand } from "@linker-edit/gimp-mcp/worker.ts";
import { createTemplatePreviews } from "./previews.ts";

const dirs: string[] = [];
const workers: { close(): void }[] = [];
afterAll(() => {
  for (const worker of workers) worker.close();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-previews-"));
  dirs.push(dir);
  return dir;
}

function worker(command: BridgeCommand) {
  const gimp = createGimpWorker({ command });
  workers.push(gimp);
  return { gimp, render: ((args) => gimp.call("preview", args)) as RenderPreview };
}

/** A template in a templates folder; for the stand-in bridge a GIMP file is JSON. */
function template(name: string, graphic: object): Template {
  const dir = tempDir();
  const file = path.join(dir, `${name}.xcf`);
  fs.writeFileSync(file, JSON.stringify(graphic));
  return { name, file, root: { label: "Your own", dir } };
}

const THUMBNAIL = {
  width: 1280,
  height: 720,
  layers: [
    { name: "{title}", kind: "text", x: 60, y: 260, width: 600, height: 120, text: "OLD TITLE" },
    { name: "{photo}", kind: "image", x: 740, y: 110, width: 500, height: 500 },
  ],
};

describe("a template's preview", () => {
  it("is rendered once and kept next to the template with its size and layers, until the file changes", async () => {
    const log = path.join(tempDir(), "requests.jsonl");
    const { render } = worker(fakeBridge(log));
    const thumbnail = template("Thumbnail", THUMBNAIL);
    expect(cachedInfo(thumbnail)).toBeNull();

    const info = await renderInfo(thumbnail, render);
    expect(info).toMatchObject({
      width: 1280,
      height: 720,
      layers: [
        { name: "{title}", kind: "text", text: "OLD TITLE" },
        { name: "{photo}", kind: "image" },
      ],
      preview: path.join(path.dirname(thumbnail.file), ".previews", "Thumbnail.png"),
    });
    expect(fs.existsSync(info.preview)).toBe(true);
    expect(cachedInfo(thumbnail)).toEqual(info);
    // GIMP reads the template and leaves it alone: it's never one of the files it works on.
    expect(requests(log).map(({ op, args }) => [op, args])).toEqual([["preview", { file: thumbnail.file, out: expect.stringMatching(/\.png$/), size: 640 }]]);
    expect(fs.readdirSync(path.dirname(info.preview)).sort()).toEqual(["Thumbnail.json", "Thumbnail.png"]);

    fs.writeFileSync(thumbnail.file, JSON.stringify({ ...THUMBNAIL, width: 1080, height: 1080 }));
    expect(cachedInfo(thumbnail)).toBeNull();
    expect(await renderInfo(thumbnail, render)).toMatchObject({ width: 1080, height: 1080 });
  });

  it("is rendered behind the list, which hears when it's there; a file GIMP can't read says why, and isn't tried again until it changes", async () => {
    const thumbnail = template("Thumbnail", THUMBNAIL);
    const broken = template("Broken", THUMBNAIL);
    fs.writeFileSync(broken.file, "not a GIMP file");
    const log = path.join(tempDir(), "requests.jsonl");
    const { render } = worker(fakeBridge(log));
    const changed = vi.fn();
    let installed = false;
    const previews = createTemplatePreviews({ render, canRender: () => installed, changed });
    vi.spyOn(console, "error").mockImplementation(() => {});

    // Without GIMP nothing is asked for.
    expect(previews.peek(thumbnail)).toBeNull();
    expect(requests(log)).toEqual([]);
    installed = true;
    expect(previews.peek(thumbnail)).toBeNull();
    expect(previews.peek(thumbnail)).toBeNull();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(previews.peek(thumbnail)).toMatchObject({ width: 1280, height: 720 });

    // The list hears about a failure too, so it stops saying a preview is coming.
    previews.peek(broken);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Couldn't render a preview of ${broken.file}`));
    expect(previews.failure(broken)).toContain("JSON");
    expect(previews.peek(broken)).toBeNull();
    expect(requests(log).map((request) => request.args.file)).toEqual([thumbnail.file, broken.file]);
    fs.writeFileSync(broken.file, JSON.stringify(THUMBNAIL));
    expect(previews.failure(broken)).toBeNull();
    previews.peek(broken);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
    expect(previews.failure(thumbnail)).toBeNull();
  });
});

describe.skipIf(!realGimp)(`a template's preview in ${gimpLabel}`, { timeout: 120_000 }, () => {
  it("is the template at most 640 pixels across, with its text layers' words and fonts", async () => {
    const { gimp, render } = worker(realGimp!);
    const projectDir = tempDir();
    const tool = async (name: string, input: Record<string, unknown>) => {
      const reply = await runGraphicTool(name, input, { projectDir, templates: [], gimp });
      expect(reply.isError, reply.text).toBe(false);
    };
    await tool("graphic_new", { name: "made", preset: "youtube_thumbnail", background: "#1a3d7c" });
    await tool("add_layer", { name: "made", kind: "rectangle", layer: "{photo}", x: 740, y: 110, width: 500, height: 500, color: "#e0a030" });
    await tool("add_layer", { name: "made", kind: "text", layer: "{title}", text: "OLD TITLE", x: 60, y: 260, size: 96 });
    const dir = tempDir();
    const file = path.join(dir, "Thumbnail.xcf");
    fs.copyFileSync(path.join(projectDir, "graphics", "made.xcf"), file);
    const before = fs.readFileSync(file);

    const info = await renderInfo({ name: "Thumbnail", file, root: { label: "Your own", dir } }, render);
    expect(info).toMatchObject({ width: 1280, height: 720 });
    expect(info.layers.map(({ name, kind, text }) => ({ name, kind, text }))).toEqual([
      { name: "{title}", kind: "text", text: "OLD TITLE" },
      { name: "{photo}", kind: "image", text: undefined },
      { name: "Background", kind: "image", text: undefined },
    ]);
    expect(info.layers[0]!.font).toBeTruthy();
    expect(pngSize(info.preview)).toEqual({ width: 640, height: 360 });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
