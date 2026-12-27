// Messages exchanged between the local server and the browser UI over /ws.
// The mobile apps read them too, through their Kotlin core (packages/mobile-core): after a change, run
// RECORD_IPAD_FIXTURES=1 npm test -- scripts/ipad-fixtures.test.ts and push, so its CI decodes the new messages.

import type { GimpStatus } from "@linker-edit/gimp-mcp/gimp.ts";
import type { GraphicPreset } from "@linker-edit/gimp-mcp/presets.ts";
import type { ProjectsPatch } from "./project-list.ts";
import type { Channel } from "./release-name.ts";

export { GRAPHIC_PRESETS, type GraphicPreset } from "@linker-edit/gimp-mcp/presets.ts";
export type { GimpStatus } from "@linker-edit/gimp-mcp/gimp.ts";

export type Provider = "claude" | "codex" | "antigravity";

/** Like T3 Code's provider status: turned off, still being checked, signed in, signed out, not installed, or not working. */
type AgentState = "checking" | "ready" | "signed_out" | "not_installed" | "error" | "disabled";

export type AgentInstallPhase = "idle" | "downloading" | "extracting" | "verifying" | "error";

/** Managed on-demand installation state for a non-bundled agent, in Settings → Agents. */
export interface AgentInstall {
  phase: AgentInstallPhase;
  /** 0..100 while downloading when totalBytes is known; null otherwise. */
  percent: number | null;
  downloadedBytes?: number;
  totalBytes?: number | null;
  /** Version of Linker-Edit's managed copy in toolsDir, if installed. */
  installedVersion: string | null;
  /** Newest release available to install or update to, when known. */
  availableVersion: string | null;
  /** True when this computer's OS/arch can install or update automatically. */
  canInstall: boolean;
  /** True when Linker-Edit has a managed copy on disk that Remove can delete. */
  canRemove: boolean;
  /** Error or status detail for the user. */
  message?: string;
}

/** True while an agent's managed installer is downloading, extracting, or verifying a release. */
export function isAgentInstalling(install?: AgentInstall): boolean {
  return install?.phase === "downloading" || install?.phase === "extracting" || install?.phase === "verifying";
}

/** A model an agent's CLI offers, as its check reads it. */
export interface AgentModel {
  id: string;
  name: string;
  /** The efforts it takes, as its CLI names them: Claude's effort, Codex's reasoning effort, Antigravity's thought level. Empty when it has none. */
  efforts: string[];
  /** The effort it runs at when none is picked; missing when the CLI doesn't say, as Claude's doesn't. */
  defaultEffort?: string;
  /** The model the CLI runs when none is picked. */
  isDefault?: boolean;
}

/** A thread's model and effort; a missing one is the agent's default. */
export interface ModelChoice {
  model?: string;
  effort?: string;
}

export interface ModelSelection extends ModelChoice {
  provider: Provider;
}

/** An agent on this computer, for Settings → Agents and the composer's picker. */
export interface AgentStatus {
  provider: Provider;
  state: AgentState;
  /** True when the agent ships with Linker-Edit (Claude, Codex); false when installed separately (Antigravity). Missing from older servers. */
  bundled?: boolean;
  /** Its CLI's version, once a check read it. */
  version: string | null;
  /** Who it's signed in as; null when signed out or not known. */
  account: { email?: string; plan?: string } | null;
  /** What to do next, or what went wrong. */
  message?: string;
  /** The command that signs its CLI in, run in a terminal. */
  signIn: string;
  /** signIn by the full path of the CLI Linker-Edit runs, for a computer without it on PATH. */
  signInFullPath?: string;
  /** When the last check finished, as an ISO date. */
  checkedAt: string | null;
  /** Managed on-demand installer state for non-bundled agents. Missing for bundled agents and older servers. */
  install?: AgentInstall;
  /** The models its last good check listed; empty until one has. Missing from older servers. */
  models?: AgentModel[];
  /** What its new threads start with, from Settings → Agents. Missing from older servers. */
  newThreads?: ModelChoice;
  /** Model ids left out of the composer's menu; it still shows the new-thread model and the open thread's. Missing from older servers. */
  hiddenModels?: string[];
  /** Model ids starred to the top of the composer's menu, in the order they were starred. Missing from older servers. */
  favoriteModels?: string[];
}

/**
 * Like T3 Code's runtime modes. "auto" (the default) is full access: everything allowed runs without asking.
 * "ask" is supervised: Resolve changes, scripts and file edits wait for the user. What the policy refuses,
 * it refuses in both.
 */
export type ApprovalMode = "ask" | "auto";

/** Like T3 Code: a message sent while the agent works steers its turn, or waits in the queue for a turn of its own. */
export type FollowUp = "steer" | "queue";

/** A message waiting for the running turn to end; it starts the next turn, one per turn. */
export interface QueuedMessage {
  id: string;
  text: string;
}

export type ToolStatus = "running" | "done" | "error";

export type ChatItem =
  /** steer: sent while the agent worked, and whether it has read it yet; unread once it never will. */
  | { id: string; kind: "user"; text: string; steer?: "waiting" | "read" | "unread" }
  | { id: string; kind: "assistant"; text: string }
  | {
      id: string;
      kind: "tool";
      name: string;
      input: unknown;
      status: ToolStatus;
      output?: string;
    }
  | { id: string; kind: "notice"; text: string; tone: "info" | "error" };

export type ResolveStatus =
  | { state: "checking" }
  | {
      state: "connected";
      product: string;
      version: string;
      project: string | null;
      /** Resolve's unique id for the open project; null when none is open or Resolve doesn't say. */
      projectId: string | null;
      /** The project library the open project lives in. */
      database: ResolveDatabase | null;
      timeline: string | null;
    }
  | { state: "not_running" }
  | { state: "unreachable"; hint: string }
  | { state: "blocked"; hint: string }
  | { state: "setup_needed"; hint: string };

/** A project library as Resolve's GetCurrentDatabase() reports it. */
export interface ResolveDatabase {
  /** "Disk" or "PostgreSQL" in Resolve's documentation; anything else is treated as a cloud library. */
  type: string;
  name: string;
  /** PostgreSQL server address. */
  host?: string;
}

/**
 * Which Resolve project a Linker-Edit project belongs to. Only what is the same on every machine,
 * so it can be committed and shared; see LocalLink for the rest.
 */
export interface ResolveLink {
  kind: "local" | "network" | "cloud";
  name: string;
  /** Resolve's unique project id once Linker-Edit has seen the project open; null before. */
  projectId: string | null;
}

/** This machine's side of a link: where to find the project, never committed. */
export interface LocalLink {
  database?: ResolveDatabase;
  /** Project Manager folders down to the project. */
  folder?: string[];
}

export interface ThreadSummary extends ThreadSidebarState {
  id: string;
  title: string;
  /** ISO 8601. */
  updatedAt: string;
  archived: boolean;
  busy: boolean;
  /** An approval or a question is waiting for the user. */
  waiting: boolean;
}

