import type { ApprovalMode } from "../shared/protocol.ts";
import { GRAPHIC_TOOLS } from "./gimp/tools.ts";
import { LIBRARY_IMPORT } from "./library/tools.ts";
import { findResolveTool } from "./resolve/tools.ts";
import { LINKER_ACCOUNT_MCP_NAME, LINKER_MCP_NAME, RESOLVE_MCP_NAME } from "./rules.ts";

const READ_ONLY_TOOLS = new Set([
  "Read",
  "Glob",
  "Grep",
  "LS",
  "WebSearch",
  "WebFetch",
  "TodoWrite",
  "ToolSearch",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
]);

const LINKER_PREFIX = `mcp__${LINKER_MCP_NAME}__`;
const LINKER_ACCOUNT_PREFIX = `mcp__${LINKER_ACCOUNT_MCP_NAME}__`;
const RESOLVE_PREFIX = `mcp__${RESOLVE_MCP_NAME}__`;

/** Resolve's own MCP tools that only read: its scripting API and docs, and the LUTs and DCTLs it has. */
const RESOLVE_READS = new Set([
  "get_resolve_status",
  "get_whats_new",
  "get_scripting_api",
  "search_scripting_api",
  "get_scripting_docs",
  "list_luts",
  "list_dctls",
]);

/** Resolve's own MCP tools that write files only into Resolve's LUT folder, after the user's OK. */
const RESOLVE_LOOK_WRITES = new Set(["update_dctl", "generate_lut"]);

/**
 * The escape hatch: any Python against Resolve. Scripts that break the rules are refused in every mode, and
 * scripts that delete ask in every mode; the rest run like any other change, so they ask, showing the script,
 * only in "ask" mode.
 */
export const RUN_SCRIPT = "run_script";

/**
 * Starts Resolve and leaves it at its Project Manager, and connecting while Resolve boots can leave it without
 * scripting until it's restarted. Agents get Linker-Edit's own start_resolve instead.
 */
const LAUNCH_RESOLVE = "launch_resolve";

/**
 * Resolve's own MCP tools agents never get: launching it, scripts with full system access and deleting
 * LUTs. Unknown tools from a newer Resolve land here too, until they're reviewed.
 */
export function isDeniedResolveTool(tool: string): boolean {
  return !RESOLVE_READS.has(tool) && !RESOLVE_LOOK_WRITES.has(tool) && tool !== RUN_SCRIPT;
}

/**
 * Codex has no per-call hook to check a script or back the project up first, so it gets only Resolve's
 * read tools; these are switched off for it.
 */
export const CODEX_DISABLED_RESOLVE_TOOLS = [LAUNCH_RESOLVE, "run_script", "run_script_unsafe", "update_dctl", "generate_lut", "delete_dctl", "delete_lut"];

/** For Claude's tool list: the tools of Resolve's own MCP server it never gets. */
export const CLAUDE_DISALLOWED_RESOLVE_TOOLS = [LAUNCH_RESOLVE, "run_script_unsafe", "delete_dctl", "delete_lut"].map((tool) => `${RESOLVE_PREFIX}${tool}`);

/** Resolve's own run_script, as agents see it. It changes the project, so the project is backed up first. */
export const RESOLVE_RUN_SCRIPT = `${RESOLVE_PREFIX}${RUN_SCRIPT}`;

