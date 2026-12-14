// Bridges for the graphic tools' tests, with and without GIMP.
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { findGimp } from "./find.ts";
import { BRIDGE_SCRIPT, gimpBridgeCommand, type BridgeCommand, type BridgeRequest } from "./worker.ts";

const FAKE_BRIDGE = fileURLToPath(new URL("./fakeBridge.ts", import.meta.url));
const PYTHON = process.platform === "win32" ? "python" : "python3";

/** Whether this computer has the Python bridgeWithoutGimp runs bridge.py in. */
export const hasPython = spawnSync(PYTHON, ["--version"], { stdio: "ignore" }).status === 0;

/** fakeBridge.ts, which logs every request it gets to `log`. */
export function fakeBridge(log: string): BridgeCommand {
  return { file: process.execPath, args: [FAKE_BRIDGE], env: { LINKER_EDIT_FAKE_GIMP_LOG: log } };
}

/** The requests fakeBridge.ts got, in order. */
export function requests(log: string): (BridgeRequest & { at: number })[] {
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as BridgeRequest & { at: number });
}

/** bridge.py itself in this computer's Python, with empty GIMP modules: its protocol works, its ops fail. */
export function bridgeWithoutGimp(): BridgeCommand {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-no-gimp-"));
  fs.mkdirSync(path.join(dir, "gi", "repository"), { recursive: true });
  fs.writeFileSync(path.join(dir, "gi", "__init__.py"), "");
  fs.writeFileSync(path.join(dir, "gi", "repository", "__init__.py"), "Babl = Gegl = Gimp = Gio = None\n");
  return { file: PYTHON, args: [BRIDGE_SCRIPT], env: { PYTHONPATH: dir } };
}

const gimp = await findGimp();

/** bridge.py in this computer's GIMP, or null when it has no GIMP 3.2. */
export const realGimp: BridgeCommand | null = gimp.state === "found" ? gimpBridgeCommand(gimp.console) : null;
export const gimpLabel = gimp.state === "found" ? `GIMP ${gimp.version}` : "GIMP (not installed)";

export function pngSize(file: string): { width: number; height: number } {
  const header = fs.readFileSync(file).subarray(16, 24);
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4) };
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

/** A pixel of an 8-bit, non-interlaced PNG, as [r, g, b, a]. */
export function pngPixel(file: string, x: number, y: number): number[] {
  const data = fs.readFileSync(file);
  const chunks: Buffer[] = [];
  let header: Buffer | undefined;
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at);
    const type = data.toString("ascii", at + 4, at + 8);
    if (type === "IHDR") header = data.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") chunks.push(data.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const width = header!.readUInt32BE(0);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[header![9]!]!;
  if (header![8] !== 8 || header![12] !== 0) throw new Error("Only 8-bit, non-interlaced PNGs.");
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  let previous = Buffer.alloc(stride);
  for (let row = 0; row <= y; row++) {
    const start = row * (stride + 1);
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels]! : 0;
      const up = previous[i]!;
      const corner = i >= channels ? previous[i - channels]! : 0;
      line[i] = line[i]! + [0, left, up, (left + up) >> 1, paeth(left, up, corner)][raw[start]!]!;
    }
    previous = line;
  }
  const pixel = [...previous.subarray(x * channels, x * channels + channels)];
  return channels >= 3 ? [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3] ?? 255] : [pixel[0]!, pixel[0]!, pixel[0]!, pixel[1] ?? 255];
}

/** Ends a process and what it started, as if it crashed. */
export function killProcess(pid: number) {
  if (process.platform === "win32") {
    // taskkill /T takes GIMP's Python with it.
    execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    process.kill(pid, "SIGKILL");
  }
}
