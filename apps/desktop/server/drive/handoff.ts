import * as fs from "node:fs";
import * as path from "node:path";
import type { DriveLink } from "../projects/store.ts";
import { FOLDER_TYPE, type DriveClient, type DriveFile } from "./client.ts";
import { LOCK_FILE, lockState, moveLock, parseLock, SEEN_EVERY_MS, type Device, type LockMove, type ResolveLock } from "./lock.ts";
import type { RemoteView } from "./sync/plan.ts";
import { md5File, type SyncResult } from "./sync/sync.ts";

/**
 * Handing a project's Resolve project from one device to another through its Drive folder. The device that holds
 * resolve/lock.json edits it; another one asks for it, or takes it over once the holder hasn't been seen for a day.
 * The holder hands off by exporting the project to resolve/<name>.drp, waiting until the Drive sync has uploaded it,
 * and writing the asker into the lock. The next device to open it imports that .drp in place of its own older copy.
 *
 * The lock is read and written on Drive itself, not synced: Drive has no compare-and-swap, so a device that writes it
 * reads it back a few seconds later and gives up when another device won.
 */

const RESOLVE_DIR = "resolve";
/** What this computer's copy of the Resolve project came from: the md5 of the .drp it imported or exported last. */
const RECORD = ".linker-edit/drive-handoff.json";
/** The lock and the .drp on their way through this computer; ".linker-edit/drive-" never syncs. */
const OUTBOX = ".linker-edit/drive-outbox";
const SETTLE_MS = 5000;

export interface HandoffProject {
  id: string;
  dir: string;
  drive: DriveLink;
  /** The Resolve project's name: its .drp is resolve/<name>.drp. */
  name: string;
}

/** Where a project's Resolve project is edited, as this computer last read the lock. */
export type Standing =
  | { state: "free" }
  /** update: another device changed the project since this computer's copy, so opening it imports the newer .drp. */
  | { state: "here"; lock: ResolveLock; update: boolean }
  /** stale: its holder hasn't been seen for a day, so this computer may take it over. asked: this computer asked for it. */
  | { state: "elsewhere"; lock: ResolveLock; stale: boolean; asked: boolean };

/** A move the lock doesn't allow from where it is, worded for the user. */
export class HandoffRefused extends Error {}

export interface HandoffOptions {
  drive: DriveClient;
  /** A Drive sync pass of the project, after any running one. */
  syncNow: (projectId: string) => Promise<SyncResult>;
  /** This computer, as it names itself in locks. */
  me: Device;
  /** Waits before a lock this computer wrote is read back. */
  settle?: () => Promise<void>;
  now?: () => Date;
}

const same = (a: Device | null | undefined, b: Device) => !!a && a.computerId === b.computerId;
/** As Resolve's own scripts name a .drp: characters Windows refuses become "-". */
export const drpName = (name: string) => `${name.replace(/[\\/:*?"<>|]/g, "-").trim() || "Project"}.drp`;
const byId = (a: DriveFile, b: DriveFile) => (a.id < b.id ? -1 : 1);

/** Who edits the project instead of this computer, and what this computer can do about it, for the chat's banner. */
export function elsewhereText(standing: Extract<Standing, { state: "elsewhere" }>): string {
  const { holder, seenAt } = standing.lock;
  const app = holder.kind === "ipad" ? " in Resolve for iPad" : "";
  if (standing.stale) {
    return `${holder.name} has this project${app} and hasn't been online since ${seenAt.slice(0, 10)}. Take it over to edit it here: you get the version it last put on Google Drive.`;
  }
  if (standing.asked) return `Asked ${holder.name} to hand this project over. Once ${holder.name} has put it on Google Drive, you can open it here.`;
  return `${holder.name} is editing this project${app}. Ask it to hand the project over to edit it here.`;
}

export type ResolveHandoff = ReturnType<typeof createResolveHandoff>;

