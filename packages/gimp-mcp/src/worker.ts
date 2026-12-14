// The one GIMP the graphic tools run in: gimp-console with bridge.py, started on first use and spoken to on
// 127.0.0.1 with a token only this server knows. Calls go one at a time. Before each call on a working file,
// a file that changed on disk since the bridge loaded it (the user saved in their own GIMP) is loaded again.
// The worker restarts on the next call when it dies, and is killed after 10 idle minutes and when the server quits.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { createInterface } from "node:readline";

// Next to this file in the source, and next to the bundle in a build: each build copies it there.
export const BRIDGE_SCRIPT = path.join(import.meta.dirname, "bridge.py");

export type BridgeOp =
  | "open"
  | "graphic_new"
  | "graphic_layers"
  | "set_text"
  | "place_image"
  | "set_layer"
  | "add_layer"
  | "delete_layer"
  | "layer_effect"
  | "render"
  | "export"
  /** A template's preview; it reads `file` and is never a working file. */
  | "preview"
  | "list_fonts";

/** An op's arguments. `xcf`, when there, is the absolute path of the working file the op reads or changes. */
export type BridgeArgs = { xcf?: string } & Record<string, unknown>;
export type BridgeRequest = { id: number; token: string; op: BridgeOp; args: BridgeArgs };
type BridgeReply = { id: number; ok: unknown } | { id: number; error: string };

/** The program that starts a bridge: gimp-console running bridge.py, or a stand-in in tests. */
export interface BridgeCommand {
  file: string;
  args: string[];
  env?: Record<string, string>;
}

/** gimp-console without a window or brushes and patterns (a second faster to start), running bridge.py. */
export function gimpBridgeCommand(consoleFile: string): BridgeCommand {
  const batch = "import os; exec(open(os.environ['LINKER_EDIT_GIMP_BRIDGE'], encoding='utf-8').read())";
  return { file: consoleFile, args: ["-i", "-n", "-d", "--quit", "--batch-interpreter", "python-fu-eval", "-b", batch] };
}

export interface GimpWorkerOptions {
  command: BridgeCommand;
  idleMs?: number;
  /** The first start on a computer builds GIMP's font cache, which can take a while. */
  startMs?: number;
  callMs?: number;
}

export interface GimpWorker {
  /** Runs one op, after loading `args.xcf` again when it changed on disk. Throws with the bridge's error. */
  call<T = unknown>(op: BridgeOp, args?: BridgeArgs): Promise<T>;
  /** The running worker's process id, or null when none runs. */
  pid(): number | null;
  close(): void;
}

interface Running {
  child: ChildProcess;
  socket: net.Socket;
  token: string;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
  /** The modified time of each working file as the bridge loaded or last saved it. */
  loaded: Map<string, number>;
}

const READY = /LINKER_EDIT_GIMP_READY (\d+)/;

function mtime(file: string): number | null {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** Ends a bridge and whatever it started: GIMP runs the Python in a process of its own. */
function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else child.kill("SIGKILL");
  } catch {
    // Already gone.
  }
}

const said = (output: string[]) => (output.length ? `\n${output.slice(-8).join("\n")}` : "");

export interface Launched {
  child: ChildProcess;
  port: number;
  token: string;
  /** The bridge's last lines of output, for saying why it stopped. */
  output: string[];
}

