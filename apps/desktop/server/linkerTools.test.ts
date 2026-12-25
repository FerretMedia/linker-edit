import { describe, expect, it } from "vitest";
import { createLinkerRelay, SIGNED_OUT } from "./linkerTools.ts";

type Message = { id?: string | number; method: string; params?: { name?: string; arguments?: unknown } };
type Answer = (message: Message) => { status: number; body: unknown } | "offline";

const INSTRUCTIONS = "Linker is this person's link-in-bio page (linker.cool).";
const TOOLS = [
  { name: "get_page", annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "update_theme", annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "add_link", annotations: { readOnlyHint: false, destructiveHint: false } },
];
const PAGE = { content: [{ type: "text", text: '{"name":"Jo"}' }] };

/** mcp.linker.cool as it answers a signed-in account: connects, lists its tools, and answers each call. */
const linker: Answer = (message) => ({
  status: 200,
  body: {
    jsonrpc: "2.0",
    id: message.id,
    result: {
      initialize: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "linker", version: "1.0.0" }, instructions: INSTRUCTIONS },
      "tools/list": { tools: TOOLS },
      "tools/call": PAGE,
    }[message.method],
  },
});

function relayWith(answer: Answer, accessToken: () => Promise<string | null> = async () => "token-1") {
  let unlisted = 0;
  const sent: { url: string; authorization: string | null; message: Message }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const message = JSON.parse(String(init.body)) as Message;
    sent.push({ url, authorization: new Headers(init.headers).get("authorization"), message });
    const reply = answer(message);
    if (reply === "offline") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  const relay = createLinkerRelay({ accessToken, mcpUrl: "https://mcp.example/mcp", unlisted: () => unlisted++, fetch });
  const asked: { tool: string; input: unknown }[] = [];
  const ask = (allow: boolean) => async (tool: string, input: unknown) => (asked.push({ tool, input }), allow);
  return { relay, sent, asked, ask, unlisted: () => unlisted, calls: () => sent.filter(({ message }) => message.method === "tools/call").map(({ message }) => message.params?.name) };
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } } };
const listTools = { jsonrpc: "2.0", id: 2, method: "tools/list" };
const call = (id: number, name: string, args: object = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const toolError = (id: number, text: string) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
const instructionsOf = (reply: unknown) => (reply as { result: { instructions: string } }).result.instructions;

describe("Linker's tools through Linker-Edit", () => {
  it("without a Linker sign-in, connects with no tools, says to sign in, and sends Linker nothing", async () => {
    const { relay, sent } = relayWith(linker, async () => null);
    const connected = await relay(initialize);
    expect(connected).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    expect(instructionsOf(connected)).toContain(SIGNED_OUT);
    expect(await relay(listTools)).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(await relay(call(3, "get_page"))).toEqual(toolError(3, SIGNED_OUT));
    expect(sent).toEqual([]);
  });

  it("passes Linker's connect, with its instructions, and its tools on with the signed-in token", async () => {
    const { relay, sent } = relayWith(linker);
    expect(await relay(initialize)).toEqual({ jsonrpc: "2.0", id: 1, result: expect.objectContaining({ serverInfo: { name: "linker", version: "1.0.0" }, instructions: INSTRUCTIONS }) });
    expect(await relay(listTools)).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: TOOLS } });
    expect(sent.map(({ url, authorization, message }) => [url, authorization, message.method])).toEqual([
      ["https://mcp.example/mcp", "Bearer token-1", "initialize"],
      ["https://mcp.example/mcp", "Bearer token-1", "tools/list"],
    ]);
  });

  it("in supervised mode asks before a change and not before a read; with full access asks for nothing", async () => {
    const { relay, asked, ask, calls } = relayWith(linker);
    await relay(listTools);
    expect(await relay(call(3, "get_page"), ask(true))).toEqual({ jsonrpc: "2.0", id: 3, result: PAGE });
    expect(await relay(call(4, "update_theme", { accent: "#ff0000" }), ask(true))).toEqual({ jsonrpc: "2.0", id: 4, result: PAGE });
    expect(asked).toEqual([{ tool: "mcp__linker_cool__update_theme", input: { accent: "#ff0000" } }]);
    // Full access: the app passes no ask.
    await relay(call(5, "add_link", { url: "https://youtu.be/x" }));
    expect(asked).toHaveLength(1);
    expect(calls()).toEqual(["get_page", "update_theme", "add_link"]);
  });

  it("finds out which tools read before the first call, and asks about a tool Linker doesn't mark as a read", async () => {
    const { relay, asked, ask, calls } = relayWith(linker);
    await relay(call(1, "get_page"), ask(true));
    await relay(call(2, "brand_new_tool"), ask(true));
    expect(asked.map(({ tool }) => tool)).toEqual(["mcp__linker_cool__brand_new_tool"]);
    expect(calls()).toEqual(["get_page", "brand_new_tool"]);
  });

  it("sends nothing to Linker when the user declines a change", async () => {
    const { relay, ask, calls } = relayWith(linker);
    expect(await relay(call(3, "update_theme", { accent: "#000000" }), ask(false))).toEqual(toolError(3, "The user declined this action."));
    expect(calls()).toEqual([]);
  });

  it("tells the agent to sign in again when Linker turns the token away", async () => {
    const { relay } = relayWith(() => ({ status: 401, body: { error: "invalid_token", error_description: "Connect Linker again to sign in." } }));
    expect(await relay(call(3, "get_page"))).toEqual(toolError(3, "Linker didn't accept the sign-in. Sign in with Linker again in Linker-Edit."));
    // Still connects, so the agent can say why.
    expect(instructionsOf(await relay(initialize))).toContain("Sign in with Linker again in Linker-Edit.");
  });

  it("passes Linker's own refusal on when its AI connector is switched off, and says that it listed no tools", async () => {
    const off = "The AI connector is switched off in Linker’s settings. Switch it on there to use it again.";
    const { relay, unlisted } = relayWith(() => ({ status: 403, body: { error: off } }));
    expect(instructionsOf(await relay(initialize))).toContain(off);
    expect(await relay(call(3, "get_page"))).toEqual(toolError(3, off));
    expect(unlisted()).toBe(0);
    expect(await relay(listTools)).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(unlisted()).toBe(1);
  });

  it("says Linker can't be reached when it's offline or the sign-in can't be refreshed", async () => {
    expect(await relayWith(() => "offline").relay(call(3, "get_page"))).toEqual(toolError(3, "Linker can't be reached right now."));
    const refreshing = relayWith(linker, () => Promise.reject(new Error("getaddrinfo ENOTFOUND clerk.linker.cool")));
    expect(await refreshing.relay(call(3, "get_page"))).toEqual(toolError(3, "Linker can't be reached right now."));
    expect(refreshing.sent).toEqual([]);
  });

  it("answers no notification and sends none on", async () => {
    const { relay, sent } = relayWith(linker);
    expect(await relay({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(sent).toEqual([]);
  });
});
