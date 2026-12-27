import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Readable } from "node:stream";
import type {
  Answers,
  AppMeta,
  ApprovalMode,
  ComputerRole,
  ComputerSetup,
  ChatItem,
  ClientMessage,
  DriveProjects,
  FigmaLink,
  FigmaStatus,
  FollowUp,
  GraphicView,
  LibraryClientMessage,
  LibraryFolder,
  LibraryProject,
  LibraryQuery,
  LibraryScope,
  LibraryView,
  LinkerConnect,
  LocalLink,
  ModelChoice,
  PreviewState,
  ProjectIcon,
  ProjectKind,
  ProjectSidebarChanges,
  ProjectSource,
  ProjectSummary,
  Provider,
  QuestionRequest,
  ResolveDatabase,
  ResolveLibrary,
  ResolveLink,
  ResolveStatus,
  ServerMessage,
  SidebarClientMessage,
  TemplateSummary,
} from "../shared/protocol.ts";
import type { AppUpdates } from "./appUpdate.ts";
import { createCollections } from "./collections/collections.ts";
import type { CollectionStore } from "./collections/store.ts";
import { memoryCollectionStore } from "./collections/testing.ts";
import { READ_SKILL, readSkill, type SkillRoot } from "./skills/skills.ts";
import type { SkillsApi } from "./skills/sync.ts";
import { isBriefTool, SAVE_BRIEF, SAVE_EXAMPLE } from "./collections/tools.ts";
import { isStudyTool, type StudyService } from "./study/study.ts";
import { browseFolders, expandHome } from "./folders.ts";
import { briefRefusal, parseBrief, videoTitle, writeBrief } from "./projects/brief.ts";
import { renderAt } from "./history/graphics.ts";
import type { History, ProjectCheck } from "./history/history.ts";
import { checkFolder, cleanFolder, cleanTags, keepLibrary, newFolder, projectFolders, withProjectFolders } from "./library/folders.ts";
import type { LibraryLink, LibraryService } from "./library/library.ts";
import { libraryFile } from "./library/serve.ts";
import { sortFolder } from "./library/sort.ts";
import { describeFile, LIBRARY_IMPORT, LIBRARY_SEARCH, libraryImport, queryFromInput } from "./library/tools.ts";
import type { LinkerService } from "./linker.ts";
import { answerLocally, SIGNED_OUT, type LinkerRelay } from "./linkerTools.ts";
import type { GoogleAuth } from "./drive/auth.ts";
import type { DriveBrands, DriveBrandsHost } from "./drive/brands.ts";
import { drpName, elsewhereText, type HandoffProject, type ResolveHandoff } from "./drive/handoff.ts";
import type { RemoteView } from "./drive/sync/plan.ts";
import type { DriveSyncService } from "./drive/sync/service.ts";
import type { ConnectService } from "./connect/connect.ts";
import { isLinkedProject, linkFromOpen, linkKind, openProject, refreshedLink, type OpenProject } from "./projects/link.ts";
import {
  NEW_THREAD_SIDEBAR,
  PROJECT_FILE,
  projectKindIn,
  STATE_DIR,
  type ProjectCollection,
  type ProjectStore,
  type SavedProject,
  type StoredThread,
} from "./projects/store.ts";
import { folderName } from "../shared/folder-name.ts";
import { parseProjectIcon } from "../shared/project-icon.ts";
import { diffProjects } from "../shared/project-list.ts";
import { PROGRAM_NAME, PROJECT_KINDS, showsKind, type WorksIn } from "../shared/project-kind.ts";
import type { PreviewRenderer } from "./preview/preview.ts";
import { AGENTS, createAgents, isProvider, modelChoice, type AgentProbe } from "./providers/agents.ts";
import type { AgentInstaller } from "./providers/antigravity-install.ts";
import type { ProviderSession } from "./providers/types.ts";
import type { RemoteAccessService } from "./remote.ts";
import { createResolveWatch } from "./resolve/watch.ts";
import { gaveNoAnswer, type ResolveCheck } from "./resolveStatus.ts";
import type { OpenedProject, OpenOptions, ResolveProjects } from "./resolveProjects.ts";
import { isAutoSettleDays, isFollowUp, parseRoles, type SettingsStore } from "./settings.ts";
import { AUTO_SETTLE_DAYS, GRAPHIC_PRESETS } from "../shared/protocol.ts";
import { withFormatWarning } from "./resolve/format.ts";
import { APP_TOOLS, findResolveTool, refusedInVisit } from "@linker-edit/resolve-mcp/tools.ts";
import { replacedCopyBackup } from "@linker-edit/resolve-mcp/backups.ts";
import { readOrigins, type Applied } from "./resolve/versions.ts";
import { LINKER_MCP_NAME, PROJECT_NOTES_FILE, readProjectFile, writeProjectFile } from "./rules.ts";
import type { StorageService } from "./storage/storage.ts";
import { createThread, DEFAULT_TITLE, type Thread } from "./thread.ts";
import { describeResults, type Transcriber } from "./transcribe/transcriber.ts";
import type { UsageService } from "./usage/summary.ts";
import type { AgentScope } from "./agents/commands.ts";
import { RUN_PLUGIN, type FigmaBridge, type FigmaFile } from "@linker-edit/figma-mcp/bridge.ts";
import { FIGMA_TOOLS, latestRender, runFigmaTool } from "@linker-edit/figma-mcp/tools.ts";
import type { Gimp } from "@linker-edit/gimp-mcp/gimp.ts";
import { GIMP_DOWNLOAD_URL } from "@linker-edit/gimp-mcp/find.ts";
import { copyGraphic, existingGraphic, GRAPHIC_TOOLS, latestGraphic, notAGimpFile, renderFile, type GraphicProject } from "@linker-edit/gimp-mcp/tools.ts";
import { createTemplatePreviews } from "./templates/previews.ts";
import { backupTemplate, restoreTemplate, templateBackups } from "./templates/backups.ts";
import { findTemplate, templatesIn } from "@linker-edit/gimp-mcp/templates.ts";
import { addTemplate, listTemplates, removeTemplate, thumbnailTemplate, type TemplateRoot } from "./templates/templates.ts";

export interface AppOptions {
  version: string;
  store: ProjectStore;
  /**
   * resumeId continues a conversation from before a restart; dir is the project's working folder, and scope the
   * thread and its project's kind. rules and choice, the thread's model and effort, are read when a turn starts.
   */
  createSession: (
    provider: Provider,
    approvalMode: () => ApprovalMode,
    dir: string,
    resumeId: string | undefined,
    rules: () => string,
    scope: AgentScope,
    choice: () => ModelChoice,
  ) => ProviderSession;
  checkResolve: () => Promise<ResolveCheck>;
  /** Asks an agent's CLI whether it works and is signed in; without it, every agent is taken to work. */
  probeAgent?: (provider: Provider) => Promise<AgentProbe>;
  /** Managed on-demand installers for non-bundled agents (e.g. Antigravity). */
  agentInstallers?: Partial<Record<Provider, AgentInstaller>>;
  /** Each project's edit history in its folder, by the program the project works in; saving is off without one. */
  histories?: Partial<Record<WorksIn, (dir: string, checkProject: ProjectCheck) => History>>;
  /** Renders timelines through Resolve for the preview panel. */
  preview?: PreviewRenderer;
  /** Takes count stills spread over the main timeline of the video project in projectDir, as PNGs in dir. */
  timelineStills?: (projectDir: string, dir: string, count: number) => Promise<{ timeline: string; files: string[] }>;
  /** Lists and opens Resolve projects; without it projects can only follow what Resolve has open. */
  resolveProjects?: ResolveProjects;
  /** Gets a project folder ready for agents, such as its AGENTS.md with the project's rules. */
  prepareFolder?: (dir: string, rules: string) => void;
  /** Brands, sub-brands and series; kept in memory only without it. */
  collections?: CollectionStore;
  /** Linker-Edit's skills, which every project gets. */
  skills?: SkillRoot[];
  /** The folder of your own skills, which every project gets too. */
  ownSkills?: string;
  /** Linker's copy of your own skills and your brands', and where a skill changed on both sides keeps this computer's copy. */
  linkerSkills?: { api: SkillsApi; bin: string };
  /** Your own templates' folder, under every brand's. */
  templates?: string;
  /** Runs one of Linker-Edit's own Resolve tools for an agent working in the project folder dir. */
  resolveTools?: (
    tool: string,
    input: Record<string, unknown>,
    dir: string,
    signal?: AbortSignal,
  ) => Promise<{ text: string; images?: string[] }>;
  /** Backs the open Resolve project up into the folder dir; where to. Agents change nothing without it. */
  backupProject?: (dir: string) => Promise<string>;
  /** Makes an approved AI timeline the main one, keeping the old one under another name. */
  applyTimeline?: (dir: string, timelineId: string) => Promise<Applied>;
  /** Speech to text for the agents' transcribe tool. */
  transcriber?: Transcriber;
  /** Opening the app from the user's other devices over Tailscale. */
  remote?: RemoteAccessService;
  /** The optional Linker account. */
  linker?: LinkerService;
  /** Linker's own tools for the agents, with that account; see linkerTools.ts. */
  linkerTools?: LinkerRelay;
  /** The Google account for Drive; none in a build without Linker-Edit's Google client. */
  google?: GoogleAuth;
  /** Syncs the projects this computer mirrors from Google Drive. */
  driveSync?: Pick<DriveSyncService, "start" | "stop" | "status" | "onStatus" | "onChanged" | "onPass">;
  /** Hands the Resolve projects of projects on Google Drive between this computer and the user's other devices. */
  handoff?: ResolveHandoff;
  /** Keeps brands and projects in their tree on Google Drive, with what the app's brands are. */
  driveBrands?: (host: DriveBrandsHost) => Pick<DriveBrands, "status" | "onChange" | "refresh" | "changedHere" | "moveToDrive" | "place" | "mirror">;
  /** Linker Connect: this computer at its own address at Linker, for your other computers. */
  connect?: ConnectService;
  /** Choices kept across restarts, such as supervised mode. */
  settings?: SettingsStore;
  /** Where this computer keeps things, shown on the settings page. */
  setup?: ComputerSetup;
  /** The updates of the desktop app this server runs in; none with `npx linker-edit`. */
  appUpdates?: Pick<AppUpdates, "status" | "onStatus" | "check" | "setChannel" | "install" | "cancel">;
  /** Folders of files the user reuses, for the library page and the agents' library tools. */
  library?: LibraryService;
  /** Measures example videos and compares a cut with its raw footage, for the agents' study tools. */
  study?: StudyService;
  /** Token usage and subscription limits of this computer's Claude Code and Codex, for the usage page. */
  usage?: UsageService;
  /** GIMP, which graphic projects are made in. */
  gimp?: Gimp;
  /** Linker-Edit's plugin in Figma on this computer, which graphic design projects are made in, and the folder it's imported from. */
  figma?: { bridge: FigmaBridge; folder: string };
  /** Disks and project sizes on this computer and the user's others, for Settings > Computers and storage. */
  storage?: StorageService;
}

/** Starts the chat line that marks an approved edit; feedback rounds are counted from the last one. */
const APPROVED = "Approved:";
/** Starts the message Linker-Edit sends for the user after an approval, so it isn't counted as feedback. */
const LEARN = "Learn from this edit:";
/** The Resolve tools that work on files alone, which a setup thread may use without a visit. */
const usesNoResolve = (tool: string, input: Record<string, unknown>) =>
  tool === "find_silences" || tool === "save_design" || (tool === "view_frames" && typeof input.file === "string");
const SETUP_REFUSAL =
  "This is a setup thread: it has no Resolve project of its own, so it only reads in Resolve, in a project you visit. Find one with list_projects, which lists Linker-Edit's projects and the others in the library Resolve has open, and open it with visit_project, or study the videos as files.";
const VISIT_REFUSAL = "You're visiting this project, so you can only read it. Call end_visit to go back first.";
/** What the approval to leave the project open in Resolve is called. */
const SWITCH_TOOL = `mcp__${LINKER_MCP_NAME}__switch_project`;

/** An answer message's answers: null, or text for questions the request asked. */
function isAnswers(answers: unknown, request: QuestionRequest): answers is Answers | null {
  if (answers === null) return true;
  if (typeof answers !== "object" || Array.isArray(answers)) return false;
  const asked = new Set(request.questions.map((question) => question.question));
  return Object.entries(answers).every(([question, answer]) => asked.has(question) && typeof answer === "string");
}

export interface Client {
  send(data: string): void;
  /** With metaPatches: it applies patches to the project list too. Other clients get the whole list when it changes. */
  projectPatches?: boolean;
  /** It applies "meta_patch" messages. The iPad app and pages of older releases don't, so they get whole metas. */
  metaPatches?: boolean;
  /** It takes the end of a chat and asks for the rest. The iPad app and pages of older releases don't, so they get whole chats. */
  tail?: boolean;
}

export type App = ReturnType<typeof createApp>;

/** A Resolve project Linker-Edit left, and how to find it again. */
interface Away {
  link: ResolveLink;
  local: LocalLink;
}

/** A Resolve project a turn looks at, read only: one of Linker-Edit's projects, or (null) one only in Resolve's library. */
interface Visited extends Away {
  projectId: string | null;
}