/** Starts a bridge with a new token and waits until it listens. */
export function launchBridge(command: BridgeCommand, startMs: number): Promise<Launched> {
  const token = randomBytes(24).toString("hex");
  const child = spawn(command.file, command.args, {
    env: { ...process.env, ...command.env, LINKER_EDIT_GIMP_TOKEN: token, LINKER_EDIT_GIMP_PORT: "0", LINKER_EDIT_GIMP_BRIDGE: BRIDGE_SCRIPT },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const output: string[] = [];
  return new Promise((resolve, reject) => {
    const fail = (message: string) => {
      clearTimeout(timer);
      killTree(child);
      reject(new Error(`${message}${said(output)}`));
    };
    const timer = setTimeout(() => fail(`GIMP didn't start within ${Math.round(startMs / 1000)} s.`), startMs);
    const exited = (code: number | null) => fail(`GIMP stopped while starting (exit code ${code}).`);
    const onLine = (line: string) => {
      const ready = READY.exec(line);
      if (ready) {
        clearTimeout(timer);
        child.off("exit", exited);
        resolve({ child, port: Number(ready[1]), token, output });
      } else if (line.trim()) {
        output.push(line);
        if (output.length > 50) output.shift();
      }
    };
    createInterface({ input: child.stdout! }).on("line", onLine);
    createInterface({ input: child.stderr! }).on("line", onLine);
    child.once("error", (error) => fail(`GIMP didn't start: ${error.message}`));
    child.once("exit", exited);
  });
}

export function createGimpWorker(options: GimpWorkerOptions): GimpWorker {
  const { command, idleMs = 10 * 60_000, startMs = 120_000, callMs = 60_000 } = options;
  let running: Running | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let idle: NodeJS.Timeout | undefined;
  let nextId = 1;

  function stop(bridge: Running, reason: string) {
    if (running === bridge) running = null;
    process.off("exit", close);
    bridge.socket.destroy();
    killTree(bridge.child);
    for (const { reject } of bridge.pending.values()) reject(new Error(reason));
    bridge.pending.clear();
  }

  async function start(): Promise<Running> {
    const { child, port, token, output } = await launchBridge(command, startMs);
    const socket = net.connect(port, "127.0.0.1");
    try {
      await new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject));
    } catch (error) {
      killTree(child);
      throw new Error(`Couldn't reach GIMP: ${(error as Error).message}`);
    }
    const bridge: Running = { child, socket, token, pending: new Map(), loaded: new Map() };
    const stopped = () => stop(bridge, `GIMP stopped.${said(output)}`);
    // A reset connection also closes it, which stops the bridge.
    createInterface({ input: socket })
      .on("line", (line) => receive(bridge, line))
      .on("error", () => {});
    socket.on("close", stopped);
    child.once("exit", stopped);
    process.on("exit", close);
    running = bridge;
    return bridge;
  }

  function receive(bridge: Running, line: string) {
    let reply: BridgeReply;
    try {
      reply = JSON.parse(line) as BridgeReply;
    } catch {
      return;
    }
    const waiting = bridge.pending.get(reply.id);
    if (!waiting) return;
    bridge.pending.delete(reply.id);
    if ("error" in reply) waiting.reject(new Error(reply.error));
    else waiting.resolve(reply.ok);
  }

  function send(bridge: Running, op: BridgeOp, args: BridgeArgs): Promise<unknown> {
    const id = nextId++;
    const request: BridgeRequest = { id, token: bridge.token, op, args };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(bridge, `GIMP took longer than ${callMs / 1000} s on ${op}, so it was stopped.`), callMs);
      bridge.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      bridge.socket.write(`${JSON.stringify(request)}\n`);
    });
  }

  async function run(op: BridgeOp, args: BridgeArgs): Promise<unknown> {
    clearTimeout(idle);
    try {
      const live = running ?? (await start());
      const { xcf } = args;
      if (xcf !== undefined) {
        const onDisk = mtime(xcf);
        if (onDisk !== null && live.loaded.get(xcf) !== onDisk) {
          await send(live, "open", { xcf });
          live.loaded.set(xcf, onDisk);
        }
      }
      const result = await send(live, op, args);
      const saved = xcf === undefined ? null : mtime(xcf);
      if (saved !== null) live.loaded.set(xcf!, saved);
      return result;
    } finally {
      idle = setTimeout(close, idleMs);
      idle.unref();
    }
  }

  function close() {
    clearTimeout(idle);
    if (running) stop(running, "GIMP was closed.");
  }

  return {
    call<T>(op: BridgeOp, args: BridgeArgs = {}) {
      const result = queue.then(() => run(op, args));
      queue = result.catch(() => {});
      return result as Promise<T>;
    },
    pid: () => running?.child.pid ?? null,
    close,
  };
}
