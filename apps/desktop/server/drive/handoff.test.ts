import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeGoogle } from "../../e2e/fake-google.ts";
import { createDriveClient, type DriveClient } from "./client.ts";
import { createResolveHandoff, HandoffRefused, type HandoffProject } from "./handoff.ts";
import { parseLock, type Device, type ResolveLock } from "./lock.ts";
import { syncProject, SyncStopped } from "./sync/sync.ts";

const rig: Device = { computerId: "rig", name: "Edit rig", kind: "desktop" };
const laptop: Device = { computerId: "laptop", name: "Laptop", kind: "desktop" };
const ipad: Device = { computerId: "ipad", name: "Jane's iPad", kind: "ipad" };

let google: ReturnType<typeof fakeGoogle>;
let drive: DriveClient;
let folderId: string;

beforeEach(async () => {
  google = fakeGoogle();
  await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
  drive = createDriveClient({ token: async () => "fake-access-test", url: `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`, sleep: async () => {} });
  folderId = google.drive.add({ name: "Launch reel", parent: "root" }).id;
});
afterEach(() => void google.server.close());

const md5 = (bytes: string | Buffer) => createHash("md5").update(bytes).digest("hex");

/** A computer that mirrors the project, with its own folder, sync and hand-off. */
function computer(me: Device, options: { settle?: () => Promise<void>; now?: () => Date; dir?: string; online?: () => boolean } = {}) {
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), `linker-edit-handoff-${me.computerId}-`));
  const project: HandoffProject = { id: "p1", dir, drive: { folderId, accountId: "a1" }, name: "Launch reel" };
  const sync = () => syncProject({ drive, dir, folderId, computer: me.name });
  // As the sync service rejects syncNow when Drive can't be reached.
  const syncNow = async () => {
    if (options.online?.() === false) throw new SyncStopped("Can't reach Google Drive. Trying again shortly.");
    return sync();
  };
  const handoff = createResolveHandoff({ drive, me, syncNow, settle: options.settle ?? (async () => {}), now: options.now });
  const pass = async () => handoff.passed(project, (await sync()).remote);
  return { dir, project, handoff, sync, pass };
}

/** The file at a path in the project's folder on Drive, as another device sees it. */
function onDrive(file: string) {
  let parent = folderId;
  const parts = file.split("/");
  for (const name of parts.slice(0, -1)) parent = [...google.drive.files.values()].find((each) => each.name === name && each.parents[0] === parent && !each.trashed)!.id;
  return [...google.drive.files.values()].find((each) => each.name === parts.at(-1) && each.parents[0] === parent && !each.trashed);
}

const lockOnDrive = (): ResolveLock | null => {
  const file = onDrive("resolve/lock.json");
  return file ? parseLock(file.content!.toString()) : null;
};

/** Another device (an iPad, say) writes the lock on Drive through the API, as the iPad app does. */
async function writeLock(lock: ResolveLock) {
  const temp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-lock-")), "lock.json");
  fs.writeFileSync(temp, JSON.stringify(lock));
  await drive.upload(await drive.startUpload({ fileId: onDrive("resolve/lock.json")!.id }, fs.statSync(temp).size), temp);
}