interface ProjectState {
  saved: SavedProject;
  history?: History;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How many stills of the video a thumbnail starts with. */
const THUMBNAIL_STILLS = 6;

/** Your own templates' place in a preview's address, where a brand's, sub-brand's or series' has its id. */
const OWN_TEMPLATES = "own";

/** How many of the projects only in Resolve's library list_projects lists at once. */
const RESOLVE_LIST = 50;

const sameFolder = (a: string[], b: string[]) => a.length === b.length && a.every((name, i) => name === b[i]);

/** How many of a chat's items a client that takes its end gets at once, at least. */
const CHAT_PAGE = 100;

/** Where the page of a chat that ends before `end` starts: on a user message, so a turn, which the UI groups, is never split. */
function pageStart(items: readonly ChatItem[], end: number): number {
  let start = Math.max(0, end - CHAT_PAGE);
  while (start > 0 && items[start]!.kind !== "user") start -= 1;
  return start;
}

/** How many matching files the library page gets at once. */
const LIBRARY_PAGE = 300;

/** A page's own id for a message it sends, which becomes a chat item's. */
const isMessageId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{16,64}$/.test(id);

/** Linker Connect in builds and tests without it. */
const NO_CONNECT: LinkerConnect = {
  state: "signed_out",
  tunnel: true,
  url: null,
  connected: false,
  step: null,
  problem: null,
  computerId: "",
  computers: null,
  limit: 3,
  atLimit: false,
  devices: [],
};
const isLibraryMessage = (message: ClientMessage): message is LibraryClientMessage => message.type.startsWith("library_");
/** The kind of project these messages make or open, besides any project they name. */
const MAKES: Partial<Record<ClientMessage["type"], ProjectKind>> = { setup_collection: "setup", edit_template: "graphic", make_thumbnail: "graphic", new_chat: "chat" };

/** The icon of a computer's chats, which has no project settings to pick one in. */
const CHATS_ICON: ProjectIcon = { kind: "lucide", name: "message-square-dashed", color: "gray" };

/** All app state lives here; clients get a snapshot of the thread they look at, and patches after. */
export function createApp(options: AppOptions) {
  const { store } = options;
  // Full access by default, like T3 Code: the rules are enforced in code, and the edit history undoes.
  // A switch to supervised is kept, so a restart never quietly turns it back into full access.
  let approvalMode: ApprovalMode = options.settings?.load().approvalMode ?? "auto";
  // Steer, like T3 Code.
  let followUp: FollowUp = options.settings?.load().followUp ?? "steer";
  let resolve: ResolveStatus = { state: "checking" };
  // An edit computer, for video and graphics, until the user says otherwise.
  let roles: ComputerRole[] = options.settings?.load().roles ?? ["graphics", "video"];
  /** This computer's projects of a kind whose role is off are left out of the list and take no work. */
  const shows = (kind: ProjectKind) => showsKind(kind, roles);
  // T3 Code's auto-settle: on by default, after a week without activity.
  const savedAutoSettle = options.settings?.load().autoSettleAfterDays;
  let autoSettleAfterDays: number | null = savedAutoSettle === undefined ? AUTO_SETTLE_DAYS.default : savedAutoSettle;
  let preview: PreviewState = { state: "idle" };
  // The project the preview is of: other projects' threads see none. Resolve renders one at a time.
  let previewProject: string | null = null;
  let previewJob: { stop(): void } | null = null;
  let update: string | null = null;
  // Resolve has one project open and does one thing at a time: one turn, open or render app-wide.
  let turnOwner: string | null = null;
  let opening: string | null = null;
  // The name of the Resolve project being opened again; see reopenPrevious.
  let reopening: string | null = null;
  /** The project being made in Resolve, by name. */
  let creating: string | null = null;
  // The project whose AI timeline is becoming its main one.
  let applying: string | null = null;
  // The video project whose thumbnail's stills Resolve is taking.
  let stilling: string | null = null;
  // The project Resolve is exporting for another device, and why the last hand-off of each project failed.
  let handingOff: string | null = null;
  const handoffProblems = new Map<string, string>();
  // The project Resolve is exporting into its folder.
  let exporting: string | null = null;
  // Agents' Resolve tool calls still running. A stopped turn ends before a render it started has wound
  // down, and Resolve stays taken until it has.
  let toolCalls = 0;
  // New threads start with the agent picked last, or one that's on while it's off.
  let lastProvider: Provider = options.settings?.load().defaultProvider ?? "claude";
  const agents = createAgents({
    probe: options.probeAgent,
    installers: options.agentInstallers,
    settings: options.settings,
    changed: () => sendMeta(),
  });
  const startingProvider = () =>
    agents.enabled(lastProvider) && agents.state(lastProvider) !== "not_installed" && !agents.installing(lastProvider) ? lastProvider : agents.fallback();
  const watch = createResolveWatch();
  /**
   * The running turn looks at another project, read only; back is where Resolve goes after it, and opened says the
   * visit opened it rather than finding it open.
   */
  let visit: { target: Visited; back: Away | null; opened: boolean } | null = null;
  /** What a message made Resolve leave, to open again with one click. */
  let previous: Away | null = null;
  const projects = new Map<string, ProjectState>();
  const threads = new Map<string, { thread: Thread; projectId: string }>();
  const clients = new Map<Client, { threadId: string | null }>();
  /** Messages from pages, by id: taken, or false once one is back in its page's composer. */
  const taken = new Map<string, boolean>();
  // Each thread's changes, by its id, for programs that wait on it through /mcp.
  const threadChanges = new EventEmitter().setMaxListeners(0);
  const previews = createTemplatePreviews({
    render: (args) => (options.gimp ? options.gimp.preview(args) : Promise.reject(new Error("This Linker-Edit has no GIMP."))),
    canRender: () => options.gimp?.status().state === "found",
    changed: () => sendMeta(),
  });
  const collections = createCollections({
    store: options.collections ?? memoryCollectionStore(),
    projectsDir: store.root,
    skills: options.skills ?? [],
    ownSkills: options.ownSkills,
    templates: options.templates,
    templateSummaries,
    projects: () => [...projects.values()].map((project) => project.saved),
    orgs: () => options.linker?.orgs() ?? null,
    linkerSkills: options.linkerSkills && { ...options.linkerSkills, account: () => options.linker?.userId() ?? null },
    setCollection(projectId, collection, commitMessage) {
      const project = projects.get(projectId);
      if (!project) return;
      project.saved = { ...project.saved, collection };
      store.saveProject(project.saved);
      project.history?.commitProjectFile(commitMessage).catch((error: unknown) => console.error("Couldn't commit linker-edit.json", error));
      placeOnDrive(project.saved);
    },
    removeProject: (projectId) => removeProject(projectId),
    changed() {
      for (const project of projects.values()) prepareFolder(project.saved);
      driveBrands?.changedHere();
      sendMeta();
    },
  });
  const driveBrands = options.driveBrands?.({ collections: () => collections.all(), pulled: (collection) => collections.fromDrive(collection) });

  /** A project on Drive follows a move to another brand, sub-brand or series, and a rename, with its folder there. */
  function placeOnDrive(saved: SavedProject) {
    if (!saved.drive || !driveBrands) return;
    driveBrands
      .place(saved.drive, { name: projectName(saved), in: saved.collection?.id ?? null })
      .then(() => driveBrands.refresh())
      .catch((error: unknown) => {
        console.error(error);
        toast(null, `Couldn't move "${projectName(saved)}" on Google Drive: ${errorText(error)}`);
      });
  }

  /** A folder of templates as clients see it; GIMP renders the previews it lacks behind it. */
  function templateSummaries(root: TemplateRoot): TemplateSummary[] {
    const owner = encodeURIComponent(root.collectionId ?? OWN_TEMPLATES);
    return templatesIn(root).map((template) => {
      const info = previews.peek(template);
      const url = info && `/template/${owner}/${encodeURIComponent(template.name)}.png?v=${info.version}`;
      const failed = info ? null : previews.failure(template);
      return { name: template.name, file: template.file, preview: url ? { url, width: info.width, height: info.height } : null, ...(failed ? { previewFailed: failed } : {}) };
    });
  }

  function projectName(saved: SavedProject): string {
    // Follows a rename of what it sets up.
    if (saved.kind === "setup") return `${collections.get(saved.collection?.id ?? "")?.name ?? saved.collection?.name ?? "Brand"} training`;
    return saved.name ?? saved.link?.name ?? path.basename(saved.dir);
  }
  const resolveBusy = () =>
    turnOwner !== null ||
    previewJob !== null ||
    opening !== null ||
    reopening !== null ||
    creating !== null ||
    applying !== null ||
    stilling !== null ||
    handingOff !== null ||
    exporting !== null ||
    toolCalls > 0;

  /** Writes the project's rules where agents read them; again before each turn, so they are never stale. */
  function prepareFolder(saved: SavedProject) {
    try {
      options.prepareFolder?.(saved.dir, collections.rulesFor(saved));
    } catch (error) {
      console.error(error);
    }
  }

  function addProject(saved: SavedProject, savedThreads: StoredThread[] = []): ProjectState {
    prepareFolder(saved);
    const state: ProjectState = { saved };
    const { panels, worksIn } = PROJECT_KINDS[saved.kind];
    state.history = !panels.includes("history") || !worksIn ? undefined : options.histories?.[worksIn]?.(saved.dir, (open) => {
      const link = state.saved.link;
      if (!link) return null;
      const same = link.projectId && open.id ? link.projectId === open.id : link.name === open.name;
      return same ? null : `Resolve has "${open.name}" open, not this project's "${link.name}", so its timelines weren't saved here.`;
    });
    projects.set(saved.id, state);
    for (const thread of savedThreads) addThread(saved.id, thread);
    syncDrive(saved);
    return state;
  }

  function syncDrive(saved: SavedProject) {
    if (saved.drive && saved.mirrored) options.driveSync?.start(saved.id, saved.dir, saved.drive);
  }

  function addThread(projectId: string, saved: StoredThread): Thread {
    // Held, not looked up: a turn still winding down after its project was removed saves into its folder.
    const project = projects.get(projectId)!;
    const thread = createThread(saved, {
      approvalMode: () => approvalMode,
      createSession: (provider, choice, resumeId) =>
        options.createSession(
          provider,
          () => approvalMode,
          project.saved.dir,
          resumeId,
          () => collections.rulesFor(project.saved),
          { thread: saved.id, kind: project.saved.kind },
          choice,
        ),
      history: () => project.history,
      backup: () => (options.backupProject ? options.backupProject(project.saved.dir) : Promise.resolve(null)),
      changeRefusal: async () => (visit ? VISIT_REFUSAL : PROJECT_KINDS[project.saved.kind].ownsResolveProject ? midTurnRefusal(project) : SETUP_REFUSAL),
      // Only the turn that has Resolve can be visiting.
      endTurn: () => (turnOwner === saved.id ? endVisit() : Promise.resolve(null)),
      claim() {
        // GIMP's one worker queues the calls of every graphic turn.
        if (PROJECT_KINDS[project.saved.kind].worksIn !== "resolve") return true;
        if (resolveBusy()) return false;
        turnOwner = saved.id;
        return true;
      },
      release() {
        if (turnOwner === saved.id) turnOwner = null;
        // What it changed in its own project isn't the user's doing.
        if (projects.has(projectId) && isOpen(project)) watch.changedByUs();
        // The agent may have written PROJECT.md in its turn.
        publishProjectFile(projectId);
      },
      check: async (ask) => {
        const refusal = await agents.refusal(thread.provider);
        if (refusal) return { refusal };
        prepareFolder(project.saved);
        const { dir, template } = project.saved;
        if (template) {
          try {
            backupTemplate(dir, template);
          } catch (error) {
            return { refusal: `Linker-Edit copies the template before each turn and couldn't, so nothing was sent: ${errorText(error)}` };
          }
          publishGraphic(projectId);
        }
        return checkBeforeTurn(project, ask);
      },
      historyReady: () => PROJECT_KINDS[project.saved.kind].worksIn !== "resolve" || resolve.state === "connected",
      shared: () => project.saved.link?.kind === "cloud",
      saved: async () => {
        if (preview.state === "ready" && previewProject === projectId) preview = { ...preview, outdated: true };
        await publishHistory(projectId);
      },
      changed() {
        sendMeta();
        threadChanges.emit(saved.id);
      },
      item: (item) => sendItem(saved.id, item),
      refused(text, reason) {
        for (const [client, view] of clients) {
          if (view.threadId === saved.id) {
            if (text) send(client, { type: "refused", threadId: saved.id, text });
            send(client, { type: "toast", text: reason, tone: "error" });
          }
        }
      },
      persist: (record) => store.saveThread(project.saved, record),
      readItems: () => store.readItems(project.saved, saved.id),
      refreshResolve: () => void refreshResolve(),
    });
    threads.set(saved.id, { thread, projectId });
    return thread;
  }

  function newThread(projectId: string): Thread {
    // An untouched new thread is reused rather than piling up.
    const empty = projectThreads(projectId).find((thread) => thread.empty && !thread.archived && !thread.busy);
    const provider = startingProvider();
    if (empty) {
      empty.select(provider, agents.newThreads(provider));
      return empty;
    }
    const now = new Date().toISOString();
    return addThread(projectId, {
      id: randomUUID(),
      title: DEFAULT_TITLE,
      provider,
      ...agents.newThreads(provider),
      resumeId: null,
      items: [],
      context: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      ...NEW_THREAD_SIDEBAR,
    });
  }

  for (const { project, threads: saved } of store.load()) addProject(project, saved);
  // After the projects: a brand made before brands had their org's id takes it, and its projects follow.
  collections.syncBrands();

  const newestFirst = (entries: { thread: Thread }[]): Thread[] => entries.map((entry) => entry.thread).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const projectThreads = (projectId: string): Thread[] => newestFirst([...threads.values()].filter((entry) => entry.projectId === projectId));

  /** The project whose Resolve project is open, if Linker-Edit has one. */
  function ownerOf(open: OpenProject): ProjectState | undefined {
    return [...projects.values()].find((project) => project.saved.link && isLinkedProject(project.saved.link, project.saved.local, open));
  }

  /** The project's side of a hand-off: a video project on Google Drive, in Resolve's local database. */
  function handoffOf(saved: SavedProject): HandoffProject | null {
    if (!options.handoff || !saved.drive || !saved.mirrored || saved.link?.kind !== "local" || !PROJECT_KINDS[saved.kind].ownsResolveProject) return null;
    return { id: saved.id, dir: saved.dir, drive: saved.drive, name: saved.link.name };
  }
  const standingOf = (saved: SavedProject) => {
    const handoff = handoffOf(saved);
    return handoff ? options.handoff!.standing(handoff) : undefined;
  };
  const NEWER_ELSEWHERE =
    "Another device changed this project since Resolve here last had it. Open it in Resolve to get that version: this computer's copy is backed up first.";

  /** Why a thread of this project can't run against Resolve now; null when it can. */
  function projectRefusal(project: ProjectState): string | null {
    const standing = standingOf(project.saved);
    if (standing?.state === "elsewhere") return elsewhereText(standing);
    const open = openProject(resolve);
    if (!open || !PROJECT_KINDS[project.saved.kind].ownsResolveProject) return null;
    const { link } = project.saved;
    if (link) {
      if (isLinkedProject(link, project.saved.local, open)) return standing?.state === "here" && standing.update ? NEWER_ELSEWHERE : null;
      return `Resolve has "${open.name}" open, not this project's "${link.name}". Open "${link.name}" in Resolve to continue.`;
    }
    const owner = ownerOf(open);
    if (owner) {
      return `Resolve has "${open.name}" open, which belongs to the project "${projectName(owner.saved)}". Switch to that project, or open another one in Resolve.`;
    }
    // A folder is only linked to the Resolve project it was made for: one opened in Resolve itself gets a folder of its own.
    return `Resolve has "${open.name}" open, which isn't in Linker-Edit yet. Add it as a project: it gets a folder of its own.`;
  }

  const placeOf = (saved: SavedProject): Away | null => (saved.link ? { link: saved.link, local: saved.local } : null);

  const isOpenAt = (place: Away | null | undefined): boolean => {
    const open = openProject(resolve);
    return !!(open && place && isLinkedProject(place.link, place.local, open));
  };
  const isOpen = (project: ProjectState): boolean => isOpenAt(placeOf(project.saved));

  /** Linker-Edit can open it in Resolve: cloud projects are the user's to open. */
  const canOpen = (project: ProjectState): boolean => !!options.resolveProjects && !!project.saved.link && project.saved.link.kind !== "cloud";

  type Ask = (tool: string, input: unknown) => Promise<boolean>;

  /**
   * Before Resolve leaves the project it has open for another: in supervised mode, and while the user may be
   * working in it, they are asked. Throws when it stays.
   */
  async function leaveOpenProject(wants: string, ask: Ask): Promise<void> {
    const open = openProject(resolve);
    if (!open) return;
    const working = !watch.quiet();
    if (approvalMode !== "ask" && !working) return;
    const why = working ? `You may be working in "${open.name}": something changed in it, or it was opened, in the last 15 minutes.` : "";
    if (!(await ask(SWITCH_TOOL, { open: open.name, wants, why }))) throw new Error(`Resolve stays in "${open.name}".`);
    await refreshResolve();
    const now = openProject(resolve);
    if (now && (now.id ?? now.name) !== (open.id ?? open.name)) throw new Error(`Resolve has "${now.name}" open by now, so nothing was switched. Try again.`);
  }

  /** Opens the project's own Resolve project, starting Resolve when needed; what was left for it, if anything. */
  async function switchTo(project: ProjectState, link: ResolveLink, ask: Ask, signal?: AbortSignal): Promise<OpenProject | null> {
    const open = openProject(resolve);
    const leaving = open && !isLinkedProject(link, project.saved.local, open) ? open : null;
    if (leaving) await leaveOpenProject(link.name, ask);
    try {
      // With nothing open that could be asked about, only an idle Resolve is taken.
      await openLinked(project, link, { onlyIfIdle: !leaving, signal });
    } finally {
      await refreshResolve();
    }
    const refusal = projectRefusal(project);
    if (refusal) throw new Error(refusal);
    const left = leaving && linkFromOpen(leaving);
    if (left && left.link.kind !== "cloud") previous = left;
    return leaving;
  }

  async function checkBeforeTurn(project: ProjectState, ask: Ask | null): Promise<{ refusal: string } | { notice: string | null }> {
    if (!PROJECT_KINDS[project.saved.kind].ownsResolveProject) return { notice: null };
    const look = refreshResolve();
    // A message doesn't wait on a Resolve that hangs: the turn's first use of it waits for an answer (midTurnRefusal).
    if (!gaveNoAnswer(resolve)) await look;
    const refusal = projectRefusal(project);
    const { link } = project.saved;
    if (standingOf(project.saved)?.state === "elsewhere") return { refusal: refusal! };
    if (refusal && link && ask && canOpen(project)) {
      const left = await switchTo(project, link, ask);
      return { notice: left ? `Saved "${left.name}" and opened "${link.name}" in Resolve.` : null };
    }
    return refusal ? { refusal } : { notice: null };
  }

  async function midTurnRefusal(project: ProjectState): Promise<string | null> {
    if (visit) {
      await refreshResolve();
      return isOpenAt(visit.target) ? null : "Resolve doesn't have the visited project open any more. Call end_visit.";
    }
    if (!PROJECT_KINDS[project.saved.kind].ownsResolveProject) return null;
    if (!openProject(resolve)) await refreshResolve();
    if (resolve.state === "not_running") return "Resolve isn't running. Start it with start_resolve.";
    if (resolve.state === "blocked") {
      return `${resolve.hint} If Resolve sits at its Project Manager, start_resolve opens this folder's project.`;
    }
    // Which project is open isn't known, and Resolve can come back with another one.
    if (resolve.state === "unreachable") return resolve.hint;
    return projectRefusal(project);
  }

  /** The projects in the library Resolve has open, or why there are none to visit and what to do. */
  async function readLibrary(): Promise<{ library: ResolveLibrary } | { problem: string }> {
    if (!options.resolveProjects) return { problem: "Linker-Edit can't reach Resolve's library here." };
    await refreshResolve();
    if (resolve.state === "not_running") return { problem: "Resolve isn't running, so the projects in its own library aren't listed. Start it with start_resolve, then list them again." };
    let library: ResolveLibrary;
    try {
      library = await options.resolveProjects.library();
    } catch (error) {
      return { problem: `Resolve's own library couldn't be read (${errorText(error)}). Ask the user to close any dialog in Resolve, then try again.` };
    }
    if (linkKind(library.database) === "cloud") {
      return {
        problem: `Resolve has the Blackmagic Cloud library "${library.database?.name}" open. Linker-Edit lists and opens no projects there: only the user can open those, in Resolve. To look at another library's projects, ask the user to open it in Resolve's Project Manager.`,
      };
    }
    return { library };
  }

  /** The Linker-Edit project a project in Resolve's library belongs to, if any. */
  function libraryOwner(entry: LibraryProject, database: ResolveDatabase | null): ProjectState | undefined {
    return [...projects.values()].find(
      ({ saved }) =>
        saved.link && isLinkedProject(saved.link, saved.local, { name: entry.name, id: null, database }) && (!saved.local.folder || sameFolder(saved.local.folder, entry.folder)),
    );
  }

  /** The list_projects tool: Linker-Edit's projects, which carry their brand and series, then the others in Resolve's library. */
  async function listProjects(input: Record<string, unknown>): Promise<string> {
    const filter = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
    const matches = (name: string) => name.toLowerCase().includes(filter);
    const listed = [...projects.values()].flatMap((project) => {
      const { saved } = project;
      if (!saved.link || !PROJECT_KINDS[saved.kind].ownsResolveProject || !matches(projectName(saved))) return [];
      return [
        {
          name: projectName(saved),
          // Its brand, sub-brand and series by name.
          ...Object.fromEntries(collections.chain(saved).map((part) => [part.kind, part.name])),
          ...(saved.archived ? { archived: true } : {}),
          ...(isOpen(project) ? { open: true } : {}),
          ...(canOpen(project) || isOpen(project) ? {} : { note: "Blackmagic Cloud: only the user can open it." }),
        },
      ];
    });
    const found = await readLibrary();
    if ("problem" in found) return JSON.stringify({ projects: listed, resolve: { problem: found.problem } });
    const { database } = found.library;
    const others = found.library.projects.filter((entry) => matches(entry.name) && !libraryOwner(entry, database));
    return JSON.stringify({
      projects: listed,
      resolve: {
        database: describeLibrary(database),
        projects: others.slice(0, RESOLVE_LIST),
        ...(others.length > RESOLVE_LIST ? { more: `${others.length - RESOLVE_LIST} more aren't listed. Pass name to narrow the list.` } : {}),
      },
    });
  }

  /**
   * What visit_project names: one of Linker-Edit's projects first, then one list_projects lists from Resolve's library.
   * nameShared: another project in that library has its name.
   */
  async function findVisited(wanted: string, folder: string[] | null): Promise<{ target: Visited; nameShared: boolean }> {
    // A folder is only ever a library project's.
    const matches = folder
      ? []
      : [...projects.values()].filter(({ saved }) => saved.link && PROJECT_KINDS[saved.kind].ownsResolveProject && (projectName(saved) === wanted || saved.id === wanted));
    if (matches.length > 1) throw new Error(`More than one project is called "${wanted}".`);
    const [project] = matches;
    if (project?.saved.link) return { target: { link: project.saved.link, local: project.saved.local, projectId: project.saved.id }, nameShared: false };
    const found = await readLibrary();
    if ("problem" in found) throw new Error(`There is no project "${wanted}" in Linker-Edit. ${found.problem}`);
    const { database } = found.library;
    const named = found.library.projects.filter((entry) => entry.name === wanted);
    const inFolder = named.filter((entry) => !folder || sameFolder(entry.folder, folder));
    const free = inFolder.filter((entry) => !libraryOwner(entry, database));
    if (free.length > 1) {
      throw new Error(`${free.length} projects are called "${wanted}" in ${describeLibrary(database)}. Pass folder too, one of ${free.map((entry) => JSON.stringify(entry.folder)).join(", ")}.`);
    }
    const [entry] = free;
    if (!entry) {
      const owner = inFolder.map((candidate) => libraryOwner(candidate, database)).find((candidate) => candidate);
      throw new Error(
        owner
          ? `"${wanted}" in Resolve is the Linker-Edit project "${projectName(owner.saved)}": visit that.`
          : `There is no project "${wanted}"${folder ? " in that folder" : ""} in Linker-Edit or in ${describeLibrary(database)}. list_projects lists them.`,
      );
    }
    const target: Visited = { link: { kind: linkKind(database), name: entry.name, projectId: null }, local: { ...(database ? { database } : {}), folder: entry.folder }, projectId: null };
    return { target, nameShared: named.length > 1 };
  }

  /** Opens what a visit looks at, as Resolve then knows it. A Linker-Edit project's link follows, as on any open; a library project is linked to nothing. */
  async function openVisited(target: Visited, openOptions: OpenOptions): Promise<Visited> {
    const project = target.projectId === null ? undefined : projects.get(target.projectId);
    if (project) {
      await openLinked(project, target.link, openOptions);
      return { ...placeOf(project.saved)!, projectId: project.saved.id };
    }
    const opened = await options.resolveProjects!.open(target.link, target.local, openOptions);
    return { ...refreshedLink(target.link, target.local, { name: opened.project.name, id: opened.project.id, database: opened.database }), projectId: null };
  }

  /** The visit_project tool: another project in Resolve, read only, until end_visit or the end of the turn. */
  async function visitProject(own: ProjectState, input: Record<string, unknown>, thread: Thread, signal: AbortSignal | undefined): Promise<string> {
    const wanted = typeof input.project === "string" ? input.project.trim() : "";
    const folder = Array.isArray(input.folder) && input.folder.every((name) => typeof name === "string") ? (input.folder as string[]) : null;
    const { target, nameShared } = await findVisited(wanted, folder);
    if (target.projectId === own.saved.id) throw new Error("That is this thread's own project. Call end_visit to go back to it.");
    await refreshResolve();
    // Resolve doesn't say which folder its open project is in, so one that shares its name with another is opened to be sure.
    const alreadyOpen = isOpenAt(target) && !nameShared;
    if (target.link.kind === "cloud" && !alreadyOpen) throw new Error(`"${wanted}" is a Blackmagic Cloud project: only the user can open it.`);
    const open = openProject(resolve);
    // Where Resolve goes after it: the thread's own project, or for a setup thread what the user has open.
    const back: Away | null = visit ? visit.back : (placeOf(own.saved) ?? (open ? linkFromOpen(open) : null));
    if (back?.link.kind === "cloud") throw new Error(`Resolve has the Blackmagic Cloud project "${back.link.name}" open, and only the user can open that again, so no other project is visited.`);
    const askUser: Ask = (tool, shown) => thread.requestApproval(tool, shown);
    if (!alreadyOpen) {
      // Leaving the thread's own project, or one a visit opened, needs no question in full access.
      if (approvalMode === "ask" || !(isOpen(own) || (visit?.opened && isOpenAt(visit.target)))) await leaveOpenProject(`${target.link.name} (only to look, then back)`, askUser);
      visit = { target, back, opened: true };
      visit.target = await openVisited(target, { onlyIfIdle: !open, signal });
      await refreshResolve();
      if (!isOpenAt(visit.target)) throw new Error(`Resolve didn't open "${target.link.name}".`);
    } else if (!isOpenAt(visit?.target)) {
      visit = { target, back, opened: false };
    }
    return `Resolve has "${target.link.name}" open, read only. Call end_visit when you're done looking.`;
  }

  // Agents' calls that use Resolve, so a visit isn't ended underneath one.
  const inFlight = new Set<Promise<unknown>>();

  /** Opens what was open before the visit. A problem to show, or null. */
  async function endVisit(): Promise<string | null> {
    if (!visit) return null;
    await Promise.allSettled([...inFlight]);
    const { back } = visit;
    try {
      if (back) await options.resolveProjects?.open(back.link, back.local);
      return null;
    } catch (error) {
      return `Couldn't go back to "${back?.link.name}" in Resolve: ${errorText(error)}`;
    } finally {
      visit = null;
      await refreshResolve().catch(() => {});
    }
  }

  async function appTool(tool: string, input: Record<string, unknown>, turn: { thread: Thread; projectId: string; signal: AbortSignal | undefined }): Promise<string> {
    const project = projects.get(turn.projectId)!;
    switch (tool) {
      case "list_projects":
        return holdingResolve(() => listProjects(input));
      case "visit_project":
        return holdingResolve(() => visitProject(project, input, turn.thread, turn.signal));
      case "end_visit": {
        if (!visit) return "No project is being visited.";
        const problem = await holdingResolve(endVisit, false);
        if (problem) throw new Error(problem);
        return project.saved.link ? `Resolve has "${project.saved.link.name}" open again.` : "The visit is over.";
      }
      default:
        if (visit) throw new Error(VISIT_REFUSAL);
        return holdingResolve(() => startResolve(turn.thread, project, turn.signal));
    }
  }

  /** Opens again what a message made Resolve leave. */
  async function reopenPrevious(client: Client) {
    if (!previous || !options.resolveProjects) return;
    if (resolveBusy()) return toast(client, "Resolve is busy. Wait until the running turn or render finishes.");
    const { link, local } = previous;
    previous = null;
    reopening = link.name;
    sendMeta();
    try {
      await options.resolveProjects.open(link, local);
    } catch (error) {
      toast(client, `Couldn't open "${link.name}" in Resolve: ${errorText(error)}`);
    } finally {
      reopening = null;
      await refreshResolve().catch(() => {});
      sendMeta();
    }
  }

  /** The start_resolve tool: starts Resolve and opens the thread's own project, never another one; a setup thread's opens none. */
  async function startResolve(thread: Thread, project: ProjectState, signal: AbortSignal | undefined): Promise<string> {
    if (!options.resolveProjects) throw new Error("Linker-Edit can't start Resolve here.");
    const { link } = project.saved;
    const owns = PROJECT_KINDS[project.saved.kind].ownsResolveProject;
    if (!link || !owns) {
      await options.resolveProjects.start(signal);
      await refreshResolve();
      return owns
        ? "Resolve is running, but this project has no Resolve project of its own. Ask the user to add the one to work on in Linker-Edit with Add project: it gets a folder of its own, and its threads work in it."
        : "Resolve is running. A setup thread has no project of its own to open: list_projects lists the projects in Resolve's library now.";
    }
    await refreshResolve();
    await switchTo(project, link, (tool, shown) => thread.requestApproval(tool, shown), signal);
    // The turn began without Resolve, so the user's own changes are saved now, before the agent's.
    await thread.saveUserChanges();
    return `Resolve is running with "${project.saved.link?.name}" open.`;
  }

  function describeLibrary(database: ResolveDatabase | null): string {
    const kind = linkKind(database);
    if (kind === "cloud") return "Blackmagic Cloud";
    return `the ${kind === "network" ? "network" : "local"} database${database?.name ? ` "${database.name}"` : ""}`;
  }

  function setLink(project: ProjectState, next: { link: ResolveLink | null; local: LocalLink }, commitMessage: string | null) {
    const linkChanged = JSON.stringify(next.link) !== JSON.stringify(project.saved.link);
    project.saved = { ...project.saved, link: next.link, local: keepLibrary(project.saved.local, next.local) };
    store.saveProject(project.saved);
    if (linkChanged && commitMessage) {
      project.history?.commitProjectFile(commitMessage).catch((error: unknown) => console.error("Couldn't commit linker-edit.json", error));
    }
    sendMeta();
  }

  function summaries(): ProjectSummary[] {
    const open = openProject(resolve);
    // Once for all projects: this runs on every change, and looking through every thread for each project adds up.
    const entries = Map.groupBy(threads.values(), (entry) => entry.projectId);
    return [...projects.values()]
      .filter(({ saved }) => shows(saved.kind))
      .map(({ saved }) => ({
        id: saved.id,
        name: projectName(saved),
        kind: saved.kind,
        dir: saved.dir,
        link: saved.link,
        local: saved.local,
        open: !!(open && saved.link && isLinkedProject(saved.link, saved.local, open)),
        icon: saved.icon,
        pinned: saved.pinned,
        archived: saved.archived,
        threads: newestFirst(entries.get(saved.id) ?? []).map((thread) => thread.summary()),
        setup: saved.kind === "setup",
        autonomous: collections.autonomous(saved),
        sync: options.driveSync?.status(saved.id),
        ...(PROJECT_KINDS[saved.kind].worksIn === "figma" ? { figma: saved.figma ?? null } : {}),
        ...(saved.drive ? { drive: { folderId: saved.drive.folderId } } : {}),
      }));
  }

  /** The projects on Drive, each with this computer's copy when it has one. */
  function driveProjects(): DriveProjects | undefined {
    const found = driveBrands?.status();
    if (!found) return undefined;
    const here = new Map([...projects.values()].flatMap(({ saved }) => (saved.drive ? [[saved.drive.folderId, saved.id] as const] : [])));
    return { ...found, projects: found.projects.map((project) => ({ ...project, projectId: here.get(project.folderId) ?? null })) };
  }

  function blockedFor(thread: Thread, projectId: string): AppMeta["blocked"] {
    const project = projects.get(projectId)!;
    if (thread.busy || PROJECT_KINDS[project.saved.kind].worksIn !== "resolve") return null;
    if (opening) {
      const target = projects.get(opening);
      return { message: `Opening "${target ? projectName(target.saved) : "the project"}" in Resolve…`, canOpen: false };
    }
    if (creating) return { message: `Making "${creating}" in Resolve…`, canOpen: false };
    if (reopening) return { message: `Opening "${reopening}" in Resolve…`, canOpen: false };
    if (applying) return { message: "Making the AI timeline the main one…", canOpen: false };
    if (stilling) return { message: "Taking stills for a thumbnail in Resolve…", canOpen: false };
    if (handingOff) return { message: `Handing "${projectName(projects.get(handingOff)!.saved)}" over to another device…`, canOpen: false };
    if (exporting) return { message: `Exporting "${projectName(projects.get(exporting)!.saved)}" from Resolve…`, canOpen: false };
    if (previewJob) return { message: "Resolve is rendering a preview. Send when it's done, or stop it in the preview panel.", canOpen: false };
    const owner = turnOwner ? threads.get(turnOwner) : undefined;
    if (owner) {
      const where = owner.projectId === projectId ? "" : ` (${projectName(projects.get(owner.projectId)!.saved)})`;
      return {
        message: `${AGENTS[owner.thread.provider].label} is working in "${owner.thread.title}"${where}. One thread works in Resolve at a time.`,
        canOpen: false,
      };
    }
    if (toolCalls > 0) return { message: "Waiting for Resolve to finish the stopped turn's last step…", canOpen: false };
    const standing = standingOf(project.saved);
    if (standing?.state === "elsewhere") {
      return { message: elsewhereText(standing), canOpen: false, ...(standing.asked ? {} : { handoff: standing.stale ? "take_over" : "ask" }) };
    }
    const wanted = standing?.state === "here" ? standing.lock.wanted : null;
    if (wanted) {
      const problem = handoffProblems.get(projectId);
      return { message: `${wanted.name} asked for this project. ${problem ? `It couldn't go over: ${problem}` : "It goes over once Resolve is free."}`, canOpen: false, canSend: true };
    }
    const refusal = projectRefusal(project);
    if (!refusal) return null;
    const open = openProject(resolve);
    // A message opens the thread's project itself.
    if (canOpen(project)) {
      if (refusal === NEWER_ELSEWHERE) return { message: refusal, canOpen: true, canSend: true };
      return { message: `Resolve has "${open?.name}" open. Sending a message saves it and opens "${project.saved.link?.name}"; if you may be working in it, you're asked first.`, canOpen: true, canSend: true };
    }
    if (!project.saved.link && open && !ownerOf(open)) return { message: refusal, canOpen: false, addOpen: true };
    return { message: refusal, canOpen: !!project.saved.link && !!options.resolveProjects };
  }

  /** The parts of the meta that are the same for every client, worked out once per broadcast. */
  function sharedMeta() {
    return {
      projects: summaries(),
      appUpdate: options.appUpdates?.status() ?? null,
      transcription: options.transcriber?.status() ?? { state: "idle" },
      remote: options.remote?.status() ?? { state: "unavailable", hint: "Remote access isn't available in this build." },
      connect: options.connect?.status() ?? NO_CONNECT,
      computer: os.hostname(),
      linker: options.linker?.status() ?? { state: "signed_out", problem: null },
      googleDrive: options.google?.status() ?? { state: "not_set_up" },
      driveProjects: driveProjects(),
      // Templates are for graphics.
      collections: roles.includes("graphics") ? collections.summaries() : collections.summaries().map(({ templates: _templates, ...rest }) => rest),
      skills: collections.sharedSkills(),
      ownSkills: collections.ownSkills(),
      ownSkillsSync: collections.ownSkillsSync(),
      gimp: roles.includes("graphics") ? options.gimp?.status() : undefined,
      figma: roles.includes("graphics") ? figmaStatus() : undefined,
      templates: roles.includes("graphics") ? ownTemplates() : undefined,
      agents: agents.statuses(),
    } satisfies Partial<AppMeta>;
  }

  function metaFor(threadId: string | null, shared = sharedMeta()): AppMeta {
    const entry = threadId ? threads.get(threadId) : undefined;
    const project = entry ? projects.get(entry.projectId) : undefined;
    return {
      projects: shared.projects,
      threadId: entry ? threadId : null,
      projectId: entry?.projectId ?? null,
      provider: entry?.thread.provider ?? startingProvider(),
      model: entry?.thread.choice.model ?? null,
      effort: entry?.thread.choice.effort ?? null,
      defaultProvider: startingProvider(),
      agents: shared.agents,
      approvalMode,
      autoSettleAfterDays,
      followUp,
      busy: entry?.thread.busy ?? false,
      approvals: entry?.thread.approvals() ?? [],
      queue: entry?.thread.queue ?? [],
      questions: entry?.thread.questions() ?? [],
      resolve,
      roles,
      version: options.version,
      update,
      appUpdate: shared.appUpdate,
      workspaceDir: project?.saved.dir ?? null,
      preview: previewProject === (entry?.projectId ?? null) ? preview : { state: "idle" },
      context: entry?.thread.context ?? null,
      blocked: entry ? blockedFor(entry.thread, entry.projectId) : null,
      createsProjects: true,
      skillsFromGit: true,
      opening,
      applying,
      reopen: previous && entry && project?.saved.link && !entry.thread.busy && isOpen(project) ? previous.link.name : null,
      transcription: shared.transcription,
      remote: shared.remote,
      connect: shared.connect,
      computer: shared.computer,
      setup: options.setup ?? null,
      linker: shared.linker,
      googleDrive: shared.googleDrive,
      driveProjects: shared.driveProjects,
      collections: shared.collections,
      skills: shared.skills,
      ownSkills: shared.ownSkills,
      ownSkillsSync: shared.ownSkillsSync,
      gimp: shared.gimp,
      figma: shared.figma,
      templates: shared.templates,
    };
  }

  function ownTemplates(): TemplateSummary[] | undefined {
    const root = collections.templateRoot(null);
    return root ? templateSummaries(root) : undefined;
  }

  function send(client: Client, message: ServerMessage) {
    client.send(JSON.stringify(message));
  }

  // Each client's meta as last sent, field by field as JSON: a meta goes out only when something in it changed,
  // and a client that takes patches gets only the fields that did. The project list is most of a meta's size,
  // and a turn changes the rest (busy, context, approvals) many times without touching it.
  const sentMeta = new Map<Client, Map<string, string>>();
  // The project list as last sent to each client that takes patches of it, which isn't in its sentMeta. Thousands of
  // threads are megabytes of JSON, and most changes touch one of them or none.
  const sentProjects = new Map<Client, ProjectSummary[]>();

  /** The meta's fields as JSON; a value shared by several clients' metas is serialized once. */
  function metaFields(meta: Partial<AppMeta>, cache: Map<unknown, string>): Map<string, string> {
    const fields = new Map<string, string>();
    for (const [key, value] of Object.entries(meta)) {
      if (value === undefined) continue;
      let json = typeof value === "object" && value !== null ? cache.get(value) : undefined;
      if (json === undefined) {
        json = JSON.stringify(value);
        if (typeof value === "object" && value !== null) cache.set(value, json);
      }
      fields.set(key, json);
    }
    return fields;
  }

  const jsonObject = (fields: Iterable<[string, string]>) => `{${[...fields].map(([key, json]) => `${JSON.stringify(key)}:${json}`).join(",")}}`;

  function sendMeta() {
    if (clients.size === 0) return;
    const shared = sharedMeta();
    const cache = new Map<unknown, string>();
    // Clients that got the same broadcast before this one have the same list, so one patch does for all of them.
    const patches = new Map<ProjectSummary[], string>();
    for (const [client, view] of clients) {
      const { projects, ...rest } = metaFor(view.threadId, shared);
      const had = sentProjects.get(client);
      let patch = had && patches.get(had);
      if (had && patch === undefined) {
        const diff = diffProjects(had, projects);
        patch = diff ? `,"projects":${JSON.stringify(diff)}` : "";
        patches.set(had, patch);
      }
      if (had) sentProjects.set(client, projects);
      const fields = metaFields(had ? rest : { projects, ...rest }, cache);
      const last = sentMeta.get(client);
      const changed = [...fields].filter(([key, json]) => last?.get(key) !== json);
      if (last && changed.length === 0 && !patch) continue;
      sentMeta.set(client, fields);
      // The iPad app and pages of older releases replace their whole meta with each one.
      if (last && client.metaPatches) client.send(`{"type":"meta_patch","meta":${jsonObject(changed)}${patch ?? ""}}`);
      else client.send(`{"type":"meta","meta":${jsonObject(fields)}}`);
    }
  }
  options.transcriber?.onStatus(sendMeta);
  options.remote?.onStatus(sendMeta);
  options.linker?.onStatus(() => {
    collections.syncBrands();
    sendMeta();
    void collections.syncSkills();
  });
  void collections.syncSkills();
  // Unref'd: it never keeps a server, or a test, from exiting.
  setInterval(() => void collections.syncSkills(), 60_000).unref();
  options.google?.onStatus(() => {
    sendMeta();
    void driveBrands?.refresh();
  });
  driveBrands?.onChange(sendMeta);
  void driveBrands?.refresh();
  options.driveSync?.onStatus(sendMeta);
  options.driveSync?.onPass((projectId, remote) => void handoffPassed(projectId, remote));
  options.handoff?.onChange(sendMeta);
  options.driveSync?.onChanged((projectId, files) => {
    const project = projects.get(projectId);
    // Another computer's name, icon or brand for the project came down with its linker-edit.json.
    if (!project || !files.includes(PROJECT_FILE)) return;
    project.saved = store.reload(project.saved);
    sendMeta();
  });
  options.connect?.onStatus(sendMeta);
  options.appUpdates?.onStatus(sendMeta);
  options.gimp?.onStatus(sendMeta);
  if (roles.includes("graphics")) void options.gimp?.check();

  function figmaStatus(): FigmaStatus | undefined {
    if (!options.figma) return undefined;
    const { bridge, folder } = options.figma;
    const files = bridge.files().map(({ file, name }) => ({ file, name }));
    return files.length ? { state: "connected", folder, files } : { state: "no_plugin", folder };
  }

  /** A link to a file the plugin runs in, keeping the key Figma gave before when it gives none now. */
  const figmaLink = ({ file, name, key }: FigmaFile, before?: FigmaLink): FigmaLink => ({ file, name, key: key ?? (before?.file === file ? before.key : null) });

  /** Links a graphic design project to a Figma file, or with none to the next file the plugin runs in. */
  function setFigmaFile(project: ProjectState, figma: FigmaLink | undefined) {
    project.saved = { ...project.saved, figma };
    store.saveProject(project.saved);
    // Its rules name the file.
    prepareFolder(project.saved);
    sendMeta();
  }

  // A graphic design project without a file takes the next one the plugin runs in that no other project works in: after
  // a restart, the plugin in another project's file connects again. A linked file's new name follows.
  let figmaFiles = new Set<string>();
  options.figma?.bridge.onChange(() => {
    const files = options.figma!.bridge.files();
    const taken = new Set([...projects.values()].flatMap(({ saved }) => (saved.figma ? [saved.figma.file] : [])));
    const next = files.find((file) => !figmaFiles.has(file.file) && !taken.has(file.file));
    figmaFiles = new Set(files.map((file) => file.file));
    for (const project of projects.values()) {
      if (PROJECT_KINDS[project.saved.kind].worksIn !== "figma") continue;
      const linked = project.saved.figma;
      const file = linked ? files.find((candidate) => candidate.file === linked.file) : next;
      const link = file && figmaLink(file, linked);
      if (link && JSON.stringify(link) !== JSON.stringify(linked)) setFigmaFile(project, link);
    }
    sendMeta();
  });

  function sendSnapshot(client: Client) {
    const view = clients.get(client);
    if (!view) return;
    const thread = view.threadId ? threads.get(view.threadId)?.thread : undefined;
    const problem = thread?.chatProblem() ?? null;
    // Shown, never saved: the file may be readable again later.
    const items: ChatItem[] = problem === null ? (thread?.items ?? []) : [{ id: "unreadable", kind: "notice", text: problem, tone: "error" }];
    const meta = metaFor(view.threadId);
    const fields = metaFields(meta, new Map());
    sentMeta.set(client, fields);
    const earlier = client.tail ? pageStart(items, items.length) : 0;
    const chat: [string, string][] = [["items", JSON.stringify(items.slice(earlier))]];
    if (client.tail) chat.push(["earlier", String(earlier)]);
    client.send(`{"type":"snapshot","state":${jsonObject([...fields, ...chat])}}`);
    if (client.metaPatches && client.projectPatches) {
      sentProjects.set(client, meta.projects);
      fields.delete("projects");
    }
  }

  function sendItem(threadId: string, item: ChatItem) {
    for (const [client, view] of clients) {
      if (view.threadId !== threadId) continue;
      const index = client.tail ? threads.get(threadId)?.thread.items.lastIndexOf(item) : undefined;
      send(client, { type: "item", threadId, item, index });
    }
  }

  function toast(client: Client | null, text: string, tone: "info" | "error" = "error") {
    for (const target of client ? [client] : clients.keys()) send(target, { type: "toast", text, tone });
  }

  /** Where a client lands: the project open in Resolve first, then its latest thread, or a new one. Never in the chats unless moving to another one. */
  function defaultThread(preferProject?: string): string | null {
    const open = openProject(resolve);
    const owner = open ? ownerOf(open) : undefined;
    const preferred = preferProject ? projects.get(preferProject) : undefined;
    if (preferred?.saved.kind === "chat") {
      const other = projectThreads(preferred.saved.id).find((thread) => !thread.archived);
      if (other) return other.id;
    }
    const others = [...projects.values()].filter(({ saved }) => saved.kind !== "chat");
    const project = [preferred?.saved.kind === "chat" ? undefined : preferred, owner, ...others].find((entry) => entry && shows(entry.saved.kind));
    if (!project) return null;
    return projectThreads(project.saved.id).find((thread) => !thread.archived)?.id ?? newThread(project.saved.id).id;
  }

  function select(client: Client, threadId: string | null) {
    // It may have left while Resolve took its time.
    if (!clients.has(client)) return;
    clients.set(client, { threadId });
    sendSnapshot(client);
    sendMeta();
  }

  /** Clients looking at a thread that went away move to another thread of the same project. */
  function moveViewers(threadId: string, projectId: string) {
    for (const [client, view] of clients) {
      if (view.threadId === threadId) {
        clients.set(client, { threadId: defaultThread(projectId) });
        sendSnapshot(client);
      }
    }
    sendMeta();
  }

  function removeThread(threadId: string) {
    const entry = threads.get(threadId);
    if (!entry) return;
    entry.thread.dispose();
    threads.delete(threadId);
    store.deleteThread(projects.get(entry.projectId)!.saved, threadId);
    moveViewers(threadId, entry.projectId);
  }

  /** Resolves once done() holds, checked whenever the thread changes, or after timeoutMs. */
  function whenThread(threadId: string, done: () => boolean, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        threadChanges.off(threadId, check);
        resolve();
      };
      const check = () => {
        if (done()) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      threadChanges.on(threadId, check);
      check();
    });
  }

