import { describe, expect, it } from "vitest";
import { claudeProbe, codexProbe } from "./agents.ts";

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
});
