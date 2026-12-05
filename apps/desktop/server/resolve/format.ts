// The picture a project's brief asks for, read from its Must lines, against the timeline a tool just made.

/** A size in pixels, or only its shape when the brief gives no size; a frame rate. */
export interface BriefFormat {
  size: { width: number; height: number } | { ratio: number } | null;
  fps: number | null;
}

const SIZE = /\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/i;
const RATIO = /\b(9:16|16:9|1:1|4:5|4:3|21:9)\b/;
const FPS = [/\b(\d{2,3}(?:\.\d{1,3})?)\s*(?:fps|p)\b/i, /frame rate\D{0,20}(\d{2,3}(?:\.\d{1,3})?)/i];

const headingLevel = (line: string) => /^#+(?=\s)/.exec(line)?.[0].length ?? 0;

/** The lines under a "Must" heading, up to the next heading as high. */
function mustLines(brief: string): string {
  const lines = brief.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,6}\s+Must\b/i.test(line));
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && headingLevel(line) > 0 && headingLevel(line) <= headingLevel(lines[start]!));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/** The format the briefs' Must lines give, brand first as collectionChain lists them: the nearest one wins. */
export function briefFormat(briefs: string[]): BriefFormat | null {
  const format: BriefFormat = { size: null, fps: null };
  for (const must of briefs.map(mustLines).reverse()) {
    const size = SIZE.exec(must);
    const ratio = RATIO.exec(must)?.[1]!.split(":").map(Number);
    format.size ??= size ? { width: Number(size[1]), height: Number(size[2]) } : ratio ? { ratio: ratio[0]! / ratio[1]! } : null;
    format.fps ??= FPS.map((pattern) => Number(pattern.exec(must)?.[1])).find((fps) => fps >= 10 && fps <= 120) ?? null;
  }
  return format.size || format.fps ? format : null;
}

/** create_timeline's or duplicate_timeline's result, with format_warning when the timeline isn't in the briefs' format. */
export function withFormatWarning(tool: string, text: string, briefs: string[]): string {
  const format = tool === "create_timeline" || tool === "duplicate_timeline" ? briefFormat(briefs) : null;
  if (!format) return text;
  const timeline = JSON.parse(text) as { width: unknown; height: unknown; frame_rate: unknown };
  const [width, height, fps] = [timeline.width, timeline.height, timeline.frame_rate].map((value) => Number.parseFloat(String(value))) as [number, number, number];
  const { size } = format;
  // A shape alone is asked at 1080 pixels across its short side.
  const wanted = size && ("ratio" in size ? (size.ratio < 1 ? { width: 1080, height: Math.round(1080 / size.ratio) } : { width: Math.round(1080 * size.ratio), height: 1080 }) : size);
  const sizeOff = !!size && width > 0 && height > 0 && ("ratio" in size ? Math.abs(width / height - size.ratio) > 0.01 : width !== size.width || height !== size.height);
  const fpsOff = format.fps !== null && fps > 0 && Math.abs(fps - format.fps) > 0.01;
  if (!sizeOff && !fpsOff) return text;

  const pass = [...(sizeOff ? [`width ${wanted!.width}`, `height ${wanted!.height}`] : []), ...(fpsOff ? [`frame_rate ${format.fps}`] : [])];
  const args = pass.length > 1 ? `${pass.slice(0, -1).join(", ")} and ${pass.at(-1)}` : pass[0]!;
  const shape = wanted?.width === 1080 ? ({ 1920: "vertical", 1080: "square" } as Record<number, string>)[wanted.height] : undefined;
  const fix =
    tool === "create_timeline"
      ? `create_timeline again with ${args}.`
      : !fpsOff && shape
        ? `reframe with shape ${shape} makes a ${wanted!.width} × ${wanted!.height} copy, each shot zoomed to its subject.`
        : `${fpsOff ? "Its frame rate can't change once it has clips: " : ""}create_timeline with ${args}, then add_clips.`;
  const asked = [wanted && `${wanted.width} × ${wanted.height}`, format.fps !== null && `${format.fps} fps`].filter(Boolean).join(" at ");
  return JSON.stringify({ ...timeline, format_warning: `This timeline is ${width} × ${height} at ${fps} fps, and the brief's Must asks for ${asked}. ${fix}` });
}
