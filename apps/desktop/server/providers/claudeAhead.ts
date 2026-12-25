import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnSink } from "./types.ts";

/** What one Claude Code process runs with. It takes one turn; its hooks and approvals go to that turn's sink. */
export interface ClaudeStart {
  options: Options & { abortController: AbortController };
  turn: { sink: TurnSink | null };
}

/** The slice of the Agent SDK's startup() used here; tests stand in for it. */
export type StartClaude = (options: Options) => Promise<{ query(prompt: string | AsyncIterable<SDKUserMessage>): AsyncIterable<SDKMessage> }>;

export interface ClaudeAhead {
  start: ClaudeStart;
  process: ReturnType<StartClaude>;
  timer: NodeJS.Timeout;
}

/** Each holds about 240 MB beside Resolve, and a turn without one only starts half a second later. */
export const AHEAD_MS = 5 * 60_000;
export const MAX_AHEAD = 2;

/** The processes waiting for their thread's next turn, across all threads, the oldest first. */
const waiting = new Set<ClaudeAhead>();

/** Starts Claude Code before the turn it is for, which then doesn't wait for that. */
export function startAhead(start: ClaudeStart, startClaude: StartClaude): ClaudeAhead {
  const process = startClaude(start.options);
  // The turn that takes it hears why it didn't start.
  process.catch(() => {});
  const ahead: ClaudeAhead = { start, process, timer: setTimeout(() => endAhead(ahead), AHEAD_MS).unref() };
  waiting.add(ahead);
  for (const oldest of waiting) if (waiting.size > MAX_AHEAD) endAhead(oldest);
  return ahead;
}

/** Takes it for a turn that would start Claude Code with `now`; null when it has ended or was started with anything else. */
export function takeAhead(ahead: ClaudeAhead, now: ClaudeStart): ClaudeAhead | null {
  if (!waiting.has(ahead)) return null;
  // JSON leaves the callbacks out, which are the same for every start.
  if (JSON.stringify(ahead.start.options) !== JSON.stringify(now.options)) {
    endAhead(ahead);
    return null;
  }
  clearTimeout(ahead.timer);
  waiting.delete(ahead);
  return ahead;
}

export function endAhead(ahead: ClaudeAhead) {
  if (!waiting.delete(ahead)) return;
  clearTimeout(ahead.timer);
  // The SDK closes Claude Code's input, so it ends its MCP servers, and kills it when it doesn't end in time.
  ahead.start.options.abortController.abort();
}

/** Ends them all, as when what Claude Code reads only when it starts has changed. */
export function endAllAhead() {
  for (const ahead of waiting) endAhead(ahead);
}
