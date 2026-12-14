import { describe, expect, it } from "vitest";
import { FIGMA_TOOLS } from "@linker-edit/figma-mcp/tools.ts";
import { GRAPHIC_TOOLS } from "@linker-edit/gimp-mcp/tools.ts";
import { LINKER_ACCOUNT_MCP_NAME } from "../../server/rules.ts";
import { briefRequest, GRAPHIC_TOOLS as GRAPHIC_TOOL_NAMES, isGraphicTool, isResolveTool, lineDiff, toolLabel, toolSummary } from "./labels.ts";

describe("a change to the brief", () => {
  it("shows new rules against the old, line by line and in order", () => {
    const diff = lineDiff("Captions in white.\nEnd on the logo.\nNo swearing.\n", "Captions in white.\nIntro at most 3 seconds.\nNo swearing.");
    expect(diff.map((line) => `${line.kind}: ${line.text}`)).toEqual([
      "same: Captions in white.",
      "removed: End on the logo.",
      "added: Intro at most 3 seconds.",
      "same: No swearing.",
    ]);
    // A first brief is all new.
    expect(lineDiff("", "One.\nTwo.")).toEqual([
      { kind: "added", text: "One." },
      { kind: "added", text: "Two." },
    ]);
  });

  it("reads what save_brief and add_lesson ask to change, and nothing else as a brief", () => {
    expect(briefRequest("mcp__linker__add_lesson", { for: 'Series "Reels"', feedback: "the start drags", rule: "Intro at most 3 seconds." })).toEqual({
      kind: "lesson",
      for: 'Series "Reels"',
      feedback: "the start drags",
      rule: "Intro at most 3 seconds.",
    });
    expect(briefRequest("mcp__linker__save_brief", { for: "W", rules: "x" })).toMatchObject({ kind: "rules", was: "", rules: "x" });
    expect(briefRequest("mcp__linker__add_clips", {})).toBeNull();
    // A brief tool isn't a Resolve tool, and keeps its short name.
    expect([isResolveTool("mcp__linker__add_clips"), isResolveTool("mcp__linker__save_brief")]).toEqual([true, false]);
    expect([isResolveTool("mcp__linker__render"), isGraphicTool("mcp__linker__render"), isGraphicTool("mcp__linker__render_timeline")]).toEqual([false, true, false]);
    expect([isResolveTool("mcp__linker__figma_run"), isGraphicTool("mcp__linker__figma_run")]).toEqual([false, true]);
    expect([...GRAPHIC_TOOL_NAMES].sort()).toEqual([...new Set([...GRAPHIC_TOOLS, ...FIGMA_TOOLS].map((tool) => tool.name))].sort());
    expect(toolLabel("mcp__linker__study_media", {})).toBe("study_media");
    // Linker's own tools keep their short name too, and show what they change.
    const addLink = `mcp__${LINKER_ACCOUNT_MCP_NAME}__add_link`;
    expect([toolLabel(addLink, {}), toolSummary(addLink, { title: "New video" }), isResolveTool(addLink)]).toEqual(["add_link", '{"title":"New video"}', false]);
  });
});
