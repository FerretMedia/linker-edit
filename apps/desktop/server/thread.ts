import { randomUUID } from "node:crypto";
import type {
  Answers,
  ApprovalMode,
  ApprovalRequest,
  ChatItem,
  ContextUsage,
  FollowUp,
  ModelChoice,
  Provider,
  QuestionRequest,
  QueuedMessage,
  ThreadSidebarState,
  ThreadSummary,
} from "../shared/protocol.ts";
import { handoffSummary, withHandoff } from "./handoff.ts";
import { isDeletion } from "./policy.ts";
import { withHistoryContext, writeAction, type AgentTurn, type History } from "./history/history.ts";
import { threadTitle, type StoredThread } from "./projects/store.ts";
import { AGENTS } from "./providers/agents.ts";
import type { ItemPatch, ProviderSession, TurnSink } from "./providers/types.ts";

/** What a thread needs from the app around it. */
export interface ThreadHost {
  approvalMode(): ApprovalMode;
  /** choice is the thread's model and effort, read when each turn starts. */
  createSession(provider: Provider, choice: () => ModelChoice, resumeId?: string): ProviderSession;
  /** The project's edit history; undefined when saving is off. */
  history(): History | undefined;
  /** Takes Resolve for a turn; false while another turn, a render or an open has it. */
  claim(): boolean;
  release(): void;
  /** Rechecks Resolve before a turn, opening this thread's project when it can ask: why this thread can't run against it now, or a notice when it can. */
  check(ask: ((tool: string, input: unknown) => Promise<boolean>) | null): Promise<{ refusal: string } | { notice: string | null }>;
  /** Why the agent can't change anything in Resolve now; null when it can. Asked before every change. */
  changeRefusal(): Promise<string | null>;
  /** Back to the thread's own project when the turn visited another; a problem to show, or null. */
  endTurn(): Promise<string | null>;
  /** The history can read what it saves now: a Resolve project needs Resolve connected. */
  historyReady(): boolean;
  /** Other people may change the project too, as in a Blackmagic Cloud collaboration. */
  shared(): boolean;
  /** A save landed in the project's history. */
  saved(): Promise<void>;
  /** Backs the open Resolve project up: where to, or null when backups are off, as in tests. */
  backup(): Promise<string | null>;
  /** Anything in the thread's meta or summary changed. */
  changed(): void;
  item(item: ChatItem): void;
  /** The message didn't go to the agent; the client puts it back, unless it is empty. */
  refused(text: string, reason: string): void;
  /** Null items keep the chat its file has. False when it couldn't be saved. */
  persist(thread: StoredThread): boolean;
  /** The thread's chat, from its file. Throws when that can't be read. */
  readItems(): ChatItem[];
  refreshResolve(): void;
}

export const DEFAULT_TITLE = "New thread";

/** Hears where a sent message went: null once it is in the chat or the queue, or why it was refused. */
type Placed = (refusal: string | null) => void;

export type Thread = ReturnType<typeof createThread>;

