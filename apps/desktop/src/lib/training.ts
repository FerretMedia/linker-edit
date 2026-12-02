import type { CollectionSummary, LibraryProject, ProjectSummary, ResolveLibrary } from "#shared/protocol.ts";
import { pathName, subtree } from "#lib/brands.ts";

// Training is what the code calls setup: in a brand's, sub-brand's or series' setup threads the agent studies finished
// projects and videos and proposes the rules. Everything here comes from what the client already has.

/** How far a brand, sub-brand or series is trained. */
export type Training =
  | { state: "untrained" }
  /** A training thread was started. now: the agent works in one, or waits for an approval there. */
  | { state: "training"; now: boolean; examples: number }
  /** It kept notes on examples, which only a training writes. */
  | { state: "trained"; examples: number };

export function trainingOf(collection: CollectionSummary, projects: readonly ProjectSummary[]): Training {
  const threads = projects.find((project) => project.id === collection.setupProjectId)?.threads.filter((thread) => !thread.archived) ?? [];
  const examples = collection.examples.length;
  if (threads.some((thread) => thread.busy || thread.waiting)) return { state: "training", now: true, examples };
  if (examples) return { state: "trained", examples };
  return threads.some((thread) => thread.lastSentAt) ? { state: "training", now: false, examples } : { state: "untrained" };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function trainingLabel(training: Training): string {
  if (training.state === "untrained") return "Not trained";
  if (training.state === "training") return training.now ? "Training now" : "In training";
  return `Trained on ${count(training.examples, "example")}`;
}

export const TRAIN_BUTTON: Record<Training["state"], string> = { untrained: "Train", training: "Continue training", trained: "Train again" };

/** What a training studies; turning some off focuses a training again on the rest. */
export const STUDY_PARTS = {
  cutting: "Cutting and pacing",
  structure: "Structure",
  sound: "Sound and music",
  titles: "Titles and captions",
  color: "Color and framing",
} as const;
export type StudyPart = keyof typeof STUDY_PARTS;

/** A finished Resolve project to learn from: one of Linker-Edit's, or one in Resolve's library that isn't. */
export type TrainingSource =
  | { kind: "project"; id: string; name: string; place: string | null }
  | { kind: "library"; name: string; folder: string[]; database: string | null };

export interface TrainingChoice {
  key: string;
  source: TrainingSource;
  /** In what it trains, so ticked to begin with. */
  inside: boolean;
}

const sameFolder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((name, index) => name === b[index]);

/**
 * The finished Resolve projects a training of this collection can learn from: Linker-Edit's that have a Resolve
 * project, those in it or in what it holds first, then the rest of Resolve's library.
 */
export function trainingChoices(
  collection: CollectionSummary,
  collections: CollectionSummary[],
  projects: readonly ProjectSummary[],
  library: ResolveLibrary | null,
): TrainingChoice[] {
  const inside = new Set(subtree(collections, collection).flatMap(({ collection: entry }) => entry.projectIds));
  const placeOf = new Map(collections.flatMap((entry) => entry.projectIds.map((id) => [id, pathName(collections, entry)] as const)));
  const linked = projects.filter((project) => project.kind === "video" && project.link);
  const own: TrainingChoice[] = linked
    .map((project) => ({
      key: `project:${project.id}`,
      source: { kind: "project" as const, id: project.id, name: project.name, place: placeOf.get(project.id) ?? null },
      inside: inside.has(project.id),
    }))
    .sort((a, b) => Number(b.inside) - Number(a.inside) || a.source.name.localeCompare(b.source.name));
  // A library project Linker-Edit has already is listed once, as Linker-Edit's.
  const known = (entry: LibraryProject) =>
    linked.some(({ link, local }) => link!.kind !== "cloud" && link!.name === entry.name && (!local.folder || sameFolder(local.folder, entry.folder)));
  const rest: TrainingChoice[] = (library?.projects ?? [])
    .filter((entry) => !known(entry))
    .map((entry) => ({
      key: `library:${[...entry.folder, entry.name].join("/")}`,
      source: { kind: "library", name: entry.name, folder: entry.folder, database: library?.database?.name ?? null },
      inside: false,
    }));
  return [...own, ...rest];
}

/** The line above Start training. */
export function learnsFrom(projects: number, folders: number): string {
  const sources = [projects ? count(projects, "project") : "", folders ? count(folders, "folder") : ""].filter(Boolean);
  return sources.length ? `Learns from ${sources.join(" and ")}` : "Nothing picked: the agent looks in Resolve itself, and asks you";
}

export interface TrainingStart {
  /** What it trains. */
  name: string;
  projects: TrainingSource[];
  folders: { finished: string; raw: string; assets: string };
  study: StudyPart[];
  notes: string;
}

function whereIs(source: TrainingSource): string {
  if (source.kind === "project") return `"${source.name}", in Linker-Edit`;
  const library = `Resolve's library${source.database ? ` (${source.database})` : ""}`;
  return `"${source.name}", ${source.folder.length ? `in ${library}, in the folder ${source.folder.join(" / ")}` : `at the top of ${library}`}`;
}

/** The first message of a training thread: what to learn from, what to study, and how deep. */
export function trainingMessage(start: TrainingStart): string {
  const folders = [
    ["Finished videos", start.folders.finished],
    ["Raw footage", start.folders.raw],
    ["Brand assets", start.folders.assets],
  ].filter(([, folder]) => folder);
  const parts = Object.keys(STUDY_PARTS) as StudyPart[];
  const studied = parts.filter((part) => start.study.includes(part));
  const lines = [`Learn how ${start.name} is edited, and propose its rules.`, ""];
  if (start.projects.length) lines.push("Finished Resolve projects to learn from:", ...start.projects.map((source) => `- ${whereIs(source)}`), "");
  lines.push(...folders.map(([label, folder]) => `${label}: ${folder}`), ...(folders.length ? [""] : []));
  if (!start.projects.length) {
    lines.push(
      folders.length
        ? "I haven't picked Resolve projects: look in Linker-Edit and Resolve's library for finished ones yourself, and ask me which to learn from."
        : "I haven't picked anything: look in Linker-Edit and Resolve's library for finished projects yourself, and ask me which to learn from, and for folders of finished videos, raw footage or brand assets.",
      "",
    );
  }
  lines.push(
    studied.length === parts.length ? "Study all of it:" : "Study only these this time, and leave the rest of the rules as they are:",
    ...studied.map((part) => `- ${STUDY_PARTS[part]}`),
    "",
    `Take your time and go deep: I want a long, in-depth analysis, with the evidence for each finding.${
      studied.includes("cutting")
        ? " Cutting gets the most detail: how long shots are and how that changes through a video, where cuts land (on a word, a breath, a beat), jump cuts, J and L cuts, and what is left out."
        : ""
    }`,
  );
  if (start.notes) lines.push("", start.notes);
  return lines.join("\n");
}
