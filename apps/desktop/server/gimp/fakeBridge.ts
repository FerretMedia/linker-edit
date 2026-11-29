// A stand-in for bridge.py in GIMP, for tests: the same protocol and the ops the shared tests use, with a
// working file that is JSON instead of XCF. Each request it gets is added to the file LINKER_EDIT_FAKE_GIMP_LOG names.
import * as fs from "node:fs";
import * as net from "node:net";
import { createInterface } from "node:readline";

interface Layer {
  name: string;
  kind: "text" | "image";
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
}

interface Graphic {
  width: number;
  height: number;
  layers: Layer[];
}

type Args = { xcf: string } & Record<string, unknown>;

const token = process.env.LINKER_EDIT_GIMP_TOKEN;
const log = process.env.LINKER_EDIT_FAKE_GIMP_LOG;
const images = new Map<string, Graphic>();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function load(xcf: string): Graphic {
  const graphic = JSON.parse(fs.readFileSync(xcf, "utf8")) as Graphic;
  images.set(xcf, graphic);
  return graphic;
}

const image = (xcf: string) => images.get(xcf) ?? load(xcf);

function find(graphic: Graphic, name: unknown): Layer {
  const layer = graphic.layers.find((candidate) => candidate.name === name);
  if (!layer) throw new Error(`There is no layer named "${String(name)}".`);
  return layer;
}

const ops: Record<string, { changes?: boolean; run: (args: Args) => unknown }> = {
  open: { run: (a) => (load(a.xcf), null) },
  graphic_new: {
    changes: true,
    run: (a) => {
      const [width, height] = [a.width as number, a.height as number];
      images.set(a.xcf, { width, height, layers: [{ name: "Background", kind: "image", x: 0, y: 0, width, height }] });
      return image(a.xcf);
    },
  },
  graphic_layers: { run: (a) => image(a.xcf) },
  add_layer: {
    changes: true,
    run: (a) => {
      const layer: Layer = {
        name: (a.layer as string | undefined) ?? (a.kind as string),
        kind: a.kind === "text" ? "text" : "image",
        x: (a.x as number | undefined) ?? 0,
        y: (a.y as number | undefined) ?? 0,
        width: (a.width as number | undefined) ?? 100,
        height: (a.height as number | undefined) ?? 100,
        ...(a.kind === "text" ? { text: a.text as string } : {}),
      };
      image(a.xcf).layers.unshift(layer);
      return layer;
    },
  },
  set_text: {
    changes: true,
    run: (a) => {
      const layer = find(image(a.xcf), a.layer);
      if (typeof a.text === "string") layer.text = a.text;
      return layer;
    },
  },
  render: {
    run: (a) => {
      fs.writeFileSync(a.out as string, PNG);
      if (a.small) fs.writeFileSync(a.small as string, PNG);
      return { file: a.out, width: 1, height: 1, ...(a.small ? { small: { file: a.small, width: 1, height: 1 } } : {}) };
    },
  },
  preview: {
    run: (a) => {
      fs.writeFileSync(a.out as string, PNG);
      return JSON.parse(fs.readFileSync(a.file as string, "utf8")) as Graphic;
    },
  },
  list_fonts: { run: () => ["Sans-serif", "Sans-serif Bold"] },
  sleep: { run: (a) => new Promise((resolve) => setTimeout(() => resolve(null), a.ms as number)) },
};

async function answer(op: string, args: Args): Promise<{ ok: unknown } | { error: string }> {
  const entry = ops[op];
  if (!entry) return { error: `There is no op ${op}.` };
  try {
    const ok = await entry.run(args);
    if (entry.changes) fs.writeFileSync(args.xcf, JSON.stringify(images.get(args.xcf)));
    return { ok };
  } catch (error) {
    if (entry.changes) images.delete(args.xcf);
    return { error: (error as Error).message };
  }
}

const server = net.createServer((socket) => {
  let trusted = false;
  let turn = Promise.resolve();
  createInterface({ input: socket }).on("line", (line) => {
    turn = turn.then(async () => {
      const request = JSON.parse(line) as { id: number; token: string; op: string; args: Args };
      if (log) fs.appendFileSync(log, `${JSON.stringify({ ...request, at: Date.now() })}\n`);
      if (request.token !== token) {
        socket.end(`${JSON.stringify({ id: request.id, error: "Wrong token." })}\n`);
        return;
      }
      trusted = true;
      socket.write(`${JSON.stringify({ id: request.id, ...(await answer(request.op, request.args)) })}\n`);
    });
  });
  socket.on("close", () => {
    if (trusted) process.exit(0);
  });
});

server.listen(0, "127.0.0.1", () => console.log(`LINKER_EDIT_GIMP_READY ${(server.address() as net.AddressInfo).port}`));