/**
 * What a project is: a video, edited in its Resolve project; a brand's, sub-brand's or series' setup threads, where
 * the agent studies example videos and finished projects and writes the brief; a graphic, such as a thumbnail, made in
 * GIMP; a graphic design, made in a Figma file; or the chats, threads without a project, in one project each computer
 * makes on first use. Only a video has a Resolve project. What differs per kind is in shared/project-kind.ts.
 */
export type ProjectKind = "video" | "setup" | "graphic" | "design" | "chat";

export interface ProjectSummary extends ProjectSidebarState {
  id: string;
  name: string;
  kind: ProjectKind;
  /** The project's working folder: its edit history, notes and exports. */
  dir: string;
  /** Null for a project added without a Resolve project, until it is linked in Project settings. */
  link: ResolveLink | null;
  local: LocalLink;
  /** Its Resolve project is the one open in Resolve now. */
  open: boolean;
  /** Newest first, archived ones included. */
  threads: ThreadSummary[];
  /** Whether kind is "setup", for pages of older releases, such as an older web address, which read only this. */
  setup: boolean;
  /** Its agent makes the first cut without asking: its own choice, or its brand's, sub-brand's or series'. */
  autonomous: boolean;
  /** Only for a project on Google Drive that this computer mirrors. Missing from older servers. */
  sync?: DriveSync;
  /** Only for a graphic design project: its Figma file, null until it has one. */
  figma?: FigmaLink | null;
  /** Its folder on Google Drive, for a project there. Missing from older servers. */
  drive?: { folderId: string };
}

/** A Linker-Edit project on Google Drive, found in Linker-Edit/<brand>/<sub-brand>/<series>/ there. */
export interface DriveProject {
  folderId: string;
  name: string;
  /** The folders of the brand, sub-brand and series it is in, root first: what it is in on every computer. */
  place: string[];
  /** This computer's copy of it; null when it is only on Drive here. */
  projectId: string | null;
}

export interface DriveProjects {
  /** Looking at Drive now. */
  listing: boolean;
  /** Why the last look at Drive failed, worded for the user. */
  problem: string | null;
  projects: DriveProject[];
}

/** How a mirrored project's sync with Google Drive stands on its computer. */
export type DriveSync =
  | { state: "synced" }
  /** Bytes moved out of what this pass moves; total is 0 until the pass knows. */
  | { state: "syncing"; done: number; total: number }
  | { state: "error"; message: string };

/** What a new video starts from. Only the title and the footage folder are needed. */
export interface VideoBrief {
  title: string;
  /** A folder on the edit computer. */
  footage: string;
  concept: string;
  script: string;
}

/** A project in the Resolve database that is open now, for adding it to Linker-Edit. */
export interface LibraryProject {
  name: string;
  folder: string[];
}

export interface ResolveLibrary {
  database: ResolveDatabase | null;
  databases: ResolveDatabase[];
  projects: LibraryProject[];
}

/**
 * Where a new project comes from. Every source but a folder makes the project a folder of its own, named after it, in
 * parent: a folder on the project's computer.
 */
export type ProjectSource =
  | { kind: "open"; parent: string }
  | { kind: "library"; name: string; folder: string[]; database: ResolveDatabase | null; parent: string }
  /** A new Resolve project, made in the database Resolve has open. Never in Blackmagic Cloud. */
  | { kind: "new"; name: string; parent: string }
  /** A working folder that already has a linker-edit.json, such as a teammate's cloned history. */
  | { kind: "folder"; dir: string }
  /**
   * A graphic in GIMP: a blank one at a preset size, or a copy of a GIMP file on the server's computer or of a template
   * of the brand, sub-brand or series it goes in (or Your own), by name. What it's copied from stays as it is.
   */
  | { kind: "graphic"; name: string; from: { preset: GraphicPreset } | { file: string } | { template: string }; parent: string }
  /** A graphic design in Figma: one of the files Linker-Edit's plugin runs in, by its id, or null for the next one. */
  | { kind: "design"; name: string; file: string | null; parent: string };

/** What a computer can be for: managing your other computers, editing graphics in GIMP, editing video in Resolve. */
export const COMPUTER_ROLES = ["manager", "graphics", "video"] as const;
export type ComputerRole = (typeof COMPUTER_ROLES)[number];

/** A graphic design project's Figma file, as Linker-Edit's plugin there names it. */
export interface FigmaLink {
  /** The id the plugin keeps in the file. */
  file: string;
  name: string;
  /** The key in the file's figma.com address; null when Figma didn't give it to the plugin. */
  key: string | null;
}

/** Linker-Edit's plugin in Figma on the server's computer, and the folder the user imports it from. */
export type FigmaStatus =
  | { state: "no_plugin"; folder: string }
  | { state: "connected"; folder: string; files: { file: string; name: string }[] };

/** A GIMP file new graphics start from: one of Your own templates, or a brand's, sub-brand's or series'. */
export interface TemplateSummary {
  /** Its file name without .xcf, which Add project and the agent know it by. */
  name: string;
  /** Where it is, on the server's computer. */
  file: string;
  /** Its preview, which the server serves, and the template's size; null until GIMP has rendered it. */
  preview: { url: string; width: number; height: number } | null;
  /** What GIMP said when it couldn't render the preview, until the file changes. */
  previewFailed?: string;
}

/** A graphic project's newest graphic, for its panel. */
export interface GraphicView {
  /** graphics/<name>.xcf. */
  name: string;
  /** Its latest render, which the server serves; null before the first. */
  render: { url: string; renderedAt: string } | null;
  /**
   * The user opened it in their own GIMP, and the agent or a restore from the history changed it after that. GIMP
   * doesn't load a file again by itself, so saving there would undo that change.
   */
  outdatedInGimp: boolean;
  /**
   * Only in a project that changes a template itself (Edit template): the template's file, and its copies from before
   * each turn and each Open in GIMP, newest first, to put one back.
   */
  template?: { file: string; backups: { name: string; savedAt: string }[] };
}

/** One folder in a FolderListing. */
export interface FolderEntry {
  name: string;
  /** Holds a linker-edit.json, so it can be added as a project folder. */
  isProject: boolean;
}

/** The folders inside one folder on the server's computer, for picking a path without typing it all. */
export interface FolderListing {
  /** Absolute, ending in a separator, such as C:\Users\you\. */
  dir: string;
  isProject: boolean;
  entries: FolderEntry[];
  /**
   * The names of the files in it, shown greyed out so you can see what a folder holds before choosing it.
   * Missing from older servers.
   */
  files?: string[];
  /** The drives on Windows, or / elsewhere: where to jump from the picker. */
  roots: string[];
  home: string;
}

export interface ApprovalRequest {
  id: string;
  tool: string;
  input: unknown;
  /** The call deletes something, in Resolve or on disk, and asks in every mode. */
  deletes?: true;
}

interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/** Claude's AskUserQuestion, waiting for the user. */
export interface QuestionRequest {
  id: string;
  questions: Question[];
}

/** Keyed by question text: the chosen labels joined by ", ", or what the user typed. */
export type Answers = Record<string, string>;

export type ClipChange = "added" | "removed" | "trimmed" | "moved" | "changed";

