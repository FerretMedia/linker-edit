// The graphic tools against this computer's real GIMP: makes a template, fills a copy with a long title and a
// 4:3 photo, renders and exports it, then reopens the saved XCF in a fresh GIMP and checks the result. Logs the
// wall time of every tool call and fails when warm calls are slower than the plan allows.
//   npm run test:gimp
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { findGimp } from "@linker-edit/gimp-mcp/find.ts";
import { runGraphicTool } from "@linker-edit/gimp-mcp/tools.ts";
import { createGimpWorker, gimpBridgeCommand, type GimpWorker } from "@linker-edit/gimp-mcp/worker.ts";

const TITLE = "I TRIED A GIMP MCP FOR A WEEK AND THIS HAPPENED";
const BOX = { width: 640, height: 300 };
const SLOT = { x: 740, y: 110, width: 500, height: 500 };
const WARM_RUNS = 5;
const LIMITS = { set_text: 200, render: 1_000 };

const status = await findGimp();
if (status.state !== "found") {
  console.error(`No GIMP 3.2 or newer on this computer${status.tooOld ? ` (found ${status.tooOld})` : ""}. Get it at ${status.download}`);
  process.exit(1);
}
console.log(`GIMP ${status.version}: ${status.console}`);

const projectDir = path.join(os.tmpdir(), "linker-edit-gimp-check");
fs.rmSync(projectDir, { recursive: true, force: true });
fs.mkdirSync(projectDir, { recursive: true });

const pids = new Set<number>();
let gimp: GimpWorker = createGimpWorker({ command: gimpBridgeCommand(status.console) });
const failures: string[] = [];

async function call(tool: string, input: Record<string, unknown>) {
  const started = performance.now();
  const reply = await runGraphicTool(tool, input, { projectDir, templates: [], gimp });
  const ms = Math.round(performance.now() - started);
  const pid = gimp.pid();
  if (pid) pids.add(pid);
  console.log(`  ${tool.padEnd(15)} ${String(ms).padStart(5)} ms`);
  if (reply.isError) throw new Error(`${tool}: ${reply.text}`);
  return { ms, result: JSON.parse(reply.text), images: reply.images ?? [] };
}

function check(what: string, pass: boolean, detail: string) {
  console.log(`  ${pass ? "PASS" : "FAIL"} ${what}: ${detail}`);
  if (!pass) failures.push(what);
}

function spread(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)]!, min: sorted[0]!, max: sorted.at(-1)! };
}

function pngSize(file: string) {
  const header = fs.readFileSync(file).subarray(16, 24);
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4) };
}

/** gimp-console processes still running on this computer. */
function leftovers(): string[] {
  const listed =
    process.platform === "win32"
      ? execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" })
      : execFileSync("ps", ["-A", "-o", "pid=,comm="], { encoding: "utf8" });
  return listed.split(/\r?\n/).filter((line) => /gimp-console/i.test(line));
}

console.log("Template");
const cold = await call("graphic_new", { name: "template", preset: "youtube_thumbnail", background: "#1a3d7c" });
await call("add_layer", { name: "template", kind: "rectangle", layer: "{photo}", ...SLOT, color: "#e0a030" });
await call("add_layer", { name: "template", kind: "text", layer: "{title}", text: "OLD TITLE", x: 60, y: 260, size: 96, color: "#ffffff" });
await call("layer_effect", { name: "template", layer: "{title}", effect: "drop_shadow", size: 12 });

console.log("A 4:3 photo");
await call("graphic_new", { name: "photo", width: 800, height: 600, background: "#2f8f5b" });
await call("add_layer", { name: "photo", kind: "ellipse", layer: "sun", x: 250, y: 120, width: 300, height: 300, color: "#ffd23f" });
await call("add_layer", { name: "photo", kind: "rectangle", layer: "ground", x: 0, y: 430, width: 800, height: 170, color: "#5b3a1e" });
await call("export", { name: "photo", format: "png" });

