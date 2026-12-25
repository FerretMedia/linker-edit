import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalMode } from "../../shared/protocol.ts";
import { antigravitySignInCommand, resolveAntigravityExecutable } from "./antigravity-bin.ts";
import { createAntigravitySession, IDLE_MS, MAX_IDLE, probeAntigravity, type AcpProcess, type SpawnAcp } from "./antigravity.ts";
import { collectingSink, testConfig } from "./testing.ts";

interface FakeRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

interface FakeAcpHandle {
  command: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  killed: boolean;
  received: FakeRpcMessage[];
  send(message: object): void;
  request(method: string, params: unknown): Promise<FakeRpcMessage>;
  exit(code?: number | null): void;
}

/** An in-memory ACP child process that speaks newline-delimited JSON-RPC 2.0 over real Node streams. */
function makeFakeAcpSpawner(
  onMessage: (handle: FakeAcpHandle, message: FakeRpcMessage) => void | Promise<void>,
): { spawnAcp: SpawnAcp; spawns: FakeAcpHandle[] } {
  const spawns: FakeAcpHandle[] = [];
  const spawnAcp: SpawnAcp = (command, args, options) => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const pendingClient = new Map<string, (message: FakeRpcMessage) => void>();
    let clientReqId = 0;

    const handle: FakeAcpHandle = {
      command,
      args,
      cwd: options.cwd,
      env: options.env,
      killed: false,
      received: [],
      send(message) {
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      },
      request(method, params) {
        const id = `srv-${++clientReqId}`;
        return new Promise<FakeRpcMessage>((resolve) => {
          pendingClient.set(id, resolve);
          handle.send({ id, method, params });
        });
      },
      exit(code = 0) {
        emitter.emit("exit", code, null);
      },
    };
    spawns.push(handle);

    readline.createInterface({ input: stdin }).on("line", (line) => {
      const message = JSON.parse(line) as FakeRpcMessage;
      handle.received.push(message);
      if (!message.method && typeof message.id === "string" && pendingClient.has(message.id)) {
        const resolve = pendingClient.get(message.id)!;
        pendingClient.delete(message.id);
        resolve(message);
        return;
      }
      void onMessage(handle, message);
    });

    const proc: AcpProcess = {
      stdin,
      stdout,
      stderr,
      kill() {
        if (handle.killed) return;
        handle.killed = true;
        emitter.emit("exit", null, "SIGTERM");
      },
      on(event, listener) {
        emitter.on(event, listener);
        return this;
      },
    };
    return proc;
  };
  return { spawnAcp, spawns };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(file: string, contents = ""): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}

