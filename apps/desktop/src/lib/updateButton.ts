// The sidebar's update button, T3 Code's (MIT, see NOTICE): what it shows and does for each state of the desktop
// app's updates (AppMeta.appUpdate), or for a newer npm release when Linker-Edit runs with `npx`.
import type { AppUpdate } from "#shared/protocol.ts";
import { npmTag, releaseName, releasesUrl } from "#shared/release-name.ts";

export const DOWNLOAD_PROGRESS_RADIUS = 14;
export const DOWNLOAD_PROGRESS_CIRCUMFERENCE = 2 * Math.PI * DOWNLOAD_PROGRESS_RADIUS;

export function downloadProgressOffset(percent: number | null): number {
  const done = percent !== null && Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return DOWNLOAD_PROGRESS_CIRCUMFERENCE * (1 - done / 100);
}

interface SpinState {
  isAnimationLatched: boolean;
  isChecking: boolean;
  prefersReducedMotion: boolean;
}

function shouldShowCheckIcon({ isAnimationLatched, isChecking, prefersReducedMotion }: SpinState): boolean {
  return isChecking || (isAnimationLatched && !prefersReducedMotion);
}

export function shouldContinueCheckAnimation({ isChecking, prefersReducedMotion }: Omit<SpinState, "isAnimationLatched">): boolean {
  return isChecking && !prefersReducedMotion;
}

type UpdateButtonAction =
  | { kind: "check" }
  | { kind: "install" }
  | { kind: "cancel" }
  | { kind: "open_url"; url: string }
  | { kind: "popover" }
  | { kind: "none" };

interface UpdateButtonPopover {
  title: string;
  subtitle?: string;
  detail?: string;
  detailTone?: "muted" | "error";
  command?: string;
  notes: string[];
  link?: { label: string; href: string };
  action?: { label: string; kind: "check" | "install" | "cancel" };
}

export interface UpdateButtonModel {
  icon: "idle" | "checking" | "available" | "downloading" | "downloaded";
  surface: "ghost" | "elevated";
  ring: "none" | "warning" | "error";
  disabled: boolean;
  action: UpdateButtonAction;
  percent: number | null;
  label: string;
  autoOpen: boolean;
  popover: UpdateButtonPopover | null;
}

export interface UpdateButtonInput extends Omit<SpinState, "isChecking"> {
  appUpdate: AppUpdate | null;
  npmUpdate: string | null;
  computer: string;
  remotePage: boolean;
  showManualCheckResult: boolean;
  // False for a finger or pen: nobody saw the hover popover, so a tap opens it and only its button restarts or cancels.
  canHover: boolean;
}

const base = { ring: "none", disabled: false, percent: null, autoOpen: false, popover: null } as const;

export function describeUpdateButton(input: UpdateButtonInput): UpdateButtonModel | null {
  const { appUpdate: update, npmUpdate, showManualCheckResult } = input;
  if (!update) {
    if (npmUpdate === null) return null;
    const title = `Linker-Edit ${releaseName(npmUpdate)} is out`;
    return {
      ...base,
      icon: "available",
      surface: "elevated",
      action: { kind: "popover" },
      label: title,
      popover: { title, detail: "Stop this one, then run", command: `npx linker-edit@${npmTag(npmUpdate)}`, notes: [], link: { label: "View releases", href: releasesUrl(npmUpdate) } },
    };
  }

  const idle = { ...base, icon: "idle", surface: "ghost", action: { kind: "check" }, label: "Check for updates" } as const;
  const version = releaseName(update.downloadedVersion ?? update.availableVersion ?? "");
  if (shouldShowCheckIcon({ ...input, isChecking: update.status === "checking" })) {
    return { ...base, icon: "checking", surface: "ghost", disabled: true, action: { kind: "none" }, label: "Checking for updates…" };
  }

  switch (update.status) {
    case "idle":
      return idle;
    case "up-to-date":
      return showManualCheckResult
        ? {
            ...idle,
            label: "Linker-Edit is up to date",
            autoOpen: true,
            popover: { title: "Linker-Edit is up to date", detail: `${releaseName(update.currentVersion)} is the newest.`, notes: [] },
          }
        : idle;
    case "error":
      if (update.availableVersion) return downloadStopped(update, version);
      return {
        ...idle,
        autoOpen: showManualCheckResult,
        popover: {
          title: "Check for updates",
          detail: update.error ?? "Couldn't look for updates.",
          detailTone: "error",
          notes: [],
          action: { label: "Try again", kind: "check" },
        },
      };
    case "available":
      if (update.downloadUrl) {
        return {
          ...base,
          icon: "available",
          surface: "elevated",
          action: { kind: "open_url", url: update.downloadUrl },
          label: `Linker-Edit ${version} is out. Click to download.`,
          popover: { title: "Update ready to download", subtitle: version, notes: update.notes, link: { label: "Download it", href: update.downloadUrl } },
        };
      }
      if (update.error) return downloadStopped(update, version);
      return downloading(update, version);
    case "downloading":
      return downloading(update, version);
    case "downloaded":
      return update.waiting ? waiting(version, input) : downloaded(update, version, input);
    case "checking":
      return { ...base, icon: "checking", surface: "ghost", disabled: true, action: { kind: "none" }, label: "Checking for updates…" };
  }
}

