import * as fs from "node:fs";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { parseClaudeModels } from "./claudeModels.ts";

// Recorded from supportedModels() of a real session.
const recorded = JSON.parse(fs.readFileSync(new URL("./fixtures/claude-models.json", import.meta.url), "utf8")) as ModelInfo[];

describe("Claude's models", () => {
  it("lists the model Claude runs by default first, in place of its default row", () => {
    const models = parseClaudeModels(recorded);
    expect(models).toHaveLength(recorded.length - 1);
    expect(models.map((model) => model.id)).not.toContain("default");
    expect(models[0]).toEqual({
      id: "opus",
      name: "Opus 5.5",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
    });
    expect(models.find((model) => model.id === "claude-sonnet-4-6")).toMatchObject({ efforts: ["low", "medium", "high", "max"], defaultEffort: "high" });
  });

  it("gives a model without effort levels no default level", () => {
    expect(parseClaudeModels(recorded).find((model) => model.name === "Haiku 4.5")).toEqual({
      id: "claude-haiku-4-5-20251001",
      name: "Haiku 4.5",
      efforts: [],
      defaultEffort: null,
    });
  });
});