describe("Antigravity binary resolution", () => {
  it("resolves override, then managed active.json, then PATH, and errors on a missing override", () => {
    const root = makeTempDir("linker-edit-agy-bin-");
    const toolsDir = path.join(root, "tools");
    const override = writeFile(path.join(root, "custom", "agy"));
    const managed = writeFile(path.join(toolsDir, "antigravity", "linux-x64", "versions", "1.5.20", "agy"));
    writeFile(
      path.join(toolsDir, "antigravity", "linux-x64", "active.json"),
      JSON.stringify({ version: "1.5.20", executable: "agy" }),
    );
    const findOnPath = (name: string) => (name === "agy" ? "/usr/local/bin/agy" : null);

    expect(resolveAntigravityExecutable(toolsDir, override, { platform: "linux", arch: "x64", findOnPath })).toEqual({
      path: override,
      source: "override",
    });
    expect(() => resolveAntigravityExecutable(toolsDir, path.join(root, "missing-agy"), { platform: "linux", arch: "x64", findOnPath })).toThrow(
      'Fix "antigravity" in linker-edit.config.json',
    );
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath })).toEqual({
      path: managed,
      source: "managed",
      managedVersion: "1.5.20",
    });
    expect(resolveAntigravityExecutable(path.join(root, "empty-tools"), undefined, { platform: "linux", arch: "x64", findOnPath })).toEqual({
      path: "/usr/local/bin/agy",
      source: "path",
    });
    expect(
      resolveAntigravityExecutable(path.join(root, "empty-tools"), undefined, {
        platform: "linux",
        arch: "x64",
        findOnPath: (name) => (name === "antigravity" ? "/opt/bin/antigravity" : null),
      }),
    ).toEqual({ path: "/opt/bin/antigravity", source: "path" });
    expect(resolveAntigravityExecutable(path.join(root, "empty-tools"), undefined, { platform: "linux", arch: "x64", findOnPath: () => null })).toBeNull();
  });

  it("ignores managed active.json entries that escape the versions directory", () => {
    const root = makeTempDir("linker-edit-agy-trav-");
    const toolsDir = path.join(root, "tools");
    const outside = writeFile(path.join(root, "outside-agy"));
    const active = path.join(toolsDir, "antigravity", "linux-x64", "active.json");
    const opts = { platform: "linux" as const, arch: "x64" as const, findOnPath: () => null };

    writeFile(active, JSON.stringify({ version: "..", executable: "outside-agy" }));
    expect(resolveAntigravityExecutable(toolsDir, undefined, opts)).toBeNull();

    writeFile(active, JSON.stringify({ version: "1.5.20", executable: "../../../../outside-agy" }));
    expect(resolveAntigravityExecutable(toolsDir, undefined, opts)).toBeNull();

    writeFile(active, JSON.stringify({ version: "1.5.20", executable: outside }));
    expect(resolveAntigravityExecutable(toolsDir, undefined, opts)).toBeNull();

    const versionDir = path.join(toolsDir, "antigravity", "linux-x64", "versions", "1.5.20");
    fs.mkdirSync(versionDir, { recursive: true });
    fs.symlinkSync(outside, path.join(versionDir, "agy-link"));
    writeFile(active, JSON.stringify({ version: "1.5.20", executable: "agy-link" }));
    expect(resolveAntigravityExecutable(toolsDir, undefined, opts)).toBeNull();
  });

  it("formats sign-in commands for PATH, POSIX paths with spaces/quotes, and Windows paths", () => {
    expect(antigravitySignInCommand({ path: "/usr/bin/agy", source: "path" }, "linux")).toBe("agy acp --login");
    expect(antigravitySignInCommand({ path: "/Users/O'Brien/Linker Edit/agy", source: "managed", managedVersion: "1.5.20" }, "darwin")).toBe(
      "'/Users/O'\\''Brien/Linker Edit/agy' acp --login",
    );
    expect(antigravitySignInCommand({ path: "C:\\Users\\Jane Doe\\tools\\agy.exe", source: "override" }, "win32")).toBe(
      '"C:\\Users\\Jane Doe\\tools\\agy.exe" acp --login',
    );
  });
});

/** Antigravity's configOptions with `model` picked, shaped as agy 1.5 sends them: models in groups, thought levels only for the picked one. */
function agyConfig(model: string) {
  const levels: Record<string, string[]> = { "gemini-4-neon": ["low", "medium", "high", "xhigh"], "claude-opus-5-5": ["low", "medium", "high"] };
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: model,
      options: [
        { group: "gemini", name: "Gemini", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }] },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5 (Thinking)" },
      ],
    },
    ...(levels[model]
      ? [{ id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: "high", options: levels[model]!.map((value) => ({ value, name: value })) }]
      : []),
  ];
}

