import { describe, expect, it } from "vitest";
import type { AgentInstall, AgentStatus } from "#shared/protocol.ts";
import { agentInstallProgress, agentStatusLine, agentUpdateVersion, resolveStatusLine, sectionFromHash, settingsHash } from "./settings.ts";

describe("settings address", () => {
  it.each([
    ["", null],
    ["#", null],
    ["#settings", "general"],
    ["#settings/remote", "remote"],
    ["#settings/nonsense", "general"],
    ["#settingsx", null],
  ])("reads %j as %j", (hash, section) => {
    expect(sectionFromHash(hash)).toBe(section);
  });

  it("goes back and forth", () => {
    expect(sectionFromHash(settingsHash("transcription"))).toBe("transcription");
  });
});

describe("resolveStatusLine", () => {
  it("names the version without its build number", () => {
    const line = resolveStatusLine({
      state: "connected",
      product: "DaVinci Resolve Studio",
      version: "21.1.2.5",
      project: "Promo",
      projectId: null,
      database: null,
      timeline: "Cut 1",
    });
    expect(line).toEqual({ tone: "bg-success", title: "DaVinci Resolve Studio 21.1.2", detail: "Promo · Cut 1" });
  });
});

describe("agent install helpers", () => {
  const baseInstall: AgentInstall = {
    phase: "idle",
    percent: null,
    installedVersion: null,
    availableVersion: null,
    canInstall: true,
    canRemove: false,
  };
  const agent = (install: AgentInstall): AgentStatus => ({
    provider: "antigravity",
    state: "not_installed",
    bundled: false,
    version: null,
    account: null,
    signIn: "agy acp --login",
    checkedAt: null,
    install,
  });

  it("prioritizes active install progress over agent state and formats byte progress", () => {
    const downloading: AgentInstall = { ...baseInstall, phase: "downloading", percent: 42, downloadedBytes: 18_400_000, totalBytes: 44_000_000 };
    expect(agentStatusLine(agent(downloading))).toEqual({ tone: "bg-warning", title: "Downloading · 42%" });
    expect(agentInstallProgress(downloading)).toBe("Downloading · 42% (18.4 MB of 44.0 MB)");
    expect(agentStatusLine(agent({ ...baseInstall, phase: "downloading", percent: null })).title).toBe("Downloading…");
    expect(agentInstallProgress({ ...baseInstall, phase: "downloading", percent: null, downloadedBytes: 12_500_000, totalBytes: null })).toBe("Downloading… (12.5 MB)");
  });

  it("offers updates only when availableVersion is strictly newer than installedVersion", () => {
    expect(agentUpdateVersion({ ...baseInstall, installedVersion: "1.5.20", availableVersion: "1.5.21" })).toBe("1.5.21");
    expect(agentUpdateVersion({ ...baseInstall, installedVersion: "1.5.20", availableVersion: "1.5.20" })).toBeNull();
    expect(agentUpdateVersion({ ...baseInstall, installedVersion: "1.5.21", availableVersion: "1.5.20" })).toBeNull();
    expect(agentUpdateVersion({ ...baseInstall, installedVersion: null, availableVersion: "1.5.21" })).toBeNull();
  });
});
