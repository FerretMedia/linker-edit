import type { AppState, ClientMessage, FolderListing, GraphicView, HistoryEntry, LibrarySort, LibraryView, ResolveLibrary, ServerMessage, SkillImportResult } from "#shared/protocol.ts";
import { applyServerMessage } from "./appState.ts";
import type { Host } from "./host.ts";
import { Pulse } from "./pulse.ts";
import type { SkillImport } from "./skillFiles.ts";

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error";
}

const TOAST_MS = 6000;
const LOST = "Lost the connection to the Linker-Edit server.";
/** Seconds to open a connection. One to another computer is held by this one's server while it tries two ways there. */
const OPEN_WITHIN = { direct: 10, passedOn: 30 };

/**
 * The state with a project list that isn't deeply reactive: it's only ever replaced whole, and reading thousands of
 * threads through proxies costs more than drawing them.
 */
function withRawProjects(state: AppState): AppState {
  let projects = $state.raw(state.projects);
  return {
    ...state,
    get projects() {
      return projects;
    },
    set projects(next) {
      projects = next;
    },
  };
}

/** One WebSocket to a machine's server, reconnecting; the server owns all state. */
export class ServerConnection {
  state = $state<AppState | null>(null);
  connected = $state(false);
  /** Null until the history panel first asks for it. */
  history = $state<{ projectId: string; entries: HistoryEntry[] } | null>(null);
  /** A project's PROJECT.md; null until the project file panel first asks for it. */
  projectFile = $state<{ projectId: string; file: string; text: string } | null>(null);
  /** A graphic project's newest graphic; null until its panel first asks for it. */
  graphic = $state<{ projectId: string; graphic: GraphicView | null } | null>(null);
  /** Null until the add-project dialog asks for it. */
  library = $state<ResolveLibrary | { error: string } | null>(null);
  /** The library page's library, while the page is open. */
  libraryView = $state<LibraryView | null>(null);
  toasts = $state<Toast[]>([]);
  /** A message the server didn't send to the agent, to put back in the composer. */
  onRefused: ((threadId: string, text: string) => void) | null = null;
  /** A message lost with the connection it was sent on, to put back in the composer. */
  onUnsent: ((threadId: string, text: string) => void) | null = null;
  /** Web mode: checks the session before connecting again, as a browser hides why a socket was refused. */
  beforeReconnect: (() => Promise<void>) | null = null;
  /** The thread to open on each connect; null leaves it to the server. */
  wantThread: (() => string | null) | null = null;
  /** The first snapshot after each connect. */
  onConnected: ((state: AppState) => void) | null = null;
  readonly host: Host;
  /** Only the page's own server: its restart into a new release brought new page code with it. */
  readonly #reloads: boolean;
  #socket: WebSocket | null = null;
  #lost: () => void = () => {};
  readonly #pulse = new Pulse({
    ask: () => this.#socket?.send(JSON.stringify({ type: "ping" } satisfies ClientMessage)),
    lost: () => this.#lost(),
    hidden: () => document.hidden,
  });
  /** Messages to the agent the server hasn't said arrived, by id. */
  #unsent = new Map<string, { threadId: string; text: string }>();
  #fresh = false;
  /** The server's version when this page connected; a restart into a new release reloads the page. */
  #version: string | null = null;
  #toastId = 0;
  #folderRequest = 0;
  #folderReplies = new Map<number, (listing: FolderListing | { error: string }) => void>();
  #sortReplies = new Map<number, (sort: LibrarySort | { error: string }) => void>();
  #importReplies = new Map<number, (result: SkillImportResult | { error: string }) => void>();

  constructor(host: Host, options: { reloads?: boolean } = {}) {
    this.host = host;
    this.#reloads = options.reloads ?? false;
  }

  connect() {
    if (this.#socket && this.#socket.readyState <= WebSocket.OPEN) return;
    const thread = this.wantThread?.();
    const { url, protocols } = this.host.ws(`/ws?meta=patch&projects=patch&items=tail${thread ? `&thread=${encodeURIComponent(thread)}` : ""}`);
    const socket = new WebSocket(url, protocols);
    this.#socket = socket;
    this.#pulse.opening(url.includes("/machines/") ? OPEN_WITHIN.passedOn : OPEN_WITHIN.direct);
    socket.onopen = () => {
      this.#pulse.stop();
      this.connected = true;
      this.#fresh = true;
    };
    const closed = () => {
      // Closed by disconnect(): nothing to reconnect.
      if (this.#socket !== socket) return;
      this.#pulse.stop();
      this.connected = false;
      this.#failReplies();
      setTimeout(() => {
        if (this.#socket !== socket) return;
        void (this.beforeReconnect?.() ?? Promise.resolve()).finally(() => this.#socket === socket && this.connect());
      }, 1000);
    };
    socket.onclose = closed;
    this.#lost = () => {
      // The browser waits for the other end's goodbye before it says a socket is closed.
      socket.onclose = socket.onmessage = socket.onopen = null;
      socket.close();
      closed();
    };
    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      const message = JSON.parse(event.data as string) as ServerMessage;
      this.#pulse.heard(message);
      if (message.type === "pong") {
        // Newest first, as each goes before what's in the composer.
        if (this.#fresh) for (const [id, { threadId }] of [...this.#unsent].reverse()) this.send({ type: "recall", threadId, id });
      } else if (message.type === "sent") {
        const unsent = this.#unsent.get(message.id);
        this.#unsent.delete(message.id);
        if (unsent && !message.arrived) this.#giveBack(unsent);
      } else if (message.type === "history") this.history = { projectId: message.projectId, entries: message.entries };
      else if (message.type === "project_file") this.projectFile = { projectId: message.projectId, file: message.file, text: message.text };
      else if (message.type === "graphic") this.graphic = { projectId: message.projectId, graphic: message.graphic };
      else if (message.type === "library") this.library = message.library;
      else if (message.type === "library_view") this.libraryView = message.view;
      else if (message.type === "folders") {
        this.#folderReplies.get(message.requestId)?.(message.listing);
        this.#folderReplies.delete(message.requestId);
      } else if (message.type === "library_sorted") {
        this.#sortReplies.get(message.requestId)?.(message.sort);
        this.#sortReplies.delete(message.requestId);
      } else if (message.type === "skills_imported") {
        this.#importReplies.get(message.requestId)?.(message.result);
        this.#importReplies.delete(message.requestId);
      }
      else if (message.type === "refused") this.onRefused?.(message.threadId, message.text);
      else if (message.type === "toast") this.toast(message.text, message.tone);
      else {
        if (message.type === "snapshot") {
          // This page's code came from the old version. Another computer's or a web address's page doesn't come
          // from that computer, so reloading wouldn't update it.
          if (this.#version !== null && message.state.version !== this.#version && this.#reloads) {
            location.reload();
            return;
          }
          this.#version = message.state.version;
        }
        const next = applyServerMessage(this.state, message);
        this.state = next && message.type === "snapshot" ? withRawProjects(next) : next;
        if (message.type === "snapshot" && this.#fresh && this.state) {
          this.#fresh = false;
          this.onConnected?.(this.state);
        }
      }
    };
  }

  /** Leaving a machine: closes the socket for good and forgets its state. */
  disconnect() {
    const socket = this.#socket;
    this.#socket = null;
    this.#pulse.stop();
    socket?.close();
    this.#failReplies();
    this.connected = false;
    this.#version = null;
    this.state = null;
    this.history = null;
    this.projectFile = null;
    this.graphic = null;
    this.library = null;
    this.libraryView = null;
  }

  send(message: ClientMessage) {
    const threadId = this.state?.threadId;
    const typed = message.type === "send" && threadId ? { threadId, text: message.text } : null;
    // A socket still connecting throws, which in an effect takes the whole app down.
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      if (typed) this.#giveBack(typed);
      return;
    }
    // An older server wouldn't say whether it arrived.
    if (message.type === "send" && typed && this.#pulse.answers) {
      const id = crypto.randomUUID();
      this.#unsent.set(id, typed);
      message = { ...message, id };
    }
    const data = JSON.stringify(message);
    this.#socket.send(data);
    this.#pulse.check(data.length);
  }

  #giveBack({ threadId, text }: { threadId: string; text: string }) {
    this.onUnsent?.(threadId, text);
    this.toast("The connection dropped before your message was sent. It's back in the composer.", "error");
  }

  /** Asks whether the server is still there, as when the page is back in view or on a network. */
  check() {
    this.#pulse.check();
  }

  /** The folders in a folder on the server's computer; an empty path is its home folder. */
  browseFolders(path: string): Promise<FolderListing | { error: string }> {
    if (this.#socket?.readyState !== WebSocket.OPEN) return Promise.resolve({ error: "Not connected to the Linker-Edit server." });
    const requestId = ++this.#folderRequest;
    return new Promise((resolve) => {
      this.#folderReplies.set(requestId, resolve);
      this.send({ type: "browse_folders", requestId, path });
    });
  }

  /** The folders inside an assets folder on the server's computer, each with the kind it looks like. */
  sortLibraryFolder(path: string): Promise<LibrarySort | { error: string }> {
    if (this.#socket?.readyState !== WebSocket.OPEN) return Promise.resolve({ error: "Not connected to the Linker-Edit server." });
    const requestId = ++this.#folderRequest;
    return new Promise((resolve) => {
      this.#sortReplies.set(requestId, resolve);
      this.send({ type: "library_sort_folder", requestId, path });
    });
  }

  /** Imports skills into a brand's, sub-brand's or series' (id), or your own (null). */
  importSkills(id: string | null, from: SkillImport): Promise<SkillImportResult | { error: string }> {
    if (this.#socket?.readyState !== WebSocket.OPEN) return Promise.resolve({ error: "Not connected to the Linker-Edit server." });
    if (!("files" in from) && !this.state?.skillsFromGit) return Promise.resolve({ error: `Update Linker-Edit on ${this.state?.computer ?? "that computer"} to import skills from Git.` });
    const requestId = ++this.#folderRequest;
    return new Promise((resolve) => {
      this.#importReplies.set(requestId, resolve);
      this.send(
        "files" in from
          ? { type: "import_skills", requestId, id, files: from.files }
          : "git" in from
            ? { type: "import_skills_from_git", requestId, id, url: from.git }
            : { type: "update_skills_from_git", requestId, id },
      );
    });
  }

  toast(text: string, tone: "info" | "error") {
    const id = ++this.#toastId;
    this.toasts = [...this.toasts.filter((toast) => toast.text !== text), { id, text, tone }];
    setTimeout(() => this.dismiss(id), TOAST_MS);
  }

  dismiss(id: number) {
    this.toasts = this.toasts.filter((toast) => toast.id !== id);
  }

  /** Answers every folder request still waiting, as no reply will come on a closed socket. */
  #failReplies() {
    for (const reply of this.#folderReplies.values()) reply({ error: LOST });
    this.#folderReplies.clear();
    for (const reply of this.#sortReplies.values()) reply({ error: LOST });
    this.#sortReplies.clear();
    for (const reply of this.#importReplies.values()) reply({ error: LOST });
    this.#importReplies.clear();
  }
}
