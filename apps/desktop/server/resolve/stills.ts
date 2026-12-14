import * as fs from "node:fs";
import * as path from "node:path";
import type { ResolveConnection } from "@linker-edit/resolve-mcp/connection.ts";
import { readOrigins } from "./versions.ts";

/**
 * count stills spread over a video project's main timeline, as PNGs in dir, in the order they come in the video. The
 * main timeline is the one Resolve has open or, when that's an agent's new version of another, that other one.
 */
export async function mainTimelineStills(connection: ResolveConnection, projectDir: string, dir: string, count: number): Promise<{ timeline: string; files: string[] }> {
  const main = Object.fromEntries(Object.entries(readOrigins(projectDir)).map(([ai, origin]) => [ai, origin.id]));
  const taken = await connection.runScript<{ timeline: string; stills: { file: string; ok: boolean }[] }>(
    "timeline_stills",
    { count, main, size: 1920, dir: dir.replaceAll("\\", "/") },
    60,
  );
  return { timeline: taken.timeline, files: taken.stills.filter((still) => still.ok && fs.existsSync(still.file)).map((still) => path.resolve(still.file)) };
}
