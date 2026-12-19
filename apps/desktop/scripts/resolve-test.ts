// Checks Linker-Edit's Resolve tools in the real DaVinci Resolve Studio on this computer: one check per bug they had
// on real edits, each with what it measured. CI has no Resolve, so run it by hand before a release that changes how
// Linker-Edit drives Resolve (RELEASING.md):
//
//   npm run test:resolve
//
// It starts Resolve when it isn't running, as start_resolve does, and works only in a project of its own,
// "Linker-Edit Resolve Test", in Resolve's local database. It saves the project that was open and opens it again at
// the end, or quits the Resolve it started. Each run starts by clearing that project's timelines and media bins, and
// clears its own at the end when every check passed; after a failure they stay to look at. It calls the tools directly: no agent, no tokens, nothing read from or written to ~/LinkerEdit
// apart from using the speech engine that is already downloaded there.
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadConfig } from "../server/config.ts";
import { fileLibraryStore } from "../server/library/folders.ts";
import { createLibrary } from "../server/library/library.ts";
import { ffmpegProbe } from "../server/library/scan.ts";
import { libraryImport } from "../server/library/tools.ts";
import { createResolveConnection, parseScriptResult } from "@linker-edit/resolve-mcp/connection.ts";
import { withFormatWarning } from "../server/resolve/format.ts";
import type { ToolContext } from "@linker-edit/resolve-mcp/run.ts";
import { runResolveTool } from "../server/resolve/runTool.ts";
import { startResolve } from "../server/resolve/start.ts";
import { analyzeTimeline, type TimelineRead } from "../server/study/timeline.ts";
import { findFfmpeg, prepareTools, toolsReady } from "../server/transcribe/tools.ts";
import { createTranscriber } from "../server/transcribe/transcriber.ts";

const PROJECT = "Linker-Edit Resolve Test";
const CAPTIONS_LIMIT_MS = 10 * 60_000;

type Item = { id: string; name: string; start: number; end: number; source_start: number; source_end: number; media: string | null; text?: string };
type Track = { track: number; name: string; items: Item[]; enabled?: boolean };
type Read = TimelineRead & { video: Track[]; audio: Track[]; subtitle?: Track[] };
type Timeline = { id: string; name: string; start_frame: number; frame_rate: string; width: string; height: string };

class Skip extends Error {}

const config = loadConfig();
const ffmpeg = findFfmpeg();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-resolve-test-"));
const stamp = new Date().toISOString().slice(5, 19).replace("T", " ").replaceAll(":", ".");
const connection = createResolveConnection({ command: config.resolveMcp.command });
const context: ToolContext = { dir: work, ffmpeg: () => ffmpeg, pollMs: 1000, framesRoot: path.join(work, "frames") };

async function tool<T>(name: string, input: Record<string, unknown>, extra: Partial<ToolContext> = {}): Promise<T> {
  const { text } = await runResolveTool(connection, name, input, { ...context, ...extra });
  return JSON.parse(text) as T;
}

/** get_timeline in full: the tool's own result is shortened for agents when long. */
const read = (timeline: string, args: Record<string, unknown> = {}) => connection.runScript<Read>("tool_get_timeline", { timeline, ...args }, 60);

/** Python of our own through Resolve's run_script, with ARGS and the open project as p. */
async function python<T>(code: string, args: unknown = {}): Promise<T> {
  const script = `import json\nARGS = json.loads(${JSON.stringify(JSON.stringify(args))})\np = resolve.GetProjectManager().GetCurrentProject()\n${code}`;
  return parseScriptResult(await connection.callTool("run_script", { script, timeout: 60 }, 90_000)) as T;
}

const FIND_ITEM = `
t = next(x for x in (p.GetTimelineByIndex(i) for i in range(1, p.GetTimelineCount() + 1)) if x.GetUniqueId() == ARGS["timeline"])
item = next(i for kind in ("video", "audio") for n in range(1, t.GetTrackCount(kind) + 1) for i in (t.GetItemListInTrack(kind, n) or []) if i.GetUniqueId() == ARGS["item"])
`;

