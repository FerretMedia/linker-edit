// The user's choices that outlive a restart, in ~/LinkerEdit/settings.json. Kept apart from
// linker-edit.config.json, which the user writes by hand and Linker-Edit only reads.
import * as fs from "node:fs";
import * as path from "node:path";
import { AUTO_SETTLE_DAYS, COMPUTER_ROLES, type ApprovalMode, type ComputerRole, type FollowUp, type ModelChoice, type Provider } from "../shared/protocol.ts";
import { isProvider, modelChoice } from "./providers/agents.ts";

export interface Settings {
  approvalMode?: ApprovalMode;
  /** What a message sent while the agent works does. Missing steers, as in T3 Code. */
  followUp?: FollowUp;
  /** What this computer is for. Missing is an edit computer, for video and graphics. */
  roles?: ComputerRole[];
  /** The agent new threads start with: the one picked last. */
  defaultProvider?: Provider;
  /** Quiet threads settle by themselves after this many days; null never. Missing is AUTO_SETTLE_DAYS.default. */
  autoSettleAfterDays?: number | null;
  /**
   * An agent missing here is on; its new threads start with its model and effort, or its default ones. hiddenModels are
   * left out of the composer's menu; favoriteModels are listed at its top, in the order they were starred.
   */
  agents?: Partial<Record<Provider, { enabled?: boolean; hiddenModels?: string[]; favoriteModels?: string[] } & ModelChoice>>;
  /** This computer in the Resolve locks of projects on Google Drive; made the first time it's needed. */
  computerId?: string;
}

export const isAutoSettleDays = (days: unknown): days is number =>
  typeof days === "number" && Number.isInteger(days) && days >= AUTO_SETTLE_DAYS.min && days <= AUTO_SETTLE_DAYS.max;

/** Each known role once, in COMPUTER_ROLES order; null for anything else, an empty list included. */
export function parseRoles(value: unknown): ComputerRole[] | null {
  if (!Array.isArray(value) || value.length === 0 || !value.every((role) => (COMPUTER_ROLES as readonly unknown[]).includes(role))) return null;
  return COMPUTER_ROLES.filter((role) => value.includes(role));
}

export interface SettingsStore {
  load(): Settings;
  save(changes: Settings): void;
}

const APPROVAL_MODES = new Set<unknown>(["ask", "auto"]);
export const isFollowUp = (value: unknown): value is FollowUp => value === "steer" || value === "queue";

const modelIds = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.trim() !== "") : []);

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
    if (isFollowUp(values.followUp)) settings.followUp = values.followUp;
    // Before roles, "resolveHere": false said Resolve won't be on this computer: one that drives others, with GIMP.
    const roles = parseRoles(values.roles) ?? (values.resolveHere === false ? (["manager", "graphics"] as ComputerRole[]) : null);
    if (roles) settings.roles = roles;
    if (isProvider(values.defaultProvider)) settings.defaultProvider = values.defaultProvider;
    if (values.autoSettleAfterDays === null || isAutoSettleDays(values.autoSettleAfterDays)) settings.autoSettleAfterDays = values.autoSettleAfterDays;
    const agents: Settings["agents"] = {};
    for (const [provider, value] of Object.entries(values.agents && typeof values.agents === "object" ? values.agents : {})) {
      if (!isProvider(provider) || !value || typeof value !== "object") continue;
      const { enabled, model, effort, hiddenModels, favoriteModels } = value as Record<string, unknown>;
      const hidden = modelIds(hiddenModels);
      const favorites = modelIds(favoriteModels);
      // Each field on its own: a broken effort doesn't lose the model.
      const agent = {
        ...(typeof enabled === "boolean" ? { enabled } : {}),
        ...modelChoice({ model }),
        ...modelChoice({ effort }),
        ...(hidden.length ? { hiddenModels: hidden } : {}),
        ...(favorites.length ? { favoriteModels: favorites } : {}),
      };
      if (Object.keys(agent).length > 0) agents[provider] = agent;
    }
    if (Object.keys(agents).length > 0) settings.agents = agents;
    if (typeof values.computerId === "string" && values.computerId) settings.computerId = values.computerId;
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
