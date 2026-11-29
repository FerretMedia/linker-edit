// A stand-in for Linker-Edit's plugin in Figma, for tests: it opens /figma as the plugin's window does, says hello for
// its file, and answers ops on a small file of its own, or as a test's answer says.
import { once } from "node:events";
import { WebSocket } from "ws";
import type { FigmaHello, FigmaReply, FigmaRequest } from "../../shared/figma.ts";

interface Layer {
  name: string;
  kind: "text" | "image" | "shape";
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  /** For an image layer, how many bytes its picture has. */
  bytes?: number;
}

interface Graphic {
  name: string;
  width: number;
  height: number;
  layers: Layer[];
}

/** A 1×1 PNG, for every render and export. */
export const FAKE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

type Args = Record<string, unknown>;

/** The ops on a file of graphics in memory, enough for the tools' tests and a replayed turn. */
function fakeFile(): (op: string, args: Args) => unknown {
  const graphics = new Map<string, Graphic>();
  const graphic = (name: unknown) => graphics.get(String(name)) ?? fail(`There is no graphic named "${String(name)}".`);
  const layer = (args: Args) => graphic(args.name).layers.find((candidate) => candidate.name === args.layer) ?? fail(`There is no layer named "${String(args.layer)}".`);
  const ops: Record<string, (args: Args) => unknown> = {
    graphic_new(args) {
      if (graphics.has(String(args.name))) fail(`There is a graphic named "${String(args.name)}" already.`);
      const from = args.template === undefined ? undefined : graphic(args.template);
      const made: Graphic = { name: String(args.name), width: from?.width ?? Number(args.width), height: from?.height ?? Number(args.height), layers: structuredClone(from?.layers ?? []) };
      graphics.set(made.name, made);
      return made;
    },
    graphic_layers: (args) => (args.name === undefined ? { graphics: [...graphics.values()].map(({ name, width, height }) => ({ name, width, height })) } : graphic(args.name)),
    add_layer(args) {
      const kind = args.kind === "text" ? "text" : args.kind === "image" ? "image" : "shape";
      const added: Layer = { name: String(args.layer ?? args.kind), kind, x: Number(args.x ?? 0), y: Number(args.y ?? 0), width: Number(args.width ?? 100), height: Number(args.height ?? 100) };
      if (kind === "text") added.text = String(args.text);
      if (kind === "image") added.bytes = Buffer.from(String(args.image), "base64").length;
      graphic(args.name).layers.unshift(added);
      return added;
    },
    set_text(args) {
      const found = layer(args);
      if (found.kind !== "text") fail(`"${found.name}" isn't a text layer.`);
      if (typeof args.text === "string") found.text = args.text;
      return found;
    },
    place_image(args) {
      const found = layer(args);
      found.kind = "image";
      found.bytes = Buffer.from(String(args.image), "base64").length;
      return found;
    },
    delete_layer(args) {
      const { layers } = graphic(args.name);
      layers.splice(layers.indexOf(layer(args)), 1);
      return null;
    },
    render: (args) => (graphic(args.name), { png: FAKE_PNG, ...(args.small ? { small: FAKE_PNG } : {}) }),
    export: (args) => (graphic(args.name), { data: FAKE_PNG }),
    list_fonts: (args) => ["Inter Bold", "Inter Regular", "Roboto Bold"].filter((font) => font.toLowerCase().includes(String(args.query ?? "").toLowerCase())),
    figma_run: (args) => ({ ran: args.code, graphic: args.name ?? null }),
  };
  return (op, args) => (ops[op] ?? (() => fail(`This plugin can't do ${op}.`)))(args);
}

function fail(message: string): never {
  throw new Error(message);
}

export interface FakePluginOptions {
  port: number;
  token: string;
  file?: string;
  name?: string;
  key?: string | null;
  /** Answers a request in place of the fake file; null leaves it unanswered. */
  answer?: (request: FigmaRequest) => FigmaReply | null;
}

export interface FakePlugin {
  /** The requests it got, in order. */
  requests: FigmaRequest[];
  socket: WebSocket;
  close(): Promise<void>;
}

/** Connects a fake plugin and says hello; it is in the bridge's files once the bridge has read that. */
export async function connectFakePlugin({ port, token, file = "fake-file", name = "Fake file", key = null, answer }: FakePluginOptions): Promise<FakePlugin> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/figma?token=${encodeURIComponent(token)}`, { origin: "null" });
  const requests: FigmaRequest[] = [];
  const run = fakeFile();
  socket.on("message", (data) => {
    const request = JSON.parse(String(data)) as FigmaRequest;
    requests.push(request);
    let reply: FigmaReply | null;
    if (answer) reply = answer(request);
    else {
      try {
        reply = { id: request.id, ok: run(request.op, request.args) ?? null };
      } catch (error) {
        reply = { id: request.id, error: (error as Error).message };
      }
    }
    if (reply) socket.send(JSON.stringify(reply));
  });
  await once(socket, "open");
  socket.send(JSON.stringify({ hello: { file, name, key, version: "fake" } } satisfies FigmaHello));
  return {
    requests,
    socket,
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      socket.close();
      await once(socket, "close");
    },
  };
}
