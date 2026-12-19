// An agent's new version of a timeline only becomes the main one when the user says so, keeping the old one.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ResolveConnection } from "@linker-edit/resolve-mcp/connection.ts";
import { STATE_DIR } from "../projects/store.ts";

const pad = (n: number) => String(n).padStart(2, "0");
// Without ":", like the backups' file names.
const nameStamp = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`;

export interface TimelineRef {
  id: string;
  name: string;
}

/** For each new version, by id: the main timeline it's a new version of. */
type Origins = Record<string, TimelineRef>;

const originsFile = (dir: string) => path.join(dir, STATE_DIR, "timeline-origins.json");

export function readOrigins(dir: string): Origins {
  try {
    return JSON.parse(fs.readFileSync(originsFile(dir), "utf8")) as Origins;
  } catch {
    return {};
  }
}

function writeOrigins(dir: string, origins: Origins) {
  fs.mkdirSync(path.dirname(originsFile(dir)), { recursive: true });
  fs.writeFileSync(originsFile(dir), `${JSON.stringify(origins, null, 2)}\n`);
}

/** Remembers what a new timeline is a version of. A version of a version replaces what that one would have. */
export function recordOrigin(dir: string, aiId: string, source: TimelineRef) {
  const origins = readOrigins(dir);
  const main = origins[source.id] ?? source;
  writeOrigins(dir, { ...origins, [aiId]: { id: main.id, name: main.name } });
}

export interface Applied {
  main: TimelineRef;
  previous: TimelineRef;
  /** The new version's name before it took the main one's. */
  was: string;
}

/**
 * Makes an approved new version the main one: the main one is renamed "<name> (before AI <date>)" and the
 * new version takes its name. The user starts this; back the project up first.
 */
export async function applyTimeline(connection: ResolveConnection, dir: string, aiId: string, now = new Date()): Promise<Applied> {
  const origins = readOrigins(dir);
  const main = origins[aiId];
  if (!main) throw new Error("Linker-Edit doesn't know which timeline this one is a new version of.");
  const applied = await connection.runScript<Applied>("apply_timeline", { timeline: aiId, main: main.id, stamp: nameStamp(now) }, 30);
  // Other versions of the same timeline now replace the new main one.
  const next: Origins = {};
  for (const [id, origin] of Object.entries(origins)) {
    if (id === aiId) continue;
    next[id] = origin.id === main.id ? { id: aiId, name: applied.main.name } : origin;
  }
  writeOrigins(dir, next);
  return applied;
}
