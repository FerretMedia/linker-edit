// The Figma files the plugin runs in, each on a WebSocket of its own at /figma. A plugin proves this server
// wrote it with the token in its ui.html, then says which file it's in. A call goes to a file by its id and waits for
// the answer; the plugin stopping, or taking too long, ends it with an error that says what to do.
import { timingSafeEqual } from "node:crypto";
import type * as http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { FigmaHello, FigmaOp, FigmaReply, FigmaRequest } from "./protocol.ts";

export type FigmaFile = FigmaHello["hello"];

/** What the user does to connect a file, by the plugin's name. */
const runPlugin = (name: string) => `run ${name}'s plugin in it (in Figma desktop: Plugins, Development, ${name})`;

/** What the user does to connect a file to Linker-Edit. */
export const RUN_PLUGIN = runPlugin("Linker-Edit");

/** The close code for a file's older connection when another window of the same file connects. */
export const REPLACED = 4000;

export interface FigmaBridge {
  /** Takes a WebSocket upgrade on /figma, and refuses one without this computer's token. */
  upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
  /** The files the plugin runs in now, in the order they connected. */
  files(): FigmaFile[];
  onChange(listener: () => void): void;
  /** Runs an op in a file; rejects with the plugin's error, or when the file isn't connected, leaves, or takes too long. */
  call<T = unknown>(file: string, op: FigmaOp, args?: Record<string, unknown>): Promise<T>;
  close(): void;
}

export interface FigmaBridgeOptions {
  token: string;
  /** The plugin's name in Figma, for what the bridge tells the agent: Linker-Edit's by default. */
  name?: string;
  callMs?: number;
  /** How long a new connection has to say which file it's in. */
  helloMs?: number;
}

interface Connection {
  socket: WebSocket;
  file: FigmaFile;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
}

/** A hello from a plugin, or null for anything else. */
function parseHello(message: unknown): FigmaFile | null {
  const hello = (message as Partial<FigmaHello> | null)?.hello;
  if (typeof hello !== "object" || hello === null) return null;
  const { file, name, key, version } = hello as Record<string, unknown>;
  if (typeof file !== "string" || !/^[\w-]{1,64}$/.test(file) || typeof name !== "string") return null;
  return { file, name, key: typeof key === "string" && key ? key : null, version: typeof version === "string" ? version : "" };
}

function tokenOf(req: http.IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://localhost").searchParams.get("token") ?? "";
  } catch {
    return "";
  }
}

export function createFigmaBridge({ token, name = "Linker-Edit", callMs = 60_000, helloMs = 10_000 }: FigmaBridgeOptions): FigmaBridge {
  const run = runPlugin(name);
  const sockets = new WebSocketServer({ noServer: true });
  const connections = new Map<string, Connection>();
  const listeners: (() => void)[] = [];
  let nextId = 1;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const expected = Buffer.from(token);
  const trusted = (given: string) => Buffer.byteLength(given) === expected.length && timingSafeEqual(Buffer.from(given), expected);

  function receive(connection: Connection, message: unknown) {
    const reply = message as Partial<FigmaReply> | null;
    const waiting = typeof reply?.id === "number" ? connection.pending.get(reply.id) : undefined;
    if (!waiting) return;
    connection.pending.delete(reply!.id!);
    if ("error" in reply!) waiting.reject(new Error(String(reply.error)));
    else waiting.resolve("ok" in reply! ? reply.ok : null);
  }

  sockets.on("connection", (socket: WebSocket) => {
    let connection: Connection | null = null;
    const silent = setTimeout(() => socket.close(4002, "Say hello first."), helloMs);
    socket.on("message", (data) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (connection) return receive(connection, message);
      const file = parseHello(message);
      if (!file) return socket.close(4002, "Say hello first.");
      clearTimeout(silent);
      connection = { socket, file, pending: new Map() };
      // Its calls end when it closes.
      connections.get(file.file)?.socket.close(REPLACED, "Another window of this file connected.");
      connections.set(file.file, connection);
      changed();
    });
    socket.on("close", () => {
      clearTimeout(silent);
      if (!connection) return;
      const reason = `The Figma file "${connection.file.name}" stopped ${name}'s plugin before it answered. Open the file in Figma and ${run} again.`;
      for (const { reject } of connection.pending.values()) reject(new Error(reason));
      connection.pending.clear();
      if (connections.get(connection.file.file) === connection) {
        connections.delete(connection.file.file);
        changed();
      }
    });
    // Without a listener, a reset connection would crash the server.
    socket.on("error", () => {});
  });

  return {
    upgrade(req, socket, head) {
      if (!trusted(tokenOf(req))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit("connection", ws, req));
    },
    files: () => [...connections.values()].map((connection) => connection.file),
    onChange: (listener) => void listeners.push(listener),
    call<T>(file: string, op: FigmaOp, args: Record<string, unknown> = {}) {
      const connection = connections.get(file);
      if (!connection) return Promise.reject(new Error(`The project's Figma file isn't connected. Open it in Figma and ${run}.`));
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          connection.pending.delete(id);
          reject(new Error(`Figma took longer than ${callMs / 1000} s on ${op} in "${connection.file.name}".`));
        }, callMs);
        connection.pending.set(id, {
          resolve: (value) => (clearTimeout(timer), resolve(value as T)),
          reject: (error) => (clearTimeout(timer), reject(error)),
        });
        connection.socket.send(JSON.stringify({ id, op, args } satisfies FigmaRequest));
      });
    },
    close() {
      for (const connection of connections.values()) connection.socket.terminate();
      sockets.close();
    },
  };
}
