// resolve-mcp: Linker-Edit's DaVinci Resolve tools as an MCP server of their own, for Claude Code, Codex, T3 Code or any
// agent. They work on the project open in the user's Resolve Studio, through the MCP server it comes with, and in one
// folder: the one named after it or else the one it starts in. The project is backed up there before the first change.
import * as fs from "node:fs";
import * as path from "node:path";
import { serveMcp } from "@linker-edit/gimp-mcp/mcp.ts";
import { backupProject } from "./backups.ts";
import { createResolveConnection, ResolveError, type ResolveConnection } from "./connection.ts";
import { findResolveMcp } from "./locate.ts";
import { runResolveTool } from "./run.ts";
import { APP_TOOLS, RESOLVE_TOOLS } from "./tools.ts";

// One folder up from src/ and dist/ alike. A release writes its version there, outside the bundle.
const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
const dir = path.resolve(process.argv[2] ?? ".");

// Linker-Edit's own: they work with which project Resolve has open, or need its edit history, study or transcription.
const LEFT_OUT = new Set([...APP_TOOLS, "restore_timeline", "study_timeline", "add_captions"]);
const TOOLS = RESOLVE_TOOLS.filter((tool) => !LEFT_OUT.has(tool.name));

const INSTRUCTIONS = `These tools edit the project open in DaVinci Resolve Studio: its timelines, clips, media pool, titles, Fusion animation, color and renders. They work in ${dir}: exports/ has the files export_timeline writes, renders/ the renders, frames/ the frames view_frames shows you, and backups/ the copy of the project made before the first change.

1. Read before you change: resolve_context, list_timelines, then get_timeline, narrowed on long timelines.
2. Check what you built with view_frames before you report back. A few frames per call: each image costs context.

Some descriptions name what comes with Linker-Edit and isn't here: its transcribe tool, its skills such as fusion-animation, its edit history, and making a timeline the main one. Resolve's own MCP tools, such as get_scripting_docs and list_luts, aren't here either.`;

const MISSING_RESOLVE =
  "resolve-mcp drives DaVinci Resolve through the MCP server that comes with DaVinci Resolve Studio 21.1.2 and newer, and can't find it on this computer. Install or update DaVinci Resolve Studio, then start your agent again.";

function connect(): ResolveConnection {
  // For tests: the stand-in Resolve, with the project in the state file LINKER_EDIT_FAKE_RESOLVE names. It is in src/,
  // from this file and from the bundle in dist/ alike.
  if (process.env.LINKER_EDIT_FAKE_RESOLVE) {
    return createResolveConnection({ command: process.execPath, args: [path.join(import.meta.dirname, "..", "src", "fixtures", "fakeResolveMcp.mjs")] });
  }
  const command = findResolveMcp();
  if (command) return createResolveConnection({ command });
  // What needs no Resolve still works: find_silences, view_frames of a file, save_design.
  const missing = () => Promise.reject(new ResolveError("unavailable", MISSING_RESOLVE));
  return { command: null, callTool: missing, runScript: missing, close() {} };
}

const connection = connect();
process.on("exit", () => connection.close());
// The exit handler stops Resolve's MCP server, and a signal skips it unless it exits.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));

let backup: Promise<string> | null = null;

async function backUpFirst(): Promise<string | null> {
  if (backup) {
    await backup;
    return null;
  }
  backup = backupProject(connection, dir);
  try {
    return path.join(dir, await backup);
  } catch (error) {
    backup = null;
    throw error;
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

await serveMcp({
  name: "resolve",
  version,
  instructions: INSTRUCTIONS,
  tools: TOOLS.map(({ name, description, inputSchema, kind }) => ({
    name,
    description,
    inputSchema,
    annotations: { readOnlyHint: kind === "read", destructiveHint: kind === "write" },
  })),
  async call(name, input) {
    let backedUp: string | null = null;
    if (TOOLS.find((tool) => tool.name === name)!.kind === "write") {
      try {
        backedUp = await backUpFirst();
      } catch (error) {
        return { text: `resolve-mcp backs the Resolve project up before the first change and couldn't, so nothing changed: ${message(error)}`, isError: true };
      }
    }
    const note = backedUp ? `\n\nBacked up the Resolve project to ${backedUp} before this change.` : "";
    try {
      const { text, images } = await runResolveTool(connection, name, input, { dir, framesRoot: path.join(dir, "frames") });
      return { text: text + note, isError: false, images };
    } catch (error) {
      return { text: message(error) + note, isError: true };
    }
  },
});
process.exit(0);
