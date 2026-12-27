import * as fs from "node:fs";
import type { LocalLink, ResolveDatabase, ResolveLibrary, ResolveLink } from "../shared/protocol.ts";
import { ResolveError, type ResolveConnection } from "@linker-edit/resolve-mcp/connection.ts";
import { startResolve, type StartOptions } from "./resolve/start.ts";

// The scripts are resolve-mcp's scripts/list_projects.py, open_project.py, create_project.py, export_project.py and
// relink_clips.py.

export interface OpenedProject {
  project: { name: string; id: string | null };
  database: ResolveDatabase | null;
  /** The Project Manager folders it was found in; null when that isn't known. */
  folder: string[] | null;
}

export interface ResolveProjects {
  library(): Promise<ResolveLibrary>;
  /** Starts Resolve when it isn't running, and waits until it answers. True when this started it. */
  start(signal?: AbortSignal): Promise<boolean>;
  /** Starts Resolve when it isn't running, saves the project it has open, then opens this one. */
  open(link: ResolveLink, local: LocalLink, options?: OpenOptions): Promise<OpenedProject>;
  /** Starts Resolve when it isn't running, saves the project it has open, then makes and opens a new one. */
  create(name: string): Promise<OpenedProject>;
  /** Starts Resolve when it isn't running, and exports one of its projects to a .drp, whether it's open or not. */
  exportProject(link: ResolveLink, local: LocalLink, file: string): Promise<void>;
  /** Points the open project's clips whose files aren't on this computer at the same files in dir. Answers the clips still offline. */
  relinkMedia(dir: string): Promise<{ relinked: number; offline: string[] }>;
}

export interface OpenOptions {
  /** Refuse when Resolve has another project open: for agents, which never switch projects. */
  onlyIfIdle?: boolean;
  signal?: AbortSignal;
  /**
   * Imports a .drp another device handed over in place of this computer's copy of the project, which is backed up to
   * backup first. projectId is the copy's id; Resolve gives the import a new one.
   */
  replace?: { drp: string; backup: string; projectId: string | null };
}

/** How long opening may take: a big project can take minutes to load. */
const OPEN_TIMEOUT_MS = 5 * 60_000;

export function createResolveProjects(connection: ResolveConnection, pollMs = 3000, startOptions: StartOptions = {}): ResolveProjects {
  const start = (signal?: AbortSignal) => startResolve(connection, { ...startOptions, signal });
  return {
    start,
    library: () => connection.runScript<ResolveLibrary>("list_projects", {}, 60),
    async open(link, local, { onlyIfIdle = false, signal, replace } = {}) {
      await start(signal);
      try {
        return await connection.runScript<OpenedProject>(
          "open_project",
          {
            kind: link.kind,
            name: link.name,
            projectId: link.projectId,
            database: local.database ?? null,
            folder: local.folder ?? null,
            onlyIfIdle,
            replace: replace ?? null,
          },
          60,
        );
      } catch (error) {
        // Scripts stop after 60 seconds, but Resolve goes on opening: wait for the project to show up.
        if (!(error instanceof ResolveError && (error.kind === "timeout" || error.kind === "unavailable"))) throw error;
        return waitForProject(connection, link, pollMs, signal);
      }
    },
    async exportProject(link, local, file) {
      await start();
      await connection.runScript("export_project", { name: link.name, projectId: link.projectId, database: local.database ?? null, folder: local.folder ?? [], file }, 60);
    },
    async relinkMedia(dir) {
      const { clips } = await connection.runScript<{ clips: { id: string; name: string; file_path?: string }[] }>("tool_list_media", { limit: 1_000_000 }, 60);
      const missing = clips.filter((clip) => clip.file_path && !fs.existsSync(clip.file_path));
      if (missing.length === 0) return { relinked: 0, offline: [] };
      const { paths } = await connection.runScript<{ paths: Record<string, string> }>("relink_clips", { ids: missing.map((clip) => clip.id), folder: dir }, 60);
      const offline = missing.filter((clip) => !paths[clip.id] || !fs.existsSync(paths[clip.id]!)).map((clip) => clip.name);
      return { relinked: missing.length - offline.length, offline };
    },
    async create(name) {
      await start();
      try {
        return await connection.runScript<OpenedProject>("create_project", { name }, 60);
      } catch (error) {
        // As in open: saving the open project first can take Resolve longer than a script may run.
        if (!(error instanceof ResolveError && (error.kind === "timeout" || error.kind === "unavailable"))) throw error;
        return waitForProject(connection, { kind: "local", name, projectId: null }, pollMs);
      }
    },
  };
}

async function waitForProject(connection: ResolveConnection, link: ResolveLink, pollMs: number, signal?: AbortSignal): Promise<OpenedProject> {
  const deadline = Date.now() + OPEN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("Stopped while waiting for Resolve.");
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await connection
      .runScript<{ project: string | null; projectId: string | null; database: ResolveDatabase | null }>("status", {}, 10)
      .catch(() => null);
    if (status?.project && (link.projectId ? status.projectId === link.projectId : status.project === link.name)) {
      return { project: { name: status.project, id: status.projectId }, database: status.database, folder: null };
    }
  }
  throw new Error(`Resolve didn't open "${link.name}" within 5 minutes. Is a dialog open in Resolve?`);
}
