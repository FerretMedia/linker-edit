import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { download, tarBuild } from "./tools.ts";

// /dev/full takes a file's writes as a disk without room does.
it.skipIf(!fs.existsSync("/dev/full"))("says when the disk is full, and leaves no half download on it", async () => {
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-download-")), "model.bin");
  fs.symlinkSync("/dev/full", `${target}.part`);
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(1_000_000)));
  try {
    await expect(download({ url: "https://example.com/model.bin", sha256: "", size: 1_000_000 }, target, () => {})).rejects.toThrow("ENOSPC");
  } finally {
    vi.unstubAllGlobals();
  }
  expect(fs.readdirSync(path.dirname(target))).toEqual([]);
});

describe("tarBuild", () => {
  it("downloads Linker-Edit's own Mac builds: Metal on Apple silicon, the CPU on Intel", () => {
    expect(tarBuild("darwin", "arm64")).toMatchObject({ cli: "whisper-cli-macos-arm64/whisper-cli", device: "Metal" });
    expect(tarBuild("darwin", "x64")).toMatchObject({ cli: "whisper-cli-macos-x64/whisper-cli", device: "CPU" });
    expect(tarBuild("darwin", "arm64")?.url).toMatch(/^https:\/\/github\.com\/FerretMedia\/linker-edit\/releases\/download\//);
  });

  it("keeps Linux on whisper.cpp's own CPU builds", () => {
    expect(tarBuild("linux", "x64")?.cli).toBe("whisper-bin-ubuntu-x64/whisper-cli");
    expect(tarBuild("linux", "arm64")?.cli).toBe("whisper-bin-ubuntu-arm64/whisper-cli");
  });

  it("has no .tar.gz for Windows, which downloads a zip, or for unknown systems", () => {
    expect(tarBuild("win32", "x64")).toBeNull();
    expect(tarBuild("darwin", "ia32")).toBeNull();
    expect(tarBuild("freebsd", "x64")).toBeNull();
  });
});
