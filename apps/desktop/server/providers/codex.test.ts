import type { ThreadEvent } from "@openai/codex-sdk";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { codexOptions, createCodexSession } from "./codex.ts";
import { collectingSink, FIXTURES, testConfig } from "./testing.ts";

const fake = vi.hoisted(() => ({
  options: [] as unknown[],
  turns: [] as ThreadEvent[][],
  resumed: [] as string[],
  sandboxes: [] as string[],
  models: [] as [string | undefined, string | undefined][],
}));

vi.mock("@openai/codex-sdk", () => ({
  Codex: class {
    constructor(options: unknown) {
      fake.options.push(options);
    }
    resumeThread(id: string, options?: { sandboxMode: string; model?: string; modelReasoningEffort?: string }) {
      fake.resumed.push(id);
      return { ...this.startThread(options), id };
    }
    startThread(options?: { sandboxMode: string; model?: string; modelReasoningEffort?: string }) {
      if (options) fake.sandboxes.push(options.sandboxMode);
      if (options) fake.models.push([options.model, options.modelReasoningEffort]);
      return {
        id: "thread-new",
        runStreamed: async () => ({
          events: (async function* () {
            yield* fake.turns.shift() ?? [];
          })(),
        }),
      };
    }
  },
}));

const recorded = () =>
  fs
    .readFileSync(path.join(FIXTURES, "codex-turn.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ThreadEvent);

describe("Codex session", () => {
  it("turns a recorded turn into chat items, keeping each turn's items apart", async () => {
    fake.turns = [recorded(), recorded()];
    const { sink, items } = collectingSink();
    const codex = createCodexSession(testConfig);
    await codex.send("one", sink, new AbortController().signal);
    const firstTurn = items();
    expect(firstTurn.map((item) => [item.kind, item.kind === "tool" ? `${item.name} ${item.status}` : ""])).toEqual([
      ["assistant", ""],
      ["tool", "mcp__resolve__project_settings done"],
      ["assistant", ""],
      ["tool", "edit files done"],
      ["tool", "shell done"],
      ["assistant", ""],
    ]);
    expect(firstTurn[1]).toMatchObject({
      input: { action: "project_summary" },
      output: expect.stringContaining("Untitled Project"),
    });

    await codex.send("two", sink, new AbortController().signal);
    expect(items()).toHaveLength(firstTurn.length * 2);
  });

  it("never reuses an earlier turn's item ids in a session started after a restart", async () => {
    fake.turns = [recorded(), recorded()];
    const { sink, items } = collectingSink();
    await createCodexSession(testConfig).send("one", sink, new AbortController().signal);
    const before = items().length;
    await createCodexSession(testConfig, () => "auto", "thread-new").send("two", sink, new AbortController().signal);
    expect(items()).toHaveLength(before * 2);
    fake.resumed = [];
  });

  it("loads the SDK with the first turn, with the session's options", async () => {
    fake.turns = [[]];
    fake.options = [];
    const codex = createCodexSession(testConfig);
    expect(fake.options).toEqual([]);
    await codex.send("go", collectingSink().sink, new AbortController().signal);
    expect(fake.options).toEqual([codexOptions(testConfig)]);
  });

  it("continues a thread from before a restart", async () => {
    fake.turns = [[]];
    const codex = createCodexSession(testConfig, () => "auto", "thread-1");
    expect(codex.resumeId()).toBe("thread-1");
    await codex.send("go on", collectingSink().sink, new AbortController().signal);
    expect(fake.resumed).toEqual(["thread-1"]);
  });

  it("runs without a sandbox with full access and sandboxed when supervised, like T3 Code, on the model and effort picked", async () => {
    fake.turns = [[], [], [], []];
    fake.sandboxes = [];
    fake.resumed = [];
    fake.models = [];
    let mode: "ask" | "auto" = "auto";
    let choice: { model?: string; effort?: string } = { model: "gpt-6-luna" };
    const codex = createCodexSession(testConfig, () => mode, undefined, undefined, () => choice);
    await codex.send("one", collectingSink().sink, new AbortController().signal);
    mode = "ask";
    await codex.send("two", collectingSink().sink, new AbortController().signal);
    await codex.send("three", collectingSink().sink, new AbortController().signal);
    // Another model or effort picks the same thread up again, keeping the conversation.
    choice = { model: "gpt-5.6-terra", effort: "ultra" };
    await codex.send("four", collectingSink().sink, new AbortController().signal);
    expect(fake.sandboxes).toEqual(["danger-full-access", "workspace-write", "workspace-write"]);
    expect(fake.models).toEqual([
      ["gpt-6-luna", undefined],
      ["gpt-6-luna", undefined],
      ["gpt-5.6-terra", "ultra"],
    ]);
    expect(fake.resumed).toEqual(["thread-new", "thread-new"]);
  });

  it("shows failed turns and stream errors", async () => {
    fake.turns = [
      [
        { type: "turn.failed", error: { message: "usage limit reached" } },
        { type: "error", message: "stream closed" },
      ],
    ];
    const { sink, items } = collectingSink();
    await createCodexSession(testConfig).send("go", sink, new AbortController().signal);
    expect(items().map((item) => item.kind === "notice" && item.text)).toEqual(["usage limit reached", "stream closed"]);
  });

  it("gives Codex forward-slash paths, which its --config parsing needs, only Resolve's read tools, and nothing of the user's setup for code", () => {
    const options = codexOptions(testConfig);
    expect(JSON.stringify(options.config)).not.toContain("\\\\");
    expect(options.config).toMatchObject({
      developer_instructions: expect.any(String),
      skills: { include_instructions: false },
      features: { apps: false, plugins: false },
      mcp_servers: {
        resolve: {
          command: "C:/Program Files/Blackmagic Design/DaVinci Resolve/ResolveMCP.exe",
          disabled_tools: expect.arrayContaining(["launch_resolve", "run_script", "run_script_unsafe", "delete_lut"]),
        },
        linker: { env: { LINKER_EDIT_TOKEN: "test-token" } },
        // Linker's own tools: the Linker-Edit server asks before Linker's changes, so Codex doesn't.
        linker_cool: { env: { LINKER_EDIT_TOKEN: "test-token" }, default_tools_approval_mode: "approve", tool_timeout_sec: 3600 },
      },
    });
  });

  it("leaves Resolve's own MCP server out when this computer has none", () => {
    const options = codexOptions({ ...testConfig, resolveMcp: { command: null } });
    expect(Object.keys((options.config as { mcp_servers: object }).mcp_servers)).toEqual(["linker", "linker_cool"]);
  });

  it("tells Codex a graphic project is a graphic, and gives it the linker server with its thread and kind, and Linker's own tools", () => {
    const config = codexOptions(testConfig, { thread: "thread-7", kind: "graphic" }).config as { developer_instructions: string; mcp_servers: Record<string, { env?: object }> };
    expect(config.developer_instructions).toMatch(/^This is a graphic in Linker-Edit, made in GIMP, not a code repository/);
    expect(codexOptions(testConfig).config).toMatchObject({ developer_instructions: expect.stringMatching(/^This is a video edit in Linker-Edit, not a code repository/) });
    expect(Object.keys(config.mcp_servers)).toEqual(["linker", "linker_cool"]);
    expect(config.mcp_servers.linker!.env).toMatchObject({ LINKER_EDIT_THREAD: "thread-7", LINKER_EDIT_PROJECT_KIND: "graphic" });
    expect(config.mcp_servers.linker_cool!.env).toMatchObject({ LINKER_EDIT_THREAD: "thread-7" });

    const chat = codexOptions(testConfig, { thread: "thread-8", kind: "chat" }).config as typeof config;
    expect(chat.developer_instructions).toMatch(/^This is a chat in Linker-Edit, not a code repository/);
    expect(Object.keys(chat.mcp_servers)).toEqual(["linker", "linker_cool"]);
  });
});
