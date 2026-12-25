import { randomUUID } from "node:crypto";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Answers, ApprovalMode } from "../../shared/protocol.ts";
import { linkerAccountMcpCommand, linkerMcpCommand } from "../agents/commands.ts";
import { CONTEXT_OVERFLOW_NOTICE, createClaudeSession, type RunQuery } from "./claude.ts";
import { AHEAD_MS, endAllAhead, MAX_AHEAD, type StartClaude } from "./claudeAhead.ts";
import { readFixture, replayQuery } from "./replay.ts";
import { collectingSink, FIXTURES, testConfig } from "./testing.ts";

const TURN = path.join(FIXTURES, "claude-turn.jsonl");
const signal = () => new AbortController().signal;

const NOW = Date.parse("2026-11-08T12:00:00Z");

function session(runQuery: RunQuery, mode: ApprovalMode = "ask", resumeId?: string) {
  return createClaudeSession(testConfig, () => mode, { runQuery, resumeId, now: () => NOW });
}

/** A stand-in query() that yields the given messages and records each call's prompt and options. */
function scripted(...turns: unknown[][]) {
  const calls: { prompt: string; options: Options }[] = [];
  const runQuery: RunQuery = ({ prompt, options }) => {
    const call = { prompt: typeof prompt === "string" ? prompt : "", options };
    calls.push(call);
    const messages = (turns.shift() ?? []) as SDKMessage[];
    return (async function* () {
      if (typeof prompt !== "string") call.prompt = text((await prompt[Symbol.asyncIterator]().next()).value);
      yield* messages;
    })();
  };
  return { calls, runQuery };
}

const text = (message: SDKUserMessage) => message.message.content as string;
const result = (uuids: string[]) => ({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s", user_message_uuids: uuids }) as unknown as SDKMessage;
/** uuids: the user's messages the turn has taken so far, as the first reply after each lists them. */
const reply = (said: string, uuids?: string[]) =>
  ({
    type: "assistant",
    uuid: said,
    parent_tool_use_id: null,
    session_id: "s",
    user_message_uuids: uuids,
    message: { model: "m", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: said }] },
  }) as unknown as SDKMessage;
const LOGO = "5f0c6a52-0d43-4c4e-9a0e-7a4f0e1c2b3d";

/** The canUseTool the first query got, called the way the SDK calls it. */
function canUseToolOf(calls: { options: Options }[]) {
  const canUseTool = calls[0]!.options.canUseTool!;
  return (tool: string, input: Record<string, unknown>, toolUseID = "t") =>
    canUseTool(tool, input, { signal: signal(), suggestions: [], toolUseID } as unknown as Parameters<typeof canUseTool>[2]);
}