describe("Resolve hand-off through Google Drive", () => {
  it("hands the project to an iPad that asks for it: a fresh .drp on Drive, and the iPad in the lock", async () => {
    const desk = computer(rig);
    fs.writeFileSync(path.join(desk.dir, "clip.mov"), "footage");
    await desk.sync();
    expect(await desk.handoff.claim(desk.project)).toEqual({ took: true, drp: null });
    expect(lockOnDrive()).toMatchObject({ holder: rig, wanted: null, drpMd5: null });
    expect(await desk.handoff.claim(desk.project)).toEqual({ took: false, drp: null });
    expect(await desk.pass()).toMatchObject({ state: "here", lock: { wanted: null } });

    await writeLock({ ...lockOnDrive()!, wanted: { ...ipad, at: new Date().toISOString() } });
    expect(await desk.pass()).toMatchObject({ state: "here", lock: { wanted: ipad } });

    const exported = "a .drp of the project as the rig has it";
    const to = await desk.handoff.handOff(desk.project, async (file) => fs.writeFileSync(file, exported));
    expect(to).toEqual(ipad);
    expect(onDrive("resolve/Launch reel.drp")!.content!.toString()).toBe(exported);
    expect(lockOnDrive()).toMatchObject({ holder: ipad, wanted: null, drpMd5: md5(exported) });
    expect(onDrive("clip.mov")).toBeTruthy();
    expect(desk.handoff.standing(desk.project)).toMatchObject({ state: "elsewhere", stale: false, asked: false });
    await expect(desk.handoff.claim(desk.project)).rejects.toThrow("Jane's iPad is editing this project in Resolve for iPad");
  });

  it("does nothing on a hand-off nobody asked for", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    let exported = false;
    expect(await desk.handoff.handOff(desk.project, async () => void (exported = true))).toBeNull();
    expect(exported).toBe(false);
    expect(lockOnDrive()).toMatchObject({ holder: rig, wanted: null });
  });

  it("asks a holder that's online, and takes over from one that hasn't been seen for a day", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    fs.mkdirSync(path.join(desk.dir, "resolve"));
    fs.writeFileSync(path.join(desk.dir, "resolve", "Launch reel.drp"), "the rig's last version");
    await desk.sync();

    const away = computer(laptop);
    await away.sync();
    await expect(away.handoff.claim(away.project)).rejects.toBeInstanceOf(HandoffRefused);
    await expect(away.handoff.takeOver(away.project)).rejects.toThrow("was online within the last day");
    await away.handoff.ask(away.project);
    expect(lockOnDrive()).toMatchObject({ holder: rig, wanted: laptop });
    expect(away.handoff.standing(away.project)).toMatchObject({ state: "elsewhere", asked: true });

    const twoDaysOn = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    const later = computer(laptop, { now: () => twoDaysOn, dir: away.dir });
    await expect(later.handoff.claim(later.project)).rejects.toThrow("hasn't been online since");
    await later.handoff.takeOver(later.project);
    expect(lockOnDrive()).toMatchObject({ holder: laptop, wanted: null, drpMd5: md5("the rig's last version") });
    const { drp } = await later.handoff.claim(later.project);
    expect(drp && fs.readFileSync(drp.file, "utf8")).toBe("the rig's last version");
    later.handoff.imported(later.project, drp!.md5);
    expect(await later.handoff.claim(later.project)).toEqual({ took: false, drp: null });
  });

  it("imports the .drp another device handed over, once, after the sync brings it down", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    const laptopSide = computer(laptop);
    await laptopSide.sync();
    await laptopSide.handoff.ask(laptopSide.project);
    await desk.pass();
    await desk.handoff.handOff(desk.project, async (file) => fs.writeFileSync(file, "handed over"));

    // The laptop's sync hasn't run since: claim brings the .drp down itself.
    expect(fs.existsSync(path.join(laptopSide.dir, "resolve", "Launch reel.drp"))).toBe(false);
    const { drp } = await laptopSide.handoff.claim(laptopSide.project);
    expect(drp).toEqual({ file: path.join(laptopSide.dir, "resolve", "Launch reel.drp"), md5: md5("handed over") });
    expect(laptopSide.handoff.standing(laptopSide.project)).toMatchObject({ state: "here", update: true });
    laptopSide.handoff.imported(laptopSide.project, drp!.md5);
    expect(laptopSide.handoff.standing(laptopSide.project)).toMatchObject({ state: "here", update: false });

    // The laptop lets it go unchanged. The rig exported that version, so taking it back imports nothing.
    await laptopSide.handoff.release(laptopSide.project);
    expect(await desk.handoff.claim(desk.project)).toEqual({ took: true, drp: null });
    expect(lockOnDrive()).toMatchObject({ holder: rig, drpMd5: md5("handed over") });
  });

  it("hands back the version it was handed when Resolve here never opened it, not its own older copy", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    const away = computer(laptop);
    await away.sync();
    await away.handoff.ask(away.project);
    await desk.pass();
    await desk.handoff.handOff(desk.project, async (file) => fs.writeFileSync(file, "the rig's newest"));

    // The laptop never opens it, and the rig asks for it back.
    await away.pass();
    await desk.handoff.ask(desk.project);
    expect(await away.pass()).toMatchObject({ state: "here", update: true, lock: { wanted: rig } });
    expect(await away.handoff.handOff(away.project, async (file) => fs.writeFileSync(file, "the laptop's older copy"))).toEqual(rig);

    expect(onDrive("resolve/Launch reel.drp")!.content!.toString()).toBe("the rig's newest");
    expect(lockOnDrive()).toMatchObject({ holder: rig, drpMd5: md5("the rig's newest") });
    expect(await desk.handoff.claim(desk.project)).toEqual({ took: false, drp: null });
  });

  it("keeps the holder's own copy when a hand-off fails after the export", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    let online = true;
    const away = computer(laptop, { online: () => online });
    await away.sync();
    await away.handoff.ask(away.project);
    await desk.pass();
    await desk.handoff.handOff(desk.project, async (file) => fs.writeFileSync(file, "version 1"));
    const { drp } = await away.handoff.claim(away.project);
    away.handoff.imported(away.project, drp!.md5);

    // The laptop edits, the rig asks for it back, and the laptop drops offline mid hand-off.
    await desk.handoff.ask(desk.project);
    await away.pass();
    online = false;
    await expect(away.handoff.handOff(away.project, async (file) => fs.writeFileSync(file, "version 2, edited on the laptop"))).rejects.toThrow("Can't reach");
    online = true;

    expect(await away.pass()).toMatchObject({ state: "here", update: false, lock: { wanted: rig } });
    expect(await away.handoff.claim(away.project)).toEqual({ took: false, drp: null });
    await away.handoff.handOff(away.project, async (file) => fs.writeFileSync(file, "version 2, edited on the laptop"));
    expect(onDrive("resolve/Launch reel.drp")!.content!.toString()).toBe("version 2, edited on the laptop");
    expect(lockOnDrive()).toMatchObject({ holder: rig, drpMd5: md5("version 2, edited on the laptop") });
  });

  it("gives up on a lock another device wrote over before the read-back", async () => {
    const desk = computer(rig, {
      settle: async () => writeLock({ version: 1, holder: ipad, since: new Date().toISOString(), seenAt: new Date().toISOString(), wanted: null, drpMd5: null }),
    });
    await desk.sync();
    await expect(desk.handoff.claim(desk.project)).rejects.toThrow("Jane's iPad changed the project's lock at the same moment");
    expect(lockOnDrive()).toMatchObject({ holder: ipad });
    expect(desk.handoff.standing(desk.project)).toMatchObject({ state: "elsewhere" });
  });

  it("keeps the lock out of the two-way sync", async () => {
    const desk = computer(rig);
    await desk.sync();
    await desk.handoff.claim(desk.project);
    await desk.sync();
    expect(fs.existsSync(path.join(desk.dir, "resolve", "lock.json"))).toBe(false);
  });
});
