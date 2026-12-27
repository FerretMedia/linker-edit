<script lang="ts">
  import { tick, untrack } from "svelte";
  import ArrowLeftRight from "@lucide/svelte/icons/arrow-left-right";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import CornerDownRight from "@lucide/svelte/icons/corner-down-right";
  import EyeOff from "@lucide/svelte/icons/eye-off";
  import Hourglass from "@lucide/svelte/icons/hourglass";
  import MessageSquareDashed from "@lucide/svelte/icons/message-square-dashed";
  import ImagePlus from "@lucide/svelte/icons/image-plus";
  import Monitor from "@lucide/svelte/icons/monitor";
  import MonitorSmartphone from "@lucide/svelte/icons/monitor-smartphone";
  import MonitorUp from "@lucide/svelte/icons/monitor-up";
  import Network from "@lucide/svelte/icons/network";
  import PanelLeft from "@lucide/svelte/icons/panel-left";
  import PanelRight from "@lucide/svelte/icons/panel-right";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import WifiOff from "@lucide/svelte/icons/wifi-off";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import { PROGRAM_NAME, PROJECT_KINDS, type ProjectPanel } from "#shared/project-kind.ts";
  import type { ChatItem, ClientMessage, FollowUp, HistoryEntry, ModelSelection, ProjectKind, QueuedMessage } from "#shared/protocol.ts";
  import { turnStages, type TurnStages } from "#shared/stages.ts";
  import AddProjectDialog from "#lib/components/AddProjectDialog.svelte";
  import BrandsPage from "#lib/components/BrandsPage.svelte";
  import ApprovalCard from "#lib/components/ApprovalCard.svelte";
  import QuestionCard from "#lib/components/QuestionCard.svelte";
  import Composer from "#lib/components/Composer.svelte";
  import GraphicPreview from "#lib/components/GraphicPreview.svelte";
  import HistoryPanel from "#lib/components/HistoryPanel.svelte";
  import ProjectFilePanel from "#lib/components/ProjectFilePanel.svelte";
  import LibraryPage from "#lib/components/LibraryPage.svelte";
  import PreviewPanel from "#lib/components/PreviewPanel.svelte";
  import RightPanel from "#lib/components/RightPanel.svelte";
  import QueuedMessages from "#lib/components/QueuedMessages.svelte";
  import ProjectSettingsDialog from "#lib/components/ProjectSettingsDialog.svelte";
  import SettingsPage from "#lib/components/SettingsPage.svelte";
  import Sheet from "#lib/components/Sheet.svelte";
  import Sidebar from "#lib/components/Sidebar.svelte";
  import NewVideoStarter from "#lib/components/NewVideoStarter.svelte";
  import DraftHero from "#lib/components/DraftHero.svelte";
  import TrainingStarter from "#lib/components/TrainingStarter.svelte";
  import ToolRow from "#lib/components/ToolRow.svelte";
  import TurnSteps from "#lib/components/TurnSteps.svelte";
  import UsagePage from "#lib/components/usage/UsagePage.svelte";
  import WorkingIndicator from "#lib/components/WorkingIndicator.svelte";
  import { olderServer, takesMessageNow } from "#lib/appState.ts";
  import { ServerConnection } from "#lib/connection.svelte.ts";
  import { compactSuggested } from "#lib/context.ts";
  import { Host } from "#lib/host.ts";
  import { provideHost } from "#lib/hostContext.ts";
  import { BRANDS_HASH } from "#lib/brands.ts";
  import { libraryHash, libraryTabFromHash, type LibraryTab } from "#lib/library.ts";
  import { machines } from "#lib/machines.svelte.ts";
  import { scopedKey } from "#lib/machines.ts";
  import { renderMarkdown } from "#lib/markdown.ts";
  import { rolesOf, takesProjects as holdsProjects } from "#lib/roles.ts";
  import type { PreviewTarget } from "#lib/player.ts";
  import { sectionFromHash, settingsHash, type SettingsSection } from "#lib/settings.ts";
  import { cloudOnlyProjects, machineProjects, sortProjects } from "#lib/sidebar.ts";
  import { web } from "#lib/web.svelte.ts";

  const VIDEO_SUGGESTIONS = [
    "Describe the open project and its timelines",
    "What's in the media pool?",
    "Duplicate the current timeline and remove the silences",
  ];
  const SUGGESTIONS: Record<ProjectKind, readonly string[]> = {
    video: VIDEO_SUGGESTIONS,
    setup: VIDEO_SUGGESTIONS,
    graphic: ["Make a YouTube thumbnail with a big three-word title", "List this graphic's layers and fonts", "Render it at thumbnail size and check it still reads"],
    design: ["Make a YouTube thumbnail with a big three-word title", "List the graphics in this Figma file", "Render it at thumbnail size and check it still reads"],
    chat: ["Plan a 60-second video about a product launch", "Write five YouTube titles for a travel vlog", "How do I make my cuts feel faster?"],
  };

  // The open thread's machine: the main pane, its panels and the library talk to its server, as they did to the one
  // server before. Until one is connected, a connection that never connects stands in.
  const idle = new ServerConnection(new Host());
  const active = $derived(machines.active);
  const server = $derived(active?.server ?? idle);
  provideHost(() => server.host);

  /** To the machine a project or thread is on. */
  const sendTo = (machineId: string, message: ClientMessage) => machines.get(machineId)?.server.send(message);

  // One draft per thread, like T3 Code, so switching threads never sends a draft to the wrong one.
  // Kept in this browser too, so a reload or a restart of the app doesn't lose what was typed.
  const DRAFTS_KEY = "linker-edit:drafts";
  function loadDrafts(): Record<string, string> {
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}") as unknown;
      return saved && typeof saved === "object" ? (saved as Record<string, string>) : {};
    } catch {
      return {};
    }
  }
  let drafts = $state<Record<string, string>>(loadDrafts());
  $effect(() => {
    const kept = Object.fromEntries(Object.entries(drafts).filter(([, text]) => text.trim()));
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(kept));
    } catch {
      // Private windows and full storage only cost the drafts after a reload.
    }
  });
  // A thread id is only unique on its machine.
  const draftKey = $derived(active && server.state?.threadId ? scopedKey(active.id, server.state.threadId) : "");
  const draft = $derived(drafts[draftKey] ?? "");
  const setDraft = (value: string, key = draftKey) => (drafts[key] = value);

  $effect(() => {
    for (const entry of machines.list) {
      entry.server.onRefused = (threadId, text) => {
        const key = scopedKey(entry.id, threadId);
        if (!(drafts[key] ?? "").trim()) setDraft(text, key);
      };
      entry.server.onUnsent = (threadId, text) => {
        const key = scopedKey(entry.id, threadId);
        const typed = drafts[key] ?? "";
        setDraft(typed.trim() ? `${text}\n\n${typed}` : text, key);
      };
    }
  });

  $effect(() => {
    // Remembers the thread the open machine shows, as after a new thread, so a reload opens it again.
    if (active && server.state) machines.follow(active.id, server.state.threadId);
  });

  let dialog = $state<
    { kind: "add"; mirror?: { machineId: string; folderId: string }; open?: string } | { kind: "settings"; machineId: string; projectId: string } | null
  >(null);

  let settings = $state<SettingsSection | null>(sectionFromHash(location.hash));
  let library = $state<LibraryTab | null>(libraryTabFromHash(location.hash));
  let brands = $state(location.hash === BRANDS_HASH);
  // The usage page opens over the app, like T3 Code's, at "#usage".
  let usage = $state(location.hash === "#usage");
  // The machine the settings and Brands pages show; it starts on the open thread's.
  let settingsMachineId = $state<string | null>(null);
  const settingsMachine = $derived.by(() => {
    const chosen = settingsMachineId ? machines.get(settingsMachineId) : null;
    return chosen?.server.state ? chosen : active;
  });
  // Shown once a machine has settings to show; until then the app stays, as it says it's connecting.
  const settingsApp = $derived(settingsMachine?.server.state ?? null);
  function openSettings(section: SettingsSection = "general") {
    settingsMachineId = active?.id ?? null;
    location.hash = settingsHash(section);
  }
  const openLibrary = (tab: LibraryTab = "universal") => (location.hash = libraryHash(tab));
  function openBrands() {
    settingsMachineId = active?.id ?? null;
    location.hash = BRANDS_HASH;
  }
  function closeSettings() {
    if (history.state?.fromApp) history.back();
    else history.replaceState(null, "", location.pathname + location.search);
    settings = null;
    library = null;
    brands = false;
    usage = false;
  }
  function showSection(section: SettingsSection) {
    history.replaceState(history.state, "", settingsHash(section));
    settings = section;
  }
  function showLibraryTab(tab: LibraryTab) {
    history.replaceState(history.state, "", libraryHash(tab));
    library = tab;
  }
  function onHashChange() {
    settings = sectionFromHash(location.hash);
    library = libraryTabFromHash(location.hash);
    brands = location.hash === BRANDS_HASH;
    usage = location.hash === "#usage";
    // Remembers that the app came before, so closing goes back rather than adding another entry.
    if ((settings || library || brands || usage) && !history.state?.fromApp) history.replaceState({ fromApp: true }, "");
  }
  function onKeydown(event: KeyboardEvent) {
    if (event.key === "," && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (settings) closeSettings();
      else openSettings();
    } else if (event.key.toLowerCase() === "u" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (usage) closeSettings();
      else location.hash = "#usage";
    } else if (event.key === "Escape" && (library || brands) && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
      closeSettings();
    }
  }
  let composer: ReturnType<typeof Composer> | undefined = $state();
  let scroller: HTMLElement | undefined = $state();
  let stickToBottom = true;
  // The right panel's tab, like T3 Code's right panel; null while it's closed.
  let panel = $state<ProjectPanel | null>(null);
  // The tab it closed on, which its toggle opens again.
  let lastPanel: ProjectPanel | null = null;
  const historyOpen = $derived(panel === "history");

  // T3 Code's breakpoints: narrower than 768px the chat has the window to itself and the sidebar opens over it (its
  // useIsMobile), and up to 1180px a side panel opens over the chat instead of squeezing it (DIFF_INLINE_LAYOUT_MEDIA_QUERY).
  const DRAWER_BELOW = 768;
  const SHEET_UP_TO = 1180;
  let innerWidth = $state(window.innerWidth);
  const sidebarLayout = $derived(innerWidth < DRAWER_BELOW ? "drawer" : "inline");
  const panelLayout = $derived(innerWidth <= SHEET_UP_TO ? "sheet" : "inline");
  let drawerOpen = $state(false);
  $effect(() => {
    // Narrowed again after growing past it, the window shows the chat first.
    if (sidebarLayout === "inline") drawerOpen = false;
  });
  // The panel a sheet shows, kept while it slides out so it doesn't empty first.
  let sheetPanel = $state<ProjectPanel | null>(null);
  $effect(() => {
    if (shownPanel) sheetPanel = shownPanel;
    else {
      const timer = setTimeout(() => (sheetPanel = null), 200);
      return () => clearTimeout(timer);
    }
  });
  /** A sidebar action that opens a thread, a page or a dialog closes the drawer first. */
  const fromDrawer =
    <A extends unknown[]>(action: (...args: A) => void) =>
    (...args: A) => {
      drawerOpen = false;
      action(...args);
    };

  const app = $derived(server.state);
  const roles = $derived(app ? rolesOf(app) : []);
  const takesProjects = $derived(holdsProjects(roles));
  const project = $derived(app?.projects.find((candidate) => candidate.id === app.projectId) ?? null);
  const thread = $derived(project?.threads.find((candidate) => candidate.id === app?.threadId) ?? null);
  const rendering = $derived(app?.preview.state === "rendering");
  const canSend = $derived(
    server.connected && !!app?.threadId && (!app.blocked || app.blocked.canSend === true) && !rendering && takesMessageNow(app) && draft.trim().length > 0,
  );
  let now = $state(Date.now());
  // The cache expiry the user switched to sending the full chat for.
  let fullFor = $state<string | null>(null);
  const compactChip = $derived.by(() => {
    if (!app || !compactSuggested(app.provider, app.context, now)) return null;
    return fullFor === app.context?.cacheExpiresAt ? "full" : "compact";
  });

  $effect(() => {
    // Wakes once when Claude's prompt cache expires, to offer compacting; no ticking clock.
    const expires = app?.context?.cacheExpiresAt;
    if (!expires) return;
    const wait = Date.parse(expires) - Date.now();
    if (wait <= 0) {
      now = Date.now();
      return;
    }
    const timer = setTimeout(() => (now = Date.now()), wait + 1000);
    return () => clearTimeout(timer);
  });

  const chatTitle = $derived(thread?.title ?? "New thread");

  // The brand, sub-brand or series the open project is in, or sets up.
  const collection = $derived(
    project ? (app?.collections.find((candidate) => candidate.projectIds.includes(project.id) || candidate.setupProjectId === project.id) ?? null) : null,
  );
  const startBlocked = $derived(
    !server.connected ? "Not connected." : app?.busy ? "Wait for the agent to finish." : ((app?.blocked?.canSend ? null : app?.blocked?.message) ?? (rendering ? "Wait for the render." : null)),
  );

  const sidebarMachines = $derived(machines.list.map((entry) => ({ id: entry.id, name: entry.name, status: entry.status })));
  const sidebarProjects = $derived(
    machineProjects(machines.list.map((entry) => ({ id: entry.id, projects: entry.projects, offline: entry.status !== "connected" }))),
  );
  const cloudProjects = $derived(
    cloudOnlyProjects(
      sidebarProjects,
      machines.list.filter((entry) => entry.status === "connected").map((entry) => ({ id: entry.id, drive: entry.server.state?.driveProjects })),
    ),
  );
  /** The machines signed in to Google Drive, where a project can move to Drive. */
  const driveMachines = $derived(machines.list.filter((entry) => entry.server.state?.googleDrive?.state === "signed_in").map((entry) => entry.id));
  /** On a web address, signed in to an account with no computers yet. */
  const noComputers = $derived(web.phase.kind === "app" && machines.loaded && machines.list.length === 0);

  function startTraining(text: string) {
    server.send({ type: "send", text });
    stickToBottom = true;
  }

  /** Feedback on the preview starts with where in the video it is about. */
  function commentAt(place: string) {
    setDraft(`${draft.trim() ? `${draft.trimEnd()}\n` : ""}${place}: `);
    toComposer();
  }

  /** From a panel: one over the chat gets out of the way. */
  function toComposer() {
    if (panelLayout === "sheet") closeRightPanel();
    composer?.focus();
  }

  /** The open project's panels; a video project's while none is open, and none on a manager only. */
  const panels = $derived(project ? PROJECT_KINDS[project.kind].panels : takesProjects ? PROJECT_KINDS.video.panels : []);
  /** The program the open project works in; null in a chat. */
  const worksIn = $derived(PROJECT_KINDS[project?.kind ?? "video"].worksIn);
  /** The tab the right panel shows; null while it's closed or the project has no such panel. */
  const shownPanel = $derived(panel && panels.includes(panel) ? panel : null);

  // ToolSearch is the agent loading tool schemas: plumbing, not work the user cares about.
  const HIDDEN_TOOLS = new Set(["ToolSearch"]);

  // Consecutive tool calls render as one work group, like T3 Code's work log. A long editing turn shows its stages
  // instead, from its first tool call on, with what it says after that below them.
  type ToolItem = Extract<ChatItem, { kind: "tool" }>;
  type Row =
    | { kind: "item"; item: ChatItem }
    | { kind: "tools"; id: string; items: ToolItem[] }
    | { kind: "stages"; id: string; stages: TurnStages; tools: ToolItem[]; running: boolean; items: ChatItem[] };

  function turnRows(turn: ChatItem[], running: boolean): Row[] {
    const tools = turn.filter((item): item is ToolItem => item.kind === "tool" && !HIDDEN_TOOLS.has(item.name));
    const stages = turnStages(tools, project?.kind);
    const result: Row[] = [];
    let staged: Extract<Row, { kind: "stages" }> | null = null;
    for (const item of turn) {
      const last = result.at(-1);
      if (item.kind === "tool") {
        if (HIDDEN_TOOLS.has(item.name)) continue;
        if (stages) {
          if (!staged) result.push((staged = { kind: "stages", id: item.id, stages, tools, running, items: [] }));
        } else if (last?.kind === "tools") last.items.push(item);
        else result.push({ kind: "tools", id: item.id, items: [item] });
      } else if (staged) {
        staged.items.push(item);
      } else {
        result.push({ kind: "item", item });
      }
    }
    return result;
  }

  const rows = $derived.by(() => {
    const items = app?.items ?? [];
    const result: Row[] = [];
    // A turn is a user message and everything up to the next one.
    let start = 0;
    for (let end = 1; end <= items.length; end += 1) {
      if (end < items.length && items[end]!.kind !== "user") continue;
      result.push(...turnRows(items.slice(start, end), end === items.length && !!app?.busy));
      start = end;
    }
    return result;
  });

  // A long thread opens with its newest rows, and "Show earlier" adds more: drawing a 1,000-item chat at once held
  // the window for a quarter of a second. The first row shown stays put while the turn adds rows below it. The server
  // sends only a chat's end too (AppState.earlier), so once every row here is shown, it asks for the ones before.
  const ROWS_PAGE = 100;
  let firstRow = $state<{ threadId: string | null; index: number }>({ threadId: null, index: 0 });
  $effect.pre(() => {
    const threadId = app?.threadId ?? null;
    if (untrack(() => firstRow.threadId) !== threadId) {
      firstRow = { threadId, index: untrack(() => Math.max(0, rows.length - ROWS_PAGE)) };
    }
  });
  const shownFrom = $derived.by(() => {
    // Fewer rows than before can be here after a reconnect.
    const newest = Math.max(0, rows.length - ROWS_PAGE);
    return firstRow.threadId === (app?.threadId ?? null) ? Math.min(firstRow.index, newest) : newest;
  });
  const shownRows = $derived(shownFrom > 0 ? rows.slice(shownFrom) : rows);

  /** Called before rows appear above what's on screen, which stays where it is. */
  async function keepPlace() {
    if (!scroller) return;
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    await tick();
    scroller.scrollTop = scroller.scrollHeight - fromBottom;
  }

  // The items Show earlier asked the server for, until they're here.
  let asked = $state<{ threadId: string | null; earlier: number } | null>(null);
  const loadingEarlier = $derived(!!app?.earlier && asked?.threadId === app.threadId && asked.earlier === app.earlier);

  function showEarlier() {
    const threadId = app?.threadId ?? null;
    if (shownFrom === 0) asked = { threadId, earlier: app?.earlier ?? 0 };
    else void keepPlace();
    firstRow = { threadId, index: Math.max(0, shownFrom - ROWS_PAGE) };
  }

  $effect(() => {
    // Asks again after a reconnect.
    if (loadingEarlier && server.connected && asked) server.send({ type: "load_earlier", before: asked.earlier });
  });

  let first: { threadId: string | null; earlier: number } = { threadId: null, earlier: 0 };
  $effect.pre(() => {
    const next = { threadId: app?.threadId ?? null, earlier: app?.earlier ?? 0 };
    if (next.threadId === first.threadId && next.earlier < first.earlier) void untrack(keepPlace);
    first = next;
  });

  const followKey = $derived.by(() => {
    const last = app?.items.at(-1);
    const size = last ? ("text" in last ? last.text.length : last.kind === "tool" ? `${last.status}${last.output?.length}` : "") : "";
    return `${(app?.earlier ?? 0) + (app?.items.length ?? 0)}:${size}:${app?.approvals.length}:${app?.questions?.length}:${app?.busy}`;
  });

  $effect(() => {
    // Keeps the newest output in view unless the user scrolled up to read.
    void followKey;
    if (scroller && stickToBottom) scroller.scrollTop = scroller.scrollHeight;
  });

  $effect(() => {
    // Asks again after a reconnect or a switch to another project; while open, the server pushes every new save.
    if (historyOpen && server.connected && app?.projectId) server.send({ type: "load_history" });
  });

  $effect(() => {
    // While open, the server pushes it again after each turn and each save.
    // Also for an empty thread: a project with no PROJECT.md can start a video from its brief.
    if ((panel === "file" || app?.items.length === 0) && server.connected && app?.projectId) server.send({ type: "load_project_file" });
  });

  /** The thread whose New video form is open. */
  let startingVideo = $state<string | null>(null);
  const projectFile = $derived(server.projectFile && server.projectFile.projectId === app?.projectId ? server.projectFile : null);
  const canStartVideo = $derived(project?.kind === "video" && projectFile?.text.trim() === "");

  const graphic = $derived(server.graphic && server.graphic.projectId === app?.projectId ? server.graphic.graphic : undefined);

  $effect(() => {
    // While open, the server sends it again after each change the agent makes. The history says when GIMP shows an older one.
    if ((panel === "graphic" || (panel === "history" && panels.includes("graphic"))) && server.connected && app?.projectId) server.send({ type: "load_graphic" });
  });

  // A graphic project opens with its graphic beside the chat, so each render shows as the agent works; only where it
  // fits beside the chat, so it never covers it.
  let panelsOf: string | null = null;
  $effect(() => {
    const id = project?.id ?? null;
    if (id === panelsOf) return;
    panelsOf = id;
    if (panels.includes("graphic") && untrack(() => !shownPanel) && panelLayout === "inline") panel = "graphic";
  });

  const historyEntries = $derived(server.history && server.history.projectId === app?.projectId ? server.history.entries : null);

  /** A graphic's version comes back at once, as a new version; a video's timelines are rebuilt by the agent. */
  function restore(entry: HistoryEntry) {
    if (entry.graphics.length) {
      if (app?.projectId) server.send({ type: "restore_version", projectId: app.projectId, commit: entry.commit });
      return;
    }
    const names = entry.timelines.map((timeline) => `"${timeline.name}"`);
    const which = names.length ? `${names.join(", ")} as ${names.length === 1 ? "it was" : "they were"}` : "the timelines as they were";
    setDraft(`Restore ${which} in save ${entry.commit} ("${entry.subject}") with restore_timeline.`);
    toComposer();
  }

  function closeRightPanel() {
    lastPanel = panel;
    panel = null;
  }

  function toggleRightPanel() {
    if (shownPanel) closeRightPanel();
    else panel = lastPanel && panels.includes(lastPanel) ? lastPanel : (panels[0] ?? null);
  }

  // The current timeline until a version is picked from the history; versions belong to one project.
  let previewTarget = $state<{ projectId: string | null; target: PreviewTarget }>({ projectId: null, target: { id: null, commit: null } });
  const currentTarget = $derived(
    previewTarget.projectId === app?.projectId ? previewTarget.target : { id: null, commit: null },
  );
  const resolveBusy = $derived(
    !!app && (app.busy || app.opening !== null || app.applying !== null || app.projects.some((candidate) => candidate.threads.some((entry) => entry.busy))),
  );

  function openPreview(target: PreviewTarget) {
    previewTarget = { projectId: app?.projectId ?? null, target };
    panel = "preview";
  }

  function onWindowFocus() {
    // The user may have switched projects in Resolve meanwhile.
    server.send({ type: "refresh_resolve" });
  }

  /** Back from sleep, another tab or another network, a connection may have died without closing. */
  function checkConnections() {
    if (!document.hidden) for (const entry of machines.list) entry.server.check();
  }

  function onScroll() {
    if (!scroller) return;
    stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
  }

  /** mode: what the message does while the agent works. */
  function send(mode: FollowUp) {
    if (!canSend) return;
    const text = draft.trim();
    // First, as a message that can't go comes back here.
    setDraft("");
    server.send({ type: "send", text, compactFirst: compactChip === "compact", mode });
    stickToBottom = true;
  }

  /** Back in the composer, after anything already typed there, and off the queue. */
  function editQueued(message: QueuedMessage) {
    setDraft(draft.trim() ? `${draft.trimEnd()}\n\n${message.text}` : message.text);
    server.send({ type: "queue_remove", id: message.id });
    composer?.focus();
  }

  function selectProvider(selection: ModelSelection) {
    server.send({ type: "set_provider", ...selection });
  }

  function useSuggestion(text: string) {
    setDraft(text);
    composer?.focus();
  }

  function selectThread(machineId: string, threadId: string) {
    machines.select(machineId, threadId);
    stickToBottom = true;
  }

  /** Whether the open machine can start a thread without a project. */
  const startsChats = $derived(!!app && !olderServer(app));
  /** A thread without a project, on the machine given or the open one. */
  function startChat(machineId = active?.id) {
    if (machineId) sendAndOpen(machineId, { type: "new_chat" });
    composer?.focus();
  }

  // An unsent draft goes with a new thread to the project picked for it, as T3 Code's moveDraftToProject does.
  let carriedDraft: string | null = null;
  function moveToProject(projectId: string | null) {
    if (!active) return;
    carriedDraft = draft.trim() ? draft : null;
    setDraft("");
    if (projectId === null) startChat();
    else {
      sendAndOpen(active.id, { type: "new_thread", projectId });
      composer?.focus();
    }
  }
  $effect(() => {
    if (!draftKey || carriedDraft === null) return;
    untrack(() => {
      if (!draft.trim()) setDraft(carriedDraft!);
      carriedDraft = null;
    });
  });
  /** The projects a new thread can move to: this machine's, not the one without a project. */
  const draftProjects = $derived(sortProjects(app?.projects ?? []).filter((entry) => entry.kind !== "chat" && !entry.archived));

  /** A new thread, or a project added, opens on its machine, with the thread its server picks. */
  function sendAndOpen(machineId: string, message: ClientMessage) {
    sendTo(machineId, message);
    machines.select(machineId, null);
    stickToBottom = true;
  }

  const settingsDialog = $derived.by(() => {
    const open = dialog;
    if (open?.kind !== "settings") return null;
    const state = machines.get(open.machineId)?.server.state;
    const project = state?.projects.find((candidate) => candidate.id === open.projectId && candidate.kind !== "chat");
    return state && project ? { machineId: open.machineId, state, project } : null;
  });

  const toasts = $derived(machines.list.flatMap((entry) => entry.server.toasts.map((toast) => ({ entry, toast }))));
