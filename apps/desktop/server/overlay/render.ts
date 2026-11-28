// Renders an ASS file to a transparent video with the ffmpeg Linker-Edit ships (libass), for Resolve to lay over a
// timeline: ProRes 4444 with alpha, which Resolve reads on Windows, macOS and Linux.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_ROOT } from "../config.ts";
import type { Frame } from "./ass.ts";

/** The fonts that come with Linker-Edit, so captions and titles look the same on every computer. */
export const FONTS_DIR = path.join(APP_ROOT, "server", "overlay", "fonts");

// Bump when the same ASS file would render differently, so overlays cached before are made again.
const RENDER_VERSION = 1;

export interface OverlayFile {
  file: string;
  /** The fonts libass used, as "asked for → found"; empty when it came from the cache. */
  fonts: string[];
  /** Characters no font had. */
  missingGlyphs: boolean;
  cached: boolean;
}

/** 23.976 and the like as ffmpeg's exact rational, so the overlay's frames line up with the timeline's. */
export function frameRate(fps: number): string {
  const ntsc = fps * 1.001;
  return !Number.isInteger(fps) && Math.abs(ntsc - Math.round(ntsc)) < 0.01 ? `${Math.round(ntsc) * 1000}/1001` : String(fps);
}

/** A path as an option value inside an ffmpeg filter graph: escaped once for the option, once for the graph. */
export function filterPath(file: string): string {
  const option = file.replaceAll("\\", "/").replace(/[\\':]/g, (c) => `\\${c}`);
  return option.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

/** What libass says it picked: "fontselect: (Montserrat Black, 700, 0) -> Montserrat-Black, 0, Montserrat-Black". */
export function parseFonts(log: string): { fonts: string[]; missingGlyphs: boolean } {
  const fonts = [...log.matchAll(/fontselect: \((.+?), \d+, \d+\) -> ([^,\n]+)/g)].map((match) => `${match[1]} → ${path.basename(match[2]!.trim())}`);
  return { fonts: [...new Set(fonts)], missingGlyphs: /Glyph 0x[0-9A-F]+ not found|failed to find any fallback/i.test(log) };
}

/**
 * Renders the ASS file into dir as <name>-<hash>.mov, unless a render of the same file, size and length is there
 * already. A half-made file never takes the final name.
 */
export async function renderOverlay(
  ffmpeg: string,
  ass: string,
  frame: Frame & { frames: number },
  dir: string,
  name: string,
  signal?: AbortSignal,
): Promise<OverlayFile> {
  const hash = createHash("sha256")
    .update(JSON.stringify({ RENDER_VERSION, ass, width: frame.width, height: frame.height, fps: frame.fps, frames: frame.frames }))
    .digest("hex")
    .slice(0, 12);
  const base = `${name}-${hash}`;
  const file = path.join(dir, `${base}.mov`);
  if (fs.existsSync(file)) return { file, fonts: [], missingGlyphs: false, cached: true };

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${base}.ass`), ass);
  const partial = `${base}.rendering.mov`;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-v",
    "verbose",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=black@0:s=${frame.width}x${frame.height}:r=${frameRate(frame.fps)},format=rgba`,
    "-frames:v",
    String(frame.frames),
    "-vf",
    `ass=filename=${filterPath(`${base}.ass`)}:fontsdir=${filterPath(FONTS_DIR)}:alpha=1`,
    // A fixed quantizer: ProRes' rate control costs four times the time and nothing visible on text.
    ...["-c:v", "prores_ks", "-profile:v", "4444", "-q:v", "2", "-pix_fmt", "yuva444p10le", "-vendor", "apl0"],
    partial,
  ];
  const log = await new Promise<string>((resolve, reject) => {
    const child = spawn(ffmpeg, args, { cwd: dir, windowsHide: true, signal });
    let output = "";
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`ffmpeg couldn't render the overlay: ${output.trim().split("\n").slice(-3).join(" ")}`));
    });
  }).catch((error: unknown) => {
    fs.rmSync(path.join(dir, partial), { force: true });
    throw signal?.aborted ? new Error("Stopped by the user while rendering the overlay.") : error;
  });
  fs.renameSync(path.join(dir, partial), file);
  return { file, ...parseFonts(log), cached: false };
}