/** Makes a file with ffmpeg; throws with its log when it can't. */
function make(args: string[]) {
  const run = spawnSync(ffmpeg, ["-hide_banner", "-nostats", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr.slice(-400)}`);
}

/** What ffmpeg says while it reads a file, which it writes to stderr. */
const listen = (args: string[]) => spawnSync(ffmpeg, ["-hide_banner", "-nostats", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stderr;

const file = (name: string) => path.join(work, name);

/** Where the sound starts again after each pause, in seconds: the first is where the speech starts. */
function speechStarts(media: string): number[] {
  const log = listen(["-i", media, "-af", "silencedetect=noise=-40dB:d=0.4", "-f", "null", "-"]);
  const [, h, m, sec] = /Duration: (\d+):(\d+):([\d.]+)/.exec(log)!;
  const duration = Number(h) * 3600 + Number(m) * 60 + Number(sec);
  // ffmpeg ends a silence at the end of the file too, where no word starts.
  return [...log.matchAll(/silence_end: ([\d.]+)/g)].map((match) => Number(match[1])).filter((at) => at < duration - 0.1);
}

/** The pauses ffmpeg hears in a file, in seconds. */
function pauses(media: string): [number, number][] {
  const log = listen(["-i", media, "-af", "silencedetect=noise=-40dB:d=0.4", "-f", "null", "-"]);
  const starts = [...log.matchAll(/silence_start: ([\d.]+)/g)].map((match) => Number(match[1]));
  const ends = [...log.matchAll(/silence_end: ([\d.]+)/g)].map((match) => Number(match[1]));
  return starts.flatMap((start, i) => (ends[i] === undefined ? [] : [[start, ends[i]!] as [number, number]]));
}

/** Integrated loudness and true peak, as EBU R128 measures them. */
function loudness(media: string): { lufs: number; peak: number } {
  const log = listen(["-i", media, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = log.slice(log.lastIndexOf("Summary:"));
  return { lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]), peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1]) };
}

/** Each channel's RMS level in dB. */
function channelLevels(media: string): number[] {
  const log = listen(["-i", media, "-af", "astats=measure_overall=none:measure_perchannel=RMS_level", "-f", "null", "-"]);
  return [...log.matchAll(/RMS level dB: (-?[\d.]+|-inf)/g)].map((match) => (match[1] === "-inf" ? -Infinity : Number(match[1])));
}

/** The middle of the white square in a still of a timeline this many pixels wide and high, in timeline pixels. */
function squareCenter(jpg: string, width: number, height: number): [number, number] {
  const pixels = execFileSync(ffmpeg, ["-v", "error", "-i", jpg, "-vf", `scale=${width}:${height}`, "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 64 * 1024 * 1024 });
  let [x, y, count] = [0, 0, 0];
  for (let i = 0; i < pixels.length; i += 1) {
    if (pixels[i]! > 128) {
      x += i % width;
      y += Math.floor(i / width);
      count += 1;
    }
  }
  if (count === 0) throw new Error(`No square in ${jpg}.`);
  return [x / count, y / count];
}

/** Spoken words, made by the computer's own voice; null where there is none. */
function speak(ssml: string, out: string): boolean {
  if (process.platform === "win32") {
    const script = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${out}'); $s.SpeakSsml([IO.File]::ReadAllText('${out}.ssml')); $s.Dispose()`;
    fs.writeFileSync(`${out}.ssml`, ssml);
    execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { stdio: "ignore" });
    return fs.existsSync(out);
  }
  if (process.platform === "darwin") {
    execFileSync("say", ["-o", out, "--data-format=LEI16@48000", ssml.replace(/<break[^>]*>/g, "[[slnc 2000]]").replace(/<[^>]+>/g, "")]);
    return fs.existsSync(out);
  }
  return false;
}

