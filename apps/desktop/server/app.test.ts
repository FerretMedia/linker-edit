import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { applyServerMessage } from "../src/lib/appState.ts";
import type {
  AgentInstall,
  AgentModel,
  Answers,
  AppState,
  ChatItem,
  ClientMessage,
  DriveSync,
  FigmaLink,
  FollowUp,
  GraphicView,
  HistoryEntry,
  LibraryView,
  ModelChoice,
  PlayableTimeline,
  Provider,
  Question,
  ResolveDatabase,
  ResolveLibrary,
  ResolveLink,
  ResolveStatus,
  ServerMessage,
  VideoBrief,
} from "../shared/protocol.ts";
import { createApp, type App, type AppOptions } from "./app.ts";
import { answer } from "./control.ts";
import type { AgentScope } from "./agents/commands.ts";
import { createFigmaBridge } from "@linker-edit/figma-mcp/bridge.ts";
import { connectFakePlugin } from "@linker-edit/figma-mcp/fakePlugin.ts";
import { ResolveError } from "@linker-edit/resolve-mcp/connection.ts";
import { fakeConnection } from "@linker-edit/resolve-mcp/testing.ts";
import { GIMP_DOWNLOAD_URL } from "@linker-edit/gimp-mcp/find.ts";
import type { Gimp } from "@linker-edit/gimp-mcp/gimp.ts";
import type { GraphicProject } from "@linker-edit/gimp-mcp/tools.ts";
import { fileCollectionStore, NEW_COLLECTION, type SavedCollection } from "./collections/store.ts";
import { linkerWithOrgs, memoryCollectionStore } from "./collections/testing.ts";
import { createDriveClient } from "./drive/client.ts";
import { createResolveHandoff } from "./drive/handoff.ts";
import { parseLock } from "./drive/lock.ts";
import type { RemoteView } from "./drive/sync/plan.ts";
import { syncProject } from "./drive/sync/sync.ts";
import { fakeGoogle } from "../e2e/fake-google.ts";
import { createLibrary } from "./library/library.ts";
import { memoryLibraryStore } from "./library/folders.ts";
import { createLinkerRelay } from "./linkerTools.ts";
import { createGraphicHistory } from "./history/graphics.ts";
import type { AgentTurn, History } from "./history/history.ts";
import { QUIET_MS } from "./resolve/watch.ts";
import { checkResolve, type ResolveCheck } from "./resolveStatus.ts";
import { writeBrief } from "./projects/brief.ts";
import { fileProjectStore, NEW_THREAD_SIDEBAR, type DriveLink, type ProjectStore, type SavedProject, type SavedThread } from "./projects/store.ts";
import { memoryProjectStore, workspaceProject } from "./projects/testing.ts";
import type { PreviewEvent, PreviewRenderer } from "./preview/preview.ts";
import type { AgentProbe } from "./providers/agents.ts";
import type { ProviderSession, TurnSink } from "./providers/types.ts";
import type { Settings } from "./settings.ts";
import { createTranscriber } from "./transcribe/transcriber.ts";

type Script = (sink: TurnSink, signal: AbortSignal) => Promise<void>;

/** A client that keeps state the way the UI does, and resolves waits as messages arrive. */
function testClient() {
  let state: AppState | null = null;
  const histories: HistoryEntry[][] = [];
  const refused: string[] = [];
  const toasts: string[] = [];
  const graphics: (GraphicView | null)[] = [];
  const libraryViews: LibraryView[] = [];
  const waiters: { check: () => boolean; resolve: () => void }[] = [];
  return {
    histories,
    refused,
    toasts,
    graphics,
    libraryViews,
    // Like the web UI: every test here also checks that the patches add up to the same state.
    projectPatches: true,
    metaPatches: true,
    tail: true,
    send(data: string) {
      const message = JSON.parse(data) as ServerMessage;
      if (message.type === "history") histories.push(message.entries);
      if (message.type === "refused") refused.push(message.text);
      if (message.type === "toast") toasts.push(message.text);
      if (message.type === "graphic") graphics.push(message.graphic);
      if (message.type === "library_view") libraryViews.push(message.view);
      state = applyServerMessage(state, message);
      for (const waiter of [...waiters]) {
        if (waiter.check()) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve();
        }
      }
    },
    get state(): AppState {
      if (!state) throw new Error("No snapshot yet");
      return state;
    },
    until(predicate: (state: AppState) => boolean): Promise<void> {
      const check = () => state !== null && predicate(state);
      if (check()) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ check, resolve }));
    },
  };
}

/** Each send runs the next script, across sessions, so tests read top to bottom. */
function setup(...scripts: Script[]) {
  return setupWith({}, ...scripts);
}

function connected(project: string | null, projectId: string | null = null, database: ResolveDatabase = { type: "Disk", name: "Local Database" }): ResolveStatus {
  return {
    state: "connected",
    product: "DaVinci Resolve Studio",
    version: "21",
    project,
    projectId,
    database,
    timeline: null,
  };
}

const neverCreates = () => Promise.reject(new Error("Nothing asked for this."));

/** A folder that exists, for the projects Add project makes. */
const PARENT = os.tmpdir();

type HarnessOptions<S extends ProjectStore = ReturnType<typeof memoryProjectStore>> = Partial<
  Pick<
    AppOptions,
    | "checkResolve"
    | "probeAgent"
    | "preview"
    | "timelineStills"
    | "resolveProjects"
    | "resolveTools"
    | "backupProject"
    | "applyTimeline"
    | "settings"
    | "transcriber"
    | "gimp"
    | "figma"
    | "driveSync"
    | "driveBrands"
    | "handoff"
    | "skills"
    | "collections"
    | "templates"
    | "linker"
    | "linkerTools"
    | "agentInstallers"
    | "library"
    | "storage"
  >
> & {
  store?: S;
  /** Every video project's. */
  history?: History;
  /** Graphic projects keep their real history in their folders when given. */
  graphicHistory?: boolean;
};

/**
 * Sessions get a provider id on their first send, like the real ones. Claude's compact() sends
 * "/compact" and runs the next script, so compactions read top to bottom with the turns.
 */
function setupWith<S extends ProjectStore = ReturnType<typeof memoryProjectStore>>(options: HarnessOptions<S>, ...scripts: Script[]) {
  const sessions: Provider[] = [];
  const resumeIds: (string | undefined)[] = [];
  const prompts: string[] = [];
  /** Messages Claude sessions took mid-turn. */
  const steers: { id: string; text: string }[] = [];
  /** Each send's model and effort, as its session read them. */
  const choices: ModelChoice[] = [];
  const dirs: string[] = [];
  const scopes: AgentScope[] = [];
  /** Sessions told to end what they keep running. */
  const closed: string[] = [];
  const store = (options.store ?? memoryProjectStore([{ project: workspaceProject }])) as S;
  const app = createApp({
    version: "0.0.0",
    store,
    createSession: (provider, _approvalMode, dir, resumeId, _rules, scope, choice): ProviderSession => {
      sessions.push(provider);
      scopes.push(scope);
      resumeIds.push(resumeId);
      dirs.push(dir);
      let id = resumeId ?? null;
      const name = `${provider}-${sessions.length}`;
      // Like Claude's, a send takes messages mid-turn and a compaction doesn't.
      let steerable = false;
      const run: ProviderSession["send"] = (text, sink, signal) => {
        prompts.push(text);
        choices.push({ ...choice() });
        id ??= name;
        const script = scripts.shift();
        if (!script) throw new Error("No script left for this send");
        return script(sink, signal);
      };
      const send: ProviderSession["send"] = async (text, sink, signal) => {
        steerable = true;
        try {
          await run(text, sink, signal);
        } finally {
          steerable = false;
        }
      };
      return {
        send,
        ...(provider === "claude"
          ? {
              compact: (sink: TurnSink, signal: AbortSignal) => run("/compact", sink, signal),
              steer: (steerId: string, text: string) => {
                if (steerable) steers.push({ id: steerId, text });
                return steerable;
              },
            }
          : {}),
        resumeId: () => id,
        close: () => void closed.push(name),
      };
    },
    checkResolve: options.checkResolve ?? (async () => ({ state: "not_running" })),
    probeAgent: options.probeAgent,
    agentInstallers: options.agentInstallers,
    histories: {
      resolve: options.history ? () => options.history! : undefined,
      gimp: options.graphicHistory ? createGraphicHistory : undefined,
    },
    preview: options.preview,
    timelineStills: options.timelineStills,
    resolveProjects: options.resolveProjects,
    resolveTools: options.resolveTools,
    backupProject: options.backupProject,
    applyTimeline: options.applyTimeline,
    settings: options.settings,
    transcriber: options.transcriber,
    gimp: options.gimp,
    figma: options.figma,
    driveSync: options.driveSync,
    handoff: options.handoff,
    driveBrands: options.driveBrands,
    skills: options.skills,
    collections: options.collections,
    templates: options.templates,
    linker: options.linker,
    linkerTools: options.linkerTools,
    library: options.library,
    storage: options.storage,
  });
  const client = testClient();
  const disconnect = app.connect(client);
  const send = (message: ClientMessage) => app.handleMessage(client, message);
  const turnDone = () => client.until((state) => !state.busy);
  /** Every turn is over, including one in a thread the client moved away from or deleted. */
  // Polled: a turn in a thread the client left ends without changing anything this client sees.
  const allDone = () => vi.waitFor(() => expect(app.busy()).toBe(false), { timeout: 5000 });
  return { app, client, disconnect, send, turnDone, allDone, sessions, resumeIds, prompts, steers, choices, dirs, scopes, closed, store };
}

const efforts = ["low", "medium", "high", "xhigh", "max"];
/** As the CLIs list their models, trimmed. */
const MODELS: Record<Provider, AgentModel[]> = {
  claude: [
    { id: "claude-opus-5-5", name: "Opus 5.5", efforts, isDefault: true },
    { id: "claude-fable-5-2", name: "Fable 5.2", efforts },
    { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", efforts: [] },
  ],
  codex: [
    { id: "gpt-6-luna", name: "GPT-6-Luna", efforts, defaultEffort: "medium", isDefault: true },
    { id: "gpt-5.6-terra", name: "GPT-5.6-Terra", efforts: [...efforts, "ultra"], defaultEffort: "medium" },
  ],
  antigravity: [{ id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "high"], defaultEffort: "high", isDefault: true }],
};
const listsModels = async (provider: Provider): Promise<AgentProbe> => ({ state: "ready", version: "1.0.0", account: null, models: MODELS[provider] });
const modelsListed = (client: { until: (predicate: (state: AppState) => boolean) => Promise<void> }) =>
  client.until((state) => !!state.agents?.every((agent) => agent.models?.length));

/** A history that records what it was asked to save. */
function fakeHistory(overrides: Partial<History> = {}): History & { records: (AgentTurn | undefined)[]; commits: string[] } {
  const records: (AgentTurn | undefined)[] = [];
  const commits: string[] = [];
  return {
    records,
    commits,
    record: async (turn) => {
      records.push(turn);
      return turn ? { commit: "abc1234", changes: [] } : null;
    },
    recentContext: async () => "",
    log: async () => [],
    timeline: async () => null,
    mediaFile: () => null,
    commitProjectFile: async (message) => void commits.push(message),
    ...overrides,
  };
}

function savedThread(fields: Partial<SavedThread> = {}): SavedThread {
  return {
    ...NEW_THREAD_SIDEBAR,
    id: "thread-1",
    title: "cut it",
    provider: "claude",
    resumeId: null,
    items: [],
    context: null,
    createdAt: "2026-11-09T10:00:00.000Z",
    updatedAt: "2026-11-09T10:00:00.000Z",
    archivedAt: null,
    ...fields,
  };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe("app turns", () => {
  it("runs a turn and marks tools still running at the end as failed", async () => {
    const { client, send, turnDone } = setup(async (sink) => {
      sink.upsert({ id: "t1", kind: "tool", name: "Read", input: {}, status: "running" });
      sink.upsert({ id: "a1", kind: "assistant", text: "Done" });
    });
    send({ type: "send", text: "  hello  " });
    expect(client.state.busy).toBe(true);
    await turnDone();
    expect(client.state.items).toMatchObject([
      { kind: "user", text: "hello" },
      { id: "t1", kind: "tool", status: "error" },
      { id: "a1", kind: "assistant", text: "Done" },
    ]);
  });

  it("shows a provider error, but not one caused by Stop", async () => {
    const { client, send, turnDone } = setup(
      async () => {
        throw new Error("CLI not logged in");
      },
      (_sink, signal) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    send({ type: "send", text: "one" });
    await turnDone();
    send({ type: "send", text: "two" });
    send({ type: "stop" });
    await turnDone();
    const notices = client.state.items.filter((item) => item.kind === "notice");
    expect(notices).toMatchObject([
      { tone: "error", text: "CLI not logged in" },
      { tone: "info", text: "Stopped." },
    ]);
  });

  it("stops a turn's Resolve tool with it, and keeps Resolve taken until the tool has wound down", async () => {
    let toolSignal: AbortSignal | undefined;
    let finish = () => {};
    let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
    const { app, client, send, turnDone } = setupWith(
      {
        checkResolve: async () => connected(null),
        resolveTools: (_tool, _input, _dir, signal) => {
          toolSignal = signal;
          return new Promise((resolve) => (finish = () => resolve({ text: "stopped" })));
        },
      },
      (_sink, signal) =>
        new Promise<void>((resolve) => {
          void call("render_timeline", {});
          signal.addEventListener("abort", () => resolve());
        }),
    );
    call = app.resolveTool;
    send({ type: "send", text: "render it" });
    await vi.waitFor(() => expect(toolSignal).toBeDefined());
    send({ type: "stop" });
    await turnDone();
    expect(toolSignal!.aborted).toBe(true);
    expect(app.busy()).toBe(true);
    expect(client.state.blocked?.message).toMatch(/stopped turn/);
    expect(await app.resolveTool("list_timelines", {})).toMatchObject({ isError: true });
    finish();
    await client.until(() => !app.busy());
    expect(client.state.blocked).toBeNull();
  });

  describe("a message sent while a turn runs", () => {
    const said = (state: AppState) => state.items.map((item) => (item.kind === "user" || item.kind === "notice" || item.kind === "assistant" ? item.text : item.kind));
    /** Whether the agent read each message the user sent. */
    const steered = (state: AppState) => state.items.flatMap((item) => (item.kind === "user" ? [[item.text, item.steer]] : []));

    it("goes to Claude, which changes course in the same turn, while the approval it waits on stays", async () => {
      const history = fakeHistory();
      const answers: boolean[] = [];
      const { client, send, turnDone, prompts, steers, store } = setupWith({ history, checkResolve: async () => connected(null) }, async (sink) => {
        sink.upsert({ id: "t1", kind: "tool", name: "mcp__linker__create_timeline", input: { name: "Cut" }, status: "running" });
        answers.push(await sink.requestApproval("mcp__linker__create_timeline", { name: "Cut" }));
        sink.upsert({ id: "t1", status: "done" });
        sink.read(steers[0]!.id);
      });
      send({ type: "send", text: "cut the intro" });
      await client.until((state) => state.approvals.length > 0);
      send({ type: "send", text: "keep the logo" });
      expect(said(client.state)).toEqual(["cut the intro", "tool", "keep the logo"]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "waiting"],
      ]);
      // Saved with the thread at once, like any message.
      expect([...store.threads.get("workspace")!.values()][0]!.items.at(-1)).toMatchObject({ kind: "user", text: "keep the logo" });
      expect(client.state.approvals).toHaveLength(1);
      send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
      await turnDone();
      expect(answers).toEqual([true]);
      expect(prompts).toEqual(["cut the intro"]);
      expect(steers.map((steer) => steer.text)).toEqual(["keep the logo"]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "read"],
      ]);
      expect(history.records.at(-1)).toMatchObject({ prompt: "cut the intro\n\nkeep the logo" });
    });

    it("goes with the turn's prompt when Claude hasn't taken it yet", async () => {
      const { open, opened } = gate();
      const { client, send, turnDone, prompts, steers } = setup(async () => {}, () => opened, async () => {});
      send({ type: "send", text: "cut the intro" });
      // While the turn starts: in the chat after the turn's own message.
      send({ type: "send", text: "keep the logo" });
      await turnDone();
      send({ type: "send", text: "shorter", compactFirst: true });
      await client.until((state) => said(state).includes("shorter"));
      // While it compacts.
      send({ type: "send", text: "much shorter" });
      open();
      await turnDone();
      expect(prompts).toEqual(["cut the intro\n\nkeep the logo", "/compact", "shorter\n\nmuch shorter"]);
      expect(steers).toEqual([]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "read"],
        ["shorter", undefined],
        ["much shorter", "read"],
      ]);
    });

    it("stops Codex, which starts again with it, answering the approval it waited on with no", async () => {
      const answers: boolean[] = [];
      const { client, send, turnDone, prompts } = setup(
        async (sink) => void answers.push(await sink.requestApproval("mcp__linker__create_timeline", { name: "Cut" })),
        async (sink) => sink.upsert({ id: "a1", kind: "assistant", text: "Kept the logo and the outro." }),
      );
      send({ type: "set_provider", provider: "codex" });
      send({ type: "send", text: "cut the intro" });
      await client.until((state) => state.approvals.length > 0);
      send({ type: "send", text: "keep the logo" });
      send({ type: "send", text: "and the outro" });
      expect(steered(client.state).at(-1)).toEqual(["and the outro", "waiting"]);
      await client.until((state) => said(state).includes("Kept the logo and the outro."));
      await turnDone();
      expect(answers).toEqual([false]);
      expect(prompts).toEqual(["cut the intro", "keep the logo\n\nand the outro"]);
      expect(said(client.state)).toEqual(["cut the intro", "Cut off by a steer", "keep the logo", "and the outro", "Kept the logo and the outro."]);
      // Read when the turn it started again starts with them.
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "read"],
        ["and the outro", "read"],
      ]);
    });

    it("is dropped when the user stops, and says the agent never read it", async () => {
      const started = gate();
      const { client, send, turnDone, prompts } = setup((_sink, signal) => {
        started.open();
        return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
      });
      send({ type: "set_provider", provider: "codex" });
      send({ type: "send", text: "cut the intro" });
      await started.opened;
      send({ type: "send", text: "keep the logo" });
      send({ type: "stop" });
      await turnDone();
      // Stopped while the turn starts: in the chat after the turn's own message.
      send({ type: "send", text: "cut the outro" });
      send({ type: "send", text: "shorter" });
      send({ type: "stop" });
      await turnDone();
      expect(prompts).toEqual(["cut the intro"]);
      expect(said(client.state)).toEqual(["cut the intro", "Cut off by a steer", "keep the logo", "Stopped.", "cut the outro", "shorter", "Stopped."]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "unread"],
        ["cut the outro", undefined],
        ["shorter", "unread"],
      ]);
    });

    it("sent after Stop starts a turn of its own, instead of going to the Claude that is stopping", async () => {
      const started = gate();
      const { client, send, turnDone, prompts, steers } = setup(
        (_sink, signal) => {
          started.open();
          return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
        },
        async () => {},
      );
      send({ type: "send", text: "cut the intro" });
      await started.opened;
      send({ type: "stop" });
      send({ type: "send", text: "keep the logo" });
      await turnDone();
      expect(steers).toEqual([]);
      expect(prompts).toEqual(["cut the intro", "keep the logo"]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "read"],
      ]);
    });

    it("stays in the chat, unread and out of the composer, when the turn it starts again is refused", async () => {
      const started = gate();
      const { client, send, turnDone, prompts } = setup((_sink, signal) => {
        started.open();
        return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
      });
      send({ type: "set_provider", provider: "codex" });
      send({ type: "send", text: "cut the intro" });
      await started.opened;
      send({ type: "set_agent_enabled", provider: "codex", enabled: false });
      send({ type: "send", text: "keep the logo" });
      await turnDone();
      expect(prompts).toEqual(["cut the intro"]);
      expect(client.toasts.at(-1)).toContain("Settings → Agents");
      expect(client.refused).toEqual([]);
      expect(steered(client.state)).toEqual([
        ["cut the intro", undefined],
        ["keep the logo", "unread"],
      ]);
    });
  });

  describe("a message queued while a turn runs", () => {
    const queued = (state: AppState) => (state.queue ?? []).map((message) => message.text);
    const asked = (state: AppState) => state.items.flatMap((item) => (item.kind === "user" ? [item.text] : []));

    it("waits, saved with the thread, and starts a turn of its own after the running one, one per turn", async () => {
      const first = gate();
      const second = gate();
      const { client, send, prompts, steers, store } = setup(() => first.opened, () => second.opened, async () => {});
      send({ type: "send", text: "cut the intro" });
      await client.until((state) => asked(state).length === 1);
      send({ type: "send", text: "keep the logo", mode: "queue" });
      send({ type: "send", text: "and the outro", mode: "queue" });
      expect(queued(client.state)).toEqual(["keep the logo", "and the outro"]);
      // Not in the chat until its turn starts.
      expect(asked(client.state)).toEqual(["cut the intro"]);
      expect([...store.threads.get("workspace")!.values()][0]!.queue).toMatchObject([{ text: "keep the logo" }, { text: "and the outro" }]);
      first.open();
      await client.until((state) => asked(state).length === 2);
      expect(client.state).toMatchObject({ busy: true });
      expect(queued(client.state)).toEqual(["and the outro"]);
      second.open();
      await client.until((state) => !state.busy && asked(state).length === 3);
      expect(prompts).toEqual(["cut the intro", "keep the logo", "and the outro"]);
      expect(steers).toEqual([]);
      expect(queued(client.state)).toEqual([]);
      expect(asked(client.state)).toEqual(["cut the intro", "keep the logo", "and the outro"]);
    });

    it("stays when the user interrupts, and its next message starts; after an error it waits for the user", async () => {
      const started = gate();
      const { client, send, prompts } = setup(
        (_sink, signal) => {
          started.open();
          return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
        },
        async () => {
          throw new Error("Claude is overloaded.");
        },
      );
      send({ type: "send", text: "cut the intro" });
      await started.opened;
      send({ type: "send", text: "keep the logo", mode: "queue" });
      send({ type: "send", text: "and the outro", mode: "queue" });
      send({ type: "stop" });
      await client.until((state) => !state.busy && asked(state).includes("keep the logo"));
      expect(prompts).toEqual(["cut the intro", "keep the logo"]);
      expect(client.state.items.map((item) => (item.kind === "user" || item.kind === "notice" ? item.text : item.kind))).toEqual([
        "cut the intro",
        "Stopped.",
        "keep the logo",
        "Claude is overloaded.",
      ]);
      expect(queued(client.state)).toEqual(["and the outro"]);
    });

    it("can be taken off, steered into the running turn now, or put first", async () => {
      const started = gate();
      const { open, opened } = gate();
      const { client, send, prompts, steers } = setup(async () => {
        started.open();
        await opened;
      }, async () => {});
      send({ type: "send", text: "cut the intro" });
      await started.opened;
      for (const text of ["shorter", "louder", "brighter"]) send({ type: "send", text, mode: "queue" });
      const id = (text: string) => client.state.queue!.find((message) => message.text === text)!.id;
      send({ type: "queue_to_front", id: id("brighter") });
      expect(queued(client.state)).toEqual(["brighter", "shorter", "louder"]);
      send({ type: "queue_remove", id: id("shorter") });
      expect(queued(client.state)).toEqual(["brighter", "louder"]);
      send({ type: "queue_steer", id: id("louder") });
      expect(queued(client.state)).toEqual(["brighter"]);
      expect(steers.map((steer) => steer.text)).toEqual(["louder"]);
      expect(asked(client.state)).toEqual(["cut the intro", "louder"]);
      open();
      await client.until((state) => !state.busy && asked(state).includes("brighter"));
      expect(prompts).toEqual(["cut the intro", "brighter"]);
    });

    it("is still there after a restart, and steering it then sends it as a turn of its own", async () => {
      const store = memoryProjectStore([{ project: workspaceProject }]);
      const { open, opened } = gate();
      const first = setupWith({ store }, () => opened);
      first.send({ type: "send", text: "cut the intro" });
      await first.client.until((state) => asked(state).length === 1);
      first.send({ type: "send", text: "keep the logo", mode: "queue" });

      const second = setupWith({ store }, async () => {});
      expect(second.client.state).toMatchObject({ busy: false, queue: [{ text: "keep the logo" }] });
      second.send({ type: "queue_steer", id: second.client.state.queue![0]!.id });
      await second.turnDone();
      // With a summary of the chat: the first turn never got far enough to continue its conversation.
      expect(second.prompts).toEqual([expect.stringMatching(/\n\nkeep the logo$/)]);
      expect(second.client.state.queue).toEqual([]);
      open();
      await first.turnDone();
    });
  });
});

