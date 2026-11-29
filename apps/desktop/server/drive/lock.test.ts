import { describe, expect, it } from "vitest";
import { lockState, moveLock, parseLock, type Device, type LockMove, type ResolveLock } from "./lock.ts";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const HOUR_AGO = "2026-11-29T11:00:00.000Z";
const TWO_DAYS_AGO = "2026-11-27T12:00:00.000Z";

const rig: Device = { computerId: "rig", name: "Edit rig", kind: "desktop" };
const laptop: Device = { computerId: "laptop", name: "Laptop", kind: "desktop" };
const ipad: Device = { computerId: "ipad", name: "Jane's iPad", kind: "ipad" };

const held: ResolveLock = { version: 1, holder: rig, since: HOUR_AGO, seenAt: HOUR_AGO, wanted: null, drpMd5: "old" };
const wanted: ResolveLock = { ...held, wanted: { ...ipad, at: HOUR_AGO } };
const stale: ResolveLock = { ...held, seenAt: TWO_DAYS_AGO };
const staleWanted: ResolveLock = { ...stale, wanted: { ...ipad, at: HOUR_AGO } };
const FROM: Record<string, ResolveLock | null> = { free: null, held, wanted, stale, staleWanted };

/** The lock as one line: its state, who holds it, who asked. */
function show(lock: ResolveLock | null): string {
  if (!lock) return "free";
  return `${lockState(lock, NOW)}: ${lock.holder.name}${lock.wanted ? ` <- ${lock.wanted.name}` : ""}`;
}

const take = (by: Device): LockMove => ({ kind: "take", by, drpMd5: "on-drive" });

describe("the Resolve lock", () => {
  it.each<[from: string, move: LockMove, to: string]>([
    ["free", take(laptop), "held: Laptop"],
    ["free", take(ipad), "held: Jane's iPad"],
    ["free", { kind: "ask", by: laptop }, "refused"],
    ["free", { kind: "handOff", by: rig, drpMd5: "new" }, "refused"],
    ["free", { kind: "seen", by: rig }, "refused"],
    ["free", { kind: "release", by: rig }, "refused"],

    ["held", take(laptop), "refused"],
    ["held", take(rig), "held: Edit rig"],
    ["held", { kind: "ask", by: ipad }, "wanted: Edit rig <- Jane's iPad"],
    ["held", { kind: "ask", by: rig }, "refused"],
    ["held", { kind: "handOff", by: rig, drpMd5: "new" }, "refused"],
    ["held", { kind: "seen", by: rig }, "held: Edit rig"],
    ["held", { kind: "seen", by: laptop }, "refused"],
    ["held", { kind: "release", by: rig }, "free"],
    ["held", { kind: "release", by: ipad }, "refused"],

    ["wanted", { kind: "handOff", by: rig, drpMd5: "new" }, "held: Jane's iPad"],
    ["wanted", { kind: "handOff", by: ipad, drpMd5: "new" }, "refused"],
    ["wanted", { kind: "ask", by: ipad }, "wanted: Edit rig <- Jane's iPad"],
    ["wanted", { kind: "ask", by: laptop }, "wanted: Edit rig <- Laptop"],
    ["wanted", take(ipad), "refused"],
    ["wanted", { kind: "seen", by: rig }, "wanted: Edit rig <- Jane's iPad"],
    ["wanted", { kind: "release", by: rig }, "free"],

    ["stale", take(laptop), "held: Laptop"],
    ["stale", take(ipad), "held: Jane's iPad"],
    ["stale", take(rig), "stale: Edit rig"],
    ["stale", { kind: "ask", by: ipad }, "stale: Edit rig <- Jane's iPad"],
    ["stale", { kind: "seen", by: rig }, "held: Edit rig"],
    ["stale", { kind: "seen", by: laptop }, "refused"],
    ["stale", { kind: "handOff", by: rig, drpMd5: "new" }, "refused"],
    ["stale", { kind: "release", by: rig }, "free"],

    ["staleWanted", { kind: "handOff", by: rig, drpMd5: "new" }, "held: Jane's iPad"],
    ["staleWanted", take(laptop), "held: Laptop"],
  ])("from %s, %j gives %s", (from, move, to) => {
    const next = moveLock(FROM[from]!, move, NOW);
    expect("refused" in next ? "refused" : show(next.lock)).toBe(to);
  });

  it("starts a taken lock now, with the .drp on Drive", () => {
    expect(moveLock(null, take(ipad), NOW)).toEqual({
      lock: { version: 1, holder: ipad, since: NOW.toISOString(), seenAt: NOW.toISOString(), wanted: null, drpMd5: "on-drive" },
    });
  });

  it("hands off to the asker with the .drp the holder just uploaded, and keeps the first ask's time", () => {
    const handed = moveLock(wanted, { kind: "handOff", by: rig, drpMd5: "fresh" }, NOW);
    expect(handed).toEqual({ lock: { version: 1, holder: ipad, since: NOW.toISOString(), seenAt: NOW.toISOString(), wanted: null, drpMd5: "fresh" } });
    expect(moveLock(wanted, { kind: "ask", by: ipad }, NOW)).toEqual({ lock: wanted });
  });

  it("reads a lock the iPad wrote, and never one it can't", () => {
    const written = { ...wanted, note: "a field from a newer iPad app" };
    expect(parseLock(JSON.stringify(written))).toEqual(wanted);
    expect(parseLock(JSON.stringify((moveLock(null, take(ipad), NOW) as { lock: ResolveLock }).lock))).toMatchObject({ holder: ipad, drpMd5: "on-drive" });
    for (const text of ["", "{", JSON.stringify({ ...held, version: 2 }), JSON.stringify({ ...held, holder: { ...rig, kind: "phone" } }), JSON.stringify({ ...held, seenAt: "soon" })]) {
      expect(() => parseLock(text), text).toThrow("isn't one this Linker-Edit can read");
    }
  });
});
