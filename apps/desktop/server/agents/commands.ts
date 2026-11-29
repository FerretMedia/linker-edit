import * as fs from "node:fs";
import * as path from "node:path";
import type { ProjectKind } from "../../shared/protocol.ts";
import type { AppConfig } from "../config.ts";
import { VERSION } from "../updates.ts";
import { apiEnv } from "./api.ts";

const SERVER_DIR = path.join(import.meta.dirname, "..");

// In the npm package this module is bundled into dist/, next to the helper processes' own bundles.
function script(bundled: string, source: string): string {
  const file = path.join(import.meta.dirname, bundled);
  return fs.existsSync(file) ? file : path.join(SERVER_DIR, source);
}

// In the desktop app, process.execPath is the app itself, which runs scripts only with this set. Codex
// passes MCP servers just the environment it's given, so every command carries it.
const runAsNode: Record<string, string> = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};

/** The thread an agent works in, which its "linker" MCP server names in every call, and its project's kind, whose tools it lists. */
export interface AgentScope {
  thread: string;
  kind: ProjectKind;
}

/** How agents start the "linker" MCP server. Without a scope it lists a video project's tools. */
export function linkerMcpCommand(config: AppConfig, scope?: AgentScope) {
  return {
    command: process.execPath,
    args: [script("linker-mcp.js", path.join("agents", "linkerMcp.ts"))],
    env: {
      ...runAsNode,
      ...apiEnv(config.port, config.apiToken),
      LINKER_EDIT_VERSION: VERSION,
      ...(scope ? { LINKER_EDIT_THREAD: scope.thread, LINKER_EDIT_PROJECT_KIND: scope.kind } : {}),
    },
  };
}

/** How agents start the "linker_cool" MCP server: Linker's own tools, through the Linker-Edit server. */
export function linkerAccountMcpCommand(config: AppConfig, scope?: AgentScope) {
  return {
    command: process.execPath,
    args: [script("linker-account-mcp.js", path.join("agents", "linkerAccountMcp.ts"))],
    env: { ...runAsNode, ...apiEnv(config.port, config.apiToken), ...(scope ? { LINKER_EDIT_THREAD: scope.thread } : {}) },
  };
}