/** Out of Settled and Snoozed. */
function unparked(sidebar: Omit<ThreadSidebarState, "createdAt">, now: string): Partial<ThreadSidebarState> {
  return {
    snoozedUntil: null,
    snoozedAt: null,
    ...(sidebar.settledAt ? { settledAt: null, unsettledAt: now } : {}),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ms = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * When a quiet thread settles by itself, as T3 Code's auto-settle does (ThreadSettlementService): its last activity,
 * once that's more than `days` ago. Null when it stays: a turn running or an approval or question waiting, pinned, snoozed,
 * archived or settled already. Taking it out of Settled counts as activity.
 */
function autoSettleAt(thread: ThreadSummary, nowMs: number, days: number | null): string | null {
  if (days === null || thread.archived || thread.settledAt || thread.pinnedAt || thread.busy || thread.waiting) return null;
  const wake = ms(thread.snoozedUntil);
  if (wake > nowMs) return null;
  const activity = Math.max(ms(thread.createdAt), ms(thread.lastSentAt), ms(thread.turnEndedAt), ms(thread.unsettledAt), wake);
  return activity < nowMs - days * DAY_MS ? new Date(activity).toISOString() : null;
}

/** A turn a restart cut off never reads what still waited. */
const leftUnread = (items: ChatItem[]): ChatItem[] =>
  items.map((item) => (item.kind === "user" && item.steer === "waiting" ? { ...item, steer: "unread" } : item));

/** One conversation with an agent: its chat, its provider session and its turn. */
export function createThread(saved: StoredThread, host: ThreadHost) {
  const id = saved.id;
  let title = saved.title;
  let provider: Provider = saved.provider;
  let choice: ModelChoice = { model: saved.model, effort: saved.effort };
  // The chat, null while only its file has it: read with chat(), let go with letGo().
  let held: ChatItem[] | null = saved.items && leftUnread(saved.items);
  // The file misses some of the held chat, so letting it go would lose that.
  let unsaved = held !== null;
  let context: ContextUsage | null = saved.context;
  const createdAt = saved.createdAt;
  let updatedAt = saved.updatedAt;
  let archivedAt = saved.archivedAt;
  // Where the sidebar shows it: pinned, settled, snoozed, unread. See ThreadSidebarState.
  let sidebar: Omit<ThreadSidebarState, "createdAt"> = {
    pinnedAt: saved.pinnedAt ?? null,
    settledAt: saved.settledAt ?? null,
    unsettledAt: saved.unsettledAt ?? null,
    snoozedUntil: saved.snoozedUntil ?? null,
    snoozedAt: saved.snoozedAt ?? null,
    lastReadAt: saved.lastReadAt ?? null,
    lastSentAt: saved.lastSentAt ?? null,
    turnEndedAt: saved.turnEndedAt ?? null,
  };
  let turn: AbortController | null = null;
  // Where the running turn is: "starting" until its message is in the chat, "prompted" while the agent works on it.
  let phase: "starting" | "started" | "prompted" = "starting";
  // Messages sent during the turn that the agent couldn't take yet, by their chat item's id: its prompt gets them, or
  // the next turn. One sent while the turn starts hears whether it got into the chat; dropped by Stop, it goes where the
  // turn's message goes, unread.
  let waiting: { id: string; text: string; placed?: Placed; dropped?: boolean }[] = [];
  // What the user asked in the running turn, messages sent during it included, for the edit history.
  let asked: string[] = [];
  // Messages for the turns after this one, one each, the next first.
  const queue: QueuedMessage[] = [...(saved.queue ?? [])];
  // The running turn's sink, for approvals asked outside the provider session, as by the Resolve guard.
  let activeSink: TurnSink | null = null;
  let saveUserChanges: (() => Promise<void>) | null = null;
  // Set once the thread is deleted, so a turn that is still winding down can't write into it.
  let disposed = false;
  const approvals = new Map<string, { request: ApprovalRequest; settle: (allow: boolean) => void }>();
  const questions = new Map<string, { request: QuestionRequest; settle: (answers: Answers | null) => void }>();
  const chosen = () => choice;
  let session = host.createSession(provider, chosen, saved.resumeId ?? undefined);
  // Until a turn of it succeeds: the provider may have dropped the conversation since.
  let resumed = saved.resumeId != null;

  /** The chat, held in memory from here on. Throws when its file can't be read. */
  function chat(): ChatItem[] {
    return (held ??= leftUnread(host.readItems()));
  }

  /** Why the chat can't be read from its file; null when it can. */
  function chatProblem(): string | null {
    try {
      chat();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  const empty = () => held?.length === 0;

  function record(): StoredThread {
    return { id, title, provider, ...choice, resumeId: session.resumeId(), items: held, context, queue, createdAt, updatedAt, archivedAt, ...sidebar };
  }

  // An empty thread is kept in memory only, so unused new threads don't pile up across restarts.
  function save() {
    if (!disposed && !empty() && host.persist(record())) unsaved = false;
  }

  function upsert(patch: ItemPatch) {
    const items = chat();
    unsaved = true;
    const index = items.findIndex((item) => item.id === patch.id);
    const merged = { ...(index === -1 ? {} : items[index]), ...patch } as ChatItem;
    if (index === -1) items.push(merged);
    else items[index] = merged;
    if (merged.kind === "user" && title === DEFAULT_TITLE) title = threadTitle(items);
    host.item(merged);
  }

  /** The agent read a message sent while it worked. */
  function read(id: string) {
    const item = chat().find((candidate) => candidate.id === id);
    if (item?.kind === "user" && item.steer === "waiting") upsert({ id, steer: "read" });
  }

  /** Messages sent while the agent worked that it won't read stay in the chat, unread; next starts the next turn. */
  function unwait(next: string[] = []) {
    for (const item of chat()) {
      if (item.kind === "user" && item.steer === "waiting" && !next.includes(item.id)) upsert({ id: item.id, steer: "unread" });
    }
  }

  /** Settles the waiting approvals, or only those that `only` picks. */
  function settleAllApprovals(allow: boolean, only: (request: ApprovalRequest) => boolean = () => true) {
    for (const [requestId, entry] of approvals) {
      if (!only(entry.request)) continue;
      approvals.delete(requestId);
      entry.settle(allow);
    }
  }

  /** Denies the waiting approvals and dismisses the waiting questions, as when the turn ends. */
  function settleAll() {
    settleAllApprovals(false);
    for (const [requestId, entry] of questions) {
      questions.delete(requestId);
      entry.settle(null);
    }
  }

  /** A new session knows nothing yet: it gets the edit history, and a summary of the chat when one is going. */
  async function primeNewSession(text: string, earlier: ChatItem[]): Promise<string> {
    const prompt = withHandoff(handoffSummary(earlier), text);
    const history = host.history();
    if (!history) return prompt;
    return withHistoryContext(await history.recentContext().catch(() => ""), prompt);
  }

  /**
   * A null text only compacts the chat. begin runs once nothing else can refuse the turn; what it returns refuses it.
   * steered: the messages sent during the turn before that make up the text, which are in the chat already. queued:
   * the queued message the text is, which goes back to the front of the queue when the turn is refused. placed hears
   * whether the text got into the chat.
   */
  async function runTurn(
    text: string | null,
    {
      compactFirst = false,
      begin = null,
      steered = [],
      queued,
      id: messageId = queued?.id ?? randomUUID(),
      placed,
    }: { compactFirst?: boolean; begin?: (() => string | null) | null; steered?: string[]; queued?: QueuedMessage; id?: string; placed?: Placed } = {},
  ) {
    if (turn || disposed) {
      placed?.("This thread was deleted.");
      return;
    }
    if (text === null && !(session.compact && session.resumeId())) return;
    // A refused text goes back to the composer, unless it is in the queue or the chat already.
    const back = text !== null && !begin && !queued && !steered.length ? text : "";
    const unreadable = chatProblem();
    // Resolve does one thing at a time: a render switches timelines and pages while it runs.
    if (unreadable !== null || !host.claim()) {
      const busy = unreadable ?? "Resolve is busy with another thread's turn or a render. Send again when it's done.";
      if (queued) queue.unshift(queued);
      if (unreadable === null) unwait();
      if (text !== null) host.refused(back, busy);
      placed?.(busy);
      return;
    }
    const controller = new AbortController();
    turn = controller;
    phase = "starting";
    host.changed();

    const ask = (tool: string, input: unknown) => {
      if (disposed || controller.signal.aborted) return Promise.resolve(false);
      return new Promise<boolean>((settle) => {
        const requestId = randomUUID();
        const deletes = typeof input === "object" && input !== null && isDeletion(tool, input as Record<string, unknown>);
        approvals.set(requestId, { request: { id: requestId, tool, input, ...(deletes ? { deletes } : {}) }, settle });
        host.changed();
      });
    };

    const checked = await host.check(text === null ? null : ask).catch((error: unknown) => ({ refusal: error instanceof Error ? error.message : String(error) }));
    const refusal = "refusal" in checked ? checked.refusal : (begin?.() ?? null);
    if ("refusal" in checked || refusal !== null) {
      turn = null;
      host.release();
      if (queued) {
        queue.unshift(queued);
        save();
      }
      host.changed();
      const later = waiting.splice(0);
      const returned = [back, ...later.map((message) => message.text)].filter(Boolean).join("\n\n");
      unwait();
      if (text !== null || returned) host.refused(returned, refusal ?? "");
      placed?.(refusal ?? "");
      for (const message of later) message.placed?.(refusal ?? "");
      return;
    }

    const turnProvider = provider;
    const turnSession = session;
    const live = () => !disposed;
    const earlier = [...chat()];
    updatedAt = new Date().toISOString();
    // Writing in a settled or snoozed thread brings it back, as in T3 Code.
    if (text !== null) sidebar = { ...sidebar, ...unparked(sidebar, updatedAt), lastSentAt: updatedAt };
    if (text !== null && !steered.length) upsert({ id: messageId, kind: "user", text });
    // Sent while it started.
    for (const later of waiting) {
      upsert({ id: later.id, kind: "user", text: later.text, steer: later.dropped ? "unread" : "waiting" });
      later.placed?.(null);
    }
    waiting = waiting.filter((later) => !later.dropped);
    placed?.(null);
    asked = text === null ? [] : [text];
    phase = "started";
    if (checked.notice) upsert({ id: randomUUID(), kind: "notice", text: checked.notice, tone: "info" });
    host.changed();
    // Saved now too, so a crash or a closed app mid-turn doesn't lose the message.
    save();
    let produced = false;
    let failed = false;

    // Kept outside the chat items, so a turn's changes are still saved if its thread is deleted.
    const tools = new Map<string, { name?: string; input?: unknown }>();
    let reply = "";
    // One backup per turn, before its first change; a failed one is tried again before the next change.
    let backedUp: Promise<void> | null = null;
    let savedUserChanges = false;
    // A turn that started without Resolve saves the user's own changes now, before the agent's.
    const saveFirst = async () => {
      if (!savedUserChanges) await saveUserChanges?.();
    };

    const sink: TurnSink = {
      upsert: (patch) => {
        produced = true;
        if (patch.kind === "tool" || tools.has(patch.id)) {
          const tool = tools.get(patch.id) ?? {};
          tools.set(patch.id, { name: patch.name ?? tool.name, input: patch.input ?? tool.input });
        }
        if (patch.kind === "assistant" && patch.text) reply = patch.text;
        if (live()) upsert(patch);
      },
      notice: (noticeText, tone = "info") => {
        if (live()) upsert({ id: randomUUID(), kind: "notice", text: noticeText, tone });
      },
      requestApproval: ask,
      read: (readId) => {
        if (live()) read(readId);
      },
      askQuestions: (requested) => {
        if (disposed || controller.signal.aborted) return Promise.resolve(null);
        return new Promise((settle) => {
          const requestId = randomUUID();
          questions.set(requestId, { request: { id: requestId, questions: requested }, settle });
          host.changed();
        });
      },
      backup: async () => {
        // Before every change, not only the backed up first one: which project is open can change in between.
        const refusal = await host.changeRefusal();
        if (refusal) throw new Error(refusal);
        backedUp ??= saveFirst().then(() => host.backup()).then(
          (file) => {
            if (file) sink.notice(`Backed up the Resolve project to ${file} before changing it.`);
          },
          (error: unknown) => {
            backedUp = null;
            throw new Error(
              `Linker-Edit backs the Resolve project up before every change and couldn't this time, so nothing was changed: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        );
        await backedUp;
      },
      context: (usage) => {
        if (live() && session === turnSession) {
          context = usage;
          host.changed();
        }
      },
    };

    activeSink = sink;

    async function saveHistory(agentTurn?: AgentTurn) {
      try {
        const saved = await host.history()!.record(agentTurn);
        if (saved) {
          await host.saved();
          const who = agentTurn
            ? "Saved to edit history"
            : host.shared()
              ? "Saved changes made in Resolve outside Linker-Edit to edit history"
              : "Saved your own changes to edit history";
          sink.notice(`${who} (${saved.commit})${saved.changes.length ? `: ${saved.changes.join("; ")}` : "."}`);
        }
      } catch (error) {
        sink.notice(`Couldn't save edit history: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    }

    const { signal } = controller;
    const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
    /** The prompt goes with the messages sent since the turn started; from then on the agent takes them as it works. */
    async function prompt(to: ProviderSession, primed: string) {
      const sent = waiting.splice(0);
      asked.push(...sent.map((message) => message.text));
      phase = "prompted";
      for (const sentId of [...steered, ...sent.map((message) => message.id)]) read(sentId);
      try {
        await to.send([primed, ...sent.map((message) => message.text)].join("\n\n"), sink, signal);
      } finally {
        phase = "started";
      }
    }
    try {
      if (text === null) {
        await turnSession.compact!(sink, signal);
      } else {
        saveUserChanges = async () => {
          if (!host.history() || !host.historyReady()) return;
          savedUserChanges = true;
          await saveHistory();
        };
        await saveUserChanges();
        if (compactFirst && turnSession.compact && turnSession.resumeId() && !signal.aborted) {
          // A failed compaction shouldn't cost the user their message.
          await turnSession.compact(sink, signal).catch((error: unknown) => {
            if (!signal.aborted) sink.notice(`Couldn't compact the chat: ${message(error)}`, "error");
          });
        }
        const primed = turnSession.resumeId() ? text : await primeNewSession(text, earlier);
        try {
          if (!signal.aborted) await prompt(turnSession, primed);
        } catch (error) {
          if (!resumed || produced || signal.aborted || !live() || session !== turnSession) throw error;
          turnSession.close?.();
          session = host.createSession(provider, chosen);
          resumed = false;
          sink.notice(`Couldn't continue the earlier conversation (${message(error)}), so a new one started with a summary of this chat.`);
          await prompt(session, await primeNewSession(asked.join("\n\n"), earlier));
        }
        if (session === turnSession) resumed = false;
      }
    } catch (error) {
      if (!signal.aborted) {
        sink.notice(message(error), "error");
        failed = true;
      }
    } finally {
      activeSink = null;
      saveUserChanges = null;
      // Stopped for a message sent meanwhile, the chat says so already.
      if (controller.signal.aborted && waiting.length === 0) sink.notice("Stopped.");
      for (const item of chat()) {
        if (item.kind === "tool" && item.status === "running") sink.upsert({ id: item.id, status: "error" });
      }
      settleAll();
      const stuck = await host.endTurn();
      if (stuck) sink.notice(stuck, "error");
      const actions = [...tools.values()].flatMap(({ name, input }) => writeAction(name, input) ?? []);
      // With no change let through and no Resolve to read, there is nothing to save, and asking a hung one takes over a minute.
      if (host.history() && text !== null && actions.length && (backedUp || host.historyReady())) {
        await saveHistory({ provider: turnProvider, prompt: asked.join("\n\n"), actions, summary: reply, thread: id });
      }
      turn = null;
      updatedAt = new Date().toISOString();
      sidebar = { ...sidebar, turnEndedAt: updatedAt };
      host.release();
      // Messages sent as it ended start the next turn now, so the thread doesn't show idle in between.
      const next = waiting.splice(0);
      if (live()) unwait(next.map((message) => message.id));
      if (next.length) void runTurn(next.map((message) => message.text).join("\n\n"), { steered: next.map((message) => message.id) });
      // Then the queue, as in T3 Code, while the thread is still in use. After an error it waits for the user, rather
      // than fail once per message.
      else if (queue.length && live() && archivedAt === null && !failed) {
        const first = queue.shift()!;
        void runTurn(first.text, { queued: first });
      }
      host.changed();
      save();
      host.refreshResolve();
    }
  }

  /** A message sent while a turn runs shows where it was said, and changes the turn's course. */
  function steer(message: QueuedMessage, placed?: Placed) {
    const { text } = message;
    if (phase === "starting") {
      waiting.push({ ...message, placed });
      return;
    }
    sidebar = { ...sidebar, lastSentAt: new Date().toISOString() };
    // An agent that can't take it mid-turn stops, and starts again with it.
    if (!session.steer && phase === "prompted" && !turn!.signal.aborted) {
      upsert({ id: randomUUID(), kind: "notice", text: "Cut off by a steer", tone: "info" });
      turn!.abort();
      settleAll();
    }
    upsert({ ...message, kind: "user", steer: "waiting" });
    // A stopping agent never reads it: it starts the next turn.
    if (!turn!.signal.aborted && session.steer?.(message.id, text)) asked.push(text);
    else waiting.push(message);
    host.changed();
    save();
    placed?.(null);
  }

  /** Takes a queued message off the queue; undefined when it isn't on it. */
  function unqueue(queuedId: string): QueuedMessage | undefined {
    const index = queue.findIndex((message) => message.id === queuedId);
    return index === -1 ? undefined : queue.splice(index, 1)[0];
  }

  /** Stops the turn, and the messages it hasn't read. The queue stays, and its next message starts after. */
  function stop() {
    waiting = phase === "starting" ? waiting.map((message) => ({ ...message, dropped: true })) : [];
    turn?.abort();
    settleAll();
  }

  /**
   * From the next message. The same agent goes on with its conversation on the new model or effort; another agent
   * gets a summary of the chat.
   */
  function select(next: Provider, nextChoice: ModelChoice) {
    if (next === provider) {
      if (nextChoice.model === choice.model && nextChoice.effort === choice.effort) return;
      choice = nextChoice;
      host.changed();
      save();
      return;
    }
    const unreadable = chatProblem();
    if (unreadable !== null) return host.refused("", unreadable);
    stop();
    session.close?.();
    provider = next;
    choice = nextChoice;
    session = host.createSession(provider, chosen);
    resumed = false;
    context = null;
    if (chat().some((item) => item.kind === "user")) {
      upsert({
        id: randomUUID(),
        kind: "notice",
        text: `Switched to ${AGENTS[next].label}. It gets a summary of this chat with your next message.`,
        tone: "info",
      });
    }
    host.changed();
    save();
  }

  return {
    id,
    /** Reads the chat from its file when it isn't in memory, and throws when it can't; see chatProblem. */
    get items() {
      return chat();
    },
    chatProblem,
    /** Lets the chat go from memory, unless a turn runs or its file misses some of it. */
    letGo() {
      if (turn === null && !unsaved) held = null;
    },
    get provider() {
      return provider;
    },
    get choice(): ModelChoice {
      return choice;
    },
    get context() {
      return context;
    },
    get queue(): QueuedMessage[] {
      return queue;
    },
    get busy() {
      return turn !== null;
    },
    /** Aborts when the running turn is stopped; null between turns. */
    get signal(): AbortSignal | null {
      return turn?.signal ?? null;
    },
    get archived() {
      return archivedAt !== null;
    },
    get updatedAt() {
      return updatedAt;
    },
    get title() {
      return title;
    },
    get empty() {
      return empty();
    },
    approvals: () => [...approvals.values()].map((entry) => entry.request),
    questions: () => [...questions.values()].map((entry) => entry.request),
    summary: (): ThreadSummary => ({
      id,
      title,
      updatedAt,
      createdAt,
      ...sidebar,
      archived: archivedAt !== null,
      busy: turn !== null,
      waiting: approvals.size > 0 || questions.size > 0,
    }),
    /**
     * While a turn runs, the message steers it, or waits in the queue for a turn of its own. Resolves with null once
     * it is in the chat or the queue, or with why it was refused.
     */
    send(
      text: string,
      { compactFirst = false, begin, mode = "steer", id = randomUUID() }: { compactFirst?: boolean; begin?: () => string | null; mode?: FollowUp; id?: string } = {},
    ): Promise<string | null> {
      return new Promise((placed) => {
        if (!turn) return void runTurn(text, { compactFirst, begin, id, placed });
        if (mode === "steer") return steer({ id, text }, placed);
        queue.push({ id, text });
        host.changed();
        save();
        placed(null);
      });
    },
    /** Whether a message is in the chat or the queue. */
    has: (messageId: string) => (chatProblem() === null && chat().some((item) => item.id === messageId)) || queue.some((message) => message.id === messageId),
    removeQueued(queuedId: string) {
      if (!unqueue(queuedId)) return;
      host.changed();
      save();
    },
    /** Into the running turn, or as a turn of its own. */
    sendQueued(queuedId: string) {
      const message = unqueue(queuedId);
      if (!message) return;
      if (turn) steer(message);
      else void runTurn(message.text, { queued: message });
      host.changed();
      save();
    },
    /** Makes a queued message the next one. */
    queueFirst(queuedId: string) {
      const message = unqueue(queuedId);
      if (!message) return;
      queue.unshift(message);
      host.changed();
      save();
    },
    compact: () => void runTurn(null),
    stop() {
      stop();
      host.changed();
    },
    select,
    /** True when the request was this thread's. */
    approve(requestId: string, allow: boolean): boolean {
      const entry = approvals.get(requestId);
      if (!entry) return false;
      approvals.delete(requestId);
      entry.settle(allow);
      host.changed();
      return true;
    },
    settleAllApprovals,
    /** True when the questions were this thread's. */
    answer(requestId: string, answers: Answers | null): boolean {
      const entry = questions.get(requestId);
      if (!entry) return false;
      questions.delete(requestId);
      entry.settle(answers);
      host.changed();
      return true;
    },
    /** Asks the user during this thread's turn; false when no turn is running. */
    requestApproval: (tool: string, input: unknown): Promise<boolean> =>
      activeSink ? activeSink.requestApproval(tool, input) : Promise.resolve(false),
    /** Backs the project up before the running turn's first change; rejects when that fails. */
    backup: (): Promise<void> => activeSink?.backup?.() ?? Promise.reject(new Error("No turn is running.")),
    saveUserChanges: (): Promise<void> => saveUserChanges?.() ?? Promise.resolve(),
    /** A line in the chat from Linker-Edit itself, such as an approved edit. */
    note(text: string) {
      if (disposed || chatProblem() !== null) return;
      upsert({ id: randomUUID(), kind: "notice", text, tone: "info" });
      save();
    },
    rename(next: string) {
      title = next.trim().slice(0, 120) || title;
      host.changed();
      save();
    },
    setArchived(archived: boolean) {
      if (archived) {
        stop();
        session.close?.();
      }
      archivedAt = archived ? new Date().toISOString() : null;
      host.changed();
      save();
    },
    /** Pinned threads sit above the projects. */
    setPinned(pinned: boolean) {
      const now = new Date().toISOString();
      sidebar = pinned
        ? { ...sidebar, ...unparked(sidebar, now), pinnedAt: sidebar.pinnedAt ?? now }
        : { ...sidebar, pinnedAt: null };
      host.changed();
      save();
    },
    /** Settling unpins and wakes it too; unsettling puts it back in its project. */
    setSettled(settled: boolean) {
      const now = new Date().toISOString();
      sidebar = settled
        ? { ...sidebar, pinnedAt: null, snoozedUntil: null, snoozedAt: null, settledAt: sidebar.settledAt ?? now, unsettledAt: null }
        : { ...sidebar, ...unparked(sidebar, now) };
      host.changed();
      save();
    },
    /** Settles it when it's been quiet for `days`, dated by its last activity. True when it did. */
    autoSettle(nowMs: number, days: number | null): boolean {
      const at = autoSettleAt(this.summary(), nowMs, days);
      if (!at) return false;
      sidebar = { ...sidebar, snoozedUntil: null, snoozedAt: null, settledAt: at, unsettledAt: null };
      save();
      return true;
    },
    /** Hides it until then; null wakes it now. A snoozed thread isn't settled. */
    snooze(until: string | null) {
      const now = new Date().toISOString();
      sidebar =
        until === null
          ? { ...sidebar, snoozedUntil: null, snoozedAt: null }
          : { ...sidebar, ...unparked(sidebar, now), snoozedUntil: until, snoozedAt: now };
      host.changed();
      save();
    },
    /** Read: seen now. Unread: its last turn shows as new again. */
    markRead(read: boolean) {
      const ended = sidebar.turnEndedAt ? Date.parse(sidebar.turnEndedAt) : NaN;
      const lastReadAt = read
        ? new Date().toISOString()
        : Number.isNaN(ended)
          ? sidebar.lastReadAt
          : new Date(ended - 1).toISOString();
      if (lastReadAt === sidebar.lastReadAt) return;
      sidebar = { ...sidebar, lastReadAt };
      host.changed();
      save();
    },
    /** Stops the turn; a turn still winding down saves its Resolve changes but writes nothing here. */
    dispose() {
      stop();
      session.close?.();
      disposed = true;
    },
  };
}