describe("Claude session", () => {
  it("turns a recorded turn into chat items, asking only for changes", async () => {
    const { sink, approvals, items } = collectingSink();
    await session(replayQuery(TURN, 0)).send("check", sink, signal());

    // Linker-Edit's own tools never ask here: the Linker-Edit server asks for their changes itself.
    expect(approvals.map(({ tool }) => tool)).toEqual(["mcp__resolve__run_script", "Write"]);
    const tools = items().filter((item) => item.kind === "tool");
    expect(tools.map((tool) => [tool.name, tool.status])).toEqual([
      ["ToolSearch", "done"],
      ["mcp__resolve__run_script", "done"],
      ["mcp__linker__list_timelines", "done"],
      ["mcp__linker__get_timeline", "done"],
      ["Glob", "done"],
      ["Write", "done"],
    ]);
    expect(tools.every((tool) => typeof tool.output === "string")).toBe(true);
    expect(items().at(-1)).toMatchObject({ kind: "assistant", text: expect.stringContaining("Resolve is reachable") });
    expect(items().some((item) => item.kind === "notice")).toBe(false);
  });

  it("shows a denied call as failed, with the denial", async () => {
    const { sink, items } = collectingSink((tool) => tool !== "Write");
    await session(replayQuery(TURN, 0)).send("check", sink, signal());
    expect(items().find((item) => item.kind === "tool" && item.name === "Write")).toMatchObject({
      status: "error",
      output: "The user declined this action.",
    });
  });

  it("runs a Resolve script without asking in auto mode, but still refuses forbidden ones and Resolve's dangerous tools", async () => {
    const { calls, runQuery } = scripted([]);
    const { sink, approvals } = collectingSink();
    await session(runQuery, "auto").send("go", sink, signal());
    const ask = canUseToolOf(calls);
    expect(await ask("mcp__resolve__run_script", { script: "result = project.GetName()" })).toMatchObject({ behavior: "allow" });
    expect(approvals).toEqual([]);
    expect(await ask("mcp__resolve__run_script", { script: 'resolve.GetProjectManager().LoadProject("Other")' })).toMatchObject({ behavior: "deny" });
    expect(await ask("mcp__resolve__run_script_unsafe", { script: "x = 1" })).toMatchObject({ behavior: "deny" });
    expect(await ask("mcp__resolve__search_scripting_api", { pattern: "Marker" })).toMatchObject({ behavior: "allow" });
    expect(approvals).toEqual([]);
    expect(calls[0]!.options.disallowedTools).toContain("mcp__resolve__run_script_unsafe");
    expect(calls[0]!.options.disallowedTools).toContain("mcp__resolve__launch_resolve");
  });

  it.each<ApprovalMode>(["ask", "auto"])("in %s mode puts Claude's questions to the user, never as an approval", async (mode) => {
    const input = {
      questions: [
        {
          question: "Which cut?",
          header: "Cut",
          options: [
            { label: "Short", description: "30 seconds", preview: "00:00 Hook\n00:20 Logo" },
            { label: "Long", description: "2 minutes" },
          ],
          multiSelect: false,
        },
      ],
    };
    let reply: Answers | null = { "Which cut?": "Short" };
    const { calls, runQuery } = scripted([]);
    const { sink, approvals, asked } = collectingSink(() => true, () => reply);
    await session(runQuery, mode).send("go", sink, signal());
    const ask = canUseToolOf(calls);
    expect(await ask("AskUserQuestion", input)).toEqual({ behavior: "allow", updatedInput: { ...input, answers: { "Which cut?": "Short" } } });
    reply = null;
    expect(await ask("AskUserQuestion", input)).toMatchObject({ behavior: "deny" });
    expect(asked).toEqual([input.questions, input.questions]);
    expect(approvals).toEqual([]);
  });

  it.each<[ApprovalMode, string, boolean]>([
    ["auto", "bypassPermissions", true],
    ["ask", "default", false],
  ])("in %s mode runs with permissionMode %s, like T3 Code", async (mode, permissionMode, skip) => {
    const { calls, runQuery } = scripted([]);
    await session(runQuery, mode).send("go", collectingSink().sink, signal());
    expect(calls[0]!.options.permissionMode).toBe(permissionMode);
    expect(calls[0]!.options.allowDangerouslySkipPermissions).toBe(skip);
  });

  describe("its PreToolUse hook, which bypassPermissions doesn't skip", () => {
    async function hook(backup?: () => Promise<void>, { mode = () => "auto" as ApprovalMode, answer = true } = {}) {
      const { calls, runQuery } = scripted([]);
      const collected = collectingSink(() => answer);
      const sink = { ...collected.sink, ...(backup ? { backup } : {}) };
      await createClaudeSession(testConfig, mode, { runQuery }).send("go", sink, signal());
      const [matcher] = calls[0]!.options.hooks!.PreToolUse!;
      expect(matcher!.matcher).toBe("mcp__resolve__.*|Bash|PowerShell");
      const run = (tool_name: string, tool_input: Record<string, unknown>) =>
        matcher!.hooks[0]!(
          { hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "" } as never,
          "t",
          { signal: signal() },
        );
      return Object.assign(run, { approvals: collected.approvals, canUseTool: canUseToolOf(calls) });
    }
    const denied = (reason: unknown) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

    it("refuses forbidden scripts and Resolve's denied tools, without backing up", async () => {
      const backups: string[] = [];
      const run = await hook(async () => void backups.push("backup"));
      expect(await run("mcp__resolve__run_script", { script: "pm.LoadProject('Other')" })).toEqual(denied(expect.stringContaining("doesn't let scripts")));
      expect(await run("mcp__resolve__delete_lut", {})).toEqual(denied("Linker-Edit doesn't let agents use delete_lut."));
      expect(backups).toEqual([]);
    });

    it("backs the project up before a script, and lets the rest through", async () => {
      const backups: string[] = [];
      const run = await hook(async () => void backups.push("backup"));
      expect(await run("mcp__resolve__run_script", { script: "result = 1" })).toEqual({});
      expect(await run("mcp__resolve__search_scripting_api", { pattern: "x" })).toEqual({});
      expect(backups).toEqual(["backup"]);
    });

    it("refuses a script when the backup fails", async () => {
      const run = await hook(() => Promise.reject(new Error("Linker-Edit couldn't back up.")));
      expect(await run("mcp__resolve__run_script", { script: "result = 1" })).toEqual(denied("Linker-Edit couldn't back up."));
    });

    it("asks before a script that deletes with full access, and backs up only after a yes", async () => {
      const backups: string[] = [];
      const script = { script: "pool.DeleteTimelines([old])" };
      const yes = await hook(async () => void backups.push("backup"));
      expect(await yes("mcp__resolve__run_script", script)).toEqual({});
      expect(yes.approvals).toEqual([{ tool: "mcp__resolve__run_script", input: script }]);
      expect(backups).toEqual(["backup"]);

      const no = await hook(async () => void backups.push("backup"), { answer: false });
      expect(await no("mcp__resolve__run_script", script)).toEqual(denied("The user declined this deletion."));
      expect(no.approvals).toHaveLength(1);
      expect(backups).toEqual(["backup"]);
    });

    it("asks before a shell command that deletes files with full access, and lets other commands through", async () => {
      const run = await hook(undefined, { answer: false });
      expect(await run("Bash", { command: "rm -rf renders/old" })).toEqual(denied("The user declined this deletion."));
      expect(await run("PowerShell", { command: "Remove-Item renders/old" })).toEqual(denied("The user declined this deletion."));
      expect(await run("Bash", { command: "ls renders" })).toEqual({});
      expect(run.approvals.map(({ tool }) => tool)).toEqual(["Bash", "PowerShell"]);
    });

    // Claude Code skips canUseTool for a call the user's own settings allow, such as Bash(rm:*).
    it("asks before a deletion in ask mode too, and canUseTool doesn't ask about it again", async () => {
      const run = await hook(undefined, { mode: () => "ask" });
      expect(await run("Bash", { command: "rm -rf renders/old" })).toEqual({});
      expect(run.approvals.map(({ tool }) => tool)).toEqual(["Bash"]);
      expect(await run.canUseTool("Bash", { command: "rm -rf renders/old" })).toMatchObject({ behavior: "allow" });
      expect(run.approvals).toHaveLength(1);
      // A deletion the hook didn't ask about still asks.
      expect(await run.canUseTool("Bash", { command: "rm -rf renders/older" }, "u")).toMatchObject({ behavior: "allow" });
      expect(run.approvals).toHaveLength(2);
    });

    it("keeps asking for the rest of a full-access turn after a switch to ask mode", async () => {
      let mode: ApprovalMode = "auto";
      const run = await hook(undefined, { mode: () => mode, answer: false });
      mode = "ask";
      expect(await run("Bash", { command: "rm x" })).toEqual(denied("The user declined this deletion."));
    });
  });

  it("asks nothing in auto mode", async () => {
    const { sink, approvals, items } = collectingSink();
    await session(replayQuery(TURN, 0), "auto").send("check", sink, signal());
    expect(approvals).toEqual([]);
    expect(items().filter((item) => item.kind === "tool" && item.status === "error")).toEqual([]);
  });

  it("resumes the recorded session on the next turn", async () => {
    const seen: Options[] = [];
    const replay = replayQuery(TURN, 0);
    const claude = session((params) => {
      seen.push(params.options);
      return replay(params);
    });
    await claude.send("one", collectingSink().sink, signal());
    await claude.send("two", collectingSink().sink, signal());
    const [init] = readFixture(TURN);
    expect(seen.map((options) => options.resume)).toEqual([undefined, init!.session_id]);
    expect(claude.resumeId()).toBe(init!.session_id);
    expect(seen[0]!.mcpServers).toEqual({
      resolve: { type: "stdio", command: testConfig.resolveMcp.command, args: [] },
      linker: { type: "stdio", ...linkerMcpCommand(testConfig), alwaysLoad: true },
      linker_cool: { type: "stdio", ...linkerAccountMcpCommand(testConfig) },
    });
  });

  it("continues a conversation from before a restart, on the model and effort picked when each turn starts", async () => {
    const { calls, runQuery } = scripted([], []);
    let choice: { model?: string; effort?: string } = {};
    const claude = createClaudeSession(testConfig, () => "ask", { runQuery, resumeId: "earlier", choice: () => choice });
    expect(claude.resumeId()).toBe("earlier");
    await claude.send("go on", collectingSink().sink, signal());
    choice = { model: "claude-fable-5-2", effort: "max" };
    await claude.send("think harder", collectingSink().sink, signal());
    expect(calls.map(({ options }) => [options.resume, options.model, options.effort])).toEqual([
      ["earlier", undefined, undefined],
      ["earlier", "claude-fable-5-2", "max"],
    ]);
  });

  it("reports how full the context is, with the model's window and when the cache expires", async () => {
    const { sink, contexts } = collectingSink();
    await session(replayQuery(TURN, 0)).send("check", sink, signal());
    expect(contexts.at(-1)).toEqual({
      usedTokens: 44_961,
      maxTokens: 1_000_000,
      cacheExpiresAt: new Date(NOW + 60 * 60_000).toISOString(),
    });
  });

  it("compacts on request, and stops reporting the old size", async () => {
    const boundary = { type: "system", subtype: "compact_boundary", session_id: "s", compact_metadata: { trigger: "manual", pre_tokens: 250_000, post_tokens: 12_000 } };
    const { calls, runQuery } = scripted([{ type: "system", subtype: "init", session_id: "s", mcp_servers: [] }], [boundary]);
    const claude = session(runQuery);
    const { sink, items, contexts } = collectingSink();
    await claude.compact!(sink, signal());
    expect(calls).toHaveLength(0);

    await claude.send("one", sink, signal());
    await claude.compact!(sink, signal());
    expect(calls.map(({ prompt, options }) => [prompt, options.resume])).toEqual([
      ["one", undefined],
      ["/compact", "s"],
    ]);
    expect(items().map((item) => item.kind === "notice" && item.text)).toEqual(["Compacted the chat to save context. It was 250,000 tokens."]);
    expect(contexts).toEqual([null]);
  });

  it("leaves the user's own skills, instructions and MCP servers out, but not the rest of their settings", async () => {
    const { calls, runQuery } = scripted([]);
    await session(runQuery).send("go", collectingSink().sink, signal());
    const { options } = calls[0]!;
    expect(options).toMatchObject({ strictMcpConfig: true, skills: [], settings: { claudeMdExcludes: [expect.stringMatching(/\/\.claude\/\*\*$/)] } });
    expect(options).not.toHaveProperty("settingSources");
  });

  it("passes the auto-compact window and shortens long Resolve results before Claude reads them", async () => {
    const { calls, runQuery } = scripted([]);
    await createClaudeSession({ ...testConfig, autoCompactWindow: 300_000 }, () => "ask", { runQuery }).send("go", collectingSink().sink, signal());
    const { settings, hooks } = calls[0]!.options;
    expect(settings).toMatchObject({ autoCompactWindow: 300_000 });
    const [matcher] = hooks!.PostToolUse!;
    expect(matcher!.matcher).toBe("mcp__resolve__.*");
    const hook = (tool_response: unknown) =>
      matcher!.hooks[0]!({ hook_event_name: "PostToolUse", tool_name: "mcp__resolve__run_script", tool_input: {}, tool_response, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "" }, "t", { signal: signal() });
    expect(await hook([{ type: "text", text: "{}" }])).toEqual({});
    const long = JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ name: `clip ${i}` })) });
    const output = (await hook([{ type: "text", text: long }])) as { hookSpecificOutput: { updatedToolOutput: { text: string }[] } };
    expect(output.hookSpecificOutput.updatedToolOutput[0]!.text).toContain("1950 more items left out");
  });

  it("leaves Resolve's own MCP server out when this computer has none", async () => {
    const { calls, runQuery } = scripted([]);
    await createClaudeSession({ ...testConfig, resolveMcp: { command: null } }, () => "ask", { runQuery }).send("go", collectingSink().sink, signal());
    expect(Object.keys(calls[0]!.options.mcpServers!)).toEqual(["linker", "linker_cool"]);
  });

  it("gives a graphic project the linker server with its thread and kind, and Linker's own tools, but not Resolve's", async () => {
    const { calls, runQuery } = scripted([]);
    const scope = { thread: "thread-7", kind: "graphic" } as const;
    await createClaudeSession(testConfig, () => "ask", { runQuery, scope }).send("go", collectingSink().sink, signal());
    expect(calls[0]!.options.mcpServers).toEqual({
      linker: { type: "stdio", ...linkerMcpCommand(testConfig, scope), alwaysLoad: true },
      linker_cool: { type: "stdio", ...linkerAccountMcpCommand(testConfig, scope) },
    });
    expect(linkerMcpCommand(testConfig, scope).env).toMatchObject({ LINKER_EDIT_THREAD: "thread-7", LINKER_EDIT_PROJECT_KIND: "graphic" });
    expect(linkerAccountMcpCommand(testConfig, scope).env).toMatchObject({ LINKER_EDIT_THREAD: "thread-7", LINKER_EDIT_TOKEN: "test-token" });

    // A chat works in no program: no Resolve either.
    const chat = scripted([]);
    await createClaudeSession(testConfig, () => "ask", { runQuery: chat.runQuery, scope: { thread: "thread-8", kind: "chat" } }).send("go", collectingSink().sink, signal());
    expect(Object.keys(chat.calls[0]!.options.mcpServers!)).toEqual(["linker", "linker_cool"]);
  });

  describe("taking the user's messages while it works", () => {
    /** A stand-in for Claude Code, which reads the turn's messages as the SDK hands them over. */
    function claudeCode(script: (input: AsyncIterator<SDKUserMessage>) => AsyncGenerator<SDKMessage>) {
      let input: AsyncIterator<SDKUserMessage> | undefined;
      const claude = session(({ prompt }) => script((input = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]())));
      return { claude, input: () => input! };
    }

    it("folds a message into the running turn, after Claude's current step, and says when Claude read it", async () => {
      const read: SDKUserMessage[] = [];
      const { sink, items, reads } = collectingSink();
      const { claude, input } = claudeCode(async function* (messages) {
        read.push((await messages.next()).value);
        yield reply("Cutting the intro.", [read[0]!.uuid!]);
        expect(claude.steer!(LOGO, "keep the logo")).toBe(true);
        read.push((await messages.next()).value);
        expect(reads).toEqual([]);
        yield reply("Keeping the logo.", [read[0]!.uuid!, LOGO]);
        expect(reads).toEqual([LOGO]);
        yield result(read.map((message) => message.uuid!));
      });
      await claude.send("cut the intro", sink, signal());
      expect(read.map((message) => [text(message), message.uuid === LOGO, message.priority])).toEqual([
        ["cut the intro", false, undefined],
        ["keep the logo", true, "next"],
      ]);
      expect(reads).toEqual([LOGO]);
      expect(items().map((item) => item.kind === "assistant" && item.text)).toEqual(["Cutting the intro.", "Keeping the logo."]);
      // The input ends with the turn, and the next message waits for a turn of its own.
      expect(await input().next()).toEqual({ done: true, value: undefined });
      expect(claude.steer!(randomUUID(), "too late")).toBe(false);
    });

    it("waits for the turn Claude Code runs for a message sent just as the last one ended, read once its result lists it", async () => {
      const { sink, items, reads } = collectingSink();
      const { claude } = claudeCode(async function* (messages) {
        const first = (await messages.next()).value;
        claude.steer!(LOGO, "one more thing");
        yield result([first.uuid!]);
        const late = (await messages.next()).value;
        yield reply(`On it: ${text(late)}.`);
        expect(reads).toEqual([]);
        yield result([late.uuid!]);
      });
      await claude.send("cut the intro", sink, signal());
      expect(items().map((item) => item.kind === "assistant" && item.text)).toEqual(["On it: one more thing."]);
      expect(reads).toEqual([LOGO]);
    });

    it("ends the input on Stop, so Claude Code isn't left waiting for more", async () => {
      const stop = new AbortController();
      let more: Promise<IteratorResult<SDKUserMessage>> | undefined;
      const { claude } = claudeCode(async function* (messages) {
        await messages.next();
        yield reply("Cutting the intro.");
        more = messages.next();
        stop.abort();
        throw new Error("aborted");
      });
      await expect(claude.send("cut the intro", collectingSink().sink, stop.signal)).rejects.toThrow("aborted");
      expect(await more).toEqual({ done: true, value: undefined });
      expect(claude.steer!(LOGO, "keep the logo")).toBe(false);
    });

    it("doesn't take them while it compacts", async () => {
      const { calls, runQuery } = scripted([{ type: "system", subtype: "init", session_id: "s", mcp_servers: [] }], []);
      const claude = session(runQuery);
      await claude.send("one", collectingSink().sink, signal());
      const compacting = claude.compact!(collectingSink().sink, signal());
      expect(claude.steer!(LOGO, "keep the logo")).toBe(false);
      await compacting;
      expect(calls.map(({ prompt }) => prompt)).toEqual(["one", "/compact"]);
    });
  });

  describe("starting Claude Code ahead of the next turn", () => {
    afterEach(() => {
      vi.useRealTimers();
      endAllAhead();
    });

    type Run = (input: AsyncIterator<SDKUserMessage>, options: Options) => AsyncGenerator<SDKMessage>;
    const answer: Run = async function* (input) {
      const { uuid } = (await input.next()).value as SDKUserMessage;
      yield reply("Done.", [uuid!]);
      yield result([uuid!]);
    };

    /** A session on a stand-in Claude Code: every process it started, which of them ahead, and the prompts each took. */
    function claudeCode(run: Run = answer) {
      const started: { ahead: boolean; options: Options; prompts: string[] }[] = [];
      const now = { mode: "auto" as ApprovalMode, choice: {} as { model?: string; effort?: string }, rules: "Keep the logo." };
      const process = (options: Options, ahead: boolean): RunQuery => {
        const own = { ahead, options, prompts: [] as string[] };
        started.push(own);
        return ({ prompt }) => {
          const input = typeof prompt === "string" ? [{ message: { content: prompt }, uuid: randomUUID() } as SDKUserMessage][Symbol.iterator]() : prompt[Symbol.asyncIterator]();
          const next = async () => {
            const message = await input.next();
            if (!message.done) own.prompts.push(text(message.value));
            return message as IteratorResult<SDKUserMessage>;
          };
          return run({ next }, options);
        };
      };
      const startClaude: StartClaude = async (options) => {
        const query = process(options, true);
        return { query: (prompt) => query({ prompt, options }) };
      };
      const open = () =>
        createClaudeSession(testConfig, () => now.mode, { runQuery: (params) => process(params.options, false)(params), startClaude, choice: () => now.choice, rules: () => now.rules });
      const ended = () => started.map(({ options }) => options.abortController!.signal.aborted);
      return { claude: open(), open, started, now, ended };
    }

    it("runs the next turn, and a compaction, on the one that waits, continuing the conversation", async () => {
      const { claude, started, ended } = claudeCode();
      const { sink } = collectingSink();
      await claude.send("one", sink, signal());
      await claude.send("two", sink, signal());
      await claude.compact!(sink, signal());
      expect(started.map(({ ahead, options, prompts }) => [ahead, options.resume, prompts])).toEqual([
        [false, undefined, ["one"]],
        [true, "s", ["two"]],
        [true, "s", ["/compact"]],
        [true, "s", []],
      ]);
      expect(ended()).toEqual([false, false, false, false]);
    });

    it("asks in the turn that runs on it, and refuses what comes before that turn", async () => {
      const asks = async ({ canUseTool, hooks }: Options) => [
        await canUseTool!("Write", { file_path: "a" }, { signal: signal(), toolUseID: "w", requestId: "w" }),
        await hooks!.PreToolUse![0]!.hooks[0]!({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm a" }, tool_use_id: "b", session_id: "s", transcript_path: "", cwd: "" }, "b", { signal: signal() }),
      ];
      const { claude, started, now } = claudeCode(async function* (input, options) {
        await asks(options);
        yield* answer(input, options);
      });
      now.mode = "ask";
      const first = collectingSink();
      const second = collectingSink();
      await claude.send("one", first.sink, signal());
      expect(await asks(started[1]!.options)).toMatchObject([{ behavior: "deny" }, { hookSpecificOutput: { permissionDecision: "deny" } }]);
      await claude.send("two", second.sink, signal());
      expect(started[1]!.prompts).toEqual(["two"]);
      expect([first, second].map(({ approvals }) => approvals.map(({ tool }) => tool))).toEqual([
        ["Write", "Bash"],
        ["Write", "Bash"],
      ]);
    });

    it.each<[string, (now: ReturnType<typeof claudeCode>["now"]) => void, object]>([
      ["model", (now) => (now.choice = { model: "claude-fable-5-2" }), { model: "claude-fable-5-2" }],
      ["effort", (now) => (now.choice = { effort: "max" }), { effort: "max" }],
      ["approval mode", (now) => (now.mode = "ask"), { permissionMode: "default", allowDangerouslySkipPermissions: false }],
      ["project's rules", (now) => (now.rules = "Lose the logo."), { systemPrompt: { append: "Lose the logo." } }],
    ])("starts another when the %s changed meanwhile", async (_what, change, options) => {
      const { claude, started, now, ended } = claudeCode();
      await claude.send("one", collectingSink().sink, signal());
      change(now);
      await claude.send("two", collectingSink().sink, signal());
      expect(started.map(({ ahead, prompts }) => [ahead, prompts])).toEqual([[false, ["one"]], [true, []], [false, ["two"]], [true, []]]);
      expect(started[2]!.options).toMatchObject(options);
      expect(ended()).toEqual([false, true, false, false]);
    });

    it("runs the whole prompt on another when the one that waits died, but not when it dies during the turn", async () => {
      let dies: "waiting" | "working" = "waiting";
      const { claude, started } = claudeCode(async function* (input, options) {
        if (started.at(-1)!.ahead) {
          await input.next();
          if (dies === "working") yield reply("Cutting.");
          throw new Error("Claude Code stopped");
        }
        yield* answer(input, options);
      });
      const { sink, items } = collectingSink();
      await claude.send("one", sink, signal());
      await claude.send("two", sink, signal());
      expect(started.map(({ ahead, prompts }) => [ahead, prompts])).toEqual([[false, ["one"]], [true, ["two"]], [false, ["two"]], [true, []]]);
      expect(items().filter((item) => item.kind === "notice")).toEqual([]);

      dies = "working";
      await expect(claude.send("three", sink, signal())).rejects.toThrow("Claude Code stopped");
      expect(started).toHaveLength(4);
    });

    it("stops with the turn it runs, and starts none after a stop", async () => {
      const stop = new AbortController();
      const { claude, started, ended } = claudeCode(async function* (input, options) {
        yield* answer(input, options);
        if (started.length === 1) return;
        stop.abort();
        throw new Error("aborted");
      });
      await claude.send("one", collectingSink().sink, signal());
      await expect(claude.send("two", collectingSink().sink, stop.signal)).rejects.toThrow("aborted");
      expect(started.map(({ ahead }) => ahead)).toEqual([false, true]);
      expect(ended()).toEqual([false, true]);
    });

    it("ends one that waited too long, the oldest over the limit, and a closed thread's", async () => {
      vi.useFakeTimers();
      const { open, started } = claudeCode();
      const waiting = () => started.filter(({ ahead, options }) => ahead && !options.abortController!.signal.aborted).length;
      const threads = Array.from({ length: MAX_AHEAD + 1 }, open);
      for (const thread of threads) await thread.send("one", collectingSink().sink, signal());
      expect(started[1]!.options.abortController!.signal.aborted).toBe(true);
      expect(waiting()).toBe(MAX_AHEAD);
      threads.at(-1)!.close!();
      expect(waiting()).toBe(MAX_AHEAD - 1);
      vi.advanceTimersByTime(AHEAD_MS);
      expect(waiting()).toBe(0);
      await threads.at(-1)!.send("two", collectingSink().sink, signal());
      expect(started.at(-2)).toMatchObject({ ahead: false, prompts: ["two"] });
    });
  });

  it("reports a Resolve MCP that failed to start and a turn that ended badly", async () => {
    const messages = [
      { type: "system", subtype: "init", session_id: "s", mcp_servers: [{ name: "resolve", status: "failed" }, { name: "other", status: "failed" }] },
      { type: "result", subtype: "error_max_turns", session_id: "s" },
      { type: "result", subtype: "success", is_error: true, result: "Prompt is too long", session_id: "s" },
    ] as unknown as SDKMessage[];
    const { sink, items } = collectingSink();
    await session(async function* () {
      yield* messages;
    }).send("check", sink, signal());
    expect(items().map((item) => item.kind === "notice" && item.text)).toEqual([
      'MCP server "resolve" is failed.',
      "Claude stopped (error_max_turns).",
      CONTEXT_OVERFLOW_NOTICE,
    ]);
  });
});