/** A clip on a history strip, or a run of untouched clips folded into a count. */
export type StripTile =
  | {
      kind: "clip";
      name: string;
      /** Media pool item id, for its thumbnail at /media/<id>; null for titles and generators. */
      media: string | null;
      image: boolean;
      change: ClipChange | null;
      /** Seconds a clip moved, or its change in length when trimmed. */
      delta?: number;
    }
  | { kind: "more"; count: number };

/** A timeline's video clips in a save: all of them for a new timeline, the changed ones in context otherwise. */
export interface TimelineStrip {
  /** Resolve's timeline id, for previewing it. */
  id: string;
  name: string;
  state: "new" | "changed";
  tiles: StripTile[];
}

/** One save in the workspace's edit history, newest first. */
export interface HistoryEntry {
  commit: string;
  /** ISO 8601. */
  date: string;
  author: string;
  /** The agent that made the change; null for the user's own changes in Resolve. */
  agent: Provider | null;
  subject: string;
  prompt: string | null;
  actions: string[];
  changes: string[];
  /** The Linker-Edit thread the agent's turn ran in; null for other saves. */
  thread: string | null;
  timelines: TimelineStrip[];
  /**
   * In a graphic project: the graphics the save changed, by name. Each one's render in it is at
   * /graphic/<project id>/<commit>/<name>.png.
   */
  graphics: string[];
}

export type MediaKind = "video" | "image" | "audio" | "unsupported" | "missing";

/** A clip as the quick preview plays it. Times are seconds from the timeline's start. */
export interface PlayableClip {
  name: string;
  track: number;
  start: number;
  end: number;
  /** Seconds into the source where the clip starts. */
  offset: number;
  /** Playback speed, 1 for normal. */
  rate: number;
  /** Media pool item id, played from /media/<id>; null for titles and generators. */
  media: string | null;
  kind: MediaKind;
  /** Resolve's transform and opacity values that differ from the defaults (ZoomX, Pan, Opacity…). */
  look: Record<string, number | boolean>;
}

/** A timeline the browser can play straight from its media, without rendering. */
export interface PlayableTimeline {
  id: string;
  name: string;
  /** The save it comes from; null for the timeline as it is in Resolve now. */
  commit: string | null;
  fps: number;
  width: number;
  height: number;
  duration: number;
  video: PlayableClip[];
  audio: PlayableClip[];
  markers: { time: number; color: string; name: string }[];
  /** For an AI timeline as Resolve has it now: the main timeline it's a new version of, which it can replace. */
  replaces?: { id: string; name: string };
}

interface PreviewTimeline {
  id: string;
  name: string;
}

/** A small render of one timeline, made by Resolve and played in the preview panel. */
export type PreviewState =
  | { state: "idle" }
  /** The timeline is null until Resolve picks up the job. */
  | { state: "rendering"; timeline: PreviewTimeline | null; percent: number }
  | {
      state: "ready";
      timeline: PreviewTimeline;
      url: string;
      renderedAt: string;
      /** Resolve was changed through Linker-Edit after this render. */
      outdated: boolean;
    }
  | { state: "error"; message: string };

/** How full the agent's context was after its latest request. Claude only: Codex and Antigravity report no window. */
export interface ContextUsage {
  usedTokens: number;
  /** Null until the turn's result reports the model's window. */
  maxTokens: number | null;
  /** When Claude's prompt cache expires; a turn after that rereads the whole chat uncached. ISO 8601. */
  cacheExpiresAt: string | null;
}

/** Below this, rereading a chat after its cache expired is cheap, so compacting isn't suggested. As in T3 Code. */
export const COMPACT_SUGGESTION_MIN_TOKENS = 200_000;

/** Speech-to-text work on this machine. Percent is null while unpacking; Whisper itself reports no progress. */
export type TranscriptionStatus =
  /** ready: whether the speech engine is downloaded; left out while unknown. */
  | { state: "idle"; ready?: boolean }
  | { state: "preparing"; step: string; percent: number | null }
  | { state: "transcribing"; file: string; done: number; total: number };

/** Opening this app from the user's other devices through Tailscale Serve. */
export type RemoteAccess =
  | { state: "checking" }
  /** Tailscale isn't installed, running or logged in here; hint says what to do. */
  | { state: "unavailable"; hint: string }
  /** problem is why turning it on failed or can't work yet, which may include a link. */
  | { state: "off"; url: string; problem: string | null }
  | { state: "switching"; url: string }
  /** Only devices logged in to Tailscale as owner get in. */
  | { state: "on"; url: string; owner: string };

/** The Linker account (linker.cool) signed in on this computer. Optional: Linker-Edit works without one. */
export type LinkerAccount =
  /** problem is why the last sign-in failed or ended, worded for the user. */
  | { state: "signed_out"; problem: string | null }
  /** Waiting for the browser to come back from Linker. */
  | { state: "signing_in" }
  | {
      state: "signed_in";
      name: string;
      email: string | null;
      picture: string | null;
      /** The Linker plan's name (Free, Pro, Max…); null when Linker didn't say. */
      plan: string | null;
      /** Linker's dashboard. */
      appUrl: string;
    };

/** The Google account whose Drive keeps the projects, signed in on this computer. */
export type GoogleDrive =
  /** This build has no Google OAuth client, so it can't sign in to Google. */
  | { state: "not_set_up" }
  /** problem is why the last sign-in failed or ended, worded for the user. */
  | { state: "signed_out"; problem: string | null }
  /** Waiting for the browser to come back from Google. */
  | { state: "signing_in" }
  | { state: "signed_in"; email: string; name: string | null };

/**
 * What GET /api/hello answers, which is how a page or another computer recognizes Linker-Edit. protocol is raised
 * only for a change that breaks a page of another version talking to this server (your own web address).
 */
export interface Hello {
  app: "linker-edit";
  name: string;
  version: string;
  protocol: number;
}

export const PROTOCOL_VERSION = 1;

/** Another of the user's computers that runs Linker-Edit with remote access on. */
export interface Computer {
  name: string;
  url: string;
  version: string;
  /** How it's reached: Tailscale (the default for older servers) or Linker Connect. */
  via?: "tailscale" | "linker";
  /** False for a Linker Connect computer that isn't reachable now. */
  online?: boolean;
}

/** One of the edit computers linked to your Linker account (at most LinkerConnect.limit). */
export interface LinkedComputer {
  id: string;
  name: string;
  /** https://edit-….linker.cool; null for a computer linked for Tailscale only, without a tunnel. */
  url: string | null;
  /** Its Tailscale remote access address (https://studio.tail1234.ts.net:8443) while that's on; null otherwise. */
  tailnetUrl: string | null;
  /** Whether its tunnel is connected now; null when Linker couldn't tell. */
  online: boolean | null;
  linkedAt: string;
  lastSeenAt: string | null;
}

/**
 * How a Linker Connect device stays signed in: Linker-Edit's window with a cookie, or a native app (the iPad app)
 * with a Bearer token.
 */
export type ConnectDeviceKind = "cookie" | "native";

/** A device that opened this computer through Linker Connect, and can be signed out. */
export interface ConnectDevice {
  id: string;
  name: string;
  kind: ConnectDeviceKind;
  createdAt: string;
  lastSeenAt: string;
}

