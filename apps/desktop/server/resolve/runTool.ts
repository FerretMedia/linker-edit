// The agents' Resolve tools as the app runs them: resolve-mcp's, with the ffmpeg Linker-Edit ships, plus the two that
// need Linker-Edit's own edit history and study. A new timeline that is a version of another is remembered, so the
// user can make it the main one.
import { ResolveError, type ResolveConnection } from "@linker-edit/resolve-mcp/connection.ts";
import { NODE_TOOLS as RUN_TOOLS, runResolveTool as run, type Handler, type ToolContext, type ToolResult } from "@linker-edit/resolve-mcp/run.ts";
import { readSavedTimeline } from "../history/history.ts";
import { analyzeTimeline } from "../study/timeline.ts";
import { findFfmpeg } from "../transcribe/tools.ts";
import { recordOrigin, type TimelineRef } from "./versions.ts";

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

const HANDLERS: Record<string, Handler> = {
  // Reads the timeline as get_timeline does, with every clip's details, and works the numbers out here.
  async study_timeline(connection, input) {
    return analyzeTimeline(await connection.runScript("tool_get_timeline", { timeline: input.timeline, properties: true }, 60));
  },

  async restore_timeline(connection, input, context) {
    const commit = text(input.commit);
    const ref = text(input.timeline);
    if (!commit || !ref) throw new Error("Pass the save's commit and the timeline's id or exact name in that save.");
    const saved = await readSavedTimeline(context.dir, commit.trim(), ref);
    if (!saved) {
      throw new Error(`The save ${commit} has no timeline "${ref}". git log -- resolve lists the saves, and git show --stat <commit> their timelines.`);
    }
    const { metadata, cuts, audio, markers } = saved.timeline;

    // The saved timeline, if it's still there: the restored one is a new version of it.
    const existing = await connection.runScript<{ id: string }[]>("tool_list_timelines", {}, 30);
    const original = existing.some((timeline) => timeline.id === metadata.id) ? metadata.id : null;
    const created = await connection.runScript<{ id: string; name: string; replaces?: TimelineRef }>(
      "tool_create_timeline",
      {
        name: `${metadata.name} (restored ${commit.trim().slice(0, 7)})`,
        width: metadata.width,
        height: metadata.height,
        frame_rate: metadata.frame_rate,
        start_timecode: metadata.start_timecode,
        ...(original ? { replaces: original } : {}),
      },
      30,
    );
    if (created.replaces) recordOrigin(context.dir, created.id, created.replaces);

    const rows = [...cuts.map((clip) => ({ clip, type: "video" as const })), ...audio.map((clip) => ({ clip, type: "audio" as const }))];
    const placeable = rows.filter(({ clip }) => clip.media);
    const leftOut = rows.filter(({ clip }) => !clip.media).map(({ clip, type }) => `${clip.name} (${type} track ${clip.track}, a title or generator)`);
    type Added = { id: string; type: string | null; track: number | null; start: number | null };
    const added: Added[] = [];
    const gone = new Set<string>();
    /** Why Resolve refused a clip's whole script, by clip. */
    const refusals = new Map<object, string>();
    const key = (type: string | null, track: number | null, start: number | null) => `${type}:${track}:${start}`;
    // A few hundred clips per script, so a long timeline stays inside Resolve's 60 seconds.
    for (let at = 0; at < placeable.length; at += 200) {
      const chunk = placeable.slice(at, at + 200);
      try {
        const result = await connection.runScript<{ added: Added[]; missing: string[] }>(
          "tool_add_clips",
          {
            timeline: created.id,
            clips: chunk.map(({ clip, type }) => ({
              media: clip.media,
              source_start: clip.source_start,
              source_end: clip.source_end,
              start: clip.start,
              track: clip.track,
              type,
            })),
            skip_missing: true,
          },
          60,
        );
        added.push(...result.added);
        for (const media of result.missing) gone.add(media);
      } catch (error) {
        if (!(error instanceof ResolveError && error.kind === "refused")) throw error;
        for (const { clip } of chunk) refusals.set(clip, error.message);
      }
    }
    const placed = new Map(added.map((item) => [key(item.type, item.track, item.start), item.id]));
    const missing = placeable
      .filter(({ clip, type }) => !placed.has(key(type, clip.track, clip.start)))
      .map(({ clip, type }) => {
        const why = refusals.get(clip) ?? (gone.has(clip.media!) ? "its media isn't in the media pool any more" : "Resolve didn't put it there");
        return `${clip.name} (${type} track ${clip.track} at frame ${clip.start}: ${why})`;
      });

    // Clip properties and disabled clips, one call per distinct set of values.
    const groups = new Map<string, { properties: Record<string, unknown>; enabled?: boolean; ids: string[] }>();
    for (const { clip, type } of placeable) {
      const id = placed.get(key(type, clip.track, clip.start));
      if (!id || (!clip.properties && clip.enabled !== false)) continue;
      const change = { properties: clip.properties ?? {}, ...(clip.enabled === false ? { enabled: false } : {}) };
      const group = groups.get(JSON.stringify(change)) ?? { ...change, ids: [] };
      group.ids.push(id);
      groups.set(JSON.stringify(change), group);
    }
    const refused: string[] = [];
    for (const { ids, ...change } of groups.values()) {
      const result = await connection.runScript<{ refused?: string[] }>("tool_set_clip_properties", { timeline: created.id, item_ids: ids, ...change }, 30);
      refused.push(...(result.refused ?? []));
    }
    if (markers.length) await connection.runScript("tool_add_markers", { timeline: created.id, markers }, 30);

    return {
      timeline: created.name,
      id: created.id,
      replaces: original,
      clips: { saved: rows.length, placed: added.length },
      properties_set: [...groups.values()].reduce((sum, group) => sum + group.ids.length, 0),
      markers: markers.length,
      ...(leftOut.length || missing.length ? { left_out: [...leftOut, ...missing] } : {}),
      ...(refused.length ? { refused_properties: refused } : {}),
      note: "Color grades, effects, titles and generators aren't in the edit history, so they aren't restored. Read the timeline back with get_timeline.",
    };
  },
};

/** Tools whose work starts in Node rather than in a tool_<name>.py script of their own. */
export const NODE_TOOLS = new Set([...RUN_TOOLS, ...Object.keys(HANDLERS)]);

/** Runs one of Linker-Edit's Resolve tools. Its result is compact JSON, shortened when long. */
export function runResolveTool(connection: ResolveConnection, name: string, input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
  return run(connection, name, input, { ffmpeg: findFfmpeg, ...context, newVersion: (id, of) => recordOrigin(context.dir, id, of) }, HANDLERS);
}
