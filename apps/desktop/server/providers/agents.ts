// The agents Linker-Edit runs, whether each works on this computer, and which are turned on. Like T3 Code's
// provider status (apps/server/src/provider/ClaudeProvider.ts and CodexProvider.ts; MIT, see NOTICE), a check
// asks the CLI about itself and never sends a prompt.
import * as fs from "node:fs";
import * as os from "node:os";
import type { ModelInfo, SDKControlInitializeResponse } from "@anthropic-ai/claude-agent-sdk";
import {
  isAgentInstalling,
  type AgentInstall,
  type AgentModel,
  type AgentStatus,
  type ModelChoice,
  type Provider,
} from "../../shared/protocol.ts";
import type { Settings, SettingsStore } from "../settings.ts";
import { probeAntigravity } from "./antigravity.ts";
import type { AgentInstaller } from "./antigravity-install.ts";
import { claudeExecutable, codexExecutable, codexVersion, quoteExecutable, withClaude, withCodexAppServer, type CodexRequest } from "./cli.ts";

/** What one check found. Without models, the last good check's stay. */
export type AgentProbe = Pick<AgentStatus, "version" | "account" | "message" | "signInFullPath" | "models"> & {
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

/** Claude Code's models from its initialize answer, each alias folded into the model it runs, by that model's id. */
export function claudeModels(models: ModelInfo[]): AgentModel[] {
  const id = (info: ModelInfo) => info.resolvedModel || info.value;
  const fallback = models.find((info) => info.value === "default");
  const found = new Map<string, AgentModel>();
  // "default" names no model of its own: it says which one is the default, and is listed only when nothing else is that one.
  for (const info of fallback ? [...models.filter((each) => each !== fallback), fallback] : models) {
    if (!id(info) || found.has(id(info))) continue;
    found.set(id(info), {
      id: id(info),
      name: info.displayName || id(info),
      efforts: info.supportsEffort ? (info.supportedEffortLevels ?? []) : [],
      ...(fallback && id(fallback) === id(info) ? { isDefault: true } : {}),
    });
  }
  return [...found.values()];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** Codex's models from app-server's model/list, every page of it, leaving out the ones it hides. */
export async function codexModels(request: CodexRequest): Promise<AgentModel[]> {
  const found = new Map<string, AgentModel>();
  let cursor: string | undefined;
  // A cursor that never ends can't keep a check going.
  for (let page = 0; page < 20; page++) {
    const answer = await request("model/list", cursor ? { cursor } : {});
    const entries = isRecord(answer) && Array.isArray(answer.data) ? answer.data.filter(isRecord) : [];
    for (const entry of entries) {
      const id = text(entry.model) ?? text(entry.id);
      if (!id || entry.hidden === true || found.has(id)) continue;
      const efforts = (Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : [])
        .map((effort) => (isRecord(effort) ? text(effort.reasoningEffort) : undefined))
        .filter((effort) => effort !== undefined);
      const defaultEffort = text(entry.defaultReasoningEffort);
      found.set(id, {
        id,
        name: text(entry.displayName) ?? id,
        efforts,
        ...(defaultEffort && efforts.includes(defaultEffort) ? { defaultEffort } : {}),
        ...(entry.isDefault === true ? { isDefault: true } : {}),
      });
    }
    cursor = isRecord(answer) ? text(answer.nextCursor) : undefined;
    if (!cursor) break;
  }
  return [...found.values()];
}

/** A sign-in command run by the CLI's full path, quoted for this computer's terminal. */
const byFullPath = (file: string | null, args: string) => (file ? { signInFullPath: `${quoteExecutable(file)} ${args}` } : {});

/** The slice of `codex app-server`'s account/read answer this reads. */
export interface CodexAccountResponse {
  account?: { type?: string; email?: string | null; planType?: string | null } | null;
  requiresOpenaiAuth?: boolean;
}

/** env is what Codex's turns run with: codex exec signs in with CODEX_API_KEY, which app-server's account/read leaves out. */
export function codexProbe(response: CodexAccountResponse | null, version: string | null, env: NodeJS.ProcessEnv = process.env): AgentProbe {
  const account = response?.account;
  if (!account && env.CODEX_API_KEY?.trim()) return { state: "ready", version, account: { plan: "API key" } };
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
    probe: () =>
      withClaude(os.tmpdir(), async (query) => {
        const init = await query.initializationResult();
        const models = claudeModels(init.models ?? []);
        return { ...claudeProbe(init), ...(models.length ? { models } : {}), ...byFullPath(claudeExecutable(), "auth login") };
      }),
  },
  codex: {
    label: "Codex",
    bundled: true,
    signIn: "codex login",
    probe: (version) =>
      withCodexAppServer(version, async (request) => {
        const probe = codexProbe((await request("account/read", {})) as CodexAccountResponse, codexVersion());
        // Signed out, Codex may list none; the last good list stays then.
        const models = await codexModels(request).catch(() => []);
        return { ...probe, ...(models.length ? { models } : {}), ...byFullPath(codexExecutable(), "login") };
      }),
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

/** A model and effort as a client or the settings file gave them; null when either isn't a name. */
export function modelChoice({ model, effort }: { model?: unknown; effort?: unknown }): ModelChoice | null {
  const name = (value: unknown) => value === undefined || (typeof value === "string" && value.trim() !== "");
  if (!name(model) || !name(effort)) return null;
  return { ...(model === undefined ? {} : { model: model as string }), ...(effort === undefined ? {} : { effort: effort as string }) };
}

type FakeAgentEntry = AgentProbe & {
  install?: Partial<AgentInstall>;
  installDelayMs?: number;
};

/** For tests and screenshots: each agent's answer from a JSON file, read again with every check. */
export const fakeProbe = (file: string) => async (provider: Provider): Promise<AgentProbe> => {
  const answers = JSON.parse(await fs.promises.readFile(file, "utf8")) as Partial<Record<Provider, FakeAgentEntry>>;
  const entry = answers[provider];
  if (!entry) return { state: "error", version: null, account: null, message: `${file} has no answer for ${provider}.` };
  const { install: _install, installDelayMs: _delay, ...probe } = entry;
  return probe;
};

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * For tests and screenshots via LINKER_EDIT_FAKE_AGENTS: pairs fakeProbe with a fast fake Antigravity installer
 * that walks through downloading -> extracting -> verifying and also honors static `install` snapshots in the file.
 */
export function createFakeAgents(file: string): {
  probe: (provider: Provider) => Promise<AgentProbe>;
  installers: Partial<Record<Provider, AgentInstaller>>;
} {
  let lastRaw = "";
  let cached: Partial<Record<Provider, FakeAgentEntry>> = {};
  let liveProbe: AgentProbe | null = null;
  let liveInstall: AgentInstall | null = null;
  let activeRun: Promise<void> | null = null;
  let activeAbort: AbortController | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  function readEntries(): { entries: Partial<Record<Provider, FakeAgentEntry>>; changed: boolean } {
    try {
      const raw = fs.readFileSync(file, "utf8");
      if (raw !== lastRaw) {
        lastRaw = raw;
        cached = JSON.parse(raw) as Partial<Record<Provider, FakeAgentEntry>>;
        liveProbe = null;
        liveInstall = null;
        return { entries: cached, changed: true };
      }
      return { entries: cached, changed: false };
    } catch {
      return { entries: cached, changed: false };
    }
  }

  function baseInstall(entry?: FakeAgentEntry): AgentInstall {
    return {
      phase: "idle",
      percent: null,
      installedVersion: null,
      availableVersion: entry?.version ?? "1.5.20",
      canInstall: true,
      canRemove: false,
      ...entry?.install,
    };
  }

  function state(): AgentInstall {
    if (activeRun && liveInstall) return liveInstall;
    const { entries } = readEntries();
    return liveInstall ?? baseInstall(entries.antigravity);
  }

  const antigravityInstaller: AgentInstaller = {
    state,
    start() {
      if (activeRun) return activeRun;
      const { entries } = readEntries();
      const entry = entries.antigravity;
      const current = liveInstall ?? baseInstall(entry);
      if (!current.canInstall) {
        return Promise.reject(new Error(current.message ?? "Automatic installation isn't available for this computer."));
      }
      const delay = entry?.installDelayMs ?? 120;
      const targetVersion = current.availableVersion ?? "1.5.20";
      const totalBytes = 44_000_000;
      const controller = new AbortController();
      activeAbort = controller;

      activeRun = (async () => {
        try {
          for (const percent of [25, 65, 100]) {
            liveInstall = {
              ...current,
              phase: "downloading",
              percent,
              downloadedBytes: Math.round((totalBytes * percent) / 100),
              totalBytes,
              message: undefined,
            };
            notify();
            await waitAbortable(delay, controller.signal);
          }
          liveInstall = {
            ...current,
            phase: "extracting",
            percent: null,
            downloadedBytes: undefined,
            totalBytes: undefined,
            message: undefined,
          };
          notify();
          await waitAbortable(delay, controller.signal);

          liveInstall = {
            ...current,
            phase: "verifying",
            percent: null,
            downloadedBytes: undefined,
            totalBytes: undefined,
            message: undefined,
          };
          notify();
          await waitAbortable(delay, controller.signal);

          liveInstall = {
            phase: "idle",
            percent: null,
            installedVersion: targetVersion,
            availableVersion: targetVersion,
            canInstall: true,
            canRemove: true,
          };
          liveProbe = { state: "ready", version: targetVersion, account: null };
          notify();
        } catch (error) {
          if (controller.signal.aborted) {
            liveInstall = {
              ...current,
              phase: "idle",
              percent: null,
              downloadedBytes: undefined,
              totalBytes: undefined,
              message: undefined,
            };
            notify();
            return;
          }
          throw error;
        } finally {
          if (activeAbort === controller) activeAbort = null;
          activeRun = null;
        }
      })();
      return activeRun;
    },
    cancel() {
      activeAbort?.abort();
    },
    async remove() {
      if (activeRun || isAgentInstalling(state())) {
        throw new Error("Cancel the Antigravity install before removing it.");
      }
      const { entries } = readEntries();
      const current = liveInstall ?? baseInstall(entries.antigravity);
      liveInstall = {
        phase: "idle",
        percent: null,
        installedVersion: null,
        availableVersion: current.availableVersion ?? "1.5.20",
        canInstall: current.canInstall,
        canRemove: false,
      };
      liveProbe = { state: "not_installed", version: null, account: null, message: "Antigravity isn't installed on this computer." };
      notify();
    },
    async checkAvailable() {
      if (activeRun) return;
      if (readEntries().changed) notify();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    probe: async (provider) => {
      const { entries } = readEntries();
      if (provider === "antigravity" && liveProbe) return liveProbe;
      const entry = entries[provider];
      if (!entry) return { state: "error", version: null, account: null, message: `${file} has no answer for ${provider}.` };
      const { install: _install, installDelayMs: _delay, ...probe } = entry;
      return probe;
    },
    installers: { antigravity: antigravityInstaller },
  };
}

/** Every agent works, as far as tests and builds without real CLIs can tell. */
const assumeReady = async (): Promise<AgentProbe> => ({ state: "ready", version: null, account: null });

const RECHECK_MS = 10 * 60 * 1000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Which agents are on, kept in the settings, and what each one's last check found. Checks run when the app starts,
 * every 10 minutes, when asked, and when an agent is turned on; each agent's on its own, so one that hangs never
 * holds up the other.
 */
export function createAgents({
  probe = assumeReady,
  installers = {},
  settings,
  changed,
}: {
  probe?: (provider: Provider) => Promise<AgentProbe>;
  installers?: Partial<Record<Provider, AgentInstaller>>;
  settings?: SettingsStore;
  changed: () => void;
}) {
  const saved = settings?.load().agents ?? {};
  const enabled = new Set(PROVIDERS.filter((provider) => saved[provider]?.enabled !== false));
  // A hand-edited file can't leave nothing to talk to.
  if (enabled.size === 0) for (const provider of PROVIDERS) enabled.add(provider);
  const newThreads = new Map(PROVIDERS.map((provider) => [provider, modelChoice(saved[provider] ?? {}) ?? {}]));
  const hidden = new Map(PROVIDERS.map((provider) => [provider, new Set(saved[provider]?.hiddenModels)]));
  const favorites = new Map(PROVIDERS.map((provider) => [provider, new Set(saved[provider]?.favoriteModels)]));
  const persist = () =>
    settings?.save({
      agents: Object.fromEntries(
        PROVIDERS.map((each) => {
          const hiddenModels = [...hidden.get(each)!];
          const favoriteModels = [...favorites.get(each)!];
          return [
            each,
            {
              enabled: enabled.has(each),
              ...newThreads.get(each),
              ...(hiddenModels.length ? { hiddenModels } : {}),
              ...(favoriteModels.length ? { favoriteModels } : {}),
            },
          ];
        }),
      ) as Settings["agents"],
    });
  const found = new Map<Provider, Omit<AgentProbe, "state"> & Pick<AgentStatus, "state" | "checkedAt">>();
  const running = new Map<Provider, Promise<void>>();
  const probeEpoch = new Map<Provider, number>();

  for (const installer of Object.values(installers)) {
    installer?.onChange?.(() => changed());
  }

  function status(provider: Provider): AgentStatus {
    const last = found.get(provider);
    const state = enabled.has(provider) ? (last?.state ?? "checking") : "disabled";
    const install = installers[provider]?.state();
    return {
      provider,
      state,
      bundled: AGENTS[provider].bundled,
      version: last?.version ?? null,
      account: state === "ready" ? (last?.account ?? null) : null,
      ...(state === "signed_out" || state === "not_installed" || state === "error" ? { message: last?.message } : {}),
      signIn: last?.signIn ?? AGENTS[provider].signIn,
      ...(last?.signInFullPath ? { signInFullPath: last.signInFullPath } : {}),
      checkedAt: last?.checkedAt ?? null,
      ...(install ? { install } : {}),
      models: last?.models ?? [],
      newThreads: newThreads.get(provider)!,
      hiddenModels: [...hidden.get(provider)!],
      favoriteModels: [...favorites.get(provider)!],
    };
  }

  /** Why this agent can't run the choice; null when it can. What `kept` has already runs even when the CLI no longer lists it. */
  function choiceRefusal(provider: Provider, choice: ModelChoice, kept: ModelChoice): string | null {
    const { label } = AGENTS[provider];
    const models = found.get(provider)?.models ?? [];
    const model = models.find((each) => (choice.model === undefined ? each.isDefault : each.id === choice.model));
    const keeps = choice.model === kept.model;
    if (choice.model !== undefined && !model && !keeps) return `${label} doesn't list the model "${choice.model}". Check again in Settings → Agents.`;
    if (choice.effort === undefined) return null;
    if (model) return model.efforts.includes(choice.effort) ? null : `${model.name} doesn't take the effort "${choice.effort}".`;
    return keeps && choice.effort === kept.effort ? null : `${label} hasn't listed which efforts ${choice.model ?? "its default model"} takes.`;
  }

  /** One check of an agent at a time; shown says "Checking…" until it's done, as when the user asked for it. */
  function check(provider: Provider, shown: boolean): Promise<void> {
    const installer = installers[provider];
    void installer?.checkAvailable?.();
    if (isAgentInstalling(installer?.state())) return Promise.resolve();
    const pending = running.get(provider);
    if (pending) return pending;
    const last = found.get(provider);
    if (shown && last) {
      found.set(provider, { ...last, state: "checking" });
      changed();
    }
    const myEpoch = probeEpoch.get(provider) ?? 0;
    const run = probe(provider)
      .catch((error: unknown): AgentProbe => ({ state: "error", version: last?.version ?? null, account: null, message: errorText(error) }))
      .then((result) => {
        running.delete(provider);
        if ((probeEpoch.get(provider) ?? 0) !== myEpoch) return;
        // A check that listed no models, as a failed one, keeps the last good list.
        found.set(provider, { ...result, models: result.models ?? found.get(provider)?.models, checkedAt: new Date().toISOString() });
        changed();
      });
    running.set(provider, run);
    return run;
  }

  /** Discards any probe started before an install/remove finished on disk, then runs a fresh probe. */
  async function recheckAfterChange(provider: Provider): Promise<void> {
    probeEpoch.set(provider, (probeEpoch.get(provider) ?? 0) + 1);
    await running.get(provider);
    await check(provider, false);
  }

  const checkAll = (shown: boolean) => Promise.all([...enabled].map((provider) => check(provider, shown)));
  void checkAll(false);
  // Unref'd: it never keeps a server, or a test, from exiting.
  setInterval(() => void checkAll(false), RECHECK_MS).unref();

  return {
    statuses: () => PROVIDERS.map(status),
    state: (provider: Provider) => status(provider).state,
    enabled: (provider: Provider) => enabled.has(provider),
    installing: (provider: Provider) => isAgentInstalling(installers[provider]?.state()),
    /** The agent new threads start with when the one picked last is off or not installed. */
    fallback: () =>
      PROVIDERS.find((provider) => enabled.has(provider) && found.get(provider)?.state !== "not_installed" && !isAgentInstalling(installers[provider]?.state())) ??
      PROVIDERS.find((provider) => enabled.has(provider))!,
    check: () => void checkAll(true),
    /** Starts a managed install/update for a non-bundled agent; returns a refusal string or null. */
    install(provider: Provider): string | null {
      const installer = installers[provider];
      if (!installer) return `${AGENTS[provider].label} doesn't support automatic installation.`;
      const current = installer.state();
      if (!current.canInstall) return current.message ?? `Automatic installation isn't available for ${AGENTS[provider].label}.`;
      if (!enabled.has(provider)) {
        enabled.add(provider);
        persist();
      }
      changed();
      void installer.start().then(
        () => {
          changed();
          void recheckAfterChange(provider);
        },
        () => {
          changed();
        },
      );
      return null;
    },
    cancelInstall(provider: Provider): void {
      installers[provider]?.cancel();
    },
    async removeInstall(provider: Provider): Promise<string | null> {
      const installer = installers[provider];
      if (!installer) return `${AGENTS[provider].label} has no managed installation to remove.`;
      try {
        await installer.remove();
      } catch (error) {
        return errorText(error);
      }
      changed();
      await recheckAfterChange(provider);
      return null;
    },
    /** What its new threads start with. */
    newThreads: (provider: Provider) => newThreads.get(provider)!,
    choiceRefusal,
    /** Why its new threads can't start with this; null when they will. */
    setNewThreads(provider: Provider, choice: ModelChoice): string | null {
      const refusal = choiceRefusal(provider, choice, newThreads.get(provider)!);
      if (refusal) return refusal;
      newThreads.set(provider, choice);
      // What new threads start with is never hidden.
      if (choice.model) hidden.get(provider)!.delete(choice.model);
      persist();
      changed();
      return null;
    },
    /** Why it can't be hidden; null when it was shown or hidden. */
    setModelHidden(provider: Provider, model: string, hide: boolean): string | null {
      const models = found.get(provider)?.models ?? [];
      const startsWith = newThreads.get(provider)!.model ?? models.find((each) => each.isDefault)?.id;
      if (hide && model === startsWith) {
        const name = models.find((each) => each.id === model)?.name ?? model;
        return `New ${AGENTS[provider].label} threads start with ${name}, so it stays in the picker.`;
      }
      if (hide) hidden.get(provider)!.add(model);
      else hidden.get(provider)!.delete(model);
      persist();
      changed();
      return null;
    },
    setModelFavorite(provider: Provider, model: string, favorite: boolean): void {
      if (favorite) favorites.get(provider)!.add(model);
      else favorites.get(provider)!.delete(model);
      persist();
      changed();
    },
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
      persist();
      changed();
      if (on) void check(provider, true);
      return null;
    },
    /** Why a turn can't go to this agent now; a signed-out or missing one is checked again first, in case that changed since. */
    async refusal(provider: Provider): Promise<string | null> {
      const { label } = AGENTS[provider];
      if (isAgentInstalling(installers[provider]?.state())) {
        return `${label} is installing. Wait for it to finish, or switch agents.`;
      }
      if (!enabled.has(provider)) return `${label} is turned off in Settings → Agents. Turn it on there, or switch agents.`;
      // A check under way decides.
      await running.get(provider);
      if (isAgentInstalling(installers[provider]?.state())) {
        return `${label} is installing. Wait for it to finish, or switch agents.`;
      }
      const current = status(provider);
      if (current.state !== "signed_out" && current.state !== "not_installed") return null;
      await check(provider, false);
      const next = status(provider);
      if (isAgentInstalling(next.install)) return `${label} is installing. Wait for it to finish, or switch agents.`;
      if (next.state === "not_installed") return `${label} isn't installed. Install it in Settings → Agents, or switch agents.`;
      if (next.state === "signed_out") return `${label} isn't signed in. Run "${next.signIn}" in a terminal, then send again.`;
      return null;
    },
  };
}