/**
 * Linker Connect, like T3 Connect: this computer gets its own address at Linker, through a Cloudflare Tunnel,
 * and your other computers signed in to the same Linker account open it from anywhere.
 */
export interface LinkerConnect {
  /**
   * signed_out: sign in with Linker first. off. starting: linking, downloading cloudflared or connecting.
   * on: linked, with the tunnel running.
   */
  state: "signed_out" | "off" | "starting" | "on";
  /** "Use the tunnel": off links this computer for Tailscale only, with no address at Linker. */
  tunnel: boolean;
  /** This computer's address once linked with the tunnel. */
  url: string | null;
  /** While on: whether the tunnel is connected to Cloudflare right now. */
  connected: boolean;
  /** What starting is doing, such as "Downloading cloudflared · 40%". */
  step: string | null;
  /** Why it isn't on, or what went wrong last, worded for the user. */
  problem: string | null;
  /** This computer's id at Linker, to find it among computers. */
  computerId: string;
  /** Your linked computers, this one included when linked; null until looked up. */
  computers: LinkedComputer[] | null;
  /** How many computers one Linker account can link. */
  limit: number;
  /** Linking stopped because the limit is reached: remove one of computers first. */
  atLimit: boolean;
  /** Devices signed in to this computer through Linker Connect. */
  devices: ConnectDevice[];
}

/**
 * One of the user's computers in the desktop app's sidebar, like a T3 Code environment: its projects show next to
 * this computer's, and their threads run there. GET /api/machines lists them, this computer first.
 */
export interface Machine {
  /** "this" for this computer; a Linker Connect computer's id; "tailscale-<host>" for one found over Tailscale only. */
  id: string;
  name: string;
  /** Its Linker-Edit's version; "" when it didn't answer. */
  version: string;
  /** How this computer reaches it. */
  via: "this" | "linker" | "tailscale";
  /** Whether it answered just now. */
  online: boolean;
  /**
   * Where the page reaches its server, as a path on this computer's server: "" for this computer, "/machines/<id>"
   * for the others, which this computer's server passes on with its own sign-in (server/machines.ts).
   */
  base: string;
}

/** GET /api/machines. */
export interface Machines {
  machines: Machine[];
}

/** Where a project is with Google Drive on this computer; until Drive sync lands, no project has one. */
type MirrorState = "cloud" | "downloading" | "mirrored" | "error";

/** GET /api/storage: this computer's disks, and the space each project takes on it. */
export interface ComputerStorage {
  /** This computer's id at Linker (LinkerConnect.computerId); "" in builds without Linker Connect. */
  computerId: string;
  /** Every disk that holds a project, and the one with Linker-Edit's own data. */
  disks: { path: string; label: string; totalBytes: number; freeBytes: number }[];
  /** Largest first. localBytes is null when the project's folder isn't there, as on a drive that's unplugged. */
  projects: { projectId: string; name: string; localBytes: number | null; cloudBytes: number | null; mirror: MirrorState | null }[];
  measuredAt: string;
}

/**
 * GET /api/machines/storage?id=<machine>: a computer's storage as this computer's server got it. One that doesn't
 * answer shows the last report it gave, with why.
 */
export type StorageCard =
  | { state: "fresh"; report: ComputerStorage }
  | { state: "stale"; report: ComputerStorage; problem: string }
  | { state: "none"; problem: string };

/** GET /api/computers: this computer's name, and the user's other computers found over Tailscale. */
export interface Computers {
  name: string;
  /** This computer's Linker-Edit; missing from older ones. */
  version?: string;
  others: Computer[];
  /** Added by the desktop app: this computer's own Linker-Edit address. */
  home?: string;
}

/**
 * What the first desktop apps told their pages about an update; the preload still offers it to pages of older
 * Linker-Edits on the user's other computers. "ready" installs on restart; "download" means download it by hand.
 */
export type DesktopUpdate = { version: string; state: "ready" } | { version: string; state: "download"; url: string };

/**
 * Where the installed desktop app is with its own updates. desktop/update-state.ts moves it from one status to the
 * next; the app's server passes it on to every page, so another of the user's computers shows its own.
 */
export interface DesktopUpdateState {
  status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "error";
  /** The releases it updates to: the installed version's channel, or the one chosen in Settings. */
  channel: Channel;
  /** The version running now. */
  currentVersion: string;
  /** The newest release, once a check found one. */
  availableVersion: string | null;
  /** The release downloaded and ready to install on restart. */
  downloadedVersion: string | null;
  /** While downloading. */
  percent: number | null;
  /** What's new in the available release, a few short lines. */
  notes: string[];
  /** When the last check finished, as an ISO date. */
  checkedAt: string | null;
  /** What went wrong, for the "error" status, or an install that failed with an update still downloaded. */
  error: string | null;
  /**
   * The release page, when the app can't install it by itself, such as a Mac app run from its disk image: the
   * update is downloaded by hand.
   */
  downloadUrl: string | null;
  /** An install of this version was started, but the app came back on the old version. */
  notApplied: string | null;
}

/** AppMeta.appUpdate: the desktop app's update state, plus what this Linker-Edit is doing about it. */
export interface AppUpdate extends DesktopUpdateState {
  /** The user asked to restart to update while Linker-Edit was busy with Resolve; it restarts once it's done. */
  waiting: boolean;
}

/** Where this computer's Linker-Edit keeps things, for the settings page. Set in linker-edit.config.json. */
export interface ComputerSetup {
  /** The config file the paths come from; it may not exist yet. */
  configFile: string;
  folders: { projects: string; previews: string; transcripts: string; tools: string };
  /** Resolve's own MCP server program, found or configured; null when this computer has none. */
  resolveMcp: string | null;
}

