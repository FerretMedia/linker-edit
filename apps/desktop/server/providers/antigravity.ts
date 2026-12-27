// Google Antigravity over its ACP (Agent Client Protocol) newline-delimited JSON-RPC 2.0 stdio transport.
// Protocol details follow T3 Code's Antigravity ACP integration (MIT, see NOTICE).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as readline from "node:readline";
import type { AgentModel, ApprovalMode, ModelChoice, ToolStatus } from "../../shared/protocol.ts";
import { linkerMcpCommand, type AgentScope } from "../agents/commands.ts";
import type { AppConfig } from "../config.ts";
import { isDeletion } from "../policy.ts";
import { EDITING_RULES, LINKER_MCP_NAME } from "../rules.ts";
import { VERSION } from "../updates.ts";
import {
  antigravitySignInCommand,
  resolveAntigravityExecutable,
  type ResolveAntigravityOptions,
  type ResolvedAntigravityBinary,
} from "./antigravity-bin.ts";
import { CLI_TIMEOUT_MS } from "./cli.ts";
import { truncate, type ProviderSession, type TurnSink } from "./types.ts";

export interface AcpProcess {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  readonly stderr?: NodeJS.ReadableStream | null;
  kill(): void;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

export type SpawnAcp = (command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv }) => AcpProcess;

export interface AntigravityProbe {
  state: "ready" | "signed_out" | "not_installed" | "error";
  version: string | null;
  account: { email?: string; plan?: string } | null;
  message?: string;
  signIn?: string;
  models?: AgentModel[];
}

class AcpRpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
  }
}

const NO_BROWSER_PREFIX = "No browser is available here";
const READ_ONLY_KINDS = new Set(["read", "search", "think"]);
const CANCEL_GRACE_MS = 2_000;
const MAX_STDERR_TAIL = 2_000;

const defaultSpawnAcp: SpawnAcp = (command, args, options) =>
  spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether an ACP `authenticate` error means Antigravity isn't signed in yet. */
function isAntigravitySignInError(error: unknown): boolean {
  if (!(error instanceof AcpRpcError)) return false;
  return error.code === -32000 || (error.code === -32603 && error.message.startsWith(NO_BROWSER_PREFIX));
}

interface AcpClientHandlers {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (method: string, params: unknown) => Promise<unknown>;
  onClose?: () => void;
}

interface AcpClient {
  readonly closed: boolean;
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
  close(): void;
}

