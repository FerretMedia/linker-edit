<script lang="ts">
  import {
    ArchiveArrowUp,
    Archive,
    AudioLines,
    ChevronRight,
    Cloud,
    FolderOpen,
    HardDrive,
    MonitorUp,
    Pencil,
    Plus,
    RefreshCw,
    Server,
    Settings,
    Settings2,
    SquarePen,
    Trash,
  } from "@lucide/svelte";
  import type {
    AppUpdate,
    LinkerAccount,
    ProjectSummary,
    RemoteAccess,
    ResolveStatus,
    ThreadSummary,
    TranscriptionStatus,
  } from "#shared/protocol.ts";
  import { releaseName } from "#shared/release-name.ts";
  import { ago, LIBRARY_LABEL } from "#lib/labels.ts";
  import { resolveStatusLine, type SettingsSection } from "#lib/settings.ts";
  import AppUpdateCard from "./AppUpdateCard.svelte";
  import ComputerPicker from "./ComputerPicker.svelte";
  import LinkerAccountRow from "./LinkerAccount.svelte";
  import LinkerLogo from "./LinkerLogo.svelte";
  import RowMenu from "./RowMenu.svelte";

  let {
    resolve,
    resolveHere,
    version,
    update,
    appUpdate,
    transcription,
    remote,
    computer,
    linker,
    projects,
    threadId,
    onSelect,
    onNewThread,
    onRenameThread,
    onArchiveThread,
    onDeleteThread,
    onAddProject,
    onAddOpenProject,
    onProjectSettings,
    onOpenInResolve,
    onRefreshResolve,
    onResolveHere,
    onRemoteAccess,
    onSettings,
    onLinkerCancel,
    onLinkerSignOut,
    onTranscriptionSetup,
    onTranscriptionCancel,
    onCheckAppUpdate,
    onInstallAppUpdate,
    onCancelAppUpdate,
  }: {
    resolve: ResolveStatus;
    resolveHere: boolean;
    version: string;
    update: string | null;
    appUpdate: AppUpdate | null;
    transcription: TranscriptionStatus;
    remote: RemoteAccess;
    computer: string;
    linker: LinkerAccount;
    projects: ProjectSummary[];
    threadId: string | null;
    onSelect: (threadId: string) => void;
    onNewThread: (projectId: string) => void;
    onRenameThread: (threadId: string, title: string) => void;
    onArchiveThread: (threadId: string, archived: boolean) => void;
    onDeleteThread: (threadId: string) => void;
    onAddProject: () => void;
    onAddOpenProject: () => void;
    onProjectSettings: (projectId: string) => void;
    onOpenInResolve: (projectId: string) => void;
    onRefreshResolve: () => void;
    onResolveHere: (resolveHere: boolean) => void;
    onRemoteAccess: () => void;
    onSettings: (section?: SettingsSection) => void;
    onLinkerCancel: () => void;
    onLinkerSignOut: () => void;
    onTranscriptionSetup: () => void;
    onTranscriptionCancel: () => void;
    onCheckAppUpdate: () => void;
    onInstallAppUpdate: () => void;
    onCancelAppUpdate: () => void;
  } = $props();

  // The desktop app updates itself (appUpdate); `update` is the npm release, for `npx linker-edit`.
  // After "Check for updates", the card also says when there's nothing new, for a few seconds.
  let asked = $state(false);
  const remotePage = !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  $effect(() => {
    if (!asked || appUpdate?.status === "checking") return;
    const timer = setTimeout(() => (asked = false), 6000);
    return () => clearTimeout(timer);
  });

  function checkForUpdates() {
    asked = true;
    onCheckAppUpdate();
  }

  const COLLAPSED_KEY = "linker-edit.collapsed-projects";
  let collapsed = $state(new Set<string>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[]));
  let showArchived = $state(new Set<string>());

  // Dragged wider or narrower by its right edge, like T3 Code's, leaving the main column at least 640px.
  const WIDTH_KEY = "linker-edit.sidebar-width";
  const DEFAULT_WIDTH = 256;
  const MIN_WIDTH = 208;
  let innerWidth = $state(window.innerWidth);
  const clampWidth = (value: number) => Math.max(MIN_WIDTH, Math.min(value, innerWidth - 640));
  let width = $state(Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH);
  const shownWidth = $derived(clampWidth(width));
  let drag = $state.raw<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  let frame = 0;

  function startDrag(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: shownWidth };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  function moveDrag(event: PointerEvent) {
    if (drag?.pointerId !== event.pointerId) return;
    const next = clampWidth(drag.startWidth + event.clientX - drag.startX);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => (width = next));
  }

  function endDrag(event: PointerEvent) {
    if (drag?.pointerId !== event.pointerId) return;
    cancelAnimationFrame(frame);
    if (event.type === "pointercancel") width = drag.startWidth;
    else saveWidth(clampWidth(drag.startWidth + event.clientX - drag.startX));
    drag = null;
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
  }

  function saveWidth(next: number) {
    width = next;
    localStorage.setItem(WIDTH_KEY, String(next));
  }
  let renaming = $state<string | null>(null);
  let renameText = $state("");

  // Recomputed when the list changes, so "5m" ages without a ticking clock.
  const now = $derived.by(() => {
    void projects;
    return new Date();
  });

  const status = $derived(resolveStatusLine(resolve));

  // A computer that only drives an edit rig: nothing to set up here, so nothing to show.
  const controlOnly = $derived(!resolveHere && resolve.state === "setup_needed");

  const transcribing = $derived.by(() => {
    switch (transcription.state) {
      case "idle":
        if (!resolveHere) return null;
        // Downloaded by itself when the app starts; this is the way to try again after that failed.
        return transcription.ready === false
          ? { title: "Transcription isn't set up", detail: "A one-time download of up to 1.6 GB", action: "setup" as const }
          : null;
      case "preparing":
        return {
          title: transcription.percent === null ? transcription.step : `${transcription.step} · ${transcription.percent}%`,
          detail: "Only the first time",
          action: "cancel" as const,
        };
      case "transcribing":
        return {
          title: "Transcribing",
          detail: transcription.total > 1 ? `${transcription.file} (${transcription.done + 1} of ${transcription.total})` : transcription.file,
        };
    }
  });

  // The project open in Resolve when no Linker-Edit project has it yet.
  const unlinkedOpen = $derived(
    resolve.state === "connected" && resolve.project && !projects.some((project) => project.open) ? resolve.project : null,
  );

  const KIND_ICON = { local: HardDrive, network: Server, cloud: Cloud };

  function toggle(set: Set<string>, id: string): Set<string> {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  }

  function toggleCollapsed(projectId: string) {
    collapsed = toggle(collapsed, projectId);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  }

  function startRename(thread: ThreadSummary) {
    renaming = thread.id;
    renameText = thread.title;
  }

  function finishRename(save: boolean) {
    if (renaming && save && renameText.trim()) onRenameThread(renaming, renameText.trim());
    renaming = null;
  }

  function deleteThread(thread: ThreadSummary) {
    if (confirm(`Delete "${thread.title}"? The chat is gone for good; Resolve and the edit history keep what it changed.`)) {
      onDeleteThread(thread.id);
    }
  }

  function selectFocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
