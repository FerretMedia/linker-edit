import type { ServerMessage } from "#shared/protocol.ts";

/** Silence after which the page asks whether the server is still there. */
const QUIET_MS = 10_000;
/** Seconds of silence, once asked, before the connection is given up. */
const PATIENCE = 10;
/** The slowest line that still counts as one: characters a second of a large message, before compression. */
const SLOWEST = 50_000;

/**
 * Whether a connection still carries anything. One whose packets are dropped (Wi-Fi to mobile, a laptop that slept)
 * doesn't close for a quarter of an hour, and a page can't send WebSocket pings, so it asks with a message of its own.
 *
 * It counts one-second timers rather than time: after a sleep, a frozen tab or a busy page, what came in meanwhile is
 * read before the count runs out.
 */
export class Pulse {
  readonly #on: { ask: () => void; lost: () => void; hidden: () => boolean };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #answers = false;
  #asked = false;
  /** Seconds to wait for the connection to open; 0 once it has. */
  #opening = 0;
  #silent = 0;
  /** Characters on their way from the server, and to it since it last answered. */
  #coming = 0;
  #sent = 0;

  constructor(on: { ask: () => void; lost: () => void; hidden: () => boolean }) {
    this.#on = on;
  }

  /** The server answers pings: false until it says so, as an older one never does. */
  get answers(): boolean {
    return this.#answers;
  }

  opening(seconds: number) {
    this.stop();
    this.#opening = seconds;
    this.#next();
  }

  stop() {
    clearTimeout(this.#timer);
    this.#answers = this.#asked = false;
    this.#opening = this.#silent = this.#coming = this.#sent = 0;
  }

  heard(message: ServerMessage) {
    if (message.type === "pong") {
      this.#answers = true;
      this.#asked = false;
      this.#sent = 0;
    }
    this.#coming = message.type === "coming" ? message.size : 0;
    this.#silent = 0;
    this.#next();
  }

  /** Asks now, unless an answer is still due. sent: the size of a message that goes before the question. */
  check(sent = 0) {
    if (!this.#answers) return;
    this.#sent += sent;
    if (this.#asked) return;
    this.#asked = true;
    this.#silent = 0;
    this.#on.ask();
    this.#next();
  }

  #next() {
    clearTimeout(this.#timer);
    if (this.#opening || this.#asked || this.#coming) this.#timer = setTimeout(() => this.#tick(), 1000);
    // A page nobody sees asks when it's back in view, so it doesn't keep a phone awake.
    else if (this.#answers) this.#timer = setTimeout(() => !this.#on.hidden() && this.check(), QUIET_MS);
  }

  #tick() {
    this.#silent += 1;
    if (this.#silent < (this.#opening || PATIENCE + (this.#coming + this.#sent) / SLOWEST)) return this.#next();
    this.stop();
    this.#on.lost();
  }
}
