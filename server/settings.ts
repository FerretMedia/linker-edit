// The user's choices that outlive a restart, in ~/LinkerEdit/settings.json. Kept apart from
// linker-edit.config.json, which the user writes by hand and Linker-Edit only reads.
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentChoice, ApprovalMode, Provider } from "../shared/protocol.ts";

export interface Settings {
  approvalMode?: ApprovalMode;
  /** False on a computer the user said has no Resolve, such as a laptop that only drives an edit rig. */
  resolveHere?: boolean;
  /** What new threads start with: the agent, model and effort picked last. */
  defaultAgent?: AgentChoice;
  /** As in AppMeta.favoriteModels. */
  favoriteModels?: string[];
}

export interface SettingsStore {
  load(): Settings;
  save(changes: Settings): void;
}

const APPROVAL_MODES = new Set<unknown>(["ask", "auto"]);
const PROVIDERS = new Set<unknown>(["claude", "codex"]);
const nullableString = (value: unknown) => value === null || typeof value === "string";

/** An AgentChoice from outside, such as a file or a client; null when it isn't one. */
export function readAgentChoice(value: unknown): AgentChoice | null {
  const { provider, model, effort } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return PROVIDERS.has(provider) && nullableString(model) && nullableString(effort) ? ({ provider, model, effort } as AgentChoice) : null;
}

/** Reads only what it knows; a missing or broken file is no settings, never an error that stops the app. */
export function fileSettings(file: string, onError: (error: unknown) => void = console.error): SettingsStore {
  function load(): Settings {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") onError(error);
      return {};
    }
    const values = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const settings: Settings = {};
    if (APPROVAL_MODES.has(values.approvalMode)) settings.approvalMode = values.approvalMode as ApprovalMode;
    if (typeof values.resolveHere === "boolean") settings.resolveHere = values.resolveHere;
    // Before models could be picked, only the provider was kept.
    const agent =
      readAgentChoice(values.defaultAgent) ??
      (PROVIDERS.has(values.defaultProvider) ? { provider: values.defaultProvider as Provider, model: null, effort: null } : null);
    if (agent) settings.defaultAgent = agent;
    if (Array.isArray(values.favoriteModels)) settings.favoriteModels = values.favoriteModels.filter((key) => typeof key === "string");
    return settings;
  }
  return {
    load,
    save(changes) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, `${JSON.stringify({ ...load(), ...changes }, null, 2)}\n`);
        fs.renameSync(temp, file);
      } catch (error) {
        onError(error);
      }
    },
  };
}
