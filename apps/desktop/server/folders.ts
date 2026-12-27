// Lists folders on this computer for the add-project dialog's folder picker, the way T3 Code's
// "Add project" browses: the page asks for one folder at a time and filters what you type itself.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { FolderEntry, FolderListing } from "#shared/protocol.ts";
import { PROJECT_FILE } from "./projects/store.ts";

/** More than anyone scrolls through; a folder of camera cards shouldn't send thousands of rows. */
const MAX_ENTRIES = 1000;
const ROOTS_TTL_MS = 30_000;
/** A mapped network drive that's offline can take long to answer; it's left out instead. */
const DRIVE_TIMEOUT_MS = 1500;
/** A folder that is a network mount, such as rclone's Google Drive, can take 10 s to say what's in it. */
const PROJECT_TIMEOUT_MS = 1000;
// Folders Windows keeps at the root of every drive, of no use for a project.
const WINDOWS_SYSTEM = new Set(["$recycle.bin", "system volume information", "$windows.~ws", "$windows.~bt", "config.msi"]);
// Files Windows and macOS leave in folders by themselves, which nobody means to see in a folder of footage.
const SYSTEM_FILES = new Set(["desktop.ini", "thumbs.db", "pagefile.sys", "hiberfil.sys", "swapfile.sys", "dumpstack.log.tmp"]);

/** ~ and ~/… as the home folder, like a shell; anything else as given. */
export function expandHome(value: string, home = os.homedir()): string {
  const trimmed = value.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return path.join(home, trimmed.slice(2));
  return trimmed;
}

const withSeparator = (dir: string) => (dir.endsWith(path.sep) ? dir : dir + path.sep);

/** What answer says, or false when it takes longer than ms. */
const within = (ms: number, answer: Promise<boolean>) => Promise.race([answer, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms).unref())]);

const asked = new Map<string, Promise<fs.Stats | null>>();

/** Asks a disk once at a time: a stat that isn't answered holds one of Node's four file threads, and four stop the server. */
function statOnce(file: string): Promise<fs.Stats | null> {
  let answer = asked.get(file);
  if (!answer) {
    answer = fs.promises
      .stat(file)
      .catch(() => null)
      .finally(() => asked.delete(file));
    asked.set(file, answer);
  }
  return answer;
}

const isProject = async (dir: string) => (await statOnce(path.join(dir, PROJECT_FILE)))?.isFile() ?? false;

async function isFolder(entry: fs.Dirent, dir: string): Promise<boolean> {
  if (entry.isDirectory()) return true;
  // On Windows these are mostly the old junctions such as "Application Data", which can't be opened.
  if (!entry.isSymbolicLink() || process.platform === "win32") return false;
  return (await statOnce(path.join(dir, entry.name)))?.isDirectory() ?? false;
}

let roots: { at: number; list: Promise<string[]> } | null = null;

function driveExists(drive: string): Promise<boolean> {
  const exists = fs.promises.access(drive).then(
    () => true,
    () => false,
  );
  return within(DRIVE_TIMEOUT_MS, exists);
}

/** The drives on Windows, checked at most every half minute; / elsewhere. */
export function listRoots(): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve(["/"]);
  if (roots && Date.now() - roots.at < ROOTS_TTL_MS) return roots.list;
  const drives = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`);
  const list = Promise.all(drives.map(driveExists)).then((exists) => drives.filter((_, index) => exists[index]));
  roots = { at: Date.now(), list };
  return list;
}

/**
 * The folders inside dir, an absolute path or one starting with ~; an empty dir is the home folder.
 * Relative paths are refused: the server's working folder means nothing to the person picking.
 */
export async function browseFolders(dir: string, home = os.homedir()): Promise<FolderListing> {
  const expanded = dir.trim() ? expandHome(dir, home) : home;
  if (!path.isAbsolute(expanded)) throw new Error(`Start the path from a drive or ~, such as ${path.join(home, "Videos")}.`);
  const resolved = withSeparator(path.resolve(expanded));
  let dirents: fs.Dirent[];
  try {
    dirents = await fs.promises.readdir(resolved, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") dirents = [];
    // Windows says ENOENT for a file with a separator after it.
    else if (code === "ENOTDIR" || fs.statSync(resolved.slice(0, -1), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${resolved.slice(0, -1)} is a file, not a folder.`);
    } else if (code === "ENOENT") throw new Error(`There's no folder ${resolved}`);
    else throw error;
  }
  const windows = process.platform === "win32";
  const candidates = dirents.filter((entry) => !(windows && WINDOWS_SYSTEM.has(entry.name.toLowerCase())));
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  const kinds = await Promise.all(candidates.map(async (entry) => ((await within(PROJECT_TIMEOUT_MS, isFolder(entry, resolved))) ? "folder" : entry.isFile() ? "file" : null)));
  const folders = candidates
    .filter((_, index) => kinds[index] === "folder")
    .map((entry) => entry.name)
    .sort(byName)
    .slice(0, MAX_ENTRIES);
  const files = candidates
    .filter((entry, index) => kinds[index] === "file" && !SYSTEM_FILES.has(entry.name.toLowerCase()))
    .map((entry) => entry.name)
    .sort(byName)
    .slice(0, MAX_ENTRIES);
  const entries: FolderEntry[] = await Promise.all(folders.map(async (name) => ({ name, isProject: await within(PROJECT_TIMEOUT_MS, isProject(path.join(resolved, name))) })));
  return { dir: resolved, isProject: await isProject(resolved), entries, files, roots: await listRoots(), home: withSeparator(home) };
}