  /**
   * Sends another program's message as the composer would, and says whether it started a turn, steered one or was
   * queued. Returns once the message is in the chat or the queue, or the turn waits for the user before it starts;
   * throws why it was refused. A thread made for the message (fresh) that it leaves empty is removed, unless someone
   * is looking at it.
   */
  async function deliver(thread: Thread, text: string, fresh: boolean): Promise<"turn" | FollowUp> {
    const how = thread.busy ? followUp : "turn";
    let refusal: string | null | undefined;
    void thread.send(text, { mode: followUp }).then((reason) => {
      refusal = reason;
      const viewed = [...clients.values()].some((view) => view.threadId === thread.id);
      if (reason !== null && fresh && thread.empty && !viewed) removeThread(thread.id);
      threadChanges.emit(thread.id);
    });
    // Starting a turn checks Resolve first, which can take a while.
    await whenThread(thread.id, () => refusal !== undefined || thread.summary().waiting, 45_000);
    if (refusal != null) throw new Error(refusal || "The message wasn't sent.");
    return how;
  }

  async function publishHistory(projectId: string, client?: Client) {
    const history = projects.get(projectId)?.history;
    if (!history) return;
    const entries = await history.log().catch(() => []);
    for (const target of client ? [client] : clients.keys()) send(target, { type: "history", projectId, entries });
  }