</script>

<svelte:window bind:innerWidth onfocus={onWindowFocus} onhashchange={onHashChange} onkeydown={onKeydown} ononline={checkConnections} />
<svelte:document onvisibilitychange={checkConnections} />

{#if !machines.loaded}
  <div class="title-bar grid h-full place-items-center text-sm text-muted-foreground">Connecting to the Linker-Edit server…</div>
{:else if brands && settingsMachine && settingsApp}
  {@const shown = settingsMachine}
  <BrandsPage
    app={settingsApp}
    host={shown.host}
    machines={sidebarMachines}
    machineId={shown.id}
    onMachine={(id) => (settingsMachineId = id)}
    send={(message) => {
      // Its training thread, or the project that edits a template, opens in place of the Brands page.
      if (message.type === "setup_collection" || message.type === "new_thread" || message.type === "edit_template") {
        sendAndOpen(shown.id, message);
        closeSettings();
      } else shown.server.send(message);
    }}
    importSkills={(id, from) => shown.server.importSkills(id, from)}
    browseFolders={(path) => shown.server.browseFolders(path)}
    onClose={closeSettings}
  />
{:else if library && app}
  <LibraryPage
    {app}
    tab={library}
    view={server.libraryView}
    connected={server.connected}
    onTab={showLibraryTab}
    send={(message) => server.send(message)}
    browseFolders={(path) => server.browseFolders(path)}
    sortFolder={(path) => server.sortLibraryFolder(path)}
    onClose={closeSettings}
  />
{:else}
  {#snippet sidebar()}
    <Sidebar
      meta={active && app ? { machineId: active.id, app } : null}
      machines={sidebarMachines}
      projects={sidebarProjects}
      {cloudProjects}
      {driveMachines}
      loading={machines.list.some((entry) => entry.status !== "offline" && !entry.server.state && !entry.cached)}
      selected={active && app?.threadId ? { machineId: active.id, threadId: app.threadId } : null}
      send={sendTo}
      onSelect={fromDrawer(selectThread)}
      onNewThread={fromDrawer((machineId, projectId) => {
        sendAndOpen(machineId, { type: "new_thread", projectId });
        composer?.focus();
      })}
      onNewChat={fromDrawer(startChat)}
      onAddProject={fromDrawer(() => (dialog = { kind: "add" }))}
      onAddOpen={fromDrawer((machineId) => (dialog = { kind: "add", open: machineId }))}
      onMirror={fromDrawer((machineId, folderId) => (dialog = { kind: "add", mirror: { machineId, folderId } }))}
      onProjectSettings={fromDrawer((machineId, projectId) => (dialog = { kind: "settings", machineId, projectId }))}
      onSettings={fromDrawer(openSettings)}
      onBrands={fromDrawer(openBrands)}
      onLibrary={fromDrawer(() => openLibrary(project && project.kind !== "chat" ? "project" : "universal"))}
      onUsage={fromDrawer(() => (location.hash = "#usage"))}
      onSignOut={web.phase.kind === "app" ? () => web.signOut() : null}
      drawer={sidebarLayout === "drawer"}
    />
  {/snippet}
  {#snippet sidebarToggle()}
    <button
      type="button"
      class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      title="Threads"
      aria-label="Toggle sidebar"
      aria-expanded={drawerOpen}
      onclick={() => (drawerOpen = !drawerOpen)}
    >
      <PanelLeft class="size-4" />
    </button>
  {/snippet}

  <div class="title-bar-row flex h-full">
    {#if sidebarLayout === "inline"}
      {@render sidebar()}
    {/if}

    <main class="flex min-w-0 flex-1 flex-col">
      {#if web.networkNotice || web.listProblem}
        <div class="title-bar flex shrink-0 items-center gap-2 border-b bg-accent/40 px-5 py-2 text-xs">
          {#if web.listProblem}
            <CircleAlert class="size-3.5 shrink-0 text-destructive" />
            <span class="min-w-0 flex-1 text-destructive">{web.listProblem}</span>
            <button type="button" class="shrink-0 rounded-md border px-2 py-1 hover:bg-accent" onclick={() => void web.list()}>Try again</button>
          {:else}
            <Network class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1">
              Your browser may ask to let this page reach devices on your local network. Allow it: that's how it reaches your computers over
              Tailscale. If you don't, it uses the Linker Connect tunnel.
            </span>
            <button type="button" class="shrink-0 rounded-md border px-2 py-1 hover:bg-accent" onclick={() => web.dismissNetworkNotice()}>Got it</button>
          {/if}
        </div>
      {/if}
      {#if !app}
        <div class="title-bar relative grid flex-1 place-items-center px-5">
          {#if sidebarLayout === "drawer"}
            <div class="absolute top-3 left-3">{@render sidebarToggle()}</div>
          {/if}
          {#if noComputers}
            <div class="flex max-w-sm flex-col items-center gap-3 text-center">
              <Monitor class="size-7 text-muted-foreground/70" />
              <h2 class="text-xl font-semibold tracking-tight">Link a computer</h2>
              <p class="text-sm text-muted-foreground">
                On the computer with Resolve, sign in to the same Linker account in Linker-Edit, and turn on Linker Connect or Tailscale
                remote access in its settings. Its projects then show here.
              </p>
              <button
                type="button"
                class="flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors hover:bg-accent"
                onclick={() => void web.list()}
              >
                <RefreshCw class="size-3.5" />
                Look again
              </button>
            </div>
          {:else if machines.list.length > 0 && machines.list.every((entry) => entry.status === "offline")}
            <p class="text-sm text-muted-foreground">
              {machines.list.length === 1 ? `${machines.list[0]!.name} is offline.` : "Your computers are offline."} Linker-Edit isn't running there, or
              it can't be reached from here.
            </p>
          {:else}
            <p class="text-sm text-muted-foreground">Connecting to the Linker-Edit server…</p>
          {/if}
        </div>
      {:else}
        <!-- Leftmost without the sidebar, it clears macOS's traffic lights; narrow, its buttons show only their icons. -->
        <header
          class="title-bar @container flex h-13 shrink-0 items-center gap-2 border-b px-5 {sidebarLayout === 'drawer' ? 'title-bar-start pl-3' : ''}"
        >
          {#if sidebarLayout === "drawer"}
            {@render sidebarToggle()}
          {/if}
          <h1 class="min-w-0 truncate text-sm font-medium">{chatTitle}</h1>
          {#if project}
            <span
              class="shrink-0 rounded-md border px-1.5 py-0.5 text-2xs text-muted-foreground @max-[42rem]:hidden"
              title={project.kind === "chat" ? undefined : project.dir}
            >
              {project.kind === "chat" ? "No project" : project.name}
            </span>
          {/if}
          {#if active && machines.list.length > 1}
            <span class="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground @max-[42rem]:hidden" title="On {active.name}">
              <Monitor class="size-3" />
              {active.name}
            </span>
          {/if}
          <div class="ml-auto flex shrink-0 items-center gap-1.5">
            {#if project?.kind === "video" && roles.includes("graphics")}
              {@const videoId = project.id}
              <button
                type="button"
                class="flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                title="A YouTube thumbnail made in GIMP, from 6 stills of this video in Resolve"
                onclick={() => server.send({ type: "make_thumbnail", projectId: videoId })}
              >
                <ImagePlus class="size-3.5" />
                <span class="@max-[42rem]:sr-only">Thumbnail</span>
              </button>
            {/if}
            {#if panels.length}
              <button
                type="button"
                class="relative flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
                aria-label="Toggle right panel"
                title="Toggle right panel"
                aria-pressed={shownPanel !== null}
                onclick={toggleRightPanel}
              >
                <PanelRight class="size-4" />
                {#if rendering && !shownPanel}
                  <span class="absolute top-1 right-1 size-1.5 rounded-full bg-primary" title="Rendering"></span>
                {/if}
              </button>
            {/if}
          </div>
        </header>

        {#if !server.connected}
          <div class="flex items-center justify-center gap-2 border-b bg-warning/10 px-4 py-1.5 text-xs text-warning-foreground">
            <WifiOff class="size-3.5" />
            Lost connection to {machines.list.length > 1 && active ? active.name : "the Linker-Edit server"}. Reconnecting…
          </div>
        {/if}

        {#if !app.threadId && !takesProjects}
          <div class="grid flex-1 place-items-center px-5">
            <div class="flex max-w-sm flex-col items-center gap-3 text-center">
              <MonitorSmartphone class="size-7 text-muted-foreground/70" />
              {#if machines.list.length > 1}
                <h2 class="text-xl font-semibold tracking-tight">Your computers' projects</h2>
                <p class="text-sm text-muted-foreground">
                  {app.computer} is a manager: the projects are on your other computers. Open one of their threads in the sidebar, or add a
                  project on one of them.
                </p>
                <button
                  type="button"
                  class="h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
                  onclick={() => (dialog = { kind: "add" })}
                >
                  Add project
                </button>
              {:else}
                <h2 class="text-xl font-semibold tracking-tight">Link your edit computer</h2>
                <p class="text-sm text-muted-foreground">
                  {app.computer} is a manager: the projects are on your other computers. Sign in to the same Linker account here and on the
                  computer with Resolve or GIMP, and turn on Linker Connect or Tailscale remote access in its settings. Its projects then show
                  here.
                </p>
                <button
                  type="button"
                  class="h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
                  onclick={() => openSettings("account")}
                >
                  Linker account
                </button>
              {/if}
              {#if startsChats}
                <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors hover:bg-accent" onclick={() => startChat()}>
                  <MessageSquareDashed class="size-4" />
                  Start without a project
                </button>
              {/if}
              <button type="button" class="text-xs text-primary hover:underline" onclick={() => openSettings("general")}>
                Change what {app.computer} is for
              </button>
            </div>
          </div>
        {:else if !app.threadId}
          <!-- T3 Code's NoProjectsHero (apps/web/src/components/NoProjectsHero.tsx; MIT, see NOTICE). -->
          <div class="grid flex-1 place-items-center px-8 py-12">
            <div class="flex w-full max-w-lg flex-col items-center text-center">
              <h2 class="text-lg font-semibold tracking-tight">What should we work on?</h2>
              <p class="mt-1 text-sm text-muted-foreground">{startsChats ? "Add a project, or start without one." : "Add a project."}</p>
              <div class="mt-6 flex justify-center gap-2">
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
                  onclick={() => (dialog = { kind: "add" })}
                >
                  <Plus class="size-4" />
                  Add project
                </button>
                {#if startsChats}
                  <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors hover:bg-accent" onclick={() => startChat()}>
                    <MessageSquareDashed class="size-4" />
                    Start without a project
                  </button>
                {/if}
              </div>
            </div>
          </div>
        {:else}
          <div class="min-h-0 flex-1 overflow-y-auto" bind:this={scroller} onscroll={onScroll}>
            <div class="mx-auto flex min-h-full w-full max-w-[46rem] flex-col gap-4 px-5 py-6">
              {#if app.items.length === 0 && project?.kind === "setup" && collection}
                {#key app.threadId}
                  <TrainingStarter
                    {collection}
                    collections={app.collections}
                    projects={app.projects}
                    resolve={app.resolve}
                    library={server.library}
                    onLoadLibrary={() => {
                      server.library = null;
                      server.send({ type: "load_library" });
                    }}
                    disabled={startBlocked}
                    browseFolders={(path) => server.browseFolders(path)}
                    onStart={startTraining}
                  />
                {/key}
              {:else if app.items.length === 0 && canStartVideo && (startingVideo === app.threadId || project?.autonomous)}
                <NewVideoStarter
                  disabled={startBlocked}
                  browseFolders={(path) => server.browseFolders(path)}
                  onStart={(brief) => {
                    server.send({ type: "start_video", brief });
                    stickToBottom = true;
                  }}
                  onBack={project?.autonomous ? undefined : () => (startingVideo = null)}
                />
              {:else if app.items.length === 0}
                <div class="my-auto flex flex-col items-center gap-5 py-10 text-center">
                  <DraftHero
                    projects={draftProjects}
                    current={project && project.kind !== "chat" ? project : null}
                    onPick={moveToProject}
                    onAddProject={() => (dialog = { kind: "add" })}
                    onStartWithoutProject={startsChats ? () => moveToProject(null) : undefined}
                  />
                  {#if canStartVideo}
                    <button
                      type="button"
                      class="h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
                      onclick={() => (startingVideo = app?.threadId ?? null)}
                    >
                      New video
                    </button>
                  {/if}
                  <div class="flex max-w-xl flex-wrap justify-center gap-2">
                    {#each SUGGESTIONS[project?.kind ?? "video"] as suggestion (suggestion)}
                      <button
                        type="button"
                        class="rounded-full border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        onclick={() => useSuggestion(suggestion)}
                      >
                        {suggestion}
                      </button>
                    {/each}
                  </div>
                  {#if worksIn}
                    <p class="text-xs text-muted-foreground/70">Working folder: {app.workspaceDir}</p>
                  {/if}
                </div>
              {/if}

              {#if shownFrom > 0 || app.earlier}
                <button
                  type="button"
                  class="self-center rounded-full border px-3 py-1 text-xs text-muted-foreground transition-colors enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-50"
                  disabled={loadingEarlier}
                  onclick={showEarlier}
                >
                  {loadingEarlier ? "Loading…" : "Show earlier"}
                </button>
              {/if}

              {#snippet chatItem(item: ChatItem)}
                {#if item.kind === "user"}
                  <div class="flex flex-col items-end gap-1">
                    <div class="max-w-[80%] rounded-2xl bg-message p-3 text-sm leading-relaxed whitespace-pre-wrap">
                      {item.text}
                    </div>
                    {#if item.steer === "waiting"}
                      <p class="flex max-w-[80%] items-start gap-1.5 px-1 text-xs text-muted-foreground">
                        <Hourglass class="mt-px size-3 shrink-0" />
                        Waiting for the agent to read this. It reads steers between steps, after a running command finishes.
                      </p>
                    {:else if item.steer === "read"}
                      <p class="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                        <CornerDownRight class="size-3 shrink-0" />
                        Steered the active turn
                      </p>
                    {:else if item.steer === "unread"}
                      <p class="flex max-w-[80%] items-start gap-1.5 px-1 text-xs text-muted-foreground">
                        <EyeOff class="mt-px size-3 shrink-0" />
                        The agent didn't read this. Send it again if it still applies.
                      </p>
                    {/if}
                  </div>
                {:else if item.kind === "assistant"}
                  <div class="prose-chat px-1 select-text">{@html renderMarkdown(item.text)}</div>
                {:else if item.kind === "notice"}
                  {#if item.tone === "error"}
                    <div
                      class="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2 text-sm text-destructive"
                    >
                      <CircleAlert class="mt-0.5 size-4 shrink-0" />
                      <span class="min-w-0 whitespace-pre-wrap">{item.text}</span>
                    </div>
                  {:else}
                    <div class="px-1 text-xs text-muted-foreground">{item.text}</div>
                  {/if}
                {/if}
              {/snippet}

              {#each shownRows as row (row.kind === "item" ? row.item.id : row.id)}
                {#if row.kind === "tools"}
                  <div class="flex flex-col">
                    {#each row.items as tool (tool.id)}
                      <ToolRow item={tool} />
                    {/each}
                  </div>
                {:else if row.kind === "stages"}
                  <TurnSteps stages={row.stages} tools={row.tools} running={row.running}>
                    {#each row.items as item (item.id)}
                      {@render chatItem(item)}
                    {/each}
                  </TurnSteps>
                {:else}
                  {@render chatItem(row.item)}
                {/if}
              {/each}

              {#if app.busy && app.approvals.length === 0 && !app.questions?.length}
                <WorkingIndicator />
              {/if}
            </div>
          </div>

          <div class="mx-auto flex w-full max-w-[46rem] shrink-0 flex-col gap-2 px-5 pb-4">
            {#each app.approvals as request (request.id)}
              <ApprovalCard {request} program={worksIn ? PROGRAM_NAME[worksIn] : "Linker-Edit"} onAnswer={(allow) => server.send({ type: "approve", id: request.id, allow })} />
            {/each}
            <!-- One at a time, as in T3 Code, so the number keys answer one card. -->
            {#each app.questions?.slice(0, 1) ?? [] as request (request.id)}
              <QuestionCard {request} onAnswer={(answers) => server.send({ type: "answer", id: request.id, answers })} />
            {/each}
            {#if app.blocked}
              <div class="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning/8 px-3 py-2 text-sm">
                <span class="min-w-0 flex-1 text-warning-foreground">{app.blocked.message}</span>
                {#if app.blocked.canOpen && app.projectId}
                  <button
                    type="button"
                    class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs transition-colors hover:bg-accent"
                    onclick={() => app.projectId && server.send({ type: "open_in_resolve", projectId: app.projectId })}
                    title="Resolve saves the project it has open first"
                  >
                    <MonitorUp class="size-3.5" />
                    Open in Resolve
                  </button>
                {/if}
                {#if app.blocked.handoff && app.projectId}
                  {@const action = app.blocked.handoff}
                  <button
                    type="button"
                    class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs transition-colors hover:bg-accent"
                    onclick={() => app.projectId && server.send({ type: "resolve_handoff", projectId: app.projectId, action })}
                  >
                    <ArrowLeftRight class="size-3.5" />
                    {action === "ask" ? "Ask for it" : "Take over"}
                  </button>
                {/if}
                {#if app.blocked.addOpen && active && app.resolve.state === "connected"}
                  {@const machineId = active.id}
                  <button
                    type="button"
                    class="flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs transition-colors hover:bg-accent"
                    onclick={() => (dialog = { kind: "add", open: machineId })}
                  >
                    <Plus class="size-3.5 shrink-0" />
                    <span class="max-w-40 truncate">Add {app.resolve.project}</span>
                  </button>
                {/if}
              </div>
            {/if}
            {#if app.reopen && !app.blocked}
              <div class="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                <span class="min-w-0 flex-1 text-muted-foreground">Resolve had "{app.reopen}" open before this. It was saved.</span>
                <button
                  type="button"
                  class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs transition-colors hover:bg-accent"
                  onclick={() => server.send({ type: "reopen_previous" })}
                >
                  <MonitorUp class="size-3.5" />
                  Open it again
                </button>
              </div>
            {/if}
            {#if app.queue?.length}
              <QueuedMessages
                queue={app.queue}
                busy={app.busy}
                onSteer={(id) => server.send({ type: "queue_steer", id })}
                onEdit={editQueued}
                onRemove={(id) => server.send({ type: "queue_remove", id })}
                onToFront={(id) => server.send({ type: "queue_to_front", id })}
              />
            {/if}
            <Composer
              bind:this={composer}
              bind:draft={() => draft, (value) => setDraft(value)}
              provider={app.provider}
              model={app.model}
              effort={app.effort}
              agents={app.agents}
              approvalMode={app.approvalMode}
              busy={app.busy}
              followUp={app.followUp ?? "steer"}
              {canSend}
              context={app.context}
              {compactChip}
              chat={!worksIn}
              onSend={send}
              onCompact={() => server.send({ type: "compact" })}
              onToggleCompactChip={() => (fullFor = compactChip === "compact" ? (app.context?.cacheExpiresAt ?? null) : null)}
              onStop={() => server.send({ type: "stop" })}
              onSelectProvider={selectProvider}
              onFavoriteModel={(provider, model, favorite) => server.send({ type: "set_model_favorite", provider, model, favorite })}
              onSetApprovalMode={(mode) => server.send({ type: "set_approval_mode", mode })}
            />
          </div>
        {/if}
      {/if}
    </main>

    {#if panelLayout === "inline"}
      {@render sidePanel(shownPanel)}
    {/if}
  </div>

  {#if sidebarLayout === "drawer"}
    <Sheet side="left" label="Sidebar" open={drawerOpen} onClose={() => (drawerOpen = false)}>
      {@render sidebar()}
    </Sheet>
  {/if}
  {#if panelLayout === "sheet"}
    <Sheet side="right" label="Right panel" open={!!app && !!shownPanel} onClose={closeRightPanel}>
      {@render sidePanel(sheetPanel)}
    </Sheet>
  {/if}

  {#snippet sidePanel(shown: ProjectPanel | null)}
    {#if app && shown}
      <RightPanel {panels} active={shown} {rendering} onSelect={(name) => (panel = name)} onClose={closeRightPanel}>
        {#if shown === "history" && app.projectId && worksIn}
          <HistoryPanel
            entries={historyEntries}
            projectId={app.projectId}
            {worksIn}
            threadId={app.threadId}
            outdatedInGimp={graphic?.outdatedInGimp ?? false}
            restoreBlocked={project?.threads.some((entry) => entry.busy) ? "Wait for the agent to finish, then restore." : null}
            onRestore={restore}
            onPreview={(id, commit) => openPreview({ id, commit })}
          />
        {:else if shown === "file"}
          {#key app.projectId}
            <ProjectFilePanel
              file={projectFile}
              connected={server.connected}
              onSave={(text) => app?.projectId && server.send({ type: "save_project_file", projectId: app.projectId, text })}
            />
          {/key}
        {:else if shown === "graphic" && worksIn}
          <GraphicPreview
            {graphic}
            {worksIn}
            figmaFile={project?.figma ?? null}
            gimp={app.gimp}
            computer={app.computer}
            onOpen={(name) => app?.projectId && server.send({ type: "open_in_gimp", projectId: app.projectId, name })}
            onRestore={(backup) => app?.projectId && server.send({ type: "restore_template", projectId: app.projectId, backup })}
          />
        {:else if shown === "preview"}
          {#key app.projectId}
            <PreviewPanel
              projectId={app.projectId}
              preview={app.preview}
              resolve={app.resolve}
              busy={resolveBusy}
              target={currentTarget}
              onTarget={(target) => openPreview(target)}
              onRender={(timelineId) => server.send({ type: "render_preview", timelineId })}
              onApply={(timelineId) => app?.projectId && server.send({ type: "apply_timeline", projectId: app.projectId, timelineId })}
              onComment={commentAt}
              onStop={() => server.send({ type: "stop_preview" })}
            />
          {/key}
        {/if}
      </RightPanel>
    {/if}
  {/snippet}

  {#if dialog?.kind === "add"}
    <AddProjectDialog
      machines={machines.list}
      mirror={dialog.mirror}
      addOpen={dialog.open}
      onAdd={(machineId, source, collectionId) => sendAndOpen(machineId, { type: "add_project", source, ...(collectionId ? { collectionId } : {}) })}
      onMirror={(machineId, folderId, dir) => sendAndOpen(machineId, { type: "mirror_from_drive", folderId, dir })}
      onClose={() => (dialog = null)}
    />
  {:else if settingsDialog}
    {@const { machineId, state, project: edited } = settingsDialog}
    <ProjectSettingsDialog
      project={edited}
      collections={state.collections}
      relinkTo={state.resolve.state === "connected" && !state.projects.some((candidate) => candidate.open) ? state.resolve.project : null}
      onSave={(changes) => sendTo(machineId, { type: "update_project", projectId: edited.id, ...changes })}
      onMove={(collectionId) => sendTo(machineId, { type: "move_project", projectId: edited.id, collectionId })}
      onRelink={() => sendTo(machineId, { type: "relink_project", projectId: edited.id })}
      figmaFiles={state.figma?.state === "connected" ? state.figma.files : []}
      onLinkFigma={(file) => sendTo(machineId, { type: "link_figma_file", projectId: edited.id, file })}
      onRemove={() => sendTo(machineId, { type: "remove_project", projectId: edited.id })}
      onClose={() => (dialog = null)}
    />
  {/if}
  {#if usage && app}
    <UsagePage host={server.host} computer={app.computer} onClose={closeSettings} />
  {/if}

  {#if settings && settingsMachine && settingsApp}
    {@const shown = settingsMachine}
    <SettingsPage
      app={settingsApp}
      host={shown.host}
      machines={sidebarMachines}
      machineId={shown.id}
      onMachine={(id) => (settingsMachineId = id)}
      section={settings}
      onSection={showSection}
      onLibrary={() => openLibrary()}
      onSignOut={web.phase.kind === "app" ? () => web.signOut() : null}
      send={(message) => shown.server.send(message)}
      importSkills={(id, from) => shown.server.importSkills(id, from)}
      onClose={closeSettings}
    />
  {/if}
{/if}

{#if toasts.length}
  <div class="fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2" role="status">
    {#each toasts as { entry, toast } (`${entry.id}:${toast.id}`)}
      <div
        class="flex items-start gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-lg shadow-black/10 {toast.tone === 'error'
          ? 'text-destructive'
          : ''}"
      >
        <span class="min-w-0 flex-1">{toast.text}</span>
        <button type="button" class="text-muted-foreground hover:text-foreground" aria-label="Dismiss" onclick={() => entry.server.dismiss(toast.id)}>
          <X class="size-3.5" />
        </button>
      </div>
    {/each}
  </div>
{/if}
