import { describe, expect, it } from "vitest";
import type { AgentStatus } from "#shared/protocol.ts";
import { modelKey, pickerAgents, pickerRows, type PickerRow } from "./models.ts";

const efforts = ["low", "medium", "high"];

function agent(provider: AgentStatus["provider"], fields: Partial<AgentStatus> = {}): AgentStatus {
  return { provider, state: "ready", version: "1", account: null, signIn: "", checkedAt: null, ...fields };
}

const claude = agent("claude", {
  models: [
    { id: "claude-opus-5-5", name: "Opus 5.5", efforts, isDefault: true },
    { id: "claude-fable-5-2", name: "Fable 5.2", efforts },
    { id: "claude-haiku-4-5", name: "Haiku 4.5", efforts: [] },
  ],
  hiddenModels: ["claude-haiku-4-5"],
});
const codex = agent("codex", {
  models: [
    { id: "gpt-6-luna", name: "GPT-6 Luna", efforts, defaultEffort: "medium", isDefault: true },
    { id: "gpt-5.6-terra", name: "GPT-5.6 Terra", efforts },
  ],
});
const antigravity = agent("antigravity", { state: "signed_out" });

const names = (rows: PickerRow[]) => rows.map((row) => `${row.provider}:${row.model?.name ?? "(agent)"}`);
const tab = (agents: AgentStatus[], provider: AgentStatus["provider"], model?: string) => pickerAgents(agents, provider, model)[0];

describe("the model picker's rail", () => {
  it("offers each agent's models in its CLI's order, leaving out hidden ones", () => {
    const rail = pickerAgents([claude, codex], "codex", null);
    expect(rail.map((each) => each.provider)).toEqual(["claude", "codex"]);
    expect(names(rail[0]!.rows)).toEqual(["claude:Opus 5.5", "claude:Fable 5.2"]);
  });

  it("still offers a hidden model in the thread that runs it, and one the CLI no longer lists", () => {
    expect(names(tab([claude], "claude", "claude-haiku-4-5")!.rows)).toEqual(["claude:Opus 5.5", "claude:Fable 5.2", "claude:Haiku 4.5"]);
    expect(names(tab([claude], "claude", "claude-opus-4-1")!.rows)).toEqual(["claude:Opus 5.5", "claude:Fable 5.2", "claude:claude-opus-4-1"]);
  });

  it("can't pick an agent that's off, not installed or installing, and says why", () => {
    const rail = pickerAgents(
      [
        agent("claude", { state: "disabled", models: claude.models }),
        agent("codex", { state: "not_installed" }),
        agent("antigravity", { state: "not_installed", install: { phase: "downloading", percent: 40, installedVersion: null } as AgentStatus["install"] }),
      ],
      "claude",
      null,
    );
    expect(rail.map(({ blocked, rows }) => ({ blocked, rows: rows.length }))).toEqual([
      { blocked: "Claude is off in Settings → Agents", rows: 0 },
      { blocked: "Codex isn't installed", rows: 0 },
      { blocked: "Antigravity is installing", rows: 0 },
    ]);
  });

  it("can pick a signed-out agent, alone when its CLI lists no models, and says it's signed out", () => {
    expect(tab([antigravity], "claude")).toEqual({ provider: "antigravity", blocked: null, status: "Signed out", rows: [{ provider: "antigravity", model: null }] });
  });

  it("offers Claude and Codex alone to an older server, which sends no agents", () => {
    expect(names(pickerAgents(undefined, "claude", null).flatMap((each) => each.rows))).toEqual(["claude:(agent)", "codex:(agent)"]);
  });
});

describe("what a tab of the model picker lists", () => {
  const rail = pickerAgents([claude, codex, antigravity], "claude", null);
  const starred = new Set([modelKey("codex", "gpt-6-luna"), modelKey("claude", "claude-fable-5-2"), modelKey("claude", "claude-opus-5-5")]);

  it("lists Favorites in agent order, then the CLI's, whatever order they were starred in", () => {
    expect(names(pickerRows(rail, "favorites", starred, ""))).toEqual(["claude:Opus 5.5", "claude:Fable 5.2", "codex:GPT-6 Luna"]);
  });

  it("lists an agent's starred models first in its tab", () => {
    expect(names(pickerRows(rail, "codex", new Set([modelKey("codex", "gpt-5.6-terra")]), ""))).toEqual(["codex:GPT-5.6 Terra", "codex:GPT-6 Luna"]);
  });

  it("searches every agent's models, by name, agent or id, with every word matching", () => {
    expect(names(pickerRows(rail, "claude", new Set(), "gpt"))).toEqual(["codex:GPT-6 Luna", "codex:GPT-5.6 Terra"]);
    expect(names(pickerRows(rail, "claude", new Set(), "codex terra"))).toEqual(["codex:GPT-5.6 Terra"]);
    expect(names(pickerRows(rail, "claude", new Set(), "luna gpt"))).toEqual(["codex:GPT-6 Luna"]);
    expect(names(pickerRows(rail, "claude", new Set(), "gpt-5.6"))).toEqual(["codex:GPT-5.6 Terra"]);
    expect(names(pickerRows(rail, "claude", new Set(), "antigravity"))).toEqual(["antigravity:(agent)"]);
    expect(pickerRows(rail, "claude", new Set(), "opus codex")).toEqual([]);
  });

  it("finds a model from letters of its name in order, and leaves out what it doesn't offer", () => {
    expect(names(pickerRows(rail, "favorites", new Set(), "fbl"))).toEqual(["claude:Fable 5.2"]);
    expect(pickerRows(rail, "favorites", new Set(), "haiku")).toEqual([]);
  });

  it("ranks starred models above others that match as well", () => {
    expect(names(pickerRows(rail, "claude", new Set(), "gpt"))).toEqual(["codex:GPT-6 Luna", "codex:GPT-5.6 Terra"]);
    expect(names(pickerRows(rail, "claude", new Set([modelKey("codex", "gpt-5.6-terra")]), "gpt"))).toEqual(["codex:GPT-5.6 Terra", "codex:GPT-6 Luna"]);
  });
});
