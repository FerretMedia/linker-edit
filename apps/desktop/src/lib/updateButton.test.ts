import { describe, expect, it } from "vitest";
import type { AppUpdate } from "#shared/protocol.ts";
import {
  DOWNLOAD_PROGRESS_CIRCUMFERENCE,
  describeUpdateButton,
  downloadProgressOffset,
  shouldContinueCheckAnimation,
  type UpdateButtonInput,
} from "./updateButton.ts";

const NOTES = ["Faster renders", "Undo for deletes"];

function update(fields: Partial<AppUpdate> = {}): AppUpdate {
  return {
    status: "idle",
    channel: "stable",
    currentVersion: "2026.1101.900",
    availableVersion: null,
    downloadedVersion: null,
    percent: null,
    notes: [],
    checkedAt: null,
    error: null,
    downloadUrl: null,
    notApplied: null,
    waiting: false,
    ...fields,
  };
}

function button(appUpdate: AppUpdate | null, fields: Partial<UpdateButtonInput> = {}) {
  return describeUpdateButton({
    appUpdate,
    npmUpdate: null,
    computer: "Edit PC",
    remotePage: false,
    showManualCheckResult: false,
    canHover: true,
    isAnimationLatched: false,
    prefersReducedMotion: false,
    ...fields,
  });
}

