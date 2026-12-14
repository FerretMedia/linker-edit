// A stdio MCP server: JSON-RPC, one message a line on stdin and stdout, the way Claude Code, Codex and T3 Code talk to
// the servers they start. It lists its tools and calls them; the image files an answer names go to the agent as images.
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: object;
  annotations?: object;
}

/** A tool's answer: text for the agent, whether it failed, and image files on this computer for it to see. */
export interface McpReply {
  text: string;
  isError: boolean;
  images?: string[];
}

export interface McpServer {
  name: string;
  version: string;
  /** What the agent is told about the server when a session starts. */
  instructions?: string;
  tools: readonly McpTool[];
  call(name: string, input: Record<string, unknown>): Promise<McpReply>;
}

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

function imageContent(file: string) {
  const mimeType = MIME[path.extname(file).toLowerCase()];
  if (!mimeType || !fs.existsSync(file)) return [];
  return [{ type: "image", data: fs.readFileSync(file).toString("base64"), mimeType }];
}

type Message = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: Record<string, unknown> };

/** Serves the tools until input ends, which is when the agent goes away; resolves then. */
export function serveMcp(server: McpServer, input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  const send = (message: object) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  async function call(name: unknown, input: Record<string, unknown>): Promise<McpReply> {
    if (typeof name !== "string" || !server.tools.some((tool) => tool.name === name)) return { text: `Unknown tool ${String(name)}.`, isError: true };
    try {
      return await server.call(name, input);
    } catch (error) {
      return { text: error instanceof Error ? error.message : String(error), isError: true };
    }
  }

  async function handle(message: Message) {
    // Notifications, like notifications/initialized, need no answer.
    if (message.id === undefined) return;
    switch (message.method) {
      case "initialize":
        send({
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: server.name, version: server.version },
            ...(server.instructions ? { instructions: server.instructions } : {}),
          },
        });
        break;
      case "ping":
        send({ id: message.id, result: {} });
        break;
      case "tools/list":
        send({ id: message.id, result: { tools: server.tools } });
        break;
      case "tools/call": {
        const { text, isError, images = [] } = await call(message.params?.name, (message.params?.arguments as Record<string, unknown>) ?? {});
        send({ id: message.id, result: { content: [{ type: "text", text }, ...images.flatMap(imageContent)], isError } });
        break;
      }
      default:
        send({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
    }
  }

  const lines = createInterface({ input });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    try {
      void handle(JSON.parse(line) as Message);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
    }
  });
  return new Promise((resolve) => lines.once("close", resolve));
}
