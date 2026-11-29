import { once } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFigmaBridge, type FigmaBridge } from "./bridge.ts";
import { connectFakePlugin, type FakePlugin } from "./fakePlugin.ts";
import { runFigmaTool, type FigmaContext } from "./tools.ts";

const TOKEN = "5".repeat(48);
let bridge: FigmaBridge;
let server: http.Server;
let plugin: FakePlugin;
let projectDir: string;

beforeAll(async () => {
  bridge = createFigmaBridge({ token: TOKEN });
  server = http.createServer().on("upgrade", (req, socket, head) => bridge.upgrade(req, socket, head));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const connected = new Promise<void>((resolve) => bridge.onChange(() => bridge.files().length === 2 && resolve()));
  plugin = await connectFakePlugin({ port, token: TOKEN, file: "thumbs" });
  // A file whose exports are 3,000 bytes, more than the fake file's.
  await connectFakePlugin({ port, token: TOKEN, file: "big", answer: ({ id }) => ({ id, ok: { data: Buffer.alloc(3_000).toString("base64") } }) });
  await connected;
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-figma-tools-"));
});

afterAll(() => {
  bridge.close();
  server.close();
  fs.rmSync(projectDir, { recursive: true, force: true });
});

const context = (file = "thumbs"): FigmaContext => ({ projectDir, file, bridge });
const lastRequest = () => plugin.requests.at(-1)!;

async function ok(tool: string, input: Record<string, unknown>) {
  const reply = await runFigmaTool(tool, input, context());
  expect(reply.isError, reply.text).toBe(false);
  return { result: JSON.parse(reply.text), images: reply.images };
}

describe("the Figma tools", () => {
  it("make a graphic at a preset and save its renders in the project for the agent to see", async () => {
    await ok("graphic_new", { name: "Thumbnails/Episode 1", preset: "youtube_thumbnail" });
    expect(lastRequest()).toMatchObject({ op: "graphic_new", args: { name: "Thumbnails/Episode 1", width: 1280, height: 720, background: "#ffffff" } });
    expect((await runFigmaTool("graphic_new", { name: "Two ways", preset: "square", width: 10 }, context())).text).toBe("Give one of: a template, a preset, or a width and height.");

    const { result, images } = await ok("render", { name: "Thumbnails/Episode 1", small: true });
    const [full, small] = [path.join(projectDir, "renders", "Thumbnails-Episode 1.png"), path.join(projectDir, "renders", "Thumbnails-Episode 1-small.png")];
    expect(result).toEqual({ file: "renders/Thumbnails-Episode 1.png", width: 1, height: 1, small: { file: "renders/Thumbnails-Episode 1-small.png", width: 1, height: 1 } });
    expect(images).toEqual([full, small]);
    expect(fs.readFileSync(full).subarray(1, 4).toString()).toBe("PNG");
  });

  it("send a picture's bytes to Figma, and refuse one it can't take or from outside the project", async () => {
    await ok("graphic_new", { name: "Photo", width: 640, height: 360 });
    await ok("add_layer", { name: "Photo", kind: "rectangle", layer: "{photo}", width: 200, height: 200 });
    const photo = path.join(projectDir, "face.png");
    fs.writeFileSync(photo, Buffer.alloc(1234, 1));
    const { result } = await ok("place_image", { name: "Photo", layer: "{photo}", image: "face.png", mode: "cover" });
    expect(result).toMatchObject({ name: "{photo}", kind: "image", bytes: 1234 });

    fs.writeFileSync(path.join(projectDir, "face.webp"), "webp");
    expect((await runFigmaTool("place_image", { name: "Photo", layer: "{photo}", image: "face.webp" }, context())).text).toBe("Figma takes PNG, JPG and GIF pictures.");
    expect((await runFigmaTool("place_image", { name: "Photo", layer: "{photo}", image: "../elsewhere.png" }, context())).text).toMatch(/outside the project folder/);
  });

  it("export to exports/, and keep nothing over max_bytes", async () => {
    await ok("graphic_new", { name: "Final", width: 64, height: 64 });
    expect((await ok("export", { name: "Final", file: "upload" })).result).toEqual({ file: "exports/upload.png", format: "png", bytes: 70, width: 1, height: 1 });
    expect(fs.existsSync(path.join(projectDir, "exports", "upload.png"))).toBe(true);

    const big = await runFigmaTool("export", { name: "Final", max_bytes: 2_000 }, context("big"));
    expect(big).toEqual({ isError: true, text: "As PNG it is 3,000 bytes, over max_bytes, so exports/Final.png wasn't written. Export it as jpg." });
    expect(fs.existsSync(path.join(projectDir, "exports", "Final.png"))).toBe(false);
  });
});
