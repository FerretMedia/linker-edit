import { describe, expect, it } from "vitest";
import type { AppMeta, ModelOption } from "#shared/protocol.ts";
import { chosenModel, modelRows, pickModel } from "./models.ts";

const model = (id: string, efforts: string[] = ["low", "high"], defaultEffort: string | null = "high"): ModelOption => ({
  id,
  name: id.toUpperCase(),
  efforts,
  defaultEffort,
});

const models: AppMeta["models"] = {
  claude: [model("default"), model("sonnet"), model("haiku", [], null)],
  codex: [model("gpt-6-luna", ["low", "medium"], "medium"), model("gpt-5.6-terra", ["low", "high", "ultra"], "medium")],
};

describe("model picker", () => {
  it("lists favorites across providers in the providers' own order, whatever order they were starred in", () => {
    const rows = modelRows(models, "favorites", new Set(["codex:gpt-6-luna", "claude:sonnet", "claude:gone"]), "");
    expect(rows.map((row) => row.key)).toEqual(["claude:sonnet", "codex:gpt-6-luna"]);
  });

  it("searches every provider's models by name or id", () => {
    expect(modelRows(models, "claude", new Set(), " GPT-5 ").map((row) => row.key)).toEqual(["codex:gpt-5.6-terra"]);
    expect(modelRows({ claude: { error: "No CLI" }, codex: null }, "claude", new Set(), "")).toEqual([]);
  });

  it("shows the provider's default model for a choice without one", () => {
    expect(chosenModel(models, { provider: "codex", model: null, effort: null })?.id).toBe("gpt-6-luna");
    expect(chosenModel({ claude: null, codex: null }, { provider: "claude", model: "sonnet", effort: null })).toBeUndefined();
  });

  it("keeps the effort on a model that has that level, and the model's default on one that doesn't", () => {
    const terra = { provider: "codex" as const, model: "gpt-5.6-terra", effort: "high" };
    expect(pickModel(terra, "claude", model("sonnet"))).toEqual({ provider: "claude", model: "sonnet", effort: "high" });
    expect(pickModel(terra, "codex", model("gpt-6-luna", ["low", "medium"], "medium"))).toEqual({ provider: "codex", model: "gpt-6-luna", effort: null });
  });
});
