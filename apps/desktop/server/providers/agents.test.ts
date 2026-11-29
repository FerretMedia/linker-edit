import { describe, expect, it } from "vitest";
import type { Provider } from "../../shared/protocol.ts";
import { claudeProbe, codexProbe, createAgents, type AgentProbe } from "./agents.ts";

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

    const out = codexProbe({ account: null, requiresOpenaiAuth: true }, version);
    expect(out).toMatchObject({ state: "signed_out", version, account: null });
    expect(out.message).toContain('"codex login"');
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

    expect(agents.statuses().map(({ provider, bundled }) => [provider, bundled])).toEqual([
      ["claude", true],
      ["codex", true],
      ["antigravity", false],
    ]);

    // Wait for initial probes by letting refusal await the in-flight check.
    expect(await agents.refusal("antigravity")).toBe("Antigravity isn't installed. Install it in Settings → Agents, or switch agents.");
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
});
