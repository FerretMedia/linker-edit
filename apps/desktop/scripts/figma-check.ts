// The Figma tools against Linker-Edit's plugin in a real Figma: writes the plugin for this check's own port, waits for
// you to run it in a scratch file, then makes a 1280×720 graphic, fits a long title into its box, puts a 4:3 photo
// into a slot, renders and exports, and checks the result. Logs the wall time of every tool call.
//   npm run test:figma
// Then in Figma desktop: Plugins, Development, Import plugin from manifest (the path this prints), open a scratch
// design file, and run Plugins, Development, Linker-Edit. Set LINKER_EDIT_FIGMA_PORT for another port than 4391.
import { once } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { createFigmaBridge } from "@linker-edit/figma-mcp/bridge.ts";
import { writeFigmaPlugin } from "@linker-edit/figma-mcp/plugin.ts";
import { runFigmaTool } from "@linker-edit/figma-mcp/tools.ts";

const PORT = Number(process.env.LINKER_EDIT_FIGMA_PORT ?? 4391);
const WAIT_MS = 5 * 60_000;
const TITLE = "I TRIED A FIGMA PLUGIN INSTEAD OF AN MCP FOR A WEEK AND THIS HAPPENED";
const BOX = { width: 640, height: 300 };
const SLOT = { x: 740, y: 110, width: 500, height: 500 };

const root = path.join(os.tmpdir(), "linker-edit-figma-check");
const pluginDir = path.join(root, "plugin");
const projectDir = path.join(root, "project");
fs.rmSync(projectDir, { recursive: true, force: true });
fs.mkdirSync(projectDir, { recursive: true });

/** A 4:3 PNG photo stand-in: a gradient, so a crop shows. */
function writePhoto(file: string, width: number, height: number) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set([Math.round((255 * x) / width), Math.round((255 * y) / height), 128], y * (width * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}

const pngSize = (file: string) => ({ width: fs.readFileSync(file).readUInt32BE(16), height: fs.readFileSync(file).readUInt32BE(20) });

const bridge = createFigmaBridge({ token: writeFigmaPlugin(pluginDir, { port: PORT, version: "figma-check" }) });
const server = http.createServer().on("upgrade", (req, socket, head) => bridge.upgrade(req, socket, head));
server.listen(PORT, "127.0.0.1");
await once(server, "listening");
console.log(`Import ${path.join(pluginDir, "manifest.json")} in Figma desktop (Plugins, Development, Import plugin from manifest),`);
console.log("then run Plugins, Development, Linker-Edit in a scratch design file. Waiting…");

const file = await new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`No plugin connected within ${WAIT_MS / 60_000} minutes.`)), WAIT_MS);
  bridge.onChange(() => {
    const connected = bridge.files()[0];
    if (connected) {
      clearTimeout(timer);
      console.log(`Connected: "${connected.name}" (key ${connected.key ?? "not given"})`);
      resolve(connected.file);
    }
  });
});

const failures: string[] = [];
async function call(tool: string, input: Record<string, unknown>) {
  const started = performance.now();
  const reply = await runFigmaTool(tool, input, { projectDir, file, bridge });
  console.log(`  ${tool.padEnd(15)} ${String(Math.round(performance.now() - started)).padStart(5)} ms`);
  if (reply.isError) throw new Error(`${tool}: ${reply.text}`);
  return JSON.parse(reply.text) as Record<string, unknown>;
}
function check(what: string, pass: boolean, detail: string) {
  console.log(`  ${pass ? "PASS" : "FAIL"} ${what}: ${detail}`);
  if (!pass) failures.push(what);
}

type Layer = { name: string; kind: string; x: number; y: number; width: number; height: number; text?: string };
const name = `Linker-Edit check ${new Date().toISOString().slice(11, 19)}`;
try {
  writePhoto(path.join(projectDir, "photo.png"), 800, 600);
  await call("graphic_new", { name, preset: "youtube_thumbnail" });
  await call("add_layer", { name, kind: "text", layer: "{title}", text: "OLD TITLE", x: 40, y: 110, size: 96 });
  await call("set_text", { name, layer: "{title}", text: TITLE, fit: "shrink", box: BOX });
  await call("add_layer", { name, kind: "rectangle", layer: "{photo}", ...SLOT });
  await call("place_image", { name, layer: "{photo}", image: "photo.png", mode: "cover", focus: { x: 0.7, y: 0.5 } });
  const rendered = await call("render", { name, small: true });
  const exported = await call("export", { name, max_bytes: 2_000_000 });
  const ran = await call("figma_run", { name, code: "return graphic.children.map((node) => node.name)" });

  const { width, height, layers } = (await call("graphic_layers", { name })) as unknown as { width: number; height: number; layers: Layer[] };
  const title = layers.find((layer) => layer.name === "{title}");
  const photo = layers.find((layer) => layer.name === "{photo}");
  check("graphic", width === 1280 && height === 720, `${width}×${height}`);
  check("title", title?.kind === "text" && title.text === TITLE && title.width <= BOX.width, `${title?.kind} "${title?.text}", ${title?.width} px wide in a ${BOX.width} px box`);
  check("photo", photo?.kind === "image" && photo.x === SLOT.x && photo.y === SLOT.y && photo.width === SLOT.width && photo.height === SLOT.height, JSON.stringify(photo));
  const render = pngSize(path.join(projectDir, String(rendered.file)));
  check("render", render.width === 1280 && render.height === 720, `${rendered.file} ${render.width}×${render.height}`);
  const exportFile = path.join(projectDir, String(exported.file));
  const sent = pngSize(exportFile);
  check("export", sent.width === 1280 && sent.height === 720 && fs.statSync(exportFile).size < 2_000_000, `${exported.file} ${sent.width}×${sent.height}, ${fs.statSync(exportFile).size} bytes`);
  // Figma lists a frame's children bottom first.
  check("figma_run", JSON.stringify(ran) === JSON.stringify(["{title}", "{photo}"]), JSON.stringify(ran));
} catch (error) {
  failures.push((error as Error).message);
  console.error(error);
} finally {
  bridge.close();
  server.close();
}
console.log(failures.length ? `FAILED: ${failures.join(", ")}` : `All passed. Renders and exports are in ${projectDir}.`);
process.exit(failures.length ? 1 : 0);
