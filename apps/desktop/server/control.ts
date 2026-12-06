// Linker-Edit's own MCP server, at /mcp, for other programs on this computer: list the projects, start a thread with
// a prompt, send it more, read it and wait for its turn, as T3 Code's agents drive T3 Code. Stateless Streamable HTTP,
// one JSON answer per POST; server/http.ts lets only programs on this computer in.
import type { ChatItem, ProjectSummary, ThreadSummary } from "../shared/protocol.ts";
import type { App } from "./app.ts";
import { parse, type Reply } from "./linkerTools.ts";
import type { Thread } from "./thread.ts";

type Control = App["control"];

/** What a thread is doing, for a program that drives it. Approvals and questions only wait during a turn. */
type ThreadState = "idle" | "working" | "waiting_for_user";

const stateOf = ({ busy, waiting }: Pick<ThreadSummary, "busy" | "waiting">): ThreadState => (waiting ? "waiting_for_user" : busy ? "working" : "idle");

const WAITING = "The agent is waiting for the user to approve a step or answer a question in Linker-Edit. Only they can, there.";

const INSTRUCTIONS =
  "Linker-Edit runs Claude, Codex and Antigravity in chat threads that edit DaVinci Resolve projects, GIMP graphics and Figma designs. list_projects shows the projects and their threads. start_thread sends a prompt in a new thread and send_message a follow-up; wait_for_thread waits for the agent's turn to end, and read_thread reads the chat. The user answers approvals and questions in Linker-Edit.";

/** How many threads list_projects shows per project, newest first. */
const THREADS_LISTED = 10;
/** As T3 Code's t3_thread_wait. */
const WAIT_MS = 30_000;
const MAX_WAIT_MS = 45_000;

type Field = { type: "string" | "integer"; description: string };
type Fields = Record<string, Field>;
type Value<F extends Field> = F["type"] extends "string" ? string : number;
/** A tool's arguments as its schema has them: the required ones, and the rest optional. */
type ArgsOf<P extends Fields, R extends keyof P> = { [K in R]: Value<P[K]> } & { [K in Exclude<keyof P, R>]?: Value<P[K]> };
type Args = Record<string, string | number | undefined>;

interface ControlTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Fields; required: string[] };
  annotations: { readOnlyHint: boolean };
  run(control: Control, args: Args): Promise<string>;
}

/** A tool whose run gets the arguments its schema describes; callTool checks them against it. */
function tool<P extends Fields, R extends keyof P & string = never>({
  properties,
  required = [],
  run,
  ...rest
}: Omit<ControlTool, "inputSchema" | "run"> & { properties: P; required?: R[]; run(control: Control, args: ArgsOf<P, R>): Promise<string> }): ControlTool {
  return { ...rest, inputSchema: { type: "object", properties, required }, run: run as ControlTool["run"] };
}

