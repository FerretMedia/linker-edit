import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { fileSettings } from "./settings.ts";

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-settings-")), "settings.json");

describe("settings", () => {
  it("keeps the approval mode and what a message sent while the agent works does across restarts", () => {
    const file = tempFile();
    expect(fileSettings(file).load()).toEqual({});
    fileSettings(file).save({ approvalMode: "ask" });
    fileSettings(file).save({ followUp: "queue" });
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", followUp: "queue" });
  });

  it("keeps what this computer is for, which agents are on and what their new threads run, next to the approval mode, and reads the old Resolve switch as roles", () => {
    const file = tempFile();
    const agents = {
      claude: { enabled: true, model: "claude-fable-5-2", effort: "max", hiddenModels: ["claude-opus-4-6"], favoriteModels: ["claude-fable-5-2", "claude-opus-5-5"] },
      codex: { enabled: false },
      antigravity: { enabled: true, effort: "low" },
    };
    fileSettings(file).save({ approvalMode: "ask" });
    fileSettings(file).save({ roles: ["manager"] });
    fileSettings(file).save({ defaultProvider: "antigravity", agents });
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", roles: ["manager"], defaultProvider: "antigravity", agents });

    // "Resolve won't be on this computer" was a computer that drives others and still makes graphics; with Resolve, the default.
    fs.writeFileSync(file, JSON.stringify({ approvalMode: "ask", resolveHere: false }));
    expect(fileSettings(file).load()).toEqual({ approvalMode: "ask", roles: ["manager", "graphics"] });
    fileSettings(file).save({ approvalMode: "auto" });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ approvalMode: "auto", roles: ["manager", "graphics"] });
    fs.writeFileSync(file, JSON.stringify({ resolveHere: true }));
    expect(fileSettings(file).load()).toEqual({});
  });

  it("ignores a broken file and values it doesn't know", () => {
    const file = tempFile();
    const errors: unknown[] = [];
    fs.writeFileSync(file, "{ not json");
    expect(fileSettings(file, (error) => errors.push(error)).load()).toEqual({});
    expect(errors).toHaveLength(1);
    fs.writeFileSync(
      file,
      JSON.stringify({
        approvalMode: "yes",
        followUp: "interrupt",
        roles: ["video", "colorist"],
        autoSettleAfterDays: 0.5,
        defaultProvider: "gemini",
        agents: { codex: { enabled: "no" }, gemini: { enabled: false } },
      }),
    );
    expect(fileSettings(file).load()).toEqual({});
    fs.writeFileSync(file, JSON.stringify({ roles: [] }));
    expect(fileSettings(file).load()).toEqual({});
    fs.writeFileSync(file, JSON.stringify({ roles: ["video", "manager", "video"] }));
    expect(fileSettings(file).load()).toEqual({ roles: ["manager", "video"] });
    fs.writeFileSync(
      file,
      JSON.stringify({
        agents: {
          codex: { enabled: false, model: 5, effort: "high", hiddenModels: ["gpt-5.6-terra", 5, " ", null], favoriteModels: [null, "gpt-6-luna", ""] },
          claude: null,
          antigravity: { model: " ", hiddenModels: "gemini-4-neon", favoriteModels: [] },
        },
      }),
    );
    expect(fileSettings(file).load()).toEqual({
      agents: { codex: { enabled: false, effort: "high", hiddenModels: ["gpt-5.6-terra"], favoriteModels: ["gpt-6-luna"] } },
    });
    fs.writeFileSync(file, JSON.stringify({ autoSettleAfterDays: null }));
    expect(fileSettings(file).load()).toEqual({ autoSettleAfterDays: null });
  });
});
