import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAntigravityExecutable } from "./antigravity-bin.ts";
import {
  ANTIGRAVITY_CLI_MANIFEST_BASE,
  antigravityCliTarget,
  compareSemver,
  createAntigravityInstaller,
  parseAntigravityCliRelease,
} from "./antigravity-install.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-agy-install-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const sha512Hex = (data: Buffer | Uint8Array) => createHash("sha512").update(data).digest("hex");

function makeTarGz(files: Record<string, string | { symlink: string }>): Buffer {
  const src = makeTempDir();
  const out = path.join(makeTempDir(), "release.tar.gz");
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(src, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (typeof content === "string") {
      fs.writeFileSync(target, content, "utf8");
    } else {
      fs.symlinkSync(content.symlink, target);
    }
  }
  const names = Object.keys(files);
  execFileSync("tar", ["-czf", out, "-C", src, ...names]);
  return fs.readFileSync(out);
}

function manifestUrl(version: string, folder: string, filename: string): string {
  return `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-1700000000/${folder}/${filename}`;
}

function responseOf(body: Buffer | string, init?: { status?: number; headers?: Record<string, string> }): Response {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const half = Math.max(1, Math.floor(bytes.length / 2));
      if (bytes.length > 1) {
        controller.enqueue(bytes.subarray(0, half));
        controller.enqueue(bytes.subarray(half));
      } else if (bytes.length === 1) {
        controller.enqueue(bytes);
      }
      controller.close();
    },
  });
  return new Response(stream, { status: init?.status ?? 200, headers: init?.headers });
}

