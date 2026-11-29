import type { ProjectKind } from "./protocol.ts";

/** The panels beside a project's chat. */
export type ProjectPanel = "preview" | "history" | "file";

interface KindRules {
  /**
   * It has a Resolve project of its own: linked to the one open on its first message, kept in an edit history, and
   * changed by its threads. A setup project only reads in Resolve, in a project it visits.
   */
  ownsResolveProject: boolean;
  /** The panels beside its chat. Without "file" it has no PROJECT.md. */
  panels: readonly ProjectPanel[];
}

/** What differs per kind of project. A new kind is a row here. */
export const PROJECT_KINDS: Record<ProjectKind, KindRules> = {
  video: { ownsResolveProject: true, panels: ["preview", "history", "file"] },
  setup: { ownsResolveProject: false, panels: [] },
};

/**
 * A project's kind as a linker-edit.json or a server gives it. Those from before kinds have only "setup": true, which
 * also decides a kind this Linker-Edit doesn't know.
 */
export function parseProjectKind(from: { kind?: unknown; setup?: unknown }): ProjectKind {
  if (typeof from.kind === "string" && Object.hasOwn(PROJECT_KINDS, from.kind)) return from.kind as ProjectKind;
  return from.setup === true ? "setup" : "video";
}