describe("a message sent as the connection drops", () => {
  const ID = "0b6f1c1e-6a55-4a43-9d6b-1f6f0a4f7c11";
  /** What a page that connected again is told when it asks for it. */
  function recall(app: App, threadId: string, id = ID): boolean[] {
    const heard: ServerMessage[] = [];
    app.handleMessage({ send: (data) => void heard.push(JSON.parse(data) as ServerMessage) }, { type: "recall", threadId, id });
    return heard.flatMap((message) => (message.type === "sent" ? [message.arrived] : []));
  }

  it("runs once when it arrived, and never once it's back in the composer", async () => {
    const { app, client, send, turnDone, prompts } = setup(async () => {}, async () => {});
    const threadId = client.state.threadId!;
    send({ type: "send", text: "cut it", id: ID });
    // While Resolve is still being checked, so before it's in the chat.
    expect(recall(app, threadId)).toEqual([true]);
    await turnDone();
    send({ type: "send", text: "cut it", id: ID });

    const late = "7a0c5c0e-3b0d-4b0e-8a58-5d1f6f1f2b22";
    expect(recall(app, threadId, late)).toEqual([false]);
    // The connection it was told on dropped too.
    expect(recall(app, threadId, late)).toEqual([false]);
    // The old connection delivers it after all.
    send({ type: "send", text: "and the outro", id: late });
    expect(client.state.busy).toBe(false);
    expect(prompts).toEqual(["cut it"]);
  });

  it("is known after a restart, from the chat or the queue, and comes back when it was refused meanwhile", async () => {
    const store = memoryProjectStore([{ project: workspaceProject }]);
    const { open, opened } = gate();
    const first = setupWith({ store }, () => opened);
    const threadId = first.client.state.threadId!;
    const queued = "7a0c5c0e-3b0d-4b0e-8a58-5d1f6f1f2b22";
    first.send({ type: "send", text: "cut it", id: ID });
    await first.client.until((state) => state.items.length === 1);
    first.send({ type: "send", text: "and the outro", mode: "queue", id: queued });

    const second = setupWith({ store });
    expect(recall(second.app, threadId)).toEqual([true]);
    expect(recall(second.app, threadId, queued)).toEqual([true]);
    second.send({ type: "set_agent_enabled", provider: "claude", enabled: false });
    const refused = "c2a4e0de-8f0a-4f0e-9d0b-2b7b6c9f3d33";
    second.send({ type: "send", text: "louder", id: refused });
    await vi.waitFor(() => expect(recall(second.app, threadId, refused)).toEqual([false]));
    open();
    await first.turnDone();
  });
});

describe("other programs, through /mcp", () => {
  /** One tool call, as a program on this computer makes it. */
  async function call(app: App, name: string, args: Record<string, unknown> = {}) {
    const reply = await answer(app.control, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const { content, isError } = (reply as { result: { content: { text: string }[]; isError: boolean } }).result;
    return { text: content[0]!.text, isError };
  }

  it("starts a thread with a prompt, waits for its turn, and reads it", async () => {
    const { open, opened } = gate();
    const { app, prompts } = setup(async (sink) => {
      sink.upsert({ id: "t1", kind: "tool", name: "mcp__linker__create_timeline", input: { name: "Cut" }, status: "running" });
      await opened;
      sink.upsert({ id: "t1", status: "done" });
      sink.upsert({ id: "a1", kind: "assistant", text: "Cut the intro." });
    });
    const started = await call(app, "start_thread", { prompt: " cut the intro " });
    const { threadId, state } = JSON.parse(started.text) as { threadId: string; state: string };
    expect(state).toBe("working");
    const waited = call(app, "wait_for_thread", { threadId });
    open();
    expect(JSON.parse((await waited).text)).toEqual({ threadId, title: "cut the intro", state: "idle", lastAssistantMessage: "Cut the intro." });
    expect(prompts).toEqual(["cut the intro"]);
    expect((await call(app, "read_thread", { threadId })).text).toBe(
      `Thread: cut the intro (${threadId})\nState: idle\n\nUser: cut the intro\n\nTool mcp__linker__create_timeline (done)\n\nAssistant: Cut the intro.`,
    );
    expect((await call(app, "read_thread", { threadId, limit: 1 })).text).toBe(
      `Thread: cut the intro (${threadId})\nState: idle\n2 earlier items left out. Pass a larger limit to read them.\n\nAssistant: Cut the intro.`,
    );
    expect(JSON.parse((await call(app, "list_projects")).text)).toMatchObject([{ id: "workspace", threads: [{ id: threadId, state: "idle" }] }]);
  });

  it("starts in the only project, not in the chats without one", async () => {
    const { app, send } = setup(async (sink) => sink.upsert({ id: "a1", kind: "assistant", text: "Done." }));
    send({ type: "new_chat" });
    const started = await call(app, "start_thread", { prompt: "cut it" });
    expect(started.isError).toBe(false);
    const { threadId } = JSON.parse(started.text) as { threadId: string };
    expect(app.control.projects().find((project) => project.id === "workspace")!.threads.map((thread) => thread.id)).toContain(threadId);
  });

  it("says why a new thread's message was refused, and leaves no empty thread behind", async () => {
    const probeAgent = async (): Promise<AgentProbe> => ({ state: "signed_out", version: "2.1.316", account: null, message: "Run `claude auth login`." });
    const { app, client, disconnect, prompts } = setupWith({ probeAgent });
    await client.until((state) => !!state.agents?.every((agent) => agent.state !== "checking"));
    // No window looks at the empty thread it would start in.
    disconnect();
    const refused = await call(app, "start_thread", { prompt: "cut it" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("claude auth login");
    expect(prompts).toEqual([]);
    expect(app.control.projects()[0]!.threads).toEqual([]);
  });

  it("steers a working thread, and refuses a new one while Resolve is busy", async () => {
    const { open, opened } = gate();
    const { app, allDone } = setup(() => opened);
    const { threadId } = JSON.parse((await call(app, "start_thread", { prompt: "cut the intro" })).text) as { threadId: string };
    expect(await call(app, "start_thread", { prompt: "make a thumbnail" })).toEqual({
      text: "Resolve is busy with another thread's turn or a render. Send again when it's done.",
      isError: true,
    });
    expect(JSON.parse((await call(app, "send_message", { threadId, prompt: "keep the logo" })).text)).toMatchObject({ state: "working", sentAs: "steer" });
    open();
    await allDone();
    expect((await call(app, "read_thread", { threadId })).text).toContain("User: cut the intro\n\nUser: keep the logo");
    expect(app.control.projects()[0]!.threads.map((thread) => thread.id)).toEqual([threadId]);
  });
});

describe("app approvals", () => {
  async function awaitingApproval() {
    const answers: boolean[] = [];
    const harness = setup(async (sink) => {
      answers.push(await sink.requestApproval("mcp__linker__create_timeline", { name: "Cut" }));
    });
    harness.send({ type: "send", text: "build it" });
    await harness.client.until((state) => state.approvals.length > 0);
    return { ...harness, answers };
  }

  it("marks an approval that deletes, so the card can say so", async () => {
    const { client, send, turnDone } = setup(async (sink) => {
      await sink.requestApproval("mcp__resolve__run_script", { script: "pool.DeleteTimelines([old])" });
      await sink.requestApproval("Bash", { command: "ls renders" });
    });
    send({ type: "send", text: "clean up" });
    await client.until((state) => state.approvals.length > 0);
    expect(client.state.approvals).toEqual([{ id: expect.any(String), tool: "mcp__resolve__run_script", input: { script: "pool.DeleteTimelines([old])" }, deletes: true }]);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
    await client.until((state) => state.approvals[0]?.tool === "Bash");
    expect(client.state.approvals[0]).not.toHaveProperty("deletes");
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
    await turnDone();
  });

  it("runs agents' Resolve tools for the thread working in Resolve, asking before changes", async () => {
    const results: { text: string; isError: boolean; images?: string[] }[] = [];
    const ran: string[] = [];
    let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
    const { app, client, send, turnDone } = setupWith(
      {
        checkResolve: async () => connected(null),
        resolveTools: async (tool, input, dir) => {
          ran.push(`${tool} in ${dir}`);
          if (tool === "add_markers") throw new Error("Cut is not an AI timeline.");
          return { text: JSON.stringify({ tool, input }), ...(tool === "list_timelines" ? { images: ["frame.jpg"] } : {}) };
        },
      },
      async () => {
        results.push(await call("list_timelines", {}));
        results.push(await call("set_current_timeline", { timeline: "AI - Cut" }));
        results.push(await call("create_timeline", { name: "Cut" }));
        results.push(await call("add_markers", { timeline: "Cut", markers: [{ frame: 0 }] }));
        results.push(await call("nope", {}));
      },
    );
    call = app.resolveTool;
    expect(await app.resolveTool("list_timelines", {})).toEqual({ text: "No Linker-Edit turn is running, so Resolve calls are refused.", isError: true });
    send({ type: "set_approval_mode", mode: "ask" });
    send({ type: "send", text: "build it" });
    await client.until((state) => state.approvals.length > 0);
    expect(client.state.approvals).toMatchObject([{ tool: "mcp__linker__create_timeline", input: { name: "Cut" } }]);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: false });
    await client.until((state) => state.approvals.length > 0);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
    await turnDone();
    expect(results).toEqual([
      { text: JSON.stringify({ tool: "list_timelines", input: {} }), images: ["frame.jpg"], isError: false },
      { text: JSON.stringify({ tool: "set_current_timeline", input: { timeline: "AI - Cut" } }), isError: false },
      { text: "The user declined this action.", isError: true },
      { text: "Cut is not an AI timeline.", isError: true },
      { text: "There is no Resolve tool called nope.", isError: true },
    ]);
    const dir = workspaceProject.dir;
    expect(ran).toEqual([`list_timelines in ${dir}`, `set_current_timeline in ${dir}`, `add_markers in ${dir}`]);
  });

  it("tells the agent when a timeline it copied isn't in the format its series' Must gives", async () => {
    const reels = { ...NEW_COLLECTION, id: "reels", kind: "series", name: "Reels", parentId: null, orgId: null, icon: { kind: "emoji", emoji: "🎬", color: "gray" }, rules: "## Must\n\n- 1080 × 1920, 25 fps.\n" } satisfies SavedCollection;
    const copy = { id: "t9", name: "AI - Edit copy", width: "1920", height: "1080", frame_rate: 30 };
    let warning: unknown;
    const { app, send, turnDone } = setupWith(
      {
        store: memoryProjectStore([{ project: { ...workspaceProject, collection: { id: "reels", name: "Reels" } } }]),
        collections: memoryCollectionStore([reels]),
        checkResolve: async () => connected(null),
        resolveTools: async () => ({ text: JSON.stringify(copy) }),
      },
      async () => {
        warning = JSON.parse((await app.resolveTool("duplicate_timeline", {})).text).format_warning;
      },
    );
    send({ type: "send", text: "copy the edit" });
    await turnDone();
    expect(warning).toMatch(/1920 × 1080 at 30 fps.*1080 × 1920 at 25 fps/);
  });

  it("starts with full access: Resolve changes run without asking, and the tools' own checks still refuse", async () => {
    const results: { text: string; isError: boolean }[] = [];
    let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
    const { app, client, send, turnDone } = setupWith(
      {
        checkResolve: async () => connected(null),
        resolveTools: async (tool) => {
          if (tool === "add_markers") throw new Error("Cut is not an AI timeline.");
          return { text: tool };
        },
      },
      async () => {
        results.push(await call("create_timeline", { name: "Cut" }));
        results.push(await call("add_markers", { timeline: "Cut", markers: [{ frame: 0 }] }));
      },
    );
    call = app.resolveTool;
    expect(client.state.approvalMode).toBe("auto");
    send({ type: "send", text: "build it" });
    await turnDone();
    expect(results).toEqual([
      { text: "create_timeline", isError: false },
      { text: "Cut is not an AI timeline.", isError: true },
    ]);
    expect(client.state.approvals).toEqual([]);
  });

  it("keeps supervised mode and queueing follow-ups across restarts", () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const first = setupWith({ settings });
    // Follow-ups steer by default, as in T3 Code.
    expect(first.client.state.followUp).toBe("steer");
    first.send({ type: "set_approval_mode", mode: "ask" });
    first.send({ type: "set_follow_up", followUp: "queue" });
    first.send({ type: "set_follow_up", followUp: "interrupt" as FollowUp });
    expect(saved).toEqual({ approvalMode: "ask", followUp: "queue" });
    first.disconnect();
    expect(setupWith({ settings }).client.state).toMatchObject({ approvalMode: "ask", followUp: "queue" });
  });

  it("starts new threads with the agent picked last, also after a restart", () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const first = setupWith({ settings });
    expect(first.client.state.defaultProvider).toBe("claude");
    first.send({ type: "set_default_provider", provider: "codex" });
    expect(saved).toEqual({ defaultProvider: "codex" });
    // The open thread keeps its own agent; only new threads start with Codex.
    expect(first.client.state.provider).toBe("claude");
    first.send({ type: "set_default_provider", provider: "nonsense" as "codex" });
    expect(first.client.state.defaultProvider).toBe("codex");
    first.disconnect();
    expect(setupWith({ settings }).client.state.defaultProvider).toBe("codex");
  });

  it("keeps one agent on, and starts new threads with one that's on", async () => {
    const saved: Settings = { defaultProvider: "codex" };
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const { client, send } = setupWith({ settings });
    send({ type: "set_agent_enabled", provider: "codex", enabled: false });
    send({ type: "set_agent_enabled", provider: "antigravity", enabled: false });
    const state = (provider: Provider) => client.state.agents?.find((agent) => agent.provider === provider)?.state;
    expect(state("codex")).toBe("disabled");
    expect(state("antigravity")).toBe("disabled");
    expect(client.state.defaultProvider).toBe("claude");
    send({ type: "new_thread", projectId: "workspace" });
    expect(client.state.provider).toBe("claude");

    // The last agent that's on stays on, and one that's off can't be picked.
    send({ type: "set_agent_enabled", provider: "claude", enabled: false });
    send({ type: "set_provider", provider: "codex" });
    send({ type: "set_default_provider", provider: "codex" });
    expect(client.toasts).toHaveLength(3);
    expect(state("claude")).not.toBe("disabled");
    expect(client.state.provider).toBe("claude");
    expect(saved).toMatchObject({
      defaultProvider: "codex",
      agents: { claude: { enabled: true }, codex: { enabled: false }, antigravity: { enabled: false } },
    });

    // Off across a restart; back on, new threads start with the agent picked last again.
    const restarted = setupWith({ settings });
    expect(restarted.client.state.defaultProvider).toBe("claude");
    restarted.send({ type: "set_agent_enabled", provider: "codex", enabled: true });
    await restarted.client.until((next) => next.agents?.find((agent) => agent.provider === "codex")?.state === "ready");
    expect(restarted.client.state.defaultProvider).toBe("codex");
  });

  it("backs the project up once per turn, before its first Resolve change, and changes nothing when it can't", async () => {
    const results: { text: string; isError: boolean }[] = [];
    const backups: string[] = [];
    const ran: string[] = [];
    let fail = false;
    let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
    const { app, client, send, turnDone } = setupWith(
      {
        checkResolve: async () => connected(null),
        resolveTools: async (tool) => {
          ran.push(tool);
          return { text: tool };
        },
        backupProject: async (dir) => {
          backups.push(dir);
          if (fail) throw new Error("Resolve couldn't export the project.");
          return "backups/Doc.drp";
        },
      },
      async () => {
        results.push(await call("list_timelines", {}));
        results.push(await call("create_timeline", { name: "A" }));
        results.push(await call("add_clips", {}));
      },
      async () => {
        results.push(await call("create_timeline", { name: "B" }));
        results.push(await call("create_timeline", { name: "C" }));
      },
    );
    call = app.resolveTool;
    send({ type: "send", text: "one" });
    await turnDone();
    expect(backups).toEqual([workspaceProject.dir]);
    expect(ran).toEqual(["list_timelines", "create_timeline", "add_clips"]);
    expect(client.state.items).toContainEqual(expect.objectContaining({ kind: "notice", text: "Backed up the Resolve project to backups/Doc.drp before changing it." }));

    fail = true;
    send({ type: "send", text: "two" });
    await turnDone();
    // A failed backup is tried again before the next change, and nothing runs without one.
    expect(backups).toHaveLength(3);
    expect(ran).toHaveLength(3);
    expect(results.slice(3)).toEqual([
      {
        text: "Linker-Edit backs the Resolve project up before every change and couldn't this time, so nothing was changed: Resolve couldn't export the project.",
        isError: true,
      },
      expect.objectContaining({ isError: true }),
    ]);
  });

  it("makes an AI timeline the main one when the user asks, after a backup", async () => {
    const order: string[] = [];
    const { client, send } = setupWith({
      backupProject: async () => {
        order.push("backup");
        return "backups/Doc.drp";
      },
      applyTimeline: async (dir, timelineId) => {
        order.push(`apply ${timelineId} in ${dir}`);
        return { main: { id: timelineId, name: "Edit" }, previous: { id: "t1", name: "Edit (before AI 2026-11-12 09.30)" }, was: "AI - Tight" };
      },
    });
    send({ type: "apply_timeline", projectId: workspaceProject.id, timelineId: "t2" });
    await client.until((state) => state.applying === workspaceProject.id);
    await client.until((state) => state.applying === null);
    expect(order).toEqual(["backup", `apply t2 in ${workspaceProject.dir}`]);
    expect(client.toasts).toEqual(['"AI - Tight" is now "Edit". The earlier version is kept as "Edit (before AI 2026-11-12 09.30)".']);
  });

  it("doesn't touch the timelines when the backup fails", async () => {
    const applied: string[] = [];
    const { client, send } = setupWith({
      backupProject: () => Promise.reject(new Error("Resolve couldn't export the project.")),
      applyTimeline: async (_dir, timelineId) => {
        applied.push(timelineId);
        return { main: { id: timelineId, name: "Edit" }, previous: { id: "t1", name: "Edit (old)" }, was: "AI - Tight" };
      },
    });
    send({ type: "apply_timeline", projectId: workspaceProject.id, timelineId: "t2" });
    await client.until((state) => state.applying === workspaceProject.id);
    await client.until((state) => state.applying === null);
    expect(applied).toEqual([]);
    expect(client.toasts).toEqual(["Couldn't make it the main timeline: Resolve couldn't export the project."]);
  });

  it("allows pending approvals when switched to auto", async () => {
    const { send, turnDone, answers } = await awaitingApproval();
    send({ type: "set_approval_mode", mode: "yes" as "auto" });
    expect(answers).toEqual([]);
    send({ type: "set_approval_mode", mode: "auto" });
    await turnDone();
    expect(answers).toEqual([true]);
  });

  it.each<[string, (threadId: string) => ClientMessage]>([
    ["stop", () => ({ type: "stop" })],
    ["set_provider", () => ({ type: "set_provider", provider: "codex" })],
    ["archive_thread", (threadId) => ({ type: "archive_thread", threadId, archived: true })],
    ["delete_thread", (threadId) => ({ type: "delete_thread", threadId })],
  ])("denies pending approvals on %s", async (_name, message) => {
    const { client, send, allDone, answers } = await awaitingApproval();
    send(message(client.state.threadId!));
    expect(client.state.approvals).toEqual([]);
    await allDone();
    expect(answers).toEqual([false]);
  });
});

describe("app sessions between turns", () => {
  it.each<[string, (threadId: string) => ClientMessage, string[]]>([
    ["set_provider", () => ({ type: "set_provider", provider: "codex" }), ["claude-1"]],
    ["archive_thread", (threadId) => ({ type: "archive_thread", threadId, archived: true }), ["claude-1"]],
    ["delete_thread", (threadId) => ({ type: "delete_thread", threadId }), ["claude-1"]],
    ["remove_project", () => ({ type: "remove_project", projectId: "workspace" }), ["claude-1"]],
    ["another model", () => ({ type: "set_provider", provider: "claude", model: "claude-fable-5-2" }), []],
  ])("on %s, closes the session or keeps it for the next turn", async (_name, message, expected) => {
    const { client, send, turnDone, closed } = setup(async () => {});
    send({ type: "send", text: "cut it" });
    await turnDone();
    send(message(client.state.threadId!));
    expect(closed).toEqual(expected);
  });
});

describe("app questions", () => {
  const ASKED: Question[] = [
    {
      question: "Which cut?",
      header: "Cut",
      options: [
        { label: "Short", description: "30 seconds" },
        { label: "Long", description: "2 minutes" },
      ],
      multiSelect: false,
    },
  ];

  async function awaitingAnswers() {
    const answers: (Answers | null)[] = [];
    const harness = setup(async (sink) => {
      answers.push(await sink.askQuestions(ASKED));
    });
    harness.send({ type: "send", text: "cut it" });
    await harness.client.until((state) => !!state.questions?.length);
    const waiting = () => harness.client.state.projects[0]!.threads.find((thread) => thread.id === harness.client.state.threadId)!.waiting;
    return { ...harness, answers, waiting, id: harness.client.state.questions![0]!.id };
  }

  it("waits for the user's answers, which go to the agent", async () => {
    const { client, send, turnDone, answers, waiting, id } = await awaitingAnswers();
    expect(client.state.questions).toMatchObject([{ questions: ASKED }]);
    expect(waiting()).toBe(true);
    send({ type: "answer", id, answers: { "Which cut?": "Short" } });
    await turnDone();
    expect(answers).toEqual([{ "Which cut?": "Short" }]);
    expect(client.state.questions).toEqual([]);
    expect(waiting()).toBe(false);
  });

  it.each<[string, unknown]>([
    ["a list", ["Short"]],
    ["not text", { "Which cut?": 1 }],
    ["for a question it didn't ask", { "Which song?": "Upbeat" }],
    ["missing", undefined],
  ])("ignores answers that are %s", async (_name, answers) => {
    const harness = await awaitingAnswers();
    harness.send({ type: "answer", id: harness.id, answers } as ClientMessage);
    harness.send({ type: "answer", id: "another", answers: { "Which cut?": "Short" } });
    harness.send({ type: "answer", id: harness.id, answers: null });
    await harness.turnDone();
    expect(harness.answers).toEqual([null]);
  });

  it("dismisses the questions when the turn stops", async () => {
    const { client, send, turnDone, answers } = await awaitingAnswers();
    send({ type: "stop" });
    expect(client.state.questions).toEqual([]);
    await turnDone();
    expect(answers).toEqual([null]);
  });

  it("keeps the questions waiting when switched to full access", async () => {
    const { send, turnDone, answers, id } = await awaitingAnswers();
    send({ type: "set_approval_mode", mode: "ask" });
    send({ type: "set_approval_mode", mode: "auto" });
    send({ type: "answer", id, answers: { "Which cut?": "Long" } });
    await turnDone();
    expect(answers).toEqual([{ "Which cut?": "Long" }]);
  });
});