describe("describeUpdateButton", () => {
  it("shows nothing outside the desktop app until npm has a newer release of its channel, which it says how to run", () => {
    expect(button(null)).toBeNull();
    const stable = button(null, { npmUpdate: "0.9.0" });
    expect(stable).toMatchObject({ icon: "available", surface: "elevated", action: { kind: "popover" }, label: "Linker-Edit 0.9.0 is out" });
    expect(stable?.popover).toMatchObject({ command: "npx linker-edit@latest", link: { href: "https://github.com/FerretMedia/linker-edit/releases/latest" } });
    const nightly = button(null, { npmUpdate: "0.9.0-nightly.20261212.1430" });
    expect(nightly).toMatchObject({ label: "Linker-Edit Nightly 2026.12.12 is out" });
    expect(nightly?.popover).toMatchObject({ command: "npx linker-edit@nightly", link: { href: "https://github.com/FerretMedia/linker-edit/releases" } });
  });

  it("checks when idle, and spins while a check runs", () => {
    expect(button(update())).toMatchObject({ icon: "idle", surface: "ghost", disabled: false, action: { kind: "check" }, popover: null });
    expect(button(update({ status: "checking" }))).toMatchObject({ icon: "checking", disabled: true, action: { kind: "none" }, popover: null });
  });

  it("keeps spinning to the end of the turn after a check finds a release, unless motion is reduced", () => {
    const found = update({ status: "available", availableVersion: "2026.1205.1430" });
    expect(button(found, { isAnimationLatched: true })?.icon).toBe("checking");
    expect(button(found, { isAnimationLatched: true, prefersReducedMotion: true })?.icon).toBe("downloading");
  });

  it("says a check the user asked for found nothing new, and only then", () => {
    const upToDate = update({ status: "up-to-date" });
    expect(button(upToDate)).toMatchObject({ label: "Check for updates", autoOpen: false, popover: null });
    expect(button(upToDate, { showManualCheckResult: true })).toMatchObject({
      label: "Linker-Edit is up to date",
      autoOpen: true,
      action: { kind: "check" },
      popover: { detail: "2026.11.01 is the newest." },
    });
  });

  it("shows a failed check's error with a way to try again, opening by itself only when asked", () => {
    const failed = update({ status: "error", error: "Offline" });
    expect(button(failed)).toMatchObject({ icon: "idle", autoOpen: false, popover: { detail: "Offline", detailTone: "error", action: { kind: "check" } } });
    expect(button(failed, { showManualCheckResult: true })?.autoOpen).toBe(true);
  });

  it("links to the download when the app can't install the update by itself", () => {
    const url = "https://github.com/FerretMedia/linker-edit/releases/tag/2026.12.05";
    const model = button(update({ status: "available", availableVersion: "2026.1205.1430", downloadUrl: url, notes: NOTES }));
    expect(model).toMatchObject({ icon: "available", action: { kind: "open_url", url }, popover: { notes: NOTES, link: { href: url } } });
  });

  it("shows the download's progress, and its release notes when there are some", () => {
    const model = button(update({ status: "downloading", availableVersion: "2026.1205.1430", percent: 42, notes: NOTES }));
    expect(model).toMatchObject({ icon: "downloading", disabled: true, percent: 42, label: "Downloading Linker-Edit 2026.12.05 (42%)" });
    expect(model?.popover?.notes).toEqual(NOTES);
    expect(button(update({ status: "available", availableVersion: "2026.1205.1430" }))).toMatchObject({ icon: "downloading", popover: null });
  });

  it.each([
    ["a stopped download", update({ status: "available", availableVersion: "2026.1205.1430", error: "Connection reset" })],
    ["a failed check after one found a release", update({ status: "error", availableVersion: "2026.1205.1430", error: "Connection reset" })],
  ])("retries %s", (_, state) => {
    expect(button(state)).toMatchObject({ icon: "available", ring: "error", action: { kind: "check" }, popover: { detail: "Connection reset" } });
  });

  it("restarts into a downloaded update, naming the other computer from its page, and from a tap only through its popover", () => {
    const ready = update({ status: "downloaded", availableVersion: "2026.1205.1430", downloadedVersion: "2026.1205.1430", notes: NOTES });
    expect(button(ready)).toMatchObject({
      icon: "downloaded",
      ring: "none",
      action: { kind: "install" },
      popover: { notes: NOTES, action: { label: "Restart to update", kind: "install" } },
    });
    expect(button(ready, { remotePage: true })?.popover?.action?.label).toBe("Restart Edit PC to update");
    expect(button(ready, { canHover: false })).toMatchObject({ action: { kind: "popover" }, popover: { action: { kind: "install" } } });
  });

  it("offers to try again, and the download by hand, after an install came back on the old version", () => {
    const model = button(update({ status: "downloaded", downloadedVersion: "2026.1205.1430", notApplied: "2026.1205.1430" }));
    expect(model).toMatchObject({
      ring: "error",
      action: { kind: "install" },
      popover: { title: "Linker-Edit 2026.12.05 didn't install", action: { label: "Try again" }, link: { label: "Download it", href: "https://github.com/FerretMedia/linker-edit/releases/latest" } },
    });
  });

  it("cancels an update waiting for Resolve, from a tap only through its popover", () => {
    const waiting = update({ status: "downloaded", downloadedVersion: "2026.1205.1430", waiting: true });
    expect(button(waiting)).toMatchObject({ icon: "downloaded", ring: "warning", action: { kind: "cancel" }, popover: { action: { kind: "cancel" } } });
    expect(button(waiting, { canHover: false })).toMatchObject({ action: { kind: "popover" }, popover: { action: { kind: "cancel" } } });
  });
});

describe("download progress ring", () => {
  it.each([
    [null, DOWNLOAD_PROGRESS_CIRCUMFERENCE],
    [Number.NaN, DOWNLOAD_PROGRESS_CIRCUMFERENCE],
    [-5, DOWNLOAD_PROGRESS_CIRCUMFERENCE],
    [50, DOWNLOAD_PROGRESS_CIRCUMFERENCE / 2],
    [100, 0],
    [140, 0],
  ])("leaves %s%% unfilled as an offset of %d", (percent, offset) => {
    expect(downloadProgressOffset(percent)).toBeCloseTo(offset);
  });
});

describe("check spin latch", () => {
  it("lets go at the end of a turn once the check is over", () => {
    expect(shouldContinueCheckAnimation({ isChecking: true, prefersReducedMotion: false })).toBe(true);
    expect(shouldContinueCheckAnimation({ isChecking: false, prefersReducedMotion: false })).toBe(false);
    expect(shouldContinueCheckAnimation({ isChecking: true, prefersReducedMotion: true })).toBe(false);
  });
});
