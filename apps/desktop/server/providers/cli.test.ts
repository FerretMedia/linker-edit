import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { withCodexAppServer } from "./cli.ts";

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

it("rejects when Codex ends at once, and leaves the server up", async () => {
  const { spawn } = childProcess;
  vi.spyOn(childProcess, "spawn").mockImplementation(((_file: string, _args: string[], options: object) => spawn(process.execPath, ["-e", ""], options)) as typeof spawn);
  syncBuiltinESMExports();
  // More than a pipe holds, so the write is still going when the program ends and fails with EPIPE, every time. Vitest
  // fails the run on an error nobody handles, which would end the server.
  await expect(withCodexAppServer("x".repeat(1_000_000), async () => null)).rejects.toThrow("Codex stopped before it answered.");
});