describe("app chats", () => {
  it("keeps a turn that outlives its deleted thread out of every thread", async () => {
    const answers: boolean[] = [];
    const { client, send, allDone, store } = setup(async (sink) => {
      answers.push(await sink.requestApproval("Write", {}));
      sink.upsert({ id: "late", kind: "assistant", text: "late reply" });
      sink.notice("late notice");
      answers.push(await sink.requestApproval("Write", {}));
    });
    send({ type: "send", text: "go" });
    await client.until((state) => state.approvals.length > 0);
    const deleted = client.state.threadId!;
    send({ type: "delete_thread", threadId: deleted });
    await allDone();
    expect(answers).toEqual([false, false]);
    expect(client.state.threadId).not.toBe(deleted);
    expect(client.state.items).toEqual([]);
    expect(client.state.approvals).toEqual([]);
    expect(store.threads.get("workspace")!.size).toBe(0);
  });

  it("refuses a turn to an agent that's off, missing, or signed out once checked again", async () => {
    let claude: AgentProbe = { state: "signed_out", version: "2.1.316", account: null, message: "Run `claude auth login`." };
    let antigravity: AgentProbe = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed on this computer." };
    const checked: Provider[] = [];
    const probeAgent = async (provider: Provider): Promise<AgentProbe> => {
      checked.push(provider);
      if (provider === "claude") return claude;
      if (provider === "antigravity") return antigravity;
      return { state: "ready", version: "0.166.0", account: null };
    };
    const { client, send, turnDone, prompts } = setupWith({ probeAgent }, async () => {});
    await client.until((state) => !!state.agents?.every((agent) => agent.state !== "checking"));
    expect(checked.sort()).toEqual(["antigravity", "claude", "codex"]);

    // An uninstalled agent can't be selected as the thread's or default provider.
    send({ type: "set_provider", provider: "antigravity" });
    send({ type: "set_default_provider", provider: "antigravity" });
    expect(client.state.provider).toBe("claude");
    expect(client.state.defaultProvider).toBe("claude");
    expect(client.toasts.at(-1)).toContain("isn't installed");

    send({ type: "send", text: "cut it" });
    // Sent while the turn starts: it comes back too.
    send({ type: "send", text: "and the outro" });
    await client.until(() => client.refused.length === 1);
    // Checked once more in case it signed in since, then refused with how to sign in.
    expect(checked.filter((provider) => provider === "claude")).toHaveLength(2);
    expect(client.refused).toEqual(["cut it\n\nand the outro"]);
    expect(client.state.items).toEqual([]);
    expect(client.toasts.at(-1)).toContain('"claude auth login"');

    // Signed in since: the check before the turn finds it.
    claude = { state: "ready", version: "2.1.316", account: { plan: "Claude Max" } };
    send({ type: "send", text: "cut it" });
    await turnDone();
    expect(prompts).toEqual(["cut it"]);

    // Once Antigravity is installed, it can be picked as the thread's and default provider.
    antigravity = { state: "ready", version: "1.5.20", account: null };
    send({ type: "check_agents" });
    await client.until((state) => state.agents?.find((agent) => agent.provider === "antigravity")?.state === "ready");
    send({ type: "set_provider", provider: "antigravity" });
    expect(client.state.provider).toBe("antigravity");
    send({ type: "set_default_provider", provider: "antigravity" });
    expect(client.state.defaultProvider).toBe("antigravity");

    // A thread whose agent was turned off keeps it, and its turns are refused until it's back on or switched.
    send({ type: "set_provider", provider: "codex" });
    send({ type: "set_agent_enabled", provider: "codex", enabled: false });
    send({ type: "send", text: "shorter" });
    await client.until(() => client.refused.length === 2);
    expect(client.toasts.at(-1)).toContain("Settings → Agents");
    expect(client.state.provider).toBe("codex");
    expect(prompts).toEqual(["cut it"]);
  });

  it("handles install_agent, cancel_agent_install, and remove_agent_install with live progress broadcasts", async () => {
    let antigravity: AgentProbe = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed." };
    let installState: AgentInstall = {
      phase: "idle",
      percent: null,
      installedVersion: null,
      availableVersion: "1.5.20",
      canInstall: true,
      canRemove: false,
    };
    const listeners = new Set<() => void>();
    const emit = () => {
      for (const listener of listeners) listener();
    };
    let resolveRun!: (cancelled: boolean) => void;

    const { client, send } = setupWith(
      {
        probeAgent: async (provider) => (provider === "antigravity" ? antigravity : { state: "ready", version: "1.0.0", account: null }),
        agentInstallers: {
          antigravity: {
            state: () => installState,
            start: () =>
              new Promise<void>((resolve) => {
                installState = {
                  ...installState,
                  phase: "downloading",
                  percent: 42,
                  downloadedBytes: 18_400_000,
                  totalBytes: 44_000_000,
                };
                emit();
                resolveRun = (cancelled) => {
                  if (cancelled) {
                    installState = { ...installState, phase: "idle", percent: null, downloadedBytes: undefined, totalBytes: undefined };
                  } else {
                    installState = { phase: "idle", percent: null, installedVersion: "1.5.20", availableVersion: "1.5.20", canInstall: true, canRemove: true };
                    antigravity = { state: "ready", version: "1.5.20", account: null };
                  }
                  emit();
                  resolve();
                };
              }),
            cancel: () => resolveRun(true),
            remove: async () => {
              installState = { phase: "idle", percent: null, installedVersion: null, availableVersion: "1.5.20", canInstall: true, canRemove: false };
              antigravity = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed." };
              emit();
            },
            onChange: (listener) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
        },
      },
      async () => {},
    );
    const agy = () => client.state.agents?.find((agent) => agent.provider === "antigravity");
    await client.until(() => agy()?.state === "not_installed");

    // Bundled provider install is refused with a toast.
    send({ type: "install_agent", provider: "claude" });
    expect(client.toasts.at(-1)).toContain("doesn't support automatic installation");

    // Starting Antigravity install broadcasts downloading progress and blocks picking it while installing.
    send({ type: "install_agent", provider: "antigravity" });
    await client.until(() => agy()?.install?.phase === "downloading" && agy()?.install?.percent === 42);
    send({ type: "set_provider", provider: "antigravity" });
    expect(client.toasts.at(-1)).toContain("is installing");
    expect(client.state.provider).toBe("claude");

    // Cancelling returns cleanly to idle.
    send({ type: "cancel_agent_install", provider: "antigravity" });
    await client.until(() => agy()?.install?.phase === "idle");

    // Completing an install transitions Antigravity to ready, then removing returns it to not_installed.
    send({ type: "install_agent", provider: "antigravity" });
    await client.until(() => agy()?.install?.phase === "downloading");
    resolveRun(false);
    await client.until(() => agy()?.state === "ready" && agy()?.install?.installedVersion === "1.5.20");

    send({ type: "remove_agent_install", provider: "antigravity" });
    await client.until(() => agy()?.state === "not_installed" && agy()?.install?.canRemove === false);
  });

  it("runs a thread on the model and effort picked, from its next message and in the same conversation", async () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const { client, send, turnDone, sessions, resumeIds, choices } = setupWith({ probeAgent: listsModels, settings }, async () => {}, async () => {}, async () => {});
    await modelsListed(client);
    send({ type: "set_agent_defaults", provider: "codex", model: "gpt-5.6-terra", effort: "ultra" });
    expect(saved.agents?.codex).toEqual({ enabled: true, model: "gpt-5.6-terra", effort: "ultra" });

    send({ type: "set_provider", provider: "claude", model: "claude-fable-5-2", effort: "max" });
    expect(client.state).toMatchObject({ provider: "claude", model: "claude-fable-5-2", effort: "max" });
    send({ type: "send", text: "cut it" });
    await turnDone();

    // An effort the model doesn't take, or a model the CLI doesn't list, is refused and changes nothing.
    send({ type: "set_provider", provider: "claude", model: "claude-haiku-4-5-20251001", effort: "high" });
    send({ type: "set_provider", provider: "claude", model: "claude-opus-5-5", effort: "ultra" });
    send({ type: "set_provider", provider: "claude", model: "claude-opus-9" });
    send({ type: "set_agent_defaults", provider: "codex", model: "gpt-6-luna", effort: "ultra" });
    expect(client.toasts).toHaveLength(4);
    expect(client.state).toMatchObject({ model: "claude-fable-5-2", effort: "max" });

    // The model's own effort; the same session goes on.
    send({ type: "set_provider", provider: "claude", model: "claude-haiku-4-5-20251001" });
    send({ type: "send", text: "shorter" });
    await turnDone();
    expect(sessions).toEqual(["claude"]);

    // Another agent starts with what its new threads do, as the iPad app asks, without a model.
    send({ type: "set_provider", provider: "codex" });
    expect(client.state).toMatchObject({ provider: "codex", model: "gpt-5.6-terra", effort: "ultra" });
    send({ type: "send", text: "again" });
    await turnDone();
    expect(sessions).toEqual(["claude", "codex"]);
    expect(resumeIds).toEqual([undefined, undefined]);
    expect(choices).toEqual([
      { model: "claude-fable-5-2", effort: "max" },
      { model: "claude-haiku-4-5-20251001", effort: undefined },
      { model: "gpt-5.6-terra", effort: "ultra" },
    ]);
  });

  it("hides a model from the composer's menu but not from a thread on it, and never the one new threads start with", async () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const { client, send, turnDone, choices } = setupWith({ probeAgent: listsModels, settings }, async () => {});
    await modelsListed(client);
    const hidden = () => client.state.agents?.find((agent) => agent.provider === "claude")?.hiddenModels;

    // The CLI's default, then the model set for new threads: each refused in turn.
    send({ type: "set_model_hidden", provider: "claude", model: "claude-opus-5-5", hidden: true });
    send({ type: "set_agent_defaults", provider: "claude", model: "claude-haiku-4-5-20251001" });
    send({ type: "set_model_hidden", provider: "claude", model: "claude-haiku-4-5-20251001", hidden: true });
    expect(client.toasts).toHaveLength(2);
    expect(hidden()).toEqual([]);

    send({ type: "set_provider", provider: "claude", model: "claude-fable-5-2", effort: "max" });
    send({ type: "set_model_hidden", provider: "claude", model: "claude-fable-5-2", hidden: true });
    expect(hidden()).toEqual(["claude-fable-5-2"]);
    expect(saved.agents?.claude).toEqual({ enabled: true, model: "claude-haiku-4-5-20251001", hiddenModels: ["claude-fable-5-2"] });
    // The thread on it keeps it, and can still change its effort.
    expect(client.state).toMatchObject({ model: "claude-fable-5-2", effort: "max" });
    send({ type: "set_provider", provider: "claude", model: "claude-fable-5-2", effort: "low" });
    send({ type: "send", text: "cut it" });
    await turnDone();
    expect(choices).toEqual([{ model: "claude-fable-5-2", effort: "low" }]);

    // Picking it for new threads shows it again.
    send({ type: "set_agent_defaults", provider: "claude", model: "claude-fable-5-2" });
    expect(hidden()).toEqual([]);
  });

  it("stars models of different agents in the order they were starred, and keeps them across a restart", async () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const first = setupWith({ probeAgent: listsModels, settings });
    await modelsListed(first.client);
    const favorites = (state: AppState) => Object.fromEntries((state.agents ?? []).map((agent) => [agent.provider, agent.favoriteModels]));

    first.send({ type: "set_model_favorite", provider: "codex", model: "gpt-5.6-terra", favorite: true });
    first.send({ type: "set_model_favorite", provider: "claude", model: "claude-haiku-4-5-20251001", favorite: true });
    first.send({ type: "set_model_favorite", provider: "claude", model: "claude-fable-5-2", favorite: true });
    first.send({ type: "set_model_favorite", provider: "claude", model: "claude-opus-5-5", favorite: true });
    first.send({ type: "set_model_favorite", provider: "claude", model: "claude-fable-5-2", favorite: false });
    const starred = { claude: ["claude-haiku-4-5-20251001", "claude-opus-5-5"], codex: ["gpt-5.6-terra"], antigravity: [] };
    expect(favorites(first.client.state)).toEqual(starred);
    expect(saved.agents).toEqual({
      claude: { enabled: true, favoriteModels: ["claude-haiku-4-5-20251001", "claude-opus-5-5"] },
      codex: { enabled: true, favoriteModels: ["gpt-5.6-terra"] },
      antigravity: { enabled: true },
    });
    expect(first.client.toasts).toEqual([]);
    first.disconnect();

    const second = setupWith({ settings });
    expect(favorites(second.client.state)).toEqual(starred);
  });

  it("starts a fresh session when the provider changes, and only then", async () => {
    const { client, send, sessions } = setup();
    send({ type: "set_provider", provider: "claude" });
    send({ type: "set_provider", provider: "codex" });
    expect(sessions).toEqual(["claude", "codex"]);
    expect(client.state.provider).toBe("codex");
  });

  it("keeps the chat going when the provider changes, giving the new agent a summary", async () => {
    const { client, send, turnDone, prompts } = setup(
      async (sink) => {
        sink.upsert({ id: "a", kind: "assistant", text: "Built AI - Cut." });
        sink.context({ usedTokens: 40_000, maxTokens: 1_000_000, cacheExpiresAt: null });
      },
      async () => {},
    );
    send({ type: "send", text: "cut it" });
    await turnDone();
    send({ type: "set_provider", provider: "codex" });
    expect(client.state.context).toBeNull();
    expect(client.state.items.at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("Switched to Codex") });

    send({ type: "send", text: "shorter" });
    await turnDone();
    expect(prompts[1]).toMatch(/^<earlier_conversation>\n.*\nUser: cut it\nAssistant: Built AI - Cut\.\n<\/earlier_conversation>\n\nshorter$/);
    expect(client.state.items.map((item) => item.kind)).toEqual(["user", "assistant", "notice", "user"]);
  });

  it("compacts on request, and before a message when the user asks", async () => {
    const compacted = async (sink: TurnSink) => {
      sink.notice("Compacted.");
      sink.context({ usedTokens: 9_000, maxTokens: 1_000_000, cacheExpiresAt: null });
    };
    const { client, send, turnDone, prompts } = setup(async () => {}, compacted, compacted, async () => {});
    // Nothing to compact before the first turn.
    send({ type: "compact" });
    expect(client.state.busy).toBe(false);

    send({ type: "send", text: "one" });
    await turnDone();
    send({ type: "compact" });
    await turnDone();
    expect(client.state.context).toMatchObject({ usedTokens: 9_000 });
    send({ type: "send", text: "two", compactFirst: true });
    await turnDone();
    expect(prompts).toEqual(["one", "/compact", "/compact", "two"]);
    expect(client.state.items.map((item) => (item.kind === "user" ? item.text : item.kind))).toEqual(["one", "notice", "two", "notice"]);
  });

  it("gives a client that connects mid-turn the same state", async () => {
    const { open, opened } = gate();
    const { app, client, send, turnDone } = setup(async (sink) => {
      sink.upsert({ id: "a1", kind: "assistant", text: "partial" });
      await opened;
    });
    send({ type: "send", text: "go" });
    const late = testClient();
    app.connect(late);
    expect(late.state).toEqual(client.state);
    open();
    await turnDone();
    await late.until((state) => !state.busy);
    expect(late.state).toEqual(client.state);
  });
});