describe("probeAntigravity", () => {
  it("reports not_installed when absent and error when a configured override is missing", async () => {
    const emptyTools = makeTempDir("linker-edit-agy-none-");
    expect(await probeAntigravity("0.0.0", emptyTools, undefined, { findOnPath: () => null })).toMatchObject({ state: "not_installed", version: null, account: null });

    const missing = await probeAntigravity("0.0.0", emptyTools, path.join(emptyTools, "no-agy"), { findOnPath: () => null });
    expect(missing.state).toBe("error");
    expect(missing.message).toContain('"antigravity"');
  });

  it("reports ready, signed_out (-32603 and -32000), and error without launching a browser", async () => {
    const root = makeTempDir("linker-edit-agy-probe-");
    const toolsDir = path.join(root, "tools");
    const managed = writeFile(path.join(toolsDir, "antigravity", "linux-x64", "versions", "1.5.20", "agy"));
    writeFile(path.join(toolsDir, "antigravity", "linux-x64", "active.json"), JSON.stringify({ version: "1.5.20", executable: "agy" }));

    const runProbe = async (authOutcome: "ok" | { code: number; message: string }) => {
      const { spawnAcp, spawns } = makeFakeAcpSpawner((handle, msg) => {
        if (msg.method === "initialize") {
          handle.send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" } } });
        } else if (msg.method === "authenticate") {
          if (authOutcome === "ok") handle.send({ id: msg.id, result: {} });
          else handle.send({ id: msg.id, error: authOutcome });
        } else if (msg.method === "session/new") {
          handle.send({ id: msg.id, result: { sessionId: "catalog", configOptions: agyConfig("gemini-4-neon") } });
        } else if (msg.method === "session/set_config_option") {
          const { value } = msg.params as { value: string };
          handle.send({ id: msg.id, result: { configOptions: agyConfig(value) } });
        }
      });
      const result = await probeAntigravity("1.2.3", toolsDir, undefined, {
        platform: "linux",
        arch: "x64",
        findOnPath: () => null,
        spawnAcp,
      });
      return { result, spawn: spawns[0]! };
    };

    // Signed in, it lists each model with the thought levels it shows once picked, and never sends a prompt.
    const ready = await runProbe("ok");
    expect(ready.result).toEqual({
      state: "ready",
      version: "1.5.20",
      account: null,
      signIn: `'${managed}' acp --login`,
      models: [
        { id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high", isDefault: true },
        { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", efforts: [] },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5 (Thinking)", efforts: ["low", "medium", "high"], defaultEffort: "high" },
      ],
    });
    expect(ready.spawn.received.map((m) => m.method)).not.toContain("session/prompt");
    expect(ready.spawn.args).toEqual(["acp", "--disable-telemetry"]);
    expect(ready.spawn.env.SSH_CONNECTION).toBeTruthy();
    expect(ready.spawn.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    expect(ready.spawn.killed).toBe(true);

    const noBrowser = await runProbe({ code: -32603, message: "No browser is available here (SSH). Run `agy acp --login`." });
    expect(noBrowser.result).toMatchObject({ state: "signed_out", version: "1.5.20", account: null, signIn: `'${managed}' acp --login` });
    expect(noBrowser.result.message).toContain(`'${managed}' acp --login`);

    const authRequired = await runProbe({ code: -32000, message: "Authentication required" });
    expect(authRequired.result.state).toBe("signed_out");

    const broken = await runProbe({ code: -32603, message: "Database corrupted" });
    expect(broken.result).toMatchObject({ state: "error", version: "1.5.20", message: "Database corrupted" });
  });
});

describe("createAntigravitySession", () => {
  const initResult = {
    protocolVersion: 1,
    agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { resume: {} },
      _meta: { antigravity: { systemPrompt: { append: true } } },
    },
  };

  it("streams interleaved text and normalized Linker MCP tool calls, passing env as {name,value}[] and systemPrompt.append", async () => {
    const { spawnAcp, spawns } = makeFakeAcpSpawner((handle, msg) => {
      if (msg.method === "initialize") return handle.send({ id: msg.id, result: initResult });
      if (msg.method === "authenticate") return handle.send({ id: msg.id, result: {} });
      if (msg.method === "session/new") return handle.send({ id: msg.id, result: { sessionId: "agy-sess-1" } });
      if (msg.method === "session/prompt") {
        handle.send({ method: "session/update", params: { sessionId: "agy-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checking " } } } });
        handle.send({ method: "session/update", params: { sessionId: "agy-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "timelines." } } } });
        // Direct MCP tool naming with toolSummary stripped.
        handle.send({
          method: "session/update",
          params: {
            sessionId: "agy-sess-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Run mcp_linker_create_timeline",
              kind: "other",
              status: "in_progress",
              rawInput: { name: "AI - Cut", toolSummary: "Create AI timeline" },
            },
          },
        });
        handle.send({
          method: "session/update",
          params: {
            sessionId: "agy-sess-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-1",
              status: "completed",
              content: [{ type: "content", content: { type: "text", text: "Created AI - Cut" } }],
            },
          },
        });
        // Proxied MCP tool naming (`call_mcp_tool` shape).
        handle.send({
          method: "session/update",
          params: {
            sessionId: "agy-sess-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-2",
              title: "MCP Tool set_text",
              kind: "execute",
              status: "pending",
              rawInput: { ServerName: "linker", ToolName: "set_text", Arguments: { layer: "title", text: "Hi", toolSummary: "Set title" } },
            },
          },
        });
        handle.send({
          method: "session/update",
          params: {
            sessionId: "agy-sess-1",
            update: { sessionUpdate: "tool_call_update", toolCallId: "tc-2", status: "failed", rawOutput: { error: "Layer not found" } },
          },
        });
        handle.send({ method: "session/update", params: { sessionId: "agy-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All set." } } } });
        handle.send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    });

    const session = createAntigravitySession(testConfig, () => "auto", {
      rules: () => "Custom editing rules.",
      scope: { thread: "thread-9", kind: "video" },
      findOnPath: (name) => (name === "agy" ? "/usr/bin/agy" : null),
      spawnAcp,
    });

    expect(session.resumeId()).toBeNull();
    expect(spawns).toHaveLength(0);

    const { sink, items } = collectingSink();
    await session.send("Make a rough cut", sink, new AbortController().signal);
    expect(session.resumeId()).toBe("agy-sess-1");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.args).toEqual(["acp", "--disable-telemetry", "--include-default-customizations=false"]);
    expect(spawns[0]!.cwd).toBe(testConfig.workspaceDir);
    expect(spawns[0]!.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");

    const newReq = spawns[0]!.received.find((m) => m.method === "session/new")!;
    expect(newReq.params).toMatchObject({
      cwd: testConfig.workspaceDir,
      _meta: { antigravity: { systemPrompt: { append: "Custom editing rules." } } },
    });
    const mcpServers = newReq.params!.mcpServers as Array<{ name: string; env: Array<{ name: string; value: string }> }>;
    expect(mcpServers).toHaveLength(1);
    expect(mcpServers[0]!.name).toBe("linker");
    expect(mcpServers[0]!.env).toEqual(
      expect.arrayContaining([
        { name: "LINKER_EDIT_TOKEN", value: "test-token" },
        { name: "LINKER_EDIT_THREAD", value: "thread-9" },
        { name: "LINKER_EDIT_PROJECT_KIND", value: "video" },
      ]),
    );

    expect(items().map((item) => (item.kind === "tool" ? [item.kind, item.name, item.status, item.input, item.output] : [item.kind, item.text]))).toEqual([
      ["assistant", "Checking timelines."],
      ["tool", "mcp__linker__create_timeline", "done", { name: "AI - Cut" }, "Created AI - Cut"],
      ["tool", "mcp__linker__set_text", "error", { layer: "title", text: "Hi" }, "Layer not found"],
      ["assistant", "All set."],
    ]);

    // A second turn reuses the live process and session without re-spawning.
    await session.send("Tighter", sink, new AbortController().signal);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.received.filter((m) => m.method === "session/prompt")).toHaveLength(2);
    spawns[0]!.exit(0);
  });

  it("resumes an existing sessionId after restart or process exit, on the chosen model and thought level", async () => {
    const { spawnAcp, spawns } = makeFakeAcpSpawner((handle, msg) => {
      if (msg.method === "initialize") return handle.send({ id: msg.id, result: initResult });
      if (msg.method === "authenticate") return handle.send({ id: msg.id, result: {} });
      // A cold resume comes back on the account's default model.
      if (msg.method === "session/resume") return handle.send({ id: msg.id, result: { configOptions: agyConfig("gemini-4-neon") } });
      if (msg.method === "session/set_config_option") {
        const { configId, value } = msg.params as { configId: string; value: string };
        return handle.send({ id: msg.id, result: { configOptions: configId === "model" ? agyConfig(value) : agyConfig("claude-opus-5-5") } });
      }
      if (msg.method === "session/prompt") return handle.send({ id: msg.id, result: { stopReason: "end_turn" } });
    });
    const settings = (spawn: FakeAcpHandle) =>
      spawn.received.filter((m) => m.method === "session/set_config_option").map((m) => m.params as { configId: string; value: string });

    let choice: { model?: string; effort?: string } = { model: "claude-opus-5-5", effort: "low" };
    const session = createAntigravitySession(testConfig, () => "auto", {
      resumeId: "saved-session-42",
      findOnPath: (name) => (name === "agy" ? "/usr/bin/agy" : null),
      spawnAcp,
      choice: () => choice,
    });
    expect(session.resumeId()).toBe("saved-session-42");

    await session.send("Continue", collectingSink().sink, new AbortController().signal);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.received.find((m) => m.method === "session/resume")?.params).toMatchObject({ sessionId: "saved-session-42" });
    expect(settings(spawns[0]!)).toEqual([
      { sessionId: "saved-session-42", configId: "model", value: "claude-opus-5-5" },
      { sessionId: "saved-session-42", configId: "thought_level", value: "low" },
    ]);
    // Set once: the next turn on the same choice changes nothing.
    await session.send("More", collectingSink().sink, new AbortController().signal);
    expect(settings(spawns[0]!)).toHaveLength(2);
    choice = { model: "gemini-3.8-flash" };

    // If the child exits between turns, the next turn respawns and resumes the saved session id.
    spawns[0]!.exit(0);
    await session.send("Again", collectingSink().sink, new AbortController().signal);
    expect(spawns).toHaveLength(2);
    expect(spawns[1]!.received.find((m) => m.method === "session/resume")?.params).toMatchObject({ sessionId: "saved-session-42" });
    expect(settings(spawns[1]!)).toEqual([{ sessionId: "saved-session-42", configId: "model", value: "gemini-3.8-flash" }]);
    spawns[1]!.exit(0);
  });

  it("enforces approvalMode live on session/request_permission while passing Linker MCP tools through, and asks before deletions in both modes", async () => {
    const outcomes: unknown[] = [];
    const options = [
      { optionId: "opt-allow", kind: "allow_once", name: "Allow once" },
      { optionId: "opt-reject", kind: "reject_once", name: "Deny" },
    ];
    const { spawnAcp, spawns } = makeFakeAcpSpawner(async (handle, msg) => {
      if (msg.method === "initialize") return handle.send({ id: msg.id, result: initResult });
      if (msg.method === "authenticate") return handle.send({ id: msg.id, result: {} });
      if (msg.method === "session/new") return handle.send({ id: msg.id, result: { sessionId: "perm-sess" } });
      if (msg.method === "session/prompt") {
        // 1. Linker MCP tool — always allowed at ACP layer (Linker server handles its own supervised approvals).
        outcomes.push(
          (await handle.request("session/request_permission", {
            sessionId: "perm-sess",
            toolCall: { toolCallId: "p1", title: "Run mcp_linker_create_timeline?", kind: "other", rawInput: { name: "AI - Cut" } },
            options,
          })).result,
        );
        // 2. Read-only tool — allowed without asking in ask mode.
        outcomes.push(
          (await handle.request("session/request_permission", {
            sessionId: "perm-sess",
            toolCall: { toolCallId: "p2", title: "Read file", kind: "read", rawInput: { path: "PROJECT.md" } },
            options,
          })).result,
        );
        // 3. Shell execute that deletes: asks the user in both modes.
        outcomes.push(
          (await handle.request("session/request_permission", {
            sessionId: "perm-sess",
            toolCall: { toolCallId: "p3", title: "Run command", kind: "execute", rawInput: { CommandLine: "rm -rf tmp" } },
            options,
          })).result,
        );
        // 4. Other shell execute: allowed in auto mode, asks the user in ask mode.
        outcomes.push(
          (await handle.request("session/request_permission", {
            sessionId: "perm-sess",
            toolCall: { toolCallId: "p4", title: "Run command", kind: "execute", rawInput: { CommandLine: "ls tmp" } },
            options,
          })).result,
        );
        handle.send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    });

    let mode: ApprovalMode = "auto";
    const session = createAntigravitySession(testConfig, () => mode, {
      findOnPath: (name) => (name === "agy" ? "/usr/bin/agy" : null),
      spawnAcp,
    });

    const allow = { outcome: { outcome: "selected", optionId: "opt-allow" } };
    const reject = { outcome: { outcome: "selected", optionId: "opt-reject" } };
    const rm = { tool: "shell", input: { CommandLine: "rm -rf tmp", command: "rm -rf tmp" } };
    const autoSink = collectingSink(() => false);
    await session.send("Auto turn", autoSink.sink, new AbortController().signal);
    expect(autoSink.approvals).toEqual([rm]);
    expect(outcomes.splice(0)).toEqual([allow, allow, reject, allow]);

    mode = "ask";
    const denySink = collectingSink(() => false);
    await session.send("Ask deny turn", denySink.sink, new AbortController().signal);
    expect(denySink.approvals).toEqual([rm, { tool: "shell", input: { CommandLine: "ls tmp", command: "ls tmp" } }]);
    expect(outcomes.splice(0)).toEqual([allow, allow, reject, reject]);

    const allowSink = collectingSink(() => true);
    await session.send("Ask allow turn", allowSink.sink, new AbortController().signal);
    expect(allowSink.approvals).toHaveLength(2);
    expect(outcomes.splice(0)).toEqual([allow, allow, allow, allow]);
    spawns[0]!.exit(0);
  });

  it("sends session/cancel and cleans up the process on AbortSignal", async () => {
    let promptId: number | string | undefined;
    let promptStarted!: () => void;
    const started = new Promise<void>((resolve) => (promptStarted = resolve));

    const { spawnAcp, spawns } = makeFakeAcpSpawner((handle, msg) => {
      if (msg.method === "initialize") return handle.send({ id: msg.id, result: initResult });
      if (msg.method === "authenticate") return handle.send({ id: msg.id, result: {} });
      if (msg.method === "session/new") return handle.send({ id: msg.id, result: { sessionId: "cancel-sess" } });
      if (msg.method === "session/prompt") {
        promptId = msg.id;
        promptStarted();
        return;
      }
      if (msg.method === "session/cancel" && promptId !== undefined) {
        handle.send({ id: promptId, result: { stopReason: "cancelled" } });
      }
    });

    const session = createAntigravitySession(testConfig, () => "auto", {
      findOnPath: (name) => (name === "agy" ? "/usr/bin/agy" : null),
      spawnAcp,
    });
    const controller = new AbortController();
    const { sink, items } = collectingSink();
    const run = session.send("Long edit", sink, controller.signal);
    await started;
    controller.abort();
    await run;

    expect(spawns[0]!.received.find((m) => m.method === "session/cancel")?.params).toEqual({ sessionId: "cancel-sess" });
    expect(spawns[0]!.killed).toBe(true);
    expect(session.resumeId()).toBe("cancel-sess");
    expect(items()).toEqual([]);
  });

  describe("the process between turns", () => {
    /** Sessions on one stand-in agy, which ends a turn at once unless the prompt is "work", and the updates it sends. */
    function agy() {
      const { spawnAcp, spawns } = makeFakeAcpSpawner((handle, msg) => {
        if (msg.method === "initialize") return handle.send({ id: msg.id, result: initResult });
        if (msg.method === "session/new") return handle.send({ id: msg.id, result: { sessionId: `agy-${spawns.length}` } });
        if (msg.method === "session/prompt") {
          const [{ text }] = msg.params!.prompt as [{ text: string }];
          if (text === "work") return;
          if (text === "background") command(handle, "in_progress");
          return handle.send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
        if (msg.id !== undefined) handle.send({ id: msg.id, result: {} });
      });
      const command = (handle: FakeAcpHandle, status: string) =>
        handle.send({ method: "session/update", params: { update: { sessionUpdate: status === "in_progress" ? "tool_call" : "tool_call_update", toolCallId: "c", kind: "execute", status } } });
      const open = () => createAntigravitySession(testConfig, () => "auto", { findOnPath: () => "/usr/bin/agy", spawnAcp });
      const send = (session: ReturnType<typeof open>, text: string, signal = new AbortController().signal) => session.send(text, collectingSink().sink, signal);
      const alive = () => spawns.map(({ killed }) => !killed);
      const prompted = (spawn: number) => vi.waitFor(() => expect(spawns[spawn]!.received.at(-1)!.method).toBe("session/prompt"));
      return { open, send, spawns, alive, command, prompted };
    }

    it("ends when its thread closes, not during a turn, and a later turn resumes the conversation", async () => {
      const { open, send, spawns, alive, prompted } = agy();
      const session = open();
      await send(session, "one");
      session.close!();
      expect(alive()).toEqual([false]);

      const stop = new AbortController();
      const turn = send(session, "work", stop.signal);
      await prompted(1);
      expect(spawns[1]!.received.find(({ method }) => method === "session/resume")?.params).toMatchObject({ sessionId: "agy-1" });
      session.close!();
      expect(alive()).toEqual([false, true]);
      stop.abort();
      spawns[1]!.send({ id: spawns[1]!.received.find(({ method }) => method === "session/prompt")!.id, result: { stopReason: "cancelled" } });
      await turn;
      expect(alive()).toEqual([false, false]);
    });

    it("ends after waiting too long or as the oldest over the limit, but not while a turn or a background command runs", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const { open, send, spawns, alive, command } = agy();
        const working = open();
        await send(working, "one");
        const turn = send(working, "work");
        await send(open(), "background");
        for (let i = 0; i < MAX_IDLE + 1; i += 1) await send(open(), "one");
        expect(alive()).toEqual([true, true, false, ...Array<boolean>(MAX_IDLE).fill(true)]);
        vi.advanceTimersByTime(IDLE_MS);
        expect(alive()).toEqual([true, true, false, ...Array<boolean>(MAX_IDLE).fill(false)]);

        command(spawns[1]!, "completed");
        await new Promise((resolve) => setImmediate(resolve));
        vi.advanceTimersByTime(IDLE_MS - 1);
        expect(alive()[1]).toBe(true);
        vi.advanceTimersByTime(1);
        expect(alive()[1]).toBe(false);

        spawns[0]!.exit();
        await expect(turn).rejects.toThrow("Antigravity stopped");
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