function makeMedia() {
  const h264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
  make(["-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=25:d=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=60", "-ac", "2", ...h264, "-c:a", "pcm_s16le", file("tone.mov")]);
  make(["-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=10", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=10", "-filter_complex", "[0:a][1:a]amerge=inputs=2", file("mic.wav")]);
  const square = "drawbox=x=1820:y=980:w=200:h=200:color=white:t=fill";
  make(["-f", "lavfi", "-i", "color=black:s=3840x2160", "-vf", square, "-frames:v", "1", file("square.png")]);
  make(["-f", "lavfi", "-i", "color=black:s=3840x2160:r=25:d=4", "-vf", square, ...h264, file("square4k.mov")]);
  fs.writeFileSync(file("captions.srt"), "1\n00:00:00,000 --> 00:00:02,000\nFirst subtitle\n\n2\n00:00:02,400 --> 00:00:04,000\nSecond subtitle\n");
  // A library folder with a file whose name is spelled as macOS spells it: "e" and an accent (NFD).
  fs.mkdirSync(file("library"));
  make(["-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=3", file(path.join("library", "Café.wav".normalize("NFD")))]);
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">Welcome to the Linker Edit test of captions.<break time="2000ms"/>This sentence comes after a pause.</speak>`;
  if (!speak(ssml, file("voice.wav"))) return { speech: false };
  // A second of quiet first, so the words start well inside the clip; then the same words under a loud 50 Hz hum,
  // which drowns the pause for a plain listen but not for one in a voice's frequencies.
  make(["-f", "lavfi", "-i", "color=gray:s=1920x1080:r=25", "-i", file("voice.wav"), "-filter_complex", "[1:a]adelay=1000:all=1,aresample=48000[a]", "-map", "0:v", "-map", "[a]", "-shortest", "-ac", "2", ...h264, "-c:a", "pcm_s16le", file("speech.mov")]);
  make(["-i", file("voice.wav"), "-f", "lavfi", "-i", "sine=frequency=50:sample_rate=48000", "-filter_complex", "[1:a]volume=4[h];[0:a]aresample=48000[v];[v][h]amix=inputs=2:duration=first", file("hum.wav")]);
  return { speech: true };
}

const rows: { check: string; status: "PASS" | "FAIL" | "SKIP"; value: string }[] = [];

async function check(name: string, body: () => Promise<{ pass: boolean; value: string }>) {
  try {
    const { pass, value } = await body();
    rows.push({ check: name, status: pass ? "PASS" : "FAIL", value });
  } catch (error) {
    rows.push({ check: name, status: error instanceof Skip ? "SKIP" : "FAIL", value: error instanceof Error ? error.message : String(error) });
  }
  const row = rows.at(-1)!;
  console.log(`${row.status}  ${row.check}: ${row.value}`);
}

async function timeline(name: string, frameRate = 25): Promise<Timeline> {
  return tool<Timeline>("create_timeline", { name: `${name} ${stamp}`, width: 1920, height: 1080, frame_rate: frameRate });
}

/** Every clip's place, by id, on the video and audio tracks. */
async function places(timeline: string): Promise<Map<string, string>> {
  const now = await read(timeline);
  return new Map([...now.video, ...now.audio].flatMap((track) => track.items.map((item) => [item.id, `${track.track}:${item.start}-${item.end}`] as const)));
}

function moved(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...before].filter(([id, place]) => after.get(id) !== place).map(([id, place]) => `${id} ${place} → ${after.get(id) ?? "gone"}`);
}

/** The item on a video track of this name, and where it is. */
async function onTrack(timeline: string, trackName: string, id: string) {
  const track = (await read(timeline, { track_type: "video" })).video.find((candidate) => candidate.items.some((item) => item.id === id));
  const item = track?.items.find((candidate) => candidate.id === id);
  return { named: track?.name === trackName, place: item ? `"${track!.name}" ${item.start}-${item.end}` : "not found", item };
}

const compTools = (timeline: string, item: string) =>
  python<string[]>(`${FIND_ITEM}comp = item.GetFusionCompByIndex(item.GetFusionCompCount())\nresult = sorted(tool.GetAttrs()["TOOLS_RegID"] for tool in (comp.GetToolList(False) or {}).values()) if comp else []`, { timeline, item });

// —— Resolve and the scratch project ————————————————————————————————————————————————————————————————————————————

if (!config.resolveMcp.command) {
  console.error("This computer has no DaVinci Resolve Studio 21.1.2 or newer (no ResolveMCP).");
  process.exit(1);
}
console.log(`Media and renders: ${work}`);
const media = makeMedia();
// The launcher lets go of Resolve's process, and in the app the server keeps Node running meanwhile; here, this does.
const awake = setInterval(() => {}, 1000);
const startedHere = await startResolve(connection).finally(() => clearInterval(awake));
console.log(startedHere ? "Started Resolve." : "Resolve was running.");

type Open = { db: string; project: { name: string; id: string } | null };
const openNow = () => python<Open>(`result = {"db": (resolve.GetProjectManager().GetCurrentDatabase() or {}).get("DbType") or "", "project": {"name": p.GetName(), "id": p.GetUniqueId()} if p else None}`);
let before = await openNow();
// While a dialog such as Resolve 21.1.2's Software Update is open, its Project Manager answers nothing.
if (!before.db) console.log("Waiting for Resolve: close any dialog in it, such as Software Update.");
for (const until = Date.now() + 5 * 60_000; !before.db && Date.now() < until; before = await openNow()) {
  await new Promise((done) => setTimeout(done, 2000));
}
if (!before.db) {
  console.error("Resolve didn't say which database it has open. Close any dialog in Resolve, then run this again.");
  process.exit(1);
}
if (before.db.toLowerCase() !== "disk") {
  console.error(`Resolve has its ${before.db} database open, not a local one. Open a local database in Resolve's Project Manager, then run this again.`);
  process.exit(1);
}
// Both save the open project first, and refuse when it has work that was never saved.
const opened = await connection.runScript("create_project", { name: PROJECT }, 60).catch((error: unknown) => {
  if (!(error instanceof Error && /already has a project named/.test(error.message))) throw error;
  return connection.runScript("open_project", { kind: "local", name: PROJECT, projectId: null, database: null, folder: [], onlyIfIdle: false, replace: null }, 60);
});
const open = await openNow();
if (open.project?.name !== PROJECT) {
  console.error(`Resolve has "${open.project?.name}" open, not "${PROJECT}": stopping. ${JSON.stringify(opened)}`);
  process.exit(1);
}
console.log(`Working in "${PROJECT}"${before.project && before.project.name !== PROJECT ? `; "${before.project.name}" was open` : ""}.\n`);

/** Deletes every timeline and media bin in the test's own project, which nothing else uses. Refuses in any other project. */
const clearProject = () =>
  python<{ timelines: number; bins: number }>(
    `if p.GetName() != ARGS["project"]:
    raise Exception("Not clearing: the open project isn't " + ARGS["project"])
pool = p.GetMediaPool()
timelines = [t for t in (p.GetTimelineByIndex(i) for i in range(1, p.GetTimelineCount() + 1)) if t]
bins = pool.GetRootFolder().GetSubFolderList() or []
result = {"timelines": len(timelines) if timelines and pool.DeleteTimelines(timelines) else 0, "bins": len(bins) if bins and pool.DeleteFolders(bins) else 0}`,
    { project: PROJECT },
  );
const cleared = await clearProject();
console.log(`Cleared ${cleared.timelines} timelines and ${cleared.bins} bins left by earlier runs.\n`);

const paths = ["tone.mov", "mic.wav", "square.png", "square4k.mov", "captions.srt", ...(media.speech ? ["speech.mov"] : [])].map(file);
const imported = await tool<{ imported: { id: string; name: string; file_path: string }[] }>("import_media", { paths, bin: `Linker-Edit Resolve Test/${stamp}` });
const idOf = (name: string) => {
  const found = imported.imported.find((clip) => clip.name === name || path.basename(clip.file_path || "") === name);
  if (!found) throw new Error(`Resolve didn't import ${name}.`);
  return found.id;
};

// —— Titles and Fusion: nothing else moves ————————————————————————————————————————————————————————————————————

const titles = await timeline("Titles");
const s = titles.start_frame;
await tool("add_clips", { timeline: titles.id, clips: [0, 1, 2].map((n) => ({ media: idOf("tone.mov"), source_start: n * 50, source_end: n * 50 + 50, start: s + n * 50 })) });
const cut = await places(titles.id);

await check("add_title: on Titles at the frame and length, nothing moves", async () => {
  const title = await tool<{ id: string }>("add_title", { timeline: titles.id, text: "Linker-Edit", frame: s + 30, duration: 40 });
  const where = await onTrack(titles.id, "Titles", title.id);
  const shifted = moved(cut, await places(titles.id));
  const pass = where.named && where.item?.start === s + 30 && where.item.end === s + 70 && shifted.length === 0;
  return { pass, value: `asked ${s + 30}-${s + 70}, got ${where.place}; moved: ${shifted.join(", ") || "none"}` };
});

await check("add_animated_title: on Titles at the frame and length, nothing moves", async () => {
  const title = await tool<{ id: string }>("add_animated_title", { timeline: titles.id, text: "Jane Doe", subtitle: "Producer", frame: s + 80, duration: 50 });
  const where = await onTrack(titles.id, "Titles", title.id);
  const shifted = moved(cut, await places(titles.id));
  const pass = where.named && where.item?.start === s + 80 && where.item.end === s + 130 && shifted.length === 0;
  return { pass, value: `asked ${s + 80}-${s + 130}, got ${where.place}; moved: ${shifted.join(", ") || "none"}` };
});

const card = {
  tools: {
    Card: { type: "Background", inputs: { TopLeftRed: 0.1, TopLeftGreen: 0.5, TopLeftBlue: 1, TopLeftAlpha: 1 } },
    Box: { type: "RectangleMask", inputs: { Width: 0.4, Height: 0.2 } },
    Shape: { type: "Merge", inputs: { Foreground: { from: "Card" }, EffectMask: { from: "Box" } } },
  },
  output: "Shape",
};
await check("add_fusion overlay: on Graphics, comp holds the graph's tools, nothing moves", async () => {
  const placed = await tool<{ id: string }>("add_fusion", { timeline: titles.id, graph: card, target: { frame: s + 10, duration: 30 } });
  const where = await onTrack(titles.id, "Graphics", placed.id);
  const comp = await compTools(titles.id, placed.id);
  const shifted = moved(cut, await places(titles.id));
  const has = ["Background", "RectangleMask", "Merge"].every((regId) => comp.includes(regId));
  const pass = where.named && where.item?.start === s + 10 && where.item.end === s + 40 && shifted.length === 0 && has;
  return { pass, value: `asked ${s + 10}-${s + 40}, got ${where.place}; comp: ${comp.join(", ")}; moved: ${shifted.join(", ") || "none"}` };
});

await check("add_fusion on a clip: the clip's comp holds the graph's tools", async () => {
  const clip = [...cut.keys()][1]!;
  const zoom = { tools: { Zoom: { type: "Transform", inputs: { Input: { from: "MediaIn1" }, Size: 1.2 } } }, output: "Zoom" };
  await tool("add_fusion", { timeline: titles.id, graph: zoom, target: { clip } });
  const comp = await compTools(titles.id, clip);
  return { pass: comp.includes("Transform") && comp.includes("MediaIn"), value: `comp: ${comp.join(", ")}` };
});

await check("add_title: a missing template says it isn't installed, adds nothing", async () => {
  const count = (await places(titles.id)).size;
  const error = await tool("add_title", { timeline: titles.id, text: "Hi", title: "Linker-Edit Missing Title", frame: s + 140, duration: 10 }).then(
    () => "",
    (problem: unknown) => String(problem instanceof Error ? problem.message : problem),
  );
  const after = (await places(titles.id)).size;
  return { pass: /has no Fusion title/.test(error) && after === count, value: `${error || "no error"}; clips ${count} → ${after}` };
});

await check("add_title on a fresh create_timeline", async () => {
  const fresh = await timeline("Fresh title");
  const title = await tool<{ id: string }>("add_title", { timeline: fresh.id, text: "Soon", frame: fresh.start_frame + 100, duration: 25 });
  const where = await onTrack(fresh.id, "Titles", title.id);
  const pass = where.item?.start === fresh.start_frame + 100 && where.item.end === fresh.start_frame + 125;
  return { pass, value: `asked ${fresh.start_frame + 100}-${fresh.start_frame + 125}, got ${where.place}` };
});

// —— Subtitles ————————————————————————————————————————————————————————————————————————————————————————————————

await check("subtitles: add_clips puts an .srt at the frame and track, get_timeline lists it, remove_clips removes it", async () => {
  const subtitled = await timeline("Subtitles");
  const at = subtitled.start_frame + 50;
  await tool("add_clips", { timeline: subtitled.id, clips: [{ media: idOf("tone.mov"), source_start: 0, source_end: 250 }] });
  const added = await tool<{ added: { id: string; type: string; track: number; start: number }[]; notes?: string[] }>("add_clips", {
    timeline: subtitled.id,
    clips: [{ media: idOf("captions.srt"), start: at, track: 1 }],
  });
  const listed = (await read(subtitled.id, { track_type: "subtitle" })).subtitle ?? [];
  const items = listed.flatMap((track) => track.items.map((item) => ({ ...item, track: track.track })));
  const first = items.find((item) => item.id === added.added[0]?.id);
  await tool("remove_clips", { timeline: subtitled.id, item_ids: added.added.map((item) => item.id) });
  const left = ((await read(subtitled.id, { track_type: "subtitle" })).subtitle ?? []).flatMap((track) => track.items).length;
  const pass = added.added.length === 2 && first?.start === at && first.track === 1 && left === 0 && !added.notes;
  return { pass, value: `asked ${at} on track 1, listed ${items.map((item) => `${item.track}:${item.start}-${item.end} "${item.text}"`).join(", ") || "none"}; ${added.notes?.join(" ") ?? ""} left after remove_clips: ${left}` };
});

// —— Timelines: frame rate, ids, the brief's format ———————————————————————————————————————————————————————————

for (const rate of [59.94, 23.976, 29.97]) {
  await check(`create_timeline ${rate} fps reads back ${rate}`, async () => {
    const made = await tool<Timeline & { refused_settings?: string[] }>("create_timeline", { name: `${rate} fps ${stamp}`, width: 1920, height: 1080, frame_rate: rate });
    // A minute of 25 fps media lasts 60 × the rate in frames: 59.94 and 60, or 23.976 and 24, differ by seconds' worth.
    await tool("add_clips", { timeline: made.id, clips: [{ media: idOf("tone.mov"), type: "video" }] });
    const clip = (await read(made.id, { track_type: "video" })).video[0]!.items[0]!;
    const frames = clip.end - clip.start;
    const pass = Math.abs(Number(made.frame_rate) - rate) < 0.01 && Math.abs(frames - 60 * rate) <= 1 && !made.refused_settings;
    // What this Resolve does with "59", which Resolve 21.2 took for 59.94 when it refused "59.94".
    const fifty = rate === 59.94 ? await python<{ took: boolean; reads: unknown }>(`t = p.GetMediaPool().CreateEmptyTimeline(ARGS["name"])\nt.SetSetting("useCustomSettings", "1")\nresult = {"took": t.SetSetting("timelineFrameRate", "59"), "reads": t.GetSetting("timelineFrameRate")}`, { name: `59 ${stamp}` }) : null;
    const after59 = fifty ? `; given "59", Resolve ${fifty.took ? "takes it and" : "refuses it and"} reads back "${fifty.reads}"` : "";
    return { pass, value: `Resolve reads back "${made.frame_rate}"; a minute is ${frames} frames (${(60 * rate).toFixed(1)} at ${rate})${made.refused_settings ? `; refused ${made.refused_settings.join(", ")}` : ""}${after59}` };
  });
}

await check("duplicate_timeline: says its clips have new ids", async () => {
  const copy = await tool<{ id: string; note?: string }>("duplicate_timeline", { timeline: titles.id });
  const ids = new Set((await places(titles.id)).keys());
  const same = [...(await places(copy.id)).keys()].filter((id) => ids.has(id));
  return { pass: /new id/.test(copy.note ?? "") && same.length === 0, value: `note: ${copy.note ?? "none"}; ids shared with the original: ${same.length}` };
});

await check("brand-format warning: a brief's Must line against create_timeline's result", async () => {
  const { text } = await runResolveTool(connection, "create_timeline", { name: `Format ${stamp}`, width: 1920, height: 1080, frame_rate: 25 }, context);
  const brief = "# Brand\n\n## Must\n\n- Vertical 1080x1920 at 30 fps.\n";
  const warning = (JSON.parse(withFormatWarning("create_timeline", text, [brief])) as { format_warning?: string }).format_warning;
  return { pass: !!warning && /1080 × 1920/.test(warning) && /30 fps/.test(warning), value: warning ?? "no format_warning" };
});

// —— study_timeline: track state on a timeline that isn't open ——————————————————————————————————————————————

await check("study_timeline on a timeline that isn't open: tracks as they are, clips counted", async () => {
  await tool("set_tracks", { timeline: titles.id, tracks: [{ type: "video", index: 3, enabled: false }] });
  await timeline("Elsewhere");
  // The timeline agent's console line: what each timeline says of its first video track.
  const states = await python<[string, boolean][]>(`result = [(t.GetName(), t.GetIsTrackEnabled("video", 1)) for t in [p.GetTimelineByIndex(i) for i in range(1, p.GetTimelineCount() + 1)] if t.GetName().endswith(ARGS["stamp"])]`, { stamp });
  const raw = await read(titles.id, { properties: true });
  const study = analyzeTimeline(raw);
  const layers = study.layers.tracks as { track: string; name: string; role: string; clips: number }[];
  const off = layers.filter((layer) => layer.role === "turned off").map((layer) => layer.track);
  const clips = layers.reduce((sum, layer) => sum + layer.clips, 0);
  const open = await python<string>("result = p.GetCurrentTimeline().GetName()");
  const pass = off.length === 1 && off[0] === "V3" && clips >= 5 && open.startsWith("Elsewhere");
  const said = states.map(([name, on]) => `${name.replace(` ${stamp}`, "")} ${on}`).join(", ");
  return { pass, value: `off: ${off.join(", ") || "none"} (V3 turned off); video clips counted ${clips}; "${open}" open after; GetIsTrackEnabled("video", 1) per timeline: ${said}` };
});

// —— Clips: speed, sound on one channel, locked tracks, stills, drift ————————————————————————————————————————————

const clips = await timeline("Clips");
const c = clips.start_frame;

await check("set_clip_properties speed 200 halves the clip", async () => {
  const added = await tool<{ added: { id: string; type: string }[] }>("add_clips", { timeline: clips.id, clips: [{ media: idOf("tone.mov"), source_start: 0, source_end: 100, start: c, type: "video" }] });
  const id = added.added[0]!.id;
  const result = await tool<{ retimed?: { start: number; end: number }[]; refused?: string[] }>("set_clip_properties", { timeline: clips.id, item_ids: [id], speed: 200 });
  const clip = (await read(clips.id, { track_type: "video" })).video[0]!.items.find((item) => item.id === id)!;
  const speed = await python<unknown>(`${FIND_ITEM}result = item.GetSpeed()`, { timeline: clips.id, item: id });
  return { pass: clip.end - clip.start === 50 && !result.refused, value: `100 frames → ${clip.end - clip.start}; Resolve's speed ${JSON.stringify(speed)}${result.refused ? `; refused ${result.refused.join(", ")}` : ""}` };
});

await check("add_clips says a mic on one channel; audio_channel plays it on both sides", async () => {
  const at = c + 200;
  const added = await tool<{ added: { id: string; type: string }[]; one_channel?: { channel: number; item_ids: string[] }[] }>("add_clips", {
    timeline: clips.id,
    clips: [{ media: idOf("mic.wav"), start: at, type: "audio", source_start: 0, source_end: 100 }],
  });
  const id = added.added[0]!.id;
  const result = await tool<{ refused?: string[] }>("set_clip_properties", { timeline: clips.id, item_ids: [id], audio_channel: 1 });
  const mapping = await python<string>(`${FIND_ITEM}result = item.GetSourceAudioChannelMapping()`, { timeline: clips.id, item: id });
  // A picture and sound render: Resolve 21.1.2 renders no sound-only format through its scripts.
  const rendered = await tool<{ file: string }>("render_timeline", { timeline: clips.id, from_frame: at, to_frame: at + 99, dir: file("renders"), name: `mic ${stamp}` });
  const levels = channelLevels(rendered.file);
  const pass = added.one_channel?.[0]?.channel === 1 && !result.refused && levels.length >= 2 && levels.every((level) => level > -40);
  return { pass, value: `one_channel ${JSON.stringify(added.one_channel)}; mapping ${mapping}; rendered channels at ${levels.map((level) => level.toFixed(1)).join(" / ")} dB` };
});

await check("a locked track: set_clip_properties and remove_clips name it", async () => {
  const id = (await read(clips.id, { track_type: "video" })).video[0]!.items[0]!.id;
  await tool("set_tracks", { timeline: clips.id, tracks: [{ type: "video", index: 1, locked: true }] });
  const message = (name: string, input: Record<string, unknown>) =>
    tool(name, { timeline: clips.id, item_ids: [id], ...input }).then(
      () => "changed it",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  const set = await message("set_clip_properties", { properties: { Opacity: 50 } });
  const removed = await message("remove_clips", {});
  await tool("set_tracks", { timeline: clips.id, tracks: [{ type: "video", index: 1, locked: false }] });
  const names = (text: string) => text.includes('"type": "video", "index": 1');
  return { pass: names(set) && names(removed), value: `set_clip_properties: ${set} | remove_clips: ${removed}` };
});

// A 1080 x 1920 timeline in this 1920 x 1080 project, as the reported 0.55 came from a timeline of another shape.
const vertical = await tool<Timeline>("create_timeline", { name: `Pan and Tilt ${stamp}`, width: 1080, height: 1920, frame_rate: 25 });
fs.mkdirSync(file("frames"), { recursive: true });
/** How far one unit of Pan or Tilt moves a clip on the vertical timeline, in timeline pixels, and what the tool says. */
async function moves(media: string, property: "Pan" | "Tilt") {
  const added = await tool<{ added: { id: string; start: number }[] }>("add_clips", { timeline: vertical.id, clips: [{ media, source_start: 0, source_end: 25, type: "video" }] });
  const clip = added.added[0]!;
  const center = async () => {
    const still = await connection.runScript<{ stills: { file: string; ok: boolean }[] }>("timeline_stills", { timeline: vertical.id, frames: [clip.start + 10], dir: file("frames").replaceAll("\\", "/"), size: 1920 }, 60);
    if (!still.stills[0]?.ok) throw new Error("Resolve exported no still.");
    return squareCenter(still.stills[0].file, 1080, 1920);
  };
  const [x, y] = await center();
  const result = await tool<{ tilt_pixels_per_unit?: number }>("set_clip_properties", { timeline: vertical.id, item_ids: [clip.id], properties: { [property]: 200 } });
  const [x2, y2] = await center();
  // Tilt moves up, and image rows count down.
  return { moved: property === "Pan" ? (x2 - x) / 200 : (y - y2) / 200, reported: result.tilt_pixels_per_unit ?? 1 };
}

for (const [label, media] of [["a 4K still", "square.png"], ["4K video", "square4k.mov"]] as const) {
  await check(`Pan and Tilt on ${label} on a vertical timeline: they move as the tool says`, async () => {
    const pan = await moves(idOf(media), "Pan");
    const tilt = await moves(idOf(media), "Tilt");
    const pass = Math.abs(pan.moved - 1) < 0.02 && Math.abs(tilt.moved - tilt.reported) < 0.02;
    return { pass, value: `Pan ${pan.moved.toFixed(3)} timeline px per unit (1 said); Tilt ${tilt.moved.toFixed(3)} (${tilt.reported} said)` };
  });
}

await check("add_clips: a still is as long as its source range", async () => {
  const at = c + 400;
  const added = await tool<{ added: { id: string; start: number; end: number }[] }>("add_clips", {
    timeline: clips.id,
    clips: [{ media: idOf("square.png"), source_start: 0, source_end: 50, start: at }, { media: idOf("tone.mov"), source_start: 0, source_end: 25, start: at + 50, type: "video" }],
  });
  const [still, next] = added.added;
  return { pass: still?.start === at && still.end === at + 50 && next?.start === at + 50, value: `still ${still?.start}-${still?.end} (asked ${at}-${at + 50}), next clip at ${next?.start}` };
});

await check("add_clips: 50 pieces of 25 fps media on a 59.94 timeline stay in time", async () => {
  const drift = await timeline("Drift", 59.94);
  const fps = Number(drift.frame_rate) > 59.9 ? 59.94 : Number(drift.frame_rate);
  // Speech between silences, in seconds of the file, with lengths that fall between frames.
  const pieces = Array.from({ length: 50 }, (_, i) => [i * 1.1 + 0.005 * i, i * 1.1 + 0.3 + ((i * 0.377) % 0.5)] as const);
  await tool("add_clips", { timeline: drift.id, clips: pieces.map(([from, to]) => ({ media: idOf("tone.mov"), source_start: from * 25, source_end: to * 25 })) });
  const now = await read(drift.id);
  const video = now.video[0]?.items ?? [];
  const audio = now.audio[0]?.items ?? [];
  const apart = video.filter((item, i) => audio[i]?.start !== item.start || audio[i]?.end !== item.end).length;
  const exact = drift.start_frame + pieces.reduce((sum, [from, to]) => sum + to - from, 0) * fps;
  const end = video.at(-1)?.end ?? Number.NaN;
  const pass = video.length === 50 && audio.length === 50 && apart === 0 && Math.abs(end - exact) <= 1;
  return { pass, value: `${video.length} video, ${audio.length} audio pieces; ${apart} where video and audio differ; ends at ${end}, exact ${exact.toFixed(2)} (rate read back "${drift.frame_rate}")` };
});

// —— Sound: loudness, silences ——————————————————————————————————————————————————————————————————————————————

await check("render_timeline loudness -14 LUFS / -1 dBTP", async () => {
  const loud = await timeline("Loudness");
  await tool("add_clips", { timeline: loud.id, clips: [{ media: idOf("tone.mov"), source_start: 0, source_end: 250 }] });
  const rendered = await tool<{ file: string; loudness?: unknown }>("render_timeline", { timeline: loud.id, dir: file("renders"), name: `loudness ${stamp}`, loudness: { lufs: -14, true_peak: -1 } });
  const measured = loudness(rendered.file);
  const pass = Math.abs(measured.lufs + 14) <= 0.5 && measured.peak <= -1;
  return { pass, value: `ffmpeg measures ${measured.lufs} LUFS, true peak ${measured.peak} dBTP in ${path.basename(rendered.file)}` };
});

await check("find_silences speech_band hears a pause under a hum that a plain listen misses", async () => {
  if (!media.speech) throw new Skip("This computer has no voice to make speech with.");
  const [pause] = pauses(file("voice.wav")).filter(([start]) => start > 0.5);
  if (!pause) throw new Error("No pause in the spoken words.");
  type Found = { silences?: [number, number][]; error?: string }[];
  const covers = (found: Found) => (found[0]?.silences ?? []).some(([start, end]) => start < pause[1] && end > pause[0]);
  const plain = await tool<Found>("find_silences", { files: [file("hum.wav")] });
  const band = await tool<Found>("find_silences", { files: [file("hum.wav")], speech_band: true });
  return { pass: !covers(plain) && covers(band), value: `pause ${pause.map((at) => at.toFixed(2)).join("-")} s; plain ${JSON.stringify(plain[0]?.silences ?? plain[0]?.error)}; speech_band ${JSON.stringify(band[0]?.silences ?? band[0]?.error)}` };
});

// —— library_import ——————————————————————————————————————————————————————————————————————————————————————————

await check("library_import finds a file whose name is spelled NFD on disk", async () => {
  const library = createLibrary({ store: fileLibraryStore(file("library.json"), console.error), cacheDir: file("library-cache"), probe: ffmpegProbe(() => ffmpeg) });
  const folder = { id: "test", kind: "sfx" as const, label: "Test", path: file("library"), note: "" };
  await library.scan(folder);
  const asked = path.join(folder.path, "Café.wav".normalize("NFC"));
  const result = await libraryImport(
    { files: [asked] },
    {
      find: (wanted) => library.find([{ scope: { kind: "universal" }, label: "Test", folders: [folder] }], wanted),
      resolve: async (name, args) => (await runResolveTool(connection, name, args, context)).text,
      allowChange: async () => null,
      recordUse: () => {},
      project: { id: "test", name: PROJECT },
      currentTimeline: null,
    },
  );
  const done = result.files[0];
  return { pass: !!done?.media_id && !result.not_in_library && !result.not_imported, value: JSON.stringify(result) };
});

// —— Captions: last, as Resolve's subtitle job can hold Resolve ————————————————————————————————————————————————

await check("add_captions in a design: finishes, designed, each caption starts with its words", async () => {
  if (!media.speech) throw new Skip("This computer has no voice to make speech with.");
  if (!toolsReady(config.toolsDir, config.whisperCli)) throw new Skip(`No speech engine in ${config.toolsDir}: set up transcription in Linker-Edit first.`);
  const transcriber = createTranscriber({
    dir: file("transcripts"),
    prepare: (progress, signal) => prepareTools(config.toolsDir, config.whisperCli, progress, signal),
    ready: () => true,
  });
  const spoken = await timeline("Captions");
  await tool("add_clips", { timeline: spoken.id, clips: [{ media: idOf("speech.mov"), start: spoken.start_frame }] });
  const words = speechStarts(file("speech.mov")).map((at) => spoken.start_frame + at * 25);
  const stop = new AbortController();
  const started = Date.now();
  const limit = setTimeout(() => stop.abort(), CAPTIONS_LIMIT_MS);
  const result = await tool<{ captions: string[]; not_designed?: string; subtitles?: string }>(
    "add_captions",
    { timeline: spoken.id, design: "highlight", language: "en" },
    { transcribe: (files, language) => transcriber.transcribe(files, language), signal: stop.signal, stuckMs: 60_000 },
  ).finally(() => clearTimeout(limit));
  const seconds = Math.round((Date.now() - started) / 1000);
  const starts = result.captions.map((caption) => Number(caption.split("-")[0]));
  const off = words.map((word) => Math.min(...starts.map((start) => Math.abs(start - word))));
  const pass = !result.not_designed && off.every((frames) => frames <= 2);
  return {
    pass,
    value: `${seconds} s; ${result.captions.length} captions; words start at ${words.map((word) => word.toFixed(1)).join(", ")}, nearest caption ${off.map((frames) => frames.toFixed(1)).join(", ")} frames off; ${result.not_designed ?? "all designed"}; subtitles: ${result.subtitles?.slice(0, 60) ?? ""}`,
  };
});

// —— Back as it was ————————————————————————————————————————————————————————————————————————————————————————————

const failed = rows.filter((row) => row.status === "FAIL").length;
if (failed) console.log(`\nKept this run's timelines in "${PROJECT}" to look at: ${failed} checks failed.`);
else await clearProject().then(({ timelines, bins }) => console.log(`\nCleared this run's ${timelines} timelines and ${bins} bins.`));
await python("result = resolve.GetProjectManager().SaveProject()");
if (startedHere) {
  await python("result = resolve.Quit()").catch(() => {});
  console.log("\nQuit the Resolve this started.");
} else if (before.project && before.project.name !== PROJECT) {
  await connection
    .runScript("open_project", { kind: "local", name: before.project.name, projectId: before.project.id, database: null, folder: [], onlyIfIdle: false, replace: null }, 60)
    .then(
      () => console.log(`\nOpened "${before.project!.name}" again.`),
      (error: unknown) =>
        console.log(
          error instanceof Error && /couldn't find/.test(error.message)
            ? `\n"${before.project!.name}" was never saved, so there is nothing to open again.`
            : `\nCouldn't open "${before.project!.name}" again: ${error instanceof Error ? error.message : error}`,
        ),
    );
}
connection.close();

const width = Math.max(...rows.map((row) => row.check.length));
console.log(`\n${"Check".padEnd(width)}  Result  Measured`);
for (const row of rows) console.log(`${row.check.padEnd(width)}  ${row.status.padEnd(6)}  ${row.value}`);
console.log(`\n${rows.length - failed} of ${rows.length} passed or skipped. Media and renders: ${work}`);
process.exit(failed ? 1 : 0);