describe("a video from its brief", () => {
  function newVideo(options: HarnessOptions = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-video-"));
    const footage = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-footage-"));
    const store = memoryProjectStore([{ project: { ...workspaceProject, dir } }]);
    const harness = setupWith({ store, ...options }, async () => {}, async () => {});
    const files = () => fs.readdirSync(dir).sort();
    const start = (brief: Partial<VideoBrief> = {}) => harness.send({ type: "start_video", brief: { title: "Roastery", footage, concept: "Warm.\r\nShort.", script: "One. Two three.", ...brief } });
    return { ...harness, dir, footage, files, start };
  }

  it("is written to PROJECT.md and SCRIPT.md, and made without asking", async () => {
    const { client, dir, footage, start, turnDone, prompts, store } = newVideo();
    start();
    await client.until((state) => state.items.length > 0);
    await turnDone();
    expect(fs.readFileSync(path.join(dir, "PROJECT.md"), "utf8")).toBe(
      `# Roastery\n\n## Brief\nWarm.\nShort.\n\nScript: SCRIPT.md in the working folder, 3 words.\n\n## Footage\n- ${footage}\n`,
    );
    expect(fs.readFileSync(path.join(dir, "SCRIPT.md"), "utf8")).toBe("One. Two three.\n");
    expect(prompts).toEqual(['Make the first cut of "Roastery" on your own. The brief is in PROJECT.md.']);
    expect(client.state.projects[0]).toMatchObject({ autonomous: true, threads: [{ title: "Roastery" }] });
    expect([...store.projects.values()][0]!.autonomous).toBe(true);
  });

  it("needs only a title and a footage folder", async () => {
    const { client, dir, footage, files, start, turnDone } = newVideo();
    start({ concept: "", script: "" });
    await client.until((state) => state.items.length > 0);
    await turnDone();
    expect(files()).toEqual(["PROJECT.md"]);
    expect(fs.readFileSync(path.join(dir, "PROJECT.md"), "utf8")).toBe(`# Roastery\n\n## Footage\n- ${footage}\n`);
  });

  it.each([
    [{ title: " " }, /title/],
    [{ footage: "" }, /folder with the footage/],
    [{ footage: path.join(os.tmpdir(), "linker-edit-no-such-folder") }, /no folder/],
    [{ footage: "relative" }, /isn't a folder/],
    [{ concept: "x".repeat(4_001) }, /concept can be up to 4,000/],
  ] as const)("is refused when %j", async (brief, reason) => {
    const { client, files, start, app } = newVideo();
    start(brief);
    expect(client.toasts.at(-1)).toMatch(reason);
    expect(app.busy()).toBe(false);
    expect(files()).toEqual([]);
  });

  it("never replaces a project's own file", () => {
    const { client, dir, start, app } = newVideo();
    fs.writeFileSync(path.join(dir, "PROJECT.md"), "Mine.");
    start();
    expect(client.toasts.at(-1)).toMatch(/already has a PROJECT.md/);
    expect(app.busy()).toBe(false);
    expect(fs.readFileSync(path.join(dir, "PROJECT.md"), "utf8")).toBe("Mine.");
  });

  it("leaves nothing behind when the turn is refused, so it can be started again", async () => {
    let open = "Another";
    const { client, files, start, turnDone, prompts, store } = newVideo({
      store: memoryProjectStore([
        { project: { ...workspaceProject, dir: fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-video-")), link: { kind: "cloud", name: "Roastery", projectId: "r" } } },
      ]),
      checkResolve: async () => connected(open, open),
    });
    const { dir } = [...store.projects.values()][0]!;
    start();
    await client.until(() => client.toasts.length > 0);
    await turnDone();
    expect(client.toasts.at(-1)).toMatch(/Resolve has "Another" open/);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(client.state.projects[0]!.autonomous).toBe(false);
    open = "r";
    start();
    await client.until((state) => state.items.length > 0);
    await turnDone();
    expect(prompts).toHaveLength(1);
    expect(fs.readdirSync(dir).sort()).toEqual(["PROJECT.md", "SCRIPT.md"]);
    expect(files()).toEqual([]);
  });
});

describe("app restarts", () => {
  it("keeps the thread and continues the provider's conversation", async () => {
    const store = memoryProjectStore([{ project: workspaceProject }]);
    const first = setupWith({ store, probeAgent: listsModels }, async (sink) => {
      sink.upsert({ id: "a", kind: "assistant", text: "Built AI - Cut." });
      sink.context({ usedTokens: 40_000, maxTokens: 1_000_000, cacheExpiresAt: "2026-11-08T12:00:00.000Z" });
    });
    await modelsListed(first.client);
    first.send({ type: "set_provider", provider: "claude", model: "claude-fable-5-2", effort: "high" });
    first.send({ type: "send", text: "cut it" });
    await first.turnDone();

    // Its model runs again before the CLI has listed it, and after it stopped listing it.
    const second = setupWith({ store }, async () => {});
    // Each start checks the agents again, at its own time.
    expect(second.client.state).toEqual({ ...first.client.state, resolve: { state: "checking" }, agents: second.client.state.agents });
    expect(second.client.state).toMatchObject({ model: "claude-fable-5-2", effort: "high" });
    expect(second.resumeIds).toEqual(["claude-1"]);
    expect(second.dirs).toEqual(["/work"]);
    second.send({ type: "send", text: "shorter" });
    await second.turnDone();
    expect(second.prompts).toEqual(["shorter"]);
    expect(second.choices).toEqual([{ model: "claude-fable-5-2", effort: "high" }]);

    // A new thread starts empty and isn't saved until it has a message; asking again reuses it.
    second.send({ type: "new_thread", projectId: "workspace" });
    const fresh = second.client.state.threadId;
    expect(second.client.state).toMatchObject({ items: [], context: null });
    second.send({ type: "new_thread", projectId: "workspace" });
    expect(second.client.state.threadId).toBe(fresh);
    expect([...store.threads.get("workspace")!.values()]).toMatchObject([{ title: "cut it", resumeId: "claude-1" }]);
  });

  it("saves the user's messages as they're sent, so a crash mid-turn loses none, and says which the agent never read", async () => {
    const { open, opened } = gate();
    const { client, send, turnDone, store } = setup(() => opened);
    send({ type: "send", text: "cut the silences" });
    await client.until((state) => state.busy);
    await vi.waitFor(() =>
      expect([...store.threads.get("workspace")!.values()]).toMatchObject([{ items: [{ kind: "user", text: "cut the silences" }] }]),
    );
    send({ type: "send", text: "keep the logo" });
    // Started again while the turn ran: nothing reads the steer now.
    const second = setupWith({ store });
    expect(second.client.state.items).toMatchObject([{ text: "cut the silences" }, { text: "keep the logo", steer: "unread" }]);
    open();
    await turnDone();
  });

  it("starts a new conversation with a summary when the earlier one can't be continued", async () => {
    const store = memoryProjectStore([
      { project: workspaceProject, threads: [savedThread({ resumeId: "gone", items: [{ id: "1", kind: "user", text: "cut it" }] })] },
    ]);
    const { client, send, turnDone, resumeIds, prompts, closed } = setupWith(
      { store },
      async () => {
        throw new Error("No conversation found");
      },
      async (sink) => sink.upsert({ id: "a", kind: "assistant", text: "Done." }),
    );
    send({ type: "send", text: "shorter" });
    await turnDone();
    expect(resumeIds).toEqual(["gone", undefined]);
    expect(closed).toEqual(["claude-1"]);
    expect(prompts[0]).toBe("shorter");
    expect(prompts[1]).toMatch(/User: cut it\n<\/earlier_conversation>\n\nshorter$/);
    expect(client.state.items.filter((item) => item.kind === "notice")).toMatchObject([
      { tone: "info", text: expect.stringContaining("Couldn't continue the earlier conversation (No conversation found)") },
    ]);
    expect(store.threads.get("workspace")!.get("thread-1")?.resumeId).toBe("claude-2");
  });
});

const EARLIER_CUT: HistoryEntry = {
  commit: "9f8e7d6",
  date: "2026-11-07T10:00:00+01:00",
  author: "Claude",
  agent: "claude",
  subject: "Earlier cut",
  prompt: "Earlier cut",
  actions: [],
  changes: [],
  thread: null,
  timelines: [],
  graphics: [],
};

describe("app edit history", () => {
  function withHistory(...scripts: Script[]) {
    const history = fakeHistory({
      record: async (turn) => {
        history.records.push(turn);
        return turn ? { commit: "abc1234", changes: ['"AI - Cut": new timeline, 3 clips, 0:10'] } : null;
      },
      recentContext: async () => "9f8e7d6 2026-11-07 10:00 Claude: Earlier cut",
      log: async () => [{ ...EARLIER_CUT, commit: `c${history.records.length}` }],
    });
    const store = memoryProjectStore([{ project: { ...workspaceProject, link: { kind: "local", name: "Doc", projectId: "doc-id" } } }]);
    const harness = setupWith({ store, checkResolve: async () => connected("Doc", "doc-id"), history }, ...scripts);
    return { ...harness, records: history.records };
  }

  it("saves before every turn and after a turn that changed Resolve, with what the agent did", async () => {
    const { app, client, send, turnDone, records, prompts } = withHistory(
      async (sink) => {
        sink.upsert({ id: "w", kind: "tool", name: "mcp__linker__create_timeline", input: { name: "Cut" }, status: "running" });
        sink.upsert({ id: "r", kind: "tool", name: "mcp__linker__list_timelines", input: {}, status: "done" });
        sink.upsert({ id: "w", status: "done" });
        sink.upsert({ id: "a", kind: "assistant", text: "Built AI - Cut." });
      },
      async (sink) => {
        sink.upsert({ id: "r2", kind: "tool", name: "mcp__linker__list_timelines", input: {}, status: "done" });
      },
    );
    await app.refreshResolve();
    send({ type: "send", text: "cut it" });
    await turnDone();
    send({ type: "send", text: "what is on it?" });
    await turnDone();

    expect(records).toEqual([
      undefined,
      {
        provider: "claude",
        prompt: "cut it",
        actions: ['create_timeline {"name":"Cut"}'],
        summary: "Built AI - Cut.",
        thread: client.state.threadId,
      },
      undefined,
    ]);
    expect(prompts[0]).toMatch(/^<edit_history>\n.*\n9f8e7d6 2026-11-07 10:00 Claude: Earlier cut\n<\/edit_history>\n\ncut it$/);
    expect(prompts[1]).toBe("what is on it?");
    expect(client.state.items.filter((item) => item.kind === "notice")).toMatchObject([
      { tone: "info", text: 'Saved to edit history (abc1234): "AI - Cut": new timeline, 3 clips, 0:10' },
    ]);
    expect(client.state.projects[0]).toMatchObject({ name: "Doc", open: true });
  });

  it("sends the history on request and to every client after each save", async () => {
    const { app, client, send, turnDone } = withHistory(async (sink) => {
      sink.upsert({ id: "w", kind: "tool", name: "mcp__linker__create_timeline", input: {}, status: "done" });
    });
    send({ type: "load_history" });
    await app.refreshResolve();
    send({ type: "send", text: "cut it" });
    await turnDone();
    expect(client.histories.map((entries) => entries.map((entry) => entry.commit))).toEqual([["c0"], ["c2"]]);
  });

  it.each<[string, (threadId: string) => ClientMessage]>([
    ["its thread was deleted", (threadId) => ({ type: "delete_thread", threadId })],
    ["its project was removed", () => ({ type: "remove_project", projectId: "workspace" })],
  ])("still saves a turn's Resolve changes after %s", async (_name, message) => {
    const { open, opened } = gate();
    const { app, client, send, allDone, records } = withHistory(async (sink) => {
      sink.upsert({ id: "w", kind: "tool", name: "mcp__linker__create_timeline", input: {}, status: "running" });
      await opened;
    });
    await app.refreshResolve();
    send({ type: "send", text: "cut it" });
    await client.until((state) => state.items.some((item) => item.id === "w"));
    send(message(client.state.threadId!));
    open();
    await allDone();
    expect(records.at(-1)).toMatchObject({ prompt: "cut it", actions: ["create_timeline"] });
  });
});

describe("app preview", () => {
  /** A renderer the test drives: each render waits for events the test emits. */
  function fakeRenderer() {
    const renders: { timelineId: string | null; emit: (event: PreviewEvent) => void; stopped: boolean }[] = [];
    const renderer: PreviewRenderer = {
      render(timelineId, onEvent) {
        const render = { timelineId, emit: onEvent, stopped: false };
        renders.push(render);
        return { stop: () => ((render.stopped = true), onEvent({ event: "error", message: "Preview stopped.", stopped: true })) };
      },
      file: () => null,
      still: async () => ({ data: Buffer.from("png"), type: "image/png" }),
    };
    return { renderer, renders };
  }

  it("renders a timeline, reports progress and serves the result, outdated once Resolve is saved again", async () => {
    const { renderer, renders } = fakeRenderer();
    const { app, client, send, turnDone } = setupWith(
      {
        store: memoryProjectStore([{ project: { ...workspaceProject, link: { kind: "local", name: "Doc", projectId: null } } }]),
        preview: renderer,
        checkResolve: async () => connected("Doc"),
        history: fakeHistory(),
      },
      async (sink) => {
        sink.upsert({ id: "w", kind: "tool", name: "mcp__linker__create_timeline", input: {}, status: "done" });
      },
    );
    await app.refreshResolve();
    send({ type: "render_preview", timelineId: "t1" });
    expect(client.state.preview).toEqual({ state: "rendering", timeline: null, percent: 0 });

    // Resolve does one thing at a time: no turn while a render runs, and no second render.
    send({ type: "send", text: "cut it" });
    send({ type: "render_preview" });
    expect(client.state.items).toEqual([]);
    expect(renders).toHaveLength(1);
    await expect(app.timelineStill(client.state.projectId, "t1", 2)).rejects.toThrow("Resolve is busy");

    renders[0]!.emit({ event: "start", timeline: { id: "t1", name: "AI - Cut" } });
    renders[0]!.emit({ event: "progress", percent: 40 });
    expect(client.state.preview).toEqual({ state: "rendering", timeline: { id: "t1", name: "AI - Cut" }, percent: 40 });
    renders[0]!.emit({ event: "done", file: "/previews/preview-1.mp4" });
    expect(client.state.preview).toMatchObject({ state: "ready", url: "/preview/preview-1.mp4", outdated: false });
    expect(await app.timelineStill(client.state.projectId, "t1", 2)).toEqual({ data: Buffer.from("png"), type: "image/png" });

    send({ type: "send", text: "cut it" });
    await turnDone();
    expect(client.state.preview).toMatchObject({ state: "ready", outdated: true });
  });

  it("stops a render and shows failures", () => {
    const { renderer, renders } = fakeRenderer();
    const { client, send } = setupWith({ preview: renderer });
    send({ type: "render_preview" });
    send({ type: "stop_preview" });
    expect(renders[0]).toMatchObject({ timelineId: null, stopped: true });
    expect(client.state.preview).toEqual({ state: "idle" });

    send({ type: "render_preview" });
    renders[1]!.emit({ event: "error", message: "Resolve has no timeline open." });
    expect(client.state.preview).toEqual({ state: "error", message: "Resolve has no timeline open." });
  });
});

describe("app projects", () => {
  const linked = (name: string, projectId: string | null, fields: Partial<SavedProject> = {}): SavedProject => ({
    id: name.toLowerCase(),
    dir: `/projects/${name}`,
    name: null,
    kind: "video",
    link: { kind: "local", name, projectId },
    local: {},
    icon: null,
    pinned: false,
    archived: false,
    ...fields,
  });

  /** Resolve's status, changed by the test as the user switches projects in Resolve. */
  function resolveWith(status: ResolveStatus) {
    const current = { status };
    return { current, checkResolve: async () => current.status };
  }

  it("shows a preview only in its own project's threads", () => {
    const preview: PreviewRenderer = { render: () => ({ stop() {} }), file: () => null, still: async () => ({ data: Buffer.from("png"), type: "image/png" }) };
    const { client, send } = setupWith({
      store: memoryProjectStore([{ project: linked("Interview", null) }, { project: linked("Promo", null) }]),
      preview,
    });
    expect(client.state.projectId).toBe("interview");
    send({ type: "render_preview" });
    expect(client.state.preview).toMatchObject({ state: "rendering" });
    send({ type: "new_thread", projectId: "promo" });
    expect(client.state.preview).toEqual({ state: "idle" });
    expect(client.state.blocked?.message).toMatch(/rendering a preview/);
  });

  it("doesn't preview another Resolve project as this project's", async () => {
    const renders: (string | null)[] = [];
    const preview: PreviewRenderer = { render: (id) => (renders.push(id), { stop() {} }), file: () => null, still: async () => ({ data: Buffer.from("png"), type: "image/png" }) };
    const { app, client, send } = setupWith({
      store: memoryProjectStore([{ project: linked("Interview", "int-id") }]),
      checkResolve: async () => connected("Promo", "promo-id"),
      history: fakeHistory({ timeline: async () => ({ id: "t1" }) as PlayableTimeline }),
      preview,
    });
    await app.refreshResolve();
    send({ type: "render_preview", timelineId: "t1" });
    expect(renders).toEqual([]);
    expect(client.toasts).toEqual([expect.stringContaining('Resolve has "Promo" open')]);
    await expect(app.playableTimeline("interview", null, null)).rejects.toThrow('Resolve has "Promo" open');
    await expect(app.timelineStill("interview", "t1", 2)).rejects.toThrow('Resolve has "Promo" open');
    // A saved version comes from the edit history, not from Resolve.
    expect(await app.playableTimeline("interview", "t1", "abc1234")).toEqual({ id: "t1" });
  });

  it("refuses a turn while Resolve has another project open, and runs it once the project is open", async () => {
    const resolve = resolveWith(connected("Promo", "promo-id"));
    const { app, client, send, turnDone, prompts } = setupWith(
      { store: memoryProjectStore([{ project: linked("Interview", "int-id") }]), checkResolve: resolve.checkResolve },
      async () => {},
    );
    await app.refreshResolve();
    expect(client.state.blocked).toEqual({
      message: 'Resolve has "Promo" open, not this project\'s "Interview". Open "Interview" in Resolve to continue.',
      canOpen: false,
    });
    expect(client.state.projects[0]).toMatchObject({ name: "Interview", open: false });

    send({ type: "send", text: "cut it" });
    await client.until(() => client.refused.length > 0);
    expect(client.refused).toEqual(["cut it"]);
    expect(client.toasts).toEqual([client.state.blocked!.message]);
    expect(prompts).toEqual([]);
    expect(client.state.items).toEqual([]);

    resolve.current.status = connected("Interview", "int-id");
    send({ type: "send", text: "cut it" });
    await client.until((state) => state.items.length > 0);
    await turnDone();
    expect(prompts).toEqual(["cut it"]);
    expect(client.state.blocked).toBeNull();
  });

  it("never links a project to the one open in Resolve, and offers to add one that no project has yet", async () => {
    const store = memoryProjectStore([{ project: linked("Doc", "doc-id") }, { project: { ...workspaceProject } }]);
    const resolve = resolveWith(connected("Doc", "doc-id"));
    const { app, client, send } = setupWith({ store, checkResolve: resolve.checkResolve });
    await app.refreshResolve();
    expect(client.state.projectId).toBe("doc");
    send({ type: "new_thread", projectId: "workspace" });
    expect(client.state.blocked?.message).toBe(
      'Resolve has "Doc" open, which belongs to the project "Doc". Switch to that project, or open another one in Resolve.',
    );
    send({ type: "send", text: "cut it" });
    await client.until(() => client.refused.length > 0);

    // One opened in Resolve itself is added as a project, with a folder of its own.
    resolve.current.status = connected("Promo", "promo-id");
    await app.refreshResolve();
    expect(client.state.blocked).toMatchObject({ canOpen: false, addOpen: true });
    send({ type: "send", text: "cut it" });
    await client.until(() => client.refused.length > 1);
    expect(store.projects.get("workspace")?.link).toBeNull();
  });

  it("lets one thread work in Resolve at a time", async () => {
    const { open, opened } = gate();
    const { client, send, allDone, prompts } = setup(
      () => opened,
      async () => {},
    );
    send({ type: "send", text: "first" });
    await client.until((state) => state.items.length > 0);
    send({ type: "new_thread", projectId: "workspace" });
    expect(client.state.blocked).toEqual({ message: 'Claude is working in "first". One thread works in Resolve at a time.', canOpen: false });
    send({ type: "send", text: "second" });
    expect(client.refused).toEqual(["second"]);
    open();
    await allDone();
    send({ type: "send", text: "second" });
    await allDone();
    expect(prompts).toEqual(["first", "second"]);
  });

  it("learns the project's id when it is open, and follows a rename in Resolve", async () => {
    const resolve = resolveWith(connected("Doc", "doc-id"));
    const history = fakeHistory();
    const store = memoryProjectStore([{ project: linked("Doc", null) }]);
    const { app, client } = setupWith({ store, history, checkResolve: resolve.checkResolve });
    await app.refreshResolve();
    expect(store.projects.get("doc")?.link).toEqual({ kind: "local", name: "Doc", projectId: "doc-id" });

    resolve.current.status = connected("Doc v2", "doc-id");
    await app.refreshResolve();
    expect(store.projects.get("doc")?.link).toEqual({ kind: "local", name: "Doc v2", projectId: "doc-id" });
    expect(history.commits).toEqual(['Link to Resolve project "Doc"', 'Resolve project renamed to "Doc v2"']);
    expect(client.state.projects[0]).toMatchObject({ name: "Doc v2", open: true });
  });

  it("adds projects from Resolve and its database once each, and a Blackmagic Cloud project while it is open in Resolve", async () => {
    const store = memoryProjectStore([{ project: { ...workspaceProject } }]);
    const resolve = resolveWith(connected("Promo", "promo-id"));
    const { app, client, send } = setupWith({ store, checkResolve: resolve.checkResolve });
    await app.refreshResolve();

    send({ type: "add_project", source: { kind: "open", parent: PARENT } });
    expect(client.state.projectId).toBe("project-1");
    expect(client.state.projects[1]).toMatchObject({
      name: "Promo",
      link: { kind: "local", name: "Promo", projectId: "promo-id" },
      local: { database: { type: "Disk", name: "Local Database" } },
      open: true,
    });
    send({ type: "add_project", source: { kind: "open", parent: PARENT } });
    expect(client.toasts).toEqual(['"Promo" is already in Linker-Edit.']);

    resolve.current.status = connected("Client X", "cx-id", { type: "Cloud", name: "Studio" });
    await app.refreshResolve();
    send({ type: "add_project", source: { kind: "open", parent: PARENT } });
    send({ type: "add_project", source: { kind: "library", name: " ", folder: [], database: null, parent: PARENT } });
    expect(client.toasts.at(-1)).toBe("Pick a project.");
    send({
      type: "add_project",
      source: { kind: "library", name: "Old", folder: ["2025"], database: { type: "PostgreSQL", name: "Team", host: "10.0.0.5" }, parent: PARENT },
    });
    expect(client.state.projects.slice(2)).toMatchObject([
      { name: "Client X", link: { kind: "cloud", projectId: "cx-id" }, local: { database: { type: "Cloud", name: "Studio" } } },
      { name: "Old", link: { kind: "network" }, local: { folder: ["2025"], database: { name: "Team" } } },
    ]);
    expect(store.projects.size).toBe(4);
  });

  it("makes a new project in Resolve on the user's click, and adds it", async () => {
    const resolve = resolveWith(connected("Promo", "promo-id"));
    const made: string[] = [];
    let finish: (error?: Error) => void = () => {};
    const { app, client, send, store } = setupWith({
      store: memoryProjectStore([{ project: linked("Promo", "promo-id") }]),
      checkResolve: resolve.checkResolve,
      resolveProjects: {
        library: async () => ({ database: null, databases: [], projects: [] }),
        exportProject: neverCreates,
        relinkMedia: neverCreates,
        start: async () => false,
        open: neverCreates,
        create: async (name) => {
          made.push(name);
          await new Promise<void>((done, fail) => (finish = (error) => (error ? fail(error) : done())));
          resolve.current.status = connected(name, "made-id");
          return { project: { name, id: "made-id" }, database: { type: "Disk", name: "Local Database" }, folder: [] };
        },
      },
    });
    const make = (name: string, parent = PARENT) => send({ type: "add_project", source: { kind: "new", name, parent } });
    make("  ");
    expect(client.toasts.at(-1)).toBe("Give the project a name.");
    // A folder that isn't there is refused before Resolve makes anything.
    const gone = path.join(PARENT, "linker-edit-no-such-folder");
    make("Roastery", gone);
    expect(client.toasts.at(-1)).toBe(`There is no folder ${gone} on ${os.hostname()}.`);
    expect(made).toEqual([]);
    make("Roastery");
    make("Another");
    expect(client.toasts.at(-1)).toMatch(/Resolve is busy/);
    finish(new Error("Resolve is rendering."));
    await client.until(() => client.toasts.includes(`Couldn't make "Roastery" in Resolve: Resolve is rendering.`));
    await client.until((state) => state.blocked === null);
    expect(store.projects.size).toBe(1);

    make("Roastery");
    finish();
    await client.until((state) => state.projects.length === 2);
    expect(made).toEqual(["Roastery", "Roastery"]);
    expect(client.state.projects[1]).toMatchObject({ name: "Roastery", dir: `${PARENT}/1`, link: { kind: "local", name: "Roastery", projectId: "made-id" } });
    expect(client.state.projectId).toBe(client.state.projects[1]!.id);

    // A page closed meanwhile gets nothing more; the project is added all the same.
    const sent: unknown[] = [];
    const leaving = { send: (data: string) => void sent.push(data) };
    const leave = app.connect(leaving);
    app.handleMessage(leaving, { type: "add_project", source: { kind: "new", name: "Later", parent: PARENT } });
    await client.until((state) => /Making "Later"/.test(state.blocked?.message ?? ""));
    leave();
    const before = sent.length;
    finish();
    await client.until((state) => state.projects.length === 3);
    app.setUpdate("9.9.9");
    expect(sent).toHaveLength(before);
  });

  describe("a turn that starts Resolve", () => {
    function closedResolve(project: SavedProject, opensAs: ResolveStatus) {
      const resolve = resolveWith({ state: "not_running" });
      const opens: unknown[] = [];
      const ran: string[] = [];
      const results: { text: string; isError: boolean }[] = [];
      const history = fakeHistory();
      let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
      const harness = setupWith(
        {
          store: memoryProjectStore([{ project }]),
          checkResolve: resolve.checkResolve,
          history,
          resolveTools: async (tool) => (ran.push(tool), { text: tool }),
          backupProject: async () => "backup.drp",
          resolveProjects: {
            library: async () => ({ database: null, databases: [], projects: [] }),
            exportProject: neverCreates,
            relinkMedia: neverCreates,
            create: neverCreates,
            start: async () => {
              resolve.current.status = opensAs;
              return true;
            },
            open: async (link, _local, options) => {
              opens.push([link.name, options?.onlyIfIdle]);
              resolve.current.status = opensAs;
              return { project: { name: link.name, id: "int-id" }, database: null, folder: null };
            },
          },
        },
        async () => {
          for (const tool of ["create_timeline", "start_resolve", "create_timeline"]) results.push(await call(tool, {}));
        },
      );
      call = harness.app.resolveTool;
      return { ...harness, opens, ran, results, history };
    }

    it("opens the thread's own project, saves the user's changes and goes on, without asking in supervised mode", async () => {
      const { send, client, turnDone, opens, ran, results, history } = closedResolve(linked("Interview", "int-id"), connected("Interview", "int-id"));
      send({ type: "set_approval_mode", mode: "ask" });
      send({ type: "send", text: "cut it" });
      await client.until((state) => state.approvals.length > 0);
      expect(client.state.approvals).toMatchObject([{ tool: "mcp__linker__create_timeline" }]);
      expect(history.records).toEqual([undefined]);
      send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
      await turnDone();
      expect(opens).toEqual([["Interview", true]]);
      expect(results).toEqual([
        { text: "Resolve isn't running. Start it with start_resolve.", isError: true },
        { text: 'Resolve is running with "Interview" open.', isError: false },
        { text: "create_timeline", isError: false },
      ]);
      expect(ran).toEqual(["create_timeline"]);
    });

    it("changes nothing when Resolve ends up with another project, or the folder has none yet", async () => {
      const other = closedResolve(linked("Interview", "int-id"), connected("Promo", "promo-id"));
      other.send({ type: "send", text: "cut it" });
      await other.turnDone();
      expect(other.results.slice(1).map((result) => result.text)).toEqual(Array(2).fill(expect.stringContaining('Resolve has "Promo" open')));

      const unlinked = closedResolve({ ...workspaceProject }, connected("Promo", "promo-id"));
      unlinked.send({ type: "send", text: "cut it" });
      await unlinked.turnDone();
      expect(unlinked.opens).toEqual([]);
      expect(unlinked.results.at(-1)).toMatchObject({ isError: true });
      expect([...other.ran, ...unlinked.ran]).toEqual([]);
    });
  });

  describe("a turn that starts while Resolve doesn't answer", () => {
    const interview = linked("Interview", "int-id");
    const hung: ResolveStatus = { state: "unreachable", hint: "Resolve didn't answer in time." };

    /** Resolve hangs until answer() ends the look at it; the agent then tries a change through a tool, and as Claude's own script does. */
    async function hangingResolve(project: SavedProject, before: ResolveStatus) {
      let look = Promise.resolve(before);
      const events: string[] = [];
      const results: { text: string; isError: boolean }[] = [];
      let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
      const harness = setupWith(
        {
          store: memoryProjectStore([{ project }]),
          checkResolve: () => look,
          history: fakeHistory({ record: async (turn) => (events.push(turn ? "agent's save" : "user's save"), null) }),
          resolveTools: async (tool) => (events.push(tool), { text: tool }),
          backupProject: async () => (events.push("backup"), "backup.drp"),
        },
        async (sink) => {
          sink.upsert({ id: "w", kind: "tool", name: "mcp__linker__create_timeline", input: {}, status: "running" });
          results.push(await call("create_timeline", {}));
          await sink.backup!().then(() => events.push("run_script"), (error: Error) => results.push({ text: error.message, isError: true }));
        },
      );
      call = harness.app.resolveTool;
      await harness.app.refreshResolve();
      let answer!: (status: ResolveStatus) => void;
      look = new Promise((resolve) => (answer = resolve));
      return { ...harness, answer, events, results };
    }

    async function stuckScripts(): Promise<ResolveStatus> {
      const { connection } = fakeConnection({
        tool: async () => JSON.stringify({ running: true }),
        script: () => {
          throw new ResolveError("timeout", "Script timed out after 10s.");
        },
      });
      return checkResolve(connection);
    }

    it.each([
      ["hangs", async () => hung],
      ["is stuck on scripts", stuckScripts],
    ])("sends the message at once when Resolve %s, and the first change waits for it, after the user's own are saved", async (_name, before) => {
      const { client, send, turnDone, prompts, answer, events, results } = await hangingResolve(interview, await before());
      send({ type: "send", text: "cut it" });
      await client.until((state) => state.items.some((item) => item.kind === "tool"));
      expect(client.state.items[0]).toMatchObject({ kind: "user", text: "cut it" });
      expect(prompts).toEqual(["cut it"]);
      expect([events, results]).toEqual([[], []]);
      answer(connected("Interview", "int-id"));
      await turnDone();
      expect(events).toEqual(["user's save", "backup", "create_timeline", "run_script", "agent's save"]);
    });

    const at = (type: string, name: string): ResolveDatabase => ({ type, name });
    const inLibrary = (kind: ResolveLink["kind"], database: ResolveDatabase) => linked("Interview", null, { link: { kind, name: "Interview", projectId: null }, local: { database } });
    it.each<[string, SavedProject, ResolveStatus, string]>([
      ["another project open", interview, connected("Promo", "promo-id"), 'Resolve has "Promo" open'],
      ["another project open, for a folder with none yet", { ...workspaceProject }, connected("Promo", "promo-id"), 'Resolve has "Promo" open'],
      ["no project open", interview, { state: "blocked", hint: "At the Project Manager." }, "At the Project Manager."],
      ["Resolve closed", interview, { state: "not_running" }, "Resolve isn't running"],
      ["still no answer", interview, hung, "didn't answer in time"],
      ["a local project of the network project's name", inLibrary("network", at("PostgreSQL", "studio")), connected("Interview", "other-id"), 'Resolve has "Interview" open'],
      ["another network library's project of its name", inLibrary("network", at("PostgreSQL", "studio")), connected("Interview", "other-id", at("PostgreSQL", "archive")), 'Resolve has "Interview" open'],
      ["a local project of the cloud project's name", inLibrary("cloud", at("Cloud", "team")), connected("Interview", "other-id"), 'Resolve has "Interview" open'],
    ])("changes nothing when it comes back with %s", async (_name, project, status, why) => {
      const { client, send, turnDone, answer, events, results } = await hangingResolve(project, hung);
      send({ type: "send", text: "cut it" });
      await client.until((state) => state.items.some((item) => item.kind === "tool"));
      answer(status);
      await turnDone();
      expect(results).toEqual(Array(2).fill({ text: expect.stringContaining(why), isError: true }));
      // Neither a change nor a backup or save of another project; with Resolve connected, the end's save makes its own check.
      expect(events.filter((event) => event !== "agent's save")).toEqual([]);
      if (status.state !== "connected") expect(events).toEqual([]);
    });
  });

  describe("with another project open in Resolve", () => {
    /**
     * Interview's thread while Resolve has Promo open; what Resolve has moves with what Linker-Edit opens. A project
     * opened from a Project Manager folder is recorded, and known, by its path.
     */
    function twoProjects(
      projects: SavedProject[],
      script: (call: App["resolveTool"], sink: TurnSink) => Promise<void> = async () => {},
      library: ResolveLibrary = { database: null, databases: [], projects: [] },
    ) {
      const ids: Record<string, string> = { Interview: "int-id", Promo: "promo-id", Doc: "doc-id", "Clients/Old promo": "old-id", "2025/Reel": "reel-25", "2026/Reel": "reel-26" };
      const current: { status: ResolveCheck } = { status: { ...connected("Promo", "promo-id"), activity: "a" } };
      const opens: string[] = [];
      const ran: string[] = [];
      const history = fakeHistory();
      let call: App["resolveTool"] = () => Promise.reject(new Error("No app yet"));
      const open = (name: string, id = ids[name] ?? null) => (current.status = { ...connected(name, id), activity: "a" });
      const harness = setupWith(
        {
          store: memoryProjectStore(projects.map((project) => ({ project }))),
          checkResolve: async () => current.status,
          history,
          resolveTools: async (tool) => (ran.push(`${tool} in ${(current.status as { project?: string }).project}`), { text: tool }),
          backupProject: async () => "backup.drp",
          resolveProjects: {
            library: async () => library,
            exportProject: neverCreates,
            relinkMedia: neverCreates,
            create: neverCreates,
            // At its Project Manager, with no project open.
            start: async () => current.status.state === "not_running" && ((current.status = { state: "blocked", hint: "Project Manager" }), true),
            open: async (link, local) => {
              const at = [...(local.folder ?? []), link.name].join("/");
              opens.push(at);
              open(link.name, ids[at]);
              return { project: { name: link.name, id: ids[at] ?? null }, database: { type: "Disk", name: "Local Database" }, folder: null };
            },
          },
        },
        ...Array.from({ length: 3 }, (): Script => (sink) => script(call, sink)),
      );
      call = harness.app.resolveTool;
      return { ...harness, current, open, opens, ran, history };
    }

    const interview = linked("Interview", "int-id");
    const promo = linked("Promo", "promo-id");

    it("asks before leaving one the user may be working in, with full access too, and stays when they say no", async () => {
      const { app, client, send, turnDone, opens, prompts } = twoProjects([interview]);
      await app.refreshResolve();
      expect(client.state.blocked).toMatchObject({ canSend: true, canOpen: true });
      send({ type: "send", text: "cut it" });
      await client.until((state) => state.approvals.length > 0);
      expect(client.state.approvals[0]).toMatchObject({ tool: "mcp__linker__switch_project", input: { open: "Promo", wants: "Interview", why: expect.stringContaining("may be working") } });
      // Full access doesn't answer it.
      send({ type: "set_approval_mode", mode: "ask" });
      send({ type: "set_approval_mode", mode: "auto" });
      expect(client.state.approvals).toHaveLength(1);
      send({ type: "approve", id: client.state.approvals[0]!.id, allow: false });
      await client.until(() => client.refused.length > 0);
      expect(client.refused).toEqual(["cut it"]);
      expect([opens, prompts]).toEqual([[], []]);
      // Stopped while it asks: what was sent meanwhile comes back with the message.
      send({ type: "send", text: "cut it" });
      await client.until((state) => state.approvals.length > 0);
      send({ type: "send", text: "shorter" });
      send({ type: "stop" });
      await client.until(() => client.refused.length > 1);
      expect(client.refused).toEqual(["cut it", "cut it\n\nshorter"]);

      send({ type: "send", text: "cut it" });
      await client.until((state) => state.approvals.length > 0);
      send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
      await client.until((state) => state.items.length > 0);
      await turnDone();
      expect(prompts).toEqual(["cut it"]);
      expect(client.state.items.filter((item) => item.kind === "notice")[0]).toMatchObject({ text: 'Saved "Promo" and opened "Interview" in Resolve.' });

      // And back with one click.
      expect(client.state.reopen).toBe("Promo");
      await app.refreshResolve();
      send({ type: "reopen_previous" });
      await client.until((state) => state.reopen === null && state.resolve.state === "connected" && state.resolve.project === "Promo");
      expect(opens).toEqual(["Interview", "Promo"]);
    });

    it("switches without asking when nothing moved for a while, and still asks in supervised mode", async () => {
      const now = vi.spyOn(Date, "now");
      try {
        const { app, client, send, turnDone, open, opens } = twoProjects([interview]);
        await app.refreshResolve();
        now.mockReturnValue(new Date().getTime() + QUIET_MS);
        send({ type: "send", text: "cut it" });
        await client.until((state) => state.items.length > 0);
        await turnDone();
        expect(opens).toEqual(["Interview"]);

        open("Promo");
        await app.refreshResolve();
        now.mockReturnValue(new Date().getTime() + 3 * QUIET_MS);
        send({ type: "set_approval_mode", mode: "ask" });
        send({ type: "send", text: "again" });
        await client.until((state) => state.approvals.length > 0);
        send({ type: "stop" });
        await client.until(() => client.refused.length > 0);
        expect(opens).toEqual(["Interview"]);
      } finally {
        now.mockRestore();
      }
    });

    it("visits another project read only and is back in its own before the turn's save", async () => {
      const results: { text: string; isError: boolean }[] = [];
      let backBeforeSave = "";
      const { app, client, send, turnDone, open, opens, ran, history } = twoProjects([interview, promo], async (call, sink) => {
        // A change, so the turn ends with a save.
        sink.upsert({ id: "t1", kind: "tool", name: "mcp__linker__create_timeline", input: { name: "X" }, status: "done" });
        for (const [tool, input] of [
          ["list_projects", {}],
          ["visit_project", { project: "Nope" }],
          ["visit_project", { project: "Promo" }],
          ["list_timelines", {}],
          ["create_timeline", { name: "X" }],
          ["set_current_timeline", {}],
          ["start_resolve", {}],
          ["end_visit", {}],
          ["list_timelines", {}],
          ["visit_project", { project: "Promo" }],
        ] as const) results.push(await call(tool, input));
      });
      open("Interview");
      await app.refreshResolve();
      const record = history.record;
      history.record = (turn) => ((backBeforeSave = opens.at(-1) ?? ""), record(turn));
      send({ type: "send", text: "same intro as Promo" });
      await client.until((state) => state.items.length > 0);
      await turnDone();
      expect(JSON.parse(results[0]!.text)).toEqual({ projects: [{ name: "Interview", open: true }, { name: "Promo" }], resolve: { database: "the local database", projects: [] } });
      expect(results.map((result) => result.isError)).toEqual([false, true, false, false, true, true, true, false, false, false]);
      expect(ran).toEqual(["list_timelines in Promo", "list_timelines in Interview"]);
      // The last visit was left open by the agent.
      expect(opens).toEqual(["Promo", "Interview", "Promo", "Interview"]);
      expect(backBeforeSave).toBe("Interview");
      expect(client.state.resolve).toMatchObject({ project: "Interview" });
    });

    it("lets a setup thread look, asking before it leaves what the user is working in, and goes back to that", async () => {
      const results: { text: string; isError: boolean }[] = [];
      const brand: SavedProject = { ...workspaceProject, id: "brand", kind: "setup", collection: { id: "c", name: "Ferret" } };
      const { app, client, send, turnDone, opens, ran } = twoProjects([interview, promo, linked("Doc", "doc-id"), brand], async (call) => {
        for (const [tool, input] of [
          ["list_timelines", {}],
          ["study_timeline", {}],
          // A design is saved for every project on this computer, not in Resolve's project.
          ["save_design", { name: "Ferret lower third" }],
          // Looking at what is open already doesn't make it the visit's to leave.
          ["visit_project", { project: "Promo" }],
          ["visit_project", { project: "Interview" }],
          ["list_timelines", {}],
          ["study_timeline", { timeline: "Edit" }],
          ["create_timeline", { name: "X" }],
          // The visit opened Interview, so this asks nothing.
          ["visit_project", { project: "Doc" }],
        ] as const) results.push(await call(tool, input));
      });
      await app.refreshResolve();
      send({ type: "new_thread", projectId: "brand" });
      send({ type: "send", text: "learn from Interview" });
      await client.until((state) => state.approvals.length > 0);
      expect(client.state.approvals[0]!.input).toMatchObject({ open: "Promo", wants: expect.stringContaining("Interview") });
      send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
      await turnDone();
      expect(results.map((result) => result.isError)).toEqual([true, true, false, false, false, false, false, true, false]);
      expect(ran).toEqual(["save_design in Promo", "list_timelines in Interview", "study_timeline in Interview"]);
      expect(opens).toEqual(["Interview", "Doc", "Promo"]);
    });

    it("comes back when the user stops the turn", async () => {
      let visited = () => {};
      const visiting = new Promise<void>((resolve) => (visited = resolve));
      const { app, send, client, turnDone, open, opens } = twoProjects([interview, promo], async (call) => {
        await call("visit_project", { project: "Promo" });
        visited();
      });
      open("Interview");
      await app.refreshResolve();
      send({ type: "send", text: "look at Promo" });
      await visiting;
      send({ type: "stop" });
      await turnDone();
      expect(opens).toEqual(["Promo", "Interview"]);
      expect(client.state.resolve).toMatchObject({ project: "Interview" });
    });

    it("doesn't visit from or to a Blackmagic Cloud project, which no script may open", async () => {
      const results: { text: string; isError: boolean }[] = [];
      const cloud = { ...linked("Doc", "doc-id"), link: { kind: "cloud", name: "Doc", projectId: "doc-id" } } as SavedProject;
      const visit = (project: string) => async (call: App["resolveTool"]) => void results.push(await call("visit_project", { project }));
      const to = twoProjects([interview, cloud], visit("Doc"));
      to.open("Interview");
      await to.app.refreshResolve();
      to.send({ type: "send", text: "look" });
      await to.client.until((state) => state.items.length > 0);
      await to.turnDone();
      const from = twoProjects([cloud, promo], visit("Promo"));
      from.open("Doc");
      await from.app.refreshResolve();
      from.send({ type: "send", text: "look" });
      await from.client.until((state) => state.items.length > 0);
      await from.turnDone();
      expect(results).toEqual(Array(2).fill({ text: expect.stringContaining("Blackmagic Cloud"), isError: true }));
      expect([...to.opens, ...from.opens]).toEqual([]);
    });

    describe("a project only in Resolve's library", () => {
      const brand: SavedProject = { ...workspaceProject, id: "brand", kind: "setup", collection: { id: "c", name: "Ferret" } };
      const database = { type: "Disk", name: "Local Database" };
      const reels = Array.from({ length: 55 }, (_, i) => ({ name: `Reel ${i + 1}`, folder: ["Shorts"] }));
      const library: ResolveLibrary = {
        database,
        databases: [database],
        projects: [{ name: "Promo", folder: [] }, { name: "Interview", folder: ["Clients"] }, { name: "Old promo", folder: ["Clients"] }, ...reels],
      };

      /** The brand's setup thread, whose turn makes these calls and keeps what they answer. */
      function setupTurn(calls: [string, Record<string, unknown>][], resolveLibrary = library, more: (call: App["resolveTool"], sink: TurnSink) => Promise<void> = async () => {}) {
        const results: { text: string; isError: boolean }[] = [];
        const harness = twoProjects(
          [interview, promo, brand],
          async (call, sink) => {
            for (const [tool, input] of calls) results.push(await call(tool, input));
            await more(call, sink);
          },
          resolveLibrary,
        );
        const start = async () => {
          await harness.app.refreshResolve();
          harness.send({ type: "new_thread", projectId: "brand" });
          harness.send({ type: "send", text: "learn from the old promo" });
        };
        return { ...harness, results, start };
      }

      it("lists them after Linker-Edit's, filtered by name and at most 50, once start_resolve has started Resolve", async () => {
        const { client, current, turnDone, opens, results, start } = setupTurn([
          ["list_projects", {}],
          ["start_resolve", {}],
          ["list_projects", {}],
          ["list_projects", { name: "PROMO" }],
        ]);
        current.status = { state: "not_running" };
        await start();
        await client.until((state) => state.items.length > 0);
        await turnDone();
        const [notRunning, all, promos] = [results[0]!, results[2]!, results[3]!].map((result) => JSON.parse(result.text));
        expect(notRunning).toEqual({ projects: [{ name: "Interview" }, { name: "Promo" }], resolve: { problem: expect.stringContaining("start_resolve") } });
        expect(results[1]).toEqual({ text: expect.stringContaining("Resolve is running"), isError: false });
        expect(all.projects).toEqual([{ name: "Interview" }, { name: "Promo" }]);
        // Promo and Interview are Linker-Edit's.
        expect(all.resolve.database).toBe('the local database "Local Database"');
        expect(all.resolve.projects).toEqual([{ name: "Old promo", folder: ["Clients"] }, ...reels.slice(0, 49)]);
        expect(all.resolve.more).toMatch(/^6 more/);
        expect(promos).toEqual({ projects: [{ name: "Promo" }], resolve: { database: 'the local database "Local Database"', projects: [{ name: "Old promo", folder: ["Clients"] }] } });
        expect(opens).toEqual([]);
      });

      it.each(["auto", "ask"] as const)("visits one read only and goes back when the turn ends, linking and adding nothing (%s)", async (mode) => {
        const scripts: string[] = [];
        const { client, send, turnDone, opens, ran, results, start, store } = setupTurn(
          [
            ["visit_project", { project: "Old promo" }],
            ["list_timelines", {}],
            ["create_timeline", { name: "X" }],
            ["set_current_timeline", {}],
            ["start_resolve", {}],
          ],
          library,
          // Resolve's own run_script backs the project up first, which a visit refuses.
          (_call, sink) => sink.backup!().catch((error: Error) => void scripts.push(error.message)),
        );
        send({ type: "set_approval_mode", mode });
        await start();
        await client.until((state) => state.approvals.length > 0);
        expect(client.state.approvals[0]).toMatchObject({ tool: "mcp__linker__switch_project", input: { open: "Promo", wants: "Old promo (only to look, then back)" } });
        send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
        await turnDone();
        expect(results.map((result) => result.isError)).toEqual([false, false, true, true, true]);
        expect(results.slice(2)).toEqual(Array(3).fill({ text: expect.stringContaining("You're visiting this project"), isError: true }));
        expect(scripts).toEqual([expect.stringContaining("You're visiting this project")]);
        expect(ran).toEqual(["list_timelines in Old promo"]);
        expect(opens).toEqual(["Clients/Old promo", "Promo"]);
        expect(client.state.resolve).toMatchObject({ project: "Promo" });
        expect(store.load().map(({ project }) => project.link?.name ?? null)).toEqual(["Interview", "Promo", null]);
      });

      it("needs the folder of one of two with a name, and opens that one even when a project with its name is open", async () => {
        const two: ResolveLibrary = { ...library, projects: [{ name: "Reel", folder: ["2025"] }, { name: "Reel", folder: ["2026"] }] };
        const { client, send, turnDone, open, opens, ran, results, start } = setupTurn(
          [
            ["visit_project", { project: "Reel" }],
            ["visit_project", { project: "Reel", folder: ["2026"] }],
            ["list_timelines", {}],
          ],
          two,
        );
        open("Reel", "reel-25");
        await start();
        await client.until((state) => state.approvals.length > 0);
        send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
        await turnDone();
        expect(results[0]).toEqual({ text: expect.stringContaining('one of ["2025"], ["2026"]'), isError: true });
        expect(results.slice(1).map((result) => result.isError)).toEqual([false, false]);
        expect(ran).toEqual(["list_timelines in Reel"]);
        // And back to the Reel the user had open.
        expect(opens).toEqual(["2026/Reel", "Reel"]);
      });

      it("lists and opens nothing in a Blackmagic Cloud library", async () => {
        const cloud: ResolveLibrary = { database: { type: "Cloud", name: "Studio" }, databases: [], projects: [{ name: "Launch", folder: [] }] };
        const { client, turnDone, opens, results, start } = setupTurn(
          [
            ["list_projects", {}],
            ["visit_project", { project: "Launch" }],
          ],
          cloud,
        );
        await start();
        await client.until((state) => state.items.length > 0);
        await turnDone();
        expect(JSON.parse(results[0]!.text).resolve).toEqual({ problem: expect.stringContaining("only the user can open those") });
        expect(results[1]).toEqual({ text: expect.stringContaining("only the user can open those"), isError: true });
        expect(opens).toEqual([]);
      });
    });
  });

  it("opens a project in Resolve, and says when it couldn't", async () => {
    const resolve = resolveWith(connected("Promo", "promo-id"));
    const opens: string[] = [];
    let fail = false;
    const resolveProjects: AppOptions["resolveProjects"] = {
      library: async () => ({ database: null, databases: [], projects: [] }),
      exportProject: neverCreates,
      relinkMedia: neverCreates,
      create: neverCreates,
      start: async () => false,
      open: async (link) => {
        opens.push(link.name);
        if (fail) throw new Error("Resolve couldn't find or open the project.");
        resolve.current.status = connected("Interview", "int-id");
        return { project: { name: "Interview", id: "int-id" }, database: { type: "Disk", name: "Local Database" }, folder: ["Clients"] };
      },
    };
    const store = memoryProjectStore([{ project: linked("Interview", null) }]);
    const { app, client, send } = setupWith({ store, checkResolve: resolve.checkResolve, resolveProjects });
    await app.refreshResolve();
    expect(client.state.blocked?.canOpen).toBe(true);

    fail = true;
    send({ type: "open_in_resolve", projectId: "interview" });
    expect(client.state.opening).toBe("interview");
    await client.until((state) => state.opening === null);
    expect(client.toasts).toEqual(['Couldn\'t open "Interview" in Resolve: Resolve couldn\'t find or open the project.']);

    fail = false;
    send({ type: "open_in_resolve", projectId: "interview" });
    await client.until((state) => state.opening === null && state.blocked === null);
    expect(opens).toEqual(["Interview", "Interview"]);
    expect(store.projects.get("interview")).toMatchObject({
      link: { projectId: "int-id" },
      local: { folder: ["Clients"], database: { name: "Local Database" } },
    });
  });

  it("exports a project into its folder in place of the last export, keeps that one when an export fails, and leaves a cloud project to Resolve", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-export-"));
    const resolve = resolveWith(connected("Interview", "int-id"));
    const exported: string[] = [];
    let held: ReturnType<typeof gate> | null = gate();
    let fail = false;
    const resolveProjects: AppOptions["resolveProjects"] = {
      library: async () => ({ database: null, databases: [], projects: [] }),
      open: neverCreates,
      relinkMedia: neverCreates,
      create: neverCreates,
      start: async () => false,
      exportProject: async (link, _local, file) => {
        await held?.opened;
        exported.push(link.name);
        fs.writeFileSync(file, `version ${exported.length}`);
        if (fail) throw new Error("Resolve couldn't export the project.");
      },
    };
    const store = memoryProjectStore([
      { project: linked("Interview", "int-id", { dir }) },
      { project: linked("Pitch", "pitch-id", { link: { kind: "cloud", name: "Pitch", projectId: "pitch-id" } }) },
    ]);
    const { app, client, send } = setupWith({ store, checkResolve: resolve.checkResolve, resolveProjects });
    await app.refreshResolve();
    const drp = () => fs.readFileSync(path.join(dir, "Interview.drp"), "utf8");

    // Resolve does one thing at a time: nothing else starts while it exports.
    send({ type: "export_project", projectId: "interview" });
    expect(client.state.blocked).not.toBeNull();
    send({ type: "export_project", projectId: "interview" });
    expect(client.toasts).toHaveLength(1);
    held.open();
    held = null;
    await client.until((state) => client.toasts.length === 2 && state.blocked === null);
    expect(drp()).toBe("version 1");

    send({ type: "export_project", projectId: "interview" });
    await client.until(() => client.toasts.length === 3);
    expect(drp()).toBe("version 2");

    fail = true;
    send({ type: "export_project", projectId: "interview" });
    await client.until(() => client.toasts.length === 4);
    expect(drp()).toBe("version 2");

    send({ type: "export_project", projectId: "pitch" });
    await client.until(() => client.toasts.length === 5);
    expect(exported).toEqual(["Interview", "Interview", "Interview"]);
  });

  it("renames, archives, unarchives and deletes threads", async () => {
    const store = memoryProjectStore([
      { project: { ...workspaceProject }, threads: [savedThread({ items: [{ id: "1", kind: "user", text: "cut it" }] })] },
    ]);
    const { client, send } = setupWith({ store });
    expect(client.state.threadId).toBe("thread-1");
    const summary = () => client.state.projects[0]!.threads.find((thread) => thread.id === "thread-1");

    send({ type: "rename_thread", threadId: "thread-1", title: "  Rough cut  " });
    expect(summary()).toMatchObject({ title: "Rough cut", archived: false });
    send({ type: "archive_thread", threadId: "thread-1", archived: true });
    expect(summary()).toMatchObject({ archived: true });
    expect(client.state.threadId).not.toBe("thread-1");
    expect(store.threads.get("workspace")!.get("thread-1")).toMatchObject({ title: "Rough cut", archivedAt: expect.any(String) });

    send({ type: "archive_thread", threadId: "thread-1", archived: false });
    expect(summary()).toMatchObject({ archived: false });
    // Archiving a thread with nothing in it just drops it.
    const empty = client.state.threadId!;
    send({ type: "archive_thread", threadId: empty, archived: true });
    expect(client.state.projects[0]!.threads.map((thread) => thread.id)).not.toContain(empty);

    send({ type: "delete_thread", threadId: "thread-1" });
    expect(summary()).toBeUndefined();
    expect(store.threads.get("workspace")!.size).toBe(0);
  });

  it("removes a project from Linker-Edit only, moving its viewers to another project", async () => {
    const store = memoryProjectStore([{ project: linked("Doc", "doc-id") }, { project: { ...workspaceProject } }]);
    const { client, send } = setupWith({ store });
    expect(client.state.projectId).toBe("doc");
    send({ type: "remove_project", projectId: "doc" });
    expect(client.state.projects.map((project) => project.id)).toEqual(["workspace"]);
    expect(client.state.projectId).toBe("workspace");
    expect([...store.projects.keys()]).toEqual(["workspace"]);
  });

  it("syncs the projects this computer mirrors on Google Drive, and shows how each stands", async () => {
    const drive = { folderId: "f1", accountId: "a1" };
    const calls: string[] = [];
    const statuses = new Map<string, DriveSync>();
    const listeners = { status: () => {}, changed: (_projectId: string, _files: string[]) => {} };
    const driveSync: NonNullable<AppOptions["driveSync"]> = {
      start: (id, dir, link) => void calls.push(`start ${id} ${dir} ${link.folderId}`),
      stop: (id) => void calls.push(`stop ${id}`),
      status: (id) => statuses.get(id),
      onStatus: (listener) => void (listeners.status = listener),
      onChanged: (listener) => void (listeners.changed = listener),
      onPass: () => {},
    };
    let moved: Promise<DriveLink> | undefined;
    const driveBrands: NonNullable<AppOptions["driveBrands"]> = () => ({
      status: () => undefined,
      onChange: () => {},
      refresh: async () => {},
      changedHere: () => {},
      moveToDrive: (_project, save) => (moved = Promise.resolve(save(drive)).then(() => drive)),
      place: async (link, project) => void calls.push(`place ${link.folderId} ${project.name} in ${project.in}`),
      mirror: async () => "",
    });
    const store = memoryProjectStore([{ project: linked("Doc", "doc-id", { drive, mirrored: true }) }, { project: { ...workspaceProject } }]);
    const { client, send } = setupWith({ store, driveSync, driveBrands });
    const doc = () => client.state.projects.find((project) => project.id === "doc")!;
    expect(calls).toEqual(["start doc /projects/Doc f1"]);

    // Move to Drive: the link is saved before the sync starts.
    send({ type: "move_to_drive", projectId: "workspace" });
    await moved;
    expect(calls).toEqual(["start doc /projects/Doc f1", "start workspace /work f1"]);
    expect(store.projects.get("workspace")).toMatchObject({ drive, mirrored: true });
    expect(client.state.projects.find((project) => project.id === "workspace")?.drive).toEqual({ folderId: "f1" });

    statuses.set("doc", { state: "syncing", done: 50, total: 200 });
    listeners.status();
    expect(doc().sync).toEqual({ state: "syncing", done: 50, total: 200 });

    // Its folder on Drive follows a rename, as it follows a move to another brand.
    send({ type: "update_project", projectId: "doc", name: "Doc final" });
    expect(calls.at(-1)).toBe("place f1 Doc final in null");

    // Another computer renamed it, and its linker-edit.json came down.
    store.projects.set("doc", { ...store.projects.get("doc")!, name: "Doc v2" });
    listeners.changed("doc", ["media/clip.mov", "linker-edit.json"]);
    expect(doc().name).toBe("Doc v2");

    send({ type: "remove_project", projectId: "doc" });
    expect(calls.at(-1)).toBe("stop doc");
  });

  it("hands a project on Drive to an iPad that asks, refuses it here meanwhile, and imports the iPad's version over the old copy", async () => {
    const google = fakeGoogle();
    await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
    try {
      const drive = createDriveClient({ token: async () => "fake-access-test", url: `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`, sleep: async () => {} });
      const folderId = google.drive.add({ name: "Doc", parent: "root" }).id;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-app-handoff-"));
      const ipad = { computerId: "ipad", name: "Jane's iPad", kind: "ipad" } as const;
      const sync = () => syncProject({ drive, dir, folderId, computer: "rig" });
      const handoff = createResolveHandoff({ drive, me: { computerId: "rig", name: "Edit rig", kind: "desktop" }, syncNow: sync, settle: async () => {} });
      let passed = (_projectId: string, _remote: RemoteView) => {};
      const pass = async () => passed("doc", (await sync()).remote);
      const driveSync: NonNullable<AppOptions["driveSync"]> = { start() {}, stop() {}, status: () => undefined, onStatus() {}, onChanged() {}, onPass: (listener) => void (passed = listener) };
      const fileOnDrive = (name: string) => [...google.drive.files.values()].find((file) => file.name === name && !file.trashed);
      const lockOnDrive = () => parseLock(fileOnDrive("lock.json")!.content!.toString());
      /** The iPad writes a file on Drive through the API, as the iPad app does. */
      const iPadWrites = async (name: string, text: string) => {
        const temp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-ipad-")), name);
        fs.writeFileSync(temp, text);
        await drive.upload(await drive.startUpload({ fileId: fileOnDrive(name)!.id }, text.length), temp);
      };

      const resolve = resolveWith(connected("Doc", "doc-id"));
      const opened: { projectId: string | null; replace: unknown }[] = [];
      const relinked: string[] = [];
      let fails = true;
      const resolveProjects: AppOptions["resolveProjects"] = {
        library: async () => ({ database: null, databases: [], projects: [] }),
        create: neverCreates,
        start: async () => false,
        open: async (link, _local, options) => {
          if (fails) throw new Error("Resolve couldn't find or open the project.");
          opened.push({ projectId: link.projectId, replace: options?.replace ?? null });
          const id = options?.replace ? "doc-imported" : "doc-id";
          resolve.current.status = connected("Doc", id);
          return { project: { name: "Doc", id }, database: { type: "Disk", name: "Local Database" }, folder: [] };
        },
        exportProject: async (_link, _local, file) => fs.writeFileSync(file, "the rig's version"),
        relinkMedia: async (at) => {
          relinked.push(at);
          return { relinked: 1, offline: [] };
        },
      };
      const store = memoryProjectStore([{ project: linked("Doc", "doc-id", { dir, drive: { folderId, accountId: "a1" }, mirrored: true }) }]);
      const { app, client, send } = setupWith({ store, checkResolve: resolve.checkResolve, resolveProjects, driveSync, handoff });
      await app.refreshResolve();
      await sync();

      // Opening it here takes the free lock, and lets go of it when Resolve can't open the project.
      send({ type: "open_in_resolve", projectId: "doc" });
      await client.until(() => client.toasts.length > 0);
      expect(client.toasts).toEqual([`Couldn't open "Doc" in Resolve: Resolve couldn't find or open the project.`]);
      expect(fileOnDrive("lock.json")).toBeUndefined();
      fails = false;
      send({ type: "open_in_resolve", projectId: "doc" });
      await client.until(() => fileOnDrive("lock.json") !== undefined && client.state.opening === null);
      expect(lockOnDrive()).toMatchObject({ holder: { computerId: "rig" }, wanted: null });

      // The iPad asks; the next pass hands the project over.
      await iPadWrites("lock.json", JSON.stringify({ ...lockOnDrive(), wanted: { ...ipad, at: new Date().toISOString() } }));
      await pass();
      await client.until((state) => client.toasts.includes('Handed "Doc" over to Jane\'s iPad.') && state.blocked?.handoff === "ask");
      expect(fileOnDrive("Doc.drp")!.content!.toString()).toBe("the rig's version");
      expect(lockOnDrive()).toMatchObject({ holder: ipad, wanted: null, drpMd5: createHash("md5").update("the rig's version").digest("hex") });
      expect(client.state.blocked).toMatchObject({ message: expect.stringContaining("Jane's iPad is editing this project in Resolve for iPad"), canOpen: false, handoff: "ask" });

      // Nothing here changes it meanwhile, whatever the UI offers.
      send({ type: "send", text: "trim the intro" });
      await client.until(() => client.refused.length > 0);
      expect(client.toasts.at(-1)).toContain("is editing this project");
      const toasts = client.toasts.length;
      send({ type: "export_project", projectId: "doc" });
      await client.until(() => client.toasts.length > toasts);
      expect(client.toasts.at(-1)).toContain("is editing this project");
      send({ type: "resolve_handoff", projectId: "doc", action: "ask" });
      await client.until(() => client.toasts.includes('Asked Jane\'s iPad to hand "Doc" over.'));
      expect(lockOnDrive()).toMatchObject({ holder: ipad, wanted: { computerId: "rig" } });
      expect(client.state.blocked).toEqual({ message: expect.stringContaining("Asked Jane's iPad to hand this project over"), canOpen: false });

      // The iPad hands its edit back.
      await iPadWrites("Doc.drp", "edited on the iPad");
      const md5 = createHash("md5").update("edited on the iPad").digest("hex");
      const now = new Date().toISOString();
      await iPadWrites("lock.json", JSON.stringify({ version: 1, holder: { computerId: "rig", name: "Edit rig", kind: "desktop" }, since: now, seenAt: now, wanted: null, drpMd5: md5 }));
      await pass();
      await client.until(() => client.toasts.includes('Jane\'s iPad handed "Doc" over. Open it in Resolve to edit it here.'));
      expect(client.state.blocked).toMatchObject({ message: expect.stringContaining("Another device changed this project"), canOpen: true });
      send({ type: "export_project", projectId: "doc" });
      await client.until(() => client.toasts.at(-1)!.includes("Another device changed this project"));
      expect(fs.existsSync(path.join(dir, "Doc.drp"))).toBe(false);

      send({ type: "open_in_resolve", projectId: "doc" });
      await client.until((state) => state.opening === null && state.blocked === null);
      expect(opened.at(-1)).toEqual({
        projectId: null,
        replace: { drp: path.join(dir, "resolve", "Doc.drp"), backup: expect.stringMatching(/backups[\\/]Doc .* replaced\.drp$/), projectId: "doc-id" },
      });
      expect(fs.readFileSync(path.join(dir, "resolve", "Doc.drp"), "utf8")).toBe("edited on the iPad");
      expect(store.projects.get("doc")!.link).toMatchObject({ projectId: "doc-imported" });
      expect(relinked).toEqual([dir]);
    } finally {
      google.server.close();
    }
  });

  it("takes the lock of a project on Drive that Resolve here has open already, as Move to Drive leaves it", async () => {
    const google = fakeGoogle();
    await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
    try {
      const drive = createDriveClient({ token: async () => "fake-access-test", url: `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`, sleep: async () => {} });
      const folderId = google.drive.add({ name: "Doc", parent: "root" }).id;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-app-handoff-"));
      const sync = () => syncProject({ drive, dir, folderId, computer: "rig" });
      const handoff = createResolveHandoff({ drive, me: { computerId: "rig", name: "Edit rig", kind: "desktop" }, syncNow: sync, settle: async () => {} });
      let passed = (_projectId: string, _remote: RemoteView) => {};
      const driveSync: NonNullable<AppOptions["driveSync"]> = { start() {}, stop() {}, status: () => undefined, onStatus() {}, onChanged() {}, onPass: (listener) => void (passed = listener) };
      const resolve = resolveWith(connected("Doc", "doc-id"));
      const store = memoryProjectStore([{ project: linked("Doc", "doc-id", { dir, drive: { folderId, accountId: "a1" }, mirrored: true }) }]);
      const { app } = setupWith({ store, checkResolve: resolve.checkResolve, driveSync, handoff });
      await app.refreshResolve();

      const lockFile = () => [...google.drive.files.values()].find((file) => file.name === "lock.json" && !file.trashed);
      const taken = new Promise<void>((resolve) => handoff.onChange(() => lockFile() && resolve()));
      passed("doc", (await sync()).remote);
      await taken;
      expect(parseLock(lockFile()!.content!.toString())).toMatchObject({ holder: { computerId: "rig" }, wanted: null });

      // So the laptop is told who has it, and can ask for it.
      const laptopDir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-app-laptop-"));
      const laptopSync = () => syncProject({ drive, dir: laptopDir, folderId, computer: "laptop" });
      const laptop = createResolveHandoff({ drive, me: { computerId: "laptop", name: "Laptop", kind: "desktop" }, syncNow: laptopSync, settle: async () => {} });
      await expect(laptop.claim({ id: "doc", dir: laptopDir, drive: { folderId, accountId: "a1" }, name: "Doc" })).rejects.toThrow("Edit rig is editing this project");
    } finally {
      google.server.close();
    }
  });
});

describe("app sidebar (T3 Code)", () => {
  it("pins, settles, snoozes and reads threads, and keeps it all across a restart", async () => {
    const store = memoryProjectStore([{ project: workspaceProject }]);
    const { client, send, turnDone } = setupWith({ store }, async (sink) => sink.upsert({ id: "a", kind: "assistant", text: "Cut." }));
    send({ type: "send", text: "cut it" });
    await turnDone();
    const threadId = client.state.threadId!;
    const summary = () => client.state.projects[0]!.threads.find((thread) => thread.id === threadId)!;
    expect(summary()).toMatchObject({ pinnedAt: null, settledAt: null, lastReadAt: null });
    expect(summary().lastSentAt).toEqual(expect.any(String));
    expect(summary().turnEndedAt).toEqual(expect.any(String));

    send({ type: "pin_thread", threadId, pinned: true });
    expect(summary().pinnedAt).toEqual(expect.any(String));

    // Settling unpins and wakes it, as in T3 Code.
    send({ type: "snooze_thread", threadId, until: new Date(Date.now() + 3_600_000).toISOString() });
    expect(summary().snoozedUntil).toEqual(expect.any(String));
    send({ type: "settle_thread", threadId, settled: true });
    expect(summary()).toMatchObject({ pinnedAt: null, snoozedUntil: null, settledAt: expect.any(String), unsettledAt: null });

    // A snooze time in the past is ignored.
    send({ type: "snooze_thread", threadId, until: "2020-01-01T00:00:00.000Z" });
    expect(summary().snoozedUntil).toBeNull();

    send({ type: "mark_read", threadId, read: true });
    const read = summary().lastReadAt!;
    expect(Date.parse(read)).toBeGreaterThanOrEqual(Date.parse(summary().turnEndedAt!));
    send({ type: "mark_read", threadId, read: false });
    expect(Date.parse(summary().lastReadAt!)).toBeLessThan(Date.parse(summary().turnEndedAt!));

    const saved = [...store.threads.get("workspace")!.values()][0]!;
    expect(saved).toMatchObject({ settledAt: summary().settledAt, lastReadAt: summary().lastReadAt, pinnedAt: null });
    const again = setupWith({ store });
    expect(again.client.state.projects[0]!.threads.find((thread) => thread.id === threadId)).toMatchObject({
      settledAt: summary().settledAt,
      lastReadAt: summary().lastReadAt,
    });
  });

  it("brings a settled thread back when the user writes in it", async () => {
    const { client, send, turnDone } = setup(
      async () => {},
      async () => {},
    );
    send({ type: "send", text: "first" });
    await turnDone();
    const threadId = client.state.threadId!;
    send({ type: "settle_thread", threadId, settled: true });
    send({ type: "send", text: "one more thing" });
    await turnDone();
    expect(client.state.projects[0]!.threads[0]).toMatchObject({ settledAt: null, unsettledAt: expect.any(String) });
  });

  it("settles threads quiet for a week by themselves, dated by their last activity, and keeps the choice", () => {
    const old = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const lastTurn = old(8);
    const store = memoryProjectStore([
      {
        project: workspaceProject,
        threads: [
          savedThread({ id: "quiet", createdAt: old(30), lastSentAt: old(9), turnEndedAt: lastTurn }),
          savedThread({ id: "recent", createdAt: old(30), turnEndedAt: old(2) }),
          savedThread({ id: "pinned", createdAt: old(30), pinnedAt: old(30) }),
          savedThread({ id: "back", createdAt: old(30), unsettledAt: old(1) }),
          savedThread({ id: "snoozed", createdAt: old(30), snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(), snoozedAt: old(30) }),
        ],
      },
    ]);
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const { client, send } = setupWith({ store, settings });
    const settled = () => Object.fromEntries(client.state.projects[0]!.threads.map((thread) => [thread.id, thread.settledAt]));
    expect(client.state.autoSettleAfterDays).toBe(7);
    expect(settled()).toEqual({ quiet: lastTurn, recent: null, pinned: null, back: null, snoozed: null });

    // Shorter: the two-day-old one settles at once. Out of range is ignored; null never settles.
    send({ type: "set_auto_settle", days: 1 });
    expect(settled().recent).toEqual(expect.any(String));
    send({ type: "set_auto_settle", days: 91 });
    expect(client.state.autoSettleAfterDays).toBe(1);
    send({ type: "set_auto_settle", days: null });
    expect(saved).toEqual({ autoSettleAfterDays: null });
    expect(setupWith({ store, settings }).client.state.autoSettleAfterDays).toBeNull();
  });

  it("saves a project's icon in its project file, and its pin and archive on this machine", () => {
    const store = memoryProjectStore([{ project: workspaceProject }]);
    const { client, send } = setupWith({ store });
    send({ type: "update_project", projectId: "workspace", icon: { kind: "lucide", name: "rocket", color: "violet" }, pinned: true });
    expect(client.state.projects[0]).toMatchObject({ icon: { kind: "lucide", name: "rocket", color: "violet" }, pinned: true, archived: false });
    // A malformed icon falls back to the monogram.
    send({ type: "update_project", projectId: "workspace", icon: { kind: "lucide", name: "Not An Icon", color: "violet" } as never, archived: true });
    expect(client.state.projects[0]).toMatchObject({ icon: null, pinned: true, archived: true });
    expect(store.projects.get("workspace")).toMatchObject({ icon: null, pinned: true, archived: true });
  });
});

describe("meta broadcasts", () => {
  const fold = (messages: ServerMessage[]) => messages.reduce<AppState | null>((state, message) => applyServerMessage(state, structuredClone(message)), null);

  /** A client that records what it gets, raw. */
  function recorder(metaPatches: boolean, projectPatches = false) {
    const messages: ServerMessage[] = [];
    return { messages, metaPatches, projectPatches, send: (data: string) => void messages.push(JSON.parse(data) as ServerMessage), types: () => messages.map((message) => message.type) };
  }

  it("keeps a page that takes patches of the project list the same as one that gets it whole, and an older page as it was", async () => {
    const store = memoryProjectStore([{ project: workspaceProject }, { project: { ...workspaceProject, id: "promo", name: "Promo", dir: "/tmp/promo" } }]);
    const { app, client, send, turnDone } = setupWith({ store }, async (sink) => sink.upsert({ id: "a1", kind: "assistant", text: "Done" }));
    const whole = recorder(false);
    const older = recorder(true);
    const pages = [recorder(true, true)];
    for (const page of [whole, older, ...pages]) app.connect(page);
    const threadsOf = (projectId: string) => client.state.projects.find((project) => project.id === projectId)!.threads;
    const [first] = threadsOf("workspace");
    const step = (message: ClientMessage) => {
      send(message);
      // A page that connects between two changes starts from the list as it is then.
      const late = recorder(true, true);
      app.connect(late);
      pages.push(late);
      for (const page of [older, ...pages]) expect(fold(page.messages)!.projects, message.type).toEqual(fold(whole.messages)!.projects);
    };

    step({ type: "rename_thread", threadId: first!.id, title: "Intro" });
    send({ type: "send", text: "cut it" });
    await turnDone();
    step({ type: "new_thread", projectId: "workspace" });
    step({ type: "new_thread", projectId: "promo" });
    step({ type: "pin_thread", threadId: first!.id, pinned: true });
    step({ type: "update_project", projectId: "promo", name: "Trailer", pinned: true });
    step({ type: "delete_thread", threadId: threadsOf("workspace")[0]!.id });
    step({ type: "archive_thread", threadId: first!.id, archived: true });
    step({ type: "remove_project", projectId: "promo" });

    expect(older.messages.some((message) => message.type === "meta_patch" && message.projects)).toBe(false);
    expect(pages[0]!.messages.some((message) => message.type === "meta_patch" && message.meta.projects)).toBe(false);
  });

  it("sends a meta only when it changed, and only the changed fields to clients that take patches", async () => {
    const usage = { usedTokens: 1200, maxTokens: 200000, cacheExpiresAt: null };
    const { app, send, turnDone } = setup(async (sink) => {
      sink.context(usage);
      // The same usage again changes nothing.
      sink.context(usage);
      sink.upsert({ id: "a1", kind: "assistant", text: "Done" });
    });
    const full = recorder(false);
    const patched = recorder(true);
    app.connect(full);
    app.connect(patched);
    expect(full.types()).toEqual(["snapshot"]);
    expect(patched.types()).toEqual(["snapshot"]);

    send({ type: "set_approval_mode", mode: "ask" });
    send({ type: "set_approval_mode", mode: "ask" });
    expect(full.types()).toEqual(["snapshot", "meta"]);
    expect(full.messages[1]).toMatchObject({ type: "meta", meta: { approvalMode: "ask", projects: [{ id: "workspace" }] } });
    expect(patched.messages.slice(1)).toEqual([{ type: "meta_patch", meta: { approvalMode: "ask" } }]);

    send({ type: "send", text: "cut it" });
    await turnDone();
    const patches = patched.messages.filter((message) => message.type === "meta_patch").map((message) => message.meta);
    expect(patches.filter((meta) => "context" in meta)).toEqual([{ context: usage }]);
    // Each meta the full client got differs from the one before.
    const metas = full.messages.filter((message) => message.type === "meta").map((message) => JSON.stringify(message.meta));
    expect(new Set(metas).size).toBe(metas.length);
    // Both end with the same state.
    expect(fold(patched.messages)).toEqual(fold(full.messages));
  });
});

describe("a long chat", () => {
  /** Three turns of a message and 69 tool calls. */
  const items = Array.from({ length: 210 }, (_, i): ChatItem =>
    i % 70 === 0 ? { id: `i${i}`, kind: "user", text: `turn ${i / 70}` } : { id: `i${i}`, kind: "tool", name: "Read", input: {}, status: "done" },
  );
  const long = (fields: Partial<SavedThread> = {}) => savedThread({ id: "long", items: structuredClone(items), ...fields });

  /** Folds what it gets as a page does: one that takes a chat's end, or one that gets whole chats. */
  function viewer(tail: boolean) {
    const messages: ServerMessage[] = [];
    let state: AppState | null = null;
    return {
      messages,
      metaPatches: true,
      tail,
      send(data: string) {
        messages.push(JSON.parse(data) as ServerMessage);
        state = applyServerMessage(state, JSON.parse(data) as ServerMessage);
      },
      get state(): AppState {
        return state!;
      },
    };
  }

  it("goes to the page from its last whole turns, and Show earlier brings the rest as it is by then", async () => {
    const store = memoryProjectStore([{ project: workspaceProject, threads: [long()] }]);
    const { app, send, turnDone } = setupWith({ store }, async (sink) => {
      sink.upsert({ id: "i5", kind: "tool", output: "late" });
      sink.upsert({ id: "a", kind: "assistant", text: "Done" });
    });
    const page = viewer(true);
    const older = viewer(false);
    app.connect(page);
    app.connect(older);
    expect([page.state.earlier, page.state.items[0]!.id, page.state.items.length]).toEqual([70, "i70", 140]);
    expect(older.state.items).toEqual(items);

    // A result for a call before the page's part doesn't land at its end.
    send({ type: "send", text: "go on" });
    await turnDone();
    expect(page.state.items).toEqual(older.state.items.slice(70));

    // Asked twice, as when the first answer is slow.
    app.handleMessage(page, { type: "load_earlier", before: 70 });
    app.handleMessage(page, { type: "load_earlier", before: 70 });
    expect(page.state.earlier).toBe(0);
    expect(page.state.items).toEqual(older.state.items);
    expect(page.state.items[5]).toMatchObject({ output: "late" });
    // The older page and the iPad app get the messages they always did.
    expect(older.state).not.toHaveProperty("earlier");
    expect(older.messages.filter((message) => "index" in message)).toEqual([]);
  });

  it("opens at once for a page that comes back to it, and another thread when it's gone or its kind is off", () => {
    const store = memoryProjectStore([{ project: workspaceProject, threads: [long(), long({ id: "newer", updatedAt: "2027-01-01T00:00:00.000Z" })] }]);
    const { app, send } = setupWith({ store });
    const landsOn = (want: string) => {
      const page = viewer(true);
      app.connect(page, want)();
      expect(page.messages.map((message) => message.type)).toEqual(["snapshot"]);
      return page.state.threadId;
    };
    expect(landsOn("long")).toBe("long");
    expect(landsOn("deleted")).toBe("newer");
    send({ type: "set_roles", roles: ["manager"] });
    expect(landsOn("long")).toBeNull();
  });
});

describe("chats", () => {
  it("start in this computer's chats, made on first use, reuse an empty one, stay put, and are never where a window lands", async () => {
    const store = memoryProjectStore([{ project: workspaceProject }]);
    const measured: string[][] = [];
    const storage: NonNullable<AppOptions["storage"]> = {
      measure: async (computerId, entries) => {
        measured.push(entries.map((entry) => entry.name));
        return { computerId, disks: [], projects: [], measuredAt: new Date().toISOString() };
      },
      card: async () => ({ state: "none", problem: "" }),
    };
    const probe = async () => ({ duration: null, channels: null, loudness: null });
    const library = createLibrary({ store: memoryLibraryStore(), cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-chat-lib-")), probe });
    const driveBrands: NonNullable<AppOptions["driveBrands"]> = () => ({
      status: () => undefined,
      onChange: () => {},
      refresh: async () => {},
      changedHere: () => {},
      moveToDrive: neverCreates,
      place: async () => {},
      mirror: async () => "",
    });
    const { app, client, send, turnDone } = setupWith({ store, driveBrands, storage, library }, async (sink) => sink.upsert({ id: "a", kind: "assistant", text: "A plan." }));
    expect(client.state.projectId).toBe("workspace");
    send({ type: "new_chat" });
    const chats = client.state.projects.find((project) => project.kind === "chat")!;
    expect(chats).toMatchObject({ name: "No project", icon: { kind: "lucide", name: "message-square-dashed", color: "gray" } });
    expect(chats.threads[0]?.title).toBe("New thread");
    expect(client.state.projectId).toBe(chats.id);
    const first = client.state.threadId!;
    send({ type: "new_chat" });
    expect(client.state.threadId).toBe(first);

    // Hidden from storage reports and project libraries.
    await app.measureStorage();
    expect(measured).toEqual([["work"]]);
    send({ type: "library_open", scope: { kind: "project", projectId: chats.id }, query: {} });
    expect(client.libraryViews.at(-1)?.scope).toEqual({ kind: "universal" });
    expect(client.libraryViews.at(-1)?.scopes.map((scope) => scope.label)).toEqual(["Universal"]);

    send({ type: "send", text: "Plan a video" });
    await turnDone();
    expect(client.state.projects.find((project) => project.id === chats.id)?.threads[0]?.title).toBe("Plan a video");
    send({ type: "new_chat" });
    const second = client.state.threadId!;
    expect(second).not.toBe(first);
    expect(client.state.projects.filter((project) => project.kind === "chat").map((project) => project.threads.length)).toEqual([2]);

    // Deleting a chat moves to another chat; deleting the last chat falls back to a real project instead of making another empty chat.
    send({ type: "delete_thread", threadId: second });
    expect(client.state.threadId).toBe(first);
    send({ type: "delete_thread", threadId: first });
    expect(client.state.projectId).toBe("workspace");
    expect(client.state.projects.find((project) => project.id === chats.id)?.threads).toEqual([]);

    // Adopting a chat folder is refused, and the built-in chats stay on this computer.
    const foreign = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-foreign-chat-"));
    fs.writeFileSync(path.join(foreign, "linker-edit.json"), JSON.stringify({ version: 2, kind: "chat", name: "Chats", resolve: null }));
    send({ type: "add_project", source: { kind: "folder", dir: foreign } });
    send({ type: "remove_project", projectId: chats.id });
    send({ type: "move_to_drive", projectId: chats.id });
    send({ type: "update_project", projectId: chats.id, name: "Mine", archived: true, pinned: true });
    expect(client.state.projects.filter((project) => project.kind === "chat")).toHaveLength(1);
    expect(client.state.projects.find((project) => project.id === chats.id)).toMatchObject({ name: "No project", archived: false, pinned: true });
    expect(client.state.projects.find((project) => project.id === chats.id)?.drive).toBeUndefined();
    // Each refusal says why.
    expect(client.toasts).toHaveLength(3);

    // A window lands in a project, after a restart too; on a manager only, where no project shows but the chats do, in none.
    const again = setupWith({ store });
    expect(again.client.state.projectId).toBe("workspace");
    again.send({ type: "set_roles", roles: ["manager"] });
    expect([again.client.state.projects.map((project) => project.name), again.client.state.threadId]).toEqual([["No project"], null]);
  });

  it("run beside a video turn that has Resolve, stay out of list_projects, and never get Resolve", async () => {
    const { open, opened } = gate();
    const started = gate();
    const replies: unknown[] = [];
    const listed: string[] = [];
    const library = createLibrary({
      store: memoryLibraryStore(),
      cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-chat-search-")),
      probe: async () => ({ duration: null, channels: null, loudness: null }),
    });
    const harness = setupWith(
      {
        resolveTools: async () => ({ text: "[]" }),
        library,
        store: memoryProjectStore([{ project: { ...workspaceProject, link: { kind: "local", name: "Interview", projectId: "r1" } } }]),
      },
      async () => {
        started.open();
        await opened;
        listed.push((await harness.app.resolveTool("list_projects", {})).text);
      },
      async () => {
        const caller = harness.client.state.threadId;
        replies.push(await harness.app.resolveTool("list_timelines", {}, caller));
        replies.push(await harness.app.libraryTool("library_search", {}, caller));
      },
    );
    const { client, send, allDone, scopes } = harness;
    send({ type: "send", text: "cut it" });
    await started.opened;

    send({ type: "new_chat" });
    expect(client.state.blocked).toBeNull();
    send({ type: "send", text: "What's a J-cut?" });
    await client.until((state) => state.items.length > 0 && !state.busy);
    expect(replies[0]).toEqual({ text: "This thread's turn doesn't work in Resolve, so Resolve calls are refused.", isError: true });
    expect(replies[1]).toMatchObject({ isError: false });
    expect(scopes.map((scope) => scope.kind)).toEqual(["video", "chat"]);
    open();
    await allDone();
    expect(JSON.parse(listed[0]!).projects.map((project: { name: string }) => project.name)).toEqual(["Interview"]);
  });
});

describe("graphic projects", () => {
  const graphic: SavedProject = {
    ...workspaceProject,
    id: "thumb",
    dir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-graphic-")), "Thumb"),
    name: "Thumb",
    kind: "graphic",
  };

  /** A GIMP that says what it was asked to run and to open, and saves a render when asked for one. */
  function fakeGimp(installed = true) {
    const runs: string[] = [];
    const inputs: Record<string, unknown>[] = [];
    const opened: string[] = [];
    const projects: GraphicProject[] = [];
    const gimp: Gimp = {
      status: () => (installed ? { state: "found", console: "gimp-console-3.exe", app: "gimp-3.exe", version: "3.2.8" } : { state: "not_installed", download: GIMP_DOWNLOAD_URL }),
      check: async () => gimp.status(),
      onStatus: () => {},
      run: async (tool, input, project) => {
        const dir = project.projectDir;
        runs.push(`${tool} in ${dir}`);
        inputs.push(input);
        projects.push(project);
        if (tool === "render") {
          fs.mkdirSync(path.join(dir, "renders"), { recursive: true });
          fs.writeFileSync(path.join(dir, "renders", `${String(input.name)}.png`), "png");
        }
        return { text: "{}", isError: false };
      },
      preview: async ({ out }) => {
        fs.writeFileSync(out, "png");
        return { width: 1280, height: 720, layers: [] };
      },
      open: (file) => void opened.push(file),
      close: () => {},
    };
    return { gimp, runs, inputs, opened, projects };
  }

  it("downloads the speech engine and looks for Resolve on a computer for video, and for GIMP on one for graphics", async () => {
    const saved: Settings = {};
    const settings = { load: () => ({ ...saved }), save: (changes: Settings) => void Object.assign(saved, changes) };
    const work: string[] = [];
    const transcriber = () =>
      createTranscriber({
        dir: "/tmp/transcripts",
        ready: () => false,
        prepare: (_onProgress, signal) =>
          new Promise((_resolve, reject) => {
            work.push("speech engine");
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      });
    const { gimp } = fakeGimp();
    const check = gimp.check;
    gimp.check = () => (work.push("GIMP"), check());
    const checkResolve = async (): Promise<ResolveStatus> => (work.push("Resolve"), { state: "not_running" });

    // An edit computer, as before roles: each starts by itself.
    const rig = setupWith({ settings, transcriber: transcriber(), gimp, checkResolve });
    rig.app.prepareTranscription();
    await rig.app.refreshResolve();
    expect(rig.client.state.roles).toEqual(["graphics", "video"]);
    expect(work).toEqual(["GIMP", "speech engine", "Resolve"]);

    // A laptop that drives the rig: the download stops, and nothing of video's or graphics' runs, after a restart too.
    rig.send({ type: "set_roles", roles: ["manager"] });
    expect(saved).toEqual({ roles: ["manager"] });
    await rig.client.until((state) => state.transcription.state === "idle");
    expect(rig.client.state.gimp).toBeUndefined();
    rig.disconnect();
    const laptop = setupWith({ settings, transcriber: transcriber(), gimp, checkResolve });
    laptop.app.prepareTranscription();
    await laptop.app.refreshResolve();
    laptop.send({ type: "refresh_resolve" });
    laptop.send({ type: "refresh_gimp" });
    laptop.send({ type: "transcription_setup" });
    expect(work).toEqual(["GIMP", "speech engine", "Resolve"]);

    // Only the user turns them back on.
    laptop.send({ type: "set_roles", roles: ["graphics", "video"] });
    expect(saved).toEqual({ roles: ["graphics", "video"] });
    expect(work).toEqual(["GIMP", "speech engine", "Resolve", "speech engine", "Resolve", "GIMP"]);
  });

  it("leaves a kind of project out while its role is off, refuses work in it, and keeps one role on", async () => {
    const { send, client } = setupWith({ store: memoryProjectStore([{ project: workspaceProject }, { project: graphic }]), gimp: fakeGimp().gimp });
    send({ type: "new_thread", projectId: "thumb" });
    const cover = client.state.threadId!;
    const shown = () => client.state.projects.map((project) => `${project.id}: ${project.threads.length}`);
    expect(shown()).toEqual(["workspace: 1", "thumb: 1"]);

    // Graphics off: its project drops out and the window on it moves on; nothing new is made in it, and nothing is deleted.
    send({ type: "set_roles", roles: ["video"] });
    expect(shown()).toEqual(["workspace: 1"]);
    expect(client.state.projectId).toBe("workspace");
    send({ type: "new_thread", projectId: "thumb" });
    send({ type: "add_project", source: { kind: "graphic", name: "Logo", from: { preset: "square" }, parent: PARENT } });
    send({ type: "select_thread", threadId: cover });
    expect(client.state.projectId).toBe("workspace");
    expect(client.toasts).toHaveLength(2);

    // The last role stays on.
    send({ type: "set_roles", roles: [] });
    expect(client.state.roles).toEqual(["video"]);
    expect(client.toasts).toHaveLength(3);

    // A manager only shows none of its projects; graphics back on brings its project back as it was.
    send({ type: "set_roles", roles: ["manager"] });
    expect([shown(), client.state.threadId]).toEqual([[], null]);
    send({ type: "set_roles", roles: ["graphics"] });
    expect(shown()).toEqual(["thumb: 1"]);
    expect(client.state.threadId).toBe(cover);
  });

  it("runs a graphic turn while a video turn has Resolve, with GIMP's tools and not Resolve's", async () => {
    const { open, opened } = gate();
    const started = gate();
    const { gimp, runs } = fakeGimp();
    const replies: unknown[] = [];
    const harness = setupWith(
      { store: memoryProjectStore([{ project: workspaceProject }, { project: graphic }]), gimp, resolveTools: async () => ({ text: "[]" }) },
      () => (started.open(), opened),
      async () => {
        const thread = harness.client.state.threadId;
        replies.push(await harness.app.graphicTool("render", { name: "thumb" }, thread));
        replies.push(await harness.app.resolveTool("list_timelines", {}, thread));
      },
    );
    const { app, client, send, allDone, scopes } = harness;
    send({ type: "send", text: "cut it" });
    await started.opened;
    const video = client.state.threadId;

    send({ type: "new_thread", projectId: "thumb" });
    expect(client.state.blocked).toBeNull();
    send({ type: "send", text: "make a thumbnail" });
    await client.until((state) => state.items.length > 0 && !state.busy);
    expect(replies).toEqual([
      { text: "{}", isError: false },
      { text: "This thread's turn doesn't work in Resolve, so Resolve calls are refused.", isError: true },
    ]);
    expect(runs).toEqual([`render in ${graphic.dir}`]);
    expect(scopes.map((scope) => scope.kind)).toEqual(["video", "graphic"]);
    // The video turn still has Resolve to itself, and GIMP's tools aren't its.
    expect(await app.graphicTool("render", { name: "thumb" }, video)).toEqual({
      text: "No turn is running in a graphic project for this thread, so graphic tools are refused.",
      isError: true,
    });
    send({ type: "new_thread", projectId: "workspace" });
    expect(client.state.blocked?.message).toBe('Claude is working in "cut it". One thread works in Resolve at a time.');
    open();
    await allDone();
  });

  it("gives a graphic turn the graphic skills while a video turn has Resolve, and not the video ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-app-skills-"));
    for (const [name, kind] of [["thumbnails", "graphic"], ["color-grading", "video"]] as const) {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nkind: ${kind}\ndescription: For ${kind} projects.\n---\n\nHow ${name} is done.`);
    }
    const { open, opened } = gate();
    const started = gate();
    const replies: unknown[] = [];
    const harness = setupWith(
      { store: memoryProjectStore([{ project: workspaceProject }, { project: graphic }]), gimp: fakeGimp().gimp, skills: [{ label: "Linker-Edit", dir }] },
      () => (started.open(), opened),
      async () => {
        const thread = harness.client.state.threadId;
        for (const name of ["thumbnails", "color-grading"]) replies.push(await harness.app.skillTool("read_skill", { name }, thread));
      },
    );
    const { client, send, allDone } = harness;
    send({ type: "send", text: "cut it" });
    await started.opened;
    send({ type: "new_thread", projectId: "thumb" });
    send({ type: "send", text: "make a thumbnail" });
    await client.until((state) => state.items.length > 0 && !state.busy);
    expect(replies).toEqual([
      { text: expect.stringMatching(/\n\nHow thumbnails is done\.$/), isError: false },
      { text: 'There is no skill "color-grading". There are: thumbnails.', isError: true },
    ]);
    open();
    await allDone();
  });

  it("asks before a graphic change in supervised mode, and not before a read", async () => {
    const { gimp, runs } = fakeGimp();
    const replies: unknown[] = [];
    const harness = setupWith({ store: memoryProjectStore([{ project: graphic }]), gimp }, async () => {
      const thread = harness.client.state.threadId;
      replies.push(await harness.app.graphicTool("graphic_layers", { name: "thumb" }, thread));
      replies.push(await harness.app.graphicTool("set_text", { name: "thumb", layer: "title", text: "NEW" }, thread));
      replies.push(await harness.app.graphicTool("set_text", { name: "thumb", layer: "title", text: "NEWER" }, thread));
    });
    const { client, send, turnDone } = harness;
    send({ type: "set_approval_mode", mode: "ask" });
    send({ type: "send", text: "change the title" });
    await client.until((state) => state.approvals.length > 0);
    expect(client.state.approvals).toMatchObject([{ tool: "mcp__linker__set_text", input: { text: "NEW" } }]);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: false });
    await client.until((state) => state.approvals.length > 0);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: true });
    await turnDone();
    expect(replies).toEqual([
      { text: "{}", isError: false },
      { text: "The user declined this action.", isError: true },
      { text: "{}", isError: false },
    ]);
    expect(runs).toEqual([`graphic_layers in ${graphic.dir}`, `set_text in ${graphic.dir}`]);
  });
  it("asks before Linker's changes in supervised mode, and not before a read or outside a turn's thread", async () => {
    const calls: string[] = [];
    const linkerTools = createLinkerRelay({
      accessToken: async () => "token",
      mcpUrl: "https://mcp.example/mcp",
      fetch: (async (_url: string, init: RequestInit) => {
        const message = JSON.parse(String(init.body)) as { id: number; method: string; params?: { name: string } };
        if (message.method === "tools/call") calls.push(message.params!.name);
        const tools = [{ name: "get_page", annotations: { readOnlyHint: true } }, { name: "update_theme", annotations: { readOnlyHint: false } }];
        return Response.json({ jsonrpc: "2.0", id: message.id, result: message.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "{}" }] } });
      }) as typeof fetch,
    });
    const call = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { accent: "#ff0000" } } });
    const replies: unknown[] = [];
    const harness = setupWith({ linkerTools }, async () => {
      const thread = harness.client.state.threadId;
      replies.push(await harness.app.linkerMcp(call(1, "get_page"), thread));
      replies.push(await harness.app.linkerMcp(call(2, "update_theme"), thread));
      replies.push(await harness.app.linkerMcp(call(3, "get_page"), "another-thread"));
    });
    const { client, send, turnDone } = harness;
    send({ type: "set_approval_mode", mode: "ask" });
    send({ type: "send", text: "make my page red" });
    await client.until((state) => state.approvals.length > 0);
    expect(client.state.approvals).toMatchObject([{ tool: "mcp__linker_cool__update_theme", input: { accent: "#ff0000" } }]);
    send({ type: "approve", id: client.state.approvals[0]!.id, allow: false });
    await turnDone();
    expect(replies).toMatchObject([
      { id: 1, result: { content: [{ text: "{}" }] } },
      { id: 2, result: { content: [{ text: "The user declined this action." }], isError: true } },
      { id: 3, result: { content: [{ text: "No Linker-Edit turn is running for this thread, so Linker's tools are refused." }], isError: true } },
    ]);
    expect(calls).toEqual(["get_page"]);
  });

  it("adds a graphic from the user's GIMP file, leaves the file as it was, and shows each render in its panel", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-graphic-app-"));
    const source = path.join(home, "Channel template.xcf");
    fs.writeFileSync(source, "gimp xcf v011");
    const { gimp, opened, runs } = fakeGimp();
    const harness = setupWith({ store: fileProjectStore({ root: path.join(home, "projects"), legacyDir: path.join(home, "workspace") }), gimp }, async () => {
      const thread = harness.client.state.threadId;
      await harness.app.graphicTool("set_text", { name: "Channel template", layer: "{title}", text: "NEW" }, thread);
      await harness.app.graphicTool("render", { name: "Channel template" }, thread);
    });
    const { app, client, send, turnDone } = harness;
    send({ type: "add_project", source: { kind: "graphic", name: "Thumbnail", from: { file: source }, parent: home } });
    const project = client.state.projects.find((candidate) => candidate.kind === "graphic")!;
    expect(project).toMatchObject({ name: "Thumbnail", link: null, dir: path.join(home, "Thumbnail") });
    expect(client.state.projectId).toBe(project.id);
    // A copy needs no GIMP until the agent works on it.
    expect(runs).toEqual([]);
    expect(fs.readFileSync(path.join(project.dir, "graphics", "Channel template.xcf"), "utf8")).toBe("gimp xcf v011");
    expect(fs.readFileSync(source, "utf8")).toBe("gimp xcf v011");
    expect(client.graphics.at(-1)).toEqual({ name: "Channel template", render: null, outdatedInGimp: false });

    send({ type: "open_in_gimp", projectId: project.id, name: "Channel template" });
    expect(opened).toEqual([path.join(project.dir, "graphics", "Channel template.xcf")]);
    send({ type: "send", text: "change the title" });
    await turnDone();
    const shown = client.graphics.at(-1)!;
    expect(shown).toMatchObject({ name: "Channel template", outdatedInGimp: true, render: { url: expect.stringMatching(new RegExp(`^/graphic/${project.id}/Channel%20template\\.png\\?v=\\d+$`)) } });
    expect(app.graphicRender(project.id, "Channel template")).toBe(path.join(project.dir, "renders", "Channel template.png"));
    expect(app.graphicRender(project.id, "../Channel template")).toBeNull();
    // Opening it again in GIMP shows the agent's version there.
    send({ type: "open_in_gimp", projectId: project.id, name: "Channel template" });
    expect(client.graphics.at(-1)).toMatchObject({ outdatedInGimp: false });
  });

  it("starts a graphic from a template of its brand or Your own, which stays byte for byte as it was, and lists them all with previews", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-template-app-"));
    const own = path.join(home, "templates");
    const { gimp, projects: called } = fakeGimp();
    const harness = setupWith(
      {
        store: fileProjectStore({ root: path.join(home, "projects"), legacyDir: path.join(home, "workspace") }),
        collections: fileCollectionStore({ root: home }),
        templates: own,
        linker: linkerWithOrgs([{ id: "org_ferret", name: "Ferret Media", imageUrl: null }]),
        gimp,
      },
      async () => {
        await harness.app.graphicTool("list_templates", {}, harness.client.state.threadId);
      },
    );
    const { app, client, send, turnDone } = harness;
    const brand = client.state.collections.find((collection) => collection.name === "Ferret Media")!;
    const brandDir = path.join(home, "collections", "ferret-media", "templates");
    const drop = (collectionId: string | null, name: string, text: string) => app.addTemplate(collectionId, name, Readable.from([Buffer.from(text)]));
    expect(await drop(null, "Thumbnail.xcf", "your own")).toEqual({ name: "Thumbnail", replaced: false });
    await drop(null, "Story.xcf", "story");
    await drop(brand.id, "Thumbnail.xcf", "the brand's");
    await expect(drop("gone", "Thumbnail.xcf", "")).rejects.toThrow("is gone");
    const before = fs.readFileSync(path.join(brandDir, "Thumbnail.xcf"));

    // GIMP renders each preview behind the list, which then shows it.
    const listed = (state: AppState) => [...(state.templates ?? []), ...state.collections.flatMap((collection) => collection.templates ?? [])];
    await client.until((state) => listed(state).length === 3 && listed(state).every((template) => template.preview));
    expect(client.state.templates).toEqual([
      { name: "Story", file: path.join(own, "Story.xcf"), preview: { url: expect.stringMatching(/^\/template\/own\/Story\.png\?v=\d+-5$/), width: 1280, height: 720 } },
      { name: "Thumbnail", file: path.join(own, "Thumbnail.xcf"), preview: expect.objectContaining({ url: expect.stringMatching(/^\/template\/own\/Thumbnail\.png/) }) },
    ]);
    expect(client.state.collections.find((collection) => collection.id === brand.id)!.templates).toEqual([
      { name: "Thumbnail", file: path.join(brandDir, "Thumbnail.xcf"), preview: expect.objectContaining({ url: expect.stringMatching(new RegExp(`^/template/${brand.id}/Thumbnail\\.png`)) }) },
    ]);
    expect(app.templatePreview("own", "Story")).toBe(path.join(own, ".previews", "Story.png"));
    expect(app.templatePreview(brand.id, "Story")).toBeNull();
    expect(app.templatePreview("own", "../Story")).toBeNull();

    send({ type: "add_project", source: { kind: "graphic", name: "Episode 12", from: { template: "thumbnail" }, parent: path.join(home, "projects") }, collectionId: brand.id });
    const project = client.state.projects.find((candidate) => candidate.kind === "graphic")!;
    expect(project).toMatchObject({ name: "Episode 12" });
    expect(fs.readFileSync(path.join(project.dir, "graphics", "Thumbnail.xcf"), "utf8")).toBe("the brand's");
    expect(fs.readFileSync(path.join(brandDir, "Thumbnail.xcf")).equals(before)).toBe(true);
    // Its agent's templates are Your own with the brand's on top.
    send({ type: "send", text: "which templates are there?" });
    await turnDone();
    expect(called.at(-1)!.templates.map((template) => [template.name, template.root.label])).toEqual([
      ["Story", "Your own"],
      ["Thumbnail", 'Brand "Ferret Media"'],
    ]);

    send({ type: "add_project", source: { kind: "graphic", name: "Short", from: { template: "Banner" }, parent: path.join(home, "projects") } });
    expect(client.toasts.at(-1)).toBe('There is no template "Banner" for it any more.');
    send({ type: "remove_template", collectionId: null, name: "Story" });
    expect(client.state.templates!.map((template) => template.name)).toEqual(["Thumbnail"]);
    expect(fs.readdirSync(own)).toEqual([".previews", "Thumbnail.xcf"]);
  });

  it("edits a template itself in a project of its own, copying it before each turn so a change can be put back", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-edit-template-"));
    const { gimp, runs, projects: called } = fakeGimp();
    const harness = setupWith(
      {
        store: fileProjectStore({ root: path.join(home, "projects"), legacyDir: path.join(home, "workspace") }),
        collections: fileCollectionStore({ root: home }),
        templates: path.join(home, "templates"),
        linker: linkerWithOrgs([{ id: "org_ferret", name: "Ferret Media", imageUrl: null }]),
        gimp,
      },
      async () => {
        await harness.app.graphicTool("set_text", { name: "Thumbnail", layer: "{title}", color: "#ff0000" }, harness.client.state.threadId);
        // GIMP saves the change into the template.
        fs.writeFileSync(template, "red title");
      },
    );
    const { app, client, send, turnDone } = harness;
    const brand = client.state.collections.find((collection) => collection.name === "Ferret Media")!;
    await app.addTemplate(brand.id, "Thumbnail.xcf", Readable.from([Buffer.from("white title")]));
    const template = path.join(home, "collections", "ferret-media", "templates", "Thumbnail.xcf");

    send({ type: "edit_template", collectionId: brand.id, name: "Thumbnail" });
    const project = client.state.projects.find((candidate) => candidate.id === client.state.projectId)!;
    expect(project).toMatchObject({ name: "Thumbnail template", kind: "graphic" });
    expect(JSON.parse(fs.readFileSync(path.join(project.dir, "linker-edit.json"), "utf8"))).toMatchObject({ kind: "graphic", template, collection: { id: brand.id } });
    expect(client.graphics.at(-1)).toEqual({ name: "Thumbnail", render: null, outdatedInGimp: false, template: { file: template, backups: [] } });

    send({ type: "send", text: "make the title red" });
    await turnDone();
    expect(called.at(-1)).toMatchObject({ projectDir: project.dir, template });
    expect(fs.readFileSync(template, "utf8")).toBe("red title");
    const [before] = client.graphics.at(-1)!.template!.backups;
    expect(fs.readFileSync(path.join(project.dir, "backups", before!.name), "utf8")).toBe("white title");

    runs.length = 0;
    send({ type: "restore_template", projectId: project.id, backup: before!.name });
    await client.until(() => client.graphics.at(-1)!.template!.backups.length === 2);
    expect(fs.readFileSync(template, "utf8")).toBe("white title");
    // The red one is kept too, so putting back is undone the same way, and the panel shows the template as it is now.
    expect(fs.readFileSync(path.join(project.dir, "backups", client.graphics.at(-1)!.template!.backups[0]!.name), "utf8")).toBe("red title");
    expect(runs).toEqual([`render in ${project.dir}`]);

    // Editing it again opens the same project.
    send({ type: "new_chat" });
    expect(client.state.projectId).not.toBe(project.id);
    send({ type: "edit_template", collectionId: brand.id, name: "Thumbnail" });
    expect(client.state.projectId).toBe(project.id);
    expect(client.state.projects.filter((candidate) => candidate.kind === "graphic")).toHaveLength(1);
    send({ type: "edit_template", collectionId: brand.id, name: "Banner" });
    expect(client.toasts.at(-1)).toBe('There is no template "Banner" any more.');
  });

  it("saves a version after each graphic turn, restores one as a new version, and says GIMP shows an older one", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-graphic-versions-"));
    const source = path.join(home, "Thumb.xcf");
    fs.writeFileSync(source, "gimp xcf blank");
    const { gimp, opened } = fakeGimp();
    const run = gimp.run;
    gimp.run = async (tool, input, project) => {
      if (tool === "set_text") fs.writeFileSync(path.join(project.projectDir, "graphics", "Thumb.xcf"), `gimp xcf ${String(input.text)}`);
      return run(tool, input, project);
    };
    const titled = (text: string): Script => async (sink) => {
      const input = { name: "Thumb", layer: "title", text };
      sink.upsert({ id: `set-${text}`, kind: "tool", name: "mcp__linker__set_text", input, status: "done" });
      await harness.app.graphicTool("set_text", input, harness.client.state.threadId);
      await harness.app.graphicTool("render", { name: "Thumb" }, harness.client.state.threadId);
    };
    const turnStarted = gate();
    const finishTurn = gate();
    const harness = setupWith(
      { store: fileProjectStore({ root: path.join(home, "projects"), legacyDir: path.join(home, "workspace") }), gimp, graphicHistory: true },
      titled("WHITE"),
      titled("RED"),
      async () => (turnStarted.open(), finishTurn.opened),
    );
    const { app, client, send, turnDone } = harness;
    send({ type: "add_project", source: { kind: "graphic", name: "Thumbnail", from: { file: source }, parent: path.join(home, "projects") } });
    const project = client.state.projects.find((candidate) => candidate.kind === "graphic")!;
    const xcf = path.join(project.dir, "graphics", "Thumb.xcf");
    send({ type: "send", text: "Make the title white" });
    await turnDone();
    send({ type: "send", text: "Make it red" });
    await turnDone();
    const [red, white] = client.histories.at(-1)!;
    expect([red, white]).toMatchObject([
      { subject: "Make it red", agent: "claude", actions: ['set_text {"name":"Thumb","layer":"title","text":"RED"}'], graphics: ["Thumb"] },
      { subject: "Make the title white", changes: ['"Thumb": new graphic'], graphics: ["Thumb"] },
    ]);
    expect((await app.graphicVersion(project.id, white!.commit, "Thumb"))?.toString()).toBe("png");
    expect(await app.graphicVersion(project.id, white!.commit, "../Thumb")).toBeNull();

    send({ type: "open_in_gimp", projectId: project.id, name: "Thumb" });
    expect(opened).toEqual([xcf]);
    send({ type: "restore_version", projectId: project.id, commit: white!.commit });
    await client.until(() => client.histories.at(-1)!.length === 3);
    expect(client.histories.at(-1)![0]).toMatchObject({ subject: `Restored ${white!.commit}: Make the title white`, agent: null, graphics: ["Thumb"] });
    expect(fs.readFileSync(xcf, "utf8")).toBe("gimp xcf WHITE");
    // GIMP still shows the red title it opened.
    expect(client.graphics.at(-1)).toMatchObject({ name: "Thumb", outdatedInGimp: true });

    // Not while the agent may be saving the same file.
    send({ type: "send", text: "Wait" });
    await turnStarted.opened;
    send({ type: "restore_version", projectId: project.id, commit: red!.commit });
    expect(client.toasts.at(-1)).toBe("Wait for the agent to finish, then restore.");
    finishTurn.open();
    await turnDone();
    expect(fs.readFileSync(xcf, "utf8")).toBe("gimp xcf WHITE");
  });

  it("sends a graphic's renders only to the pages looking at its project, as graphic turns run side by side", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-graphic-viewers-"));
    for (const name of ["A", "B"]) {
      fs.mkdirSync(path.join(home, name, "graphics"), { recursive: true });
      fs.writeFileSync(path.join(home, name, "graphics", "Thumb.xcf"), "");
    }
    const store = memoryProjectStore([{ project: { ...graphic, id: "a", dir: path.join(home, "A") } }, { project: { ...graphic, id: "b", dir: path.join(home, "B") } }]);
    const onB = testClient();
    const harness = setupWith({ store, gimp: fakeGimp().gimp }, async () => {
      await harness.app.graphicTool("render", { name: "Thumb" }, onB.state.threadId);
    });
    const { app, client } = harness;
    expect(client.state.projectId).toBe("a");
    app.connect(onB);
    app.handleMessage(onB, { type: "new_thread", projectId: "b" });
    app.handleMessage(onB, { type: "send", text: "render it" });
    await onB.until((state) => state.items.length > 0 && !state.busy);
    expect(onB.graphics).toMatchObject([{ name: "Thumb", render: { url: expect.stringMatching(/^\/graphic\/b\/Thumb\.png/) } }]);
    expect(client.graphics).toEqual([]);
  });

  describe("a video's thumbnail", () => {
    const LAUNCH = { kind: "local", name: "Launch", projectId: "launch-id" } as const;

    /**
     * A video project linked to the Resolve project "Launch", started from a brief, in a series of the brand Ferret
     * Media, and a Resolve whose stills are PNGs saying which of count they are.
     */
    function thumbnailHarness(resolve: () => ResolveCheck = () => connected("Launch", "launch-id"), ...scripts: Script[]) {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-thumbnail-"));
      const video = path.join(home, "workspace");
      fs.mkdirSync(video);
      fs.writeFileSync(path.join(video, "linker-edit.json"), JSON.stringify({ version: 1, name: "Launch", resolve: LAUNCH }));
      expect(writeBrief(video, { title: "How we cut the launch", footage: home, concept: "", script: "" })).toBeNull();
      const fakes = fakeGimp();
      const stills: { projectDir: string; count: number; blocked: string | undefined }[] = [];
      const harness = setupWith(
        {
          store: fileProjectStore({ root: path.join(home, "projects"), legacyDir: video }),
          collections: fileCollectionStore({ root: home }),
          templates: path.join(home, "templates"),
          linker: linkerWithOrgs([{ id: "org_ferret", name: "Ferret Media", imageUrl: null }]),
          gimp: fakes.gimp,
          checkResolve: async () => resolve(),
          timelineStills: async (projectDir, dir, count) => {
            stills.push({ projectDir, count, blocked: harness.client.state.blocked?.message });
            const files = Array.from({ length: count }, (_, n) => path.join(dir, `frame-${n}.png`));
            for (const [n, file] of files.entries()) fs.writeFileSync(file, `still ${n + 1} of ${count}`);
            return { timeline: "Edit", files };
          },
        },
        ...(scripts.length ? scripts : [async () => {}]),
      );
      const brand = harness.client.state.collections.find((collection) => collection.name === "Ferret Media")!;
      harness.send({ type: "create_collection", kind: "series", name: "Weekly", parentId: brand.id });
      const series = harness.client.state.collections.find((collection) => collection.name === "Weekly")!;
      harness.send({ type: "move_project", projectId: harness.client.state.projectId!, collectionId: series.id });
      const thumbnail = () => harness.client.state.projects.find((project) => project.kind === "graphic");
      return { ...harness, ...fakes, home, brand, series, stills, thumbnail, videoId: harness.client.state.projectId! };
    }

    it("is a graphic project in the video's series, from its thumbnail template, whose agent starts with the brief's title and 6 stills", async () => {
      const { app, client, send, home, brand, series, stills, thumbnail, videoId, prompts, scopes, dirs, runs, turnDone } = thumbnailHarness();
      const drop = (collectionId: string | null, name: string) => app.addTemplate(collectionId, name, Readable.from([Buffer.from(`${collectionId ?? "own"}: ${name}`)]));
      await drop(null, "YouTube thumbnail.xcf");
      await drop(brand.id, "Thumbnail.xcf");
      await drop(series.id, "Weekly thumbnail.xcf");
      await drop(series.id, "Banner.xcf");
      const template = path.join(home, "collections", "weekly", "templates", "Weekly thumbnail.xcf");

      send({ type: "make_thumbnail", projectId: videoId });
      await client.until((state) => state.projectId === thumbnail()?.id && state.items.length > 0);
      await turnDone();
      const project = thumbnail()!;
      expect(project).toMatchObject({ name: "Launch thumbnail", link: null });
      expect(client.state.collections.find((collection) => collection.id === series.id)!.projectIds).toContain(project.id);
      // Resolve was taken for the stills, and free again after.
      expect(stills).toEqual([{ projectDir: path.join(home, "workspace"), count: 6, blocked: "Taking stills for a thumbnail in Resolve…" }]);
      expect(app.busy()).toBe(false);
      expect(fs.readdirSync(path.join(project.dir, "stills"))).toEqual(["still-1.png", "still-2.png", "still-3.png", "still-4.png", "still-5.png", "still-6.png"]);
      expect(fs.readFileSync(path.join(project.dir, "stills", "still-6.png"), "utf8")).toBe("still 6 of 6");
      // The series' template, copied: the template stays as it was, and GIMP made nothing.
      expect(fs.readFileSync(path.join(project.dir, "graphics", "Weekly thumbnail.xcf"), "utf8")).toBe(`${series.id}: Weekly thumbnail.xcf`);
      expect(fs.readFileSync(template, "utf8")).toBe(`${series.id}: Weekly thumbnail.xcf`);
      expect(runs).toEqual([]);
      expect(scopes.at(-1)).toMatchObject({ kind: "graphic" });
      expect(dirs.at(-1)).toBe(project.dir);
      expect(prompts).toEqual([
        'Make the YouTube thumbnail for the video "How we cut the launch".\n\n' +
          '6 stills from its timeline "Edit" are in stills/, in the order they come in the video: still-1.png, still-2.png, still-3.png, still-4.png, still-5.png, still-6.png. Look at them, and build the thumbnail around the one that sells the video best.\n\n' +
          'Work on graphics/Weekly thumbnail.xcf, a copy of the template "Weekly thumbnail".',
      ]);
    });

    it("is a blank YouTube thumbnail made in GIMP when no template has thumbnail in its name", async () => {
      const { client, send, thumbnail, videoId, prompts, runs, inputs, turnDone } = thumbnailHarness();
      send({ type: "make_thumbnail", projectId: videoId });
      await client.until((state) => state.projectId === thumbnail()?.id && state.items.length > 0);
      await turnDone();
      expect(runs).toEqual([`graphic_new in ${thumbnail()!.dir}`]);
      expect(inputs).toEqual([{ name: "Launch thumbnail", preset: "youtube_thumbnail" }]);
      expect(prompts[0]).toMatch(/\n\nWork on graphics\/Launch thumbnail\.xcf, a blank YouTube thumbnail\.$/);
    });

    it("isn't made without the video open in Resolve, or while Resolve is busy, and says why", async () => {
      let resolve: ResolveCheck = { state: "not_running" };
      const { open, opened } = gate();
      const started = gate();
      const { client, send, stills, thumbnail, videoId, app, allDone } = thumbnailHarness(
        () => resolve,
        () => (started.open(), opened),
      );
      const refusal = async () => {
        const before = client.toasts.length;
        send({ type: "make_thumbnail", projectId: videoId });
        await client.until(() => client.toasts.length > before);
        return client.toasts.at(-1);
      };
      expect(await refusal()).toBe('Resolve isn\'t running. The thumbnail starts from stills of the video: open "Launch" in Resolve, then make the thumbnail.');
      resolve = connected("Pilot", "pilot-id");
      expect(await refusal()).toBe('Resolve has "Pilot" open. The thumbnail starts from stills of the video: open "Launch" in Resolve, then make the thumbnail.');
      expect(app.busy()).toBe(false);
      // A turn in the video holds Resolve.
      resolve = connected("Launch", "launch-id");
      send({ type: "send", text: "cut it" });
      await started.opened;
      expect(await refusal()).toBe("Resolve is busy with a turn, a render or an open. Make the thumbnail when it's done.");
      expect(stills).toEqual([]);
      expect(thumbnail()).toBeUndefined();
      open();
      await allDone();
    });
  });

  it("makes a blank graphic at a preset size in GIMP, and says where to get GIMP when it isn't installed", async () => {
    const missing = fakeGimp(false);
    const without = setupWith({ gimp: missing.gimp });
    without.send({ type: "add_project", source: { kind: "graphic", name: "Thumbnail", from: { preset: "youtube_thumbnail" }, parent: PARENT } });
    await without.client.until(() => without.client.toasts.length > 0);
    expect(without.client.toasts).toEqual([expect.stringContaining(GIMP_DOWNLOAD_URL)]);
    expect(without.client.state.projects.map((project) => project.kind)).toEqual(["video"]);
    expect(without.client.state.gimp).toEqual({ state: "not_installed", download: GIMP_DOWNLOAD_URL });

    const { gimp, runs } = fakeGimp();
    const { client, send } = setupWith({ gimp });
    send({ type: "add_project", source: { kind: "graphic", name: "Ep 12: thumbnail", from: { preset: "youtube_thumbnail" }, parent: PARENT } });
    await client.until((state) => state.projects.length === 2);
    expect(runs).toEqual([`graphic_new in ${PARENT}/1`]);
    expect(client.state.projects[1]).toMatchObject({ kind: "graphic", name: "Ep 12: thumbnail" });
    expect(client.toasts).toEqual(['Making "Ep 12: thumbnail" in GIMP…']);
  });
});

describe("graphic design projects", () => {
  /** A Figma bridge behind a server of its own, and a fake plugin to connect to it. */
  async function figma() {
    const token = "9".repeat(48);
    const bridge = createFigmaBridge({ token });
    const server = http.createServer().on("upgrade", (req, socket, head) => bridge.upgrade(req, socket, head));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return {
      option: { bridge, folder: path.join(os.tmpdir(), "figma-plugin") },
      connect: (file: string, name: string, key: string | null) => connectFakePlugin({ port, token, file, name, key }),
      close: () => (bridge.close(), server.close()),
    };
  }

  it("takes the next Figma file the plugin runs in, and its turn works there with Figma's tools while a video turn has Resolve", async () => {
    const posters: SavedProject = { ...workspaceProject, id: "posters", dir: fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-design-")), name: "Posters", kind: "design" };
    const plugin = await figma();
    const { open, opened } = gate();
    const started = gate();
    const replies: unknown[] = [];
    const harness = setupWith(
      { store: memoryProjectStore([{ project: workspaceProject }, { project: posters }]), figma: plugin.option, resolveTools: async () => ({ text: "[]" }) },
      () => (started.open(), opened),
      async () => {
        const thread = harness.client.state.threadId;
        replies.push(await harness.app.graphicTool("graphic_new", { name: "Thumbnail", preset: "youtube_thumbnail" }, thread));
        replies.push(await harness.app.graphicTool("render", { name: "Thumbnail" }, thread));
        replies.push(await harness.app.resolveTool("list_timelines", {}, thread));
      },
    );
    const { app, client, send, allDone, scopes } = harness;
    try {
      send({ type: "send", text: "cut it" });
      await started.opened;
      const video = client.state.threadId;

      const design = () => client.state.projects.find((project) => project.kind === "design");
      expect([design()?.figma, client.state.figma?.state]).toEqual([null, "no_plugin"]);
      await plugin.connect("posters-file", "Posters", "AbC123");
      await client.until(() => design()?.figma?.file === "posters-file");
      expect(design()?.figma).toEqual({ file: "posters-file", name: "Posters", key: "AbC123" });
      expect(client.state.figma).toEqual({ state: "connected", folder: plugin.option.folder, files: [{ file: "posters-file", name: "Posters" }] });

      send({ type: "new_thread", projectId: "posters" });
      expect(client.state.blocked).toBeNull();
      send({ type: "send", text: "make a thumbnail" });
      await client.until((state) => state.items.length > 0 && !state.busy);
      expect(replies[0]).toMatchObject({ isError: false });
      expect(replies.slice(1)).toEqual([
        { text: JSON.stringify({ file: "renders/Thumbnail.png", width: 1, height: 1 }), isError: false, images: [path.join(posters.dir, "renders", "Thumbnail.png")] },
        { text: "This thread's turn doesn't work in Resolve, so Resolve calls are refused.", isError: true },
      ]);
      expect(client.graphics.at(-1)?.render?.url).toMatch(/^\/graphic\/posters\/Thumbnail\.png\?v=\d+$/);
      expect(scopes.map((scope) => scope.kind)).toEqual(["video", "design"]);
      expect(await app.graphicTool("render", { name: "Thumbnail" }, video)).toMatchObject({ isError: true });
    } finally {
      open();
      await allDone();
      plugin.close();
      fs.rmSync(posters.dir, { recursive: true, force: true });
    }
  });

  it("links to a file picked from those the plugin runs in, and follows the file's new name", async () => {
    const plugin = await figma();
    const { client, send, store } = setupWith({ store: memoryProjectStore([{ project: workspaceProject }]), figma: plugin.option });
    try {
      await plugin.connect("first", "First", null);
      await client.until((state) => state.figma?.state === "connected");
      send({ type: "add_project", source: { kind: "design", name: "Banner", file: "first", parent: PARENT } });
      const design = () => client.state.projects.find((project) => project.kind === "design")!;
      expect(design().figma).toEqual({ file: "first", name: "First", key: null });

      await plugin.connect("second", "Second", "K2");
      await client.until((state) => state.figma?.state === "connected" && state.figma.files.length === 2);
      // A project with a file keeps it when another file connects.
      expect(design().figma?.file).toBe("first");
      send({ type: "link_figma_file", projectId: design().id, file: "second" });
      expect(design().figma).toEqual({ file: "second", name: "Second", key: "K2" });

      // Running the plugin again in the renamed file, without the key this time.
      const renamed = await plugin.connect("second", "Second v2", null);
      await client.until(() => design().figma?.name === "Second v2");
      expect(design().figma).toEqual({ file: "second", name: "Second v2", key: "K2" });
      expect(store.load().find(({ project }) => project.kind === "design")?.project.figma).toEqual({ file: "second", name: "Second v2", key: "K2" });
      await renamed.close();
    } finally {
      plugin.close();
    }
  });

  it("takes only a file no other project works in, so a plugin reconnecting after a restart stays with its own project", async () => {
    const design = (id: string, figma?: FigmaLink): SavedProject => ({ ...workspaceProject, id, dir: `/projects/${id}`, name: id, kind: "design", ...(figma ? { figma } : {}) });
    const banner = { file: "banner-file", name: "Banner", key: "K1" };
    const plugin = await figma();
    // Linker-Edit starts again with Posters still waiting for its file, while the plugin runs on in Banner's.
    const { client } = setupWith({ store: memoryProjectStore([{ project: workspaceProject }, { project: design("banner", banner) }, { project: design("posters") }]), figma: plugin.option });
    const linked = (id: string) => client.state.projects.find((project) => project.id === id)?.figma;
    try {
      await plugin.connect("banner-file", "Banner", "K1");
      await client.until((state) => state.figma?.state === "connected");
      expect([linked("banner"), linked("posters")]).toEqual([banner, null]);

      await plugin.connect("posters-file", "Posters", null);
      await client.until(() => linked("posters")?.file === "posters-file");
      expect(linked("banner")).toEqual(banner);
    } finally {
      plugin.close();
    }
  });
});

describe("chats in memory", () => {
  const items = [{ id: "1", kind: "user" as const, text: "cut it" }];
  const other = savedThread({ id: "thread-2", items: [{ id: "2", kind: "user", text: "grade it" }] });

  function counted(threads: SavedThread[]) {
    const store = memoryProjectStore([{ project: workspaceProject, threads }]);
    const reads: string[] = [];
    const { readItems, saveThread } = store;
    store.readItems = (project, threadId) => {
      reads.push(threadId);
      return readItems(project, threadId);
    };
    return { store, reads, saveThread };
  }

  it("reads a chat when it's opened, and again after a minute without anyone looking at it", async () => {
    vi.useFakeTimers();
    try {
      const { store, reads } = counted([savedThread({ items }), other]);
      const { client, send } = setupWith({ store });
      send({ type: "select_thread", threadId: "thread-1" });
      reads.length = 0;
      await vi.advanceTimersByTimeAsync(130_000);
      send({ type: "select_thread", threadId: "thread-1" });
      expect(reads).toEqual([]);

      send({ type: "select_thread", threadId: "thread-2" });
      await vi.advanceTimersByTimeAsync(130_000);
      reads.length = 0;
      send({ type: "select_thread", threadId: "thread-1" });
      expect(reads).toEqual(["thread-1"]);
      expect(client.state.items).toEqual(items);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a chat while its turn runs or its last save failed, though nobody looks at it", async () => {
    vi.useFakeTimers();
    try {
      const { store, saveThread } = counted([savedThread({ items }), other]);
      const hold = gate();
      const { client, send, allDone } = setupWith({ store }, async (sink) => {
        sink.upsert({ id: "a1", kind: "assistant", text: "Working" });
        await hold.opened;
        sink.upsert({ id: "a1", kind: "assistant", text: "Done" });
      });
      send({ type: "select_thread", threadId: "thread-1" });
      send({ type: "send", text: "tighter" });
      await client.until((state) => state.items.some((item) => item.id === "a1"));
      send({ type: "select_thread", threadId: "thread-2" });
      store.saveThread = () => false;
      await vi.advanceTimersByTimeAsync(130_000);
      hold.open();
      await allDone();
      await vi.advanceTimersByTimeAsync(130_000);
      send({ type: "select_thread", threadId: "thread-1" });
      expect(client.state.items).toMatchObject([{ text: "cut it" }, { text: "tighter" }, { id: "a1", text: "Done" }]);

      // The next save that works has all of it.
      store.saveThread = saveThread;
      send({ type: "pin_thread", threadId: "thread-1", pinned: true });
      expect(store.threads.get("workspace")!.get("thread-1")!.items).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when a chat can't be read, sends nothing in it, and opens it once it can", async () => {
    const { store } = counted([savedThread({ items }), other]);
    const { readItems } = store;
    store.readItems = (project, threadId) => {
      if (threadId === "thread-1") throw new Error("This chat can't be read");
      return readItems(project, threadId);
    };
    const { app, client, send, prompts } = setupWith({ store });
    send({ type: "select_thread", threadId: "thread-1" });
    expect(client.state.items).toMatchObject([{ kind: "notice", tone: "error", text: "This chat can't be read" }]);
    send({ type: "send", text: "tighter" });
    await vi.waitFor(() => expect(client.refused).toEqual(["tighter"]));
    send({ type: "set_provider", provider: "codex" });
    expect(client.state.provider).toBe("claude");
    expect(client.toasts).toEqual(["This chat can't be read", "This chat can't be read"]);
    const read = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_thread", arguments: { threadId: "thread-1" } } };
    expect(await answer(app.control, read)).toMatchObject({ result: { isError: true } });
    expect(prompts).toEqual([]);

    store.readItems = readItems;
    send({ type: "select_thread", threadId: "thread-1" });
    expect(client.state.items).toEqual(items);
  });
});
