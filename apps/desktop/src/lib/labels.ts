import { PARENT_KINDS, type ClipChange, type CollectionKind, type GraphicPreset, type Provider, type ResolveLink } from "#shared/protocol.ts";

// Resolve's own MCP server, and Linker-Edit's, whose tools work in Resolve except the ones named here.
const RESOLVE_PREFIX = "mcp__resolve__";
const LINKER_PREFIX = "mcp__linker__";
/** Linker's own tools, as server/rules.ts names their server. */
const LINKER_ACCOUNT_PREFIX = "mcp__linker_cool__";
const NOT_RESOLVE = new Set(["transcribe", "study_media", "compare_cut", "find_retakes", "save_brief", "add_lesson", "save_example", "read_skill"]);
/** Linker-Edit's tools that work in GIMP or Figma, as server/gimp/tools.ts and server/figma/tools.ts name them. */
export const GRAPHIC_TOOLS = new Set([
  "graphic_new",
  "graphic_layers",
  "set_text",
  "place_image",
  "set_layer",
  "add_layer",
  "delete_layer",
  "layer_effect",
  "render",
  "export",
  "list_templates",
  "list_fonts",
  "figma_run",
]);

export const PROVIDER_LABEL: Record<Provider, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

export const isGraphicTool = (name: string) => name.startsWith(LINKER_PREFIX) && GRAPHIC_TOOLS.has(name.slice(LINKER_PREFIX.length));

export const isResolveTool = (name: string) =>
  name.startsWith(RESOLVE_PREFIX) || (name.startsWith(LINKER_PREFIX) && !NOT_RESOLVE.has(name.slice(LINKER_PREFIX.length)) && !isGraphicTool(name));

export const GRAPHIC_PRESET_LABEL: Record<GraphicPreset, string> = {
  youtube_thumbnail: "YouTube thumbnail",
  square: "Square post",
  portrait: "Portrait post",
  story: "Story",
};

/** A change to a brand's, sub-brand's or series' brief that an agent proposes; the user accepts or declines it. */
export type BriefRequest =
  | { kind: "rules"; for: string; summary: string; was: string; rules: string }
  | { kind: "lesson"; for: string; feedback: string; rule: string };

/** What an approval of save_brief or add_lesson shows; null for every other tool. */
export function briefRequest(name: string, input: unknown): BriefRequest | null {
  const shown = (input ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof shown[key] === "string" ? shown[key] : "");
  if (name === `${LINKER_PREFIX}save_brief`) return { kind: "rules", for: text("for"), summary: text("summary"), was: text("was"), rules: text("rules") };
  if (name === `${LINKER_PREFIX}add_lesson`) return { kind: "lesson", for: text("for"), feedback: text("feedback"), rule: text("rule") };
  return null;
}

/** Leaving the project open in Resolve for another, which the user is asked about; null for other approvals. */
export function switchRequest(name: string, input: unknown): { open: string; wants: string; why: string } | null {
  if (name !== `${LINKER_PREFIX}switch_project`) return null;
  const shown = (input ?? {}) as Record<string, unknown>;
  return { open: String(shown.open ?? ""), wants: String(shown.wants ?? ""), why: String(shown.why ?? "") };
}

/** The lines of a text change, in order: kept, taken out or added. For showing new rules against the old. */
export function lineDiff(before: string, after: string): { kind: "same" | "removed" | "added"; text: string }[] {
  const a = before.trim() ? before.trim().split("\n") : [];
  const b = after.trim() ? after.trim().split("\n") : [];
  // The longest run of lines both have, from the end, so walking forward gives the changes in order.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  }
  const lines: { kind: "same" | "removed" | "added"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) {
      lines.push({ kind: "removed", text: a[i]! });
      i += 1;
    } else {
      lines.push({ kind: "added", text: b[j]! });
      j += 1;
    }
  }
  return lines;
}

const isScript = (name: string, input: unknown): input is { script: string } =>
  name === `${RESOLVE_PREFIX}run_script` && typeof (input as { script?: unknown } | null)?.script === "string";

/** "mcp__linker__create_timeline" → "create_timeline"; other tools keep their name. */
export function toolLabel(name: string, _input: unknown): string {
  return [RESOLVE_PREFIX, LINKER_PREFIX, LINKER_ACCOUNT_PREFIX].some((prefix) => name.startsWith(prefix)) ? name.slice(name.indexOf("__", 5) + 2) : name;
}

