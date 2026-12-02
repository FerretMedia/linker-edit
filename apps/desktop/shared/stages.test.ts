import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createClaudeSession } from "../server/providers/claude.ts";
import { replayQuery } from "../server/providers/replay.ts";
import { collectingSink, FIXTURES, testConfig } from "../server/providers/testing.ts";
import type { ChatItem } from "./protocol.ts";
import { turnStages } from "./stages.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/** A replayed turn's tool calls, as the chat gets them. */
async function replayedTools(fixture: string): Promise<ToolItem[]> {
  const { sink, items } = collectingSink();
  const session = createClaudeSession(testConfig, () => "auto", { runQuery: replayQuery(path.join(FIXTURES, fixture), 0) });
  await session.send("go", sink, new AbortController().signal);
  return items().filter((item): item is ToolItem => item.kind === "tool");
}

let calls = 0;
const tool = (name: string, input: unknown = {}): ToolItem => ({ id: String((calls += 1)), kind: "tool", name, input, status: "done" });
const stagesOf = (tools: ToolItem[]) => turnStages(tools)?.steps.map(({ stage }) => stage) ?? null;

describe("turnStages", () => {
  it("follows a first cut through every stage, leaving out the tools every stage uses", async () => {
    const stages = turnStages(await replayedTools("claude-first-cut.jsonl"));
    expect(stages?.steps.map(({ stage, tools }) => [stage, tools.map(({ name }) => name.replace("mcp__linker__", ""))])).toEqual([
      ["Take stock", ["import_media", "transcribe", "view_frames", "view_frames", "view_frames"]],
      ["Plan", ["read_skill", "Write"]],
      ["Rough cut", ["read_skill", "create_timeline", "find_silences", "add_clips", "remove_clips"]],
      ["Cover", ["library_search", "add_clips", "add_clips"]],
      ["Sound", ["read_skill", "library_search", "add_clips", "set_clip_properties"]],
      ["Titles", ["read_skill", "add_title"]],
      ["Color", ["read_skill", "set_color"]],
      ["Check", ["view_frames", "render_timeline", "study_media"]],
    ]);
    expect(stages?.latest).toBe("Check");
  });

  it("has none for a turn that edits nothing, or one of one or two calls", async () => {
    expect(turnStages(await replayedTools("claude-turn.jsonl"))).toBeNull();
    expect(stagesOf([tool("mcp__linker__set_color"), tool("mcp__linker__render_timeline")])).toBeNull();
  });

  it("keeps the stages in order when a turn goes back, and is in the one it went back to", () => {
    const tools = [tool("mcp__linker__render_timeline"), tool("mcp__linker__study_media"), tool("mcp__linker__remove_clips")];
    expect(stagesOf(tools)).toEqual(["Rough cut", "Check"]);
    expect(turnStages(tools)?.latest).toBe("Rough cut");
  });

  it("is in Titles while the agent designs and adds animated titles", () => {
    const tools = [tool("mcp__linker__create_timeline"), tool("mcp__linker__add_clips"), tool("mcp__linker__save_design", { name: "Sam's" })];
    expect(stagesOf(tools)).toEqual(["Rough cut", "Titles"]);
    expect(turnStages(tools)?.latest).toBe("Titles");
    expect(turnStages([...tools, tool("mcp__linker__add_animated_title", { text: "Sam", frame: 90000 })])?.steps.at(-1)?.tools).toHaveLength(2);
  });

  it("follows a training through what it learns from: projects, videos, raw footage, its notes, then the rules", async () => {
    const tools = await replayedTools("claude-training-turn.jsonl");
    expect(turnStages(tools, "setup")?.steps.map(({ stage, tools }) => [stage, tools.map(({ name }) => name.replace("mcp__linker__", ""))])).toEqual([
      ["Projects", ["list_projects", "visit_project", "list_timelines", "study_timeline", "view_frames", "end_visit"]],
      ["Videos", ["study_media", "view_frames", "transcribe"]],
      ["Raw footage", ["compare_cut"]],
      ["Notes", ["save_example", "save_example"]],
    ]);
    expect(turnStages([...tools, tool("mcp__linker__save_brief", { rules: "# Must" })], "setup")?.latest).toBe("Rules");
  });

  it("sees the plan written by Codex, also on Windows", () => {
    const tools = [tool("edit files", [{ path: "C:\\work\\plan.md", kind: "add" }]), tool("shell"), tool("mcp__linker__create_timeline")];
    expect(stagesOf(tools)).toEqual(["Plan", "Rough cut"]);
  });
});
