// Times renderOverlay for a 7 s lower third (slide), wide and vertical, alternating, each into an empty folder so the
// cache never answers. Checks every render's frame count. Then splits one render into libass alone and libass + ProRes.
// node bench.ts <repo> <runs>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const [repo, runsArg] = process.argv.slice(2) as [string, string];
const overlay = path.join(repo, "apps/desktop/server/overlay");
const { titleAss, titleStyle } = await import(path.join(overlay, "titles.ts"));
const { renderOverlay, FONTS_DIR, filterPath, frameRate } = await import(path.join(overlay, "render.ts"));
const { findFfmpeg } = await import(path.join(repo, "apps/desktop/server/transcribe/tools.ts"));
const ffmpeg: string = findFfmpeg();
const runs = Number(runsArg);
const NAME = { text: "Maya Jensen", subtitle: "Founder, Northwind Studio" };
const CASES = {
  wide: { width: 1920, height: 1080, fps: 30 },
  vertical: { width: 1080, height: 1920, fps: 30 },
};

const times: Record<string, number[]> = { wide: [], vertical: [] };
let errors = 0;
for (let run = 0; run < runs; run += 1) {
  for (const [key, frame] of Object.entries(CASES)) {
    const file = titleAss(NAME, titleStyle("lower_third"), "slide", frame, 7 * frame.fps);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "title-bench-"));
    const started = performance.now();
    const rendered = await renderOverlay(ffmpeg, file.ass, { ...frame, frames: file.frames }, dir, "bench");
    const seconds = (performance.now() - started) / 1000;
    // Decodes the file and counts its frames.
    const probe = execFileSync(ffmpeg, ["-hide_banner", "-nostats", "-progress", "pipe:1", "-i", rendered.file, "-f", "null", "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const made = Number([...probe.matchAll(/frame=(\d+)/g)].at(-1)?.[1]);
    if (rendered.cached || made !== file.frames) errors += 1;
    times[key]!.push(seconds);
    console.log(`run ${run + 1} ${key}: ${seconds.toFixed(2)} s, ${made}/${file.frames} frames, ${(fs.statSync(rendered.file).size / 1e6).toFixed(1)} MB`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
for (const [key, list] of Object.entries(times)) {
  console.log(`${key}: median ${median(list).toFixed(2)} s, range ${Math.min(...list).toFixed(2)} to ${Math.max(...list).toFixed(2)} s over ${list.length} runs`);
}
console.log(`errors: ${errors}`);

// Where the time goes, for the wide case: libass drawing every frame without encoding, then the full render.
const frame = CASES.wide;
const file = titleAss(NAME, titleStyle("lower_third"), "slide", frame, 7 * frame.fps);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "title-split-"));
fs.writeFileSync(path.join(dir, "t.ass"), file.ass);
const source = ["-f", "lavfi", "-i", `color=c=black@0:s=${frame.width}x${frame.height}:r=${frameRate(frame.fps)},format=rgba`, "-frames:v", String(file.frames)];
const filter = ["-vf", `ass=filename=t.ass:fontsdir=${filterPath(FONTS_DIR)}:alpha=1`];
const time = (args: string[]) => {
  const started = performance.now();
  execFileSync(ffmpeg, ["-v", "error", "-y", ...args], { cwd: dir });
  return (performance.now() - started) / 1000;
};
const blank = time([...source, "-f", "null", "-"]);
const drawn = time([...source, ...filter, "-f", "null", "-"]);
const encoded = time([...source, ...filter, "-c:v", "prores_ks", "-profile:v", "4444", "-q:v", "2", "-pix_fmt", "yuva444p10le", "-vendor", "apl0", "out.mov"]);
console.log(`wide split: blank frames ${blank.toFixed(2)} s, + libass ${drawn.toFixed(2)} s, + ProRes 4444 ${encoded.toFixed(2)} s`);
fs.rmSync(dir, { recursive: true, force: true });