// Reading the edit history: plain or quoted arguments only, so no chaining, substitution or redirects.
const GIT_READ = /^git[ \t]+(log|show|diff|status)([ \t]+("[^"$`\\]*"|'[^']*'|[^\s;&|<>`$()"'\\])+)*$/;

function isGitRead(command: string): boolean {
  // --output writes the result to a file.
  return GIT_READ.test(command.trim()) && !command.includes("--output");
}

/**
 * Does this tool call change the open Resolve project? True for Linker-Edit's write tools and Resolve's
 * run_script, which can do anything. These are the calls the edit history lists after a turn.
 */
export function isResolveWrite(toolName: string): boolean {
  if (toolName.startsWith(LINKER_PREFIX)) {
    const tool = toolName.slice(LINKER_PREFIX.length);
    return tool === LIBRARY_IMPORT || findResolveTool(tool)?.kind === "write";
  }
  return toolName === RESOLVE_RUN_SCRIPT;
}

/** Does this tool call change a graphic project's files? Every graphic tool but the reads. The edit history lists these too. */
export function isGraphicWrite(toolName: string): boolean {
  const tool = toolName.startsWith(LINKER_PREFIX) ? GRAPHIC_TOOLS.find((candidate) => candidate.name === toolName.slice(LINKER_PREFIX.length)) : undefined;
  return tool !== undefined && !tool.annotations.readOnlyHint;
}

/** In "ask" mode: does this tool call need the user's OK before it runs? */
export function needsApproval(toolName: string, input: Record<string, unknown>): boolean {
  if (READ_ONLY_TOOLS.has(toolName)) return false;
  // The Linker-Edit server asks for its own tools' writes and Linker's itself, for every agent alike.
  if (toolName.startsWith(LINKER_PREFIX) || toolName.startsWith(LINKER_ACCOUNT_PREFIX)) return false;
  if (toolName.startsWith(RESOLVE_PREFIX)) return !RESOLVE_READS.has(toolName.slice(RESOLVE_PREFIX.length));
  // Claude Code on Windows runs shell commands through PowerShell instead of Bash.
  const shell = toolName === "Bash" || toolName === "PowerShell";
  if (shell && typeof input.command === "string" && isGitRead(input.command)) return false;
  return true;
}

// What scripts may not do through run_script, in any mode: each thread belongs to one Resolve project,
// which only the user switches, in Linker-Edit, and projects are never deleted. With full access no one reads
// a script before it runs, so this check is what stops these mistakes. Matched as names, called or not, so
// `f = pm.LoadProject; f("x")` is refused too. Python can still build a name at run time, so getattr and code
// from strings are refused as well, which also keeps the deletion check below from being dodged. The backup is
// the real safety net: this check stops mistakes, it can't stop a script written to get around it.
const FORBIDDEN_CALLS =
  /\b(LoadProject|LoadCloudProject|CloseProject|CreateProject|CreateCloudProject|DeleteProject|DeleteFolder|ImportProject|ImportCloudProject|RestoreProject|RestoreCloudProject|ArchiveProject|SetCurrentDatabase|Quit)\b|\b(getattr|eval|exec|compile|__import__)\s*\(|__getattribute__/;

export const FORBIDDEN_SCRIPT =
  "Linker-Edit doesn't let scripts open, close, create, delete or switch Resolve projects or databases, and scripts may not use getattr, eval, exec, compile or __import__. Ask the user to switch projects in Linker-Edit's sidebar.";

// Scripts that delete media, bins, timelines, render jobs or render presets, or swap a clip's media for another
// file. They run only after the user allows them, in every mode, full access included.
const DELETING_CALLS = /\b(DeleteTimelines|DeleteFolders|DeleteClips|DeleteClipMattes|DeleteRenderJob|DeleteAllRenderJobs|DeleteRenderPreset|ReplaceClip)\b/;

// Shell commands that delete files: rm, rmdir, unlink, del, erase, rd and Remove-Item (ri), also by path as in
// /bin/rm, git clean, and -delete or --delete (find, rsync). Matched anywhere in the command, so a chained or
// piped one counts; a false match only asks once more. Claude's Bash and PowerShell, and Antigravity's shell.
const DELETES_FILES = /(?:^|[\s;&|(`'"/\\])(?:rm|rmdir|unlink|del|erase|rd|Remove-Item|ri)(?=$|[\s;&|)`'"])|\bgit\s+clean\b|\s--?delete\b/i;
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "shell"]);

export const DELETION_DECLINED = "The user declined this deletion.";

/**
 * Does this call delete something? A Resolve script that deletes or replaces media, and a shell command that
 * deletes files. These wait for the user's Allow or Deny in every mode.
 */
export function isDeletion(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName === RESOLVE_RUN_SCRIPT) return typeof input.script === "string" && DELETING_CALLS.test(input.script);
  return SHELL_TOOLS.has(toolName) && typeof input.command === "string" && DELETES_FILES.test(input.command);
}

const START_INSTEAD = "Use the linker tool start_resolve: it starts Resolve and opens this folder's project.";

export type ToolDecision = { allow: true } | { allow: false; message: string };

/**
 * What Linker-Edit refuses whatever the mode: Resolve's denied tools, and scripts that can't be checked or
 * break the rules. Null when the call may go on. Claude runs this in a PreToolUse hook too, because full
 * access (bypassPermissions) never calls canUseTool.
 */
export function refusal(toolName: string, input: Record<string, unknown>): string | null {
  if (!toolName.startsWith(RESOLVE_PREFIX)) return null;
  const tool = toolName.slice(RESOLVE_PREFIX.length);
  if (tool === LAUNCH_RESOLVE) return START_INSTEAD;
  if (isDeniedResolveTool(tool)) return `Linker-Edit doesn't let agents use ${tool}.`;
  if (tool === RUN_SCRIPT) {
    // A script that can't be checked doesn't run.
    if (typeof input.script !== "string") return "run_script needs the script as text.";
    if (FORBIDDEN_CALLS.test(input.script)) return FORBIDDEN_SCRIPT;
  }
  return null;
}

/**
 * One policy for every agent, like T3 Code's runtime modes: "auto" is full access, "ask" is supervised.
 * Denied tools and forbidden scripts are refused in both, and deletions wait for the user's OK in both;
 * in "ask" mode, other changes wait for it too.
 */
export async function decideToolCall(
  toolName: string,
  input: Record<string, unknown>,
  mode: ApprovalMode,
  ask: () => Promise<boolean>,
): Promise<ToolDecision> {
  const refused = refusal(toolName, input);
  if (refused) return { allow: false, message: refused };
  const deletes = isDeletion(toolName, input);
  if ((deletes || (mode === "ask" && needsApproval(toolName, input))) && !(await ask())) {
    return { allow: false, message: deletes ? DELETION_DECLINED : "The user declined this action." };
  }
  return { allow: true };
}
