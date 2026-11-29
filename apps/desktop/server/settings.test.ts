import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { fileSettings } from "./settings.ts";

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-settings-")), "settings.json");

describe("settings", () => {
  it("keeps the approval mode across restarts", () => {
    const file = tempFile();
    expect(fileSettings(file).load()).toEqual({});
    fileSettings(file).save({ approvalMode: "ask" });
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask" });
  });

  it("keeps whether this computer has Resolve, which agents are on and what their new threads run, next to the approval mode", () => {
    const file = tempFile();
    const agents = {
      claude: { enabled: true, model: "claude-fable-5-2", effort: "max", hiddenModels: ["claude-opus-4-6"] },
      codex: { enabled: false },
      antigravity: { enabled: true, effort: "low" },
    };
    fileSettings(file).save({ approvalMode: "ask" });
    fileSettings(file).save({ resolveHere: false });
    fileSettings(file).save({ defaultProvider: "antigravity", agents });
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", resolveHere: false, defaultProvider: "antigravity", agents });
  });

  it("ignores a broken file and values it doesn't know", () => {
    const file = tempFile();
    const errors: unknown[] = [];
    fs.writeFileSync(file, "{ not json");
    expect(fileSettings(file, (error) => errors.push(error)).load()).toEqual({});
    expect(errors).toHaveLength(1);
    fs.writeFileSync(
      file,
      JSON.stringify({ approvalMode: "yes", resolveHere: "no", autoSettleAfterDays: 0.5, defaultProvider: "gemini", agents: { codex: { enabled: "no" }, gemini: { enabled: false } } }),
    );
    expect(fileSettings(file).load()).toEqual({});
    fs.writeFileSync(
      file,
      JSON.stringify({
        agents: {
          codex: { enabled: false, model: 5, effort: "high", hiddenModels: ["gpt-5.6-terra", 5, " ", null] },
          claude: null,
          antigravity: { model: " ", hiddenModels: "gemini-4-neon" },
        },
      }),
    );
    expect(fileSettings(file).load()).toEqual({ agents: { codex: { enabled: false, effort: "high", hiddenModels: ["gpt-5.6-terra"] } } });
    fs.writeFileSync(file, JSON.stringify({ autoSettleAfterDays: null }));
    expect(fileSettings(file).load()).toEqual({ autoSettleAfterDays: null });
  });
});
