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
/** How long the list waits for the folders in it to say whether they're projects. */
const PROBE_TIMEOUT_MS = 1000;
// Node reads every file of the server with four workers, and a call on a sleeping network folder or cloud mount can't be
// cancelled: it keeps its worker until the folder answers. The picker takes three at most, and looks into the folders
// it lists with two of those, so there's one to open another folder with.
const MAX_CALLS = 3;
const MAX_PROBES = 2;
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

interface Call {
  /** Ending in a separator. */
  folder: string;
  probe: boolean;
  since: number;
}
const running = new Set<Call>();
let ended = Promise.withResolvers<void>();

/** The calls to wait for first. A folder still being asked isn't asked again, nor is anything in it: a sleeping one holds one worker. */
function inTheWay(folder: string, probe: boolean): Call[] {
  const calls = [...running];
  const same = calls.filter((call) => withSeparator(folder).startsWith(call.folder));
  if (same.length) return same;
  if (calls.length >= MAX_CALLS) return calls;
  const probes = calls.filter((call) => call.probe);
  return probe && probes.length >= MAX_PROBES ? probes : [];
}

const isAsleep = (call: Call) => Date.now() - call.since >= PROBE_TIMEOUT_MS;

async function run<T>(folder: string, probe: boolean, work: () => Promise<T>): Promise<T> {
  const call = { folder: withSeparator(folder), probe, since: Date.now() };
  running.add(call);
  try {
    return await work();
  } finally {
    running.delete(call);
    ended.resolve();
    ended = Promise.withResolvers();
  }
}

/** What probe says of each folder, in the same order; undefined for the ones that didn't answer in time. */
async function probeAll<T>(folders: string[], timeoutMs: number, probe: (folder: string, index: number) => Promise<T>): Promise<(T | undefined)[]> {
  const answers = new Array<T | undefined>(folders.length).fill(undefined);
  const queue = folders.entries();
  let over = false;
  const lane = async () => {
    for (const [index, folder] of queue) {
      let calls = inTheWay(folder, true);
      while (!over && !calls.every(isAsleep)) {
        await ended.promise;
        calls = inTheWay(folder, true);
      }
      if (over) return;
      if (!calls.length) answers[index] = await run(folder, true, () => probe(folder, index));
    }
  };
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(Array.from({ length: MAX_PROBES }, lane)), new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
  clearTimeout(timer);
  over = true;
  return [...answers];
}

const statOrNull = (file: string) => fs.promises.stat(file).catch(() => null);
const isProject = async (dir: string) => (await statOrNull(path.join(dir, PROJECT_FILE)))?.isFile() ?? false;

let roots: { at: number; list: Promise<string[]> } | null = null;

/** The drives on Windows, checked at most every half minute; / elsewhere. */
export function listRoots(): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve(["/"]);
  if (roots && Date.now() - roots.at < ROOTS_TTL_MS) return roots.list;
  const drives = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`);
  const before = roots?.list;
  const list = probeAll(drives, DRIVE_TIMEOUT_MS, (drive) => fs.promises.access(drive).then(() => true, () => false)).then(async (exists) => {
    // Sleeping folders can keep a drive from being asked at all: one that was there still is then.
    const known = (await before) ?? [];
    return drives.filter((drive, index) => exists[index] ?? known.includes(drive));
  });
  roots = { at: Date.now(), list };
  return list;
}

async function readFolder(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return [];
    // Windows says ENOENT for a file with a separator after it.
    if (code === "ENOTDIR" || (await statOrNull(dir.slice(0, -1)))?.isFile()) throw new Error(`${dir.slice(0, -1)} is a file, not a folder.`);
    if (code === "ENOENT") throw new Error(`There's no folder ${dir}`);
    throw error;
  }
}

/**
 * The folders inside dir, an absolute path or one starting with ~; an empty dir is the home folder.
 * Relative paths are refused: the server's working folder means nothing to the person picking.
 */
export async function browseFolders(dir: string, home = os.homedir()): Promise<FolderListing> {
  const expanded = dir.trim() ? expandHome(dir, home) : home;
  if (!path.isAbsolute(expanded)) throw new Error(`Start the path from a drive or ~, such as ${path.join(home, "Videos")}.`);
  const resolved = withSeparator(path.resolve(expanded));
  while (inTheWay(resolved, false).length) await ended.promise;
  const [dirents, inProject] = await run(resolved, false, async () => [await readFolder(resolved), await isProject(resolved)] as const);
  const windows = process.platform === "win32";
  const candidates = dirents.filter((entry) => !(windows && WINDOWS_SYSTEM.has(entry.name.toLowerCase())));
  // One collator for all: sorting a long list with localeCompare takes longer than reading it.
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
  // On Windows links are mostly the old junctions such as "Application Data", which can't be opened.
  const maybeFolders = candidates.filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && !windows)).sort((a, b) => byName(a.name, b.name));
  let found = 0;
  const answers = await probeAll(
    maybeFolders.map((entry) => path.join(resolved, entry.name)),
    PROBE_TIMEOUT_MS,
    async (folder, index) => {
      const isFolder = maybeFolders[index]!.isDirectory() || ((await statOrNull(folder))?.isDirectory() ?? false);
      return { isFolder, isProject: isFolder && ++found <= MAX_ENTRIES && (await isProject(folder)) };
    },
  );
  // One that didn't answer stays in the list, unmarked: opening it tells what it is.
  const entries: FolderEntry[] = maybeFolders
    .map((entry, index) => ({ name: entry.name, isFolder: true, isProject: false, ...answers[index] }))
    .filter((entry) => entry.isFolder)
    .map(({ name, isProject }) => ({ name, isProject }))
    .slice(0, MAX_ENTRIES);
  const files = candidates
    .filter((entry) => entry.isFile() && !SYSTEM_FILES.has(entry.name.toLowerCase()))
    .map((entry) => entry.name)
    .sort(byName)
    .slice(0, MAX_ENTRIES);
  return { dir: resolved, isProject: inProject, entries, files, roots: await listRoots(), home: withSeparator(home) };
}