/** Line-delimited JSON-RPC 2.0 client over an `agy acp` child process. */
function createAcpClient(child: AcpProcess, handlers: AcpClientHandlers = {}): AcpClient {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let closed = false;
  let stderrTail = "";

  const write = (payload: object) => {
    if (closed) return;
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Exit and error listeners reject any pending requests.
    }
  };

  const failAll = (error: Error) => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  const onProcessExit = () => child.kill();
  process.once("exit", onProcessExit);

  const markClosed = (reason: Error) => {
    if (closed) return;
    closed = true;
    process.off("exit", onProcessExit);
    rl.close();
    failAll(reason);
    handlers.onClose?.();
  };

  child.stdin.on("error", () => {});
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL);
  });
  child.on("error", (error) => markClosed(error));
  child.on("exit", (code) => {
    const detail = stderrTail.trim();
    markClosed(new Error(detail ? `Antigravity stopped (${code ?? "signal"}): ${detail}` : "Antigravity stopped before it answered."));
  });

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) return;
      message = parsed;
    } catch {
      return;
    }

    const hasId = Object.hasOwn(message, "id") && message.id !== undefined;
    const method = typeof message.method === "string" ? message.method : null;

    if (method && hasId) {
      const id = message.id;
      const run = handlers.onRequest
        ? handlers.onRequest(method, message.params)
        : Promise.reject(new AcpRpcError(-32601, `Unsupported client method: ${method}`));
      void run.then(
        (result) => write({ jsonrpc: "2.0", id, result }),
        (error: unknown) => {
          const code = error instanceof AcpRpcError ? error.code : -32603;
          write({ jsonrpc: "2.0", id, error: { code, message: errorText(error) } });
        },
      );
      return;
    }

    if (method) {
      handlers.onNotification?.(method, message.params);
      return;
    }

    if (typeof message.id !== "number") return;
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (isRecord(message.error)) {
      const code = typeof message.error.code === "number" ? message.error.code : -32603;
      const text = typeof message.error.message === "string" ? message.error.message : "Antigravity refused the request.";
      waiting.reject(new AcpRpcError(code, text));
    } else {
      waiting.resolve(message.result);
    }
  });

  return {
    get closed() {
      return closed;
    },
    request(method, params) {
      if (closed) return Promise.reject(new Error("Antigravity is not running."));
      return new Promise<unknown>((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        write({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify(method, params) {
      write({ jsonrpc: "2.0", method, params });
    },
    close() {
      if (closed) return;
      markClosed(new Error("Antigravity closed."));
      child.kill();
    },
  };
}

interface AcpInitializeResult {
  agentInfo?: { name?: unknown; version?: unknown };
  agentCapabilities?: {
    loadSession?: unknown;
    sessionCapabilities?: { resume?: unknown };
    session_capabilities?: { resume?: unknown };
    _meta?: { antigravity?: { systemPrompt?: { append?: unknown } } };
  };
}

const initializeParams = (version: string) => ({
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "linker-edit", title: "Linker-Edit", version },
});

function deadline(ms: number): { promise: Promise<never>; clear: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Antigravity didn't answer in ${ms / 1000} seconds.`)), ms);
    timer.unref();
  });
  return { promise, clear: () => clearTimeout(timer) };
}

const acpProbeEnv = (): NodeJS.ProcessEnv => ({
  ...process.env,
  SSH_CONNECTION: process.env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
});

/** A select option of an ACP session's configOptions, its grouped choices flattened, as T3 Code reads them. */
interface AcpSelect {
  id: string;
  currentValue?: string;
  choices: { value: string; name: string }[];
}

function acpSelect(configOptions: unknown, match: (option: Record<string, unknown>) => boolean): AcpSelect | undefined {
  const option = Array.isArray(configOptions) ? configOptions.find((each) => isRecord(each) && each.type === "select" && match(each)) : undefined;
  if (!isRecord(option) || typeof option.id !== "string") return undefined;
  const entries = (Array.isArray(option.options) ? option.options : []).flatMap((entry: unknown) =>
    isRecord(entry) && Array.isArray(entry.options) ? entry.options : [entry],
  );
  const choices = entries.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry.value === "string" && entry.value.trim()
      ? [{ value: entry.value, name: typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.value }]
      : [],
  );
  return { id: option.id, ...(typeof option.currentValue === "string" ? { currentValue: option.currentValue } : {}), choices };
}

const modelSelect = (configOptions: unknown) => acpSelect(configOptions, (option) => option.id === "model" || option.category === "model");
/** Antigravity 1.4 and later report a model's thinking as its own option, and only for the session's model. */
const thoughtSelect = (configOptions: unknown) => acpSelect(configOptions, (option) => option.category === "thought_level");
const configOptionsOf = (answer: unknown) => (isRecord(answer) && Array.isArray(answer.configOptions) ? answer.configOptions : undefined);

/**
 * Antigravity's models, from a session that is never prompted, so reading them costs nothing. A model's thought
 * levels show only while it is the session's model, so each one is picked in turn, as T3 Code does.
 */
async function antigravityModels(acp: Pick<AcpClient, "request">, cwd: string): Promise<AgentModel[]> {
  const created = await acp.request("session/new", { cwd, mcpServers: [] });
  const sessionId = isRecord(created) ? created.sessionId : undefined;
  const model = modelSelect(configOptionsOf(created));
  if (typeof sessionId !== "string" || !model) return [];
  const levels = new Map<string, AcpSelect | undefined>();
  if (model.currentValue) levels.set(model.currentValue, thoughtSelect(configOptionsOf(created)));
  for (const { value } of model.choices) {
    if (levels.has(value)) continue;
    const answer = await acp.request("session/set_config_option", { sessionId, configId: model.id, value }).catch(() => undefined);
    levels.set(value, thoughtSelect(configOptionsOf(answer)));
  }
  const seen = new Set<string>();
  return model.choices.flatMap(({ value, name }) => {
    if (seen.has(value)) return [];
    seen.add(value);
    const thought = levels.get(value);
    const efforts = thought?.choices.map((choice) => choice.value) ?? [];
    return [
      {
        id: value,
        name,
        efforts,
        ...(thought?.currentValue && efforts.includes(thought.currentValue) ? { defaultEffort: thought.currentValue } : {}),
        ...(value === model.currentValue ? { isDefault: true } : {}),
      },
    ];
  });
}