</script>

{#snippet threadRow(thread: ThreadSummary)}
  {@const active = thread.id === threadId}
  <div
    class="group/thread flex h-8 items-center gap-1 rounded-lg pr-1 pl-7 text-sm transition-colors {active
      ? 'bg-sidebar-row-active shadow-[0_0_0_1px_var(--border)]'
      : 'hover:bg-accent'}"
  >
    {#if renaming === thread.id}
      <input
        class="h-6 min-w-0 flex-1 rounded-md border bg-card px-1.5 text-sm outline-none"
        bind:value={renameText}
        use:selectFocus
        onkeydown={(event) => {
          if (event.key === "Enter") finishRename(true);
          if (event.key === "Escape") finishRename(false);
        }}
        onblur={() => finishRename(true)}
      />
    {:else}
      <button
        type="button"
        class="flex h-full min-w-0 flex-1 items-center gap-2 text-left {thread.archived ? 'text-muted-foreground' : ''}"
        aria-current={active ? "page" : undefined}
        onclick={() => onSelect(thread.id)}
        ondblclick={() => startRename(thread)}
      >
        <span class="min-w-0 flex-1 truncate">{thread.title}</span>
        {#if thread.waiting}
          <span class="size-1.5 shrink-0 rounded-full bg-warning" title="Waiting for your approval"></span>
        {:else if thread.busy}
          <span class="size-1.5 shrink-0 rounded-full bg-primary" title="Working"></span>
        {:else}
          <span class="shrink-0 text-2xs text-muted-foreground group-hover/thread:hidden">{ago(new Date(thread.updatedAt), now)}</span>
        {/if}
      </button>
      <div class="hidden group-hover/thread:block has-[[aria-expanded=true]]:block">
        <RowMenu
          label="Thread actions"
          items={[
            { label: "Rename", Icon: Pencil, onSelect: () => startRename(thread) },
            thread.archived
              ? { label: "Unarchive", Icon: ArchiveArrowUp, onSelect: () => onArchiveThread(thread.id, false) }
              : { label: "Archive", Icon: Archive, onSelect: () => onArchiveThread(thread.id, true) },
            { label: "Delete", Icon: Trash, danger: true, onSelect: () => deleteThread(thread) },
          ]}
        />
      </div>
    {/if}
  </div>
{/snippet}

<svelte:window bind:innerWidth />

<aside class="relative flex shrink-0 flex-col border-r bg-sidebar" style:width="{shownWidth}px">
  <div class="title-bar title-bar-start flex h-13 shrink-0 items-center gap-2 px-4">
    <LinkerLogo class="size-5 text-foreground" />
    <span class="text-sm font-semibold tracking-tight">Linker-Edit</span>
    <span
      class="rounded-full bg-[#4545e6] px-[0.5em] py-[0.25em] text-[0.55rem] leading-none font-semibold tracking-wider text-white uppercase"
    >
      Beta
    </span>
    {#if appUpdate}
      <button
        type="button"
        class="ml-auto rounded px-1 text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        title="Check for updates"
        onclick={checkForUpdates}
      >
        {version === "0.0.0" ? "dev" : releaseName(version)}
      </button>
    {:else}
      <span class="ml-auto text-2xs text-muted-foreground">{version === "0.0.0" ? "dev" : releaseName(version)}</span>
    {/if}
  </div>

  <ComputerPicker {computer} {remote} {resolveHere} {onRemoteAccess} {onResolveHere} />

  <nav class="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
    <div class="flex h-7 items-center gap-2 pr-1 pl-2.5 text-xs font-medium text-muted-foreground">
      <span class="flex-1">Projects</span>
      <button
        type="button"
        class="flex size-6 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground"
        aria-label="Add project"
        title="Add project"
        onclick={onAddProject}
      >
        <Plus class="size-3.5" />
      </button>
    </div>

    {#if unlinkedOpen}
      <button
        type="button"
        class="mb-1 flex items-center gap-2 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        onclick={onAddOpenProject}
      >
        <Plus class="size-3.5 shrink-0" />
        <span class="min-w-0 flex-1">Add <span class="font-medium text-foreground">{unlinkedOpen}</span>, open in Resolve</span>
      </button>
    {/if}

    {#each projects as project (project.id)}
      {@const KindIcon = project.link ? KIND_ICON[project.link.kind] : FolderOpen}
      {@const active = project.threads.filter((thread) => !thread.archived)}
      {@const archived = project.threads.filter((thread) => thread.archived)}
      {@const isCollapsed = collapsed.has(project.id)}
      <div class="group/project flex h-8 items-center gap-1 rounded-lg pr-1 pl-1 text-sm hover:bg-accent">
        <button
          type="button"
          class="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-expanded={!isCollapsed}
          onclick={() => toggleCollapsed(project.id)}
          title={project.link ? `${project.link.name} · ${LIBRARY_LABEL[project.link.kind]}` : "Not linked to a Resolve project yet"}
        >
          <ChevronRight class="size-3.5 shrink-0 text-muted-foreground transition-transform {isCollapsed ? '' : 'rotate-90'}" />
          <KindIcon class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate font-medium">{project.name}</span>
          {#if project.open}
            <span class="size-1.5 shrink-0 rounded-full bg-success" title="Open in Resolve"></span>
          {/if}
        </button>
        <div class="hidden items-center group-hover/project:flex has-[[aria-expanded=true]]:flex">
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label="New thread in {project.name}"
            title="New thread"
            onclick={() => onNewThread(project.id)}
          >
            <SquarePen class="size-3.5" />
          </button>
          <RowMenu
            label="Project actions"
            items={[
              { label: "New thread", Icon: SquarePen, onSelect: () => onNewThread(project.id) },
              ...(project.link && !project.open
                ? [{ label: "Open in Resolve", Icon: MonitorUp, onSelect: () => onOpenInResolve(project.id) }]
                : []),
              { label: "Project settings", Icon: Settings2, onSelect: () => onProjectSettings(project.id) },
            ]}
          />
        </div>
      </div>

      {#if !isCollapsed}
        {#each active as thread (thread.id)}
          {@render threadRow(thread)}
        {/each}
        {#if archived.length}
          <button
            type="button"
            class="flex h-7 items-center gap-1.5 rounded-lg pl-7 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            aria-expanded={showArchived.has(project.id)}
            onclick={() => (showArchived = toggle(showArchived, project.id))}
          >
            <Archive class="size-3" />
            Archived ({archived.length})
          </button>
          {#if showArchived.has(project.id)}
            {#each archived as thread (thread.id)}
              {@render threadRow(thread)}
            {/each}
          {/if}
        {/if}
      {/if}
    {/each}
  </nav>

  {#if transcribing}
    <div class="mx-2 flex items-start gap-2.5 px-2.5 py-2" title={transcribing.detail}>
      <AudioLines class="mt-0.5 size-3.5 shrink-0 text-primary" />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-xs font-medium">{transcribing.title}</span>
        <span class="mt-0.5 block truncate text-2xs text-muted-foreground">{transcribing.detail}</span>
      </span>
      {#if transcribing.action}
        <button
          type="button"
          class="shrink-0 text-2xs text-primary hover:underline"
          onclick={transcribing.action === "setup" ? onTranscriptionSetup : onTranscriptionCancel}
        >
          {transcribing.action === "setup" ? "Set up" : "Cancel"}
        </button>
      {/if}
    </div>
  {/if}

  {#if appUpdate}
    <AppUpdateCard
      update={appUpdate}
      {computer}
      {remotePage}
      {asked}
      onInstall={onInstallAppUpdate}
      onCancel={onCancelAppUpdate}
      onCheck={checkForUpdates}
    />
  {:else if update}
    <div class="mx-2 rounded-lg px-2.5 py-2 shadow-[0_0_0_1px_var(--border)]">
      <span class="block text-xs font-medium">Linker-Edit {update} is out</span>
      <span class="mt-0.5 block text-2xs text-muted-foreground">
        Stop this one, then run <code class="font-mono">npx linker-edit@latest</code>.
      </span>
    </div>
  {/if}

  <button
    type="button"
    class="mx-2 mt-2 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    title="Settings (Ctrl+,)"
    onclick={() => onSettings()}
  >
    <Settings class="size-3.5 shrink-0" />
    <span class="text-xs">Settings</span>
  </button>

  <div>
    <LinkerAccountRow {linker} {computer} onCancel={onLinkerCancel} onSignOut={onLinkerSignOut} />
  </div>

  {#if !controlOnly}
    <div class="m-2 mt-0.5">
      <button
        type="button"
        class="group block w-full rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent"
        onclick={onRefreshResolve}
        title={status.detail ? `${status.detail}\n\nClick to refresh.` : "Refresh Resolve status"}
      >
        <span class="flex items-center gap-2.5">
          <span class="size-2 shrink-0 rounded-full {status.tone}"></span>
          <span class="min-w-0 flex-1 truncate text-xs font-medium">{status.title}</span>
          <RefreshCw class="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
        </span>
        {#if status.detail}
          <span class="mt-0.5 line-clamp-3 pl-4.5 text-2xs text-muted-foreground">{status.detail}</span>
        {/if}
      </button>
      {#if resolve.state === "setup_needed"}
        <div class="mb-1 flex flex-wrap gap-x-3 pl-7 text-2xs">
          <button type="button" class="text-primary hover:underline" onclick={() => onSettings("resolve")}>Details</button>
          <button
            type="button"
            class="text-left text-primary hover:underline"
            title="For a computer that only controls your edit computer. Comes back if Resolve is installed here."
            onclick={() => onResolveHere(false)}
          >
            Resolve won't be on this computer
          </button>
        </div>
      {/if}
    </div>
  {/if}

  <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize sidebar"
    class="group/rail absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none [-webkit-app-region:no-drag]"
    onpointerdown={startDrag}
    onpointermove={moveDrag}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    ondblclick={() => saveWidth(clampWidth(DEFAULT_WIDTH))}
  >
    <span
      class="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 transition-colors {drag
        ? 'bg-primary/60'
        : 'group-hover/rail:bg-border'}"
    ></span>
  </div>
</aside>