console.log("Fill a copy of the template");
await call("graphic_new", { name: "thumbnail", template: "graphics/template.xcf" });
const filled = await call("set_text", { name: "thumbnail", layer: "{title}", text: TITLE, fit: "shrink", box: BOX });
await call("place_image", { name: "thumbnail", layer: "{photo}", image: "exports/photo.png", mode: "cover" });
const rendered = await call("render", { name: "thumbnail", small: true });
const exported = await call("export", { name: "thumbnail", format: "png", max_bytes: 2_000_000 });

console.log(`Warm calls, ${WARM_RUNS} runs each`);
await call("graphic_new", { name: "warm", template: "graphics/thumbnail.xcf" });
const setTexts: number[] = [];
const renders: number[] = [];
for (let run = 0; run < WARM_RUNS; run++) {
  const text = run % 2 ? TITLE : "A SHORTER TITLE THAN BEFORE";
  setTexts.push((await call("set_text", { name: "warm", layer: "{title}", text, fit: "shrink", box: BOX })).ms);
  renders.push((await call("render", { name: "warm" })).ms);
}

console.log("Reopen the saved thumbnail in a fresh GIMP");
gimp.close();
gimp = createGimpWorker({ command: gimpBridgeCommand(status.console) });
const reopenedCold = await call("graphic_layers", { name: "thumbnail" });
const layers = reopenedCold.result.layers as { name: string; kind: string; text?: string; x: number; y: number; width: number; height: number }[];
const title = layers.find((layer) => layer.name === "{title}");
const photo = layers.find((layer) => layer.name === "{photo}");
gimp.close();

console.log("Checks");
check("title is still a text layer with the new words", title?.kind === "text" && title.text === TITLE, `${title?.kind} "${title?.text}"`);
check(
  "photo layer's bounds equal the slot's",
  photo !== undefined && photo.x === SLOT.x && photo.y === SLOT.y && photo.width === SLOT.width && photo.height === SLOT.height,
  `${photo?.x},${photo?.y} ${photo?.width}×${photo?.height}, slot ${SLOT.x},${SLOT.y} ${SLOT.width}×${SLOT.height}`,
);
check("title layer is narrower than its box", title !== undefined && title.width < BOX.width, `${title?.width} px at ${filled.result.size} px type, box ${BOX.width} px`);
const exportFile = path.join(projectDir, exported.result.file as string);
const size = pngSize(exportFile);
const bytes = fs.statSync(exportFile).size;
check("export is 1280×720", size.width === 1280 && size.height === 720, `${size.width}×${size.height}`);
check("export is under 2 MB", bytes < 2_000_000, `${bytes} bytes`);

const warmText = spread(setTexts);
const warmRender = spread(renders);
console.log("Timings");
console.log(`  cold start, first call (graphic_new): ${cold.ms} ms; again on reopen (graphic_layers): ${reopenedCold.ms} ms`);
console.log(`  first fill set_text: ${filled.ms} ms; render with the 168×94 copy: ${rendered.ms} ms`);
console.log(`  warm set_text: median ${warmText.median} ms, ${warmText.min} to ${warmText.max} ms over ${WARM_RUNS} runs`);
console.log(`  warm render 1280×720: median ${warmRender.median} ms, ${warmRender.min} to ${warmRender.max} ms over ${WARM_RUNS} runs`);
check(`every warm set_text under ${LIMITS.set_text} ms`, Math.max(warmText.max, filled.ms) <= LIMITS.set_text, `slowest ${Math.max(warmText.max, filled.ms)} ms`);
check(`every warm 1280×720 render under ${LIMITS.render} ms`, warmRender.max <= LIMITS.render, `slowest ${warmRender.max} ms`);

await new Promise((resolve) => setTimeout(resolve, 500));
const alive = [...pids].filter((pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
});
check("no GIMP worker left running", alive.length === 0 && leftovers().length === 0, alive.length || leftovers().length ? `still running: ${[...alive, ...leftovers()].join(", ")}` : "none");

console.log(`Render: ${rendered.images[0]}`);
console.log(`Small:  ${rendered.images[1]}`);
console.log(`Export: ${exportFile}`);
if (failures.length) {
  console.error(`${failures.length} check(s) failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("All checks passed.");