export interface AppMeta {
  projects: ProjectSummary[];
  /** The thread this client is looking at; null when there are no projects. */
  threadId: string | null;
  projectId: string | null;
  provider: Provider;
  /** The open thread's model and effort; null is the agent's default. Missing from older servers. */
  model?: string | null;
  effort?: string | null;
  /** The agent new threads start with. */
  defaultProvider: Provider;
  /** Each agent's status, in the order they're listed. Missing from older servers. */
  agents?: AgentStatus[];
  approvalMode: ApprovalMode;
  /** This computer's threads settle by themselves after this many days without activity; null never. */
  autoSettleAfterDays: number | null;
  /** What a message sent while the agent works does. Missing from older servers, which drop it. */
  followUp?: FollowUp;
  /** This thread's turn is running. */
  busy: boolean;
  approvals: ApprovalRequest[];
  /** This thread's queued messages, the next one first. Missing from older servers. */
  queue?: QueuedMessage[];
  /** Missing from older servers. */
  questions?: QuestionRequest[];
  resolve: ResolveStatus;
  /**
   * What the user said this computer is for, at least one role. A role that's off leaves its part of Linker-Edit out
   * here, and this computer's projects of its kinds out of the list. Missing from older servers, which do everything.
   */
  roles?: ComputerRole[];
  version: string;
  /** A newer Linker-Edit on npm, or null. For `npx linker-edit`; the desktop app has appUpdate instead. */
  update: string | null;
  /** The updates of the desktop app this Linker-Edit runs in; null when it isn't one, as with `npx`. */
  appUpdate: AppUpdate | null;
  /** The thread's project folder. */
  workspaceDir: string | null;
  preview: PreviewState;
  context: ContextUsage | null;
  /** Why a message in this thread can't go to the agent right now; null when it can. */
  blocked: {
    message: string;
    canOpen: boolean;
    /** A message goes anyway: it opens the thread's project in Resolve first. */
    canSend?: boolean;
    /** Another device edits the project: ask it to hand the project over, or take over when it's been gone a day. */
    handoff?: "ask" | "take_over";
    /** Resolve has a project open that isn't in Linker-Edit: add it, with a folder of its own. */
    addOpen?: boolean;
  } | null;
  /** The Resolve project a message in this thread's project made Resolve leave, to open again; null when none. */
  reopen: string | null;
  /** Add project can make a new one in Resolve. Missing from older servers. */
  createsProjects?: boolean;
  /** Linker-Edit is opening this project in Resolve. */
  opening: string | null;
  /** Linker-Edit is making an AI timeline of this project its main one. */
  applying: string | null;
  transcription: TranscriptionStatus;
  remote: RemoteAccess;
  connect: LinkerConnect;
  /** The name of the computer this Linker-Edit runs on. */
  computer: string;
  /** Null in tests and builds that don't say. */
  setup: ComputerSetup | null;
  linker: LinkerAccount;
  /** Missing from older servers. */
  googleDrive?: GoogleDrive;
  /** The projects on the Google Drive signed in here; missing while signed out, and from older servers. */
  driveProjects?: DriveProjects;
  /** Every brand, sub-brand and series, brands first, each in the order it was made. */
  collections: CollectionSummary[];
  /** Linker-Edit's skills, which every project gets. Older servers listed your own here too. */
  skills?: { name: string; description: string; kind?: ProjectKind }[];
  /** Your own skills, which every project gets too, in ~/LinkerEdit/skills. Missing from older servers. */
  ownSkills?: SavedSkill[];
  /** How your own skills stand with Linker. Missing from older servers. */
  ownSkillsSync?: SkillSync;
  /** Skills can be imported and updated from Git. Missing from older servers. */
  skillsFromGit?: boolean;
  /** GIMP on this computer, for graphic projects. Missing from older servers, which make none. */
  gimp?: GimpStatus;
  /** Figma's plugin on this computer, for graphic design projects. Missing from older servers, which make none. */
  figma?: FigmaStatus;
  /** Your own templates, under every brand's. Missing from older servers, which have none. */
  templates?: TemplateSummary[];
}

export interface AppState extends AppMeta {
  items: ChatItem[];
  /** How many of the chat's items come before `items`, for clients that asked for its end only (/ws?items=tail). */
  earlier?: number;
}

