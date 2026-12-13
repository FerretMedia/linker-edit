import type { ComputerRole, ProjectKind } from "./protocol.ts";

/** The panels beside a project's chat. */
export type ProjectPanel = "preview" | "history" | "file" | "graphic";

export type WorksIn = "resolve" | "gimp" | "figma";

/** The program by the name the UI and the edit history give it. */
export const PROGRAM_NAME: Record<WorksIn, string> = { resolve: "Resolve", gimp: "GIMP", figma: "Figma" };

interface KindRules {
  /**
   * It has a Resolve project of its own: linked when the project is added, in a folder made for it, kept in an edit
   * history, and changed by its threads. A setup project only reads in Resolve, in a project it visits.
   */
  ownsResolveProject: boolean;
  /**
   * The program its agent works in, whose tools it gets. Resolve does one thing at a time, so a turn in it takes it
   * app-wide; GIMP's calls queue, and each Figma file has its own plugin, so a turn in either runs beside the others.
   * A chat works in none.
   */
  worksIn: WorksIn | null;
  /**
   * The panels beside its chat. Without "file" it has no PROJECT.md. With "history" it keeps an edit history of what it
   * works on: the Resolve project's timelines, or the graphics.
   */
  panels: readonly ProjectPanel[];
  /** The kinds of skill it lists: a skill's front matter may say which kind of project it is for. */
  skills: readonly ProjectKind[];
  /** What a computer has to be for to show projects of this kind and work on them; null shows them on every computer. */
  role: ComputerRole | null;
}

/** What differs per kind of project. A new kind is a row here. */
export const PROJECT_KINDS: Record<ProjectKind, KindRules> = {
  video: { ownsResolveProject: true, worksIn: "resolve", panels: ["preview", "history", "file"], skills: ["video"], role: "video" },
  setup: { ownsResolveProject: false, worksIn: "resolve", panels: [], skills: ["setup"], role: "video" },
  graphic: { ownsResolveProject: false, worksIn: "gimp", panels: ["graphic", "history"], skills: ["graphic"], role: "graphics" },
  design: { ownsResolveProject: false, worksIn: "figma", panels: ["graphic"], skills: ["design", "graphic"], role: "graphics" },
  chat: { ownsResolveProject: false, worksIn: null, panels: [], skills: [], role: null },
};

/** Whether a computer with these roles shows projects of the kind and works on them. */
export function showsKind(kind: ProjectKind, roles: readonly ComputerRole[]): boolean {
  const { role } = PROJECT_KINDS[kind];
  return role === null || roles.includes(role);
}

/**
 * A project's kind as a linker-edit.json or a server gives it. Those from before kinds have only "setup": true, which
 * also decides a kind this Linker-Edit doesn't know.
 */
export function parseProjectKind(from: { kind?: unknown; setup?: unknown }): ProjectKind {
  if (typeof from.kind === "string" && Object.hasOwn(PROJECT_KINDS, from.kind)) return from.kind as ProjectKind;
  return from.setup === true ? "setup" : "video";
}