/** The arguments a call gave, as the tool's schema has them, or what is wrong with them. */
function argsFor({ inputSchema }: ControlTool, raw: unknown): Args | string {
  const given = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const args: Args = {};
  for (const [name, field] of Object.entries(inputSchema.properties)) {
    const value = given[name] ?? undefined;
    if (value === undefined) {
      if (inputSchema.required.includes(name)) return `${name} is required.`;
    } else if (field.type === "string") {
      if (typeof value !== "string" || !value.trim()) return `${name} must be text.`;
      args[name] = value.trim();
    } else {
      if (!Number.isInteger(value)) return `${name} must be a whole number.`;
      args[name] = value as number;
    }
  }
  return args;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

function found(control: Control, threadId: string): Thread {
  const thread = control.thread(threadId);
  if (!thread) throw new Error(`There is no thread ${threadId} here. list_projects lists them.`);
  return thread;
}

/** A thread's id, title and state, and what its state asks of the caller. */
function described(thread: Thread) {
  const state = stateOf(thread.summary());
  return { threadId: thread.id, title: thread.title, state, ...(state === "waiting_for_user" ? { note: WAITING } : {}) };
}

function listed(project: ProjectSummary) {
  const threads = project.threads.filter((thread) => !thread.archived);
  return {
    id: project.id,
    name: project.name,
    kind: project.kind,
    openInResolve: project.open,
    ...(project.archived ? { archived: true } : {}),
    threads: threads.slice(0, THREADS_LISTED).map((thread) => ({ id: thread.id, title: thread.title, state: stateOf(thread), updatedAt: thread.updatedAt })),
    ...(threads.length > THREADS_LISTED ? { olderThreads: threads.length - THREADS_LISTED } : {}),
  };
}

/** Where a new thread goes: the project asked for, else the one open in Resolve, else the only one besides the chats without a project. */
function pickProject(projects: ProjectSummary[], projectId: string | undefined): ProjectSummary {
  const real = projects.filter((project) => project.kind !== "chat");
  const picked =
    projectId === undefined ? (projects.find((project) => project.open) ?? (real.length === 1 ? real[0] : undefined)) : projects.find((project) => project.id === projectId);
  if (picked) return picked;
  const choices = projects.map((project) => `${project.id} (${project.name})`).join(", ") || "none";
  throw new Error(`${projectId === undefined ? "Say which project with projectId" : `There is no project ${projectId} here`}. Projects: ${choices}.`);
}

/** A tool call is only its name and how it went. */
function itemText(item: ChatItem): string {
  switch (item.kind) {
    case "user":
      return `User: ${item.text}`;
    case "assistant":
      return `Assistant: ${item.text}`;
    case "tool":
      return `Tool ${item.name} (${item.status})`;
    case "notice":
      return `${item.tone === "error" ? "Error" : "Notice"}: ${item.text}`;
  }
}

function readThread(thread: Thread, limit: number): string {
  const { state, note } = described(thread);
  const shown = thread.items.slice(-limit);
  const left = thread.items.length - shown.length;
  const head = [
    `Thread: ${thread.title} (${thread.id})`,
    `State: ${state}`,
    ...(note ? [note] : []),
    ...(left ? [`${left} earlier items left out. Pass a larger limit to read them.`] : []),
  ];
  return [head.join("\n"), ...(shown.length ? shown.map(itemText) : ["Nothing in the chat yet."])].join("\n\n");
}

const TOOLS: ControlTool[] = [
  tool({
    name: "list_projects",
    description: `The projects on this computer: each one's id, name and kind, whether it is open in DaVinci Resolve, and its newest ${THREADS_LISTED} threads with their state (idle, working, or waiting_for_user).`,
    properties: {},
    annotations: { readOnlyHint: true },
    run: async (control) => json(control.projects().map(listed)),
  }),
  tool({
    name: "start_thread",
    description:
      "Starts a thread in a project with a prompt for its agent, as if the user had typed it in Linker-Edit. Without projectId it uses the project open in Resolve, else the only project. Returns the thread's id and state; then wait_for_thread and read_thread.",
    properties: {
      prompt: { type: "string", description: "The message for the agent." },
      projectId: { type: "string", description: "A project's id from list_projects." },
    },
    required: ["prompt"],
    annotations: { readOnlyHint: false },
    run: async (control, { prompt, projectId }) => json(described(await control.start(pickProject(control.projects(), projectId).id, prompt))),
  }),
  tool({
    name: "send_message",
    description:
      "Sends a message in a thread, as the user would. While the agent works, it steers the turn or waits in the queue for the next one, as Linker-Edit's follow-up setting says (sentAs: turn, steer or queue).",
    properties: {
      threadId: { type: "string", description: "The thread's id." },
      prompt: { type: "string", description: "The message for the agent." },
    },
    required: ["threadId", "prompt"],
    annotations: { readOnlyHint: false },
    run: async (control, { threadId, prompt }) => {
      const thread = found(control, threadId);
      const sentAs = await control.send(thread, prompt);
      return json({ ...described(thread), sentAs });
    },
  }),
  tool({
    name: "read_thread",
    description: "A thread's title, state and latest chat items as text. A tool call shows only its name and how it went.",
    properties: {
      threadId: { type: "string", description: "The thread's id." },
      limit: { type: "integer", description: "How many of the latest items to read; 30 when left out." },
    },
    required: ["threadId"],
    annotations: { readOnlyHint: true },
    run: async (control, { threadId, limit = 30 }) => readThread(found(control, threadId), Math.max(1, limit)),
  }),
  tool({
    name: "wait_for_thread",
    description: "Waits until the thread's agent stops working, or the time is up, and returns its state and last reply. Call it again while the state is still working.",
    properties: {
      threadId: { type: "string", description: "The thread's id." },
      timeoutMs: { type: "integer", description: `How long to wait, in milliseconds: ${WAIT_MS} when left out, ${MAX_WAIT_MS} at most.` },
    },
    required: ["threadId"],
    annotations: { readOnlyHint: true },
    run: async (control, { threadId, timeoutMs = WAIT_MS }) => {
      const thread = found(control, threadId);
      await control.whenThread(thread.id, () => stateOf(thread.summary()) !== "working", Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS));
      const reply = thread.items.findLast((item) => item.kind === "assistant");
      return json({ ...described(thread), lastAssistantMessage: reply?.text ?? null });
    },
  }),
];

async function callTool(control: Control, params: Record<string, unknown>) {
  const result = (text: string, isError = false) => ({ content: [{ type: "text", text }], isError });
  const called = TOOLS.find((candidate) => candidate.name === params.name);
  if (!called) return result(`There is no tool called ${String(params.name)}.`, true);
  const args = argsFor(called, params.arguments);
  if (typeof args === "string") return result(args, true);
  try {
    return result(await called.run(control, args));
  } catch (error) {
    return result(error instanceof Error ? error.message : String(error), true);
  }
}

const METHODS: Record<string, (control: Control, params: Record<string, unknown>) => unknown> = {
  initialize: (control, params) => ({
    protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "linker-edit", version: control.version },
    instructions: INSTRUCTIONS,
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools: TOOLS.map(({ run: _run, ...listedTool }) => listedTool) }),
  "tools/call": callTool,
};

/** The answer to one JSON-RPC message; null for a notification, which gets none. */
export async function answer(control: Control, raw: unknown): Promise<Reply | null> {
  const message = parse(raw);
  if (!message) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not a JSON-RPC request." } };
  if (message.id === undefined) return null;
  const method = METHODS[message.method];
  if (!method) return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } };
  return { jsonrpc: "2.0", id: message.id, result: await method(control, message.params ?? {}) };
}
