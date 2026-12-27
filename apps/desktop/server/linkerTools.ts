// Linker's own tools (mcp.linker.cool) for the agents, with the Linker account signed in to Linker-Edit. The agents'
// "linker_cool" MCP server (agents/linkerAccountMcp.ts) hands every message to the Linker-Edit server, which passes
// it on with the person's token and, in supervised mode, asks the user before a change. Linker itself checks the
// token, the plan and that its AI connector is on.
import { LINKER_ACCOUNT_MCP_NAME } from "./rules.ts";

type Id = string | number;

/** A JSON-RPC request, or a notification when it has no id, from an MCP client. */
interface Incoming {
  id?: Id;
  method: string;
  params?: Record<string, unknown>;
}

/** A null id answers a message that couldn't be read as a request. */
export type Reply = { jsonrpc: "2.0"; id: Id | null } & ({ result: unknown } | { error: { code: number; message: string } });

/** Asks the user before a change; true when they allow it. */
export type Ask = (tool: string, input: Record<string, unknown>) => Promise<boolean>;

export const SIGNED_OUT = "Sign in with Linker in Linker-Edit to use Linker's tools.";
const SIGN_IN_AGAIN = "Linker didn't accept the sign-in. Sign in with Linker again in Linker-Edit.";
const UNREACHABLE = "Linker can't be reached right now.";
const DECLINED = "The user declined this action.";

/** An approval waits before a message goes out, so this is only Linker's own time. */
const TIMEOUT_MS = 30_000;

export function parse(raw: unknown): Incoming | null {
  const message = raw as { id?: unknown; method?: unknown; params?: unknown } | null;
  if (typeof message?.method !== "string") return null;
  const { id, params } = message;
  return {
    method: message.method,
    ...(typeof id === "string" || typeof id === "number" ? { id } : {}),
    ...(params && typeof params === "object" && !Array.isArray(params) ? { params: params as Record<string, unknown> } : {}),
  };
}

/** Linker-Edit's own answer by method, for a request it doesn't pass on to Linker, saying why. */
const LOCAL: Record<string, (why: string, params: Record<string, unknown>) => unknown> = {
  // The server still connects, so the agent reads why Linker's tools are off instead of finding them missing.
  initialize: (why, params) => ({
    protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "linker", version: "1.0.0" },
    instructions: `Linker's tools, for the person's link-in-bio page at linker.cool, are off right now. ${why}`,
  }),
  "tools/list": () => ({ tools: [] }),
  "tools/call": (why) => ({ content: [{ type: "text", text: why }], isError: true }),
  ping: () => ({}),
};

/** The answer to a message that doesn't go to Linker, saying why; null for a notification, which gets none. */
export function answerLocally(raw: unknown, why: string): Reply | null {
  const message = parse(raw);
  if (message?.id === undefined) return null;
  const local = LOCAL[message.method];
  return local
    ? { jsonrpc: "2.0", id: message.id, result: local(why, message.params ?? {}) }
    : { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: why } };
}

/** Linker's words in an error body: a string from its connector check, or a JSON-RPC error's message. */
function errorText(error: unknown): string | null {
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : null;
}

export interface LinkerRelayOptions {
  /** The signed-in account's token, refreshed when needed; null when signed out. */
  accessToken: () => Promise<string | null>;
  /** Linker's MCP server, https://mcp.linker.cool/mcp. */
  mcpUrl: string;
  /** Linker listed no tools though signed in, as while its AI connector is off. */
  unlisted?: () => void;
  fetch?: typeof fetch;
}

export type LinkerRelay = ReturnType<typeof createLinkerRelay>;

export function createLinkerRelay({ accessToken, mcpUrl, unlisted, fetch: fetchFn = fetch }: LinkerRelayOptions) {
  /** Which of Linker's tools only read, as its last tool list said. Every turn lists the tools when it starts. */
  let readOnly = new Map<string, boolean>();

  /** One message to Linker, which is stateless: its answer, or why there is none. */
  async function send(message: Incoming, token: string): Promise<{ reply: Reply } | { why: string }> {
    let response: Response;
    try {
      response = await fetchFn(mcpUrl, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { why: UNREACHABLE };
    }
    if (response.status === 401) return { why: SIGN_IN_AGAIN };
    const body = (await response.json().catch(() => null)) as (Reply & { error?: unknown }) | null;
    if (response.ok && body) return { reply: body };
    return { why: errorText(body?.error) ?? UNREACHABLE };
  }

  function remember(reply: Reply) {
    const tools = "result" in reply ? (reply.result as { tools?: unknown } | null)?.tools : undefined;
    if (!Array.isArray(tools)) return;
    readOnly = new Map(
      tools.map((tool: { name?: unknown; annotations?: { readOnlyHint?: unknown } }) => [String(tool.name), tool.annotations?.readOnlyHint === true]),
    );
  }

  /** Whether one of Linker's tools only reads; a tool its list doesn't mark so counts as a change. */
  async function onlyReads(name: unknown, token: string): Promise<boolean> {
    if (typeof name !== "string") return false;
    if (!readOnly.has(name)) {
      const listed = await send({ id: "tools", method: "tools/list" }, token);
      if ("reply" in listed) remember(listed.reply);
    }
    return readOnly.get(name) === true;
  }

  /** One message from an agent: Linker's answer, Linker-Edit's own when it doesn't go out, or null. With ask, changes wait for the user. */
  return async function relay(raw: unknown, ask?: Ask): Promise<Reply | null> {
    const message = parse(raw);
    // Linker keeps no session, so a notification means nothing to it.
    if (message?.id === undefined) return null;
    let token: string | null;
    try {
      token = await accessToken();
    } catch {
      return answerLocally(message, UNREACHABLE);
    }
    if (!token) return answerLocally(message, SIGNED_OUT);
    if (message.method === "tools/call" && ask) {
      const name = message.params?.name;
      const input = (message.params?.arguments ?? {}) as Record<string, unknown>;
      if (!(await onlyReads(name, token)) && !(await ask(`mcp__${LINKER_ACCOUNT_MCP_NAME}__${String(name)}`, input))) {
        return answerLocally(message, DECLINED);
      }
    }
    const sent = await send(message, token);
    if ("why" in sent) {
      if (message.method === "tools/list") unlisted?.();
      return answerLocally(message, sent.why);
    }
    if (message.method === "tools/list") remember(sent.reply);
    return sent.reply;
  };
}