export interface VerifyAntigravityOptions {
  spawnAcp?: SpawnAcp;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Starts an Antigravity binary and runs ACP `initialize` to prove it executes on this computer without opening a
 * browser or checking sign-in. Returns the reported agent version when present.
 */
export async function verifyAntigravityBinary(
  executablePath: string,
  version: string,
  options: VerifyAntigravityOptions = {},
): Promise<string | null> {
  if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted");
  const spawnAcp = options.spawnAcp ?? defaultSpawnAcp;
  const client = createAcpClient(spawnAcp(executablePath, ["acp", "--disable-telemetry"], { env: acpProbeEnv() }));
  const timeout = deadline(options.timeoutMs ?? CLI_TIMEOUT_MS);
  const onAbort = () => client.close();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const init = (await Promise.race([
      client.request("initialize", initializeParams(version)),
      timeout.promise,
    ])) as AcpInitializeResult | undefined;
    if (options.signal?.aborted) throw options.signal.reason ?? new Error("Aborted");
    return typeof init?.agentInfo?.version === "string" ? init.agentInfo.version : null;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    timeout.clear();
    client.close();
  }
}

export interface ProbeAntigravityOptions extends ResolveAntigravityOptions {
  spawnAcp?: SpawnAcp;
  timeoutMs?: number;
}

/**
 * Checks whether Antigravity is installed and signed in without sending a prompt or opening a browser.
 * SSH_CONNECTION tells `agy` not to launch a browser when signed out, returning a sign-in error instead.
 */
export async function probeAntigravity(
  version: string,
  toolsDir: string,
  override?: string,
  options: ProbeAntigravityOptions = {},
): Promise<AntigravityProbe> {
  let binary: ResolvedAntigravityBinary | null;
  try {
    binary = resolveAntigravityExecutable(toolsDir, override, options);
  } catch (error) {
    return { state: "error", version: null, account: null, message: errorText(error) };
  }
  if (!binary) {
    return { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed on this computer." };
  }

  const signIn = antigravitySignInCommand(binary, options.platform);
  const spawnAcp = options.spawnAcp ?? defaultSpawnAcp;
  const client = createAcpClient(spawnAcp(binary.path, ["acp", "--disable-telemetry"], { env: acpProbeEnv() }));
  const timeout = deadline(options.timeoutMs ?? CLI_TIMEOUT_MS);
  let agentVersion: string | null = null;
  try {
    return await Promise.race([
      (async (): Promise<AntigravityProbe> => {
        const init = (await client.request("initialize", initializeParams(version))) as AcpInitializeResult | undefined;
        agentVersion = typeof init?.agentInfo?.version === "string" ? init.agentInfo.version : null;
        try {
          await client.request("authenticate", { methodId: "oauth-personal" });
        } catch (error) {
          if (isAntigravitySignInError(error)) {
            return { state: "signed_out", version: agentVersion, account: null, signIn, message: `Run "${signIn}" in a terminal, then check again.` };
          }
          return { state: "error", version: agentVersion, account: null, signIn, message: errorText(error) };
        }
        // Only a signed-in Antigravity lists its models; the last good list stays when it can't.
        const models = await antigravityModels(client, os.tmpdir()).catch(() => []);
        return { state: "ready", version: agentVersion, account: null, signIn, ...(models.length ? { models } : {}) };
      })(),
      timeout.promise,
    ]);
  } catch (error) {
    return { state: "error", version: agentVersion, account: null, signIn, message: errorText(error) };
  } finally {
    timeout.clear();
    client.close();
  }
}

const DIRECT_LINKER_TOOL = /^(?:Run(?:ning)?\s+)?mcp_{1,2}linker_{1,2}([A-Za-z0-9_]+)\??$/;
const PROXIED_MCP_TITLE = /^MCP Tool ([A-Za-z0-9_]+)\??$/;

function withoutToolSummary(value: unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, "toolSummary")) return value;
  const { toolSummary: _summary, ...rest } = value;
  return rest;
}

