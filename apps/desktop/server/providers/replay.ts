import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createInterface } from "node:readline";
import { FIGMA_TOOLS } from "@linker-edit/figma-mcp/tools.ts";
import { isGraphicTool } from "@linker-edit/gimp-mcp/tools.ts";
import { LINKER_MCP_NAME } from "../rules.ts";
import type { RunQuery } from "./claude.ts";

// Slow enough to watch a turn stream in the UI, fast enough for the e2e test.
const STEP_MS = 150;

const LINKER_PREFIX = `mcp__${LINKER_MCP_NAME}__`;

const runsLive = (tool: string) => isGraphicTool(tool) || FIGMA_TOOLS.some((candidate) => candidate.name === tool);

export function readFixture(file: string): SDKMessage[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as SDKMessage);
}

/**
 * Stands in for the Agent SDK's query(): replays a recorded Claude turn (one SDK message per JSONL
 * line) and asks canUseTool for each tool call, like the real SDK. A denied call replays as an error.
 * Graphic tool calls run for real, through the session's "linker" MCP server, so a replayed graphic turn
 * renders in GIMP or Figma (or their stand-ins). Nothing else does: a replay never reaches Resolve.
 */
export function replayQuery(fixtureFile: string, stepMs = STEP_MS): RunQuery {
  let run = 0;
  return ({ options }) => {
    run += 1;
    return replay(readFixture(fixtureFile), options, stepMs, run);
  };
}

type McpContent = { type: string; [key: string]: unknown };

/** The session's "linker" MCP server, started as the SDK starts it, once the first graphic call needs it. */
function linkerServer(options: Options) {
  const config = options.mcpServers?.[LINKER_MCP_NAME];
  if (!config || !("command" in config)) return null;
  let child: ReturnType<typeof spawn> | null = null;
  const answers = new Map<number, (result: { content: McpContent[]; isError?: boolean }) => void>();
  let nextId = 1;
  return {
    call(name: string, args: unknown): Promise<{ content: McpContent[]; isError?: boolean }> {
      if (!child) {
        child = spawn(config.command, config.args ?? [], { env: { ...process.env, ...config.env }, stdio: ["pipe", "pipe", "inherit"] });
        createInterface({ input: child.stdout! }).on("line", (line) => {
          const message = JSON.parse(line) as { id: number; result: { content: McpContent[]; isError?: boolean } };
          answers.get(message.id)?.(message.result);
          answers.delete(message.id);
        });
      }
      const id = nextId++;
      return new Promise((resolve) => {
        answers.set(id, resolve);
        child!.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
      });
    },
    close: () => child?.kill(),
  };
}

async function* replay(messages: SDKMessage[], options: Options, stepMs: number, run: number) {
  const signal = options.abortController?.signal ?? new AbortController().signal;
  const denied = new Map<string, string>();
  const live = new Map<string, { content: McpContent[]; isError?: boolean }>();
  const linker = linkerServer(options);
  // Recorded ids repeat on every replay, and the app merges chat items by id.
  const rid = (id: string) => `${id}~${run}`;

  try {
    for (const message of messages) {
      await abortable(new Promise((resolve) => setTimeout(resolve, stepMs)), signal);

      if (message.type === "assistant") {
        const content = message.message.content.map((block) =>
          block.type === "tool_use" ? { ...block, id: rid(block.id) } : block,
        );
        yield { ...message, uuid: rid(message.uuid), message: { ...message.message, content } } as SDKMessage;
        for (const block of content) {
          if (block.type !== "tool_use" || !options.canUseTool) continue;
          const input = block.input as Record<string, unknown>;
          const decision = await abortable(options.canUseTool(block.name, input, { signal, toolUseID: block.id, requestId: block.id }), signal);
          if (decision?.behavior === "deny") denied.set(block.id, decision.message);
          else if (linker && block.name.startsWith(LINKER_PREFIX) && runsLive(block.name.slice(LINKER_PREFIX.length))) {
            live.set(block.id, await abortable(linker.call(block.name.slice(LINKER_PREFIX.length), input), signal));
          }
        }
      } else if (message.type === "user" && Array.isArray(message.message.content)) {
        const content = message.message.content.map((block) => {
          if (block.type !== "tool_result") return block;
          const id = rid(block.tool_use_id);
          const denial = denied.get(id);
          const result = live.get(id);
          if (denial !== undefined) return { ...block, tool_use_id: id, is_error: true, content: denial };
          return result ? { ...block, tool_use_id: id, is_error: result.isError === true, content: result.content } : { ...block, tool_use_id: id };
        });
        yield { ...message, message: { ...message.message, content } } as SDKMessage;
      } else {
        yield message;
      }
    }
  } finally {
    linker?.close();
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Replay aborted"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      reject,
    );
  });
}
