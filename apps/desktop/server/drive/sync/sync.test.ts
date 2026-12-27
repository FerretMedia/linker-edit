import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeGoogle } from "../../../e2e/fake-google.ts";
import { CHUNK_SIZE, createDriveClient } from "../client.ts";
import { MANIFEST_FILE, syncProject, SyncStopped } from "./sync.ts";

let google: ReturnType<typeof fakeGoogle>;
let url: string;
let folderId: string;
/** Every request a client sent: "METHOD url range", with an upload's Content-Range or a download's Range. */
let requests: string[];

async function start(options: { latency?: number } = {}) {
  google = fakeGoogle(options);
  await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`;
  folderId = google.drive.add({ name: "Launch reel", parent: "root" }).id;
  requests = [];
}
beforeEach(() => start());
afterEach(() => void google.server.close());

/** A Drive client that records its requests, and may fail one on purpose, the way a killed app stops. */
function client(kill?: (method: string, target: string, range: string) => boolean) {
  return createDriveClient({
    token: async () => "fake-access-test",
    url,
    sleep: async () => {},
    fetch: async (input, init) => {
      const method = init?.method ?? "GET";
      const target = String(input);
      const headers = new Headers(init?.headers);
      const range = headers.get("content-range") ?? headers.get("range") ?? "";
      requests.push(`${method} ${target} ${range}`.trim());
      if (kill?.(method, target, range)) throw new Error("killed");
      return fetch(input, init);
    },
  });
}

function computer(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `linker-edit-sync-${name}-`));
  const write = (file: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
  const sync = (drive = client()) => syncProject({ drive, dir, folderId, computer: name });
  return { dir, write, read, sync };
}

/** The files in a project folder that sync, with their md5s. */
function files(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
    if (entry.isFile() && !file.startsWith(".linker-edit/") && !file.startsWith(".git/")) found[file] = createHash("md5").update(fs.readFileSync(path.join(dir, file))).digest("hex");
  }
  return found;
}

/** Paths of what is on Drive in the project's folder and not in the bin. */
function onDrive(): string[] {
  const at = (id: string): string | null => {
    if (id === folderId) return "";
    const file = google.drive.files.get(id);
    if (!file || file.trashed) return null;
    const parent = at(file.parents[0]!);
    return parent === null ? null : parent ? `${parent}/${file.name}` : file.name;
  };
  return [...google.drive.files.values()].flatMap((file) => (file.content && at(file.id) !== null ? [at(file.id)!] : [])).sort();
}

const since = (mark: number) => requests.slice(mark);

describe("Drive sync", () => {
  it("brings two computers to the same files through one Drive", async () => {
    const a = computer("A");
    const b = computer("B");
    a.write("media/clip.mov", randomBytes(50_000));
    a.write("linker-edit.json", "{}");
    a.write("notes.txt", "first");
    a.write(".git/HEAD", "ref: refs/heads/main");
    a.write(".linker-edit/threads/t1.json", "{}");
    a.write(".linker-edit/local.json", "{}");

    expect(await a.sync()).toMatchObject({ changed: [], failures: [], skipped: [] });
    expect(onDrive()).toEqual(["linker-edit.json", "media/clip.mov", "notes.txt"]);
    await b.sync();
    expect(files(b.dir)).toEqual(files(a.dir));
    expect(fs.existsSync(path.join(b.dir, ".git"))).toBe(false);

    a.write("media/clip.mov", randomBytes(60_000));
    b.write("cut.txt", "from B");
    await a.sync();
    await b.sync();
    await a.sync();
    expect(files(a.dir)).toEqual(files(b.dir));
    expect(a.read("cut.txt")).toBe("from B");

    // Changed on both: the computer that syncs second keeps its version as a copy.
    a.write("notes.txt", "A's notes");
    b.write("notes.txt", "B's notes");
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.read("notes.txt")).toBe("A's notes");
    expect(a.read("notes (from B).txt")).toBe("B's notes");
    expect(files(b.dir)).toEqual(files(a.dir));

    // A rename goes up and comes down without the clip's bytes.
    fs.renameSync(path.join(a.dir, "media", "clip.mov"), path.join(a.dir, "media", "intro.mov"));
    let mark = requests.length;
    await a.sync();
    expect(since(mark).filter((request) => request.includes("uploadType=resumable"))).toEqual([]);
    mark = requests.length;
    await b.sync();
    expect(since(mark).filter((request) => request.includes("alt=media"))).toEqual([]);
    expect(Object.keys(files(b.dir))).toContain("media/intro.mov");

    fs.rmSync(path.join(b.dir, "notes.txt"));
    await b.sync();
    expect(onDrive()).not.toContain("notes.txt");
    a.write(".linker-edit/drive-bin/2000-01-01/old.txt", "long gone");
    expect(await a.sync()).toMatchObject({ changed: ["notes.txt"] });
    expect(fs.existsSync(path.join(a.dir, ".linker-edit", "drive-bin", "2000-01-01"))).toBe(false);
    expect(files(a.dir)).toEqual(files(b.dir));
    // Deleted on Drive: A keeps its copy in the bin, which never syncs.
    const binned = path.join(a.dir, ".linker-edit", "drive-bin", new Date().toISOString().slice(0, 10), "notes.txt");
    expect(fs.readFileSync(binned, "utf8")).toBe("A's notes");
    expect(Object.keys(files(a.dir)).sort()).toEqual(["cut.txt", "linker-edit.json", "media/intro.mov", "notes (from B).txt"]);
    expect(onDrive()).toEqual(["cut.txt", "linker-edit.json", "media/intro.mov", "notes (from B).txt"]);
  });

  it("leaves a file changed on both sides alone when its copy can't be made", async () => {
    const a = computer("A");
    const b = computer("B");
    // The longest name a disk takes: " (from B)" no longer fits.
    const name = `${"n".repeat(251)}.txt`;
    a.write(name, "first");
    await a.sync();
    await b.sync();
    a.write(name, "A's notes");
    b.write(name, "B's notes");
    await a.sync();

    for (let pass = 0; pass < 2; pass += 1) {
      expect((await b.sync()).failures).toEqual([{ path: name, message: expect.any(String) }]);
      expect(b.read(name)).toBe("B's notes");
    }
    await a.sync();
    expect(a.read(name)).toBe("A's notes");
  });

  it("carries on a killed upload from where Drive says it got to", async () => {
    const a = computer("A");
    const bytes = randomBytes(CHUNK_SIZE + 1000);
    a.write("clip.mov", bytes);

    const killed = await a.sync(client((method, _target, range) => method === "PUT" && range.startsWith(`bytes ${CHUNK_SIZE}-`)));
    expect(killed.failures).toEqual([{ path: "clip.mov", message: "killed" }]);
    expect(onDrive()).toEqual([]);

    const mark = requests.length;
    expect((await a.sync()).failures).toEqual([]);
    const session = JSON.parse(fs.readFileSync(path.join(a.dir, MANIFEST_FILE), "utf8")) as { uploads: object };
    expect(session.uploads).toEqual({});
    expect(since(mark).filter((request) => request.startsWith("PUT") || request.includes("uploadType=resumable"))).toEqual([
      expect.stringMatching(new RegExp(`/upload/session/\\w+ bytes \\*/${bytes.length}$`)),
      expect.stringMatching(new RegExp(`/upload/session/\\w+ bytes ${CHUNK_SIZE}-${bytes.length - 1}/${bytes.length}$`)),
    ]);
    expect([...google.drive.files.values()].find((file) => file.name === "clip.mov")?.content?.equals(bytes)).toBe(true);
  });

  it("knows after a kill what the pass had done, so later edits are no conflicts", async () => {
    const journal = ".linker-edit/drive-manifest.journal";
    /** A pass that stops at its nth request, as a kill does; bury ends it for real. Killed is false when it has no nth. */
    const killedAt = async (dir: string, nth: number) => {
      let sent = 0;
      let bury = () => {};
      const buried = new Promise<never>((_, reject) => (bury = () => reject(new Error("killed"))));
      buried.catch(() => {});
      let stopped = () => {};
      const stop = new Promise<boolean>((resolve) => (stopped = () => resolve(true)));
      const drive = createDriveClient({
        token: async () => "fake-access-test",
        url,
        fetch: (input, init) => {
          if ((sent += 1) < nth) return fetch(input, init);
          stopped();
          return buried;
        },
      });
      const pass = syncProject({ drive, dir, folderId, computer: "A" }).then(() => false, () => false);
      return { killed: await Promise.race([stop, pass]), bury: () => (bury(), pass) };
    };

    for (let nth = 1, more = true; more; nth += 1) {
      folderId = google.drive.add({ name: `Reel ${nth}`, parent: "root" }).id;
      const a = computer("A");
      const b = computer("B");
      for (const name of ["changed.txt", "deleted.txt", "moved.txt"]) a.write(name, name);
      await a.sync();
      await b.sync();
      b.write("down/new.txt", "from B");
      b.write("changed.txt", "changed by B");
      await b.sync();
      a.write("up/new.txt", "from A");
      fs.rmSync(path.join(a.dir, "deleted.txt"));
      fs.renameSync(path.join(a.dir, "moved.txt"), path.join(a.dir, "up", "moved.txt"));

      const { killed, bury } = await killedAt(a.dir, nth);
      more = killed;
      // Killed as it wrote a line.
      if (nth % 3 === 1 && fs.existsSync(path.join(a.dir, journal))) fs.appendFileSync(path.join(a.dir, journal), '{"files":{"changed.txt":nu');
      const edited = ["down/new.txt", "changed.txt", "up/new.txt", "up/moved.txt"].filter((name) => fs.existsSync(path.join(a.dir, name)) && a.read(name) !== "changed.txt");
      for (const name of edited) a.write(name, `${name}, edited after the kill`);
      expect((await a.sync()).failures).toEqual([]);
      await b.sync();
      expect(onDrive()).toEqual(["changed.txt", "down/new.txt", "up/moved.txt", "up/new.txt"]);
      expect(files(b.dir)).toEqual(files(a.dir));
      for (const name of edited) expect(b.read(name)).toBe(`${name}, edited after the kill`);
      expect(fs.existsSync(path.join(a.dir, journal))).toBe(false);
      await bury();
    }
  });

  it("leaves out a journal that belongs to another manifest", async () => {
    const a = computer("A");
    a.write("clip.mov", "bytes");
    await a.sync();
    a.write(".linker-edit/drive-manifest.journal", `${"0".repeat(32)}\n{"files":{"clip.mov":null},"remoteFiles":{"${[...google.drive.files.values()].at(-1)!.id}":null}}\n`);
    const mark = requests.length;
    expect(await a.sync()).toMatchObject({ changed: [], failures: [] });
    expect(since(mark).filter((request) => request.includes("/upload/"))).toEqual([]);
    expect(onDrive()).toEqual(["clip.mov"]);
  });

  it("carries on a killed download, and puts it in place only when its md5 matches", async () => {
    const bytes = randomBytes(300_000);
    google.drive.add({ name: "clip.mov", parent: folderId, content: bytes });
    const b = computer("B");
    const killAfter = (have: number) =>
      createDriveClient({
        token: async () => "fake-access-test",
        url,
        sleep: async () => {},
        fetch: async (input, init) => {
          requests.push(`${init?.method ?? "GET"} ${String(input)} ${new Headers(init?.headers).get("range") ?? ""}`.trim());
          const res = await fetch(input, init);
          if (!String(input).includes("alt=media")) return res;
          const reader = res.body!.getReader();
          let sent = 0;
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { value } = await reader.read();
              if (sent >= have || !value) return controller.error(new Error("killed"));
              const part = value.subarray(0, have - sent);
              sent += part.length;
              controller.enqueue(part);
            },
          });
          return new Response(body, { status: res.status, headers: res.headers });
        },
      });

    expect((await b.sync(killAfter(100_000))).failures).toEqual([{ path: "clip.mov", message: "killed" }]);
    expect(fs.existsSync(path.join(b.dir, "clip.mov"))).toBe(false);

    // What arrived is spoiled before the next pass carries on from it.
    const [part] = fs.readdirSync(path.join(b.dir, ".linker-edit", "drive-downloads"));
    const partFile = path.join(b.dir, ".linker-edit", "drive-downloads", part!);
    expect(fs.statSync(partFile).size).toBe(100_000);
    fs.writeFileSync(partFile, Buffer.alloc(100_000));
    const mark = requests.length;
    const spoiled = await b.sync();
    expect(since(mark).filter((request) => request.includes("alt=media"))).toEqual([expect.stringMatching(/alt=media bytes=100000-$/)]);
    expect(spoiled.failures).toEqual([{ path: "clip.mov", message: "It didn't arrive whole from Google Drive. It downloads again next time." }]);
    expect(fs.existsSync(path.join(b.dir, "clip.mov"))).toBe(false);

    expect(await b.sync()).toMatchObject({ changed: ["clip.mov"], failures: [] });
    expect(fs.readFileSync(path.join(b.dir, "clip.mov")).equals(bytes)).toBe(true);
  });

  it("moves small files together and big ones one by one, makes each folder once, and counts every byte", async () => {
    google.server.close();
    await start({ latency: 20 });
    const a = computer("A");
    for (let n = 0; n < 12; n += 1) a.write(`media/day ${n % 2}/still ${n}.jpg`, randomBytes(1000 + n));
    for (const name of ["one.mov", "two.mov"]) a.write(name, randomBytes(5_000_000));
    /** The most requests under way at once: for files over 4 MB, and for the others. */
    const most = { big: 0, small: 0 };
    const now = { big: 0, small: 0 };
    const bigIds = () => [...google.drive.files.values()].filter((file) => (file.content?.length ?? 0) > 4_194_304).map((file) => file.id);
    const watched = () =>
      createDriveClient({
        token: async () => "fake-access-test",
        url,
        fetch: async (input, init) => {
          const target = String(input);
          const size = Number(/\/(\d+)$/.exec(new Headers(init?.headers).get("content-range") ?? "")?.[1] ?? 0);
          if (!target.includes("alt=media") && !target.includes("/upload/session/")) return fetch(input, init);
          const kind = size > 4_194_304 || bigIds().some((id) => target.includes(`/${id}?`)) ? "big" : "small";
          most[kind] = Math.max(most[kind], (now[kind] += 1));
          return fetch(input, init).finally(() => (now[kind] -= 1));
        },
      });
    const run = async (dir: string) => {
      const seen: [number, number][] = [];
      const result = await syncProject({ drive: watched(), dir, folderId, computer: "A", onProgress: (done, total) => seen.push([done, total]) });
      expect(result.failures).toEqual([]);
      const total = 10_000_000 + 12_066;
      expect(seen.at(-1)).toEqual([total, total]);
      expect(seen.every(([done], at) => at === 0 || done >= seen[at - 1]![0])).toBe(true);
    };

    await run(a.dir);
    expect(most).toEqual({ big: 1, small: 3 });
    expect(google.calls.filter((call) => call === "POST /drive/v3/files")).toHaveLength(3);
    expect(onDrive()).toHaveLength(14);

    Object.assign(most, { big: 0, small: 0 });
    const b = computer("B");
    await run(b.dir);
    expect(most).toEqual({ big: 1, small: 8 });
    expect(files(b.dir)).toEqual(files(a.dir));
  });

  it("brings files in one by one when the disk hasn't room for several at once", async () => {
    const names = Array.from({ length: 10 }, (_, n) => `still ${n}.jpg`);
    for (const name of names) google.drive.add({ name, parent: folderId, content: randomBytes(1000) });
    const a = computer("A");
    const downloads = path.join(a.dir, ".linker-edit", "drive-downloads");
    // The disk is full whenever more than one file is on its way.
    const drive = client();
    const full = {
      ...drive,
      async download(...args: Parameters<typeof drive.download>) {
        fs.writeFileSync(args[1], "");
        await drive.get(folderId);
        if (fs.readdirSync(downloads).length > 1) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
        return drive.download(...args);
      },
    };
    expect(await a.sync(full)).toMatchObject({ failures: [], skipped: [] });
    expect(Object.keys(files(a.dir)).sort()).toEqual(names);
  });

  it("never lets one of two names that are one file to the disk take the other's place", async () => {
    google.drive.add({ name: "Clip.mov", parent: folderId, content: Buffer.from("upper") });
    google.drive.add({ name: "clip.mov", parent: folderId, content: Buffer.from("lower") });
    const a = computer("A");
    for (let pass = 0; pass < 3; pass += 1) await a.sync();
    expect([...google.drive.files.values()].flatMap((file) => (file.content ? [file.content.toString()] : [])).sort()).toEqual(["lower", "upper"]);
  });

  it("leaves a file on Drive whose name Windows refuses, on Windows, and says so instead of failing", async () => {
    google.drive.add({ name: "clip.mov", parent: folderId, content: Buffer.from("footage") });
    google.drive.add({ name: "take 2?.mov", parent: folderId, content: Buffer.from("named on a Mac") });
    google.drive.add({ name: "notes\\draft.txt", parent: folderId, content: Buffer.from("named on a Mac too") });
    const rig = computer("rig");
    const sync = () => syncProject({ drive: client(), dir: rig.dir, folderId, computer: "rig", platform: "win32" });

    for (const result of [await sync(), await sync()]) {
      expect(result.failures).toEqual([]);
      expect([...result.unfit].sort()).toEqual(["notes\\draft.txt", "take 2?.mov"]);
    }
    expect(Object.keys(files(rig.dir))).toEqual(["clip.mov"]);
    expect(onDrive()).toEqual(["clip.mov", "notes\\draft.txt", "take 2?.mov"]);
  });

  it("stops, deleting nothing, when the project's folder is in Drive's bin", async () => {
    const a = computer("A");
    a.write("clip.mov", "bytes");
    await a.sync();
    google.drive.files.get(folderId)!.trashed = true;

    await expect(a.sync()).rejects.toBeInstanceOf(SyncStopped);
    expect(a.read("clip.mov")).toBe("bytes");
  });
});
