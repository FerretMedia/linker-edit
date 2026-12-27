// Claude Code and Codex asked about themselves without a prompt, as T3 Code asks them (apps/server/src/provider/
// ClaudeProvider.ts and CodexProvider.ts; MIT, see NOTICE), so asking costs no tokens. Usage limits and the agents'
// status are read this way.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import type { Query } from "@anthropic-ai/claude-agent-sdk";

export const CLI_TIMEOUT_MS = 20_000;

/** Rejects after ms, so a CLI that never answers can't hold up what waits on it. */
function deadline(ms: number, what: string): { promise: Promise<never>; clear: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't answer in ${ms / 1000} seconds.`)), ms);
  });
  return { promise, clear: () => clearTimeout(timer) };
}

/** Starts Claude Code with a prompt that never comes, hands it to use, and stops it. */
export async function withClaude<T>(cwd: string, use: (query: Query) => Promise<T>, timeoutMs = CLI_TIMEOUT_MS): Promise<T> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const abortController = new AbortController();
  const timeout = deadline(timeoutMs, "Claude Code");
  try {
    const q = query({
      // A prompt that stays open and sends nothing, until the check is over.
      // oxlint-disable-next-line require-yield
      prompt: (async function* () {
        await new Promise((resolve) => abortController.signal.addEventListener("abort", resolve, { once: true }));
      })(),
      options: {
        cwd,
        abortController,
        persistSession: false,
        settings: { disableAllHooks: true },
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_CONNECT_IDE: "0", CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1" },
        stderr: () => {},
      },
    });
    return await Promise.race([use(q), timeout.promise]);
  } finally {
    timeout.clear();
    abortController.abort();
  }
}

/** A program's path as a terminal on this platform takes it, spaces and quotes included. */
export function quoteExecutable(file: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `"${file.replaceAll('"', '\\"')}"` : `'${file.replaceAll("'", "'\\''")}'`;
}

/** The Claude Code binary the Agent SDK runs: its package for this computer, looked up as the SDK does. */
export function claudeExecutable(): string | null {
  const resolve = createRequire(fileURLToPath(import.meta.resolve("@anthropic-ai/claude-agent-sdk"))).resolve;
  const { platform, arch } = process;
  const packages = platform === "linux" ? [`linux-${arch}`, `linux-${arch}-musl`] : [`${platform}-${arch}`];
  for (const name of packages) {
    try {
      return resolve(`@anthropic-ai/claude-agent-sdk-${name}/claude${platform === "win32" ? ".exe" : ""}`);
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** The npm launcher of the Codex CLI that @openai/codex-sdk runs. Its package holds the binary for each computer. */
function codexLauncher(): string {
  return createRequire(fileURLToPath(import.meta.resolve("@openai/codex-sdk"))).resolve("@openai/codex/bin/codex.js");
}

/** The Codex binary that launcher starts, from its package for this computer. */
export function codexExecutable(): string | null {
  try {
    const pkg = createRequire(codexLauncher()).resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
    const vendor = path.join(path.dirname(pkg), "vendor");
    for (const triple of fs.readdirSync(vendor)) {
      const file = path.join(vendor, triple, "bin", process.platform === "win32" ? "codex.exe" : "codex");
      if (fs.existsSync(file)) return file;
    }
  } catch {
    // No package for this computer.
  }
  return null;
}

/** The version of the Codex CLI that comes with Linker-Edit. */
export function codexVersion(): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(codexLauncher()), "..", "package.json"), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

export type CodexRequest = (method: string, params: unknown) => Promise<unknown>;

/** Starts `codex app-server`, initializes it over its line-delimited JSON-RPC, hands its requests to use, and stops it. */
export async function withCodexAppServer<T>(version: string, use: (request: CodexRequest) => Promise<T>, timeoutMs = CLI_TIMEOUT_MS): Promise<T> {
  // Not through the launcher: it starts codex.exe without hiding it, so Windows opens a terminal window.
  const codex = codexExecutable();
  if (!codex) throw new Error("Codex doesn't come with Linker-Edit on this computer.");
  const child = spawn(codex, ["app-server"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  const failAll = (error: Error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  child.on("error", failAll);
  // Codex ended before it read this: exit rejects what waits. Unheard, the error would end the server.
  child.stdin.on("error", () => {});
  child.on("exit", () => failAll(new Error("Codex stopped before it answered.")));
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let message: { id?: unknown; result?: unknown; error?: { message?: string } };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    const waiting = typeof message.id === "number" ? pending.get(message.id) : undefined;
    if (!waiting) return;
    pending.delete(message.id as number);
    if (message.error) waiting.reject(new Error(message.error.message ?? "Codex refused the request."));
    else waiting.resolve(message.result);
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request: CodexRequest = (method, params) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const timeout = deadline(timeoutMs, "Codex");
  try {
    const run = async () => {
      await request("initialize", { clientInfo: { name: "linker-edit", title: "Linker-Edit", version }, capabilities: { experimentalApi: true } });
      send({ method: "initialized" });
      return use(request);
    };
    return await Promise.race([run(), timeout.promise]);
  } finally {
    timeout.clear();
    child.kill();
  }
}
