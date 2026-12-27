import type { Answers, ChatItem, ContextUsage, Question, ToolStatus } from "../../shared/protocol.ts";

/** Partial update for a chat item; the server merges it into the stored item by id. */
export interface ItemPatch {
  id: string;
  kind?: ChatItem["kind"];
  text?: string;
  tone?: "info" | "error";
  name?: string;
  input?: unknown;
  status?: ToolStatus;
  output?: string;
  steer?: Extract<ChatItem, { kind: "user" }>["steer"];
}

export interface TurnSink {
  upsert(patch: ItemPatch): void;
  notice(text: string, tone?: "info" | "error"): void;
  /** Resolves true when the user allows the call. */
  requestApproval(tool: string, input: unknown): Promise<boolean>;
  /** Null when the user dismissed them, or the turn ended first. */
  askQuestions(questions: Question[]): Promise<Answers | null>;
  /** Null when the size is no longer known, as after a compaction that didn't report it. */
  context(usage: ContextUsage | null): void;
  /**
   * Backs the open Resolve project up, once per turn, before the first change to it. Rejects when that
   * fails, and the change must not run then. Absent where there is no project to back up.
   */
  backup?(): Promise<void>;
  /** The agent read a message the user steered it with: the id it was steered with. */
  read(id: string): void;
}

export interface ProviderSession {
  send(text: string, sink: TurnSink, signal: AbortSignal): Promise<void>;
  /**
   * Hands the running send a message the user sent while the agent works, which changes its course; false when no
   * send is running. The send's sink hears read(id) once the agent has read it; id is a UUID. Absent where the
   * provider can't take a message mid-turn.
   */
  steer?(id: string, text: string): boolean;
  /** Summarizes the conversation so far to free context. Absent where the provider can't. */
  compact?(sink: TurnSink, signal: AbortSignal): Promise<void>;
  /** The provider's id for this conversation, to continue it after a restart; null before the first turn. */
  resumeId(): string | null;
  /** Ends what it keeps running between turns, as when its thread is archived or deleted. A later send still works. */
  close?(): void;
}

export function truncate(text: string, max = 4000): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}
