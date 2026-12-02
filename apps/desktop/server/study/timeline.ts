// study_timeline: how one Resolve timeline is cut, worked out from get_timeline's reading of it with properties. A
// training agent reads the result cold, so every section says what its terms mean. Pure: tested on timelines built
// by hand.

/** One clip as tool_get_timeline.py reads it: timeline frames (end exclusive) and frames in its media. */
export interface ReadClip {
  id: string;
  name: string | null;
  start: number;
  end: number;
  source_start: number | null;
  source_end: number | null;
  media: string | null;
  enabled?: boolean;
  // With properties: true, and each only when this Resolve answers it.
  properties?: Record<string, unknown>;
  /** "video", "audio", "generator" or "transition". */
  type?: string;
  /** Percent; 0 is a freeze frame. */
  speed?: number;
  /** Ids of the clips linked to this one, such as a picture's own sound. */
  linked?: string[];
  color?: string;
  fusion_comps?: number;
  effects?: string[];
}

export interface ReadTrack {
  track: number;
  name: string | null;
  enabled?: boolean;
  /** An audio track's channels, such as "mono" or "stereo". */
  format?: string;
  items: ReadClip[];
}

export interface ReadMedia {
  name: string | null;
  path: string;
  fps: unknown;
  /** Resolve's clip type, such as "Video + Audio", "Still" or "Compound". */
  type?: string;
  frames?: unknown;
}

/** What get_timeline returns. */
export interface TimelineRead {
  id: string;
  name: string;
  frame_rate: unknown;
  width: unknown;
  height: unknown;
  start_frame: number;
  end_frame: number;
  start_timecode?: string | null;
  video: ReadTrack[];
  audio: ReadTrack[];
  markers: { frame: number; color?: string; name?: string; note?: string }[];
  media: Record<string, ReadMedia>;
}

/** How a set of values is spread out, in seconds or the unit its section names. */
export interface Spread {
  min: number;
  p10: number;
  p25: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
  mean: number;
}

/** One bar of a histogram: how many of the values fall in range, and their share of them all. */
export interface Bucket {
  range: string;
  count: number;
  share: number;
}

/** A value that occurs, and how often: zoom levels, speeds, names. */
export interface Tally<T = string | number> {
  value: T;
  count: number;
}

const EXAMPLES = 30;
/** Ranked values (zoom levels, speeds, names): the most common this many. */
const COMMON = 12;
const CLIP_EDGES = [0.5, 1, 2, 3, 5, 10, 20];
const REMOVED_EDGES = [0.15, 0.3, 0.5, 1, 2, 5];
/** A jump cut taking out less than this is a microcut. */
const MICROCUT = 0.5;
/** The opening and the closing studied on their own, in seconds. */
const ENDS = 15;
/** The fastest and slowest stretch are this long. */
const STRETCH = 10;
/** Shorter sounds off the dialogue tracks count as effects. */
const SHORT_SOUND = 3;
/** Speeds this close to 100% are as shot. */
const SPEED_TOLERANCE = 1.5;

