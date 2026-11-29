// On-demand managed installer for Google Antigravity's CLI (`agy`), following T3 Code's manifest validation
// and staged install lifecycle (apps/server/src/provider/antigravityCliRelease.ts and AntigravityInstallation.ts; MIT, see NOTICE).
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isAgentInstalling, type AgentInstall, type AgentInstallPhase } from "../../shared/protocol.ts";
import { compareSemver } from "../../shared/semver.ts";
import { resolveAntigravityExecutable } from "./antigravity-bin.ts";
import { verifyAntigravityBinary } from "./antigravity.ts";

export { compareSemver };

export const ANTIGRAVITY_CLI_MANIFEST_BASE = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

const STORAGE_PREFIX = "https://storage.googleapis.com/antigravity-public/antigravity-cli/";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const SHA512_PATTERN = /^[a-fA-F0-9]{128}$/;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MANIFEST_TIMEOUT_MS = 15_000;
const UNPACK_TIMEOUT_MS = 5 * 60_000;
const VERIFY_TIMEOUT_MS = 60_000;
const UPDATE_CHECK_MS = 60 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 250;
const MAX_SEARCH_DEPTH = 4;

export interface AgentInstaller {
  state(): AgentInstall;
  start(): Promise<void>;
  cancel(): void;
  remove(): Promise<void>;
  checkAvailable?(): Promise<void>;
  onChange?(listener: () => void): () => void;
}

export interface AntigravityCliReleaseAsset {
  readonly version: string;
  readonly url: string;
  readonly sha512: string;
  readonly executable: { readonly name: string };
  readonly format: "tar.gz" | "executable";
}

