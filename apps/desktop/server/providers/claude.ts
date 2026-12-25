import { randomUUID, type UUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import type { EffortLevel, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalMode, ModelChoice, Question } from "../../shared/protocol.ts";
import type { AppConfig } from "../config.ts";
import { CLAUDE_DISALLOWED_RESOLVE_TOOLS, decideToolCall, DELETION_DECLINED, isDeletion, refusal, RESOLVE_RUN_SCRIPT } from "../policy.ts";
import { EDITING_RULES, LINKER_ACCOUNT_MCP_NAME, LINKER_MCP_NAME, RESOLVE_MCP_NAME } from "../rules.ts";
import { PROJECT_KINDS } from "../../shared/project-kind.ts";
import { linkerAccountMcpCommand, linkerMcpCommand, type AgentScope } from "../agents/commands.ts";
import { shortenToolOutput } from "@linker-edit/resolve-mcp/shorten.ts";
import { endAhead, startAhead, takeAhead, type ClaudeAhead, type ClaudeStart, type StartClaude } from "./claudeAhead.ts";
import { truncate, type ProviderSession, type TurnSink } from "./types.ts";

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: { type?: string; text?: string }) => (part.type === "text" ? part.text : `[${part.type}]`))
      .join("\n");
  }
  return JSON.stringify(content);
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** AskUserQuestion's input as Linker-Edit shows it; null when it can't. */
function parseQuestions(input: Record<string, unknown>): Question[] | null {
  if (!Array.isArray(input.questions) || input.questions.length === 0) return null;
  const questions = input.questions.map((raw: Record<string, unknown> | null): Question | null => {
    const question = text(raw?.question);
    const options = raw?.options;
    if (question === null || !Array.isArray(options)) return null;
    return {
      question,
      header: text(raw?.header) ?? "",
      options: options.flatMap((option: Record<string, unknown> | null) => {
        const label = text(option?.label);
        const preview = text(option?.preview);
        return label === null ? [] : [{ label, description: text(option?.description) ?? "", ...(preview === null ? {} : { preview }) }];
      }),
      multiSelect: raw?.multiSelect === true,
    };
  });
  return questions.every((question) => question !== null) ? questions : null;
}

/** The slice of the Agent SDK's query() a session uses; replays and tests stand in for it. */
export type RunQuery = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;

/** The Agent SDK's query(), loaded with the first turn: loading the SDK was a third of the server's start. */
const query: RunQuery = (params) => ({
  async *[Symbol.asyncIterator]() {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    yield* sdk.query(params);
  },
});

const startup: StartClaude = async (options) => (await import("@anthropic-ai/claude-agent-sdk")).startup({ options });

/**
 * A turn's messages to Claude: the prompt, then each one the user sends while Claude works, which Claude reads after
 * its current step. It ends once results have taken them all; one sent just as a turn ends runs as a turn of its own.
 */
function turnInput(prompt: string) {
  const sent: SDKUserMessage[] = [];
  const untaken = new Set<string>();
  // Pushed messages Claude hasn't said it read.
  const unread = new Set<string>();
  let closed = false;
  let wake = () => {};
  const add = (uuid: UUID, content: string, priority?: "next") => {
    untaken.add(uuid);
    sent.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid, priority });
    wake();
  };
  const close = () => {
    closed = true;
    wake();
  };
  /** The pushed messages among uuids that weren't read before. */
  const read = (uuids: string[]) => uuids.filter((uuid) => unread.delete(uuid));
  add(randomUUID(), prompt);
  return {
    /** All of them from the first, for each process that is asked to run the turn. */
    messages: async function* () {
      for (let next = 0; !closed; ) {
        if (next < sent.length) yield sent[next++]!;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
    /** False once the input has ended. */
    push(uuid: string, content: string): boolean {
      if (closed) return false;
      unread.add(uuid);
      add(uuid as UUID, content, "next");
      return true;
    },
    read,
    /** An older Claude Code doesn't list what a result took: then it took everything. */
    taken(uuids: string[] | undefined) {
      const took = uuids ?? [...untaken];
      for (const uuid of took) untaken.delete(uuid);
      if (untaken.size === 0) close();
      return read(took);
    },
    close,
  };
}

export interface ClaudeSessionOptions {
  runQuery?: RunQuery;
  /** Starts Claude Code ahead of the next turn. A stand-in runQuery starts nothing ahead without one of its own. */
  startClaude?: StartClaude;
  /** A session id from an earlier run, to continue that conversation. */
  resumeId?: string;
  now?: () => number;
  /** The agent's rules for the project, read when each turn starts; Linker-Edit's editing rules without it. */
  rules?: () => string;
  /** The thread and its project's kind; a video project's tools without it. */
  scope?: AgentScope;
  /** The model and effort, read when each turn starts; Claude Code's own without it. */
  choice?: () => ModelChoice;
}

export const CONTEXT_OVERFLOW_NOTICE =
  "The chat no longer fits in Claude's context. Compact it from the context meter, or start a new chat.";

type MessageUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number } | null;
};