export type ClientMessage =
  | LibraryClientMessage
  /**
   * compactFirst summarizes the chat before sending: for coming back after the prompt cache expired. mode, while the
   * agent works: steer its turn, as without one, or queue the message. id becomes the message's own in the chat or
   * the queue; one sent with it is answered with "sent".
   */
  | { type: "send"; text: string; compactFirst?: boolean; mode?: FollowUp; id?: string }
  /** After a dropped connection: whether that message arrived. If not, it won't be taken any more. Answered with "sent". */
  | { type: "recall"; threadId: string; id: string }
  /** Answered with "pong"; see src/lib/pulse.ts. */
  | { type: "ping" }
  /** One of the open thread's queued messages: off the queue, sent now (into the running turn if there is one), or next. */
  | { type: "queue_remove"; id: string }
  | { type: "queue_steer"; id: string }
  | { type: "queue_to_front"; id: string }
  /** Summarizes the chat so far to free context. Claude only. */
  | { type: "compact" }
  | { type: "stop" }
  /**
   * The open thread's agent, model and effort, from its next message. Without a model or effort, a switch to
   * another agent starts with that agent's choice for new threads, and the same agent keeps what it has.
   */
  | ({ type: "set_provider" } & ModelSelection)
  /** The agent new threads start with, without changing the open thread's. */
  | { type: "set_default_provider"; provider: Provider }
  /** The model and effort an agent's new threads start with. */
  | ({ type: "set_agent_defaults" } & ModelSelection)
  /** Shows or hides a model in the composer's menu; the model new threads start with can't be hidden. */
  | { type: "set_model_hidden"; provider: Provider; model: string; hidden: boolean }
  /** Stars a model to the top of the composer's menu, or unstars it. */
  | { type: "set_model_favorite"; provider: Provider; model: string; favorite: boolean }
  /** Checks again whether each agent that's on works and is signed in. */
  | { type: "check_agents" }
  /** An agent that's off can't be picked and its threads can't send; the last one on stays on. */
  | { type: "set_agent_enabled"; provider: Provider; enabled: boolean }
  /** Downloads, updates, or reinstalls a non-bundled agent into toolsDir, cancels an active install, or removes the managed copy. */
  | { type: "install_agent"; provider: Provider }
  | { type: "cancel_agent_install"; provider: Provider }
  | { type: "remove_agent_install"; provider: Provider }
  | { type: "set_approval_mode"; mode: ApprovalMode }
  | { type: "set_follow_up"; followUp: FollowUp }
  /** Days between AUTO_SETTLE_DAYS.min and max, or null to never settle threads by themselves. */
  | { type: "set_auto_settle"; days: number | null }
  | { type: "approve"; id: string; allow: boolean }
  /** Null: the user dismissed the questions without answering. */
  | { type: "answer"; id: string; answers: Answers | null }
  | { type: "refresh_resolve" }
  /** Opens AppMeta.reopen in Resolve again. */
  | { type: "reopen_previous" }
  /** What this computer is for; see AppMeta.roles. Refused when empty. */
  | { type: "set_roles"; roles: ComputerRole[] }
  | { type: "load_history" }
  /** PROJECT.md of the project in view: what the video is, kept by the agent and edited here by the user. */
  | { type: "load_project_file" }
  | { type: "save_project_file"; projectId: string; text: string }
  /** Without a timeline id, renders Resolve's current timeline. */
  | { type: "render_preview"; timelineId?: string }
  /** The user is happy with an AI timeline: it takes the main timeline's place, which is kept renamed. */
  | { type: "apply_timeline"; projectId: string; timelineId: string }
  | { type: "stop_preview" }
  | { type: "select_thread"; threadId: string }
  /** The open chat's items before this many: AppState.earlier. Answered with "earlier". */
  | { type: "load_earlier"; before: number }
  | { type: "new_thread"; projectId: string }
  /** A thread without a project, in this computer's chats. */
  | { type: "new_chat" }
  | { type: "rename_thread"; threadId: string; title: string }
  | { type: "archive_thread"; threadId: string; archived: boolean }
  | { type: "delete_thread"; threadId: string }
  /** collectionId puts the new project in a brand, sub-brand or series. */
  | { type: "add_project"; source: ProjectSource; collectionId?: string | null }
  | ({ type: "update_project"; projectId: string; name?: string; autonomous?: boolean } & ProjectSidebarChanges)
  /** Writes the brief to the project's files and has the agent of the open, empty thread make the first cut. */
  | { type: "start_video"; brief: VideoBrief }
  /** Links the project to the one open in Resolve now. */
  | { type: "relink_project"; projectId: string }
  /** Takes the project out of Linker-Edit. Its folder and its Resolve project stay. */
  | { type: "remove_project"; projectId: string }
  /** Saves the project open in Resolve, then opens this one. */
  | { type: "open_in_resolve"; projectId: string }
  /** Exports the project from Resolve to <its name>.drp in its folder, in place of the last export. */
  | { type: "export_project"; projectId: string }
  /** A project on Google Drive that another device edits: ask it for the project, or take over from one gone a day. */
  | { type: "resolve_handoff"; projectId: string; action: "ask" | "take_over" }
  /** A graphic project for the video's YouTube thumbnail, with stills of its main timeline from Resolve, and its agent at work. */
  | { type: "make_thumbnail"; projectId: string }
  /** The open graphic project's newest graphic; while its panel is open, the server sends it again after each change. */
  | { type: "load_graphic" }
  /** Opens graphics/<name>.xcf in the user's own GIMP, on the server's computer. */
  | { type: "open_in_gimp"; projectId: string; name: string }
  /** Puts back a graphic project's graphics as they were in a save of its edit history, as a new save. */
  | { type: "restore_version"; projectId: string; commit: string }
  /** Looks for GIMP again, as after the user installed it. */
  | { type: "refresh_gimp" }
  /** Links a graphic design project to one of the Figma files the plugin runs in, or to the next one for null. */
  | { type: "link_figma_file"; projectId: string; file: string | null }
  /** Deletes a template: one of Your own for a null collectionId. A template comes in by POST /api/templates. */
  | { type: "remove_template"; collectionId: string | null; name: string }
  /** Opens a graphic project that changes the template itself, made on first use, and selects its thread. */
  | { type: "edit_template"; collectionId: string | null; name: string }
  /** In such a project, puts one of the template's copies back; the template as it was is copied first. */
  | { type: "restore_template"; projectId: string; backup: string }
  | { type: "load_library" }
  /** Lists the folders in path on the server's computer; an empty path is the home folder. */
  | { type: "browse_folders"; requestId: number; path: string }
  | { type: "refresh_remote_access" }
  | { type: "set_remote_access"; enabled: boolean }
  /** Looks up the computers linked to your Linker account again. */
  | { type: "refresh_connect" }
  | { type: "set_connect"; enabled: boolean }
  /** "Use the tunnel" in Linker Connect; off links this computer for Tailscale only. */
  | { type: "set_connect_tunnel"; tunnel: boolean }
  /** Unlinks one of your computers from Linker Connect, this one or another, which frees its place. */
  | { type: "connect_unlink"; computerId: string }
  /** Signs a device out of this computer. */
  | { type: "connect_sign_out_device"; deviceId: string }
  /** Stops waiting for a Linker sign-in started in the browser (GET /api/linker/sign-in starts one). */
  | { type: "linker_cancel_sign_in" }
  | { type: "linker_sign_out" }
  /** Asks Linker again which orgs, so which brands, the person is in. */
  | { type: "refresh_brands" }
  /** Stops waiting for a Google sign-in started in the browser (GET /api/google/sign-in starts one). */
  | { type: "google_cancel_sign_in" }
  | { type: "google_sign_out" }
  /** Looks at the projects on Google Drive again. */
  | { type: "refresh_drive" }
  /** Keeps a copy of a project on Google Drive in a new folder inside dir, synced both ways. */
  | { type: "mirror_from_drive"; folderId: string; dir: string }
  /** Puts a project on Google Drive, in its brand's, sub-brand's or series' folder there, and keeps this copy in sync. */
  | { type: "move_to_drive"; projectId: string }
  /** Downloads the speech engine now, or stops that download. */
  | { type: "transcription_setup" }
  | { type: "transcription_cancel" }
  /** Looks for a new release of the desktop app now. */
  | { type: "check_app_update" }
  /** Restarts the desktop app into the downloaded release, once nothing is busy with Resolve. */
  | { type: "install_app_update" }
  /** Doesn't restart after all when Linker-Edit is done. */
  | { type: "cancel_app_update" }
  /** Updates the desktop app from stable or nightly releases from now on, and looks for one. */
  | { type: "set_app_update_channel"; channel: Channel }
  | CollectionMessage
  | SidebarClientMessage;

/** Between the desktop app (desktop/main.ts) and the server it starts, over the child process's IPC channel. */
export type DesktopToServer =
  | { type: "update_state"; state: DesktopUpdateState }
  /** A page of an older Linker-Edit asked to restart to update; the server waits until Resolve is free. */
  | { type: "install_requested" };
export type ServerToDesktop =
  | { type: "ready"; url: string }
  | { type: "check_update" }
  | { type: "set_update_channel"; channel: Channel }
  /** Nothing is busy with Resolve: install now. */
  | { type: "install_update" };

export type ServerMessage =
  | LibraryServerMessage
  | { type: "snapshot"; state: AppState }
  | { type: "meta"; meta: AppMeta }
  /**
   * Only the meta fields that changed, for clients that asked for patches (/ws?meta=patch). projects: what changed in
   * the project list, instead of all of it in meta, for clients that asked for that too (/ws?meta=patch&projects=patch).
   */
  | { type: "meta_patch"; meta: Partial<AppMeta>; projects?: ProjectsPatch }
  /** index: the item's place in the whole chat, for clients that asked for its end only. */
  | { type: "item"; threadId: string; item: ChatItem; index?: number }
  /** The items right before the ones a client has, and how many come before these. */
  | { type: "earlier"; threadId: string; items: ChatItem[]; earlier: number }
  | { type: "history"; projectId: string; entries: HistoryEntry[] }
  /** A project's PROJECT.md: on request, after a save, and after each turn in the project. file is its path. */
  | { type: "project_file"; projectId: string; file: string; text: string }
  /** A graphic project's newest graphic: on request, and to the clients looking at the project after each change to one. */
  | { type: "graphic"; projectId: string; graphic: GraphicView | null }
  | { type: "library"; library: ResolveLibrary | { error: string } }
  | { type: "folders"; requestId: number; listing: FolderListing | { error: string } }
  | { type: "skills_imported"; requestId: number; result: SkillImportResult | { error: string } }
  /** The message wasn't sent; it goes back in the composer. */
  | { type: "refused"; threadId: string; text: string }
  /** Whether a message sent with an id arrived: it's in the chat or the queue, or was refused with "refused". */
  | { type: "sent"; id: string; arrived: boolean }
  /** On connecting, so a page knows this server answers pings, and to each ping. */
  | { type: "pong" }
  /** A large message comes next, of this many characters: a slow line is quiet until it's all there. */
  | { type: "coming"; size: number }
  | { type: "toast"; text: string; tone: "info" | "error" };

// --- Library ---
// Folders of files the user uses again and again (music, sound effects, logos, LUTs…). Linker-Edit only points
// at them: it never copies, moves or deletes a file in them.