const r2 = (value: number) => Math.round(value * 100) / 100;
const share = (part: number, whole: number) => (whole > 0 ? r2(part / whole) : 0);
const perMinute = (count: number, seconds: number) => (seconds > 0 ? r2((count / seconds) * 60) : 0);
const positive = (value: unknown) => {
  const parsed = Number.parseFloat(String(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => {
    const i = (sorted.length - 1) * q;
    const low = sorted[Math.floor(i)]!;
    return low + (sorted[Math.ceil(i)]! - low) * (i - Math.floor(i));
  };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { min: r2(sorted[0]!), p10: r2(at(0.1)), p25: r2(at(0.25)), median: r2(at(0.5)), p75: r2(at(0.75)), p90: r2(at(0.9)), max: r2(sorted.at(-1)!), mean: r2(mean) };
}

function histogram(values: number[], edges: number[]): Bucket[] {
  return [...edges, Infinity].map((top, i) => {
    const bottom = i === 0 ? -Infinity : edges[i - 1]!;
    const count = values.filter((value) => value >= bottom && value < top).length;
    const range = i === 0 ? `under ${top} s` : top === Infinity ? `${bottom} s or longer` : `${bottom}-${top} s`;
    return { range, count, share: share(count, values.length) };
  });
}

function tally<T extends string | number>(values: T[]): Tally<T>[] {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

/** The first `max` of a list; a note of what was left out goes into `cut`. */
function cap<T>(list: T[], name: string, cut: string[], max = EXAMPLES): T[] {
  if (list.length > max) cut.push(`${name}: the first ${max} of ${list.length}`);
  return list.slice(0, max);
}

const truncated = (cut: string[]) => (cut.length ? { truncated: cut } : {});

type Range = [number, number];

/** Ranges merged where they overlap, or are less than `join` apart. */
function union(ranges: Range[], join = 0): Range[] {
  const out: Range[] = [];
  for (const [from, to] of ranges.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1] + join) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

const covered = (ranges: Range[]) => union(ranges).reduce((sum, [from, to]) => sum + to - from, 0);

/**
 * picture: a video clip with media behind it (a file, a still, a compound clip). graphic: one without (a title, a
 * generator, a Fusion clip). adjustment: an adjustment clip. sound: any audio clip.
 */
type Kind = "picture" | "graphic" | "adjustment" | "transition" | "sound";

interface Clip {
  id: string;
  name: string;
  /** "V1", "A2". */
  track: string;
  kind: Kind;
  /** Seconds from the timeline's first frame. */
  start: number;
  end: number;
  media: string | null;
  /** What Resolve calls the media: "Video + Audio", "Still", "Compound"… */
  mediaType: string | null;
  color: string | null;
  /** Seconds into its media. */
  source: { start: number; end: number } | null;
  /** One frame of its media, in seconds: how exact source times are. */
  sourceFrame: number;
  /** Percent: Resolve's own when it says, else source time against timeline time; null when neither can tell. */
  speed: number | null;
  props: Record<string, unknown>;
  linked: string[];
  effects: string[];
  fusion: number;
  /** Enabled, on an enabled track. */
  on: boolean;
}

interface Track {
  label: string;
  index: number;
  name: string | null;
  enabled: boolean;
  format?: string;
  /** In timeline order. */
  clips: Clip[];
}

const lengthOf = (clip: Clip) => clip.end - clip.start;
const numberProp = (clip: Clip, key: string, fallback: number) => {
  const value = clip.props[key];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
};

function readTracks(read: TimelineRead, fps: number) {
  const frame = 1 / fps;
  const seconds = (at: number) => (at - read.start_frame) / fps;
  const tracksOf = (type: "video" | "audio"): Track[] =>
    (read[type] ?? []).map((track) => {
      const label = `${type === "video" ? "V" : "A"}${track.track}`;
      const enabled = track.enabled !== false;
      const clips = track.items
        .map((item): Clip => {
          const mediaFps = item.media ? positive(read.media[item.media]?.fps) : null;
          const sourceFps = mediaFps ?? fps;
          const source =
            item.media && typeof item.source_start === "number" && typeof item.source_end === "number"
              ? { start: item.source_start / sourceFps, end: item.source_end / sourceFps }
              : null;
          const start = seconds(item.start);
          const end = seconds(item.end);
          let speed = typeof item.speed === "number" ? item.speed : null;
          if (speed === null && source && mediaFps && end > start) {
            // Resolve may count a source end inclusive, so a frame either way is as shot.
            const off = Math.abs(source.end - source.start - (end - start));
            speed = off <= 1.5 * Math.max(frame, 1 / mediaFps) ? 100 : ((source.end - source.start) / (end - start)) * 100;
          }
          const kind: Kind =
            type === "audio" ? "sound" : item.type === "transition" ? "transition" : item.media ? "picture" : /adjustment/i.test(item.name ?? "") ? "adjustment" : "graphic";
          return {
            id: item.id,
            name: item.name ?? (item.media ? (read.media[item.media]?.name ?? "") : ""),
            track: label,
            kind,
            start,
            end,
            media: item.media,
            mediaType: (item.media && read.media[item.media]?.type) || null,
            color: item.color || null,
            source,
            sourceFrame: 1 / sourceFps,
            speed,
            props: item.properties ?? {},
            linked: item.linked ?? [],
            effects: item.effects ?? [],
            fusion: item.fusion_comps ?? 0,
            on: enabled && item.enabled !== false,
          };
        })
        .sort((a, b) => a.start - b.start);
      return { label, index: track.track, name: track.name, enabled, ...(track.format ? { format: track.format } : {}), clips };
    });
  return { video: tracksOf("video"), audio: tracksOf("audio") };
}

/** Where one clip on the main track ends and the next starts. */
interface Cut {
  /** Seconds from the timeline's first frame. */
  at: number;
  before: Clip;
  after: Clip;
  /**
   * jump: the same file, moving on with time taken out. through: the same file with nothing taken out. back: the same
   * file going back. switch: another file, or no file.
   */
  kind: "jump" | "through" | "back" | "switch";
  /** Seconds of the file taken out at a jump, gone back at a back. */
  seconds: number;
}

function cutsOf(clips: Clip[]): Cut[] {
  return clips.slice(1).map((after, i) => {
    const before = clips[i]!;
    const at = after.start;
    if (!before.source || !after.source || before.media !== after.media) return { at, before, after, kind: "switch", seconds: 0 };
    const moved = after.source.start - before.source.end;
    // A frame either way is the same frame: Resolve may count a source end inclusive.
    const tolerance = before.sourceFrame * 1.01;
    if (moved > tolerance) return { at, before, after, kind: "jump", seconds: moved };
    if (moved < -tolerance) return { at, before, after, kind: "back", seconds: -moved };
    return { at, before, after, kind: "through", seconds: 0 };
  });
}

const zoomOf = (clip: Clip) => numberProp(clip, "ZoomX", 1);

/** Whether two clips of one file are framed differently: zoom 2% apart, or moved 1% of the frame. */
function reframed(a: Clip, b: Clip, size: { width: number; height: number }) {
  const zoomStep = Math.abs(zoomOf(b) / zoomOf(a) - 1) > 0.02;
  const moved =
    Math.abs(numberProp(a, "Pan", 0) - numberProp(b, "Pan", 0)) > size.width * 0.01 ||
    Math.abs(numberProp(a, "Tilt", 0) - numberProp(b, "Tilt", 0)) > size.height * 0.01;
  return zoomStep || moved;
}

/** The video track whose clips with media cover the most time; the lowest one on a tie. */
function mainTrack(video: Track[]): Track | null {
  let best: { track: Track; seconds: number } | null = null;
  for (const track of video.filter((candidate) => candidate.enabled)) {
    const seconds = covered(track.clips.filter((clip) => clip.on && clip.kind === "picture").map((clip): Range => [clip.start, clip.end]));
    if (seconds > 0 && (!best || seconds > best.seconds)) best = { track, seconds };
  }
  return best?.track ?? null;
}

export interface TimelineStudy {
  about: string;
  timeline: ReturnType<typeof timelineInfo>;
  cuts: ReturnType<typeof cutsStudy>;
  jump_cuts: ReturnType<typeof jumpCutsStudy>;
  microcuts: ReturnType<typeof microcutsStudy>;
  tightening: ReturnType<typeof tighteningStudy>;
  punch_ins: ReturnType<typeof punchInsStudy>;
  reorders: ReturnType<typeof reordersStudy>;
  speed: ReturnType<typeof speedStudy>;
  framing: ReturnType<typeof framingStudy>;
  layers: ReturnType<typeof layersStudy>;
  b_roll: ReturnType<typeof bRollStudy>;
  titles: ReturnType<typeof titlesStudy>;
  audio: ReturnType<typeof audioStudy>;
  source_usage: ReturnType<typeof sourceUsageStudy>;
  gaps: ReturnType<typeof gapsStudy>;
  disabled: ReturnType<typeof disabledStudy>;
  markers: ReturnType<typeof markersStudy>;
  transitions: ReturnType<typeof transitionsStudy>;
  effects: ReturnType<typeof effectsStudy>;
  could_not_read: string[];
}

/** Everything the sections share. */
interface Edit {
  read: TimelineRead;
  fps: number;
  /** Seconds. */
  length: number;
  size: { width: number; height: number };
  video: Track[];
  audio: Track[];
  main: Track | null;
  /** The main track's clips with media and its titles, in use. */
  mainClips: Clip[];
  cuts: Cut[];
  byId: Map<string, Clip>;
}

export function analyzeTimeline(read: TimelineRead): TimelineStudy {
  const fps = positive(read.frame_rate) ?? 24;
  const { video, audio } = readTracks(read, fps);
  const all = [...video, ...audio].flatMap((track) => track.clips);
  const lastEnd = Math.max(0, ...all.map((clip) => clip.end));
  const span = (Number(read.end_frame) - read.start_frame) / fps;
  const main = mainTrack(video);
  const mainClips = main?.clips.filter((clip) => clip.on && (clip.kind === "picture" || clip.kind === "graphic")) ?? [];
  const edit: Edit = {
    read,
    fps,
    length: Number.isFinite(span) && span > 0 ? span : lastEnd,
    size: { width: positive(read.width) ?? 1920, height: positive(read.height) ?? 1080 },
    video,
    audio,
    main,
    mainClips,
    cuts: cutsOf(mainClips),
    byId: new Map(all.map((clip) => [clip.id, clip])),
  };
  return {
    about:
      "How this timeline is cut. Times are seconds from the timeline's first frame; for view_frames, a timeline frame is start_frame + seconds × fps. Shares run from 0 to 1. A spread is the min, the 10th, 25th, 50th (median), 75th and 90th percentile, the max and the mean. Example lists hold the first cases in timeline order; truncated says where one was cut short.",
    timeline: timelineInfo(edit),
    cuts: cutsStudy(edit),
    jump_cuts: jumpCutsStudy(edit),
    microcuts: microcutsStudy(edit),
    tightening: tighteningStudy(edit),
    punch_ins: punchInsStudy(edit),
    reorders: reordersStudy(edit),
    speed: speedStudy(edit),
    framing: framingStudy(edit),
    layers: layersStudy(edit),
    b_roll: bRollStudy(edit),
    titles: titlesStudy(edit),
    audio: audioStudy(edit),
    source_usage: sourceUsageStudy(edit),
    gaps: gapsStudy(edit),
    disabled: disabledStudy(edit),
    markers: markersStudy(edit),
    transitions: transitionsStudy(edit),
    effects: effectsStudy(edit),
    could_not_read: couldNotRead(edit),
  };
}

const KIND_NAMES: Record<Kind, string> = {
  picture: "clip with media",
  graphic: "title, generator or Fusion clip",
  adjustment: "adjustment clip",
  transition: "transition",
  sound: "sound",
};

function timelineInfo({ read, fps, length, video, audio, main }: Edit) {
  const clips = (tracks: Track[]) => tracks.reduce((sum, track) => sum + track.clips.filter((clip) => clip.on && clip.kind !== "transition").length, 0);
  const pictures = video.flatMap((track) => track.clips.filter((clip) => clip.on));
  const colored = [...video, ...audio].flatMap((track) => track.clips.filter((clip) => clip.on && clip.color));
  return {
    about: "video_clip_types: Resolve's type for clips with media (a still, a compound clip…), else what the clip is. clip_colors: the colors the editor gave clips in Resolve.",
    name: read.name,
    fps: r2(fps),
    seconds: r2(length),
    start_frame: read.start_frame,
    start_timecode: read.start_timecode ?? null,
    width: positive(read.width),
    height: positive(read.height),
    video_tracks: video.length,
    audio_tracks: audio.length,
    video_clips: clips(video),
    audio_clips: clips(audio),
    main_track: main?.label ?? null,
    video_clip_types: tally(pictures.map((clip) => clip.mediaType ?? KIND_NAMES[clip.kind])),
    clip_colors: tally(colored.map((clip) => clip.color!)),
  };
}

/** Cuts and clips in one stretch of the timeline. */
function stretch({ mainClips, cuts }: Edit, from: number, to: number) {
  const inside = cuts.filter((cut) => cut.at >= from && cut.at < to);
  const starting = mainClips.filter((clip) => clip.start >= from && clip.start < to).map(lengthOf);
  return {
    from: r2(from),
    to: r2(to),
    cuts: inside.length,
    cuts_per_minute: perMinute(inside.length, to - from),
    median_clip: spread(starting)?.median ?? null,
    jump_cuts: inside.filter((cut) => cut.kind === "jump").length,
    microcuts: inside.filter((cut) => cut.kind === "jump" && cut.seconds < MICROCUT).length,
  };
}

function cutsStudy(edit: Edit) {
  const { main, mainClips, cuts, length } = edit;
  const lengths = mainClips.map(lengthOf);
  const about =
    "A cut is where one clip ends and the next starts on the main track: the video track whose clips with media cover the most time. Clip lengths are seconds on the timeline. pace splits the timeline into windows: cuts per minute in each, and the median length of the clips that start in it.";
  if (!main) return { about, main_track: null, clips: 0, cuts: 0 };
  // At most 40 windows, each a multiple of 15 seconds.
  const size = Math.max(length <= 120 ? 15 : length <= 600 ? 30 : 60, Math.ceil(length / 40 / 15) * 15);
  const pace = [];
  for (let from = 0; from < length; ) {
    // A last window under half the size joins the one before.
    const end = length - (from + size) < size / 2 ? length : from + size;
    const { to, cuts_per_minute, median_clip } = stretch(edit, from, end);
    pace.push({ from: r2(from), to, cuts_per_minute, median_clip });
    from = end;
  }
  const stretches = [0, ...cuts.map((cut) => cut.at)].filter((from) => from + STRETCH <= length).map((from) => ({
    from,
    // Fastest counts the cut it starts on; slowest leaves it out, so a stretch can start right after a cut.
    fast: cuts.filter((cut) => cut.at >= from && cut.at < from + STRETCH).length,
    slow: cuts.filter((cut) => cut.at > from && cut.at <= from + STRETCH).length,
  }));
  const fastest = stretches.reduce<(typeof stretches)[number] | null>((best, s) => (!best || s.fast > best.fast ? s : best), null);
  const slowest = stretches.reduce<(typeof stretches)[number] | null>((best, s) => (!best || s.slow < best.slow ? s : best), null);
  const described = (s: { from: number } | null, count: number) => (s ? { from: r2(s.from), to: r2(s.from + STRETCH), cuts: count } : null);
  return {
    about,
    main_track: main.label,
    clips: mainClips.length,
    cuts: cuts.length,
    cuts_per_minute: perMinute(cuts.length, length),
    clip_seconds: spread(lengths),
    clip_histogram: histogram(lengths, CLIP_EDGES),
    pace,
    fastest_10s: described(fastest, fastest?.fast ?? 0),
    slowest_10s: described(slowest, slowest?.slow ?? 0),
    opening: stretch(edit, 0, Math.min(ENDS, length)),
    closing: stretch(edit, Math.max(0, length - ENDS), length),
  };
}

function jumpCutsStudy({ cuts, length }: Edit) {
  const jumps = cuts.filter((cut) => cut.kind === "jump");
  const removed = jumps.map((cut) => cut.seconds);
  const cut: string[] = [];
  return {
    about:
      "A jump cut joins two clips of the same file on the main track where the file moves on: removed is the file's seconds taken out between them. A through edit joins them with nothing taken out (to change the framing, or a leftover blade cut).",
    count: jumps.length,
    share_of_cuts: share(jumps.length, cuts.length),
    per_minute: perMinute(jumps.length, length),
    through_edits: cuts.filter((c) => c.kind === "through").length,
    removed_seconds: spread(removed),
    removed_total: r2(removed.reduce((sum, seconds) => sum + seconds, 0)),
    removed_histogram: histogram(removed, REMOVED_EDGES),
    examples: cap(
      jumps.map((c) => ({ at: r2(c.at), removed: r2(c.seconds) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function microcutsStudy({ cuts, length }: Edit) {
  const micro = cuts.filter((cut) => cut.kind === "jump" && cut.seconds < MICROCUT);
  const jumps = cuts.filter((cut) => cut.kind === "jump").length;
  const cut: string[] = [];
  return {
    about: `Jump cuts that take out under ${MICROCUT} s: a breath, a pause or a stumble cut out of the middle of talking, so the person seems to talk faster.`,
    count: micro.length,
    share_of_cuts: share(micro.length, cuts.length),
    share_of_jump_cuts: share(micro.length, jumps),
    per_minute: perMinute(micro.length, length),
    removed_seconds: spread(micro.map((c) => c.seconds)),
    examples: cap(
      micro.map((c) => ({ at: r2(c.at), removed: r2(c.seconds) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function tighteningStudy({ mainClips, cuts }: Edit) {
  // Runs of clips from one file, each cut within the run a jump cut or a through edit.
  const runs: Clip[][] = [];
  mainClips.forEach((clip, i) => {
    const joined = i > 0 && (cuts[i - 1]!.kind === "jump" || cuts[i - 1]!.kind === "through");
    if (joined) runs.at(-1)!.push(clip);
    else runs.push([clip]);
  });
  const measured = runs
    .filter((run) => run.length > 1)
    .map((run) => {
      const timeline = run.reduce((sum, clip) => sum + lengthOf(clip), 0);
      const source = run.at(-1)!.source!.end - run[0]!.source!.start;
      return { from: run[0]!.start, to: run.at(-1)!.end, clips: run.length, timeline, source };
    });
  const timeline = measured.reduce((sum, run) => sum + run.timeline, 0);
  const source = measured.reduce((sum, run) => sum + run.source, 0);
  const mainSeconds = mainClips.reduce((sum, clip) => sum + lengthOf(clip), 0);
  const longest = mainClips.reduce<Clip | null>((best, clip) => (!best || lengthOf(clip) > lengthOf(best) ? clip : best), null);
  const cut: string[] = [];
  return {
    about:
      "A run is a stretch of main-track clips from one file, each cut in it a jump cut or a through edit. ratio is the file's seconds a run spans against its seconds on the timeline: 1.3 means the talk plays 1.3 times faster than it was shot, from what was cut out and any speed-up.",
    runs: measured.length,
    share_of_main_track: share(timeline, mainSeconds),
    ratio: timeline > 0 ? r2(source / timeline) : null,
    run_ratios: spread(measured.map((run) => run.source / run.timeline)),
    run_clips: spread(measured.map((run) => run.clips)),
    longest_untouched: longest ? { at: r2(longest.start), seconds: r2(lengthOf(longest)) } : null,
    examples: cap(
      measured.map((run) => ({ from: r2(run.from), to: r2(run.to), clips: run.clips, ratio: r2(run.source / run.timeline) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function punchInsStudy({ cuts, size }: Edit) {
  const sameFile = cuts.filter((cut) => cut.kind === "jump" || cut.kind === "through");
  const punches = sameFile.filter((cut) => reframed(cut.before, cut.after, size));
  const steps = punches.map((cut) => zoomOf(cut.after) / zoomOf(cut.before));
  const cut: string[] = [];
  return {
    about:
      "A punch-in is a cut within one file (a jump cut or a through edit) where the zoom or the position changes, to hide the jump or lift the energy. step is the zoom after the cut over the zoom before: above 1 punches in, below 1 pulls out, 1 only moves.",
    count: punches.length,
    share_of_cuts: share(punches.length, cuts.length),
    share_of_same_file_cuts: share(punches.length, sameFile.length),
    in: steps.filter((step) => step > 1.02).length,
    out: steps.filter((step) => step < 1 / 1.02).length,
    moved_only: steps.filter((step) => Math.abs(step - 1) <= 0.02).length,
    with_time_removed: punches.filter((c) => c.kind === "jump").length,
    steps: cap(tally(steps.map(r2)), "steps", cut, COMMON),
    examples: cap(
      punches.map((c) => ({ at: r2(c.at), zoom: [r2(zoomOf(c.before)), r2(zoomOf(c.after))] })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function reordersStudy({ cuts }: Edit) {
  // Where each file was left on the main track, in its own seconds.
  const left = new Map<string, number>();
  const found: { at: number; kind: string; seconds: number }[] = [];
  for (const cut of cuts) {
    if (cut.before.media && cut.before.source) left.set(cut.before.media, cut.before.source.end);
    if (cut.kind === "back") found.push({ at: cut.at, kind: "back", seconds: cut.seconds });
    const was = cut.kind === "switch" && cut.after.media && cut.after.source ? left.get(cut.after.media) : undefined;
    if (was !== undefined) {
      const moved = cut.after.source!.start - was;
      found.push({ at: cut.at, kind: moved < -cut.after.sourceFrame ? "returns earlier" : "returns later", seconds: Math.abs(moved) });
    }
  }
  const count = (kind: string) => found.filter((entry) => entry.kind === kind).length;
  const switches = cuts.filter((cut) => cut.kind === "switch").length;
  const cut: string[] = [];
  return {
    about:
      "back: the next clip starts earlier in the same file than the last one ended, playing something again or out of order. switch: a cut to another file. A return is a switch back to a file used before: earlier goes back before where that file was left (reordered), later carries on after it (something cut in between). seconds: how far back, or how far on.",
    back: count("back"),
    switches,
    share_of_cuts_switching: share(switches, cuts.length),
    returns_earlier: count("returns earlier"),
    returns_later: count("returns later"),
    examples: cap(
      found.map((entry) => ({ at: r2(entry.at), kind: entry.kind, seconds: r2(entry.seconds) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function speedStudy({ video, main }: Edit) {
  const pictures = video.flatMap((track) => track.clips.filter((clip) => clip.on && clip.kind === "picture"));
  const known = pictures.filter((clip) => clip.speed !== null);
  const retimed = known.filter((clip) => Math.abs(clip.speed! - 100) >= SPEED_TOLERANCE);
  const seconds = pictures.reduce((sum, clip) => sum + lengthOf(clip), 0);
  const cut: string[] = [];
  return {
    about: `Clip speed in percent on video clips with media: 100 is as shot, above is faster, 0 a freeze frame. Retimed is ${SPEED_TOLERANCE}% or more off.`,
    clips: pictures.length,
    speed_unknown: pictures.length - known.length,
    retimed: retimed.length,
    retimed_on_main_track: retimed.filter((clip) => clip.track === main?.label).length,
    share_of_clips: share(retimed.length, pictures.length),
    share_of_time: share(
      retimed.reduce((sum, clip) => sum + lengthOf(clip), 0),
      seconds,
    ),
    freeze_frames: retimed.filter((clip) => clip.speed === 0).length,
    speeds: cap(tally(retimed.map((clip) => Math.round(clip.speed!))), "speeds", cut, COMMON),
    examples: cap(
      retimed.map((clip) => ({ at: r2(clip.start), track: clip.track, speed: r2(clip.speed!) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function framingStudy({ video, main }: Edit) {
  const pictures = video.flatMap((track) => track.clips.filter((clip) => clip.on && clip.kind === "picture"));
  const crop = (clip: Clip) => ["CropLeft", "CropRight", "CropTop", "CropBottom"].map((key) => Math.round(numberProp(clip, key, 0)));
  const changes = pictures.map((clip) => ({
    clip,
    zoom: Math.abs(numberProp(clip, "ZoomX", 1) - 1) > 0.005 || Math.abs(numberProp(clip, "ZoomY", 1) - 1) > 0.005,
    moved: Math.abs(numberProp(clip, "Pan", 0)) > 0.5 || Math.abs(numberProp(clip, "Tilt", 0)) > 0.5,
    cropped: crop(clip).some((side) => side > 0),
    flipped: clip.props.FlipX === true || clip.props.FlipY === true,
    rotated: Math.abs(numberProp(clip, "RotationAngle", 0)) > 0.05,
    dynamic: clip.props.DynamicZoomEnabled === true,
  }));
  const count = (key: "zoom" | "moved" | "cropped" | "flipped" | "rotated" | "dynamic") => ({
    clips: changes.filter((change) => change[key]).length,
    on_main_track: changes.filter((change) => change[key] && change.clip.track === main?.label).length,
  });
  const cut: string[] = [];
  const examples = changes
    .filter((c) => c.zoom || c.moved || c.cropped || c.flipped || c.rotated || c.dynamic)
    .map(({ clip, ...c }) => ({
      at: r2(clip.start),
      track: clip.track,
      ...(c.zoom ? { zoom: r2(numberProp(clip, "ZoomX", 1)) } : {}),
      ...(c.moved ? { pan: Math.round(numberProp(clip, "Pan", 0)), tilt: Math.round(numberProp(clip, "Tilt", 0)) } : {}),
      ...(c.cropped ? { crop: crop(clip) } : {}),
      ...(c.flipped ? { flip: [clip.props.FlipX === true, clip.props.FlipY === true] } : {}),
      ...(c.rotated ? { rotation: r2(numberProp(clip, "RotationAngle", 0)) } : {}),
      ...(c.dynamic ? { dynamic_zoom: true } : {}),
    }));
  return {
    about:
      "Transform and crop on video clips with media, as the Inspector has them: zoom 1 is the clip's own size, pan and tilt move it in pixels, crop is pixels off the left, right, top and bottom, dynamic_zoom a slow push or pull over the clip.",
    clips: pictures.length,
    zoomed: count("zoom"),
    repositioned: count("moved"),
    cropped: count("cropped"),
    flipped: count("flipped"),
    rotated: count("rotated"),
    dynamic_zoom: count("dynamic"),
    zoom_levels: cap(
      tally(changes.filter((c) => c.zoom).map((c) => r2(numberProp(c.clip, "ZoomX", 1)))),
      "zoom_levels",
      cut,
      COMMON,
    ),
    positions: cap(
      tally(changes.filter((c) => c.moved).map((c) => `${Math.round(numberProp(c.clip, "Pan", 0))}, ${Math.round(numberProp(c.clip, "Tilt", 0))}`)),
      "positions",
      cut,
      COMMON,
    ),
    crops: cap(
      tally(changes.filter((c) => c.cropped).map((c) => crop(c.clip).join(", "))),
      "crops",
      cut,
      COMMON,
    ),
    rotations: cap(
      tally(changes.filter((c) => c.rotated).map((c) => r2(numberProp(c.clip, "RotationAngle", 0)))),
      "rotations",
      cut,
      COMMON,
    ),
    examples: cap(examples, "examples", cut),
    ...truncated(cut),
  };
}

function layersStudy({ video, main, length }: Edit) {
  const cut: string[] = [];
  const tracks = video.map((track) => {
    const clips = track.clips.filter((clip) => (clip.on || !track.enabled) && clip.kind !== "transition");
    const time = (kind: Kind) => clips.filter((clip) => clip.kind === kind).reduce((sum, clip) => sum + lengthOf(clip), 0);
    const most = (["picture", "graphic", "adjustment"] as const).reduce((best, kind) => (time(kind) > time(best) ? kind : best), "picture" as Kind);
    const role = !track.enabled
      ? "turned off"
      : track === main
        ? "main"
        : clips.length === 0
          ? "empty"
          : most === "graphic"
            ? "titles and generators"
            : most === "adjustment"
              ? "adjustment clips"
              : !main
                ? "picture"
                : track.index > main.index
                  ? "b-roll over main"
                  : "under main";
    return {
      track: track.label,
      name: track.name,
      ...(track.enabled ? {} : { enabled: false }),
      role,
      clips: clips.length,
      coverage: share(covered(clips.map((clip): Range => [clip.start, clip.end])), length),
      clip_seconds: spread(clips.map(lengthOf)),
    };
  });
  return {
    about: "Each video track, bottom first: what it holds (by most of its clips' time), its clips, and the share of the timeline they cover.",
    tracks: cap(tracks, "tracks", cut),
    ...truncated(cut),
  };
}

function bRollStudy({ video, main, cuts, length }: Edit) {
  const about =
    "Overlays: clips with media on video tracks above the main track, shown over it. hides_cuts: main-track cuts that fall under an overlay, so the viewer never sees them.";
  if (!main) return { about, overlays: 0 };
  const overlays = video
    .filter((track) => track.index > main.index)
    .flatMap((track) => track.clips.filter((clip) => clip.on && clip.kind === "picture"))
    .sort((a, b) => a.start - b.start);
  const frame = 1 / 100;
  const hidden = cuts.filter((cut) => overlays.some((clip) => clip.start + frame < cut.at && cut.at < clip.end - frame));
  const cut: string[] = [];
  return {
    about,
    overlays: overlays.length,
    per_minute: perMinute(overlays.length, length),
    seconds: spread(overlays.map(lengthOf)),
    coverage: share(covered(overlays.map((clip): Range => [clip.start, clip.end])), length),
    first_at: overlays[0] ? r2(overlays[0].start) : null,
    hides_cuts: hidden.length,
    share_of_cuts_hidden: share(hidden.length, cuts.length),
    jump_cuts_hidden: hidden.filter((c) => c.kind === "jump").length,
    examples: cap(
      overlays.map((clip) => ({ at: r2(clip.start), seconds: r2(lengthOf(clip)), track: clip.track, name: clip.name.slice(0, 40) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function titlesStudy({ video, length }: Edit) {
  const titles = video.flatMap((track) => track.clips.filter((clip) => clip.on && clip.kind === "graphic")).sort((a, b) => a.start - b.start);
  const cut: string[] = [];
  return {
    about: "Titles, generators and Fusion clips: video clips with no media behind them. names are their names in Resolve (the title or generator they were made from, unless renamed).",
    count: titles.length,
    per_minute: perMinute(titles.length, length),
    seconds: spread(titles.map(lengthOf)),
    coverage: share(covered(titles.map((clip): Range => [clip.start, clip.end])), length),
    first_at: titles[0] ? r2(titles[0].start) : null,
    with_fusion: titles.filter((clip) => clip.fusion > 0).length,
    tracks: [...new Set(titles.map((clip) => clip.track))],
    names: cap(tally(titles.map((clip) => clip.name)), "names", cut, COMMON),
    examples: cap(
      titles.map((clip) => ({ at: r2(clip.start), seconds: r2(lengthOf(clip)), track: clip.track, name: clip.name.slice(0, 40) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

/** The sound that belongs to a picture clip: a linked clip, else the sound of the same file that overlaps it most. */
function soundOf(picture: Clip, sounds: Clip[], byId: Map<string, Clip>): Clip | null {
  const linked = picture.linked.map((id) => byId.get(id)).filter((clip): clip is Clip => !!clip && clip.kind === "sound" && clip.on);
  const candidates = linked.length ? linked : sounds.filter((clip) => clip.media && clip.media === picture.media);
  const overlap = (clip: Clip) => Math.min(clip.end, picture.end) - Math.max(clip.start, picture.start);
  const best = candidates.reduce<Clip | null>((found, clip) => (overlap(clip) > (found ? overlap(found) : 0) ? clip : found), null);
  return best;
}

function audioStudy(edit: Edit) {
  const { audio, video, main, mainClips, cuts, length, fps, byId } = edit;
  const minutes = length / 60;
  const mainMedia = new Set(mainClips.map((clip) => clip.media).filter(Boolean));
  const overlayMedia = new Set(
    video.filter((track) => main && track.index > main.index).flatMap((track) => track.clips.map((clip) => clip.media).filter(Boolean)),
  );
  const ofTrack = (clip: Clip, label: string | undefined) => clip.linked.some((id) => byId.get(id)?.track === label);
  const cut: string[] = [];
  const tracks = audio.map((track) => {
    const clips = track.clips.filter((clip) => clip.on);
    const total = clips.reduce((sum, clip) => sum + lengthOf(clip), 0);
    const timeOf = (test: (clip: Clip) => boolean) => clips.filter(test).reduce((sum, clip) => sum + lengthOf(clip), 0);
    const dialogue = share(
      timeOf((clip) => mainMedia.has(clip.media) || ofTrack(clip, main?.label)),
      total,
    );
    const bRoll = share(
      timeOf((clip) => overlayMedia.has(clip.media)),
      total,
    );
    const median = spread(clips.map(lengthOf))?.median ?? 0;
    const rate = minutes > 0 ? clips.length / minutes : 0;
    const [role, why] =
      clips.length === 0
        ? ["empty", "no clips"]
        : dialogue >= 0.5
          ? ["dialogue", `${Math.round(dialogue * 100)}% of its time is the main picture's own sound`]
          : bRoll >= 0.5
            ? ["b-roll sound", `${Math.round(bRoll * 100)}% of its time is the overlays' own sound`]
            : median >= 10 && rate <= 2
              ? ["music", `few long clips: median ${median} s, ${r2(rate)} a minute`]
              : median < 4
                ? ["effects", `short clips: median ${median} s, ${r2(rate)} a minute`]
                : ["other", `median clip ${median} s, ${r2(rate)} a minute`];
    const volumes = clips.map((clip) => clip.props.AudioVolume).filter((value): value is number => typeof value === "number");
    return {
      track: track.label,
      name: track.name,
      ...(track.enabled ? {} : { enabled: false }),
      ...(track.format ? { format: track.format } : {}),
      role_guess: role,
      why,
      clips: clips.length,
      coverage: share(covered(clips.map((clip): Range => [clip.start, clip.end])), length),
      clip_seconds: spread(clips.map(lengthOf)),
      ...(volumes.length ? { volume_db: spread(volumes)!.median } : {}),
    };
  });
  const roleOf = new Map(tracks.map((track) => [track.track, track.role_guess]));
  const music = audio.filter((track) => roleOf.get(track.label) === "music");
  const runs = music.flatMap((track) => union(track.clips.filter((clip) => clip.on).map((clip): Range => [clip.start, clip.end]), 0.5).map(([from, to]) => ({ track: track.label, from: r2(from), to: r2(to) })));
  const short = audio
    .filter((track) => !["dialogue", "b-roll sound"].includes(roleOf.get(track.label) ?? ""))
    .flatMap((track) => track.clips.filter((clip) => clip.on && lengthOf(clip) < SHORT_SOUND))
    .sort((a, b) => a.start - b.start);

  const sounds = audio.flatMap((track) => track.clips.filter((clip) => clip.on));
  const frame = 1 / fps;
  const splits: { at: number; kind: "J" | "L"; by: number }[] = [];
  for (const cutAt of cuts) {
    if (cutAt.after.start - cutAt.before.end > frame) continue;
    const before = soundOf(cutAt.before, sounds, byId);
    const after = soundOf(cutAt.after, sounds, byId);
    if (after && after !== before && after.start < cutAt.at - frame) splits.push({ at: cutAt.at, kind: "J", by: cutAt.at - after.start });
    if (before && before !== after && before.end > cutAt.before.end + frame) splits.push({ at: cutAt.at, kind: "L", by: before.end - cutAt.before.end });
  }
  const of = (kind: "J" | "L") => splits.filter((split) => split.kind === kind);
  return {
    about:
      "Each audio track. role_guess is a guess from what the track holds: dialogue is the main picture's own sound, b-roll sound the overlays', music a few long clips, effects many short ones. volume_db is the median clip volume Resolve has.",
    tracks: cap(tracks, "tracks", cut),
    music: {
      about: "Where the tracks guessed to be music play, gaps under 0.5 s joined.",
      coverage: share(covered(runs.map((run): Range => [run.from, run.to])), length),
      plays: cap(runs, "music.plays", cut),
    },
    short_sounds: {
      about: `Clips under ${SHORT_SOUND} s on tracks that aren't dialogue: whooshes, hits, pops.`,
      count: short.length,
      per_minute: perMinute(short.length, length),
      examples: cap(
        short.map((clip) => ({ at: r2(clip.start), track: clip.track, name: clip.name.slice(0, 40) })),
        "short_sounds.examples",
        cut,
      ),
    },
    j_and_l_cuts: {
      about:
        "At a main-track cut, a J cut lets the next clip's sound start before its picture, an L cut lets the last clip's sound run on after the picture cut. by is seconds the sound leads (J) or trails (L). Sound is matched to its picture by linked clips, else by file.",
      j: of("J").length,
      l: of("L").length,
      share_of_cuts: share(new Set(splits.map((split) => split.at)).size, cuts.length),
      j_by: spread(of("J").map((split) => split.by)),
      l_by: spread(of("L").map((split) => split.by)),
      examples: cap(
        splits.map((split) => ({ at: r2(split.at), kind: split.kind, by: r2(split.by) })),
        "j_and_l_cuts.examples",
        cut,
      ),
    },
    ...truncated(cut),
  };
}

function sourceUsageStudy({ read, video, audio, length }: Edit) {
  const clips = [...video, ...audio].flatMap((track) => track.clips.filter((clip) => clip.on && clip.media && clip.source));
  const ids = [...new Set(clips.map((clip) => clip.media!))];
  const files = ids
    .map((id) => {
      const media = read.media[id];
      const own = clips.filter((clip) => clip.media === id);
      const used = covered(own.map((clip): Range => [clip.source!.start, clip.source!.end]));
      const frames = positive(media?.frames);
      const fps = positive(media?.fps);
      const seconds = frames && fps ? frames / fps : null;
      return {
        name: media?.name ?? media?.path ?? id,
        clips: own.length,
        used_seconds: r2(used),
        ...(seconds ? { file_seconds: r2(seconds), share_used: share(used, seconds) } : {}),
        picture: own.some((clip) => clip.kind === "picture"),
        seconds,
      };
    })
    .sort((a, b) => b.used_seconds - a.used_seconds);
  const pictures = files.filter((file) => file.picture);
  const known = pictures.filter((file) => file.seconds !== null);
  const cut: string[] = [];
  return {
    about:
      "Every media file the timeline uses: its clips, the seconds of it used (each moment counted once), and the share of the file that is when Resolve gave its length. shooting_ratio is the length of the picture files used against the timeline's length, from the files whose length is known.",
    count: files.length,
    shooting_ratio: known.length && length > 0 ? r2(known.reduce((sum, file) => sum + file.seconds!, 0) / length) : null,
    files_with_length: `${known.length} of ${pictures.length} picture files`,
    files: cap(
      files.map(({ picture: _picture, seconds: _seconds, ...file }) => file),
      "files",
      cut,
    ),
    ...truncated(cut),
  };
}

function gapsStudy({ main, mainClips, length, fps }: Edit) {
  const about = "Stretches of the main track with no clip: before the first clip, between clips and after the last one.";
  if (!main) return { about, count: 0 };
  const edges = [0, ...mainClips.flatMap((clip) => [clip.start, clip.end]), length];
  const gaps: Range[] = [];
  for (let i = 0; i < edges.length; i += 2) if (edges[i + 1]! - edges[i]! > 1 / fps) gaps.push([edges[i]!, edges[i + 1]!]);
  const cut: string[] = [];
  return {
    about,
    count: gaps.length,
    total_seconds: r2(gaps.reduce((sum, [from, to]) => sum + to - from, 0)),
    seconds: spread(gaps.map(([from, to]) => to - from)),
    examples: cap(
      gaps.map(([from, to]) => ({ at: r2(from), seconds: r2(to - from) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function disabledStudy({ video, audio }: Edit) {
  const off = [...video, ...audio].flatMap((track) => track.clips.filter((clip) => !clip.on)).sort((a, b) => a.start - b.start);
  const cut: string[] = [];
  return {
    about: "Clips turned off, and tracks turned off (all their clips count as off). Nothing off counts anywhere else in this study.",
    clips: off.length,
    tracks_off: [...video, ...audio].filter((track) => !track.enabled).map((track) => track.label),
    examples: cap(
      off.map((clip) => ({ at: r2(clip.start), track: clip.track, name: clip.name.slice(0, 40) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function markersStudy({ read, fps }: Edit) {
  const markers = read.markers ?? [];
  const cut: string[] = [];
  return {
    about: "The timeline's markers by color, with their names and notes.",
    count: markers.length,
    colors: tally(markers.map((marker) => marker.color ?? "")),
    examples: cap(
      markers.map((marker) => ({
        at: r2(marker.frame / fps),
        color: marker.color ?? "",
        ...(marker.name ? { name: marker.name.slice(0, 60) } : {}),
        ...(marker.note ? { note: marker.note.slice(0, 80) } : {}),
      })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function transitionsStudy({ video, audio }: Edit) {
  const transitions = [...video, ...audio].flatMap((track) => track.clips.filter((clip) => clip.kind === "transition" && clip.on)).sort((a, b) => a.start - b.start);
  const cut: string[] = [];
  return {
    about: "Transitions Resolve listed on the tracks, such as dissolves, with their names and lengths.",
    count: transitions.length,
    names: cap(tally(transitions.map((clip) => clip.name)), "names", cut, COMMON),
    seconds: spread(transitions.map(lengthOf)),
    examples: cap(
      transitions.map((clip) => ({ at: r2(clip.start), track: clip.track, name: clip.name, seconds: r2(lengthOf(clip)) })),
      "examples",
      cut,
    ),
    ...truncated(cut),
  };
}

function effectsStudy({ video, audio }: Edit) {
  const clips = [...video, ...audio].flatMap((track) => track.clips.filter((clip) => clip.on && clip.effects.length > 0));
  const cut: string[] = [];
  return {
    about: "Effects on clips (OFX, Fusion and audio effects), by name: how many clips have each. Resolve lists them from 21.1.2 on; before that this stays empty.",
    clips_with_effects: clips.length,
    names: cap(tally(clips.flatMap((clip) => [...new Set(clip.effects)])), "names", cut, COMMON),
    ...truncated(cut),
  };
}

/** What this Resolve didn't give, and which tool shows it instead. */
function couldNotRead({ read, video, audio }: Edit): string[] {
  const items = [...video, ...audio].flatMap((track) => track.clips);
  const raw = [...read.video, ...read.audio].flatMap((track) => track.items);
  const notes: string[] = [];
  if (raw.length && raw.every((item) => item.type === undefined)) {
    notes.push("Clip types: this Resolve doesn't say which clips are titles, generators or transitions (21.1 and later do), so a video clip without media counts as a title or generator.");
  }
  if (raw.length && raw.every((item) => item.speed === undefined)) {
    notes.push("Clip speed: this Resolve doesn't give it (21.1 and later do), so it is worked out from source and timeline frames; a clip whose media has no frame rate has none.");
  }
  if (!items.some((clip) => clip.kind === "transition")) {
    notes.push("Transitions: Resolve listed none on the tracks. If the edit has dissolves or other transitions, export_timeline as fcpxml lists them with their lengths.");
  }
  notes.push(
    "Title and caption text: Resolve's scripting doesn't give the words in a title. view_frames on a title shows them.",
    "Changes within a clip: speed ramps, keyframed zooms and volume rides read as one value per clip. view_frames on a clip's first and last frame shows a push-in.",
    "Color grades and subtitle tracks aren't read. view_frames shows the look.",
  );
  return notes;
}