export function createResolveHandoff(options: HandoffOptions) {
  const { drive, me } = options;
  const now = options.now ?? (() => new Date());
  const settle = options.settle ?? (() => new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MS)));
  /** The lock as last read, with the Drive file it came from. */
  const read = new Map<string, { lock: ResolveLock | null; fileId: string | null; md5: string | null }>();
  const listeners = new Set<() => void>();
  const records = new Map<string, string | null>();

  const outbox = (project: HandoffProject, name: string) => {
    fs.mkdirSync(path.join(project.dir, OUTBOX), { recursive: true });
    return path.join(project.dir, OUTBOX, name);
  };

  function record(project: HandoffProject): string | null {
    if (!records.has(project.id)) {
      let drpMd5: string | null = null;
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(project.dir, RECORD), "utf8")) as { drpMd5?: unknown };
        if (typeof saved.drpMd5 === "string") drpMd5 = saved.drpMd5;
      } catch {
        // None yet: this computer's copy came from no .drp.
      }
      records.set(project.id, drpMd5);
    }
    return records.get(project.id)!;
  }

  function setRecord(project: HandoffProject, drpMd5: string) {
    const file = path.join(project.dir, RECORD);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ drpMd5 }));
    fs.renameSync(`${file}.tmp`, file);
    records.set(project.id, drpMd5);
  }

  /** Resolve here has an older copy than the .drp the lock came with, as when this computer hasn't opened what it was handed. */
  const behind = (project: HandoffProject, lock: ResolveLock) => !!lock.drpMd5 && lock.drpMd5 !== record(project);

  function standingOf(project: HandoffProject, lock: ResolveLock | null): Standing {
    if (!lock) return { state: "free" };
    if (same(lock.holder, me)) return { state: "here", lock, update: behind(project, lock) };
    return { state: "elsewhere", lock, stale: lockState(lock, now()) === "stale", asked: same(lock.wanted, me) };
  }

  async function resolveFolder(project: HandoffProject, make: boolean): Promise<string | null> {
    const found = await drive.list(`'${project.drive.folderId}' in parents and name = '${RESOLVE_DIR}' and mimeType = '${FOLDER_TYPE}' and trashed = false`);
    // The lowest id, as the sync picks between two folders of one name.
    const folder = found.sort(byId)[0];
    if (folder || !make) return folder?.id ?? null;
    return (await drive.createFolder(RESOLVE_DIR, project.drive.folderId)).id;
  }

  /** resolve/'s files on Drive: the lock (the lowest id wins when two devices made one at once) and the .drp files. */
  async function listResolve(project: HandoffProject): Promise<{ lock: DriveFile | null; drps: DriveFile[] }> {
    const folder = await resolveFolder(project, false);
    const files = folder ? (await drive.list(`'${folder}' in parents and trashed = false`)).sort(byId) : [];
    return { lock: files.find((file) => file.name === "lock.json" && file.md5) ?? null, drps: files.filter((file) => file.name.endsWith(".drp") && file.md5) };
  }

  /** The lock in a Drive file, downloaded only when the file changed since it was last read. */
  async function load(project: HandoffProject, file: { id: string; md5: string } | null): Promise<ResolveLock | null> {
    const known = read.get(project.id);
    if (known && known.fileId === (file?.id ?? null) && known.md5 === (file?.md5 ?? null)) return known.lock;
    let lock: ResolveLock | null = null;
    if (file) {
      const temp = outbox(project, "lock-in.json");
      await drive.download(file.id, temp);
      lock = parseLock(fs.readFileSync(temp, "utf8"));
    }
    read.set(project.id, { lock, fileId: file?.id ?? null, md5: file?.md5 ?? null });
    if (JSON.stringify(known?.lock) !== JSON.stringify(lock)) for (const listener of listeners) listener();
    return lock;
  }

  async function fresh(project: HandoffProject): Promise<ResolveLock | null> {
    const { lock } = await listResolve(project);
    return load(project, lock && { id: lock.id, md5: lock.md5! });
  }

  async function write(project: HandoffProject, lock: ResolveLock | null) {
    const fileId = read.get(project.id)?.fileId ?? null;
    if (!lock) {
      if (fileId) await drive.trash(fileId);
      return;
    }
    const temp = outbox(project, "lock-out.json");
    fs.writeFileSync(temp, `${JSON.stringify(lock, null, 2)}\n`);
    const target = fileId ? { fileId } : { name: "lock.json", parent: (await resolveFolder(project, true))! };
    const sent = await drive.upload(await drive.startUpload(target, fs.statSync(temp).size), temp);
    read.set(project.id, { lock, fileId: sent.id, md5: sent.md5 });
    for (const listener of listeners) listener();
  }

  /**
   * Moves the lock on Drive from what it is now. With won, reads it back after a pause and gives up when another
   * device wrote over it, taking back a lock file this one made in the same moment as another device.
   */
  async function move(project: HandoffProject, lockMove: LockMove, won?: (lock: ResolveLock | null) => boolean): Promise<ResolveLock | null> {
    const before = await fresh(project);
    const next = moveLock(before, lockMove, now());
    if ("refused" in next) throw new HandoffRefused(next.refused);
    if (next.lock === before) return before;
    const made = !read.get(project.id)?.fileId;
    await write(project, next.lock);
    if (!won) return next.lock;
    const mine = read.get(project.id)?.fileId;
    await settle();
    const after = await fresh(project);
    if (won(after)) return after;
    if (made && mine && read.get(project.id)?.fileId !== mine) await drive.trash(mine).catch(() => {});
    throw new HandoffRefused(after ? `${after.holder.name} changed the project's lock at the same moment. Try again.` : "Another device let the project go at the same moment. Try again.");
  }

  /** The .drp on Drive that a device taking the lock now gets: the project's own name first, else the newest. */
  async function drpOnDrive(project: HandoffProject): Promise<string | null> {
    const { drps } = await listResolve(project);
    const own = drps.find((file) => file.name === drpName(project.name));
    const newest = drps.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))[0];
    return (own ?? newest)?.md5 ?? null;
  }

  /** The project's .drp in its folder on this computer with this md5, if the sync has brought it down. */
  async function localDrp(project: HandoffProject, md5: string): Promise<string | null> {
    const dir = path.join(project.dir, RESOLVE_DIR);
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".drp")) : [];
    names.sort((a, b) => Number(b === drpName(project.name)) - Number(a === drpName(project.name)));
    for (const name of names) if ((await md5File(path.join(dir, name))) === md5) return path.join(dir, name);
    return null;
  }

  const take = (project: HandoffProject, drpMd5: string | null) =>
    move(project, { kind: "take", by: me, drpMd5 }, (lock) => same(lock?.holder, me));

  return {
    /** Where the project is edited, as the lock was last read here; undefined before the first read. */
    standing(project: HandoffProject): Standing | undefined {
      const known = read.get(project.id);
      return known && standingOf(project, known.lock);
    },

    onChange(listener: () => void) {
      listeners.add(listener);
    },

    /**
     * After each Drive sync pass of the project, with what Drive has: the lock is read again when the changes feed
     * changed it. A holder that runs says so once an hour.
     */
    async passed(project: HandoffProject, remote: RemoteView): Promise<Standing> {
      const file = remote.files[LOCK_FILE];
      const lock = await load(project, file ? { id: file.driveId, md5: file.md5 } : null);
      if (lock && same(lock.holder, me) && now().getTime() - Date.parse(lock.seenAt) > SEEN_EVERY_MS) {
        await move(project, { kind: "seen", by: me });
      }
      return standingOf(project, read.get(project.id)!.lock);
    },

    /**
     * Before Resolve opens the project on this computer: takes the lock when it's free (took), refuses when another
     * device holds it. drp is the .drp to import, already on this computer, when another device changed the project
     * since this computer's copy; null when the copy here is the newest.
     */
    async claim(project: HandoffProject): Promise<{ took: boolean; drp: { file: string; md5: string } | null }> {
      const was = await fresh(project);
      const lock = was ?? (await take(project, await drpOnDrive(project)))!;
      const standing = standingOf(project, lock);
      if (standing.state === "elsewhere") throw new HandoffRefused(elsewhereText(standing));
      const took = !was;
      const want = lock.drpMd5;
      if (!want || want === record(project)) return { took, drp: null };
      // It may still be on its way down.
      const file = (await localDrp(project, want)) ?? (await options.syncNow(project.id).then(() => localDrp(project, want)));
      if (!file) throw new HandoffRefused("The version of this project another device handed over isn't on this computer yet. Try again in a moment.");
      return { took, drp: { file, md5: want } };
    },

    /** Lets go of the project, as when Resolve here couldn't open it right after this computer took it. */
    async release(project: HandoffProject): Promise<void> {
      await move(project, { kind: "release", by: me });
    },

    /** This computer's copy of the Resolve project now came from the .drp with this md5. */
    imported(project: HandoffProject, drpMd5: string) {
      setRecord(project, drpMd5);
      for (const listener of listeners) listener();
    },

    /** Asks the device that holds the project to hand it over. */
    async ask(project: HandoffProject): Promise<ResolveLock> {
      const lock = await move(project, { kind: "ask", by: me }, (after) => same(after?.wanted, me) || same(after?.holder, me));
      return lock!;
    },

    /** Takes a free lock for a project Resolve here has open already, as Move to Drive leaves it. */
    async take(project: HandoffProject): Promise<void> {
      await take(project, await drpOnDrive(project));
    },

    /** Takes a stale lock: its holder hasn't been seen for a day. */
    async takeOver(project: HandoffProject): Promise<void> {
      const lock = await fresh(project);
      if (lockState(lock, now()) !== "stale") throw new HandoffRefused(lock ? `${lock.holder.name} was online within the last day. Ask it to hand the project over.` : "Nobody holds the project: open it.");
      await take(project, await drpOnDrive(project));
    },

    /**
     * Hands the project to the device that asked for it: exports it with exportTo, puts the .drp in resolve/, waits
     * until a sync pass has it and the rest of the project on Drive, then writes the asker into the lock. When Resolve
     * here is behind the lock's .drp, that .drp goes on instead. Does nothing when nobody asked; run again after a
     * failure, it starts over.
     */
    async handOff(project: HandoffProject, exportTo: (file: string) => Promise<void>): Promise<Device | null> {
      const lock = await fresh(project);
      if (!lock?.wanted || !same(lock.holder, me)) return null;
      const to = lock.wanted;
      const handOver = (drpMd5: string) => move(project, { kind: "handOff", by: me, drpMd5 }, (after) => !same(after?.holder, me));
      if (behind(project, lock)) {
        await handOver(lock.drpMd5!);
        return { computerId: to.computerId, name: to.name, kind: to.kind };
      }
      const temp = outbox(project, "export.drp");
      fs.rmSync(temp, { force: true });
      await exportTo(temp);
      const md5 = await md5File(temp);
      const at = `${RESOLVE_DIR}/${drpName(project.name)}`;
      fs.mkdirSync(path.join(project.dir, RESOLVE_DIR), { recursive: true });
      fs.renameSync(temp, path.join(project.dir, ...at.split("/")));
      const synced = await options.syncNow(project.id);
      const [failed] = synced.failures;
      if (failed) throw new Error(`Couldn't put ${failed.path} on Google Drive: ${failed.message}`);
      if (synced.remote.files[at]?.md5 !== md5) throw new Error("The project's .drp changed while it went to Google Drive. Trying again shortly.");
      await handOver(md5);
      // Only once it went over: after a failed hand-off this computer edits on, and mustn't look behind the lock.
      setRecord(project, md5);
      return { computerId: to.computerId, name: to.name, kind: to.kind };
    },
  };
}
