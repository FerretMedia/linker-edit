import { describe, expect, it } from "vitest";
import type { AgentInstall, Provider } from "../../shared/protocol.ts";
import { claudeModels, claudeProbe, codexModels, codexProbe, createAgents, type AgentProbe } from "./agents.ts";
import type { AgentInstaller } from "./antigravity-install.ts";

// The answers are the CLIs' own, as Claude Code 2.1.316 and Codex 0.166.0 gave them, signed in and out.
describe("agent checks", () => {
  it("reads Claude Code's sign-in from its initialize answer", () => {
    const version = "2.1.316";
    expect(
      claudeProbe({
        claude_code_version: version,
        account: { email: "you@example.com", organization: "Studio", subscriptionType: "Claude Max", apiProvider: "firstParty" },
      }),
    ).toEqual({ state: "ready", version, account: { email: "you@example.com", plan: "Claude Max" } });
    expect(claudeProbe({ claude_code_version: version, account: { subscriptionType: "pro" } }).account).toEqual({ plan: "Claude Pro" });
    expect(claudeProbe({ claude_code_version: version, account: { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY" } })).toEqual({
      state: "ready",
      version,
      account: { plan: "API key" },
    });
    // Bedrock and the like sign in outside Claude Code.
    expect(claudeProbe({ claude_code_version: version, account: { tokenSource: "none", apiProvider: "bedrock" } }).state).toBe("ready");

    const out = claudeProbe({ claude_code_version: version, account: { tokenSource: "none", apiProvider: "firstParty" } });
    expect(out).toMatchObject({ state: "signed_out", version, account: null });
    expect(out.message).toContain('"claude auth login"');
  });

  it("reads Codex's sign-in from app-server's account/read answer", () => {
    const version = "0.166.0";
    expect(codexProbe({ account: { type: "chatgpt", email: "you@example.com", planType: "free" }, requiresOpenaiAuth: true }, version)).toEqual({
      state: "ready",
      version,
      account: { email: "you@example.com", plan: "ChatGPT Free" },
    });
    expect(codexProbe({ account: { type: "apiKey" }, requiresOpenaiAuth: true }, version).account).toEqual({ plan: "API key" });
    // A model provider of the user's own needs no OpenAI sign-in.
    expect(codexProbe({ account: null, requiresOpenaiAuth: false }, version)).toEqual({ state: "ready", version, account: null });

    const out = codexProbe({ account: null, requiresOpenaiAuth: true }, version, {});
    expect(out).toMatchObject({ state: "signed_out", version, account: null });
    expect(out.message).toContain('"codex login"');
    // app-server doesn't count CODEX_API_KEY, which codex exec runs turns with; OPENAI_API_KEY counts for neither.
    expect(codexProbe({ account: null, requiresOpenaiAuth: true }, version, { CODEX_API_KEY: "sk-test" })).toEqual({ state: "ready", version, account: { plan: "API key" } });
    expect(codexProbe({ account: null, requiresOpenaiAuth: true }, version, { CODEX_API_KEY: " ", OPENAI_API_KEY: "sk-test" }).state).toBe("signed_out");
  });

  it("lists Claude Code's models once each, by the model an alias runs, from its initialize answer", () => {
    const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
    const row = (value: string, resolvedModel: string, displayName: string, levels: readonly string[] | null = efforts) => ({
      value,
      resolvedModel,
      displayName,
      description: "",
      ...(levels ? { supportsEffort: true, supportedEffortLevels: [...levels] as (typeof efforts)[number][] } : {}),
    });
    expect(
      claudeModels([
        row("default", "claude-opus-5-5", "Default (recommended)"),
        row("opus", "claude-opus-5-5", "Opus 5.5"),
        row("claude-fable-5-2", "claude-fable-5-2", "Fable 5.2"),
        row("fable", "claude-fable-5-1", "Fable 5.1"),
        row("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001", "Haiku 4.5", null),
        row("claude-opus-4-6", "claude-opus-4-6", "Opus 4.6", ["low", "medium", "high", "max"]),
      ]),
    ).toEqual([
      { id: "claude-opus-5-5", name: "Opus 5.5", efforts: [...efforts], isDefault: true },
      { id: "claude-fable-5-2", name: "Fable 5.2", efforts: [...efforts] },
      { id: "claude-fable-5-1", name: "Fable 5.1", efforts: [...efforts] },
      { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", efforts: [] },
      { id: "claude-opus-4-6", name: "Opus 4.6", efforts: ["low", "medium", "high", "max"] },
    ]);
  });

  it("lists Codex's models from every page of app-server's model/list, leaving out hidden ones", async () => {
    const asked: unknown[] = [];
    const pages: unknown[] = [
      {
        data: [
          {
            id: "gpt-6-luna",
            model: "gpt-6-luna",
            displayName: "GPT-6-Luna",
            hidden: false,
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
            defaultReasoningEffort: "medium",
          },
          { id: "codex-auto-review", model: "codex-auto-review", displayName: "Auto review", hidden: true, supportedReasoningEfforts: [] },
        ],
        nextCursor: "page-2",
      },
      {
        data: [{ id: "gpt-5.6-terra", model: "gpt-5.6-terra", displayName: "GPT-5.6-Terra", supportedReasoningEfforts: [{ reasoningEffort: "ultra" }] }],
        nextCursor: null,
      },
    ];
    const models = await codexModels(async (method, params) => {
      asked.push([method, params]);
      return pages.shift();
    });
    expect(asked).toEqual([
      ["model/list", {}],
      ["model/list", { cursor: "page-2" }],
    ]);
    expect(models).toEqual([
      { id: "gpt-6-luna", name: "GPT-6-Luna", efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: true },
      { id: "gpt-5.6-terra", name: "GPT-5.6-Terra", efforts: ["ultra"] },
    ]);
  });

  it("keeps the last good model list when a check fails", async () => {
    const opus = { id: "claude-opus-5-5", name: "Opus 5.5", efforts: ["high"], isDefault: true };
    let answer: AgentProbe = { state: "ready", version: "2.1.316", account: null, models: [opus] };
    let settle = () => {};
    const agents = createAgents({ probe: async () => answer, changed: () => settle() });
    const checked = () => new Promise<void>((resolve) => (settle = () => void (agents.state("claude") !== "checking" && resolve())));
    await checked();
    answer = { state: "error", version: "2.1.316", account: null, message: "Claude Code didn't answer in 20 seconds." };
    const again = checked();
    agents.check();
    await again;
    expect(agents.statuses()[0]).toMatchObject({ state: "error", models: [opus] });
  });

  it("handles not_installed in fallback, setEnabled, and refusal re-checks with custom sign-in commands", async () => {
    let antigravity: AgentProbe = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed." };
    const probes: Provider[] = [];
    const agents = createAgents({
      probe: async (provider) => {
        probes.push(provider);
        return provider === "antigravity" ? antigravity : { state: "ready", version: "1.0.0", account: null };
      },
      changed: () => {},
    });

    // Wait for initial probes by letting refusal await the in-flight check.
    expect(await agents.refusal("antigravity")).toContain("isn't installed");
    // Checked initially plus once more inside refusal().
    expect(probes.filter((p) => p === "antigravity")).toHaveLength(2);

    // Fallback prefers an enabled agent that is installed; turning off Codex leaves Claude as the last usable agent.
    expect(agents.setEnabled("codex", false)).toBeNull();
    expect(agents.fallback()).toBe("claude");
    expect(agents.setEnabled("claude", false)).toContain("only agent that's on");
    // An uninstalled agent can still be switched off while another usable agent stays on.
    expect(agents.setEnabled("antigravity", false)).toBeNull();
    expect(agents.setEnabled("antigravity", true)).toBeNull();

    // Once installed on disk (signed out with managed path signIn), refusal re-checks and surfaces the managed sign-in command.
    antigravity = {
      state: "signed_out",
      version: "1.5.20",
      account: null,
      signIn: "'/tools/agy' acp --login",
      message: "Run \"'/tools/agy' acp --login\" in a terminal, then check again.",
    };
    const signedOutRefusal = await agents.refusal("antigravity");
    expect(signedOutRefusal).toContain("'/tools/agy' acp --login");
    expect(agents.statuses().find((a) => a.provider === "antigravity")).toMatchObject({
      state: "signed_out",
      bundled: false,
      signIn: "'/tools/agy' acp --login",
    });

    // Once signed in, refusal clears.
    antigravity = { state: "ready", version: "1.5.20", account: null, signIn: "'/tools/agy' acp --login" };
    expect(await agents.refusal("antigravity")).toBeNull();
  });

  it("wires installer state, refuses turns while installing, and re-probes on install and remove", async () => {
    let probeState: AgentProbe = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed." };
    let installState: AgentInstall = {
      phase: "idle",
      percent: null,
      installedVersion: null,
      availableVersion: null,
      canInstall: true,
      canRemove: false,
    };
    const listeners = new Set<() => void>();
    const emit = () => {
      for (const listener of listeners) listener();
    };
    let finishInstall!: () => void;
    let cancelled = false;
    let checkedAvailable = 0;

    const installer: AgentInstaller = {
      state: () => installState,
      start: () =>
        new Promise<void>((resolve) => {
          cancelled = false;
          installState = { ...installState, phase: "downloading", percent: 50, downloadedBytes: 22_000_000, totalBytes: 44_000_000 };
          emit();
          finishInstall = () => {
            if (!cancelled) {
              installState = { phase: "idle", percent: null, installedVersion: "1.5.20", availableVersion: "1.5.20", canInstall: true, canRemove: true };
              probeState = { state: "ready", version: "1.5.20", account: null };
            } else {
              installState = { ...installState, phase: "idle", percent: null, downloadedBytes: undefined, totalBytes: undefined };
            }
            emit();
            resolve();
          };
        }),
      cancel() {
        cancelled = true;
        finishInstall();
      },
      async remove() {
        installState = { phase: "idle", percent: null, installedVersion: null, availableVersion: "1.5.20", canInstall: true, canRemove: false };
        probeState = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed." };
        emit();
      },
      async checkAvailable() {
        checkedAvailable += 1;
        installState = { ...installState, availableVersion: "1.5.20" };
      },
      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    let changes = 0;
    let onReady: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => {
      onReady = resolve;
    });
    const agents = createAgents({
      probe: async (provider) => (provider === "antigravity" ? probeState : { state: "ready", version: "1.0.0", account: null }),
      installers: { antigravity: installer },
      changed: () => {
        changes += 1;
        if (agents.state("antigravity") === "ready") onReady?.();
      },
    });

    // Bundled agents have no install field; Antigravity carries installer state and runs checkAvailable.
    const statuses = agents.statuses();
    expect(statuses.find((a) => a.provider === "claude")?.install).toBeUndefined();
    expect(statuses.find((a) => a.provider === "antigravity")?.install).toBeDefined();
    expect(checkedAvailable).toBeGreaterThanOrEqual(1);
    expect(agents.install("claude")).toContain("doesn't support automatic installation");

    // Starting an install broadcasts progress and refuses turns until finished.
    const beforeChanges = changes;
    expect(agents.install("antigravity")).toBeNull();
    expect(changes).toBeGreaterThan(beforeChanges);
    expect(agents.installing("antigravity")).toBe(true);
    expect(await agents.refusal("antigravity")).toBe("Antigravity is installing. Wait for it to finish, or switch agents.");

    // Cancel returns cleanly to idle.
    agents.cancelInstall("antigravity");
    await Promise.resolve();
    expect(agents.installing("antigravity")).toBe(false);

    // Completing an install re-probes to ready; removing deletes and re-probes to not_installed.
    expect(agents.install("antigravity")).toBeNull();
    finishInstall();
    await ready;
    expect(await agents.refusal("antigravity")).toBeNull();
    expect(agents.statuses().find((a) => a.provider === "antigravity")).toMatchObject({
      state: "ready",
      version: "1.5.20",
      install: { installedVersion: "1.5.20", canRemove: true },
    });

    expect(await agents.removeInstall("antigravity")).toBeNull();
    expect(agents.statuses().find((a) => a.provider === "antigravity")).toMatchObject({
      state: "not_installed",
      install: { installedVersion: null, canRemove: false },
    });
  });
});