interface NormalizedToolCall {
  name: string;
  input: unknown;
  isLinkerMcp: boolean;
}

function cleanToolTitle(title: string): string {
  return title.trim().replace(/^Run(?:ning)?\s+/, "").replace(/\?$/, "").trim();
}

/**
 * Recognizes Linker MCP tools (both direct `mcp_linker_<tool>` and proxied `call_mcp_tool` calls)
 * and maps them to `mcp__linker__<tool>` so labels and edit history match Claude and Codex.
 */
function normalizeAntigravityTool(update: {
  title?: string | null;
  name?: string | null;
  kind?: string | null;
  rawInput?: unknown;
  _meta?: unknown;
}): NormalizedToolCall {
  const rawInput = update.rawInput;
  const record = isRecord(rawInput) ? rawInput : undefined;
  const meta = isRecord(update._meta) ? update._meta : undefined;
  const title = typeof update.title === "string" ? update.title.trim() : "";
  const rawName = typeof update.name === "string" ? update.name.trim() : "";

  if (record && typeof record.ServerName === "string" && typeof record.ToolName === "string" && record.ServerName && record.ToolName) {
    const server = record.ServerName.trim();
    const tool = record.ToolName.trim();
    const args = Object.hasOwn(record, "Arguments") ? withoutToolSummary(record.Arguments) : {};
    return { name: `mcp__${server}__${tool}`, input: args, isLinkerMcp: server === LINKER_MCP_NAME };
  }

  if (meta?.is_mcp_tool_call === true && record && typeof record.server === "string" && typeof record.tool === "string") {
    const server = record.server.trim();
    const tool = record.tool.trim();
    if (server && tool) {
      const args = Object.hasOwn(record, "arguments") ? withoutToolSummary(record.arguments) : withoutToolSummary(record);
      return { name: `mcp__${server}__${tool}`, input: args, isLinkerMcp: server === LINKER_MCP_NAME };
    }
  }

  // A shell command whose CommandLine happens to mention mcp_linker_* is still a shell command.
  const isShellCommand = typeof record?.CommandLine === "string";
  const direct = !isShellCommand ? (DIRECT_LINKER_TOOL.exec(rawName)?.[1] ?? DIRECT_LINKER_TOOL.exec(title)?.[1]) : undefined;
  if (direct) {
    return { name: `mcp__${LINKER_MCP_NAME}__${direct}`, input: withoutToolSummary(rawInput ?? {}), isLinkerMcp: true };
  }

  const kind = typeof update.kind === "string" ? update.kind : undefined;
  if (kind === "execute") {
    const command = record?.command ?? record?.CommandLine ?? record?.command_line ?? record?.commandLine;
    const input = typeof command === "string" && record && !Object.hasOwn(record, "command") ? { ...record, command } : (rawInput ?? {});
    return { name: "shell", input, isLinkerMcp: false };
  }
  if (kind === "edit" || kind === "delete" || kind === "move") return { name: "edit files", input: rawInput ?? {}, isLinkerMcp: false };
  if (kind === "read") return { name: "Read", input: rawInput ?? {}, isLinkerMcp: false };
  if (kind === "search") return { name: "Grep", input: rawInput ?? {}, isLinkerMcp: false };
  if (kind === "fetch") return { name: "WebFetch", input: rawInput ?? {}, isLinkerMcp: false };

  const proxiedTitle = PROXIED_MCP_TITLE.exec(title)?.[1];
  const fallbackName = proxiedTitle || cleanToolTitle(rawName || title) || kind || "tool";
  return { name: fallbackName, input: rawInput ?? {}, isLinkerMcp: false };
}

