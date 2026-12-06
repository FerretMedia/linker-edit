import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { Codex } from "@openai/codex-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { codexExecutable, withCodexAppServer } from "./providers/cli.ts";
import { hideChildWindows } from "./windowsHide.ts";

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

it("starts Codex without a window of its own", async () => {
  const spawn = vi.spyOn(childProcess, "spawn");
  syncBuiltinESMExports();
  hideChildWindows();
  // Node can't run Codex's arguments, so the turn fails once the program has started.
  await expect(new Codex({ codexPathOverride: process.execPath }).startThread().run("hi")).rejects.toThrow();
  expect(spawn).toHaveBeenCalledWith(process.execPath, expect.any(Array), expect.objectContaining({ windowsHide: true }));
});

it("asks Codex about itself without a launcher that opens a window", async () => {
  const spawn = vi.spyOn(childProcess, "spawn");
  syncBuiltinESMExports();
  await withCodexAppServer("test", async () => null);
  // The npm launcher would start codex.exe itself, and nothing hides that window.
  expect(spawn).toHaveBeenCalledWith(codexExecutable(), ["app-server"], expect.objectContaining({ windowsHide: true }));
});
