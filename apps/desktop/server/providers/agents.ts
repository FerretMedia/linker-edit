// The agents Linker-Edit runs, whether each works on this computer, and which are turned on. Like T3 Code's
// provider status (apps/server/src/provider/ClaudeProvider.ts and CodexProvider.ts; MIT, see NOTICE), a check
// asks the CLI about itself and never sends a prompt.
import * as fs from "node:fs";
import * as os from "node:os";
import type { SDKControlInitializeResponse } from "@anthropic-ai/claude-agent-sdk";
import type { AgentStatus, Provider } from "../../shared/protocol.ts";
import type { SettingsStore } from "../settings.ts";
import { probeAntigravity } from "./antigravity.ts";
import { codexVersion, withClaude, withCodexAppServer } from "./cli.ts";

/** What one check found. */
export type AgentProbe = Pick<AgentStatus, "version" | "account" | "message"> & {
  state: "ready" | "signed_out" | "not_installed" | "error";
  signIn?: string;
};

export interface AgentProbeContext {
  toolsDir: string;
  antigravity?: string;
}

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
  bundled: boolean;
  /** The terminal command that signs its CLI in, as the CLI that comes with Linker-Edit or on PATH takes it. */
  signIn: string;
  /** version is Linker-Edit's, which Codex and Antigravity want to know. */
  probe(version: string, context?: AgentProbeContext): Promise<AgentProbe>;
}

export const AGENTS: Record<Provider, Agent> = {
  claude: {
    label: "Claude",
    bundled: true,
    signIn: "claude auth login",
    probe: () => withClaude(os.tmpdir(), async (query) => claudeProbe(await query.initializationResult())),
  },
  codex: {
    label: "Codex",
    bundled: true,
    signIn: "codex login",
    probe: (version) => withCodexAppServer(version, async (request) => codexProbe((await request("account/read", {})) as CodexAccountResponse, codexVersion())),
  },
  antigravity: {
    label: "Antigravity",
    bundled: false,
    signIn: "agy acp --login",
    probe: (version, context) => probeAntigravity(version, context?.toolsDir ?? "", context?.antigravity),
  },
};

export const PROVIDERS = Object.keys(AGENTS) as Provider[];

export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(AGENTS, value);

/** For tests and screenshots: each agent's answer from a JSON file, read again with every check. */
export const fakeProbe = (file: string) => async (provider: Provider): Promise<AgentProbe> => {
  const answers = JSON.parse(await fs.promises.readFile(file, "utf8")) as Partial<Record<Provider, AgentProbe>>;
  return answers[provider] ?? { state: "error", version: null, account: null, message: `${file} has no answer for ${provider}.` };
};

/** Every agent works, as far as tests and builds without real CLIs can tell. */
const assumeReady = async (): Promise<AgentProbe> => ({ state: "ready", version: null, account: null });

const RECHECK_MS = 10 * 60 * 1000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Which agents are on, kept in the settings, and what each one's last check found. Checks run when the app starts,
 * every 10 minutes, when asked, and when an agent is turned on; each agent's on its own, so one that hangs never
 * holds up the other.
 */
export function createAgents({ probe = assumeReady, settings, changed }: { probe?: (provider: Provider) => Promise<AgentProbe>; settings?: SettingsStore; changed: () => void }) {
  const saved = settings?.load().agents ?? {};
  const enabled = new Set(PROVIDERS.filter((provider) => saved[provider]?.enabled !== false));
  // A hand-edited file can't leave nothing to talk to.
  if (enabled.size === 0) for (const provider of PROVIDERS) enabled.add(provider);
  const found = new Map<Provider, Pick<AgentStatus, "state" | "version" | "account" | "message" | "checkedAt"> & { signIn?: string }>();
  const running = new Map<Provider, Promise<void>>();

  function status(provider: Provider): AgentStatus {
    const last = found.get(provider);
    const state = enabled.has(provider) ? (last?.state ?? "checking") : "disabled";
    return {
      provider,
      state,
      bundled: AGENTS[provider].bundled,
      version: last?.version ?? null,
      account: state === "ready" ? (last?.account ?? null) : null,
      ...(state === "signed_out" || state === "not_installed" || state === "error" ? { message: last?.message } : {}),
      signIn: last?.signIn ?? AGENTS[provider].signIn,
      checkedAt: last?.checkedAt ?? null,
    };
  }

  /** One check of an agent at a time; shown says "Checking…" until it's done, as when the user asked for it. */
  function check(provider: Provider, shown: boolean): Promise<void> {
    const pending = running.get(provider);
    if (pending) return pending;
    const last = found.get(provider);
    if (shown && last) {
      found.set(provider, { ...last, state: "checking" });
      changed();
    }
    const run = probe(provider)
      .catch((error: unknown): AgentProbe => ({ state: "error", version: last?.version ?? null, account: null, message: errorText(error) }))
      .then((result) => {
        found.set(provider, { ...result, checkedAt: new Date().toISOString() });
        running.delete(provider);
        changed();
      });
    running.set(provider, run);
    return run;
  }

  const checkAll = (shown: boolean) => Promise.all([...enabled].map((provider) => check(provider, shown)));
  void checkAll(false);
  // Unref'd: it never keeps a server, or a test, from exiting.
  setInterval(() => void checkAll(false), RECHECK_MS).unref();

  return {
    statuses: () => PROVIDERS.map(status),
    state: (provider: Provider) => status(provider).state,
    enabled: (provider: Provider) => enabled.has(provider),
    /** The agent new threads start with when the one picked last is off or not installed. */
    fallback: () =>
      PROVIDERS.find((provider) => enabled.has(provider) && found.get(provider)?.state !== "not_installed") ??
      PROVIDERS.find((provider) => enabled.has(provider))!,
    check: () => void checkAll(true),
    /** Why it can't be turned on or off; null when it was. */
    setEnabled(provider: Provider, on: boolean): string | null {
      if (enabled.has(provider) === on) return null;
      if (!on) {
        const otherUsable = PROVIDERS.some((each) => each !== provider && enabled.has(each) && found.get(each)?.state !== "not_installed");
        if (enabled.size === 1 || (found.get(provider)?.state !== "not_installed" && !otherUsable)) {
          return `${AGENTS[provider].label} is the only agent that's on, so it stays on.`;
        }
      }
      if (on) enabled.add(provider);
      else enabled.delete(provider);
      settings?.save({ agents: Object.fromEntries(PROVIDERS.map((each) => [each, { enabled: enabled.has(each) }])) });
      changed();
      if (on) void check(provider, true);
      return null;
    },
    /** Why a turn can't go to this agent now; a signed-out or missing one is checked again first, in case that changed since. */
    async refusal(provider: Provider): Promise<string | null> {
      const { label } = AGENTS[provider];
      if (!enabled.has(provider)) return `${label} is turned off in Settings → Agents. Turn it on there, or switch agents.`;
      // A check under way decides.
      await running.get(provider);
      const current = status(provider);
      if (current.state !== "signed_out" && current.state !== "not_installed") return null;
      await check(provider, false);
      const next = status(provider);
      if (next.state === "not_installed") return `${label} isn't installed. Install it in Settings → Agents, or switch agents.`;
      if (next.state === "signed_out") return `${label} isn't signed in. Run "${next.signIn}" in a terminal, then send again.`;
      return null;
    },
  };
}