export const LIBRARY_KINDS = ["music", "sfx", "graphics", "luts", "footage", "other"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export interface LibraryFolder {
  id: string;
  kind: LibraryKind;
  /** "Epidemic downloads", "Brand logos". */
  label: string;
  /** This machine's path to it; kept in this machine's files, never committed. */
  path: string;
  /** "licensed for YouTube only", "use for intros". Agents read it. */
  note: string;
}

/** Which library. Most specific last in a chain: universal, then (later) brand and series, then the project. */
export type LibraryScope = { kind: "universal" } | { kind: "project"; projectId: string };

/** A project and timeline a library file was brought into by an agent. */
export interface LibraryUse {
  projectId: string;
  project: string;
  timeline: string | null;
  /** ISO 8601. */
  at: string;
}

export interface LibraryFile {
  folderId: string;
  scope: LibraryScope["kind"];
  kind: LibraryKind;
  /** The path inside its folder, with / between folders. Plays from /library/<folderId>/<rel>. */
  rel: string;
  name: string;
  /** Absolute, on the computer Linker-Edit runs on. */
  path: string;
  size: number;
  /** ISO 8601. */
  modified: string;
  /** Seconds; null for stills and files ffmpeg can't read. */
  duration: number | null;
  channels: number | null;
  /** Integrated loudness in LUFS; null when not measured (stills, footage, no audio). */
  loudness: number | null;
  tags: string[];
  star: boolean;
  note: string;
  usedIn: LibraryUse[];
}

export interface LibraryFolderStatus extends LibraryFolder {
  /** Files found by the last scan. */
  files: number;
  /** While a scan runs. */
  scanning: { done: number; total: number } | null;
  /** ISO 8601; null before the first scan. */
  scannedAt: string | null;
  /** Why the last scan failed, such as a folder that's gone. */
  problem: string | null;
}

export interface LibraryQuery {
  kind?: LibraryKind;
  /** Words to find in the file's name, tags and note. */
  query?: string;
  tags?: string[];
  minSeconds?: number;
  maxSeconds?: number;
  starred?: boolean;
}

/** One library as the library page shows it. */
export interface LibraryView {
  scope: LibraryScope;
  /** The libraries this page can switch between, least specific first. */
  scopes: { scope: LibraryScope; label: string }[];
  folders: LibraryFolderStatus[];
  /** The first matches; total says how many there are. */
  files: LibraryFile[];
  total: number;
}

/** How many of each kind of file a folder holds, counted up to a few thousand. */
export interface LibraryFileCounts {
  audio: number;
  video: number;
  image: number;
  lut: number;
  other: number;
}

/** One folder inside an assets folder, with the kind Linker-Edit guessed for it. */
export interface LibrarySortedFolder {
  /** Its path inside the assets folder, with / between folders: "Music", or "Audio/SFX". */
  name: string;
  path: string;
  /** Null when neither its name nor its files say. */
  kind: LibraryKind | null;
  /** What the guess is from. */
  reason: "name" | "files" | null;
  counts: LibraryFileCounts;
  /** It holds more files than were counted. */
  more: boolean;
}

/** An assets folder such as video-editing/ sorted into library folders, for the user to check before adding. */
export interface LibrarySort {
  root: string;
  /** The kind the assets folder's own name says, such as for Music/ with only Epidemic/ and Artlist/ in it. */
  rootKind: LibraryKind | null;
  folders: LibrarySortedFolder[];
  /** More folders than are listed. */
  more: boolean;
}

export type LibraryClientMessage =
  /** Shows a library, and keeps sending it while it changes, until library_close. */
  | { type: "library_open"; scope: LibraryScope; query: LibraryQuery }
  | { type: "library_close" }
  | { type: "library_add_folder"; scope: LibraryScope; folder: Omit<LibraryFolder, "id"> }
  /** Several at once, such as the folders of an assets folder; any that can't be added are said in a toast. */
  | { type: "library_add_folders"; scope: LibraryScope; folders: Omit<LibraryFolder, "id">[] }
  /** Guesses the kind of each folder inside path; the answer is a library_sorted with the same requestId. */
  | { type: "library_sort_folder"; requestId: number; path: string }
  | { type: "library_update_folder"; scope: LibraryScope; folderId: string; changes: Partial<Omit<LibraryFolder, "id">> }
  /** Forgets the folder. The folder and its files stay where they are. */
  | { type: "library_remove_folder"; scope: LibraryScope; folderId: string }
  | { type: "library_rescan"; folderId: string }
  | { type: "library_update_file"; folderId: string; rel: string; star?: boolean; tags?: string[]; note?: string };

type LibraryServerMessage =
  | { type: "library_view"; view: LibraryView }
  | { type: "library_sorted"; requestId: number; sort: LibrarySort | { error: string } };

// --- Brands, sub-brands & series ---

/**
 * A brand is a Linker org; a sub-brand is a part of it, such as a channel; a series holds episodes. The UI words
 * are in src/lib/labels.ts.
 */
export type CollectionKind = "brand" | "subbrand" | "series";

/** What each kind can go in; null is the top. A new level is a row here. */
export const PARENT_KINDS: Record<CollectionKind, readonly (CollectionKind | null)[]> = {
  brand: [null],
  subbrand: ["brand"],
  series: ["brand", "subbrand"],
};

/** A Linker org the person is in, as Linker's GET /api/edit/orgs lists it. Each is a brand in Linker-Edit. */
export interface LinkerOrg {
  id: string;
  name: string;
  imageUrl: string | null;
}

export type IconColor = "gray" | "red" | "orange" | "amber" | "green" | "teal" | "blue" | "violet" | "pink";

/** Like T3 Code's project icons: a lucide icon, an emoji or a few letters, on a color. */
export type CollectionIcon =
  /** name is the icon's name in lucide, such as "mic" or "clapperboard". */
  | { kind: "lucide"; name: string; color: IconColor }
  | { kind: "emoji"; emoji: string; color: IconColor }
  | { kind: "monogram"; text: string; color: IconColor };

export interface CollectionSummary {
  id: string;
  kind: CollectionKind;
  name: string;
  /**
   * What it is in, as PARENT_KINDS allows; null for a brand. A sub-brand or series with none is from before brands
   * (a workspace, or a series on its own), shown under "Not in a brand" until it is moved into one.
   */
  parentId: string | null;
  /** A brand's Linker org; null for a sub-brand or series. */
  org: {
    id: string;
    imageUrl: string | null;
    /** Linker last listed the person signed in as in it. Otherwise the brand is greyed and takes nothing new. */
    member: boolean;
  } | null;
  icon: CollectionIcon;
  /** The style guide for the agent, in plain words; its SKILL.md without the front matter. */
  rules: string;
  /** Where the rules are kept, to edit them in another editor too. */
  rulesFile: string;
  /** Projects directly in it, not those in its sub-brands or series. */
  projectIds: string[];
  /** Its projects' agent makes the first cut without asking, and says afterwards what it decided. */
  autonomous: boolean;
  /** What feedback taught the agent, oldest first. Each was accepted by the user. */
  lessons: Lesson[];
  /** The agent's notes on example videos it studied, kept as files next to the rules. */
  examples: { name: string; file: string }[];
  /** Its own skills, by name. A skill of the same name as Linker-Edit's adds to it. Missing from older servers. */
  skills?: SavedSkill[];
  /** How its skills stand with Linker. Missing from older servers. */
  skillsSync?: SkillSync;
  /** Its own templates; one of the same name as one above it takes that one's place. Missing from older servers. */
  templates?: TemplateSummary[];
  /**
   * The folder its new projects' folders go in on this computer: one picked here, or by default its parent's location
   * (the projects folder at the top) and a folder named after it. Made when the first project goes in it. Missing from
   * older servers.
   */
  location?: { dir: string; picked: boolean };
  /** The project that holds its setup threads, where it is trained; null until it was first trained. */
  setupProjectId: string | null;
  /** Approved edits of its projects, newest first, to see whether the brief works. */
  edits: ApprovedEdit[];
}

/** One skill of a brand, sub-brand or series, or one of your own: how a kind of work is done there. */
export interface SavedSkill {
  name: string;
  /** What work it is for, as the agent's list says it. */
  description: string;
  /** The kind of project it is for, from its front matter; missing is every kind. */
  kind?: ProjectKind;
  /** Its SKILL.md. */
  file: string;
  /** The link to its folder in the Git repo it was imported from; missing for one that wasn't. */
  source?: string;
}

/** How a list of skills stands with Linker, for its status line. */
export interface SkillSync {
  /** synced: on Linker too, so on your other computers, and a brand's with everyone in it. local: on this computer only. */
  state: "synced" | "local" | "problem";
  /** What the status line says, such as "Synced with Linker". */
  text: string;
  /** Skills of the list Linker didn't take, and why. */
  skipped: { name: string; reason: string }[];
}

/** A file or skill an import left out, and why. */
export interface SkippedFile {
  path: string;
  reason: string;
}

/** What an import_skills wrote: every skill's name, those that replaced one of the same name, and what it left out. */
export interface SkillImportResult {
  imported: string[];
  replaced: string[];
  skipped: SkippedFile[];
  /** The repos an import or update from Git took them from, as "owner/repo". */
  from?: string[];
  /** An update's skills that are as they are in Git already. */
  current?: string[];
}

/** A rule the agent learned from the user's feedback, kept with the words it came from so a wrong one is easy to spot. */
export interface Lesson {
  id: string;
  rule: string;
  /** What the user said, quoted. */
  feedback: string;
  /** ISO 8601. */
  addedAt: string;
  /** The project it was learned in. */
  project: string | null;
}

/** An AI timeline the user made the main one. */
export interface ApprovedEdit {
  /** ISO 8601. */
  at: string;
  project: string;
  /** Messages with feedback the user sent before approving; 0 when the first cut was right. */
  rounds: number;
}

export type CollectionMessage =
  /** Where PARENT_KINDS allows. A brand is never made here: brands are Linker orgs. */
  | { type: "create_collection"; kind: CollectionKind; name: string; parentId?: string | null; icon?: CollectionIcon }
  | { type: "update_collection"; id: string; name?: string; icon?: CollectionIcon; rules?: string; parentId?: string | null; autonomous?: boolean }
  /** Picks the folder its new projects go in on this computer; null goes back to the default. Never synced. */
  | { type: "set_collection_location"; id: string; dir: string | null }
  /** Forgets a lesson or the notes on an example. */
  | { type: "remove_lesson"; id: string; lessonId: string }
  | { type: "remove_example"; id: string; name: string }
  /**
   * Skills from dropped files: SKILL.md files, folders, zips and .skill exports, each file by its path in what was
   * dropped. id is a brand's, sub-brand's or series'; null is your own, for every project. A skill replaces one of
   * its name whole. The answer is a skills_imported with the same requestId.
   */
  | { type: "import_skills"; requestId: number; id: string | null; files: { path: string; base64: string }[] }
  /** The skills in a Git repo, or in the folder of it a link points at; id and the answer as in import_skills. */
  | { type: "import_skills_from_git"; requestId: number; id: string | null; url: string }
  /** Takes what changed in Git into the skills imported from it, each repo and branch fetched once; as above. */
  | { type: "update_skills_from_git"; requestId: number; id: string | null }
  /** Deletes the skill's folder; id as in import_skills. */
  | { type: "remove_skill"; id: string | null; name: string }
  /** Opens its setup thread, where the agent studies example videos and writes the brief; made on first use. */
  | { type: "setup_collection"; id: string }
  /** Refused for a brand, and while projects, sub-brands or series are in it. */
  | { type: "delete_collection"; id: string }
  /** Puts a project in a brand, sub-brand or series, or in none. */
  | { type: "move_project"; projectId: string; collectionId: string | null };

// --- Sidebar (T3 Code) ---
// Pinning, settling, snoozing and unread threads, and project icons, as T3 Code's sidebar has them (MIT, see NOTICE).

/** T3 Code's project icon colors. */
export const PROJECT_ICON_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const;

export type ProjectIconColor = (typeof PROJECT_ICON_COLORS)[number];

/** A project's icon in the sidebar: a Lucide icon, an emoji, or one or two letters, as in T3 Code. */
export type ProjectIcon =
  | { kind: "lucide"; name: string; color: ProjectIconColor }
  | { kind: "emoji"; emoji: string }
  | { kind: "monogram"; text: string; color: ProjectIconColor };

/** Where a thread sits in the sidebar. All ISO 8601, null when it never happened; missing from older files. */
export interface ThreadSidebarState {
  createdAt: string;
  pinnedAt: string | null;
  /** Settled threads leave the project's list for the Settled shelf, and stay searchable. */
  settledAt: string | null;
  /** When it was last taken out of Settled. */
  unsettledAt: string | null;
  /** Hidden in the Snoozed shelf until then. */
  snoozedUntil: string | null;
  snoozedAt: string | null;
  /** When someone last looked at it; a turn that ended after that is unread. */
  lastReadAt: string | null;
  /** When the user last sent a message in it: threads sort by this. */
  lastSentAt: string | null;
  /** When its last turn ended. */
  turnEndedAt: string | null;
}

interface ProjectSidebarState {
  /** Null shows a monogram made from the name. */
  icon: ProjectIcon | null;
  /** Pinned projects come first and stay listed with no active threads. */
  pinned: boolean;
  /** Archived projects go to the end, and only while they have active threads. */
  archived: boolean;
}

export interface ProjectSidebarChanges {
  icon?: ProjectIcon | null;
  pinned?: boolean;
  archived?: boolean;
}

export type SidebarClientMessage =
  | { type: "pin_thread"; threadId: string; pinned: boolean }
  /** Settling also unpins and wakes it, like T3 Code. */
  | { type: "settle_thread"; threadId: string; settled: boolean }
  /** A null until wakes it now. */
  | { type: "snooze_thread"; threadId: string; until: string | null }
  /** read: false marks the last turn unread again. */
  | { type: "mark_read"; threadId: string; read: boolean };

/** Quiet threads settle by themselves after this many days, as in T3 Code; AppMeta.autoSettleAfterDays. */
export const AUTO_SETTLE_DAYS = { default: 7, min: 1, max: 90 } as const;
