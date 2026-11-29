import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { hasPython } from "../resolve/testing.ts";
import { bridgeWithoutGimp, fakeBridge, gimpLabel, killProcess, realGimp, requests } from "./testing.ts";
import { createGimpWorker, launchBridge, type BridgeCommand, type BridgeOp, type GimpWorker } from "./worker.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-gimp-worker-"));
  dirs.push(dir);
  return dir;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A connection to a bridge that sends one request per line and reads one reply per line. */
async function connect(port: number) {
  const socket = net.connect(port, "127.0.0.1");
  await new Promise((resolve) => socket.once("connect", resolve));
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const closed = new Promise((resolve) => socket.once("close", resolve));
  return {
    async send(request: object): Promise<unknown> {
      socket.write(`${JSON.stringify(request)}\n`);
      const { value } = await lines.next();
      return JSON.parse(value as string);
    },
    closed,
    end: () => socket.end(),
  };
}

function protocolTests(command: () => BridgeCommand, hasGimp: boolean) {
  it("answers each request with its id, and refuses a wrong token and hangs up", async () => {
    const bridge = await launchBridge(command(), 120_000);
    try {
      const stranger = await connect(bridge.port);
      expect(await stranger.send({ id: 1, token: "not-the-token", op: "list_fonts", args: {} })).toEqual({ id: 1, error: "Wrong token." });
      await stranger.closed;

      const server = await connect(bridge.port);
      expect(await server.send({ id: 7, token: bridge.token, op: "no_such_op", args: {} })).toEqual({ id: 7, error: "There is no op no_such_op." });
      const fonts = (await server.send({ id: 8, token: bridge.token, op: "list_fonts", args: {} })) as Record<string, unknown>;
      expect(Object.keys(fonts).sort()).toEqual(hasGimp ? ["id", "ok"] : ["error", "id"]);
      expect(fonts.id).toBe(8);

      // The server hanging up means it is gone: the bridge ends itself rather than wait forever.
      const exited = new Promise((resolve) => bridge.child.once("exit", resolve));
      server.end();
      await exited;
    } finally {
      if (bridge.child.exitCode === null) killProcess(bridge.child.pid!);
    }
  });
}

describe.skipIf(!hasPython)("bridge.py without GIMP", () => protocolTests(bridgeWithoutGimp, false));

describe.skipIf(!realGimp)(`bridge.py in ${gimpLabel}`, { timeout: 120_000 }, () => protocolTests(() => realGimp!, true));

describe("the GIMP worker", () => {
  const workers: GimpWorker[] = [];
  afterEach(() => {
    for (const worker of workers.splice(0)) worker.close();
  });

  function worker(options: { idleMs?: number; callMs?: number } = {}) {
    const log = path.join(tempDir(), "requests.jsonl");
    const created = createGimpWorker({ command: fakeBridge(log), ...options });
    workers.push(created);
    return { worker: created, log };
  }

  it("sends one request at a time, in order", async () => {
    const { worker: gimp, log } = worker();
    const slow = gimp.call("sleep" as BridgeOp, { ms: 300 });
    const fast = gimp.call("list_fonts");
    expect(await Promise.all([slow, fast])).toEqual([null, ["Sans-serif", "Sans-serif Bold"]]);
    const [first, second] = requests(log);
    expect([first?.op, second?.op]).toEqual(["sleep", "list_fonts"]);
    expect(second!.at - first!.at).toBeGreaterThanOrEqual(290);
  });

  it("loads a working file the first time, and again only when it changed on disk", async () => {
    const { worker: gimp, log } = worker();
    const xcf = path.join(tempDir(), "a.xcf");
    await gimp.call("graphic_new", { xcf, width: 10, height: 10 });
    await gimp.call("graphic_layers", { xcf });
    await gimp.call("graphic_layers", { xcf });
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(xcf, later, later);
    await gimp.call("graphic_layers", { xcf });
    expect(requests(log).map((request) => request.op)).toEqual(["graphic_new", "graphic_layers", "graphic_layers", "open", "graphic_layers"]);
  });

  it("passes the token and the arguments as they are", async () => {
    const { worker: gimp, log } = worker();
    await gimp.call("list_fonts", { query: "bold" });
    const [request] = requests(log);
    expect(request).toMatchObject({ id: expect.any(Number), op: "list_fonts", args: { query: "bold" } });
    expect(request!.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it("stops GIMP after it was idle, and starts it again on the next call", async () => {
    const { worker: gimp } = worker({ idleMs: 100 });
    await gimp.call("list_fonts");
    const pid = gimp.pid()!;
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    expect(gimp.pid()).toBeNull();
    await gimp.call("list_fonts");
    expect(gimp.pid()).not.toBe(pid);
  });

  it("stops a call that takes too long, and works again after", async () => {
    const { worker: gimp } = worker({ callMs: 200 });
    await expect(gimp.call("sleep" as BridgeOp, { ms: 5_000 })).rejects.toThrow("GIMP took longer than 0.2 s on sleep, so it was stopped.");
    expect(await gimp.call("list_fonts")).toEqual(["Sans-serif", "Sans-serif Bold"]);
  });

  it("says why GIMP didn't start, and tries again on the next call", async () => {
    const broken = createGimpWorker({ command: { file: process.execPath, args: ["-e", "console.log('no GIMP here'); process.exit(3)"] } });
    workers.push(broken);
    await expect(broken.call("list_fonts")).rejects.toThrow(/GIMP stopped while starting \(exit code 3\)\.\nno GIMP here/);
    await expect(broken.call("list_fonts")).rejects.toThrow(/exit code 3/);
  });

  it("kills GIMP when closed", async () => {
    const { worker: gimp } = worker();
    await gimp.call("list_fonts");
    const pid = gimp.pid()!;
    gimp.close();
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
  });
});
