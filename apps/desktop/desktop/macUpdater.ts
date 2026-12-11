// Updates on macOS. electron-updater's own Mac updater hands the download to Squirrel.Mac, which refuses an app
// without a Developer ID, and ours are signed ad hoc (scripts/build-desktop.ts). This one checks and downloads
// through electron-updater like Windows and Linux do, then unpacks the release's zip, and once the app has quit a
// shell script moves the new app in place of the old one.
// electron-updater, and Electron with it, loads only when the updater is made, so tests load the rest without it.
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import type { AppUpdater } from "electron-updater";
import type { DownloadExecutorResult, DownloadUpdateOptions } from "electron-updater/out/AppUpdater";

/** The release's zip for this Mac: releases have Linker-Edit-<name>-mac-arm64.zip and -mac-x64.zip. */
export function zipFor<T extends { info: { url: string } }>(files: T[], arch: string): T | undefined {
  return files.find((file) => file.info.url.endsWith(`-${arch}.zip`));
}

/**
 * Waits for the app to quit, moves it aside, moves the update in, and puts the old app back if that fails. Paths
 * come in as arguments, never pasted into the script, so spaces and quotes in them are safe.
 */
const SWAP = `
pid=$1 app=$2 update=$3 relaunch=$4 executable=$5
old="$(dirname "$app")/.$(basename "$app").old"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
rm -rf "$old"
if mv "$app" "$old"; then
  if mv "$update" "$app"; then
    rm -rf "$old"
  else
    rm -rf "$app"
    mv "$old" "$app"
  fi
fi
xattr -dr com.apple.quarantine "$app" 2>/dev/null
if [ "$relaunch" = 1 ]; then exec "$app/Contents/MacOS/$executable" >/dev/null 2>&1; fi
`;

/** The arguments for /bin/sh that run SWAP. */
export function swapArgs(swap: { pid: number; app: string; update: string; relaunch: boolean; executable: string }): string[] {
  return ["-c", SWAP, "sh", String(swap.pid), swap.app, swap.update, swap.relaunch ? "1" : "0", swap.executable];
}

/**
 * Whether the app at `bundle` can replace itself. Not while macOS runs it translocated, as it does an app opened
 * straight from Downloads, nor from the disk image or a folder the user can't write to.
 */
export function canReplaceApp(bundle: string): boolean {
  if (bundle.includes("/AppTranslocation/")) return false;
  try {
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    fs.accessSync(bundle, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const run = promisify(execFile);

/** Unpacks the downloaded zip next to it, and checks it holds the version the release says. */
async function unpack(zip: string, version: string): Promise<string> {
  const dir = path.join(path.dirname(zip), "app");
  await fs.promises.rm(dir, { recursive: true, force: true });
  // ditto keeps what the app's signature covers: permissions, symlinks and extended attributes.
  await run("/usr/bin/ditto", ["-x", "-k", zip, dir]);
  const name = (await fs.promises.readdir(dir)).find((entry) => entry.endsWith(".app"));
  if (!name) throw new Error("The update has no app in it.");
  const app = path.join(dir, name);
  const { version: found } = JSON.parse(await fs.promises.readFile(path.join(app, "Contents", "Resources", "app", "package.json"), "utf8")) as {
    version?: unknown;
  };
  if (found !== version) throw new Error(`The update is Linker-Edit ${String(found)}, not ${version}.`);
  return app;
}

/** The updater for the app at `bundle`; the install script writes what goes wrong to `log`. */
export async function createMacUpdater(bundle: string, log: string): Promise<AppUpdater> {
  const { AppUpdater } = (await import("electron-updater")).default;

  class MacZipUpdater extends AppUpdater {
    // What electron-updater's own updaters download with; AppUpdater sets it, but leaves it out of its types.
    declare protected httpExecutor: { download(url: URL, destination: string, options: unknown): Promise<string> };
    /** The new app, unpacked and checked, waiting to be moved in. */
    private update: string | null = null;
    private installing = false;

    constructor() {
      super(undefined);
      this.app.onQuit(() => {
        if (this.autoInstallOnAppQuit && this.update && !this.installing) this.swap(false);
      });
    }

    protected override async doDownloadUpdate(options: DownloadUpdateOptions): Promise<DownloadExecutorResult> {
      const { info, provider } = options.updateInfoAndProvider;
      const file = zipFor(provider.resolveFiles(info), process.arch);
      if (!file) throw new Error(`The release has no update for this Mac (${process.arch}).`);
      return this.executeDownload({
        fileExtension: "zip",
        fileInfo: file,
        downloadUpdateOptions: options,
        // The options carry the release's sha512, which the download is checked against.
        task: (destination, downloadOptions) => this.httpExecutor.download(file.url, destination, downloadOptions),
        done: async (event) => {
          this.update = await unpack(event.downloadedFile, event.version);
          this.dispatchUpdateDownloaded(event);
        },
      });
    }

    override quitAndInstall(_isSilent?: boolean, isForceRunAfter = false) {
      if (this.swap(isForceRunAfter)) setImmediate(() => this.app.quit());
    }

    /** Starts the script that moves the update in once the app has quit. Errors go out as "error" events. */
    private swap(relaunch: boolean): boolean {
      if (!this.update || !fs.existsSync(this.update)) {
        this.dispatchError(new Error("The downloaded update is gone; it downloads again on the next check."));
        return false;
      }
      let output: number | null = null;
      try {
        output = fs.openSync(log, "a");
        const args = swapArgs({ pid: process.pid, app: bundle, update: this.update, relaunch, executable: path.basename(process.execPath) });
        spawn("/bin/sh", args, { detached: true, stdio: ["ignore", output, output] }).unref();
      } catch (error) {
        this.dispatchError(error instanceof Error ? error : new Error(String(error)));
        return false;
      } finally {
        if (output !== null) fs.closeSync(output);
      }
      this.installing = true;
      return true;
    }
  }

  return new MacZipUpdater();
}