describe("antigravity release manifest", () => {
  it("maps supported OS, arch, and musl targets and rejects unsupported ones", () => {
    expect(antigravityCliTarget("linux", "x64")).toBe("linux_amd64");
    expect(antigravityCliTarget("linux", "arm64")).toBe("linux_arm64");
    expect(antigravityCliTarget("linux", "x64", true)).toBe("linux_amd64_musl");
    expect(antigravityCliTarget("linux", "arm64", true)).toBe("linux_arm64_musl");
    expect(antigravityCliTarget("darwin", "x64")).toBe("darwin_amd64");
    expect(antigravityCliTarget("darwin", "arm64")).toBe("darwin_arm64");
    expect(antigravityCliTarget("win32", "x64")).toBe("windows_amd64");
    expect(antigravityCliTarget("win32", "arm64")).toBe("windows_arm64");
    expect(antigravityCliTarget("freebsd", "x64")).toBeNull();
    expect(antigravityCliTarget("linux", "ia32")).toBeNull();
  });

  it("parses valid manifests across platforms and rejects untrusted or mismatched ones", () => {
    const hash = "A".repeat(128);
    expect(
      parseAntigravityCliRelease(
        { version: "1.5.20", url: manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz"), sha512: hash },
        "linux",
        "x64",
      ),
    ).toEqual({
      version: "1.5.20",
      url: manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz"),
      sha512: hash.toLowerCase(),
      executable: { name: "antigravity" },
      format: "tar.gz",
    });

    expect(
      parseAntigravityCliRelease(
        { version: "1.5.20", url: manifestUrl("1.5.20", "linux-arm-musl", "cli_linux_arm64_musl.tar.gz"), sha512: hash },
        "linux",
        "arm64",
        true,
      ),
    ).toMatchObject({ format: "tar.gz", executable: { name: "antigravity" } });

    expect(
      parseAntigravityCliRelease(
        { version: "1.5.20", url: manifestUrl("1.5.20", "darwin-arm", "cli_mac_arm64.tar.gz"), sha512: hash },
        "darwin",
        "arm64",
      ),
    ).toMatchObject({ format: "tar.gz", executable: { name: "antigravity" } });

    expect(
      parseAntigravityCliRelease(
        { version: "1.5.20", url: manifestUrl("1.5.20", "windows-x64", "cli_windows_x64.exe"), sha512: hash },
        "win32",
        "x64",
      ),
    ).toMatchObject({ format: "executable", executable: { name: "agy.exe" } });

    const validUrl = manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz");
    // Untrusted host, wrong path for platform, malformed version, mismatched version in URL, bad digest.
    expect(parseAntigravityCliRelease({ version: "1.5.20", url: "https://evil.example/cli_linux_x64.tar.gz", sha512: hash }, "linux", "x64")).toBeNull();
    expect(parseAntigravityCliRelease({ version: "1.5.20", url: manifestUrl("1.5.20", "darwin-arm", "cli_mac_arm64.tar.gz"), sha512: hash }, "linux", "x64")).toBeNull();
    expect(parseAntigravityCliRelease({ version: "1.5", url: validUrl, sha512: hash }, "linux", "x64")).toBeNull();
    expect(parseAntigravityCliRelease({ version: "1.5.21", url: validUrl, sha512: hash }, "linux", "x64")).toBeNull();
    expect(parseAntigravityCliRelease({ version: "1.5.20", url: validUrl, sha512: "short" }, "linux", "x64")).toBeNull();
  });

  it("compares semver strings without offering downgrades", () => {
    expect(compareSemver("1.5.21", "1.5.20")).toBe(1);
    expect(compareSemver("1.5.20", "1.5.21")).toBe(-1);
    expect(compareSemver("1.10.0", "1.2.0")).toBe(1);
    expect(compareSemver("1.5.20", "1.5.20")).toBe(0);
    expect(compareSemver("1.5.20", "1.5.20-rc.1")).toBe(1);
    expect(compareSemver("1.5.20-alpha.2", "1.5.20-alpha.10")).toBe(-1);
    expect(compareSemver("not-a-version", "1.5.20")).toBe(0);
  });
});

describe("createAntigravityInstaller", () => {
  it("downloads, verifies SHA-512, extracts tar.gz, verifies binary, activates, updates, and prunes old versions", async () => {
    const toolsDir = makeTempDir();
    let releaseVersion = "1.5.20";
    let archive = makeTarGz({ antigravity: "#!/bin/sh\necho ok\n" });
    const phases: string[] = [];
    const verified: { path: string; version: string }[] = [];
    let installedCalls = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_amd64.json`) {
        return responseOf(
          JSON.stringify({
            version: releaseVersion,
            url: manifestUrl(releaseVersion, "linux-x64", "cli_linux_x64.tar.gz"),
            sha512: sha512Hex(archive),
          }),
        );
      }
      if (url === manifestUrl(releaseVersion, "linux-x64", "cli_linux_x64.tar.gz")) {
        return responseOf(archive, { headers: { "content-length": String(archive.length) } });
      }
      return new Response("not found", { status: 404 });
    };

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: fakeFetch,
      verifyBinary: async (executablePath, version) => {
        verified.push({ path: executablePath, version });
        expect(fs.statSync(executablePath).isFile()).toBe(true);
      },
      onChange: () => {
        const current = installer.state().phase;
        if (phases.at(-1) !== current) phases.push(current);
      },
      onInstalled: () => {
        installedCalls += 1;
      },
    });

    expect(installer.state()).toMatchObject({ phase: "idle", installedVersion: null, canInstall: true, canRemove: false });

    await installer.start();
    expect(phases).toEqual(["downloading", "extracting", "verifying", "idle"]);
    expect(verified).toHaveLength(1);
    expect(verified[0]!.version).toBe("1.5.20");
    expect(installedCalls).toBe(1);
    expect(installer.state()).toMatchObject({
      phase: "idle",
      installedVersion: "1.5.20",
      availableVersion: "1.5.20",
      canInstall: true,
      canRemove: true,
    });

    // Resolves through PR A's resolver seam and leaves no staging directory behind.
    const resolved = resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null });
    expect(resolved).toMatchObject({ source: "managed", managedVersion: "1.5.20" });
    expect(fs.existsSync(path.join(toolsDir, "antigravity", "linux-x64", "staging"))).toBe(false);

    // Upgrade to 1.5.21 replaces active.json and prunes 1.5.20.
    releaseVersion = "1.5.21";
    archive = makeTarGz({ antigravity: "#!/bin/sh\necho upgraded\n" });
    await installer.start();
    const upgraded = resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null });
    expect(upgraded).toMatchObject({ source: "managed", managedVersion: "1.5.21" });
    expect(fs.readdirSync(path.join(toolsDir, "antigravity", "linux-x64", "versions"))).toEqual(["1.5.21"]);

    // Reinstall of the same version replaces cleanly via atomic swap.
    await installer.start();
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null })).toMatchObject({
      source: "managed",
      managedVersion: "1.5.21",
    });
  });

  it("installs Windows executable directly as agy.exe", async () => {
    const toolsDir = makeTempDir();
    const exeBytes = Buffer.from("MZ-fake-windows-agy-binary", "utf8");
    const url = manifestUrl("1.5.20", "windows-x64", "cli_windows_x64.exe");

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "win32",
      arch: "x64",
      fetch: async (input) =>
        String(input) === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/windows_amd64.json`
          ? responseOf(JSON.stringify({ version: "1.5.20", url, sha512: sha512Hex(exeBytes) }))
          : responseOf(exeBytes, { headers: { "content-length": String(exeBytes.length) } }),
      verifyBinary: async (executablePath) => {
        expect(path.basename(executablePath)).toBe("agy.exe");
      },
    });

    await installer.start();
    const resolved = resolveAntigravityExecutable(toolsDir, undefined, { platform: "win32", arch: "x64", findOnPath: () => null });
    expect(resolved).toMatchObject({ source: "managed", managedVersion: "1.5.20" });
    expect(path.basename(resolved!.path)).toBe("agy.exe");
  });

  it("installs while something still holds the new copy's folder for a moment, as Windows Defender does", async () => {
    const toolsDir = makeTempDir();
    const exeBytes = Buffer.from("MZ-fake-windows-agy-binary", "utf8");
    const url = manifestUrl("1.5.20", "windows-x64", "cli_windows_x64.exe");

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "win32",
      arch: "x64",
      fetch: async (input) =>
        String(input) === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/windows_amd64.json`
          ? responseOf(JSON.stringify({ version: "1.5.20", url, sha512: sha512Hex(exeBytes) }))
          : responseOf(exeBytes, { headers: { "content-length": String(exeBytes.length) } }),
      // A process working in the folder keeps Windows from moving it until the process ends.
      verifyBinary: async (executablePath) => {
        const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], { cwd: path.dirname(executablePath), stdio: "ignore" });
        await new Promise((resolve) => holder.once("spawn", resolve));
      },
    });

    await installer.start();
    expect(installer.state()).toMatchObject({ phase: "idle", installedVersion: "1.5.20" });
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "win32", arch: "x64", findOnPath: () => null })).toMatchObject({ managedVersion: "1.5.20" });
  });

  it("rejects SHA-512 mismatches and symlink escapes without leaving active.json or staging files", async () => {
    const toolsDir = makeTempDir();
    const archive = makeTarGz({ antigravity: "#!/bin/sh\n" });
    const url = manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz");

    const badHashInstaller = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async (input) =>
        String(input).endsWith(".json")
          ? responseOf(JSON.stringify({ version: "1.5.20", url, sha512: "0".repeat(128) }))
          : responseOf(archive, { headers: { "content-length": String(archive.length) } }),
      verifyBinary: async () => {},
    });

    await expect(badHashInstaller.start()).rejects.toThrow("The Antigravity download was damaged. Try again.");
    expect(badHashInstaller.state()).toMatchObject({
      phase: "error",
      installedVersion: null,
      canRemove: false,
      message: "The Antigravity download was damaged. Try again.",
    });
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null })).toBeNull();
    expect(fs.existsSync(path.join(toolsDir, "antigravity", "linux-x64"))).toBe(false);

    // Symlink escape inside archive is rejected before verification or activation.
    const outside = path.join(makeTempDir(), "outside");
    fs.writeFileSync(outside, "secret", "utf8");
    const evilArchive = makeTarGz({ antigravity: { symlink: outside } });
    const evilInstaller = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async (input) =>
        String(input).endsWith(".json")
          ? responseOf(JSON.stringify({ version: "1.5.20", url, sha512: sha512Hex(evilArchive) }))
          : responseOf(evilArchive, { headers: { "content-length": String(evilArchive.length) } }),
      verifyBinary: async () => {},
    });

    await expect(evilInstaller.start()).rejects.toThrow(/symbolic link/i);
    expect(evilInstaller.state().phase).toBe("error");
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null })).toBeNull();
    expect(fs.existsSync(path.join(toolsDir, "antigravity", "linux-x64"))).toBe(false);
  });

  it("cancels mid-download cleanly, deduplicates start(), and refuses remove() while installing", async () => {
    const toolsDir = makeTempDir();
    const url = manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz");
    let firstChunkSent!: () => void;
    const chunkDelivered = new Promise<void>((resolve) => {
      firstChunkSent = resolve;
    });

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async (input, init) => {
        if (String(input).endsWith(".json")) {
          return responseOf(JSON.stringify({ version: "1.5.20", url, sha512: "a".repeat(128) }));
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.alloc(1024));
            firstChunkSent();
            init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { "content-length": "4096" } });
      },
      verifyBinary: async () => {},
    });

    const first = installer.start();
    const second = installer.start();
    expect(second).toBe(first);

    await chunkDelivered;
    expect(installer.state().phase).toBe("downloading");
    await expect(installer.remove()).rejects.toThrow("Cancel the Antigravity install before removing it.");

    installer.cancel();
    await first;
    expect(installer.state()).toMatchObject({ phase: "idle", percent: null, installedVersion: null, canRemove: false });
    expect(installer.state().message).toBeUndefined();
    expect(fs.existsSync(path.join(toolsDir, "antigravity", "linux-x64"))).toBe(false);
  });

  it("removes a managed copy and invokes onRemoved", async () => {
    const toolsDir = makeTempDir();
    const archive = makeTarGz({ antigravity: "#!/bin/sh\n" });
    const url = manifestUrl("1.5.20", "linux-x64", "cli_linux_x64.tar.gz");
    let removedCalls = 0;

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async (input) =>
        String(input).endsWith(".json")
          ? responseOf(JSON.stringify({ version: "1.5.20", url, sha512: sha512Hex(archive) }))
          : responseOf(archive),
      verifyBinary: async () => {},
      onRemoved: () => {
        removedCalls += 1;
      },
    });

    await installer.start();
    expect(installer.state().canRemove).toBe(true);

    await installer.remove();
    expect(removedCalls).toBe(1);
    expect(installer.state()).toMatchObject({ phase: "idle", installedVersion: null, canRemove: false });
    expect(resolveAntigravityExecutable(toolsDir, undefined, { platform: "linux", arch: "x64", findOnPath: () => null })).toBeNull();
  });

  it("disables managed installs when a config override is set or the platform is unsupported", async () => {
    const toolsDir = makeTempDir();
    const overridden = createAntigravityInstaller({
      toolsDir,
      override: "/custom/agy",
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
    });
    expect(overridden.state()).toMatchObject({
      canInstall: false,
      message: "Using the custom antigravity path in linker-edit.config.json.",
    });
    await expect(overridden.start()).rejects.toThrow("custom antigravity path");

    const unsupported = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "freebsd",
      arch: "x64",
    });
    expect(unsupported.state()).toMatchObject({
      canInstall: false,
      message: "Automatic installation isn't available for this computer.",
    });
    await expect(unsupported.start()).rejects.toThrow("Automatic installation isn't available");
  });

  it("caches checkAvailable() for one hour, detects newer releases, and never advertises downgrades", async () => {
    const toolsDir = makeTempDir();
    let clock = 1_000_000;
    let latestVersion = "1.5.20";
    let fetchCount = 0;
    let changes = 0;

    const installer = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      now: () => clock,
      onChange: () => {
        changes += 1;
      },
      fetch: async () => {
        fetchCount += 1;
        return responseOf(
          JSON.stringify({
            version: latestVersion,
            url: manifestUrl(latestVersion, "linux-x64", "cli_linux_x64.tar.gz"),
            sha512: "b".repeat(128),
          }),
        );
      },
    });

    await installer.checkAvailable?.();
    expect(fetchCount).toBe(1);
    expect(installer.state().availableVersion).toBe("1.5.20");
    expect(changes).toBe(1);

    // Within 1 hour: cached, no second fetch.
    latestVersion = "1.5.21";
    clock += 30 * 60 * 1000;
    await installer.checkAvailable?.();
    expect(fetchCount).toBe(1);
    expect(installer.state().availableVersion).toBe("1.5.20");

    // After 1 hour: fetches again and picks up the newer release.
    clock += 31 * 60 * 1000;
    await installer.checkAvailable?.();
    expect(fetchCount).toBe(2);
    expect(installer.state().availableVersion).toBe("1.5.21");
    expect(changes).toBe(2);

    // Offline failures are silent and never throw.
    const offline = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    await expect(offline.checkAvailable?.()).resolves.toBeUndefined();
    expect(offline.state().availableVersion).toBeNull();

    // Installed 1.6.0 does not advertise an older manifest 1.5.21 as available.
    const versionDir = path.join(toolsDir, "antigravity", "linux-x64", "versions", "1.6.0");
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(path.join(versionDir, "antigravity"), "#!/bin/sh\n", "utf8");
    fs.writeFileSync(path.join(toolsDir, "antigravity", "linux-x64", "active.json"), JSON.stringify({ version: "1.6.0", executable: "antigravity" }));

    const newerInstalled = createAntigravityInstaller({
      toolsDir,
      version: "0.0.0",
      platform: "linux",
      arch: "x64",
      musl: false,
      fetch: async () =>
        responseOf(
          JSON.stringify({
            version: "1.5.21",
            url: manifestUrl("1.5.21", "linux-x64", "cli_linux_x64.tar.gz"),
            sha512: "b".repeat(128),
          }),
        ),
    });
    await newerInstalled.checkAvailable?.();
    expect(newerInstalled.state().installedVersion).toBe("1.6.0");
    expect(newerInstalled.state().availableVersion).toBeNull();
  });
});