  /** A project's PROJECT.md as it is on disk. A setup project has none. */
  function publishProjectFile(projectId: string, client?: Client) {
    const saved = projects.get(projectId)?.saved;
    if (!saved || !PROJECT_KINDS[saved.kind].panels.includes("file")) return;
    const message: ServerMessage = { type: "project_file", projectId, file: path.join(saved.dir, PROJECT_NOTES_FILE), text: readProjectFile(saved.dir) };
    for (const target of client ? [client] : clients.keys()) send(target, message);
  }

  // The graphics the user opened in their own GIMP from the panel, by project and name, and whether the agent changed
  // one since: GIMP doesn't load a file again by itself, so saving there would undo the agent's change.
  const inGimp = new Map<string, { outdated: boolean }>();
  const gimpKey = (projectId: string, name: string) => `${projectId}/${name}`;

  function graphicView(project: ProjectState): GraphicView | null {
    const { id, dir, template } = project.saved;
    const latest = graphicProgram(project.saved)?.latest(project.saved);
    if (!latest) return null;
    return {
      name: latest.name,
      render:
        latest.renderedMs === null
          ? null
          : {
              url: `/graphic/${encodeURIComponent(id)}/${encodeURIComponent(latest.name)}.png?v=${Math.round(latest.renderedMs)}`,
              renderedAt: new Date(latest.renderedMs).toISOString(),
            },
      outdatedInGimp: inGimp.get(gimpKey(id, latest.name))?.outdated === true,
      ...(template ? { template: { file: template, backups: templateBackups(dir, template) } } : {}),
    };
  }

  /**
   * A graphic project's newest graphic, for its panel: to the client that asked, or to every client looking at the
   * project. Graphic turns run side by side, and a page keeps only the graphic of the project it shows.
   */
  function publishGraphic(projectId: string, client?: Client) {
    const project = projects.get(projectId);
    if (!project || !PROJECT_KINDS[project.saved.kind].panels.includes("graphic")) return;
    const message: ServerMessage = { type: "graphic", projectId, graphic: graphicView(project) };
    const viewers = [...clients].filter(([, view]) => threads.get(view.threadId ?? "")?.projectId === projectId).map(([viewer]) => viewer);
    for (const target of client ? [client] : viewers) send(target, message);
  }

  /** A graphic project as its tools see it, with the templates of its brand, sub-brand and series. */
  const graphicProject = (saved: SavedProject): GraphicProject => ({
    projectDir: saved.dir,
    template: saved.template,
    templates: listTemplates(collections.templateRoots(saved.collection?.id ?? null)),
  });

  type GraphicReply = { text: string; isError: boolean; images?: string[] };

  /**
   * What differs between the programs graphics are made in: the agent's tools there, how a turn's call runs (null
   * when this Linker-Edit has no such program), and the graphic its panel shows. A Figma file's graphics live in Figma,
   * so a graphic design's panel shows its newest render.
   */
  const graphicPrograms: Partial<
    Record<
      WorksIn,
      {
        tools: readonly { name: string; annotations: { readOnlyHint: boolean } }[];
        run: (tool: string, input: Record<string, unknown>, saved: SavedProject) => Promise<GraphicReply> | null;
        latest: (saved: SavedProject) => { name: string; renderedMs: number | null } | null;
      }
    >
  > = {
    gimp: {
      tools: GRAPHIC_TOOLS,
      run: (tool, input, saved) => options.gimp?.run(tool, input, graphicProject(saved)) ?? null,
      latest: ({ dir, template }) => latestGraphic({ projectDir: dir, template }),
    },
    figma: {
      tools: FIGMA_TOOLS,
      run(tool, input, { dir, figma }) {
        if (!options.figma) return null;
        if (!figma) return Promise.resolve({ text: `This project has no Figma file yet. Ask the user to open the file for it in Figma desktop and ${RUN_PLUGIN}.`, isError: true });
        return runFigmaTool(tool, input, { projectDir: dir, file: figma.file, bridge: options.figma.bridge });
      },
      latest: ({ dir }) => latestRender(dir),
    },
  };
  const graphicProgram = (saved: SavedProject) => {
    const { worksIn } = PROJECT_KINDS[saved.kind];
    return worksIn ? graphicPrograms[worksIn] : undefined;
  };

  function openInGimp(client: Client, projectId: string, name: unknown) {
    const project = projects.get(projectId);
    if (!project || !options.gimp || typeof name !== "string") return;
    const { dir, template } = project.saved;
    try {
      const file = existingGraphic({ projectDir: dir, template }, name);
      // What the user saves there changes the template itself.
      if (template) backupTemplate(dir, template);
      options.gimp.open(file);
      inGimp.set(gimpKey(projectId, name), { outdated: false });
      publishGraphic(projectId);
    } catch (error) {
      toast(client, errorText(error));
    }
  }

  /**
   * Puts a graphic project's graphics back as they were in a version of its history, as a new version. Not during one
   * of its turns, while the agent's GIMP may be saving the same file. GIMP keeps showing what it had open.
   */
  async function restoreVersion(client: Client, projectId: string, commit: unknown) {
    const project = projects.get(projectId);
    if (!project?.history?.restore || typeof commit !== "string") return;
    if (projectThreads(projectId).some((thread) => thread.busy)) return toast(client, "Wait for the agent to finish, then restore.");
    try {
      const restored = await project.history.restore(commit);
      if (!restored) return toast(client, `The graphics are as in ${commit} already.`, "info");
      for (const name of restored.graphics) {
        const opened = inGimp.get(gimpKey(projectId, name));
        if (opened) opened.outdated = true;
      }
      publishGraphic(projectId);
      await publishHistory(projectId);
    } catch (error) {
      toast(client, `Couldn't restore ${commit}: ${errorText(error)}`);
    }
  }

  function saveProjectFile(client: Client, projectId: string, text: unknown) {
    const saved = projects.get(projectId)?.saved;
    if (!saved || !PROJECT_KINDS[saved.kind].panels.includes("file") || typeof text !== "string") return;
    const refusal = writeProjectFile(saved.dir, text);
    if (refusal) return toast(client, refusal);
    // Codex reads it from AGENTS.md, so that follows at once.
    prepareFolder(saved);
    publishProjectFile(projectId);
  }

  /**
   * The user approved an AI timeline: the project is backed up, then it takes the main timeline's name and
   * place, and the main one stays, renamed. The swap lands in the edit history.
   */
  async function applyTimeline(client: Client, projectId: string, timelineId: string) {
    const project = projects.get(projectId);
    if (!project || !options.applyTimeline || typeof timelineId !== "string" || !timelineId) return;
    if (resolveBusy()) return toast(client, "Resolve is busy with a turn, a render or an open. Try again when it's done.");
    applying = projectId;
    sendMeta();
    // The thread the user approved it from learns from the edit, when the project has a brief to learn into.
    const viewed = threads.get(clients.get(client)?.threadId ?? "");
    const learner = viewed?.projectId === projectId && collections.get(project.saved.collection?.id ?? "") && viewed.thread.chatProblem() === null ? viewed.thread : null;
    let learn: string | null = null;
    try {
      await refreshResolve();
      const refusal = projectRefusal(project);
      if (refusal) throw new Error(refusal);
      if (options.backupProject) await options.backupProject(project.saved.dir);
      const applied = await options.applyTimeline(project.saved.dir, timelineId);
      toast(
        null,
        `"${applied.was}" is now "${applied.main.name}". The earlier version is kept as "${applied.previous.name}".`,
        "info",
      );
      await project.history?.record().catch((error: unknown) => console.error("Couldn't save the edit history", error));
      await publishHistory(projectId);
      if (learner) {
        // Rounds of feedback: what the user sent since the last approval, less the brief that started the edit.
        const since = learner.items.slice(learner.items.findLastIndex((item) => item.kind === "notice" && item.text.startsWith(APPROVED)) + 1);
        const sent = since.filter((item) => item.kind === "user" && !item.text.startsWith(LEARN)).length;
        collections.recordEdit(project.saved, projectName(project.saved), Math.max(0, sent - 1));
        learner.note(`${APPROVED} "${applied.was}" is now the main timeline "${applied.main.name}".`);
        learn = `${LEARN} I approved "${applied.was}" and made it the main timeline "${applied.main.name}". Compare your first version of it with the approved one, and propose lessons for next time if there are any.`;
      }
    } catch (error) {
      toast(client, `Couldn't make it the main timeline: ${errorText(error)}`);
    } finally {
      applying = null;
      sendMeta();
      void refreshResolve();
    }
    if (learn && learner && !learner.busy) void learner.send(learn);
  }

