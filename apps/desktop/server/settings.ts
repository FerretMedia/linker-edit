// The user's choices that outlive a restart, in ~/LinkerEdit/settings.json. Kept apart from
// linker-edit.config.json, which the user writes by hand and Linker-Edit only reads.
import * as fs from "node:fs";
import * as path from "node:path";
import { AUTO_SETTLE_DAYS, type ApprovalMode, type Provider } from "../shared/protocol.ts";
import { isProvider } from "./providers/agents.ts";

export interface Settings {
  approvalMode?: ApprovalMode;
  /** False on a computer the user said has no Resolve, such as a laptop that only drives an edit rig. */
  resolveHere?: boolean;
  /** The agent new threads start with: the one picked last. */
  defaultProvider?: Provider;
  /** Quiet threads settle by themselves after this many days; null never. Missing is AUTO_SETTLE_DAYS.default. */
  autoSettleAfterDays?: number | null;
  /** An agent missing here is on. */
  agents?: Partial<Record<Provider, { enabled?: boolean }>>;
}

export const isAutoSettleDays = (days: unknown): days is number =>
  typeof days === "number" && Number.isInteger(days) && days >= AUTO_SETTLE_DAYS.min && days <= AUTO_SETTLE_DAYS.max;

export interface SettingsStore {
  load(): Settings;
  save(changes: Settings): void;
}

const APPROVAL_MODES = new Set<unknown>(["ask", "auto"]);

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
    if (isProvider(values.defaultProvider)) settings.defaultProvider = values.defaultProvider;
    if (values.autoSettleAfterDays === null || isAutoSettleDays(values.autoSettleAfterDays)) settings.autoSettleAfterDays = values.autoSettleAfterDays;
    const agents: Settings["agents"] = {};
    for (const [provider, value] of Object.entries(values.agents && typeof values.agents === "object" ? values.agents : {})) {
      const enabled = (value as { enabled?: unknown } | null)?.enabled;
      if (isProvider(provider) && typeof enabled === "boolean") agents[provider] = { enabled };
    }
    if (Object.keys(agents).length > 0) settings.agents = agents;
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
