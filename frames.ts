// Renders every title animation with Linker-Edit's own overlay code over a made-up gradient, and writes three images
// with a row per animation: on the way in, the in point, the middle, the out point and on the way out.
// lower-third.png: the 1920x1080 lower third, cropped. title-card.png: the 1920x1080 title card.
// vertical.png: the 1080x1920 lower third and title card, whole frames.
// node frames.ts <repo> <out dir>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const [repo, out] = process.argv.slice(2) as [string, string];
const overlay = path.join(repo, "apps/desktop/server/overlay");
const { titleAss, titleStyle, ANIMATION_NAMES } = await import(path.join(overlay, "titles.ts"));
const { renderOverlay } = await import(path.join(overlay, "render.ts"));
const { findFfmpeg } = await import(path.join(repo, "apps/desktop/server/transcribe/tools.ts"));
const ffmpeg: string = findFfmpeg();
const font = path.join(overlay, "fonts", "Montserrat-Bold.ttf");
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(out, "work-"));

const NAME = { text: "Maya Jensen", subtitle: "Founder, Northwind Studio" };
const TITLE = { text: "Your first cut is too long" };
const WIDE = { width: 1920, height: 1080, fps: 30 };
const VERTICAL = { width: 1080, height: 1920, fps: 30 };
/** Each tile: the frame, cropped ("WxH+X+Y") or not, then resized to this width. */
const CASES = [
  { key: "wide-lower-third", frame: WIDE, style: "lower_third", title: NAME, seconds: 7, crop: "800x260+40+720", width: 440 },
  { key: "wide-title", frame: WIDE, style: "title", title: TITLE, seconds: 4, crop: null, width: 440 },
  { key: "vertical-lower-third", frame: VERTICAL, style: "lower_third", title: NAME, seconds: 7, crop: null, width: 220 },
  { key: "vertical-title", frame: VERTICAL, style: "title", title: TITLE, seconds: 4, crop: null, width: 220 },
];

function background(frame: { width: number; height: number }) {
  const file = path.join(work, `bg-${frame.width}x${frame.height}.png`);
  if (!fs.existsSync(file)) {
    const gradient = `gradients=s=${frame.width}x${frame.height}:c0=0xdde6ef:c1=0x5f7182:c2=0x2b2622:c3=0xc8b08a:nb_colors=4:speed=0:seed=3`;
    execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", gradient, "-frames:v", "1", file]);
  }
  return file;
}

const label = (text: string) => ["-gravity", "north", "-background", "#111", "-splice", "0x28", "-fill", "#eee", "-font", font, "-pointsize", "16", "-annotate", "+0+5", text];

/** Five labelled tiles of one case and animation, side by side. */
async function strip(c: (typeof CASES)[number], animation: string): Promise<string> {
  const file = titleAss(c.title, titleStyle(c.style), animation, c.frame, Math.round(c.seconds * c.frame.fps));
  const name = `${c.key}-${animation}`;
  const dir = path.join(work, name);
  const rendered = await renderOverlay(ffmpeg, file.ass, { ...c.frame, frames: file.frames }, dir, name);
  const picks = [
    { label: "way in", n: Math.round(file.still.from * 0.45) },
    { label: "in", n: file.still.from },
    { label: "middle", n: Math.round(file.frames / 2) },
    { label: "out", n: file.still.to - 1 },
    { label: "way out", n: file.still.to + Math.round((file.frames - file.still.to) * 0.45) },
  ];
  const select = picks.map((pick) => `eq(n\\,${pick.n})`).join("+");
  execFileSync(ffmpeg, [
    "-v", "error", "-y", "-loop", "1", "-framerate", String(c.frame.fps), "-i", background(c.frame), "-i", rendered.file,
    "-filter_complex", `[0][1]overlay=shortest=1:format=auto,select='${select}'`, "-fps_mode", "passthrough", path.join(dir, "f-%d.png"),
  ]);
  const tiles = picks.map((pick, i) => {
    const tile = path.join(dir, `t-${i}.png`);
    const crop = c.crop ? ["-crop", c.crop, "+repage"] : [];
    execFileSync("magick", [path.join(dir, `f-${i + 1}.png`), ...crop, "-resize", `${c.width}x`, ...label(`${pick.label} · ${pick.n}`), tile]);
    return tile;
  });
  const result = path.join(work, `${name}.png`);
  execFileSync("magick", [...tiles, "-bordercolor", "#111", "-border", "3", "+append", "+repage", result]);
  console.log(name, `${file.frames} frames`, `still ${file.still.from}-${file.still.to}`, rendered.fonts.join("; "));
  return result;
}

/** Rows, one per animation, each named on its left. */
function rows(name: string, perAnimation: Record<string, string[]>) {
  const lines = (ANIMATION_NAMES as string[]).map((animation) => {
    const row = path.join(work, `${name}-${animation}-row.png`);
    execFileSync("magick", [...perAnimation[animation]!, "+append", "-gravity", "west", "-background", "#111", "-splice", "160x0", "-fill", "#eee", "-font", font, "-pointsize", "22", "-annotate", "+12+0", animation, "+repage", row]);
    return row;
  });
  execFileSync("magick", [...lines, "-background", "#111", "-append", "+repage", path.join(out, `${name}.png`)]);
}

const strips: Record<string, Record<string, string>> = {};
for (const c of CASES) {
  strips[c.key] = {};
  for (const animation of ANIMATION_NAMES as string[]) strips[c.key]![animation] = await strip(c, animation);
}
const pick = (...keys: string[]) => Object.fromEntries((ANIMATION_NAMES as string[]).map((animation) => [animation, keys.map((key) => strips[key]![animation]!)]));
rows("lower-third", pick("wide-lower-third"));
rows("title-card", pick("wide-title"));
rows("vertical", pick("vertical-lower-third", "vertical-title"));
fs.rmSync(work, { recursive: true, force: true });
