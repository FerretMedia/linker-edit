import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

/**
 * Starts every program this server runs without a window of its own. The desktop app has no console, so on
 * Windows a console program it starts opens a terminal window unless asked not to, and the Codex SDK
 * starts codex.exe without asking.
 */
export function hideChildWindows() {
  const spawn = childProcess.spawn;
  childProcess.spawn = ((command: string, args?: readonly string[] | childProcess.SpawnOptions, options?: childProcess.SpawnOptions) =>
    Array.isArray(args)
      ? spawn(command, args, { windowsHide: true, ...options })
      : spawn(command, { windowsHide: true, ...(args as childProcess.SpawnOptions | undefined) })) as typeof childProcess.spawn;
  syncBuiltinESMExports();
}