export interface AntigravityInstallerOptions {
  toolsDir: string;
  override?: string;
  version: string;
  onChange?: () => void;
  onInstalled?: () => void | Promise<void>;
  onRemoved?: () => void | Promise<void>;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  musl?: boolean;
  fetch?: typeof globalThis.fetch;
  extractTar?: (archivePath: string, destinationDir: string, signal: AbortSignal) => Promise<void>;
  verifyBinary?: (executablePath: string, releaseVersion: string, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function isStrictlyInside(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function isInsideOrEqual(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function detectMusl(arch: NodeJS.Architecture): boolean {
  return fs.existsSync(arch === "arm64" ? "/lib/libc.musl-aarch64.so.1" : "/lib/libc.musl-x86_64.so.1");
}

/** Manifest target name for this OS, CPU architecture, and Linux libc, or null when unsupported. */
export function antigravityCliTarget(platform: NodeJS.Platform, arch: string, musl = false): string | null {
  if ((platform !== "darwin" && platform !== "linux" && platform !== "win32") || (arch !== "x64" && arch !== "arm64")) {
    return null;
  }
  const os = platform === "win32" ? "windows" : platform;
  const cpu = arch === "x64" ? "amd64" : arch;
  return `${os}_${cpu}${platform === "linux" && musl ? "_musl" : ""}`;
}

/**
 * Parses and validates an Antigravity CLI manifest response. Rejects untrusted download URLs,
 * unexpected paths/filenames, malformed versions, and non-SHA-512 digests.
 */
export function parseAntigravityCliRelease(
  value: unknown,
  platform: NodeJS.Platform,
  arch: string,
  musl = false,
): AntigravityCliReleaseAsset | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (antigravityCliTarget(platform, arch, musl) === null) return null;

  const { version, url, sha512 } = value as { version?: unknown; url?: unknown; sha512?: unknown };
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) return null;
  if (typeof sha512 !== "string" || !SHA512_PATTERN.test(sha512)) return null;
  if (typeof url !== "string") return null;

  const os = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
  const cpu = arch === "x64" ? "x64" : "arm64";
  const suffix = platform === "linux" && musl ? "_musl" : "";
  const extension = platform === "win32" ? "exe" : "tar.gz";
  const folder = `${platform === "win32" ? "windows" : platform}-${arch === "arm64" ? "arm" : "x64"}${suffix ? "-musl" : ""}`;
  const prefix = `${STORAGE_PREFIX}${version}-`;
  if (!url.startsWith(prefix)) return null;

  const rest = url.slice(prefix.length);
  if (!/^\d+\//.test(rest) || rest.replace(/^\d+\//, "") !== `${folder}/cli_${os}_${cpu}${suffix}.${extension}`) {
    return null;
  }

  return {
    version,
    url,
    sha512: sha512.toLowerCase(),
    executable: { name: platform === "win32" ? "agy.exe" : "antigravity" },
    format: platform === "win32" ? "executable" : "tar.gz",
  };
}

function execFileAsync(file: string, args: string[], options: { timeout: number; signal?: AbortSignal }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: options.timeout, signal: options.signal, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function defaultExtractTar(archivePath: string, destinationDir: string, platform: NodeJS.Platform, signal: AbortSignal): Promise<void> {
  const tar = platform === "darwin" ? "/usr/bin/tar" : "tar";
  const listing = await execFileAsync(tar, ["-tzf", archivePath], { timeout: UNPACK_TIMEOUT_MS, signal });
  for (const rawEntry of listing.split(/\r?\n/)) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/.test(entry) || entry.split(/[\\/]/).includes("..")) {
      throw new Error("The Antigravity archive contained an unsafe path.");
    }
  }
  await execFileAsync(tar, ["-xzf", archivePath, "-C", destinationDir], { timeout: UNPACK_TIMEOUT_MS, signal });
  if (platform === "darwin") {
    await execFileAsync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", destinationDir], { timeout: 10_000, signal }).catch(() => {});
  }
}

/**
 * Finds the `antigravity` or `agy` binary inside an extracted archive directory while rejecting
 * symlink escapes and any path outside `extractedDir`.
 */
function locateExtractedBinary(extractedDir: string): string {
  const realRoot = fs.realpathSync(extractedDir);
  const candidates: { rel: string; name: string; depth: number }[] = [];

  const scan = (dir: string, depth: number) => {
    if (depth > MAX_SEARCH_DEPTH) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (!isStrictlyInside(fullPath, extractedDir)) {
        throw new Error("The Antigravity archive contained an unsafe path.");
      }
      if (entry.isSymbolicLink()) {
        let realTarget: string;
        try {
          realTarget = fs.realpathSync(fullPath);
        } catch {
          throw new Error("The Antigravity archive contained a broken symbolic link.");
        }
        if (!isInsideOrEqual(realTarget, realRoot)) {
          throw new Error("The Antigravity archive contained an unsafe symbolic link.");
        }
        continue;
      }
      if (entry.isDirectory()) {
        scan(fullPath, depth + 1);
        continue;
      }
      if (entry.isFile() && (entry.name === "antigravity" || entry.name === "agy")) {
        if (!fs.lstatSync(fullPath).isFile()) continue;
        const realFile = fs.realpathSync(fullPath);
        if (!isStrictlyInside(realFile, realRoot)) {
          throw new Error("The Antigravity archive contained an unsafe symbolic link.");
        }
        candidates.push({
          rel: path.relative(extractedDir, fullPath).split(path.sep).join("/"),
          name: entry.name,
          depth,
        });
      }
    }
  };

  scan(extractedDir, 0);
  if (candidates.length === 0) {
    throw new Error("The Antigravity download didn't contain the agy executable.");
  }
  candidates.sort((a, b) => a.depth - b.depth || (a.name === "antigravity" ? -1 : 1) - (b.name === "antigravity" ? -1 : 1));
  return candidates[0]!.rel;
}

/** How long a move waits for Windows to let go of a folder, as while Defender scans the new agy.exe. */
const RENAME_WAIT_MS = 30_000;