/** The one-line detail shown after a tool's label. */
export function toolSummary(name: string, input: unknown): string {
  if (input === null || typeof input !== "object") return "";
  if (isScript(name, input)) {
    return input.script.split("\n").find((line) => line.trim() && !line.trim().startsWith("#"))?.trim() ?? "";
  }
  const record = input as Record<string, unknown>;
  if (name === "AskUserQuestion") {
    const [first] = Array.isArray(record.questions) ? record.questions : [];
    return typeof first?.question === "string" ? first.question : "";
  }
  if (isResolveTool(name) || isGraphicTool(name) || name.startsWith(LINKER_ACCOUNT_PREFIX)) return compactJson(record);
  for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description"]) {
    if (typeof record[key] === "string") return record[key];
  }
  return "";
}

/** What an approval shows: a script as code, anything else as JSON. */
export const approvalDetail = (name: string, input: unknown) => (isScript(name, input) ? input.script : formatJson(input));

function compactJson(value: unknown): string {
  const text = JSON.stringify(value);
  return text === "{}" ? "" : text;
}

export const formatJson = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** `"AI - Cut": 2 clips added` → the timeline and what happened to it, as written by describeChanges. */
export function splitChange(change: string): { timeline: string | null; detail: string } {
  const match = /^"(.*)": (.*)$/.exec(change);
  return match ? { timeline: match[1]!, detail: match[2]! } : { timeline: null, detail: change };
}

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

export function dayLabel(date: Date, now: Date): string {
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return dayFormat.format(date);
}

/** Colours for clip changes on the history strips; the legend reads the same map. */
export const CHANGE_STYLE: Record<ClipChange, { ring: string; dot: string }> = {
  added: { ring: "ring-success", dot: "bg-success" },
  moved: { ring: "ring-primary", dot: "bg-primary" },
  trimmed: { ring: "ring-warning", dot: "bg-warning" },
  changed: { ring: "ring-violet-500", dot: "bg-violet-500" },
  removed: { ring: "ring-destructive", dot: "bg-destructive" },
};

export const LIBRARY_LABEL: Record<ResolveLink["kind"], string> = {
  local: "Local database",
  network: "Network database",
  cloud: "Blackmagic Cloud",
};

/**
 * What brands, sub-brands and series are called, in the app and in the agent's rules. Renaming them is a change
 * here. In code they are collections.
 */
export const COLLECTION_LABEL: Record<CollectionKind, { one: string; many: string; lower: string; lowerMany: string }> = {
  brand: { one: "Brand", many: "Brands", lower: "brand", lowerMany: "brands" },
  subbrand: { one: "Sub-brand", many: "Sub-brands", lower: "sub-brand", lowerMany: "sub-brands" },
  series: { one: "Series", many: "Series", lower: "series", lowerMany: "series" },
};

/** The words for a kind; an older computer still says "workspace", which is a sub-brand now. */
export const collectionLabel = (kind: CollectionKind) => COLLECTION_LABEL[kind] ?? COLLECTION_LABEL.subbrand;

/** "brand or sub-brand": the kinds a collection of this kind can go in, in words. */
export const parentWords = (kind: CollectionKind) =>
  PARENT_KINDS[kind].flatMap((parent) => (parent ? [COLLECTION_LABEL[parent].lower] : [])).join(" or ");

/** "sub-brands and series": what can go in a collection of this kind, in words; empty when nothing can. */
export const childWords = (kind: CollectionKind) =>
  (Object.keys(PARENT_KINDS) as CollectionKind[])
    .filter((child) => PARENT_KINDS[child].includes(kind))
    .map((child) => COLLECTION_LABEL[child].lowerMany)
    .join(" and ");

/** The project settings field for them, and where sub-brands and series from before brands are listed. */
export const COLLECTION_PICKER_LABEL = `${COLLECTION_LABEL.brand.one}, ${COLLECTION_LABEL.subbrand.lower} or ${COLLECTION_LABEL.series.lower}`;
export const NO_COLLECTION = `No ${COLLECTION_LABEL.brand.lower}`;
export const NOT_IN_A_BRAND = `Not in a ${COLLECTION_LABEL.brand.lower}`;
