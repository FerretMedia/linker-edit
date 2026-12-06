import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { Codex } from "@openai/codex-sdk";
import { afterEach, expect, it, vi } from "vitest";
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
