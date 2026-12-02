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

  it("keeps whether this computer has Resolve, next to the approval mode", () => {
    const file = tempFile();
    fileSettings(file).save({ approvalMode: "ask" });
    fileSettings(file).save({ resolveHere: false });
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", resolveHere: false });
  });

  it("keeps the default agent and the starred models", () => {
    const file = tempFile();
    fileSettings(file).save({ defaultAgent: { provider: "codex", model: "gpt-5.6-terra", effort: "high" } });
    fileSettings(file).save({ favoriteModels: ["claude:opus", "codex:gpt-6-luna"] });
    expect(fileSettings(file).load()).toEqual({
      defaultAgent: { provider: "codex", model: "gpt-5.6-terra", effort: "high" },
      favoriteModels: ["claude:opus", "codex:gpt-6-luna"],
    });
  });

  it("reads the agent picked before models could be, and writes it the new way", () => {
    const file = tempFile();
    fs.writeFileSync(file, JSON.stringify({ approvalMode: "ask", defaultProvider: "codex" }));
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", defaultAgent: { provider: "codex", model: null, effort: null } });
    fileSettings(file).save({ resolveHere: false });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      approvalMode: "ask",
      defaultAgent: { provider: "codex", model: null, effort: null },
      resolveHere: false,
    });
  });

  it("ignores a broken file and values it doesn't know", () => {
    const file = tempFile();
    const errors: unknown[] = [];
    fs.writeFileSync(file, "{ not json");
    expect(fileSettings(file, (error) => errors.push(error)).load()).toEqual({});
    expect(errors).toHaveLength(1);
    fs.writeFileSync(
      file,
      JSON.stringify({ approvalMode: "yes", resolveHere: "no", defaultProvider: "gemini", defaultAgent: { provider: "claude", model: 5 }, favoriteModels: "opus" }),
    );
    expect(fileSettings(file).load()).toEqual({});
  });
});