  function renderPreview(client: Client, projectId: string | null, timelineId: string | null) {
    if (!options.preview) return;
    if (resolveBusy()) return toast(client, "Resolve is busy with a turn, a render or an open. Render when it's done.");
    // Resolve renders whatever project it has open: only this thread's own.
    const project = projectId ? projects.get(projectId) : undefined;
    const refusal = project ? projectRefusal(project) : null;
    if (refusal) return toast(client, refusal);
    previewProject = projectId;
    preview = { state: "rendering", timeline: null, percent: 0 };
    sendMeta();
    previewJob = options.preview.render(timelineId, (event) => {
      if (event.event === "start") preview = { state: "rendering", timeline: event.timeline, percent: 0 };
      else if (event.event === "progress" && preview.state === "rendering") preview = { ...preview, percent: event.percent };
      else if (event.event === "done" || event.event === "error") {
        const timeline = preview.state === "rendering" ? preview.timeline : null;
        previewJob = null;
        if (event.event === "error") preview = event.stopped ? { state: "idle" } : { state: "error", message: event.message };
        else if (!timeline) preview = { state: "error", message: "Resolve rendered without naming the timeline." };
        else {
          const url = `/preview/${encodeURIComponent(path.basename(event.file))}`;
          preview = { state: "ready", timeline, url, renderedAt: new Date().toISOString(), outdated: false };
        }
      }
      sendMeta();
    });
  }

  /**
   * Downloads the speech engine in the background, so nobody has to ask for it and an agent's first
   * transcription doesn't wait on it. Only on a computer for video: agents transcribe in Resolve.
   */
  function prepareTranscription() {
    const status = options.transcriber?.status();
    if (!roles.includes("video") || status?.state !== "idle" || status.ready !== false) return;
    options.transcriber?.setup().catch((error: unknown) => console.error(`Couldn't set up transcription: ${errorText(error)}`));
  }

  function setRoles(next: ComputerRole[]) {
    const was = roles;
    roles = next;
    options.settings?.save({ roles });
    const turnedOn = (role: ComputerRole) => roles.includes(role) && !was.includes(role);
    if (turnedOn("video")) {
      prepareTranscription();
      void refreshResolve();
    } else if (!roles.includes("video")) options.transcriber?.cancelSetup();
    if (turnedOn("graphics")) void options.gimp?.check();
    // Those looking at a thread whose project is now left out, or at none, go to one that shows.
    for (const [client, view] of clients) {
      const entry = view.threadId ? threads.get(view.threadId) : undefined;
      if (entry && shows(projects.get(entry.projectId)!.saved.kind)) continue;
      clients.set(client, { threadId: defaultThread() });
      sendSnapshot(client);
    }
    sendMeta();
  }

  /** Resolve is looked at by the clock and on focus only on a computer for video; a turn that needs it looks itself. */
  const pollResolve = () => (roles.includes("video") ? refreshResolve() : Promise.resolve());

  let resolveCheck: Promise<void> | null = null;
  function refreshResolve(): Promise<void> {
    resolveCheck ??= options
      .checkResolve()
      .then(({ activity, ...checked }) => {
        const status = checked as ResolveStatus;
        resolve = status;
        const seen = openProject(status);
        watch.see(seen ? { project: seen.name, projectId: seen.id, activity } : null);
        if (previous && seen && isLinkedProject(previous.link, previous.local, seen)) previous = null;
        // Learns the project's id once it is seen open, and follows renames made in Resolve.
        const open = openProject(status);
        const owner = open ? ownerOf(open) : undefined;
        if (open && owner?.saved.link) {
          const next = refreshedLink(owner.saved.link, owner.saved.local, open);
          if (JSON.stringify(next) !== JSON.stringify({ link: owner.saved.link, local: owner.saved.local })) {
            const renamed = next.link.name !== owner.saved.link.name;
            setLink(owner, next, renamed ? `Resolve project renamed to "${open.name}"` : `Link to Resolve project "${open.name}"`);
          }
        }
        sendMeta();
      })
      .finally(() => {
        resolveCheck = null;
      });
    return resolveCheck;
  }

  function sameLink(a: { link: ResolveLink; local: LocalLink }, project: SavedProject): boolean {
    const b = project.link;
    if (!b || a.link.kind !== b.kind || a.link.name !== b.name) return false;
    if (a.link.projectId && b.projectId) return a.link.projectId === b.projectId;
    const dbA = a.local.database;
    const dbB = project.local.database;
    return !dbA || !dbB || (dbA.name === dbB.name && (dbA.host ?? "") === (dbB.host ?? ""));
  }

  function linkFromSource(source: Extract<ProjectSource, { kind: "library" }>): { link: ResolveLink; local: LocalLink } {
    return {
      link: { kind: linkKind(source.database), name: source.name, projectId: null },
      local: { ...(source.database ? { database: source.database } : {}), folder: source.folder },
    };
  }

  function addLinked(client: Client, next: { link: ResolveLink; local: LocalLink }, collection: ProjectCollection | null, parent: string) {
    const existing = [...projects.values()].find((project) => sameLink(next, project.saved));
    if (existing) {
      toast(client, `"${projectName(existing.saved)}" is already in Linker-Edit.`, "info");
      select(client, defaultThread(existing.saved.id));
      return;
    }
    const state = addProject(store.create({ name: null, kind: "video", ...next, collection }, parent));
    state.history?.commitProjectFile(`Link to Resolve project "${next.link.name}"`).catch((error: unknown) => console.error(error));
    select(client, defaultThread(state.saved.id));
  }

  async function createInResolve(client: Client, sent: unknown, collection: ProjectCollection | null, parent: string) {
    const name = typeof sent === "string" ? sent.trim() : "";
    if (!options.resolveProjects || !name) return toast(client, "Give the project a name.");
    if (resolveBusy()) return toast(client, "Resolve is busy. Wait until the running turn or render finishes.");
    creating = name;
    toast(client, `Making "${name}" in Resolve…`, "info");
    sendMeta();
    try {
      const made = await options.resolveProjects.create(name);
      addLinked(client, linkFromOpen({ name: made.project.name, id: made.project.id, database: made.database }), collection, parent);
    } catch (error) {
      if (clients.has(client)) toast(client, `Couldn't make "${name}" in Resolve: ${errorText(error)}`);
    } finally {
      creating = null;
      await refreshResolve().catch(() => {});
      sendMeta();
    }
  }

  /**
   * A graphic project, with its first graphic: a copy of the user's GIMP file, or a blank one at a preset size, made in
   * GIMP before the project shows.
   */
  async function addGraphic(client: Client, source: Extract<ProjectSource, { kind: "graphic" }>, collection: ProjectCollection | null, parent: string) {
    const name = typeof source.name === "string" ? source.name.trim() : "";
    const from: { preset?: unknown; file?: unknown; template?: unknown } = source.from ?? {};
    const template = typeof from.template === "string" ? findTemplate(listTemplates(collections.templateRoots(collection?.id ?? null)), from.template) : undefined;
    if (typeof from.template === "string" && !template) return toast(client, `There is no template "${from.template}" for it any more.`);
    const file = template?.file ?? (typeof from.file === "string" ? expandHome(from.file) : null);
    const preset = typeof from.preset === "string" && Object.hasOwn(GRAPHIC_PRESETS, from.preset) ? from.preset : null;
    if (!name) return toast(client, "Give the graphic a name.");
    if (!file && !preset) return toast(client, "Pick a size, or a GIMP file to start from.");
    const gimp = options.gimp;
    if (!gimp) return toast(client, "This Linker-Edit makes no graphics.");
    const unusable = file && notAGimpFile(file);
    if (unusable) return toast(client, unusable);
    // A blank graphic is made in GIMP; a copy needs none until the agent works on it.
    if (!file && gimp.status().state !== "found" && (await gimp.check()).state !== "found") {
      return toast(client, `GIMP isn't installed on ${os.hostname()}. Get GIMP 3.2 or newer at ${GIMP_DOWNLOAD_URL}, then add the graphic.`);
    }
    const saved = store.create({ name, kind: "graphic", link: null, local: {}, collection }, parent);
    let problem: string | null = null;
    if (file) {
      try {
        copyGraphic(saved.dir, file);
      } catch (error) {
        problem = errorText(error);
      }
    } else {
      toast(client, `Making "${name}" in GIMP…`, "info");
      const made = await gimp.run("graphic_new", { name: folderName(name), preset }, { projectDir: saved.dir, templates: [] });
      if (made.isError) problem = made.text;
    }
    const state = addProject(saved);
    if (problem) toast(client, `Couldn't make the graphic: ${problem}`);
    if (clients.has(client)) select(client, defaultThread(state.saved.id));
    publishGraphic(state.saved.id);
  }

  /** A graphic design project, linked to one of the Figma files the plugin runs in, or to the next one. */
  function addDesign(client: Client, source: Extract<ProjectSource, { kind: "design" }>, collection: ProjectCollection | null, parent: string) {
    const name = typeof source.name === "string" ? source.name.trim() : "";
    if (!name) return toast(client, "Give the graphic design a name.");
    if (!options.figma) return toast(client, "This Linker-Edit makes no graphic designs.");
    const file = source.file ? options.figma.bridge.files().find((candidate) => candidate.file === source.file) : undefined;
    if (source.file && !file) return toast(client, "That Figma file stopped Linker-Edit's plugin. Run the plugin in it again, or pick another.");
    const state = addProject(store.create({ name, kind: "design", link: null, local: {}, collection, ...(file ? { figma: figmaLink(file) } : {}) }, parent));
    if (clients.has(client)) select(client, defaultThread(state.saved.id));
    publishGraphic(state.saved.id);
  }

  /** Why Resolve can't take stills of a video project's timeline now; null when it can. */
  function stillsRefusal(project: ProjectState): string | null {
    const { link } = project.saved;
    if (!link) return "This project has no Resolve project of its own. Add the video's Resolve project with Add project, then make the thumbnail there.";
    if (isOpen(project)) return null;
    const open = openProject(resolve);
    const now = resolve.state === "not_running" ? "Resolve isn't running." : open ? `Resolve has "${open.name}" open.` : `Resolve doesn't have "${link.name}" open.`;
    return `${now} The thumbnail starts from stills of the video: open "${link.name}" in Resolve, then make the thumbnail.`;
  }

