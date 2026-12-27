import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DriveError, FOLDER_TYPE, type DriveChange, type DriveClient, type DriveFile } from "../client.ts";
import { inParallel, listFolders } from "../tree.ts";
import { applyChanges, excluded, planSync, remotePaths, type Action, type BaseFile, type LocalFile, type RemoteTree, type RemoteView } from "./plan.ts";

/**
 * One pass of the Drive sync for one project folder: look at both sides, plan, and carry the plan out step by step,
 * several transfers at once. Each step is saved, so a pass killed anywhere carries on from where it stopped: the next pass
 * plans again from what is there.
 */

export const MANIFEST_FILE = ".linker-edit/drive-manifest.json";
/**
 * What the steps of a pass changed since the manifest was last written, a line each: writing all of the manifest for
 * every file of a big project adds up to gigabytes. Its first line is the md5 of the manifest it belongs to. The next
 * pass takes it in after a kill.
 */
const JOURNAL_FILE = ".linker-edit/drive-manifest.journal";
/** Downloads arrive here, named by Drive id and md5, until their md5 matches. */
const DOWNLOADS = ".linker-edit/drive-downloads";
/**
 * Files deleted on Drive wait here, in a folder per day, before they go for good. Drive also reports a file as gone
 * when Linker-Edit merely lost access to it, and the local copy may be the only one left.
 */
const BIN = ".linker-edit/drive-bin";
const BIN_DAYS = 30;
/**
 * Small files on their way at once: the wait for each is the round trip, not its bytes. Google documents no limit on
 * writes a second, but rclone's users report about 3, so fewer go up than come down.
 */
const DOWNLOADS_AT_ONCE = 8;
const UPLOADS_AT_ONCE = 3;
/** Bigger files go one at a time, beside the small ones: sharing the line, or a nearly full disk, helps none of them. */
const BIG = 4 * 1024 * 1024;
const today = () => new Date().toISOString().slice(0, 10);

interface PendingUpload {
  /** The resumable session's address; its own credential. */
  session: string;
  md5: string;
  size: number;
}

interface SyncManifest {
  version: 1;
  /** Where Drive's changes feed carries on from: remote has everything before it. */
  pageToken: string;
  remote: RemoteTree;
  /** What this computer and Drive last agreed on, by path. */
  files: Record<string, BaseFile>;
  /** Uploads under way, by path, so a restart carries on with the same session. */
  uploads: Record<string, PendingUpload>;
}

/** What a step changes in the manifest: entries to put in, or null for one to take out. */
interface ManifestChange {
  files?: Record<string, BaseFile | null>;
  uploads?: Record<string, PendingUpload | null>;
  remoteFiles?: Record<string, RemoteTree["files"][string] | null>;
  remoteFolders?: Record<string, RemoteTree["folders"][string]>;
}

export interface SyncOptions {
  drive: DriveClient;
  dir: string;
  /** The project's folder on Drive. */
  folderId: string;
  /** This computer's name, for conflict copies. */
  computer: string;
  /** This computer's system, process.platform: Windows refuses names Drive allows. */
  platform?: NodeJS.Platform;
  /** Bytes moved so far out of what this pass moves. */
  onProgress?: (done: number, total: number) => void;
  log?: (line: string) => void;
}

export interface SyncResult {
  /** Paths on this computer the pass wrote, moved or deleted. */
  changed: string[];
  failures: { path: string; message: string }[];
  /** A file changed while the pass worked on it, so it was left for the next one. */
  skipped: string[];
  /** Files on Drive whose names this computer's system refuses, left there. */
  unfit: string[];
  /** What Drive has in the project's folder after the pass, files that never sync included. */
  remote: RemoteView;
}

/** Why a pass can't start, worded for the user. */
export class SyncStopped extends Error {}

