// Finds the GIMP the graphic tools run in: GIMP 3.2 or newer, installed the usual way. The bridge needs
// gimp-console (GIMP without a window); "Open in GIMP" needs the GIMP app itself.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const GIMP_DOWNLOAD_URL = "https://www.gimp.org/downloads/";
const MIN_VERSION = [3, 2] as const;

/** What a look for GIMP finds. */
export type FoundGimp =
  | {
      state: "found";
      /** gimp-console, which the graphic tools run in. */
      console: string;
      /** The GIMP app, for opening a graphic in the user's own GIMP. */
      app: string;
      version: string;
    }
  | {
      state: "not_installed";
      download: string;
      /** A GIMP older than 3.2 is installed, which can't run the graphic tools. */
      tooOld?: string;
    };

interface Install {
  console: string[];
  app: string[];
}

/** Where GIMP 3 installs itself, and on Linux the distribution's package, on PATH. The macOS paths are untested. */
function installs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): Install[] {
  if (platform === "win32") {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"), env.ProgramFiles, env["ProgramFiles(x86)"]];
    return roots
      .filter((root): root is string => Boolean(root))
      .map((root) => path.join(root, "GIMP 3", "bin"))
      .map((bin) => ({
        console: [path.join(bin, "gimp-console-3.exe"), path.join(bin, "gimp-console.exe")],
        app: [path.join(bin, "gimp-3.exe"), path.join(bin, "gimp.exe")],
      }));
  }
  if (platform === "darwin") {
    return ["/Applications", path.join(home, "Applications")]
      .map((root) => path.join(root, "GIMP.app", "Contents", "MacOS"))
      .map((bin) => ({
        console: [path.join(bin, "gimp-console"), path.join(bin, "gimp-console-3")],
        app: [path.join(bin, "gimp"), path.join(bin, "gimp-3")],
      }));
  }
  return (env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((bin) => ({
      console: [path.join(bin, "gimp-console-3"), path.join(bin, "gimp-console")],
      app: [path.join(bin, "gimp-3"), path.join(bin, "gimp")],
    }));
}

/** The version `gimp-console --version` prints, or null when it doesn't run. */
function gimpVersion(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, ["--version"], { timeout: 20_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? null : (/version (\d+\.\d+(?:\.\d+)?)/.exec(stdout)?.[1] ?? null));
    });
  });
}

function newEnough(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > MIN_VERSION[0] || (major === MIN_VERSION[0] && minor >= MIN_VERSION[1]);
}

export interface FindOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  version?: (consoleFile: string) => Promise<string | null>;
}

export async function findGimp(options: FindOptions = {}): Promise<FoundGimp> {
  const { platform = process.platform, env = process.env, home = os.homedir(), version = gimpVersion } = options;
  let tooOld: string | undefined;
  for (const install of installs(platform, env, home)) {
    const consoleFile = install.console.find((file) => fs.existsSync(file));
    const app = install.app.find((file) => fs.existsSync(file));
    if (!consoleFile || !app) continue;
    const found = await version(consoleFile);
    if (!found) continue;
    if (newEnough(found)) return { state: "found", console: consoleFile, app, version: found };
    tooOld ??= found;
  }
  return { state: "not_installed", download: GIMP_DOWNLOAD_URL, ...(tooOld ? { tooOld } : {}) };
}
