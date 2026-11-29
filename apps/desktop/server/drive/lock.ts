/**
 * Which device edits a project's Resolve project: resolve/lock.json in the project's Drive folder. Desktops and the
 * iPad app read and write the same file, so its shape is a contract (docs/mobile-plan.md, "The lock, shared by
 * desktop and iPad"). No file means the project is free. This file holds the lock's rules and does no I/O.
 */

export const LOCK_FILE = "resolve/lock.json";
/** A holder not seen for this long holds a stale lock, which any device may take over. */
export const STALE_MS = 24 * 60 * 60_000;
/** How often a holder that runs says so. */
export const SEEN_EVERY_MS = 60 * 60_000;

export interface Device {
  computerId: string;
  name: string;
  kind: "desktop" | "ipad";
}

export interface ResolveLock {
  version: 1;
  holder: Device;
  /** When the holder took the lock. */
  since: string;
  /** The holder writes this at most once an hour while it runs. */
  seenAt: string;
  /** A device that wants the project. The holder hands off to it. */
  wanted: (Device & { at: string }) | null;
  /** md5 of the project's .drp on Drive when the holder took it; null when there was none. */
  drpMd5: string | null;
}

export type LockState = "free" | "held" | "wanted" | "stale";

export type LockMove =
  /** Takes a free or stale lock. drpMd5 is the .drp on Drive now. */
  | { kind: "take"; by: Device; drpMd5: string | null }
  /** Asks the holder for the project. */
  | { kind: "ask"; by: Device }
  /** The holder gives the project to the device that asked, with the .drp it just put on Drive. */
  | { kind: "handOff"; by: Device; drpMd5: string }
  /** The holder says it still runs. */
  | { kind: "seen"; by: Device }
  /** The holder lets the project go. */
  | { kind: "release"; by: Device };

export function lockState(lock: ResolveLock | null, now: Date): LockState {
  if (!lock) return "free";
  if (now.getTime() - Date.parse(lock.seenAt) > STALE_MS) return "stale";
  return lock.wanted ? "wanted" : "held";
}

const same = (a: Device, b: Device) => a.computerId === b.computerId;

/** The lock after a move, or why the move isn't allowed from where the lock is. */
export function moveLock(lock: ResolveLock | null, move: LockMove, now: Date): { lock: ResolveLock | null } | { refused: string } {
  const at = now.toISOString();
  const state = lockState(lock, now);
  const holds = !!lock && same(lock.holder, move.by);
  switch (move.kind) {
    case "take":
      if (holds) return { lock };
      if (state === "free" || state === "stale") return { lock: { version: 1, holder: move.by, since: at, seenAt: at, wanted: null, drpMd5: move.drpMd5 } };
      return { refused: `${lock!.holder.name} is editing it. Ask it to hand the project over.` };
    case "ask":
      if (!lock) return { refused: "Nobody holds it: take it." };
      if (holds) return { refused: "This device holds it already." };
      if (lock.wanted && same(lock.wanted, move.by)) return { lock };
      return { lock: { ...lock, wanted: { ...move.by, at } } };
    case "handOff": {
      if (!holds) return { refused: "Only the device that holds it can hand it off." };
      const to = lock!.wanted;
      if (!to) return { refused: "No device asked for it." };
      const holder = { computerId: to.computerId, name: to.name, kind: to.kind };
      return { lock: { version: 1, holder, since: at, seenAt: at, wanted: null, drpMd5: move.drpMd5 } };
    }
    case "seen":
      return holds ? { lock: { ...lock!, seenAt: at } } : { refused: "Only the device that holds it can say it's there." };
    case "release":
      return holds ? { lock: null } : { refused: "Only the device that holds it can let it go." };
  }
}

const isDevice = (value: unknown): value is Device => {
  const device = value as Partial<Device> | null;
  return typeof device?.computerId === "string" && typeof device.name === "string" && (device.kind === "desktop" || device.kind === "ipad");
};
const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** lock.json as another device wrote it. Throws on one this Linker-Edit can't read, which nobody may then take. */
export function parseLock(text: string): ResolveLock {
  let raw: Partial<ResolveLock> | null = null;
  try {
    raw = JSON.parse(text) as Partial<ResolveLock>;
  } catch {
    // Not JSON: refused below.
  }
  const wanted = raw?.wanted;
  const ok =
    raw?.version === 1 &&
    isDevice(raw.holder) &&
    isTime(raw.since) &&
    isTime(raw.seenAt) &&
    (wanted === null || (isDevice(wanted) && isTime(wanted.at))) &&
    (raw.drpMd5 === null || typeof raw.drpMd5 === "string");
  if (!ok) throw new Error("The project's lock on Google Drive (resolve/lock.json) isn't one this Linker-Edit can read. Update Linker-Edit.");
  return {
    version: 1,
    holder: { computerId: raw!.holder!.computerId, name: raw!.holder!.name, kind: raw!.holder!.kind },
    since: raw!.since!,
    seenAt: raw!.seenAt!,
    wanted: wanted ? { computerId: wanted.computerId, name: wanted.name, kind: wanted.kind, at: wanted.at } : null,
    drpMd5: raw!.drpMd5 ?? null,
  };
}