/** What Windows refuses in a name and Drive allows. A backslash would split the name into folders. */
const WINDOWS_REFUSES = /[<>:"\\|?*\x00-\x1f]/;

const dirOf = (file: string) => {
  const dir = path.posix.dirname(file);
  return dir === "." ? "" : dir;
};
const quote = (name: string) => name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function md5File(file: string): Promise<string> {
  const hash = createHash("md5");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const md5Text = (text: string) => createHash("md5").update(text).digest("hex");

function applyChange(manifest: SyncManifest, change: ManifestChange) {
  const put = <T>(entries: Record<string, T>, changes: Record<string, T | null> = {}) => {
    for (const [key, entry] of Object.entries(changes)) {
      if (entry === null) delete entries[key];
      else entries[key] = entry;
    }
  };
  put(manifest.files, change.files);
  put(manifest.uploads, change.uploads);
  put(manifest.remote.files, change.remoteFiles);
  put(manifest.remote.folders, change.remoteFolders);
}

/** The manifest, with its journal's changes when a killed pass left one. */
function readManifest(dir: string): { manifest: SyncManifest; journaled: boolean } | null {
  let text: string;
  let manifest: SyncManifest;
  try {
    text = fs.readFileSync(path.join(dir, MANIFEST_FILE), "utf8");
    const saved = JSON.parse(text) as Partial<SyncManifest> | null;
    const ok = saved?.version === 1 && typeof saved.pageToken === "string" && !!saved.remote?.files && !!saved.remote.folders && !!saved.files && !!saved.uploads;
    if (!ok) return null;
    manifest = saved as SyncManifest;
  } catch {
    // Missing or unreadable: the pass starts again from a full look at Drive, which never deletes anything.
    return null;
  }
  const journal = path.join(dir, JOURNAL_FILE);
  if (!fs.existsSync(journal)) return { manifest, journaled: false };
  const [of, ...lines] = fs.readFileSync(journal, "utf8").split("\n");
  if (of !== md5Text(text)) return { manifest, journaled: false };
  for (const line of lines) {
    try {
      applyChange(manifest, JSON.parse(line) as ManifestChange);
    } catch {
      // The end, or a line cut short by a full disk.
      break;
    }
  }
  return { manifest, journaled: true };
}

export async function syncProject({ drive, dir, folderId, computer, platform = process.platform, onProgress, log = () => {} }: SyncOptions): Promise<SyncResult> {
  const manifestFile = path.join(dir, MANIFEST_FILE);
  const journalFile = path.join(dir, JOURNAL_FILE);
  const abs = (file: string) => path.join(dir, ...file.split("/"));
  const fits = (file: string) => platform !== "win32" || !WINDOWS_REFUSES.test(file);
  const result: SyncResult = { changed: [], failures: [], skipped: [], unfit: [], remote: { files: {}, folders: {} } };

  const root = await drive.get(folderId).catch((error: unknown) => {
    if (error instanceof DriveError && error.status === 404) throw new SyncStopped("The project's folder on Google Drive is gone, or this account can't see it.");
    throw error;
  });
  if (root.trashed) throw new SyncStopped("The project's folder is in Google Drive's bin. Restore it there to sync again.");

  const saved = readManifest(dir);
  let manifest = saved?.manifest ?? (await firstLook());
  /** Broken after a write that failed: a line may be missing, so only a whole manifest will do. */
  let journal: "none" | "open" | "broken" = "none";
  if (!saved || saved.journaled) save();

  /** Writes the whole manifest, which the journal then has nothing to add to. */
  function save() {
    fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
    fs.writeFileSync(`${manifestFile}.tmp`, JSON.stringify(manifest));
    fs.renameSync(`${manifestFile}.tmp`, manifestFile);
    fs.rmSync(journalFile, { force: true });
    journal = "none";
  }

  /** Changes the manifest, here and on disk. */
  function record(change: ManifestChange) {
    applyChange(manifest, change);
    const line = `${JSON.stringify(change)}\n`;
    const was = journal;
    journal = "broken";
    if (was === "broken") return save();
    if (was === "open") fs.appendFileSync(journalFile, line);
    else fs.writeFileSync(journalFile, `${md5Text(fs.readFileSync(manifestFile, "utf8"))}\n${line}`);
    journal = "open";
  }

  async function firstLook(): Promise<SyncManifest> {
    // Taken first: whatever changes while the folders are listed comes in through the feed.
    const pageToken = await drive.startPageToken();
    const found: DriveChange[] = [];
    for (let folders = [folderId]; folders.length > 0; ) {
      const inside = await listFolders(drive, folders);
      for (const file of inside) found.push({ fileId: file.id, removed: false, file });
      folders = inside.flatMap((file) => (file.mimeType === FOLDER_TYPE ? [file.id] : []));
    }
    return { version: 1, pageToken, remote: applyChanges({ folders: {}, files: {} }, found, folderId), files: {}, uploads: {} };
  }

  const feed = await drive.changes(manifest.pageToken);
  if (feed.changes.length > 0 || feed.pageToken !== manifest.pageToken) {
    manifest = { ...manifest, pageToken: feed.pageToken, remote: applyChanges(manifest.remote, feed.changes, folderId) };
    save();
  }

  const local = await scan(manifest.files);
  const view = remotePaths(manifest.remote, folderId);
  result.remote = view;
  result.unfit = Object.keys(view.files).filter((file) => !fits(file));
  const remote = Object.fromEntries(Object.entries(view.files).filter(([file]) => fits(file)));
  const actions = planSync({ base: manifest.files, local, remote, computer });

  const uploading = new Set(actions.flatMap((action) => (action.kind === "upload" ? [action.path] : [])));
  if (Object.keys(manifest.uploads).some((file) => !uploading.has(file))) {
    manifest.uploads = Object.fromEntries(Object.entries(manifest.uploads).filter(([file]) => uploading.has(file)));
    save();
  }
  clearOldDownloads(actions);
  emptyBin();
  if (actions.length === 0) return result;

  // A conflict copy is only on disk once its setAside ran.
  const copied = new Map(actions.flatMap((action) => (action.kind === "setAside" ? [[action.copy, action.path] as const] : [])));
  const conflicts = new Set(copied.values());
  const bytes = new Map(
    actions.map((action) => [
      action,
      action.kind === "upload" ? local[copied.get(action.path) ?? action.path]!.size : action.kind === "download" ? manifest.remote.files[action.driveId]!.size : 0,
    ]),
  );
  const total = [...bytes.values()].reduce((sum, size) => sum + size, 0);
  let done = 0;
  /** Folders being made: files going up together may need the same one. */
  const folders = new Map<string, Promise<string>>();
  onProgress?.(0, total);
  const started = Date.now();
  /** Downloads that ran out of disk beside others. */
  const crowded: Action[] = [];
  const step = async (action: Action, alone = true) => {
    const at = "path" in action ? action.path : action.from;
    let counted = 0;
    const progress = (moved: number) => {
      done += moved - counted;
      counted = moved;
      onProgress?.(done, total);
    };
    try {
      await run(action, progress);
    } catch (error) {
      if (!alone && action.kind === "download" && (error as NodeJS.ErrnoException).code === "ENOSPC") {
        fs.rmSync(partOf(action.driveId), { force: true });
        crowded.push(action);
        return progress(0);
      }
      result.failures.push({ path: at, message: errorText(error) });
      log(`couldn't sync ${at}: ${errorText(error)}`);
    }
    progress(bytes.get(action)!);
  };
  const transfer = async (kind: "download" | "upload", atOnce: number) => {
    const calls = (big: boolean) => actions.filter((action) => action.kind === kind && bytes.get(action)! > BIG === big).map((action) => () => step(action, big));
    await Promise.all([inParallel(calls(false), atOnce), inParallel(calls(true), 1)]);
    // One by one a nearly full disk can hold them: each new version makes room as it replaces the old one.
    for (const action of crowded.splice(0)) await step(action);
  };
  // The planner's order: what moves, goes or makes way first, then what comes down, then what goes up.
  for (const action of actions) if (action.kind !== "download" && action.kind !== "upload") await step(action);
  await transfer("download", DOWNLOADS_AT_ONCE);
  await transfer("upload", UPLOADS_AT_ONCE);
  log(`${actions.length} ${actions.length === 1 ? "change" : "changes"} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  try {
    if (journal !== "none") save();
  } catch (error) {
    // The journal still has it.
    log(`couldn't write ${MANIFEST_FILE}: ${errorText(error)}`);
  }
  result.remote = remotePaths(manifest.remote, folderId);
  return result;

  /** Every file in the project folder, with its md5: worked out again only when its size or time changed. */
  async function scan(base: Record<string, BaseFile>): Promise<Record<string, LocalFile>> {
    const found: Record<string, LocalFile> = {};
    // What can't be read now is taken as unchanged: an unreadable folder must never look like a deleted one.
    const unchanged = (prefix: string) => {
      for (const [file, entry] of Object.entries(base)) if (file.startsWith(prefix)) found[file] = { md5: entry.md5, size: entry.size, mtimeMs: entry.mtimeMs };
    };
    async function walk(rel: string) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(rel ? abs(rel) : dir, { withFileTypes: true });
      } catch (error) {
        if (!rel) throw new SyncStopped(`Can't read the project folder ${dir}: ${errorText(error)}`);
        return unchanged(`${rel}/`);
      }
      for (const entry of entries) {
        const file = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!excluded(`${file}/`)) await walk(file);
        } else if (entry.isFile() && !excluded(file)) {
          const known = base[file];
          try {
            const stat = await fs.promises.stat(abs(file));
            const md5 = known && known.size === stat.size && known.mtimeMs === stat.mtimeMs ? known.md5 : await md5File(abs(file));
            found[file] = { md5, size: stat.size, mtimeMs: stat.mtimeMs };
          } catch {
            if (known) found[file] = { md5: known.md5, size: known.size, mtimeMs: known.mtimeMs };
          }
        }
      }
    }
    await walk("");
    return found;
  }

  /**
   * Whether a file is still as the scan found it, or still missing. Never waits, so that no other download can take
   * the name between this answer and a rename: to Windows and macOS, Clip.mov and clip.mov are one file.
   */
  function unchangedSinceScan(file: string): boolean {
    const was = local[file];
    let now: fs.Stats | null = null;
    try {
      now = fs.statSync(abs(file));
    } catch {
      // Missing.
    }
    return was ? !!now?.isFile() && now.size === was.size && now.mtimeMs === was.mtimeMs : !now;
  }

  /** Drive's file is still as the remote tree has it. */
  async function unchangedOnDrive(driveId: string): Promise<boolean> {
    const known = manifest.remote.files[driveId];
    const now = await drive.get(driveId);
    return !now.trashed && now.md5 === known?.md5 && now.name === known.name && now.parents[0] === known.parent;
  }

  function skip(file: string) {
    result.skipped.push(file);
    log(`left ${file} for next time: it changed while syncing`);
  }

  /** The Drive folder at a path, found by name before it's made: a retried create can leave two. */
  async function folder(at: string): Promise<string> {
    const known = view.folders[at];
    if (known) return known;
    const making = folders.get(at) ?? makeFolder(at).finally(() => folders.delete(at));
    folders.set(at, making);
    return making;
  }

  async function makeFolder(at: string): Promise<string> {
    const parent = await folder(dirOf(at));
    const name = path.posix.basename(at);
    const same = await drive.list(`'${parent}' in parents and name = '${quote(name)}' and mimeType = '${FOLDER_TYPE}' and trashed = false`);
    // Every computer takes the lowest id, as remotePaths does.
    const found: DriveFile = same.sort((a, b) => (a.id < b.id ? -1 : 1))[0] ?? (await drive.createFolder(name, parent));
    view.folders[at] = found.id;
    record({ remoteFolders: { [found.id]: { name, parent } } });
    return found.id;
  }

  function partOf(driveId: string): string {
    return path.join(dir, DOWNLOADS, `${driveId}-${manifest.remote.files[driveId]!.md5}.part`);
  }

  function clearOldDownloads(planned: Action[]) {
    const wanted = new Set(planned.flatMap((action) => (action.kind === "download" ? [partOf(action.driveId)] : [])));
    for (const name of fs.existsSync(path.join(dir, DOWNLOADS)) ? fs.readdirSync(path.join(dir, DOWNLOADS)) : []) {
      const part = path.join(dir, DOWNLOADS, name);
      if (!wanted.has(part)) fs.rmSync(part, { force: true });
    }
  }

  function emptyBin() {
    const oldest = new Date(Date.now() - BIN_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const day of fs.existsSync(abs(BIN)) ? fs.readdirSync(abs(BIN)) : []) {
      if (day < oldest) fs.rmSync(path.join(abs(BIN), day), { recursive: true, force: true });
    }
  }

  function logSpeed(verb: string, file: string, bytes: number, since: number) {
    const seconds = Math.max((Date.now() - since) / 1000, 0.001);
    log(`${verb} ${file}: ${bytes} bytes in ${seconds.toFixed(1)} s, ${(bytes / seconds / 1e6).toFixed(1)} MB/s`);
  }

  async function run(action: Action, progress: (moved: number) => void): Promise<void> {
    switch (action.kind) {
      case "upload": {
        const file = action.path;
        const was = local[file];
        if (!was || !unchangedSinceScan(file)) return skip(file);
        if (action.driveId && !(await unchangedOnDrive(action.driveId))) return skip(file);
        const parent = await folder(dirOf(file));
        const since = Date.now();
        const pending = manifest.uploads[file];
        let sent: DriveFile | null = null;
        if (pending?.md5 === was.md5 && pending.size === was.size) {
          sent = await drive.upload(pending.session, abs(file), { resume: true, onProgress: progress }).catch((error: unknown) => {
            // The session ran out: start another.
            if (error instanceof DriveError && (error.status === 404 || error.status === 410)) return null;
            throw error;
          });
        }
        if (!sent) {
          const session = await drive.startUpload(action.driveId ? { fileId: action.driveId } : { name: path.posix.basename(file), parent }, was.size);
          record({ uploads: { [file]: { session, md5: was.md5, size: was.size } } });
          sent = await drive.upload(session, abs(file), { onProgress: progress });
        }
        record({
          uploads: { [file]: null },
          remoteFiles: { [sent.id]: { name: sent.name, parent: sent.parents[0] ?? parent, md5: sent.md5!, size: sent.size! } },
          // Drive has other bytes than the scan hashed when the file changed during the upload: hash it again next time.
          files: { [file]: { driveId: sent.id, md5: sent.md5!, size: sent.size!, mtimeMs: sent.md5 === was.md5 ? was.mtimeMs : -1 } },
        });
        return logSpeed("uploaded", file, was.size, since);
      }
      case "download": {
        const file = action.path;
        const want = manifest.remote.files[action.driveId]!;
        // Its setAside didn't run, so the only copy of this computer's version is still here.
        if (conflicts.has(file) && local[file]) return;
        if (!unchangedSinceScan(file)) return skip(file);
        const part = partOf(action.driveId);
        fs.mkdirSync(path.dirname(part), { recursive: true });
        const from = fs.existsSync(part) ? Math.min(fs.statSync(part).size, want.size) : 0;
        const since = Date.now();
        if (from === 0 || from < want.size) await drive.download(action.driveId, part, from, progress);
        if ((await md5File(part)) !== want.md5) {
          fs.rmSync(part, { force: true });
          throw new Error("It didn't arrive whole from Google Drive. It downloads again next time.");
        }
        // Changed while it downloaded: the download waits in DOWNLOADS for the next pass.
        if (!unchangedSinceScan(file)) return skip(file);
        fs.mkdirSync(path.dirname(abs(file)), { recursive: true });
        fs.renameSync(part, abs(file));
        record({ files: { [file]: { driveId: action.driveId, md5: want.md5, size: want.size, mtimeMs: fs.statSync(abs(file)).mtimeMs } } });
        result.changed.push(file);
        return logSpeed("downloaded", file, want.size - from, since);
      }
      case "moveLocal": {
        if (!unchangedSinceScan(action.from) || !unchangedSinceScan(action.to)) return skip(action.from);
        fs.mkdirSync(path.dirname(abs(action.to)), { recursive: true });
        fs.renameSync(abs(action.from), abs(action.to));
        record({ files: { [action.from]: null, [action.to]: { ...manifest.files[action.from]!, mtimeMs: fs.statSync(abs(action.to)).mtimeMs } } });
        result.changed.push(action.from, action.to);
        return;
      }
      case "moveRemote": {
        if (!unchangedSinceScan(action.to) || !(await unchangedOnDrive(action.driveId))) return skip(action.to);
        const was = manifest.remote.files[action.driveId]!;
        const parent = await folder(dirOf(action.to));
        const moved = await drive.move(action.driveId, path.posix.basename(action.to), was.parent, parent);
        return record({
          remoteFiles: { [action.driveId]: { ...was, name: moved.name, parent } },
          files: { [action.from]: null, [action.to]: { ...manifest.files[action.from]!, mtimeMs: local[action.to]!.mtimeMs } },
        });
      }
      case "deleteLocal": {
        if (!unchangedSinceScan(action.path)) return skip(action.path);
        const binned = abs(`${BIN}/${today()}/${action.path}`);
        fs.mkdirSync(path.dirname(binned), { recursive: true });
        fs.renameSync(abs(action.path), binned);
        record({ files: { [action.path]: null } });
        result.changed.push(action.path);
        return;
      }
      case "deleteRemote": {
        if (!(await unchangedOnDrive(action.driveId))) return skip(action.path);
        await drive.trash(action.driveId);
        return record({ remoteFiles: { [action.driveId]: null }, files: { [action.path]: null } });
      }
      case "setAside": {
        if (!unchangedSinceScan(action.path) || !unchangedSinceScan(action.copy)) return skip(action.path);
        fs.renameSync(abs(action.path), abs(action.copy));
        // The copy uploads from its new name, as the scan found it under the old one.
        local[action.copy] = local[action.path]!;
        delete local[action.path];
        result.changed.push(action.path, action.copy);
        return;
      }
      case "agree":
        return record({ files: { [action.path]: action.file } });
      case "forget":
        return record({ files: { [action.path]: null } });
    }
  }
}
