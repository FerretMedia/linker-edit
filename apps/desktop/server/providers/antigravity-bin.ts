// Locating Google Antigravity's CLI (`agy`): explicit config override, then Linker-Edit's managed copy
// under `<toolsDir>/antigravity/<platform>-<arch>/active.json`, then PATH.
import * as fs from "node:fs";
import * as path from "node:path";
import { findOnPath } from "../transcribe/tools.ts";

export type AntigravityBinarySource = "override" | "managed" | "path";

export interface ResolvedAntigravityBinary {
  path: string;
  source: AntigravityBinarySource;
  managedVersion?: string;
}

export interface ResolveAntigravityOptions {
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  findOnPath?: (name: string) => string | null;
}

function isRegularFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isStrictlyInside(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function readManagedBinary(toolsDir: string, platform: NodeJS.Platform, arch: NodeJS.Architecture): ResolvedAntigravityBinary | null {
  if (!toolsDir) return null;
  const root = path.join(toolsDir, "antigravity", `${platform}-${arch}`);
  const activeFile = path.join(root, "active.json");
  if (!isRegularFile(activeFile)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(activeFile, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { version, executable } = raw as { version?: unknown; executable?: unknown };
  if (typeof version !== "string" || typeof executable !== "string") return null;
  if (!version || version === "." || version === ".." || /[\\/\0]/.test(version)) return null;
  if (!executable || executable.includes("\0") || path.isAbsolute(executable) || /^[A-Za-z]:/.test(executable)) return null;

  const versionsDir = path.resolve(root, "versions");
  const versionDir = path.resolve(versionsDir, version);
  if (!isStrictlyInside(versionDir, versionsDir)) return null;
  const candidate = path.resolve(versionDir, executable);
  if (!isStrictlyInside(candidate, versionDir) || !isRegularFile(candidate)) return null;

  try {
    if (!isStrictlyInside(fs.realpathSync(candidate), fs.realpathSync(versionsDir))) return null;
  } catch {
    return null;
  }
  return { path: candidate, source: "managed", managedVersion: version };
}

function defaultFindOnPath(name: string): string | null {
  const file = findOnPath(name);
  return file && isRegularFile(file) ? file : null;
}

/**
 * Finds the Antigravity CLI in priority order: config override, managed copy under toolsDir, or PATH.
 * Throws if an explicit override is set but missing on disk.
 */
export function resolveAntigravityExecutable(
  toolsDir: string,
  override?: string,
  options: ResolveAntigravityOptions = {},
): ResolvedAntigravityBinary | null {
  const trimmedOverride = override?.trim();
  if (trimmedOverride) {
    if (!isRegularFile(trimmedOverride)) {
      throw new Error(`Antigravity isn't at ${trimmedOverride}. Fix "antigravity" in linker-edit.config.json.`);
    }
    return { path: trimmedOverride, source: "override" };
  }

  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const managed = readManagedBinary(toolsDir, platform, arch);
  if (managed) return managed;

  const find = options.findOnPath ?? defaultFindOnPath;
  const onPath = find("agy") ?? find("antigravity");
  return onPath ? { path: onPath, source: "path" } : null;
}

function quoteExecutable(file: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `"${file.replaceAll('"', '\\"')}"` : `'${file.replaceAll("'", "'\\''")}'`;
}

/** The terminal command that signs the resolved Antigravity CLI in. */
export function antigravitySignInCommand(binary: ResolvedAntigravityBinary | null, platform: NodeJS.Platform = process.platform): string {
  if (!binary || binary.source === "path") return "agy acp --login";
  return `${quoteExecutable(binary.path, platform)} acp --login`;
}
