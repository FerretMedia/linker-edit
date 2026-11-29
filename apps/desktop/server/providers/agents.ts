// The agents Linker-Edit runs, whether each works on this computer, and which are turned on. Like T3 Code's
// provider status (apps/server/src/provider/ClaudeProvider.ts and CodexProvider.ts; MIT, see NOTICE), a check
// asks the CLI about itself and never sends a prompt.
import * as fs from "node:fs";
import * as os from "node:os";
import type { SDKControlInitializeResponse } from "@anthropic-ai/claude-agent-sdk";
import type { AgentStatus, Provider } from "../../shared/protocol.ts";
import { codexVersion, withClaude, withCodexAppServer } from "./cli.ts";

/** What one check found. */
export type AgentProbe = Pick<AgentStatus, "version" | "account" | "message"> & { state: "ready" | "signed_out" | "error" };

const signedOut = (provider: Provider, version: string | null): AgentProbe => ({
  state: "signed_out",
  version,
  account: null,
  message: `Run "${AGENTS[provider].signIn}" in a terminal, then check again.`,
});

const titleCase = (words: string[]) => words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());

/** "Claude Max" from "Claude Max", "max" or "claude_max_subscription". */
function claudePlan(subscriptionType: string): string {
  const words = titleCase(subscriptionType.split(/[\s_-]+/).filter((word) => word && word.toLowerCase() !== "subscription"));
  return (words[0] === "Claude" ? words : ["Claude", ...words]).join(" ");
}

/** Claude Code's initialize answer as a status; T3 Code reads it the same way. */
export function claudeProbe(init: Pick<SDKControlInitializeResponse, "account" | "claude_code_version">): AgentProbe {
  const { email, subscriptionType, tokenSource, apiKeySource, apiProvider } = init.account ?? {};
  const version = init.claude_code_version ?? null;
  // Bedrock, Vertex and gateways sign in outside Claude Code.
  if (apiProvider && apiProvider !== "firstParty") return { state: "ready", version, account: null };
  const apiKey = !!apiKeySource && apiKeySource !== "none";
  // Starting proves little; only a token source of "none" with no key and no account says signed out.
  if (tokenSource === "none" && !apiKey && !email && !subscriptionType) return signedOut("claude", version);
  const plan = subscriptionType ? claudePlan(subscriptionType) : apiKey ? "API key" : undefined;
  return { state: "ready", version, account: { ...(email ? { email } : {}), ...(plan ? { plan } : {}) } };
}

/** The slice of `codex app-server`'s account/read answer this reads. */
export interface CodexAccountResponse {
  account?: { type?: string; email?: string | null; planType?: string | null } | null;
  requiresOpenaiAuth?: boolean;
}

export function codexProbe(response: CodexAccountResponse | null, version: string | null): AgentProbe {
  const account = response?.account;
  // A model provider of the user's own may need no OpenAI sign-in.
  if (!account) return response?.requiresOpenaiAuth === false ? { state: "ready", version, account: null } : signedOut("codex", version);
  if (account.type === "apiKey") return { state: "ready", version, account: { plan: "API key" } };
  const plan = account.planType ? `ChatGPT ${titleCase([account.planType]).join("")}` : undefined;
  return { state: "ready", version, account: { ...(account.email ? { email: account.email } : {}), ...(plan ? { plan } : {}) } };
}

interface Agent {
  label: string;
  /** The terminal command that signs its CLI in, as the CLI that comes with Linker-Edit takes it. */
  signIn: string;
  /** version is Linker-Edit's, which Codex wants to know. */
  probe(version: string): Promise<AgentProbe>;
}

export const AGENTS: Record<Provider, Agent> = {
  claude: {
    label: "Claude",
    signIn: "claude auth login",
    probe: () => withClaude(os.tmpdir(), async (query) => claudeProbe(await query.initializationResult())),
  },
  codex: {
    label: "Codex",
    signIn: "codex login",
    probe: (version) => withCodexAppServer(version, async (request) => codexProbe((await request("account/read", {})) as CodexAccountResponse, codexVersion())),
  },
};

export const PROVIDERS = Object.keys(AGENTS) as Provider[];

export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(AGENTS, value);

/** For tests and screenshots: each agent's answer from a JSON file, read again with every check. */
export const fakeProbe = (file: string) => async (provider: Provider): Promise<AgentProbe> => {
  const answers = JSON.parse(await fs.promises.readFile(file, "utf8")) as Partial<Record<Provider, AgentProbe>>;
  return answers[provider] ?? { state: "error", version: null, account: null, message: `${file} has no answer for ${provider}.` };
};
