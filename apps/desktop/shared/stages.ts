// The stages of a turn, and which of the agent's tool calls belong to which: an edit's, as skills/video-editing walks
// through them, and a training's, by what it learns from. The chat shows a long turn as these stages instead of its
// tool rows; nothing about them is stored.
import type { ChatItem, ProjectKind } from "./protocol.ts";

const EDIT_STAGES = ["Take stock", "Plan", "Rough cut", "Cover", "Sound", "Titles", "Color", "Check"] as const;
const TRAINING_STAGES = ["Projects", "Videos", "Raw footage", "Notes", "Rules"] as const;
export type Stage = (typeof EDIT_STAGES)[number] | (typeof TRAINING_STAGES)[number];

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
type Input = Record<string, unknown>;
type ToolStages = Record<string, Stage | ((input: Input) => Stage | null)>;

const LINKER_PREFIX = "mcp__linker__";

/** read_skill's skills by the stage they are read before. */
const SKILL_STAGE: Record<string, Stage> = {
  "cutting-speech": "Rough cut",
  sound: "Sound",
  "titles-and-captions": "Titles",
  "fusion-animation": "Titles",
  "color-grading": "Color",
};

const LIBRARY_STAGE: Record<string, Stage> = { footage: "Cover", music: "Sound", sfx: "Sound", graphics: "Titles", luts: "Color" };

const writesPlan = (path: unknown) => typeof path === "string" && /(^|[\\/])plan\.md$/i.test(path);

/**
 * Linker-Edit's tools by bare name, and the agent's own file tools. A tool used in every stage, such as get_timeline
 * or list_media, is in no stage. Some tools are listed before they exist (find_retakes, add_captions, reframe).
 */
const EDIT_TOOL_STAGE: ToolStages = {
  import_media: "Take stock",
  organize_media: "Take stock",
  transcribe: "Take stock",
  transcribe_in_resolve: "Take stock",
  get_transcription: "Take stock",
  detect_scene_cuts: "Take stock",
  // Frames of a media file are footage being looked at; frames of a timeline are an edit being checked.
  view_frames: (input) => (input.file ? "Take stock" : "Check"),
  // video-editing's own SKILL.md is read first; one of its files, such as interview.md, picks the kind of video.
  read_skill: (input) => (input.name === "video-editing" ? (input.file ? "Plan" : null) : (SKILL_STAGE[String(input.name)] ?? null)),
  Write: (input) => (writesPlan(input.file_path) ? "Plan" : null),
  Edit: (input) => (writesPlan(input.file_path) ? "Plan" : null),
  "edit files": (input) => (Array.isArray(input) && input.some((change: Input | null) => writesPlan(change?.path)) ? "Plan" : null),
  create_timeline: "Rough cut",
  find_silences: "Rough cut",
  find_retakes: "Rough cut",
  remove_clips: "Rough cut",
  reframe: "Rough cut",
  // The story goes on track 1; B-roll on a video track above it, music and effects on an audio track below it.
  add_clips: (input) => {
    const first = (Array.isArray(input.clips) ? input.clips[0] : undefined) as Input | undefined;
    if (typeof first?.track !== "number" || first.track <= 1) return "Rough cut";
    return first.type === "audio" ? "Sound" : "Cover";
  },
  library_search: (input) => LIBRARY_STAGE[String(input.kind)] ?? null,
  set_clip_properties: (input) => (input.properties && typeof input.properties === "object" && "AudioVolume" in input.properties ? "Sound" : null),
  add_title: "Titles",
  save_design: "Titles",
  add_animated_title: "Titles",
  add_captions: "Titles",
  add_fusion: "Titles",
  set_color: "Color",
  render_options: "Check",
  render_timeline: "Check",
  study_media: "Check",
  study_timeline: "Check",
};

/** A training's tools: it studies finished projects and videos, keeps notes on each, and proposes the rules. */
const TRAINING_TOOL_STAGE: ToolStages = {
  list_projects: "Projects",
  visit_project: "Projects",
  end_visit: "Projects",
  list_timelines: "Projects",
  get_timeline: "Projects",
  study_timeline: "Projects",
  list_media: "Projects",
  export_timeline: "Projects",
  // Frames of a video file are a video being looked at; frames of a timeline are a project being studied.
  view_frames: (input) => (input.file ? "Videos" : "Projects"),
  study_media: "Videos",
  transcribe: "Videos",
  compare_cut: "Raw footage",
  find_retakes: "Raw footage",
  save_example: "Notes",
  save_brief: "Rules",
};

const EDIT = { order: EDIT_STAGES, tools: EDIT_TOOL_STAGE };
const TRAINING = { order: TRAINING_STAGES, tools: TRAINING_TOOL_STAGE };

/** The stages a turn goes through, by the kind of project its thread is in: a setup project's threads train. */
const STAGE_TABLES: Record<ProjectKind, { order: readonly Stage[]; tools: ToolStages }> = { video: EDIT, setup: TRAINING, graphic: EDIT, design: EDIT };

/** The stage a tool call belongs to; null for tools in no stage, Resolve's own run_script among them. */
function stageOf(tool: Pick<ToolItem, "name" | "input">, stages: ToolStages): Stage | null {
  const name = tool.name.startsWith(LINKER_PREFIX) ? tool.name.slice(LINKER_PREFIX.length) : tool.name;
  const entry = Object.hasOwn(stages, name) ? stages[name] : undefined;
  if (typeof entry !== "function") return entry ?? null;
  return entry(tool.input !== null && typeof tool.input === "object" ? (tool.input as Input) : {});
}

export interface TurnStages {
  /** The stages the turn touched, in the table's order, each with its tool calls in the order they ran. */
  steps: { stage: Stage; tools: ToolItem[] }[];
  /** The stage of the turn's last call that has one: where a running turn is now. */
  latest: Stage;
}

/** A turn of one or two tool calls shows them as they are. */
const MIN_TOOLS = 3;

/** A turn's stages, from its tool calls in order; null when it is too short or none of its calls has a stage. */
export function turnStages(tools: readonly ToolItem[], kind: ProjectKind = "video"): TurnStages | null {
  if (tools.length < MIN_TOOLS) return null;
  const table = STAGE_TABLES[kind];
  const byStage = new Map<Stage, ToolItem[]>();
  let latest: Stage | null = null;
  for (const tool of tools) {
    const stage = stageOf(tool, table.tools);
    if (!stage) continue;
    const calls = byStage.get(stage);
    if (calls) calls.push(tool);
    else byStage.set(stage, [tool]);
    latest = stage;
  }
  if (!latest) return null;
  return { steps: table.order.flatMap((stage) => (byStage.has(stage) ? [{ stage, tools: byStage.get(stage)! }] : [])), latest };
}