async function renameWhenFree(from: string, to: string): Promise<void> {
  const until = Date.now() + RENAME_WAIT_MS;
  for (let delay = 50; ; delay = Math.min(delay * 2, 1000)) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const held = process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
      if (!held || Date.now() + delay > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function publishVersionDirectory(extractedDir: string, versionsDir: string, version: string, stagingDir: string): Promise<string> {
  fs.mkdirSync(versionsDir, { recursive: true });
  const targetDir = path.join(versionsDir, version);
  const backupDir = path.join(stagingDir, "previous");
  let swapped = false;
  try {
    if (fs.existsSync(targetDir)) {
      await renameWhenFree(targetDir, backupDir);
      swapped = true;
    }
    await renameWhenFree(extractedDir, targetDir);
    return targetDir;
  } catch (error) {
    if (swapped && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch {
        // Best-effort rollback if restoring the previous copy also fails.
      }
    }
    throw error;
  }
}

function writeActiveRecord(root: string, version: string, executable: string): void {
  const tmp = path.join(root, `active.json.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify({ version, executable })}\n`, "utf8");
  fs.renameSync(tmp, path.join(root, "active.json"));
}

function pruneOldVersions(versionsDir: string, activeVersion: string): void {
  try {
    for (const entry of fs.readdirSync(versionsDir)) {
      if (entry === activeVersion) continue;
      try {
        fs.rmSync(path.join(versionsDir, entry), { recursive: true, force: true });
      } catch {
        // Best-effort: an older session may still hold a handle on Windows.
      }
    }
  } catch {
    // Ignore when versionsDir cannot be read.
  }
}

function removeEmptyDir(dir: string): void {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // Ignore when missing or non-empty.
  }
}

function waitForDrain(stream: fs.WriteStream, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new Error("Aborted"));
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Manages downloading, verifying, activating, updating, and removing Linker-Edit's managed copy
 * of Google Antigravity (`agy`) under `<toolsDir>/antigravity/<platform>-<arch>/`.
 */
export function createAntigravityInstaller(options: AntigravityInstallerOptions): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const musl = options.musl ?? (platform === "linux" && detectMusl(arch));
  const fetchFn = options.fetch ?? globalThis.fetch;
  const extractTar = options.extractTar ?? ((archive, dest, signal) => defaultExtractTar(archive, dest, platform, signal));
  const verifyBinary =
    options.verifyBinary ??
    (async (executablePath, _releaseVersion, signal) => {
      await verifyAntigravityBinary(executablePath, options.version, { timeoutMs: VERIFY_TIMEOUT_MS, signal });
    });
  const now = options.now ?? Date.now;

  const root = path.join(options.toolsDir, "antigravity", `${platform}-${arch}`);
  const versionsDir = path.join(root, "versions");
  const stagingBase = path.join(root, "staging");
  const trimmedOverride = options.override?.trim() ?? "";
  const target = antigravityCliTarget(platform, arch, musl);
  const canInstall = !trimmedOverride && target !== null;
  const disabledMessage = trimmedOverride
    ? "Using the custom antigravity path in linker-edit.config.json."
    : target === null
      ? "Automatic installation isn't available for this computer."
      : undefined;

  const initialManaged = resolveAntigravityExecutable(options.toolsDir, undefined, {
    platform,
    arch,
    findOnPath: () => null,
  });

  let phase: AgentInstallPhase = "idle";
  let percent: number | null = null;
  let downloadedBytes: number | undefined;
  let totalBytes: number | null | undefined;
  let installedVersion: string | null = initialManaged?.source === "managed" ? (initialManaged.managedVersion ?? null) : null;
  let availableVersion: string | null = null;
  let canRemove = Boolean(installedVersion) || (Boolean(options.toolsDir) && fs.existsSync(root));
  let message: string | undefined = disabledMessage;

  let inFlight: Promise<void> | null = null;
  let abortController: AbortController | null = null;
  let lastCheckAt: number | null = null;
  let checkInFlight: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    options.onChange?.();
    for (const listener of listeners) listener();
  };

  function state(): AgentInstall {
    return {
      phase,
      percent,
      ...(downloadedBytes !== undefined ? { downloadedBytes } : {}),
      ...(totalBytes !== undefined ? { totalBytes } : {}),
      installedVersion,
      availableVersion,
      canInstall,
      canRemove,
      ...(message !== undefined ? { message } : {}),
    };
  }

  function updateAvailableVersion(candidate: string): void {
    const next = installedVersion && compareSemver(candidate, installedVersion) < 0 ? null : candidate;
    if (next !== availableVersion) {
      availableVersion = next;
      notify();
    }
  }

  async function fetchManifest(signal: AbortSignal): Promise<AntigravityCliReleaseAsset> {
    if (!target) throw new Error("Automatic installation isn't available for this computer.");
    const manifestSignal = AbortSignal.any([signal, AbortSignal.timeout(MANIFEST_TIMEOUT_MS)]);
    const response = await fetchFn(`${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target}.json`, { signal: manifestSignal });
    if (!response.ok) {
      throw new Error(`Couldn't check for the latest Antigravity release (HTTP ${response.status}).`);
    }
    const raw: unknown = await response.json();
    const asset = parseAntigravityCliRelease(raw, platform, arch, musl);
    if (!asset) {
      throw new Error("The Antigravity release manifest wasn't valid.");
    }
    return asset;
  }

  async function downloadArchive(asset: AntigravityCliReleaseAsset, partPath: string, signal: AbortSignal): Promise<void> {
    const response = await fetchFn(asset.url, { signal });
    if (!response.ok || !response.body) {
      throw new Error(`Couldn't download Antigravity (HTTP ${response.status}).`);
    }
    const rawLength = response.headers.get("content-length");
    const parsedLength = rawLength ? Number.parseInt(rawLength, 10) : Number.NaN;
    const expectedTotal = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;
    if (expectedTotal !== null && expectedTotal > MAX_DOWNLOAD_BYTES) {
      throw new Error("The Antigravity download is larger than expected.");
    }

    totalBytes = expectedTotal;
    downloadedBytes = 0;
    percent = expectedTotal !== null ? 0 : null;
    notify();

    const hash = createHash("sha512");
    const out = fs.createWriteStream(partPath, { mode: 0o600 });
    let writeError: Error | null = null;
    out.on("error", (error) => {
      writeError = error;
    });

    let received = 0;
    let lastPercent = percent;
    let lastReportAt = now();

    try {
      for await (const rawChunk of response.body) {
        if (signal.aborted) throw signal.reason ?? new Error("Aborted");
        if (writeError) throw writeError;
        const chunk = rawChunk instanceof Uint8Array ? rawChunk : Buffer.from(rawChunk);
        received += chunk.byteLength;
        if (received > MAX_DOWNLOAD_BYTES) {
          throw new Error("The Antigravity download is larger than expected.");
        }
        hash.update(chunk);
        if (!out.write(chunk)) {
          await waitForDrain(out, signal);
        }
        const nextPercent = expectedTotal !== null ? Math.min(100, Math.floor((received / expectedTotal) * 100)) : null;
        const currentTime = now();
        if ((nextPercent !== null && nextPercent !== lastPercent) || currentTime - lastReportAt >= PROGRESS_INTERVAL_MS) {
          downloadedBytes = received;
          percent = nextPercent;
          lastPercent = nextPercent;
          lastReportAt = currentTime;
          notify();
        }
      }
      if (signal.aborted) throw signal.reason ?? new Error("Aborted");
      if (writeError) throw writeError;
      await new Promise<void>((resolve, reject) => {
        out.end((error?: Error | null) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      out.destroy();
      throw error;
    }

    if (hash.digest("hex") !== asset.sha512) {
      throw new Error("The Antigravity download was damaged. Try again.");
    }
  }

  async function runInstall(): Promise<void> {
    const controller = new AbortController();
    abortController = controller;
    const { signal } = controller;
    const stagingDir = path.join(stagingBase, randomUUID());

    phase = "downloading";
    percent = null;
    downloadedBytes = 0;
    totalBytes = null;
    message = undefined;
    notify();

    let installed = false;
    try {
      try {
        const asset = await fetchManifest(signal);
        if (signal.aborted) throw signal.reason ?? new Error("Aborted");
        lastCheckAt = now();
        if (installedVersion && compareSemver(asset.version, installedVersion) < 0) {
          throw new Error(`Installed Antigravity v${installedVersion} is newer than the latest release (v${asset.version}).`);
        }
        updateAvailableVersion(asset.version);

        fs.mkdirSync(stagingDir, { recursive: true });
        const partPath = path.join(stagingDir, "download.part");
        await downloadArchive(asset, partPath, signal);
        if (signal.aborted) throw signal.reason ?? new Error("Aborted");

        phase = "extracting";
        percent = null;
        downloadedBytes = undefined;
        totalBytes = undefined;
        notify();

        const extractedDir = path.join(stagingDir, "extracted");
        fs.mkdirSync(extractedDir, { recursive: true });
        let relativeExecutable: string;
        if (asset.format === "executable") {
          relativeExecutable = asset.executable.name;
          fs.renameSync(partPath, path.join(extractedDir, relativeExecutable));
        } else {
          await extractTar(partPath, extractedDir, signal);
          if (signal.aborted) throw signal.reason ?? new Error("Aborted");
          fs.rmSync(partPath, { force: true });
          relativeExecutable = locateExtractedBinary(extractedDir);
          if (platform !== "win32") {
            fs.chmodSync(path.join(extractedDir, ...relativeExecutable.split("/")), 0o755);
          }
        }

        const stagedExecutable = path.join(extractedDir, ...relativeExecutable.split("/"));
        phase = "verifying";
        notify();
        await verifyBinary(stagedExecutable, asset.version, signal);
        if (signal.aborted) throw signal.reason ?? new Error("Aborted");

        await publishVersionDirectory(extractedDir, versionsDir, asset.version, stagingDir);
        writeActiveRecord(root, asset.version, relativeExecutable);
        pruneOldVersions(versionsDir, asset.version);

        phase = "idle";
        percent = null;
        downloadedBytes = undefined;
        totalBytes = undefined;
        installedVersion = asset.version;
        availableVersion = asset.version;
        canRemove = true;
        message = undefined;
        installed = true;
        notify();
      } catch (error) {
        if (signal.aborted) {
          phase = "idle";
          percent = null;
          downloadedBytes = undefined;
          totalBytes = undefined;
          message = disabledMessage;
          notify();
          return;
        }
        phase = "error";
        percent = null;
        downloadedBytes = undefined;
        totalBytes = undefined;
        message = errorText(error);
        notify();
        throw error;
      } finally {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
          removeEmptyDir(stagingBase);
          if (!installedVersion && !fs.existsSync(path.join(root, "active.json"))) {
            removeEmptyDir(root);
          }
        } catch {
          // Best-effort staging cleanup.
        }
        if (abortController === controller) abortController = null;
      }

      if (installed) {
        await options.onInstalled?.();
      }
    } finally {
      inFlight = null;
    }
  }

  return {
    state,
    start() {
      if (inFlight) return inFlight;
      if (!canInstall) {
        return Promise.reject(new Error(disabledMessage ?? "Automatic installation isn't available for this computer."));
      }
      inFlight = runInstall();
      return inFlight;
    },
    cancel() {
      abortController?.abort();
    },
    async remove() {
      if (inFlight || isAgentInstalling(state())) {
        throw new Error("Cancel the Antigravity install before removing it.");
      }
      fs.rmSync(root, { recursive: true, force: true });
      phase = "idle";
      percent = null;
      downloadedBytes = undefined;
      totalBytes = undefined;
      installedVersion = null;
      canRemove = false;
      message = disabledMessage;
      notify();
      await options.onRemoved?.();
    },
    checkAvailable() {
      if (!canInstall || !target) return Promise.resolve();
      if (checkInFlight) return checkInFlight;
      if (lastCheckAt !== null && now() - lastCheckAt < UPDATE_CHECK_MS) return Promise.resolve();
      lastCheckAt = now();
      checkInFlight = (async () => {
        try {
          const asset = await fetchManifest(new AbortController().signal);
          updateAvailableVersion(asset.version);
        } catch {
          // Offline or unreachable manifest is silent.
        } finally {
          checkInFlight = null;
        }
      })();
      return checkInFlight;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