  /**
   * Thumbnail: a graphic project for a video's YouTube thumbnail, in the video's brand, sub-brand or series and from its
   * thumbnail template when there is one. Its agent starts at once, with the video's title and stills of its main
   * timeline. Taking them needs the video open in Resolve; without them nothing is made, since a graphic's agent can't
   * reach Resolve to take them.
   */
  async function makeThumbnail(client: Client, projectId: string) {
    const video = projects.get(projectId);
    const { gimp, timelineStills } = options;
    if (!video || video.saved.kind !== "video" || !gimp || !timelineStills) return;
    const placed = video.saved.collection ? collections.place(video.saved.collection.id) : null;
    if (placed && "refusal" in placed) return toast(client, placed.refusal);
    if (gimp.status().state !== "found" && (await gimp.check()).state !== "found") {
      return toast(client, `GIMP isn't installed on ${os.hostname()}. Get GIMP 3.2 or newer at ${GIMP_DOWNLOAD_URL}, then make the thumbnail.`);
    }
    if (resolveBusy()) return toast(client, "Resolve is busy with a turn, a render or an open. Make the thumbnail when it's done.");
    stilling = projectId;
    sendMeta();
    const temp = path.join(os.tmpdir(), `linker-edit-stills-${randomUUID()}`);
    try {
      let taken: { timeline: string; files: string[] };
      try {
        fs.mkdirSync(temp);
        await refreshResolve();
        const refusal = stillsRefusal(video);
        if (refusal) return toast(client, refusal);
        taken = await timelineStills(video.saved.dir, temp, THUMBNAIL_STILLS);
        if (!taken.files.length) return toast(client, `Resolve exported no stills of "${taken.timeline}", so no thumbnail was made.`);
      } catch (error) {
        return toast(client, `Couldn't take stills in Resolve, so no thumbnail was made: ${errorText(error)}`);
      } finally {
        stilling = null;
        sendMeta();
      }
      const template = thumbnailTemplate(collections.templateRoots(placed?.collection.id ?? null));
      const name = `${projectName(video.saved)} thumbnail`;
      const saved = store.create({ name, kind: "graphic", link: null, local: {}, collection: placed && { id: placed.collection.id, name: placed.collection.name } });
      const stills = taken.files.map((file, index) => {
        const still = path.join(saved.dir, "stills", `still-${index + 1}${path.extname(file)}`);
        fs.mkdirSync(path.dirname(still), { recursive: true });
        fs.copyFileSync(file, still);
        return path.basename(still);
      });
      let problem: string | null = null;
      if (template) {
        try {
          copyGraphic(saved.dir, template.file);
        } catch (error) {
          problem = errorText(error);
        }
      } else {
        toast(client, `Making "${name}" in GIMP…`, "info");
        const made = await gimp.run("graphic_new", { name: folderName(name), preset: "youtube_thumbnail" }, { projectDir: saved.dir, templates: [] });
        if (made.isError) problem = made.text;
      }
      const state = addProject(saved);
      if (problem) toast(client, `Couldn't make the graphic: ${problem}`);
      const thread = newThread(state.saved.id);
      if (clients.has(client)) select(client, thread.id);
      publishGraphic(state.saved.id);
      const graphic = template ? `graphics/${path.basename(template.file)}, a copy of the template "${template.name}"` : `graphics/${folderName(name)}.xcf, a blank YouTube thumbnail`;
      void thread.send(
        [
          `Make the YouTube thumbnail for the video "${videoTitle(video.saved.dir) ?? projectName(video.saved)}".`,
          `${stills.length} stills from its timeline "${taken.timeline}" are in stills/, in the order they come in the video: ${stills.join(", ")}. Look at them, and build the thumbnail around the one that sells the video best.`,
          `Work on ${graphic}.`,
        ].join("\n\n"),
      );
    } catch (error) {
      toast(client, `Couldn't make the thumbnail: ${errorText(error)}`);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  /**
   * The folder a new project's folder is made in, as the client sent it: one on this computer that takes new folders.
   * The location of where the project goes is made the first time; any other folder has to be there already.
   */
  function parentFolder(sent: unknown, location: string): { dir: string } | { refusal: string } {
    const dir = typeof sent === "string" ? expandHome(sent.trim()) : "";
    if (!dir) return { refusal: "Pick the folder the project goes in." };
    if (path.resolve(dir) === path.resolve(location)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (error) {
        return { refusal: `Couldn't make the folder ${dir}: ${errorText(error)}` };
      }
    }
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { refusal: `There is no folder ${dir} on ${os.hostname()}.` };
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      return { refusal: `Linker-Edit can't make folders in ${dir}.` };
    }
    return { dir };
  }

  /** collectionId is the brand, sub-brand or series it goes in; it and the folder it goes in are checked before anything is added. */
  function addProjectFrom(client: Client, source: ProjectSource, collectionId: string | null) {
    const placed = collectionId ? collections.place(collectionId) : null;
    if (placed && "refusal" in placed) return toast(client, placed.refusal);
    const collection = placed && { id: placed.collection.id, name: placed.collection.name };
    if (source.kind === "folder") {
      const kind = projectKindIn(expandHome(source.dir));
      if (kind === "chat") return toast(client, "Chats stay on their own computer.");
      if (!shows(kind)) return toast(client, offHere(kind));
      let state: ProjectState;
      try {
        const adopted = store.adopt(expandHome(source.dir));
        state = addProject(adopted.project, adopted.threads);
        if (collection) collections.handle({ type: "move_project", projectId: state.saved.id, collectionId: collection.id });
      } catch (error) {
        return toast(client, errorText(error));
      }
      return select(client, defaultThread(state.saved.id));
    }
    const parent = parentFolder(source.parent, collections.location(collection?.id ?? null));
    if ("refusal" in parent) return toast(client, parent.refusal);
    if (source.kind === "new") return void createInResolve(client, source.name, collection, parent.dir);
    if (source.kind === "graphic") return void addGraphic(client, source, collection, parent.dir);
    if (source.kind === "design") return addDesign(client, source, collection, parent.dir);
    let next: { link: ResolveLink; local: LocalLink };
    if (source.kind === "open") {
      const open = openProject(resolve);
      if (!open) return toast(client, "Open a project in Resolve first.");
      next = linkFromOpen(open);
    } else {
      if (!source.name.trim()) return toast(client, "Pick a project.");
      next = linkFromSource(source);
    }
    addLinked(client, next, collection, parent.dir);
  }

  /** Keeps a copy of a project on Drive in a new folder inside parent, and adds it. */
  async function mirrorFromDrive(client: Client, folderId: unknown, parent: unknown) {
    if (!driveBrands || typeof folderId !== "string" || typeof parent !== "string") return;
    if (!parent.trim()) return toast(client, "Pick the folder the copy goes in.");
    if ([...projects.values()].some(({ saved }) => saved.drive?.folderId === folderId)) return toast(client, "This computer has a copy of that project already.");
    try {
      const adopted = store.adopt(await driveBrands.mirror(folderId, expandHome(parent.trim())), { mirrored: true });
      const state = addProject(adopted.project, adopted.threads);
      select(client, defaultThread(state.saved.id));
    } catch (error) {
      toast(client, errorText(error));
    }
  }

  /** Puts a project on Drive, in its brand's folder there, and keeps this computer's copy in sync with it, both ways. */
  async function moveToDrive(client: Client, projectId: string) {
    const project = projects.get(projectId);
    if (!project || !driveBrands) return;
    const name = projectName(project.saved);
    if (project.saved.drive) return toast(client, `"${name}" is on Google Drive already.`);
    if (project.saved.kind === "setup") return toast(client, "Training threads stay on this computer.");
    if (project.saved.kind === "chat") return toast(client, "Chats stay on this computer.");
    try {
      await driveBrands.moveToDrive({ dir: project.saved.dir, name, in: project.saved.collection?.id ?? null }, (drive) => {
        project.saved = { ...project.saved, drive, mirrored: true };
        store.saveProject(project.saved);
      });
    } catch (error) {
      return toast(client, `Couldn't put "${name}" on Google Drive: ${errorText(error)}`);
    }
    project.history?.commitProjectFile("Put the project on Google Drive").catch((error: unknown) => console.error("Couldn't commit linker-edit.json", error));
    syncDrive(project.saved);
    sendMeta();
    void driveBrands.refresh();
  }

  function updateProject(projectId: string, changes: { name?: string; autonomous?: boolean }) {
    const project = projects.get(projectId);
    if (!project) return;
    const { saved } = project;
    const name = changes.name === undefined ? saved.name : changes.name.trim() || null;
    project.saved = { ...saved, name, ...(typeof changes.autonomous === "boolean" ? { autonomous: changes.autonomous } : {}) };
    store.saveProject(project.saved);
    if (project.saved.autonomous !== saved.autonomous) prepareFolder(project.saved);
    if (name !== saved.name) {
      project.history?.commitProjectFile(`Rename project to "${projectName(project.saved)}"`).catch((error: unknown) => console.error(error));
      placeOnDrive(project.saved);
    }
    sendMeta();
  }

  /** A video started from its brief. Its files are written when nothing can refuse the turn any more, so a refused start can be sent again. */
  function startVideo(client: Client, current: { thread: Thread; projectId: string }, sent: unknown) {
    const project = projects.get(current.projectId);
    if (!project || project.saved.kind !== "video" || current.thread.busy) return;
    const brief = parseBrief(sent);
    if ("refusal" in brief) return toast(client, brief.refusal);
    const taken = briefRefusal(project.saved.dir, brief);
    if (taken) return toast(client, taken);
    void current.thread.send(`Make the first cut of "${brief.title}" on your own. The brief is in ${PROJECT_NOTES_FILE}.`, {
      begin: () => {
        const problem = writeBrief(project.saved.dir, brief);
        if (problem) return problem;
        updateProject(current.projectId, { autonomous: true });
        if (current.thread.title === DEFAULT_TITLE) current.thread.rename(brief.title);
        prepareFolder(project.saved);
        publishProjectFile(current.projectId);
        return null;
      },
    });
  }

  function relink(client: Client, projectId: string) {
    const project = projects.get(projectId);
    const open = openProject(resolve);
    if (project && !PROJECT_KINDS[project.saved.kind].ownsResolveProject) return;
    if (!project || !open) {
      if (project) toast(client, "Open the project in Resolve first, then link it.");
      return;
    }
    const owner = ownerOf(open);
    if (owner && owner !== project) {
      toast(client, `"${open.name}" already belongs to the project "${projectName(owner.saved)}".`);
      return;
    }
    const next = linkFromOpen(open);
    setLink(project, { link: next.link, local: { ...project.saved.local, ...next.local } }, `Link to Resolve project "${open.name}"`);
  }

  function removeProject(projectId: string) {
    const project = projects.get(projectId);
    if (!project) return;
    for (const thread of projectThreads(projectId)) {
      thread.dispose();
      threads.delete(thread.id);
    }
    projects.delete(projectId);
    store.removeProject(projectId);
    options.driveSync?.stop(projectId);
    for (const [client, view] of clients) {
      if (view.threadId && !threads.has(view.threadId)) {
        clients.set(client, { threadId: defaultThread() });
        sendSnapshot(client);
      }
    }
    sendMeta();
  }

  async function openLinked(project: ProjectState, link: ResolveLink, openOptions?: OpenOptions) {
    // A project on Google Drive opens only on the device that holds it, as the newest version any device handed over.
    const handoff = handoffOf(project.saved);
    const claim = handoff ? await options.handoff!.claim(handoff) : null;
    const drp = claim?.drp ?? null;
    const replace = drp && { drp: drp.file, backup: replacedCopyBackup(project.saved.dir, link.name), projectId: link.projectId };
    // Resolve gives what it imports a new id.
    const target = replace ? { ...link, projectId: null } : link;
    let opened: OpenedProject;
    try {
      opened = await options.resolveProjects!.open(target, project.saved.local, { ...openOptions, ...(replace ? { replace } : {}) });
    } catch (error) {
      // A lock taken for an open that failed would keep the project from every other device.
      if (claim?.took) await options.handoff!.release(handoff!).catch(() => {});
      throw error;
    }
    const open: OpenProject = { name: opened.project.name, id: opened.project.id, database: opened.database };
    if (target.projectId && open.id && target.projectId !== open.id) {
      throw new Error(`Resolve opened a different project named "${open.name}" than the one this project is linked to.`);
    }
    const next = refreshedLink(target, project.saved.local, open);
    setLink(project, { ...next, local: opened.folder ? { ...next.local, folder: opened.folder } : next.local }, `Link to Resolve project "${open.name}"`);
    if (!drp) return;
    options.handoff!.imported(handoff!, drp.md5);
    // Media on Drive sits in the project's folder, wherever that is on this computer.
    try {
      const { offline } = await options.resolveProjects!.relinkMedia(project.saved.dir);
      if (offline.length > 0) {
        const clips = offline.length === 1 ? "1 clip stays" : `${offline.length} clips stay`;
        toast(null, `${clips} offline in "${open.name}": the files aren't in the project's folder, such as ${offline[0]}.`);
      }
    } catch (error) {
      toast(null, `Couldn't relink the media of "${open.name}" to this computer's copy of its folder: ${errorText(error)}`);
    }
  }

  /** After a Drive sync pass of a project on Drive: follows its lock, and hands it over when another device asked. */
  async function handoffPassed(projectId: string, remote: RemoteView) {
    const project = projects.get(projectId);
    const handoff = project && handoffOf(project.saved);
    if (!handoff) return;
    const before = options.handoff!.standing(handoff);
    try {
      const standing = await options.handoff!.passed(handoff, remote);
      if (before?.state === "elsewhere" && standing.state === "here") {
        toast(null, `${before.lock.holder.name} handed "${projectName(project.saved)}" over. Open it in Resolve to edit it here.`, "info");
      }
      // Open here without Linker-Edit opening it, so nothing took it: other devices must see who edits it, and ask.
      if (standing.state === "free" && isOpen(project)) await options.handoff!.take(handoff);
      if (standing.state === "here" && standing.lock.wanted && !resolveBusy()) await handOff(project, handoff);
      handoffProblems.delete(projectId);
    } catch (error) {
      handoffProblems.set(projectId, errorText(error));
      console.error(`Couldn't hand "${projectName(project.saved)}" over:`, error);
    }
    sendMeta();
  }

  async function handOff(project: ProjectState, handoff: HandoffProject) {
    handingOff = project.saved.id;
    sendMeta();
    try {
      const to = await options.handoff!.handOff(handoff, (file) => options.resolveProjects!.exportProject(project.saved.link!, project.saved.local, file));
      if (to) toast(null, `Handed "${projectName(project.saved)}" over to ${to.name}.`, "info");
    } finally {
      handingOff = null;
      await refreshResolve().catch(() => {});
    }
  }

  async function handoffAction(client: Client, projectId: string, action: "ask" | "take_over") {
    const project = projects.get(projectId);
    const handoff = project && handoffOf(project.saved);
    if (!handoff) return;
    try {
      if (action === "ask") {
        const lock = await options.handoff!.ask(handoff);
        toast(client, `Asked ${lock.holder.name} to hand "${projectName(project.saved)}" over.`, "info");
      } else {
        await options.handoff!.takeOver(handoff);
        await openInResolve(client, projectId);
      }
    } catch (error) {
      toast(client, errorText(error));
    }
    sendMeta();
  }

  async function openInResolve(client: Client, projectId: string) {
    const project = projects.get(projectId);
    const link = project?.saved.link;
    if (!project || !link || !options.resolveProjects) return;
    if (resolveBusy()) {
      toast(client, "Resolve is busy. Wait until the running turn or render finishes.");
      return;
    }
    opening = projectId;
    sendMeta();
    try {
      await openLinked(project, link);
    } catch (error) {
      toast(client, `Couldn't open "${link.name}" in Resolve: ${errorText(error)}`);
    } finally {
      opening = null;
      await refreshResolve().catch(() => {});
      sendMeta();
    }
  }

  async function exportToFolder(client: Client, projectId: string) {
    const project = projects.get(projectId);
    const link = project?.saved.link;
    if (!project || !link || !options.resolveProjects) return;
    // Blackmagic Cloud's terms don't allow scripts to use the service.
    if (link.kind === "cloud") return toast(client, `"${link.name}" is a Blackmagic Cloud project. Export it in Resolve yourself.`);
    // On Google Drive, Resolve here may have an old copy, and the export would go to every device.
    const standing = standingOf(project.saved);
    if (standing?.state === "elsewhere") return toast(client, elsewhereText(standing));
    if (standing?.state === "here" && standing.update) return toast(client, NEWER_ELSEWHERE);
    if (resolveBusy()) return toast(client, "Resolve is busy. Wait until the running turn or render finishes.");
    exporting = projectId;
    sendMeta();
    // Exported to the state folder first, so a failed export leaves the last one in place.
    const temp = path.join(project.saved.dir, STATE_DIR, "export.drp");
    const file = path.join(project.saved.dir, drpName(link.name));
    try {
      fs.mkdirSync(path.dirname(temp), { recursive: true });
      fs.rmSync(temp, { force: true });
      await options.resolveProjects.exportProject(link, project.saved.local, temp);
      fs.renameSync(temp, file);
      toast(client, `Exported "${link.name}" to ${path.basename(file)} in its project folder.`, "info");
    } catch (error) {
      toast(client, `Couldn't export "${link.name}": ${errorText(error)}`);
    } finally {
      exporting = null;
      sendMeta();
    }
  }

  async function loadLibrary(client: Client) {
    if (!options.resolveProjects) return;
    try {
      send(client, { type: "library", library: await options.resolveProjects.library() });
    } catch (error) {
      send(client, { type: "library", library: { error: errorText(error) } });
    }
  }

  async function sendFolders(client: Client, requestId: number, dir: string) {
    try {
      send(client, { type: "folders", requestId, listing: await browseFolders(dir) });
    } catch (error) {
      send(client, { type: "folders", requestId, listing: { error: errorText(error) } });
    }
  }

  /**
   * The thread whose turn may use Resolve now, or why none may. caller is the thread the agent's MCP server names:
   * a graphic turn runs beside the one in Resolve, and never gets to use it.
   */
  function runningTurn(caller?: unknown): { thread: Thread; projectId: string; dir: string; signal: AbortSignal | undefined } | { refusal: string } {
    const entry = turnOwner ? threads.get(turnOwner) : undefined;
    const dir = entry ? projects.get(entry.projectId)?.saved.dir : undefined;
    if (!entry?.thread.busy || !dir) return { refusal: "No Linker-Edit turn is running, so Resolve calls are refused." };
    if (caller !== undefined && caller !== turnOwner) return { refusal: "This thread's turn doesn't work in Resolve, so Resolve calls are refused." };
    const signal = entry.thread.signal ?? undefined;
    if (signal?.aborted) return { refusal: "The user stopped this turn." };
    return { thread: entry.thread, projectId: entry.projectId, dir, signal };
  }

  /**
   * Before an agent changes Resolve: in "ask" mode the change waits for the user, for every agent alike, and the
   * project is backed up first. A refusal's text, or null when it may go on.
   */
  async function allowChange(thread: Thread, tool: string, input: Record<string, unknown>): Promise<string | null> {
    if (approvalMode === "ask" && !(await thread.requestApproval(`mcp__${LINKER_MCP_NAME}__${tool}`, input))) {
      return "The user declined this action.";
    }
    try {
      await thread.backup();
      return null;
    } catch (error) {
      return errorText(error);
    }
  }

  /** Keeps Resolve taken while an agent's call runs: a stopped turn ends before its last call has wound down. */
  async function holdingResolve<T>(run: () => Promise<T>, tracked = true): Promise<T> {
    toolCalls += 1;
    const call = run();
    if (tracked) inFlight.add(call);
    try {
      return await call;
    } finally {
      inFlight.delete(call);
      toolCalls -= 1;
      if (toolCalls === 0) sendMeta();
    }
  }

  // --- Library ---

  // What each client's library page shows, so it's sent again whenever the library changes.
  const libraryViews = new Map<Client, { scope: LibraryScope; query: LibraryQuery }>();
  options.library?.onChange(sendLibraryViews);

  /** The libraries a project gets, least specific first. Workspaces and series will add theirs in between. */
  function libraryChain(projectId: string | null): LibraryLink[] {
    const chain: LibraryLink[] = [{ scope: { kind: "universal" }, label: "Universal", folders: options.library?.folders() ?? [] }];
    const project = projectId ? projects.get(projectId) : undefined;
    if (project && project.saved.kind !== "chat") {
      chain.push({ scope: { kind: "project", projectId: project.saved.id }, label: projectName(project.saved), folders: projectFolders(project.saved.local) });
    }
    return chain;
  }

  function allLibraryFolders(): LibraryFolder[] {
    return [...(options.library?.folders() ?? []), ...[...projects.values()].flatMap((project) => projectFolders(project.saved.local))];
  }

  function libraryLink(scope: LibraryScope | undefined): LibraryLink | null {
    if (scope?.kind === "universal") return libraryChain(null)[0]!;
    if (scope?.kind === "project") {
      const project = projects.get(scope.projectId);
      if (project && project.saved.kind !== "chat") return libraryChain(scope.projectId).at(-1)!;
    }
    return null;
  }

  function saveLibraryFolders(scope: LibraryScope, folders: LibraryFolder[]) {
    if (scope.kind === "universal") {
      options.library?.saveFolders(folders);
      return;
    }
    const project = projects.get(scope.projectId);
    if (!project) return;
    project.saved = { ...project.saved, local: withProjectFolders(project.saved.local, folders) };
    store.saveProject(project.saved);
  }

  function libraryView(client: Client, wanted: { scope: LibraryScope; query: LibraryQuery }): LibraryView {
    const current = clients.get(client)?.threadId;
    const projectId = current ? (threads.get(current)?.projectId ?? null) : null;
    const link = libraryLink(wanted.scope) ?? libraryChain(null)[0]!;
    const scopes = libraryChain(projectId).map(({ scope, label }) => ({ scope, label }));
    if (link.scope.kind === "project" && !scopes.some((entry) => JSON.stringify(entry.scope) === JSON.stringify(link.scope))) {
      scopes.push({ scope: link.scope, label: link.label });
    }
    const files = options.library?.search([link], wanted.query) ?? [];
    return {
      scope: link.scope,
      scopes,
      folders: link.folders.map((folder) => options.library!.status(folder)),
      files: files.slice(0, LIBRARY_PAGE),
      total: files.length,
    };
  }

  function sendLibraryViews() {
    for (const [client, wanted] of libraryViews) send(client, { type: "library_view", view: libraryView(client, wanted) });
  }

  /** The library page's messages: what it shows, and changes to folders and files. Files on disk are never touched. */
  function libraryMessage(client: Client, message: LibraryClientMessage) {
    const library = options.library;
    if (!library) return;
    try {
      switch (message.type) {
        case "library_open":
          libraryViews.set(client, { scope: message.scope, query: message.query && typeof message.query === "object" ? message.query : {} });
          break;
        case "library_close":
          libraryViews.delete(client);
          return;
        case "library_add_folder": {
          const link = libraryLink(message.scope);
          if (!link) return;
          const folder = newFolder({ ...message.folder, path: expandHome(String(message.folder?.path ?? "")) }, link.folders);
          saveLibraryFolders(link.scope, [...link.folders, folder]);
          void library.scan(folder);
          break;
        }
        case "library_add_folders": {
          const link = libraryLink(message.scope);
          if (!link || !Array.isArray(message.folders)) return;
          const added: LibraryFolder[] = [];
          const problems: string[] = [];
          for (const fields of message.folders.slice(0, 200)) {
            try {
              added.push(newFolder({ ...fields, path: expandHome(String(fields?.path ?? "")) }, [...link.folders, ...added]));
            } catch (error) {
              problems.push(errorText(error));
            }
          }
          if (added.length) saveLibraryFolders(link.scope, [...link.folders, ...added]);
          for (const folder of added) void library.scan(folder);
          if (problems.length) toast(client, problems.length === 1 ? problems[0]! : `${problems.length} folders weren't added: ${problems.join(" ")}`);
          break;
        }
        case "library_sort_folder": {
          const requestId = message.requestId;
          sortFolder(expandHome(String(message.path ?? "")))
            .then((sort) => send(client, { type: "library_sorted", requestId, sort }))
            .catch((error: unknown) => send(client, { type: "library_sorted", requestId, sort: { error: errorText(error) } }));
          return;
        }
        case "library_update_folder": {
          const link = libraryLink(message.scope);
          const old = link?.folders.find((folder) => folder.id === message.folderId);
          if (!link || !old) return;
          const changes = message.changes ?? {};
          const next = cleanFolder({ ...old, ...changes, id: old.id, path: changes.path === undefined ? old.path : expandHome(String(changes.path)) });
          if (!next) throw new Error("Pick a kind and a folder.");
          if (next.path !== old.path) checkFolder(next, link.folders);
          saveLibraryFolders(link.scope, link.folders.map((folder) => (folder.id === old.id ? next : folder)));
          if (next.path !== old.path || next.kind !== old.kind) {
            library.forget(old);
            void library.scan(next);
          }
          break;
        }
        case "library_remove_folder": {
          const link = libraryLink(message.scope);
          const old = link?.folders.find((folder) => folder.id === message.folderId);
          if (!link || !old) return;
          saveLibraryFolders(link.scope, link.folders.filter((folder) => folder.id !== old.id));
          library.forget(old);
          break;
        }
        case "library_rescan": {
          const folder = allLibraryFolders().find((candidate) => candidate.id === message.folderId);
          if (folder) void library.scan(folder);
          return;
        }
        case "library_update_file": {
          const folder = allLibraryFolders().find((candidate) => candidate.id === message.folderId);
          const parts = typeof message.rel === "string" ? message.rel.split("/") : [];
          if (!folder || !parts.length || parts.some((part) => !part || part === "." || part === "..")) return;
          library.updateFile(path.join(folder.path, ...parts), {
            ...(typeof message.star === "boolean" ? { star: message.star } : {}),
            ...(message.tags === undefined ? {} : { tags: cleanTags(message.tags) }),
            ...(typeof message.note === "string" ? { note: message.note.trim().slice(0, 2000) } : {}),
          });
          return;
        }
      }
    } catch (error) {
      toast(client, errorText(error));
    }
    sendLibraryViews();
  }

  async function libraryTool(tool: string, input: Record<string, unknown>, caller?: unknown): Promise<{ text: string; isError: boolean }> {
    const library = options.library;
    if (!library) return { text: "The library is off in this Linker-Edit.", isError: true };
    const turn = runningTurn(caller);
    // A search only reads, so it works between turns too, in the universal library.
    const chain = libraryChain("refusal" in turn ? null : turn.projectId);
    if (tool === LIBRARY_SEARCH) {
      const limit = typeof input.limit === "number" && input.limit > 0 ? Math.min(Math.floor(input.limit), 100) : 30;
      const found = library.search(chain, queryFromInput(input));
      const folders = new Map(chain.flatMap((link) => link.folders).map((folder) => [folder.id, folder]));
      const scanning = [...folders.values()].filter((folder) => library.status(folder).scanning).map((folder) => `"${folder.label}"`);
      const notes = [
        ...(folders.size === 0 ? ["The library has no folders yet. The user adds them on Linker-Edit's library page."] : []),
        ...(scanning.length ? [`Still reading ${scanning.join(", ")}: more files may show up in a minute.`] : []),
        ...(found.length > limit ? [`${found.length - limit} more match. Narrow it down, or raise limit.`] : []),
      ];
      const results = found.slice(0, limit).map((file) => describeFile(file, folders.get(file.folderId)!));
      return { text: JSON.stringify({ results, total: found.length, ...(notes.length ? { note: notes.join(" ") } : {}) }), isError: false };
    }
    if (tool !== LIBRARY_IMPORT) return { text: `There is no library tool called ${tool}.`, isError: true };
    const run = options.resolveTools;
    if ("refusal" in turn) return { text: turn.refusal, isError: true };
    if (!run) return { text: "Linker-Edit can't reach Resolve's tools here.", isError: true };
    const project = projects.get(turn.projectId)!;
    if (!PROJECT_KINDS[project.saved.kind].ownsResolveProject) return { text: SETUP_REFUSAL, isError: true };
    try {
      const result = await holdingResolve(() =>
        libraryImport(input, {
          find: (file) => library.find(chain, file),
          resolve: async (name, args) => (await run(name, args, turn.dir, turn.signal)).text,
          allowChange: (args) => allowChange(turn.thread, LIBRARY_IMPORT, args),
          recordUse: (file, use) => library.recordUse(file, { ...use, at: new Date().toISOString() }),
          project: { id: project.saved.id, name: projectName(project.saved) },
          currentTimeline: resolve.state === "connected" ? resolve.timeline : null,
        }),
      );
      return { text: JSON.stringify(result), isError: false };
    } catch (error) {
      return { text: errorText(error), isError: true };
    }
  }

  /** The agents' study tools: they only read media files, so they need no turn and no Resolve. */
  async function studyTool(tool: string, input: Record<string, unknown>, caller?: unknown): Promise<{ text: string; isError: boolean; images?: string[] }> {
    if (!options.study || !isStudyTool(tool)) return { text: `There is no study tool called ${tool}.`, isError: true };
    const entry = typeof caller === "string" ? threads.get(caller) : undefined;
    const turn = runningTurn(caller);
    const signal = entry?.thread.busy ? (entry.thread.signal ?? undefined) : "refusal" in turn ? undefined : turn.signal;
    try {
      return { ...(await options.study.run(tool, input, signal)), isError: false };
    } catch (error) {
      return { text: errorText(error), isError: true };
    }
  }

  /**
   * The agents' brief tools. New rules and lessons steer every later edit, so they wait for the user in full
   * access too; the agent's own notes on an example don't.
   */
  async function briefTool(tool: string, input: Record<string, unknown>, caller?: unknown): Promise<{ text: string; isError: boolean }> {
    if (!isBriefTool(tool)) return { text: `There is no brief tool called ${tool}.`, isError: true };
    const turn = runningTurn(caller);
    if ("refusal" in turn) return { text: "No Linker-Edit turn is running, so the brief can't be changed.", isError: true };
    const project = projects.get(turn.projectId)!.saved;
    try {
      if (tool === SAVE_EXAMPLE) return { text: collections.saveExample(project, input), isError: false };
      const proposal = tool === SAVE_BRIEF ? collections.proposeBrief(project, input) : collections.proposeLesson(project, input, projectName(project));
      if ("error" in proposal) return { text: proposal.error, isError: true };
      if (!(await turn.thread.requestApproval(`mcp__${LINKER_MCP_NAME}__${tool}`, proposal.shows))) {
        return { text: "The user declined this change. Ask what they'd like instead; don't propose the same again.", isError: true };
      }
      return { text: proposal.apply(), isError: false };
    } catch (error) {
      return { text: errorText(error), isError: true };
    }
  }

  /** The agents' skills, for the project of the calling thread's turn: a graphic turn runs beside the one in Resolve. */
  async function skillTool(tool: string, input: Record<string, unknown>, caller?: unknown): Promise<{ text: string; isError: boolean }> {
    if (tool !== READ_SKILL) return { text: `There is no skill tool called ${tool}.`, isError: true };
    const entry = typeof caller === "string" ? threads.get(caller) : turnOwner ? threads.get(turnOwner) : undefined;
    const project = entry?.thread.busy ? projects.get(entry.projectId)?.saved : undefined;
    if (!project) return { text: "No Linker-Edit turn is running, so there is no project to read skills for.", isError: true };
    try {
      const file = typeof input.file === "string" ? input.file : undefined;
      return { text: readSkill(collections.skillRoots(project), String(input.name ?? ""), file, project.kind), isError: false };
    } catch (error) {
      return { text: errorText(error), isError: true };
    }
  }

  /**
   * The agents' graphic tools, in the graphic or graphic design project of the calling thread's turn, run in the program
   * it's made in. GIMP's one worker takes every graphic turn's calls in order, and each Figma file's plugin its own, beside
   * the turn in Resolve. In supervised mode changes wait for the user.
   */
  async function graphicTool(tool: string, input: Record<string, unknown>, caller: unknown): Promise<GraphicReply> {
    const entry = typeof caller === "string" ? threads.get(caller) : undefined;
    const project = entry && projects.get(entry.projectId);
    const program = project && graphicProgram(project.saved);
    if (!entry?.thread.busy || !project || !program) {
      return { text: "No turn is running in a graphic project for this thread, so graphic tools are refused.", isError: true };
    }
    const definition = program.tools.find((candidate) => candidate.name === tool);
    if (!definition) return { text: `There is no graphic tool called ${tool}.`, isError: true };
    if (entry.thread.signal?.aborted) return { text: "The user stopped this turn.", isError: true };
    if (approvalMode === "ask" && !definition.annotations.readOnlyHint && !(await entry.thread.requestApproval(`mcp__${LINKER_MCP_NAME}__${tool}`, input))) {
      return { text: "The user declined this action.", isError: true };
    }
    const result = await program.run(tool, input, project.saved);
    if (!result) return { text: `There is no graphic tool called ${tool}.`, isError: true };
    if (!result.isError && !definition.annotations.readOnlyHint) {
      const name = typeof input.name === "string" ? input.name.replace(/\.xcf$/i, "").trim() : null;
      const opened = name === null ? undefined : inGimp.get(gimpKey(project.saved.id, name));
      if (opened && tool !== "render" && tool !== "export") opened.outdated = true;
      if (name !== null) project.history?.hashAhead?.(name).catch((error: unknown) => console.error(`Couldn't hash ${name} into the edit history`, error));
      publishGraphic(project.saved.id);
    }
    return result;
  }

  /** A message from the calling thread's "linker_cool" MCP server, for Linker's own tools. In supervised mode Linker's changes wait for the user. */
  async function linkerMcp(message: unknown, caller: unknown) {
    const entry = typeof caller === "string" ? threads.get(caller) : undefined;
    if (!entry?.thread.busy) return answerLocally(message, "No Linker-Edit turn is running for this thread, so Linker's tools are refused.");
    if (!options.linkerTools) return answerLocally(message, SIGNED_OUT);
    const { thread } = entry;
    return options.linkerTools(message, approvalMode === "ask" ? (tool, input) => thread.requestApproval(tool, input) : undefined);
  }

  /**
   * Edit template: a graphic project whose one graphic is the template itself, in the library, made on first use and
   * in the template's brand, sub-brand or series.
   */
  function editTemplate(client: Client, collectionId: string | null, name: string) {
    const root = collections.templateRoot(collectionId);
    const template = root && templatesIn(root).find((candidate) => candidate.name === name);
    if (!template) return toast(client, `There is no template "${name}" any more.`);
    const same = (file: string | undefined) => !!file && path.resolve(file).toLowerCase() === path.resolve(template.file).toLowerCase();
    let project = [...projects.values()].find((candidate) => same(candidate.saved.template));
    if (!project) {
      const placed = collectionId === null ? null : collections.place(collectionId);
      if (placed && "refusal" in placed) return toast(client, placed.refusal);
      const collection = placed && { id: placed.collection.id, name: placed.collection.name };
      project = addProject(store.create({ name: `${name} template`, kind: "graphic", link: null, local: {}, collection, template: template.file }));
    }
    select(client, projectThreads(project.saved.id).find((thread) => !thread.archived)?.id ?? newThread(project.saved.id).id);
    publishGraphic(project.saved.id);
  }

  /** Puts a copy of a template project's template back, renders it for the panel, and shows the template's new look. */
  async function restoreBackup(client: Client, projectId: string, backup: unknown) {
    const project = projects.get(projectId);
    const { template } = project?.saved ?? {};
    if (!project || !template || typeof backup !== "string") return;
    if ([...threads.values()].some((entry) => entry.projectId === projectId && entry.thread.busy)) return toast(client, "Wait until the agent's turn here is done.");
    try {
      restoreTemplate(project.saved.dir, template, backup);
    } catch (error) {
      return toast(client, errorText(error));
    }
    const name = path.basename(template, path.extname(template));
    const rendered = options.gimp ? await options.gimp.run("render", { name }, graphicProject(project.saved)) : null;
    const stale = renderFile(project.saved.dir, name);
    // A render of the version it replaced would show what isn't there any more.
    if (stale && (!rendered || rendered.isError)) fs.rmSync(stale, { force: true });
    publishGraphic(projectId);
    sendMeta();
  }

  /** A brand's, sub-brand's or series' training thread: its newest one, in a setup project made for it on first use. */
  function openSetup(client: Client, collectionId: string) {
    const collection = collections.get(collectionId);
    if (!collection) return;
    const existing = [...projects.values()].find((project) => project.saved.kind === "setup" && project.saved.collection?.id === collectionId);
    const project =
      existing ??
      addProject(store.create({ name: `${collection.name} training`, kind: "setup", link: null, local: {}, collection: { id: collection.id, name: collection.name } }));
    select(client, projectThreads(project.saved.id).find((thread) => !thread.archived)?.id ?? newThread(project.saved.id).id);
  }

  /** A new chat, or the empty one there is, in this computer's chats: a project made on first use. */
  function openChat(client: Client) {
    const chats =
      [...projects.values()].find((project) => project.saved.kind === "chat") ??
      addProject(store.create({ name: "No project", kind: "chat", link: null, local: {}, icon: CHATS_ICON }));
    select(client, newThread(chats.saved.id).id);
  }

  /** Brands, sub-brands and series: create, update, delete, and moving a project into one. */
  function handleCollectionMessage(client: Client, message: ClientMessage) {
    const refusal = collections.handle(message);
    if (refusal) toast(client, refusal);
  }

  /** The kinds of project a message makes, opens or works on, as named by the project or thread it's about. */
  function kindsIn(message: ClientMessage): ProjectKind[] {
    const projectId = "projectId" in message ? message.projectId : "threadId" in message ? threads.get(message.threadId)?.projectId : undefined;
    const named = typeof projectId === "string" ? projects.get(projectId)?.saved.kind : undefined;
    // A folder's kind is in its linker-edit.json, read when it's added.
    const added = message.type === "add_project" && message.source.kind !== "folder" ? (message.source.kind === "graphic" ? "graphic" : "video") : undefined;
    return [named, added ?? MAKES[message.type]].filter((kind) => kind !== undefined);
  }

  // Only a kind that works in a program can be off.
  const offHere = (kind: ProjectKind) =>
    `Projects in ${PROGRAM_NAME[PROJECT_KINDS[kind].worksIn!]} are off on ${os.hostname()}. Turn them on under This computer in Settings, General.`;

  function handleMessage(client: Client, message: ClientMessage) {
    if (isLibraryMessage(message)) return libraryMessage(client, message);
    // Projects of a kind whose role is off aren't listed, and take nothing; a window still on one just doesn't move.
    const off = kindsIn(message).find((kind) => !shows(kind));
    if (off) return message.type === "select_thread" ? undefined : toast(client, offHere(off));
    const view = clients.get(client);
    const current = view?.threadId ? threads.get(view.threadId) : undefined;
    switch (message.type) {
      case "send": {
        const text = message.text.trim();
        if (!text) break;
        const id = isMessageId(message.id) ? message.id : undefined;
        if (id) {
          if (taken.has(id) || current?.thread.has(id)) break;
          taken.set(id, current !== undefined);
        }
        const mode = message.mode === "queue" ? "queue" : "steer";
        void (current?.thread.send(text, { compactFirst: message.compactFirst === true, mode, id }) ?? Promise.resolve(null)).then((refusal) => {
          if (!id) return;
          // One refused while its page was gone goes back to the composer when that page asks.
          if (refusal !== null) taken.delete(id);
          send(client, { type: "sent", id, arrived: current !== undefined });
        });
        break;
      }
      case "recall": {
        if (!isMessageId(message.id)) break;
        const { id } = message;
        const arrived = taken.get(id) ?? threads.get(message.threadId)?.thread.has(id) === true;
        // One that didn't goes back to the composer, so it mustn't start a turn if the old connection still delivers it.
        taken.set(id, arrived);
        send(client, { type: "sent", id, arrived });
        break;
      }
      case "queue_remove":
        current?.thread.removeQueued(message.id);
        break;
      case "queue_steer":
        current?.thread.sendQueued(message.id);
        break;
      case "queue_to_front":
        current?.thread.queueFirst(message.id);
        break;
      case "start_video":
        if (current) startVideo(client, current, message.brief);
        break;
      case "compact":
        current?.thread.compact();
        break;
      case "stop":
        current?.thread.stop();
        break;
      case "set_provider":
      case "set_default_provider": {
        if (!isProvider(message.provider)) break;
        if (!agents.enabled(message.provider)) {
          toast(client, `${AGENTS[message.provider].label} is turned off in Settings → Agents.`);
          break;
        }
        if (agents.installing(message.provider)) {
          toast(client, `${AGENTS[message.provider].label} is installing. Wait for it to finish.`);
          break;
        }
        if (agents.state(message.provider) === "not_installed") {
          toast(client, `${AGENTS[message.provider].label} isn't installed. Install it in Settings → Agents.`);
          break;
        }
        if (message.type === "set_provider" && current) {
          const asked = modelChoice(message);
          if (!asked) break;
          const { thread } = current;
          // What runs even when the CLI no longer lists it: the thread's own, or what another agent's new threads start with.
          const kept = message.provider === thread.provider ? thread.choice : agents.newThreads(message.provider);
          const choice = asked.model === undefined && asked.effort === undefined ? kept : asked;
          const refusal = agents.choiceRefusal(message.provider, choice, kept);
          if (refusal) {
            toast(client, refusal);
            break;
          }
          thread.select(message.provider, choice);
        }
        lastProvider = message.provider;
        options.settings?.save({ defaultProvider: lastProvider });
        sendMeta();
        break;
      }
      case "set_agent_defaults": {
        const choice = isProvider(message.provider) && modelChoice(message);
        if (!choice) break;
        const refusal = agents.setNewThreads(message.provider, choice);
        if (refusal) toast(client, refusal);
        break;
      }
      case "set_model_hidden": {
        if (!isProvider(message.provider) || typeof message.model !== "string" || typeof message.hidden !== "boolean") break;
        const refusal = agents.setModelHidden(message.provider, message.model, message.hidden);
        if (refusal) toast(client, refusal);
        break;
      }
      case "set_model_favorite":
        if (!isProvider(message.provider) || typeof message.model !== "string" || typeof message.favorite !== "boolean") break;
        agents.setModelFavorite(message.provider, message.model, message.favorite);
        break;
      case "check_agents":
        agents.check();
        break;
      case "set_agent_enabled": {
        if (!isProvider(message.provider) || typeof message.enabled !== "boolean") break;
        const refusal = agents.setEnabled(message.provider, message.enabled);
        if (refusal) toast(client, refusal);
        break;
      }
      case "install_agent": {
        if (!isProvider(message.provider)) break;
        const refusal = agents.install(message.provider);
        if (refusal) toast(client, refusal);
        break;
      }
      case "cancel_agent_install":
        if (isProvider(message.provider)) agents.cancelInstall(message.provider);
        break;
      case "remove_agent_install":
        if (isProvider(message.provider)) {
          void agents.removeInstall(message.provider).then((refusal) => refusal && toast(client, refusal));
        }
        break;
      case "set_approval_mode":
        // Anything but "ask" would let every call run.
        if (message.mode !== "ask" && message.mode !== "auto") break;
        approvalMode = message.mode;
        options.settings?.save({ approvalMode });
        // Changes to the brief and leaving a project the user may be working in keep waiting: those ask in full access too.
        if (approvalMode === "auto") {
          for (const { thread } of threads.values()) thread.settleAllApprovals(true, (request) => !isBriefTool(request.tool.split("__").at(-1) ?? "") && request.tool !== SWITCH_TOOL);
        }
        sendMeta();
        break;
      case "approve":
        for (const { thread } of threads.values()) if (thread.approve(message.id, message.allow)) break;
        break;
      case "answer":
        for (const { thread } of threads.values()) {
          const request = thread.questions().find((asked) => asked.id === message.id);
          if (!request) continue;
          if (isAnswers(message.answers, request)) thread.answer(request.id, message.answers);
          break;
        }
        break;
      case "refresh_resolve":
        void pollResolve();
        break;
      case "load_history":
        if (current) void publishHistory(current.projectId, client);
        break;
      case "load_project_file":
        if (current) publishProjectFile(current.projectId, client);
        break;
      case "save_project_file":
        saveProjectFile(client, message.projectId, message.text);
        break;
      case "render_preview":
        renderPreview(client, current?.projectId ?? null, message.timelineId ?? null);
        break;
      case "apply_timeline":
        void applyTimeline(client, message.projectId, message.timelineId);
        break;
      case "stop_preview":
        previewJob?.stop();
        break;
      case "select_thread":
        if (threads.has(message.threadId)) select(client, message.threadId);
        break;
      case "load_earlier": {
        if (!current || !Number.isInteger(message.before)) break;
        const { id: threadId, items } = current.thread;
        const before = Math.min(Math.max(0, message.before), items.length);
        const earlier = pageStart(items, before);
        send(client, { type: "earlier", threadId, items: items.slice(earlier, before), earlier });
        break;
      }
      case "new_thread":
        if (projects.has(message.projectId)) select(client, newThread(message.projectId).id);
        break;
      case "new_chat":
        openChat(client);
        break;
      case "rename_thread":
        threads.get(message.threadId)?.thread.rename(message.title);
        break;
      case "archive_thread": {
        const entry = threads.get(message.threadId);
        if (!entry) break;
        if (message.archived && entry.thread.empty) removeThread(message.threadId);
        else {
          entry.thread.setArchived(message.archived);
          if (message.archived) moveViewers(message.threadId, entry.projectId);
        }
        break;
      }
      case "delete_thread":
        removeThread(message.threadId);
        break;
      case "add_project":
        addProjectFrom(client, message.source, message.collectionId ?? null);
        break;
      case "refresh_drive":
        void driveBrands?.refresh();
        break;
      case "mirror_from_drive":
        void mirrorFromDrive(client, message.folderId, message.dir);
        break;
      case "move_to_drive":
        void moveToDrive(client, message.projectId);
        break;
      case "update_project":
        // The chats keep their name and stay listed, so new chats show: only pinning is theirs.
        if (projects.get(message.projectId)?.saved.kind === "chat") {
          updateProjectSidebar(message.projectId, { pinned: message.pinned });
        } else {
          updateProject(message.projectId, message);
          updateProjectSidebar(message.projectId, message);
        }
        break;
      case "relink_project":
        relink(client, message.projectId);
        break;
      case "remove_project":
        if (projects.get(message.projectId)?.saved.kind === "chat") toast(client, "The chats stay. Archive or delete the ones you don't need.");
        else removeProject(message.projectId);
        break;
      case "open_in_resolve":
        void openInResolve(client, message.projectId);
        break;
      case "export_project":
        void exportToFolder(client, message.projectId);
        break;
      case "resolve_handoff":
        void handoffAction(client, message.projectId, message.action);
        break;
      case "make_thumbnail":
        void makeThumbnail(client, message.projectId);
        break;
      case "load_graphic":
        if (current) publishGraphic(current.projectId, client);
        break;
      case "open_in_gimp":
        openInGimp(client, message.projectId, message.name);
        break;
      case "restore_version":
        void restoreVersion(client, message.projectId, message.commit);
        break;
      case "refresh_gimp":
        if (roles.includes("graphics")) void options.gimp?.check();
        break;
      case "link_figma_file": {
        const project = projects.get(message.projectId);
        if (!project || PROJECT_KINDS[project.saved.kind].worksIn !== "figma") break;
        const file = message.file === null ? undefined : options.figma?.bridge.files().find((candidate) => candidate.file === message.file);
        if (message.file !== null && !file) toast(client, "That Figma file stopped Linker-Edit's plugin. Run the plugin in it again, then pick it.");
        else setFigmaFile(project, file && figmaLink(file, project.saved.figma));
        break;
      }
      case "edit_template":
        if (typeof message.name === "string") editTemplate(client, message.collectionId ?? null, message.name);
        break;
      case "restore_template":
        void restoreBackup(client, message.projectId, message.backup);
        break;
      case "remove_template": {
        const root = collections.templateRoot(message.collectionId ?? null);
        if (root && typeof message.name === "string") removeTemplate(root.dir, message.name);
        sendMeta();
        break;
      }
      case "reopen_previous":
        void reopenPrevious(client);
        break;
      case "load_library":
        void loadLibrary(client);
        break;
      case "browse_folders":
        if (typeof message.path === "string") void sendFolders(client, message.requestId, message.path);
        break;
      case "import_skills":
        void collections.importSkills(message.id ?? null, message.files).then((result) => send(client, { type: "skills_imported", requestId: message.requestId, result }));
        break;
      case "remove_skill":
        void collections.removeSkill(message.id ?? null, message.name).then((refusal) => refusal && toast(client, refusal));
        break;
      case "import_skills_from_git":
      case "update_skills_from_git": {
        const { requestId } = message;
        const id = message.id ?? null;
        void (message.type === "import_skills_from_git" ? collections.importSkillsFromGit(id, message.url) : collections.updateSkillsFromGit(id)).then((result) =>
          send(client, { type: "skills_imported", requestId, result }),
        );
        break;
      }
      case "refresh_remote_access":
        void options.remote?.refresh();
        break;
      case "set_remote_access":
        void options.remote?.setEnabled(message.enabled);
        break;
      case "refresh_connect":
        void options.connect?.refresh();
        break;
      case "set_connect":
        if (typeof message.enabled === "boolean") void options.connect?.setEnabled(message.enabled);
        break;
      case "set_connect_tunnel":
        if (typeof message.tunnel === "boolean") void options.connect?.setTunnel(message.tunnel);
        break;
      case "connect_unlink":
        if (typeof message.computerId === "string" && message.computerId) void options.connect?.unlink(message.computerId);
        break;
      case "connect_sign_out_device":
        if (typeof message.deviceId === "string") options.connect?.signOutDevice(message.deviceId);
        break;
      case "linker_cancel_sign_in":
        options.linker?.cancel();
        break;
      case "linker_sign_out":
        void options.linker?.signOut();
        break;
      case "refresh_brands":
        options.linker?.listOrgs().catch((error: unknown) => toast(client, errorText(error)));
        break;
      case "google_cancel_sign_in":
        options.google?.cancel();
        break;
      case "google_sign_out":
        void options.google?.signOut();
        break;
      case "set_roles": {
        const next = parseRoles(message.roles);
        if (next) setRoles(next);
        else toast(client, "A computer is for something: keep at least one of Manager, Graphics editor and Video editor on.");
        break;
      }
      case "transcription_setup":
        if (!roles.includes("video")) break;
        options.transcriber?.setup().then(
          () => toast(client, "Transcription is set up.", "info"),
          (error: unknown) => toast(client, `Couldn't set up transcription: ${errorText(error)}`),
        );
        break;
      case "transcription_cancel":
        options.transcriber?.cancelSetup();
        break;
      case "check_app_update":
        options.appUpdates?.check();
        break;
      case "install_app_update":
        options.appUpdates?.install();
        break;
      case "cancel_app_update":
        options.appUpdates?.cancel();
        break;
      case "set_app_update_channel":
        if (message.channel === "stable" || message.channel === "nightly") options.appUpdates?.setChannel(message.channel);
        break;
      case "setup_collection":
        if (typeof message.id === "string") openSetup(client, message.id);
        break;
      case "set_follow_up":
        if (!isFollowUp(message.followUp)) break;
        followUp = message.followUp;
        options.settings?.save({ followUp });
        sendMeta();
        break;
      case "set_auto_settle":
        if (message.days !== null && !isAutoSettleDays(message.days)) break;
        autoSettleAfterDays = message.days;
        options.settings?.save({ autoSettleAfterDays });
        settleQuietThreads();
        sendMeta();
        break;
      default:
        if (!handleSidebarMessage(message)) handleCollectionMessage(client, message);
    }
  }

  // --- Sidebar (T3 Code) ---

  const SIDEBAR_MESSAGES = new Set<string>(["pin_thread", "settle_thread", "snooze_thread", "mark_read"] satisfies SidebarClientMessage["type"][]);
  const isSidebarMessage = (message: ClientMessage): message is SidebarClientMessage => SIDEBAR_MESSAGES.has(message.type);

  /** False when the message isn't the sidebar's. */
  function handleSidebarMessage(message: ClientMessage): boolean {
    if (!isSidebarMessage(message)) return false;
    const thread = threads.get(message.threadId)?.thread;
    switch (message.type) {
      case "pin_thread":
        thread?.setPinned(message.pinned === true);
        break;
      case "settle_thread":
        thread?.setSettled(message.settled === true);
        break;
      case "snooze_thread":
        if (message.until === null) thread?.snooze(null);
        else if (typeof message.until === "string" && Date.parse(message.until) > Date.now()) thread?.snooze(new Date(message.until).toISOString());
        break;
      case "mark_read":
        thread?.markRead(message.read !== false);
        break;
    }
    return true;
  }

  /** Settles every thread that's been quiet longer than the setting; at start, each minute, and when it changes. */
  function settleQuietThreads(nowMs = Date.now()) {
    let settled = false;
    for (const { thread } of threads.values()) settled = thread.autoSettle(nowMs, autoSettleAfterDays) || settled;
    if (settled) sendMeta();
  }
  settleQuietThreads();
  // Unref'd: it never keeps a server, or a test, from exiting.
  setInterval(() => settleQuietThreads(), 60_000).unref();

  /** Chats that no client shows leave memory; their files have them. */
  function letChatsGo() {
    const shown = new Set([...clients.values()].map((view) => view.threadId));
    for (const [id, { thread }] of threads) if (!shown.has(id)) thread.letGo();
  }
  setInterval(letChatsGo, 60_000).unref();

  function updateProjectSidebar(projectId: string, changes: ProjectSidebarChanges) {
    const project = projects.get(projectId);
    if (!project || (changes.icon === undefined && changes.pinned === undefined && changes.archived === undefined)) return;
    const { saved } = project;
    const icon = changes.icon === undefined ? saved.icon : parseProjectIcon(changes.icon);
    project.saved = {
      ...saved,
      icon,
      pinned: typeof changes.pinned === "boolean" ? changes.pinned : saved.pinned,
      archived: typeof changes.archived === "boolean" ? changes.archived : saved.archived,
    };
    store.saveProject(project.saved);
    if (JSON.stringify(icon) !== JSON.stringify(saved.icon)) {
      project.history?.commitProjectFile("Change project icon").catch((error: unknown) => console.error(error));
    }
    sendMeta();
  }

  return {
    version: options.version,
    /** What other programs on this computer drive Linker-Edit with, through /mcp; see control.ts. */
    control: {
      version: options.version,
      projects: summaries,
      /** A thread in a project shown here. */
      thread(threadId: string): Thread | undefined {
        const entry = threads.get(threadId);
        return entry && shows(projects.get(entry.projectId)!.saved.kind) ? entry.thread : undefined;
      },
      /** A new thread in the project, or its untouched one, with the message sent. */
      async start(projectId: string, text: string): Promise<Thread> {
        const thread = newThread(projectId);
        await deliver(thread, text, true);
        return thread;
      },
      send: (thread: Thread, text: string) => deliver(thread, text, false),
      whenThread,
    },
    /** want: the thread the client had open, instead of one picked for it. */
    connect(client: Client, want?: string | null): () => void {
      const entry = want ? threads.get(want) : undefined;
      clients.set(client, { threadId: entry && shows(projects.get(entry.projectId)!.saved.kind) ? entry.thread.id : defaultThread() });
      sendSnapshot(client);
      return () => {
        clients.delete(client);
        sentMeta.delete(client);
        sentProjects.delete(client);
        libraryViews.delete(client);
      };
    },
    handleMessage,
    refreshResolve: pollResolve,
    prepareTranscription,
    /** A newer release the UI offers, or null. */
    setUpdate(version: string | null) {
      if (version === update) return;
      update = version;
      sendMeta();
    },
    mediaFile(id: string) {
      for (const project of projects.values()) {
        const file = project.history?.mediaFile(id);
        if (file) return file;
      }
      return null;
    },
    previewFile: (name: string) => options.preview?.file(name) ?? null,
    /**
     * Copies a GIMP file dropped or picked on a Templates list into Your own templates (null) or a brand's, sub-brand's
     * or series'. A brand the person isn't in takes nothing new.
     */
    async addTemplate(collectionId: string | null, fileName: string, body: Readable): Promise<{ name: string; replaced: boolean }> {
      const placed = collectionId === null ? null : collections.place(collectionId);
      if (placed && "refusal" in placed) throw new Error(placed.refusal);
      const root = collections.templateRoot(collectionId);
      if (!root) throw new Error("There is no templates folder here.");
      const added = await addTemplate(root.dir, fileName, body);
      sendMeta();
      return added;
    },
    /** A template's preview for a Templates list: owner is its collection's id, or "own". Null when there is none. */
    templatePreview(owner: string, name: string): string | null {
      const root = collections.templateRoot(owner === OWN_TEMPLATES ? null : owner);
      const template = root && templatesIn(root).find((candidate) => candidate.name === name);
      return (template && previews.peek(template)?.preview) ?? null;
    },
    /** A graphic project's latest render of one graphic, for its panel; null when there is none. */
    graphicRender(projectId: string, name: string): string | null {
      const project = projects.get(projectId);
      if (!project || !PROJECT_KINDS[project.saved.kind].panels.includes("graphic")) return null;
      const file = renderFile(project.saved.dir, name);
      return file && fs.existsSync(file) ? file : null;
    },
    /** A graphic's render as it was in a version of its project's history, for the history panel; null when there is none. */
    graphicVersion: async (projectId: string, commit: string, name: string): Promise<Buffer | null> => {
      const project = projects.get(projectId);
      if (!project?.history || !PROJECT_KINDS[project.saved.kind].panels.includes("graphic") || !renderFile(project.saved.dir, name)) return null;
      return renderAt(project.saved.dir, commit, name);
    },
    usage: options.usage ?? null,
    storage: options.storage ?? null,
    /** This computer's report. Brands' setup threads and chats hold no footage, so their folders aren't measured. */
    measureStorage: () => {
      if (!options.storage) return Promise.reject(new Error("Storage isn't measured in this build."));
      const measured = [...projects.values()]
        .filter(({ saved }) => saved.kind !== "setup" && saved.kind !== "chat")
        .map(({ saved }) => ({ projectId: saved.id, name: projectName(saved), dir: saved.dir }));
      return options.storage.measure((options.connect?.status() ?? NO_CONNECT).computerId, measured);
    },
    playableTimeline: async (projectId: string | null, id: string | null, commit: string | null) => {
      const project = projectId ? projects.get(projectId) : undefined;
      if (!project?.history) throw new Error("This project has no edit history, so there is nothing to play.");
      // The live timeline comes from the project open in Resolve, which must be this one.
      const refusal = commit ? null : projectRefusal(project);
      if (refusal) throw new Error(refusal);
      const timeline = await project.history.timeline(id, commit);
      // As Resolve has it now, an AI timeline says which main timeline it can replace.
      const replaces = timeline && !commit ? readOrigins(project.saved.dir)[timeline.id] : undefined;
      return timeline && replaces ? { ...timeline, replaces } : timeline;
    },
    /** A picture of a timeline in the project open in Resolve, for comparing the AI version with the one it replaces. */
    timelineStill: async (projectId: string | null, id: string, seconds: number) => {
      const project = projectId ? projects.get(projectId) : undefined;
      if (!project || !options.preview) throw new Error("There is nothing to show a picture of here.");
      if (resolveBusy()) throw new Error("Resolve is busy with a turn, a render or an open. Compare when it's done.");
      const refusal = projectRefusal(project);
      if (refusal) throw new Error(refusal);
      return options.preview.still(id, seconds);
    },
    /** Resolve or an agent is at work: a graphic turn runs without Resolve. */
    busy: () => resolveBusy() || [...threads.values()].some(({ thread }) => thread.busy),
    syncSkills: collections.syncSkills,
    /**
     * One of Linker-Edit's Resolve tools, called by an agent's "linker" MCP server. Only the thread with a
     * turn running may use Resolve, and in "ask" mode changes wait for the user, for every agent alike.
     */
    async resolveTool(tool: string, input: Record<string, unknown>, caller?: unknown): Promise<{ text: string; isError: boolean; images?: string[] }> {
      const definition = findResolveTool(tool);
      const run = options.resolveTools;
      if (!definition || !run) return { text: `There is no Resolve tool called ${tool}.`, isError: true };
      const turn = runningTurn(caller);
      if ("refusal" in turn) return { text: turn.refusal, isError: true };
      const project = projects.get(turn.projectId)!;
      try {
        if (APP_TOOLS.has(tool)) return { text: await appTool(tool, input, turn), isError: false };
        if (!PROJECT_KINDS[project.saved.kind].ownsResolveProject && !visit && !usesNoResolve(tool, input)) return { text: SETUP_REFUSAL, isError: true };
        if (visit && refusedInVisit(definition)) return { text: VISIT_REFUSAL, isError: true };
        const wrong = usesNoResolve(tool, input) ? null : await midTurnRefusal(project);
        if (wrong) return { text: wrong, isError: true };
        if (definition.kind === "write") {
          const refusal = await allowChange(turn.thread, tool, input);
          if (refusal) return { text: refusal, isError: true };
        }
        const result = await holdingResolve(() => run(tool, input, turn.dir, turn.signal));
        const briefs = collections.chain(project.saved).map((part) => part.rules);
        return { ...result, text: withFormatWarning(tool, result.text, briefs), isError: false };
      } catch (error) {
        return { text: errorText(error), isError: true };
      }
    },
    /** One of the library's tools, called by an agent's "linker" MCP server. */
    libraryTool,
    studyTool,
    briefTool,
    skillTool,
    graphicTool,
    linkerMcp,
    /** A library file for the library page to play, or null when it isn't one; see library/serve.ts. */
    libraryFile: (folderId: string, rel: string) => libraryFile(allLibraryFolders(), folderId, rel),
    /** Rescans every library folder, so files added or changed while the app was closed show up. */
    scanLibrary: () => options.library?.scanAll(allLibraryFolders()) ?? Promise.resolve(),
    /** For the agents' MCP server: the transcripts as text, or what went wrong per file. */
    transcribe: async (files: string[], language?: string) => {
      if (!options.transcriber) throw new Error("Transcription is off.");
      return describeResults(await options.transcriber.transcribe(files, language));
    },
  };
}
