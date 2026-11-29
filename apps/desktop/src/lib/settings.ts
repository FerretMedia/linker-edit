import type { AgentInstall, AgentStatus, FigmaLink, FigmaStatus, GimpStatus, ResolveStatus } from "#shared/protocol.ts";
import { compareSemver } from "#shared/semver.ts";

/** The sections of Settings; one with a role shows only on a computer for it. */
export const SETTINGS_SECTIONS = [
  { id: "general", label: "General" },
  { id: "agents", label: "Agents" },
  { id: "skills", label: "Skills" },
  { id: "resolve", label: "Resolve", role: "video" },
  { id: "figma", label: "Figma", role: "graphics" },
  { id: "transcription", label: "Transcription", role: "video" },
  { id: "remote", label: "Remote access" },
  { id: "storage", label: "Computers and storage" },
  { id: "account", label: "Accounts" },
  { id: "about", label: "About & updates" },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

/** The settings page lives in the address's hash, so a reload or the back button keeps it: "#settings/remote". */
export function sectionFromHash(hash: string): SettingsSection | null {
  const match = /^#settings(?:\/([\w-]+))?$/.exec(hash);
  if (!match) return null;
  return SETTINGS_SECTIONS.find((section) => section.id === match[1])?.id ?? "general";
}

export const settingsHash = (section: SettingsSection) => `#settings/${section}`;

/** Resolve's state in one line, as the sidebar and the settings page show it. */
export function resolveStatusLine(resolve: ResolveStatus): { tone: string; title: string; detail: string } {
  switch (resolve.state) {
    case "checking":
      return { tone: "bg-warning", title: "Checking Resolve…", detail: "" };
    case "connected":
      return {
        tone: "bg-success",
        title: `${resolve.product} ${resolve.version.split(".").slice(0, 3).join(".")}`,
        detail: resolve.project ? `${resolve.project}${resolve.timeline ? ` · ${resolve.timeline}` : ""}` : "No project open",
      };
    case "not_running":
      return { tone: "bg-muted-foreground", title: "Resolve is not running", detail: "Agents start it when they need it. Or start it yourself, then refresh." };
    case "blocked":
      return { tone: "bg-warning", title: "Resolve needs attention", detail: resolve.hint };
    case "unreachable":
      return { tone: "bg-destructive", title: "Resolve not reachable", detail: resolve.hint };
    case "setup_needed":
      return { tone: "bg-destructive", title: "Setup needed", detail: resolve.hint };
  }
}

/** GIMP's state in one line, as the sidebar shows it in a graphic project. */
export function gimpStatusLine(gimp: GimpStatus): { tone: string; title: string; detail: string } {
  switch (gimp.state) {
    case "checking":
      return { tone: "bg-warning", title: "Looking for GIMP…", detail: "" };
    case "found":
      return { tone: "bg-success", title: `GIMP ${gimp.version}`, detail: "Graphic tools ready" };
    case "not_installed":
      return {
        tone: "bg-destructive",
        title: gimp.tooOld ? "GIMP too old" : "GIMP missing",
        detail: `Graphic projects need GIMP 3.2 or newer${gimp.tooOld ? `, not ${gimp.tooOld}` : ""}.`,
      };
  }
}

/** Megabytes to one decimal place (decimal MB), matching download sizes shown in Settings. */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The newer release a managed install can update to, or null when up to date or unknown. */
export function agentUpdateVersion(install?: AgentInstall): string | null {
  if (!install?.installedVersion || !install.availableVersion) return null;
  return compareSemver(install.availableVersion, install.installedVersion) > 0 ? install.availableVersion : null;
}

/** Progress line for an active managed agent install. */
export function agentInstallProgress(install: AgentInstall): string {
  if (install.phase === "downloading") {
    const bytes =
      install.downloadedBytes !== undefined && install.totalBytes != null
        ? ` (${formatMegabytes(install.downloadedBytes)} of ${formatMegabytes(install.totalBytes)})`
        : install.downloadedBytes !== undefined && install.downloadedBytes > 0
          ? ` (${formatMegabytes(install.downloadedBytes)})`
          : "";
    return install.percent !== null ? `Downloading · ${install.percent}%${bytes}` : `Downloading…${bytes}`;
  }
  if (install.phase === "extracting") return "Extracting…";
  if (install.phase === "verifying") return "Checking download…";
  return "";
}

/** An agent's state in a few words, as T3 Code's provider status puts it, for its settings and the composer's picker. */
export function agentStatusLine(agent: AgentStatus): { tone: string; title: string } {
  if (agent.install?.phase === "downloading") {
    return {
      tone: "bg-warning",
      title: agent.install.percent !== null ? `Downloading · ${agent.install.percent}%` : "Downloading…",
    };
  }
  if (agent.install?.phase === "extracting") return { tone: "bg-warning", title: "Extracting…" };
  if (agent.install?.phase === "verifying") return { tone: "bg-warning", title: "Checking download…" };
  switch (agent.state) {
    case "disabled":
      return { tone: "bg-muted-foreground", title: "Disabled" };
    case "not_installed":
      return { tone: "bg-muted-foreground", title: "Not installed" };
    case "checking":
      return { tone: "bg-warning", title: "Checking…" };
    case "error":
      return { tone: "bg-destructive", title: "Couldn't start" };
    case "signed_out":
      return { tone: "bg-destructive", title: "Signed out" };
    case "ready":
      if (!agent.account) return { tone: "bg-success", title: "Ready" };
      return { tone: "bg-success", title: agent.account.plan ? `Signed in · ${agent.account.plan}` : "Signed in" };
  }
}

/** Linker-Edit's plugin for a graphic design project's file, in one line, as the sidebar shows it. */
export function figmaStatusLine(figma: FigmaStatus, file: FigmaLink | null): { tone: string; title: string; detail: string } {
  if (figma.state === "connected" && file && figma.files.some((connected) => connected.file === file.file)) {
    return { tone: "bg-success", title: `Figma · ${file.name}`, detail: "Graphic tools ready" };
  }
  if (file) return { tone: "bg-muted-foreground", title: `${file.name} isn't connected`, detail: "Run the plugin in it again" };
  if (figma.state === "no_plugin") return { tone: "bg-muted-foreground", title: "Figma plugin not running", detail: "Run it in this project's file" };
  return { tone: "bg-warning", title: "No Figma file yet", detail: "Run the plugin in this project's file" };
}