function downloadStopped(update: AppUpdate, version: string): UpdateButtonModel {
  return {
    ...base,
    icon: "available",
    surface: "elevated",
    ring: "error",
    action: { kind: "check" },
    label: `Download stopped for ${version}. Click to retry.`,
    popover: {
      title: "Download stopped",
      subtitle: version,
      detail: update.error ?? "Couldn't finish downloading the update.",
      detailTone: "error",
      notes: update.notes,
      action: { label: "Try again", kind: "check" },
    },
  };
}

function downloading(update: AppUpdate, version: string): UpdateButtonModel {
  const label = update.percent !== null ? `Downloading Linker-Edit ${version} (${update.percent}%)` : `Downloading Linker-Edit ${version}…`;
  return {
    ...base,
    icon: "downloading",
    surface: "elevated",
    disabled: true,
    action: { kind: "none" },
    percent: update.percent,
    label,
    popover: update.notes.length > 0 ? { title: label, subtitle: version, notes: update.notes } : null,
  };
}

function waiting(version: string, { canHover }: UpdateButtonInput): UpdateButtonModel {
  return {
    ...base,
    icon: "downloaded",
    surface: "elevated",
    ring: "warning",
    action: canHover ? { kind: "cancel" } : { kind: "popover" },
    label: "Updating when Resolve is free. Click to cancel.",
    popover: {
      title: "Updating when Resolve is free",
      subtitle: version,
      detail: `Linker-Edit restarts into ${version} once the running turn, render or open is done.`,
      notes: [],
      action: { label: "Not now", kind: "cancel" },
    },
  };
}

function downloaded(update: AppUpdate, version: string, { computer, remotePage, canHover }: UpdateButtonInput): UpdateButtonModel {
  const failedBefore = update.notApplied !== null && update.notApplied === update.downloadedVersion;
  const restartLabel = remotePage ? `Restart ${computer} to update` : "Restart to update";
  const retry = failedBefore || update.error !== null;
  const label = failedBefore
    ? `Linker-Edit ${version} didn't install. Click to try again.`
    : update.error
      ? `Couldn't install Linker-Edit ${version}. Click to try again.`
      : `Linker-Edit ${version} is ready. ${restartLabel}.`;
  const detail = update.error
    ? { detail: update.error, detailTone: "error" as const }
    : failedBefore
      ? { detail: `The last restart came back on ${releaseName(update.currentVersion)}.` }
      : {};
  return {
    ...base,
    icon: "downloaded",
    surface: "elevated",
    ring: retry ? "error" : "none",
    action: canHover ? { kind: "install" } : { kind: "popover" },
    label,
    popover: {
      title: failedBefore ? `Linker-Edit ${version} didn't install` : "Update ready to install",
      subtitle: version,
      ...detail,
      notes: update.notes,
      action: { label: retry ? "Try again" : restartLabel, kind: "install" },
      link: { label: failedBefore ? "Download it" : "View releases", href: releasesUrl(update.currentVersion) },
    },
  };
}