/** How long the cache this request wrote lives; undefined when it wrote none, as when fully served from cache. */
function cacheTtlMs(usage: MessageUsage): number | undefined {
  if ((usage.cache_creation?.ephemeral_1h_input_tokens ?? 0) > 0) return 60 * 60_000;
  if ((usage.cache_creation?.ephemeral_5m_input_tokens ?? 0) > 0) return 5 * 60_000;
  return undefined;
}

// Claude Code refuses bypassPermissions as root; supervised permissions still work there.
const RUNS_AS_ROOT = process.platform !== "win32" && process.getuid?.() === 0;

/**
 * Like T3 Code: full access is bypassPermissions, supervised is "default" with canUseTool asking. The mode
 * is read when a turn starts; Linker-Edit's own Resolve tools follow a switch straight away.
 */
function claudePermissionMode(mode: ApprovalMode): "bypassPermissions" | "default" {
  return mode === "auto" && !RUNS_AS_ROOT ? "bypassPermissions" : "default";
}

const NO_TURN = "No turn is running.";

const userClaudeFiles = () => `${(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude")).replaceAll("\\", "/")}/**`;

export function createClaudeSession(
  config: AppConfig,
  approvalMode: () => ApprovalMode,
  { runQuery = query, startClaude = runQuery === query ? startup : undefined, resumeId, now = Date.now, rules = () => EDITING_RULES, scope, choice = () => ({}) }: ClaudeSessionOptions = {},
): ProviderSession {
  const inResolve = PROJECT_KINDS[scope?.kind ?? "video"].worksIn === "resolve";
  let sessionId = resumeId;
  let maxTokens: number | null = null;
  let usedTokens: number | null = null;
  let model: string | undefined;
  // A read served fully from cache still refreshes it for the TTL it was written with.
  let ttlMs: number | undefined;
  // The running send's input, which takes the user's messages until its turn is over.
  let steering: ReturnType<typeof turnInput> | null = null;
  // Claude Code, started for the next turn when the last one ended.
  let ahead: ClaudeAhead | null = null;

  function reportContext(sink: TurnSink, cacheExpiresAt: string | null) {
    if (usedTokens !== null) sink.context({ usedTokens, maxTokens, cacheExpiresAt });
  }

  function handle(message: SDKMessage, sink: TurnSink) {
    if ("session_id" in message && typeof message.session_id === "string") sessionId = message.session_id;

    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          for (const server of message.mcp_servers) {
            if ((server.name === RESOLVE_MCP_NAME || server.name === LINKER_MCP_NAME) && server.status !== "connected") {
              sink.notice(`MCP server "${server.name}" is ${server.status}.`, "error");
            }
          }
        } else if (message.subtype === "compact_boundary") {
          sink.notice(`Compacted the chat to save context. It was ${message.compact_metadata.pre_tokens.toLocaleString("en-US")} tokens.`);
          // post_tokens leaves out the system prompt and tools, so the size is unknown until the next request.
          usedTokens = null;
          ttlMs = undefined;
          sink.context(null);
        }
        break;
      case "assistant":
        // The first reply after a message the user sent mid-turn lists it.
        for (const id of steering?.read(message.user_message_uuids ?? []) ?? []) sink.read(id);
        // Subagents have their own context; only the main conversation's fills this one.
        if (message.parent_tool_use_id === null) {
          model = message.message.model;
          const usage = message.message.usage as MessageUsage;
          usedTokens =
            usage.input_tokens +
            (usage.cache_creation_input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0) +
            usage.output_tokens;
          ttlMs = cacheTtlMs(usage) ?? ttlMs;
          reportContext(sink, ttlMs === undefined ? null : new Date(now() + ttlMs).toISOString());
        }
        message.message.content.forEach((block, index) => {
          if (block.type === "text" && block.text.trim()) {
            sink.upsert({ id: `${message.uuid}:${index}`, kind: "assistant", text: block.text });
          } else if (block.type === "tool_use") {
            sink.upsert({ id: block.id, kind: "tool", name: block.name, input: block.input, status: "running" });
          }
        });
        break;
      case "user":
        if (Array.isArray(message.message.content)) {
          for (const block of message.message.content) {
            if (block.type === "tool_result") {
              sink.upsert({
                id: block.tool_use_id,
                status: block.is_error ? "error" : "done",
                output: truncate(toolResultText(block.content)),
              });
            }
          }
        }
        break;
      case "result": {
        for (const id of steering?.taken(message.user_message_uuids) ?? []) sink.read(id);
        // modelUsage also lists models that only ran subagents or the compaction itself.
        const window = model === undefined ? undefined : message.modelUsage?.[model]?.contextWindow;
        if (window) {
          maxTokens = window;
          reportContext(sink, ttlMs === undefined ? null : new Date(now() + ttlMs).toISOString());
        }
        if (message.subtype !== "success") {
          sink.notice(`Claude stopped (${message.subtype}).`, "error");
        } else if (message.is_error && /prompt is too long|context window/i.test(message.result)) {
          sink.notice(CONTEXT_OVERFLOW_NOTICE, "error");
        }
        break;
      }
    }
  }

  /** What Claude Code runs with when it starts now. */
  function claudeStart(): ClaudeStart {
    const turn: ClaudeStart["turn"] = { sink: null };
    // Resuming on another model or effort keeps the conversation.
    const { model: chosen, effort } = choice();
    // For the whole turn, even when the user switches modes during it.
    const permissionMode = claudePermissionMode(approvalMode());
    // Tool uses whose deletion the user allowed in the hook, so canUseTool doesn't ask again.
    const allowedDeletions = new Set<string>();
    return {
      turn,
      options: {
        cwd: config.workspaceDir,
        resume: sessionId,
        ...(chosen === undefined ? {} : { model: chosen }),
        ...(effort === undefined ? {} : { effort: effort as EffortLevel }),
        abortController: new AbortController(),
        systemPrompt: { type: "preset", preset: "claude_code", append: rules() },
        mcpServers: {
          // Resolve's own server, for its scripting docs and, after the user's OK, run_script.
          ...(config.resolveMcp.command && inResolve ? { [RESOLVE_MCP_NAME]: { type: "stdio" as const, command: config.resolveMcp.command, args: [] } } : {}),
          // Loaded up front, so a chat doesn't start with a tool search before it can touch Resolve.
          [LINKER_MCP_NAME]: { type: "stdio", ...linkerMcpCommand(config, scope), alwaysLoad: true },
          // Linker's own tools, which wait behind tool search; without a Linker sign-in it lists none.
          [LINKER_ACCOUNT_MCP_NAME]: { type: "stdio", ...linkerAccountMcpCommand(config, scope) },
        },
        strictMcpConfig: true,
        // Not settingSources: [], which would also drop settings that can hold the user's sign-in.
        skills: [],
        settings: {
          claudeMdExcludes: [userClaudeFiles()],
          ...(config.autoCompactWindow === undefined ? {} : { autoCompactWindow: config.autoCompactWindow }),
        },
        // With skills off, Workflow's description grows by thousands of tokens.
        disallowedTools: [...CLAUDE_DISALLOWED_RESOLVE_TOOLS, "Workflow"],
        hooks: {
          // Runs in every permission mode, bypassPermissions included: refuses what the policy refuses, asks
          // before a deletion, and backs the project up before a script changes it. Claude Code calls canUseTool
          // only for calls it would prompt for, which bypassPermissions and the user's own allow rules skip.
          PreToolUse: [
            {
              matcher: `mcp__${RESOLVE_MCP_NAME}__.*|Bash|PowerShell`,
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== "PreToolUse") return {};
                  const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
                  const { sink } = turn;
                  let reason = sink ? refusal(input.tool_name, toolInput) : NO_TURN;
                  if (sink && !reason && isDeletion(input.tool_name, toolInput)) {
                    if (await sink.requestApproval(input.tool_name, toolInput)) allowedDeletions.add(input.tool_use_id);
                    else reason = DELETION_DECLINED;
                  }
                  if (!reason && input.tool_name === RESOLVE_RUN_SCRIPT && sink?.backup) {
                    reason = await sink.backup().then(
                      () => null,
                      (error: unknown) => (error instanceof Error ? error.message : String(error)),
                    );
                  }
                  return reason
                    ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }
                    : {};
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: `mcp__${RESOLVE_MCP_NAME}__.*`,
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== "PostToolUse") return {};
                  const shortened = shortenToolOutput(input.tool_response);
                  return shortened === undefined
                    ? {}
                    : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: shortened } };
                },
              ],
            },
          ],
        },
        permissionMode,
        allowDangerouslySkipPermissions: permissionMode === "bypassPermissions",
        // Asked in supervised mode, and under bypass only for what Claude Code still forwards, as T3 Code does.
        canUseTool: async (toolName, input, { toolUseID }) => {
          const { sink } = turn;
          if (!sink) return { behavior: "deny", message: NO_TURN };
          if (allowedDeletions.delete(toolUseID)) return { behavior: "allow", updatedInput: input };
          // Claude's questions wait for the user's answers in both modes: asking is never an approval.
          if (toolName === "AskUserQuestion") {
            const questions = parseQuestions(input);
            const answers = questions && (await sink.askQuestions(questions));
            if (answers) return { behavior: "allow", updatedInput: { ...input, answers } };
            return { behavior: "deny", message: questions ? "The user dismissed the questions without answering." : "Linker-Edit couldn't show these questions." };
          }
          const decision = await decideToolCall(toolName, input, approvalMode(), () => sink.requestApproval(toolName, input));
          return decision.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: decision.message };
        },
      },
    };
  }

  type Prompt = Parameters<RunQuery>[0]["prompt"];

  /** The turn's messages, from the process started ahead for it when there is one. */
  async function* messagesOf(prompt: () => Prompt, now: ClaudeStart, early: ClaudeAhead | null) {
    if (early) {
      let heard = false;
      try {
        for await (const message of (await early.process).query(prompt())) {
          heard = true;
          yield message;
        }
      } catch (error) {
        if (heard) throw error;
      }
      if (heard) return;
      // It died while it waited, before any of the turn happened.
    }
    yield* runQuery({ prompt: prompt(), options: now.options });
  }

  async function run(prompt: () => Prompt, sink: TurnSink, signal: AbortSignal) {
    const now = claudeStart();
    const early = ahead && takeAhead(ahead, now);
    ahead = null;
    const starts = early ? [early.start, now] : [now];
    for (const { turn } of starts) turn.sink = sink;
    // A compaction and the turn after it share one signal, so each send takes its listener off again.
    const stop = () => {
      for (const { options } of starts) options.abortController.abort();
    };
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      for await (const message of messagesOf(prompt, now, early)) handle(message, sink);
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (startClaude && !signal.aborted) ahead = startAhead(claudeStart(), startClaude);
  }

  async function send(text: string, sink: TurnSink, signal: AbortSignal) {
    const turn = turnInput(text);
    steering = turn;
    try {
      await run(turn.messages, sink, signal);
    } finally {
      // Ended on Stop too, so the SDK closes Claude Code's input instead of waiting for more.
      turn.close();
      steering = null;
    }
  }

  return {
    send,
    steer: (id, text) => steering?.push(id, text) ?? false,
    // The SDK runs slash commands sent as the prompt; there is nothing to compact before the first turn. Messages the
    // user sends meanwhile wait for the turn's own prompt.
    compact: async (sink, signal) => {
      if (sessionId) await run(() => "/compact", sink, signal);
    },
    resumeId: () => sessionId ?? null,
    close() {
      if (ahead) endAhead(ahead);
    },
  };
}
