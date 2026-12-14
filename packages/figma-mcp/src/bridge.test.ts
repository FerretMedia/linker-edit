import { once } from "node:events";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createFigmaBridge, REPLACED, type FigmaBridge, type FigmaBridgeOptions } from "./bridge.ts";
import { connectFakePlugin } from "./fakePlugin.ts";

const TOKEN = "7".repeat(48);

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

/** A bridge behind an HTTP server of its own, as the Linker-Edit server has it at /figma. */
async function serve(options: Partial<FigmaBridgeOptions> = {}) {
  const bridge = createFigmaBridge({ token: TOKEN, ...options });
  const server = http.createServer();
  server.on("upgrade", (req, socket, head) => bridge.upgrade(req, socket, head));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  running.push(() => {
    bridge.close();
    server.close();
  });
  return { bridge, port: (server.address() as AddressInfo).port };
}

/** Waits until the bridge has this many files. */
function files(bridge: FigmaBridge, count: number): Promise<string[]> {
  const names = () => bridge.files().map((file) => file.file);
  if (bridge.files().length === count) return Promise.resolve(names());
  return new Promise((resolve) => bridge.onChange(() => bridge.files().length === count && resolve(names())));
}

describe("the Figma bridge", () => {
  it("knows a plugin by the file it says hello from, and gets its answers", async () => {
    const { bridge, port } = await serve();
    await expect(bridge.call("thumbs", "graphic_layers")).rejects.toThrow(/isn't connected.*run Linker-Edit's plugin/);
    await connectFakePlugin({ port, token: TOKEN, file: "thumbs", name: "Thumbnails", key: "AbC123" });
    await files(bridge, 1);
    expect(bridge.files()).toEqual([{ file: "thumbs", name: "Thumbnails", key: "AbC123", version: "fake" }]);
    expect(await bridge.call("thumbs", "graphic_new", { name: "Thumbnail", width: 1280, height: 720 })).toMatchObject({ name: "Thumbnail", width: 1280 });
    await expect(bridge.call("thumbs", "set_text", { name: "Missing", layer: "title" })).rejects.toThrow('There is no graphic named "Missing".');
  });

  it("refuses a plugin without this computer's token", async () => {
    const { bridge, port } = await serve();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/figma?token=${"0".repeat(48)}`, { origin: "null" });
    const [request, response] = (await once(socket, "unexpected-response")) as [http.ClientRequest, http.IncomingMessage];
    expect(response.statusCode).toBe(401);
    request.destroy();
    expect(bridge.files()).toEqual([]);
  });

  it("keeps two files apart, and a second window of one file takes over from the first", async () => {
    const { bridge, port } = await serve();
    const posters = await connectFakePlugin({ port, token: TOKEN, file: "posters" });
    const thumbs = await connectFakePlugin({ port, token: TOKEN, file: "thumbs" });
    expect(await files(bridge, 2)).toEqual(["posters", "thumbs"]);
    await bridge.call("posters", "graphic_new", { name: "Poster", width: 1080, height: 1350 });
    await expect(bridge.call("thumbs", "graphic_layers", { name: "Poster" })).rejects.toThrow("no graphic");
    expect(posters.requests.map((request) => request.op)).toEqual(["graphic_new"]);
    expect(thumbs.requests.map((request) => request.op)).toEqual(["graphic_layers"]);

    const replaced = once(thumbs.socket, "close");
    const again = await connectFakePlugin({ port, token: TOKEN, file: "thumbs" });
    expect((await replaced)[0]).toBe(REPLACED);
    await bridge.call("thumbs", "list_fonts");
    expect(again.requests.map((request) => request.op)).toEqual(["list_fonts"]);
    expect(await files(bridge, 2)).toEqual(["posters", "thumbs"]);
  });

  it("ends a call when the plugin stops before it answers, with what to do", async () => {
    const { bridge, port } = await serve();
    const plugin = await connectFakePlugin({ port, token: TOKEN, file: "thumbs", name: "Thumbnails", answer: () => null });
    await files(bridge, 1);
    const call = bridge.call("thumbs", "render", { name: "Thumbnail" });
    await plugin.close();
    await expect(call).rejects.toThrow(`The Figma file "Thumbnails" stopped Linker-Edit's plugin before it answered. Open the file in Figma and run Linker-Edit's plugin`);
    expect(bridge.files()).toEqual([]);
  });

  it("gives up on a call that takes too long, and the file stays connected", async () => {
    const { bridge, port } = await serve({ callMs: 50 });
    let first = true;
    await connectFakePlugin({ port, token: TOKEN, file: "thumbs", name: "Thumbnails", answer: (request) => (first ? ((first = false), null) : { id: request.id, ok: ["Inter Bold"] }) });
    await files(bridge, 1);
    await expect(bridge.call("thumbs", "render", { name: "Thumbnail" })).rejects.toThrow('Figma took longer than 0.05 s on render in "Thumbnails".');
    expect(await bridge.call("thumbs", "list_fonts")).toEqual(["Inter Bold"]);
  });
});