function mapToolStatus(status: unknown): ToolStatus | undefined {
  switch (status) {
    case "pending":
    case "in_progress":
      return "running";
    case "completed":
      return "done";
    case "failed":
    case "error":
      return "error";
    default:
      return undefined;
  }
}

function contentBlockText(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined;
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "resource" && isRecord(block.resource) && typeof block.resource.text === "string") return block.resource.text;
  return undefined;
}

function extractToolOutput(content: unknown, rawOutput: unknown): string | undefined {
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const entry of content) {
      if (!isRecord(entry)) continue;
      if (entry.type === "content") {
        const text = contentBlockText(entry.content);
        if (text) parts.push(text);
      } else if (entry.type === "diff" && typeof entry.path === "string") {
        parts.push(`diff: ${entry.path}`);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  if (rawOutput === undefined || rawOutput === null) return undefined;
  if (typeof rawOutput === "string") return rawOutput;
  if (isRecord(rawOutput)) {
    for (const key of ["combinedOutput", "combined_output", "output", "stdout", "text"]) {
      if (typeof rawOutput[key] === "string") return rawOutput[key];
    }
    if (typeof rawOutput.content === "string") return rawOutput.content;
    if (Array.isArray(rawOutput.content)) {
      const texts = rawOutput.content.map(contentBlockText).filter((part): part is string => Boolean(part));
      if (texts.length > 0) return texts.join("\n");
    }
    if (typeof rawOutput.error === "string") return rawOutput.error;
    if (isRecord(rawOutput.error) && typeof rawOutput.error.message === "string") return rawOutput.error.message;
  }
  return JSON.stringify(rawOutput);
}

interface PermissionOption {
  optionId?: unknown;
  kind?: unknown;
}

function selectPermissionOption(options: unknown, kinds: readonly string[]): { outcome: "selected"; optionId: string } | { outcome: "cancelled" } {
  if (Array.isArray(options)) {
    for (const kind of kinds) {
      const match = options.find((entry): entry is PermissionOption & { optionId: string } =>
        isRecord(entry) && entry.kind === kind && typeof entry.optionId === "string" && entry.optionId.length > 0,
      );
      if (match) return { outcome: "selected", optionId: match.optionId };
    }
  }
  return { outcome: "cancelled" };
}

export interface AntigravitySessionOptions extends ResolveAntigravityOptions {
  resumeId?: string;
  /** The model and effort, read before each turn; the session's own without it. */
  choice?: () => ModelChoice;
  rules?: () => string;
  scope?: AgentScope;
  spawnAcp?: SpawnAcp;
  version?: string;
  cancelTimeoutMs?: number;
}

/** How long `agy acp` and its tools wait for their thread's next turn, as in T3 Code, and how many may. */
export const IDLE_MS = 30 * 60_000;
export const MAX_IDLE = 2;

/** The processes waiting for their thread's next turn, across all threads, the oldest first. */
const idle = new Map<AcpClient, NodeJS.Timeout>();

function stopWaiting(acp: AcpClient) {
  clearTimeout(idle.get(acp));
  idle.delete(acp);
}

function startWaiting(acp: AcpClient) {
  stopWaiting(acp);
  idle.set(acp, setTimeout(() => acp.close(), IDLE_MS).unref());
  for (const oldest of idle.keys()) if (idle.size > MAX_IDLE) oldest.close();
}

interface TrackedTool {
  id: string;
  name: string;
  input: unknown;
  kind?: string;
  isLinkerMcp: boolean;
  status: ToolStatus;
  output?: string;
}

interface ActiveTurn {
  turnId: string;
  sink: TurnSink;
  signal: AbortSignal;
  assistantIndex: number;
  assistantId: string | null;
  assistantText: string;
  tools: Map<string, TrackedTool>;
}

/**
 * Keeps one `agy acp` process alive across turns of a session, restarting and resuming via `session/resume`
 * if it exits, was cancelled or waited too long. Linker's own MCP server carries every Resolve/GIMP guardrail and
 * approval; non-Linker tools follow `approvalMode()` live through `session/request_permission`.
 */
export function createAntigravitySession(
  config: AppConfig,
  approvalMode: () => ApprovalMode = () => "auto",
  options: AntigravitySessionOptions = {},
): ProviderSession {
  const spawnAcp = options.spawnAcp ?? defaultSpawnAcp;
  const rules = options.rules ?? (() => EDITING_RULES);
  const version = options.version ?? VERSION;
  const cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_GRACE_MS;

  let sessionId: string | undefined = options.resumeId;
  let client: AcpClient | null = null;
  let activeSessionId: string | undefined;
  let supportsSystemPromptAppend = false;
  let supportsResume = false;
  let activeTurn: ActiveTurn | null = null;
  let sending = false;
  // Tool calls that haven't ended. agy goes on with a background command after its turn, and it dies with the process.
  const running = new Set<string>();
  // The open session's configOptions, and what this session set in it.
  let configOptions: unknown;
  let applied: ModelChoice = {};

  /** Between turns the process waits, unless agy still works. */
  function rest() {
    if (!client) return;
    if (sending || running.size) stopWaiting(client);
    else startWaiting(client);
  }

  function handleSessionUpdate(params: unknown) {
    if (!isRecord(params)) return;
    const update = params.update;
    if (!isRecord(update) || typeof update.sessionUpdate !== "string") return;
    if (typeof update.toolCallId === "string") {
      const status = mapToolStatus(update.status) ?? (update.sessionUpdate === "tool_call" ? "running" : undefined);
      if (status === "running") running.add(update.toolCallId);
      else if (status) running.delete(update.toolCallId);
    }
    const turn = activeTurn;
    if (!turn) return rest();

    if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_message") {
      const chunk =
        contentBlockText(update.content) ??
        (Array.isArray(update.content) ? update.content.map(contentBlockText).filter(Boolean).join("") : undefined) ??
        (typeof update.text === "string" ? update.text : undefined);
      if (!chunk) return;
      if (!turn.assistantId) turn.assistantId = `${turn.turnId}:a${turn.assistantIndex++}`;
      turn.assistantText = update.sessionUpdate === "agent_message" ? chunk : `${turn.assistantText}${chunk}`;
      if (turn.assistantText.trim()) turn.sink.upsert({ id: turn.assistantId, kind: "assistant", text: turn.assistantText });
      return;
    }

    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const toolCallId = typeof update.toolCallId === "string" && update.toolCallId ? update.toolCallId : null;
      if (!toolCallId) return;
      const prev = turn.tools.get(toolCallId);
      if (!prev) {
        // Start a fresh assistant segment after each new tool call so interleaved output stays ordered.
        turn.assistantId = null;
        turn.assistantText = "";
      }

      const hasIdentity = update.title != null || update.name != null || update.kind != null || update.rawInput !== undefined;
      const normalized = hasIdentity
        ? normalizeAntigravityTool({
            title: typeof update.title === "string" ? update.title : undefined,
            name: typeof update.name === "string" ? update.name : undefined,
            kind: typeof update.kind === "string" ? update.kind : prev?.kind,
            rawInput: update.rawInput !== undefined ? update.rawInput : prev?.input,
            _meta: update._meta,
          })
        : null;
      const name = normalized && (hasIdentity || !prev) ? (prev?.isLinkerMcp && !normalized.isLinkerMcp ? prev.name : normalized.name) : (prev?.name ?? "tool");
      const isLinkerMcp = prev?.isLinkerMcp || (normalized?.isLinkerMcp ?? false);
      const rawNextInput = normalized && update.rawInput !== undefined ? normalized.input : (prev?.input ?? normalized?.input ?? {});
      const input = isLinkerMcp ? withoutToolSummary(rawNextInput) : rawNextInput;
      const kind = typeof update.kind === "string" ? update.kind : prev?.kind;
      const status = mapToolStatus(update.status) ?? prev?.status ?? "running";
      const extracted = extractToolOutput(update.content, update.rawOutput);
      const output = extracted !== undefined ? truncate(extracted) : prev?.output;
      const tracked: TrackedTool = { id: prev?.id ?? `${turn.turnId}:${toolCallId}`, name, input, kind, isLinkerMcp, status, output };
      turn.tools.set(toolCallId, tracked);

      turn.sink.upsert({
        id: tracked.id,
        kind: "tool",
        name: tracked.name,
        input: tracked.input,
        status: tracked.status,
        ...(tracked.output === undefined ? {} : { output: tracked.output }),
      });
    }
  }

  async function handlePermissionRequest(params: unknown): Promise<{ outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } }> {
    const turn = activeTurn;
    if (!turn || turn.signal.aborted || !isRecord(params)) return { outcome: { outcome: "cancelled" } };
    const optionsList = params.options;
    const rawTool = isRecord(params.toolCall) ? params.toolCall : {};
    const toolCallId = typeof rawTool.toolCallId === "string" ? rawTool.toolCallId : undefined;
    const tracked = toolCallId ? turn.tools.get(toolCallId) : undefined;
    const kind = typeof rawTool.kind === "string" ? rawTool.kind : tracked?.kind;
    const normalized = normalizeAntigravityTool({
      title: typeof rawTool.title === "string" ? rawTool.title : undefined,
      name: typeof rawTool.name === "string" ? rawTool.name : undefined,
      kind,
      rawInput: rawTool.rawInput !== undefined ? rawTool.rawInput : tracked?.input,
      _meta: rawTool._meta,
    });
    const isLinkerMcp = normalized.isLinkerMcp || (tracked?.isLinkerMcp ?? false);
    const toolName = tracked?.isLinkerMcp ? tracked.name : normalized.name;
    const toolInput = rawTool.rawInput !== undefined ? normalized.input : (tracked?.input ?? normalized.input);

    // Linker's own server enforces guardrails and asks the user in supervised mode itself. A deletion asks in
    // both modes.
    const deletes = !isLinkerMcp && isRecord(toolInput) && isDeletion(toolName, toolInput);
    if (!deletes && (isLinkerMcp || approvalMode() === "auto" || (kind && READ_ONLY_KINDS.has(kind)))) {
      return { outcome: selectPermissionOption(optionsList, ["allow_once", "allow_always"]) };
    }

    const allowed = await turn.sink.requestApproval(toolName, toolInput);
    if (turn.signal.aborted) return { outcome: { outcome: "cancelled" } };
    return {
      outcome: allowed
        ? selectPermissionOption(optionsList, ["allow_once", "allow_always"])
        : selectPermissionOption(optionsList, ["reject_once", "reject_always"]),
    };
  }

  async function ensureSession(signal: AbortSignal): Promise<{ acp: AcpClient; id: string }> {
    if (!client || client.closed) {
      const binary = resolveAntigravityExecutable(config.toolsDir, config.antigravity, options);
      if (!binary) throw new Error("Antigravity isn't installed on this computer.");

      const spawned = createAcpClient(
        spawnAcp(binary.path, ["acp", "--disable-telemetry", "--include-default-customizations=false"], {
          cwd: config.workspaceDir,
          env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        }),
        {
          onNotification: (method, params) => {
            if (method === "session/update") handleSessionUpdate(params);
          },
          onRequest: async (method, params) => {
            if (method === "session/request_permission") return handlePermissionRequest(params);
            throw new AcpRpcError(-32601, `Unsupported client method: ${method}`);
          },
          onClose: () => {
            stopWaiting(spawned);
            if (client === spawned) {
              client = null;
              activeSessionId = undefined;
            }
          },
        },
      );

      const abortStart = () => spawned.close();
      signal.addEventListener("abort", abortStart, { once: true });
      try {
        const init = (await spawned.request("initialize", initializeParams(version))) as AcpInitializeResult | undefined;
        supportsSystemPromptAppend = init?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
        supportsResume = Boolean(init?.agentCapabilities?.sessionCapabilities?.resume ?? init?.agentCapabilities?.session_capabilities?.resume);
        await spawned.request("authenticate", { methodId: "oauth-personal" });
      } catch (error) {
        spawned.close();
        if (signal.aborted) throw error;
        if (isAntigravitySignInError(error)) {
          const signIn = antigravitySignInCommand(binary, options.platform);
          throw new Error(`Antigravity isn't signed in. Run "${signIn}" in a terminal, then send again.`);
        }
        throw error;
      } finally {
        signal.removeEventListener("abort", abortStart);
      }
      client = spawned;
      activeSessionId = undefined;
    }

    if (!activeSessionId) {
      const linker = linkerMcpCommand(config, options.scope);
      const mcpServers = [
        {
          name: LINKER_MCP_NAME,
          command: linker.command,
          args: linker.args,
          env: Object.entries(linker.env).map(([name, value]) => ({ name, value })),
        },
      ];
      const rulesText = rules();
      const meta = supportsSystemPromptAppend && rulesText ? { antigravity: { systemPrompt: { append: rulesText } } } : undefined;
      const opening = client;
      const abortOpen = () => opening.close();
      signal.addEventListener("abort", abortOpen, { once: true });
      try {
        if (sessionId && supportsResume) {
          configOptions = configOptionsOf(
            await opening.request("session/resume", {
              sessionId,
              cwd: config.workspaceDir,
              mcpServers,
              ...(meta ? { _meta: meta } : {}),
            }),
          );
          activeSessionId = sessionId;
        } else {
          const created = (await opening.request("session/new", {
            cwd: config.workspaceDir,
            mcpServers,
            ...(meta ? { _meta: meta } : {}),
          })) as { sessionId?: unknown } | undefined;
          if (typeof created?.sessionId !== "string" || !created.sessionId) {
            throw new Error("Antigravity started a session without a sessionId.");
          }
          configOptions = configOptionsOf(created);
          sessionId = created.sessionId;
          activeSessionId = sessionId;
        }
        applied = {};
        running.clear();
      } finally {
        signal.removeEventListener("abort", abortOpen);
      }
    }

    return { acp: client, id: activeSessionId };
  }

  /**
   * Puts the session on the chosen model and effort before a turn. A resumed session comes back on its default, so
   * it is set again then; a model Antigravity no longer lists is still asked for, and its refusal shows.
   */
  async function applyChoice(acp: AcpClient, id: string) {
    const { model, effort } = options.choice?.() ?? {};
    const set = async (configId: string, value: string) => {
      const answer = await acp.request("session/set_config_option", { sessionId: id, configId, value });
      configOptions = configOptionsOf(answer) ?? configOptions;
    };
    if (model !== undefined && model !== (applied.model ?? modelSelect(configOptions)?.currentValue)) {
      await set(modelSelect(configOptions)?.id ?? "model", model);
      applied = { model };
    }
    const thought = thoughtSelect(configOptions);
    if (effort !== undefined && thought && effort !== (applied.effort ?? thought.currentValue)) {
      await set(thought.id, effort);
      applied = { ...applied, effort };
    }
  }

  async function runTurn(text: string, sink: TurnSink, signal: AbortSignal) {
    let acp: AcpClient;
    let id: string;
    try {
      ({ acp, id } = await ensureSession(signal));
      await applyChoice(acp, id);
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (signal.aborted) return;

    activeTurn = {
      turnId: randomUUID(),
      sink,
      signal,
      assistantIndex: 0,
      assistantId: null,
      assistantText: "",
      tools: new Map(),
    };

    let cancelTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      acp.notify("session/cancel", { sessionId: id });
      cancelTimer = setTimeout(() => acp.close(), cancelTimeoutMs);
      cancelTimer.unref();
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      const response = (await acp.request("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text }],
      })) as { stopReason?: unknown } | undefined;
      if (!signal.aborted && typeof response?.stopReason === "string" && response.stopReason !== "end_turn" && response.stopReason !== "cancelled") {
        sink.notice(`Antigravity stopped (${response.stopReason}).`, "error");
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      clearTimeout(cancelTimer);
      signal.removeEventListener("abort", onAbort);
      activeTurn = null;
    }
  }

  return {
    resumeId: () => sessionId ?? null,
    async send(text, sink, signal) {
      if (signal.aborted) return;
      sending = true;
      rest();
      try {
        await runTurn(text, sink, signal);
      } finally {
        sending = false;
        if (signal.aborted) client?.close();
        rest();
      }
    },
    close() {
      // A turn's own signal stops it, and then ends the process.
      if (!sending) client?.close();
    },
  };
}
