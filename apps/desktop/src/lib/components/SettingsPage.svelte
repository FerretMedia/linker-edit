<script lang="ts">
  import AudioLines from "@lucide/svelte/icons/audio-lines";
  import BookOpen from "@lucide/svelte/icons/book-open";
  import Check from "@lucide/svelte/icons/check";
  import Clapperboard from "@lucide/svelte/icons/clapperboard";
  import Copy from "@lucide/svelte/icons/copy";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Globe from "@lucide/svelte/icons/globe";
  import HardDrive from "@lucide/svelte/icons/hard-drive";
  import Info from "@lucide/svelte/icons/info";
  import Library from "@lucide/svelte/icons/library";
  import LogIn from "@lucide/svelte/icons/log-in";
  import LogOut from "@lucide/svelte/icons/log-out";
  import Monitor from "@lucide/svelte/icons/monitor";
  import PenTool from "@lucide/svelte/icons/pen-tool";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Settings2 from "@lucide/svelte/icons/settings-2";
  import Sparkles from "@lucide/svelte/icons/sparkles";
  import UserRound from "@lucide/svelte/icons/user-round";
  import X from "@lucide/svelte/icons/x";
  import { AUTO_SETTLE_DAYS, COMPUTER_ROLES, isAgentInstalling, type AppMeta, type ClientMessage, type Provider, type SkillImportResult } from "#shared/protocol.ts";
  import type { SkillImport } from "#lib/skillFiles.ts";
  import { channelOf, npmTag, releaseName, releasesUrl } from "#shared/release-name.ts";
  import type { Host } from "#lib/host.ts";
  import { provideHost } from "#lib/hostContext.ts";
  import { MODIFIER } from "#lib/keys.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { startsWith } from "#lib/models.ts";
  import { ROLES, rolesOf } from "#lib/roles.ts";
  import { resolveStatusLine, SETTINGS_SECTIONS, type SettingsSection } from "#lib/settings.ts";
  import { sidebarPrefs } from "#lib/sidebarPrefs.svelte.ts";
  import { loadColorTheme, loadTheme, saveColorTheme, saveTheme, type Theme } from "#lib/theme.ts";
  import AgentsSettings from "./AgentsSettings.svelte";
  import ComputersStorageSettings from "./ComputersStorageSettings.svelte";
  import LinkerConnectSettings from "./LinkerConnectSettings.svelte";
  import RemoteAccessSettings from "./RemoteAccessSettings.svelte";
  import Segmented from "./Segmented.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SkillsList from "./SkillsList.svelte";
  import Switch from "./Switch.svelte";
  import ThemePicker from "./ThemePicker.svelte";

  let {
    app,
    host,
    machines,
    machineId,
    onMachine,
    section,
    onSection,
    onLibrary,
    onSignOut = null,
    send,
    importSkills,
    onClose,
  }: {
    /** The settings of this machine: each of the user's computers has its own. */
    app: AppMeta;
    host: Host;
    /** Every machine, to choose whose settings these are when there's more than one. */
    machines: { id: string; name: string; status: "connecting" | "connected" | "offline" }[];
    machineId: string;
    onMachine: (machineId: string) => void;
    section: SettingsSection;
    onSection: (section: SettingsSection) => void;
    /** Opens the library page, which has its own address. */
    onLibrary?: () => void;
    /** On a web address: signs this browser out of Linker. */
    onSignOut?: (() => void) | null;
    /** To this machine. */
    send: (message: ClientMessage) => void;
    /** Into your own skills (null), or a brand's, sub-brand's or series'. */
    importSkills: (id: string | null, from: SkillImport) => Promise<SkillImportResult | { error: string }>;
    onClose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let pressedBackdrop = false;
  $effect(() => {
    dialog.showModal();
    // showModal() focuses the first button inside the dialog; focus the dialog itself to avoid a :focus-visible ring on keyboard open.
    dialog.focus();
  });

  const ICONS = {
    general: Settings2,
    agents: Sparkles,
    skills: BookOpen,
    resolve: Clapperboard,
    figma: PenTool,
    transcription: AudioLines,
    remote: Globe,
    storage: HardDrive,
    account: UserRound,
    about: Info,
  };
  const roles = $derived(rolesOf(app));
  const sections = $derived(SETTINGS_SECTIONS.filter((entry) => !("role" in entry) || roles.includes(entry.role)));
  // A section of a role that's off, as from an old link, opens General.
  const current = $derived(sections.some((entry) => entry.id === section) ? section : "general");
  const title = $derived(SETTINGS_SECTIONS.find((entry) => entry.id === current)?.label ?? "Settings");

  // Its remote access and Linker account settings below talk to it too.
  provideHost(() => host);
  // Linker and Google send the browser back to 127.0.0.1, so signing in only works on the computer Linker-Edit runs on.
  const onThisComputer = $derived(host.local);
  const SIGN_IN = $derived(host.url("/api/linker/sign-in"));
  const GOOGLE_SIGN_IN = $derived(host.url("/api/google/sign-in"));

  let theme = $state<Theme>(loadTheme());
  function pickTheme(next: Theme) {
    theme = next;
    saveTheme(next);
  }
  let colorTheme = $state(loadColorTheme());
  function pickColorTheme(id: string) {
    colorTheme = id;
    saveColorTheme(id);
  }

  const status = $derived(resolveStatusLine(app.resolve));
  // Each agent with the model and effort its new threads start with, set in its detail above.
  const startWithOptions = $derived(
    app.agents
      ? app.agents.map((agent) => ({
          value: agent.provider,
          label: startsWith(agent),
          disabled: agent.state === "disabled" || agent.state === "not_installed" || isAgentInstalling(agent.install),
        }))
      : [
          { value: "claude" as const, label: PROVIDER_LABEL.claude, disabled: false },
          { value: "codex" as const, label: PROVIDER_LABEL.codex, disabled: false },
        ],
  );

  let copied = $state<string | null>(null);
  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
    setTimeout(() => (copied = copied === text ? null : copied), 1500);
  }

  // Checking says how it went, even when there's nothing new.
  const updateLine = $derived.by((): { text: string; tone?: "error" } => {
    const update = app.appUpdate;
    if (!update) {
      return app.update
        ? { text: `Linker-Edit ${releaseName(app.update)} is out. Stop this one, then run npx linker-edit@${npmTag(app.update)}.` }
        : { text: "Started with npx: a new version shows here when it's out." };
    }
    const version = releaseName(update.downloadedVersion ?? update.availableVersion ?? "");
    switch (update.status) {
      case "checking":
        return { text: "Looking for updates…" };
      case "available":
        return update.downloadUrl ? { text: `Linker-Edit ${version} is out.` } : { text: `Downloading Linker-Edit ${version}…` };
      case "downloading":
        return { text: `Downloading Linker-Edit ${version}${update.percent !== null ? ` · ${update.percent}%` : "…"}` };
      case "downloaded":
        return update.waiting
          ? { text: `Linker-Edit restarts into ${version} once Resolve is free.` }
          : { text: `Linker-Edit ${version} is ready. It installs when you restart or quit.` };
      case "error":
        return { text: update.error ?? "Couldn't look for updates.", tone: "error" };
      default:
        return {
          text: update.checkedAt
            ? `Up to date. Last checked ${new Date(update.checkedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.`
            : "Looks for updates a few seconds after starting, then every hour.",
        };
    }
  });

  const transcription = $derived.by((): { text: string; percent?: number | null; action?: "setup" | "cancel" | "ready"; actionLabel?: string } => {
    const state = app.transcription;
    switch (state.state) {
      case "preparing":
        return { text: state.step, percent: state.percent, action: "cancel" };
      case "transcribing":
        return {
          text: `Transcribing ${state.file}${state.total > 1 ? ` (${state.done + 1} of ${state.total})` : ""}`,
          action: "ready",
        };
      case "idle":
        if (state.ready) return { text: "Installed. Transcripts are made on this computer; nothing is uploaded.", action: "ready" };
        if (state.ready === false) {
          return {
            text: "Not downloaded yet. It downloads by itself when Linker-Edit starts: up to 1.6 GB, only once.",
            action: "setup",
            actionLabel: "Download now",
          };
        }
        return { text: "Downloads with the first transcription." };
    }
  });

  const folders = $derived(
    app.setup
      ? [
          { label: "Projects", path: app.setup.folders.projects },
          { label: "Preview renders", path: app.setup.folders.previews },
          { label: "Transcripts", path: app.setup.folders.transcripts },
          { label: "Speech engine", path: app.setup.folders.tools },
          { label: "Config file", path: app.setup.configFile },
        ]
      : [],
  );

  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50";
  const primaryButton = "h-8 rounded-md bg-primary px-3 text-xs whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90";
</script>

{#snippet path(text: string)}
  <span class="mt-1 flex min-w-0 items-center gap-1.5">
    <code class="min-w-0 truncate font-mono text-2xs text-muted-foreground" title={text}>{text}</code>
    <button
      type="button"
      class="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      aria-label="Copy path"
      title="Copy path"
      onclick={() => copy(text)}
    >
      {#if copied === text}<Check class="size-3" />{:else}<Copy class="size-3" />{/if}
    </button>
  </span>
{/snippet}

<dialog
  bind:this={dialog}
  class="settings-modal fixed inset-0 m-0 size-full max-h-none max-w-none items-center justify-center bg-transparent p-0 text-foreground outline-none open:flex sm:p-6 lg:p-10"
  aria-label="Settings"
  tabindex="-1"
  oncancel={(event) => {
    event.preventDefault();
    onClose();
  }}
  onpointerdown={(event) => (pressedBackdrop = event.target === dialog)}
  onclick={(event) => pressedBackdrop && event.target === dialog && onClose()}
>
  <div class="flex size-full max-h-[60rem] max-w-[80rem] overflow-hidden bg-background sm:rounded-2xl sm:border sm:shadow-2xl">
    <nav class="flex w-14 shrink-0 flex-col overflow-y-auto border-r bg-sidebar md:w-60" aria-label="Settings">
      {#if machines.length > 1}
        <!-- Like T3 Code's environments: each machine has its own settings. -->
        <ul class="flex flex-col gap-1 border-b p-2 pt-3" aria-label="Computers">
          {#each machines as entry (entry.id)}
            <li>
              <button
                type="button"
                class="flex h-8 w-full items-center justify-center gap-2.5 rounded-lg text-left text-sm whitespace-nowrap transition-colors disabled:opacity-50 md:justify-start md:px-2.5 {entry.id ===
                machineId
                  ? 'bg-sidebar-row-active font-medium text-foreground shadow-[0_0_0_1px_var(--border)]'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground disabled:hover:bg-transparent'}"
                aria-label={entry.status === "connected" ? entry.name : `${entry.name}, ${entry.status}`}
                aria-current={entry.id === machineId ? "true" : undefined}
                disabled={entry.status !== "connected"}
                title={entry.status === "connected" ? `Settings of Linker-Edit on ${entry.name}` : `${entry.name} is ${entry.status}`}
                onclick={() => onMachine(entry.id)}
              >
                <Monitor class="size-4 shrink-0" />
                <span class="hidden min-w-0 flex-1 truncate md:inline">{entry.name}</span>
                {#if entry.status !== "connected"}
                  <span class="hidden shrink-0 text-2xs md:inline">{entry.status}</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      <ul class="flex flex-col gap-1 p-2 pt-3">
        {#each sections as entry (entry.id)}
          {@const Icon = ICONS[entry.id]}
          <li>
            <button
              type="button"
              class="flex h-8 w-full items-center justify-center gap-2.5 rounded-lg text-left text-sm whitespace-nowrap transition-colors md:justify-start md:px-2.5 {entry.id === current
                ? 'bg-sidebar-row-active font-medium text-foreground shadow-[0_0_0_1px_var(--border)]'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
              aria-label={entry.label}
              title={entry.label}
              aria-current={entry.id === current ? "page" : undefined}
              onclick={() => onSection(entry.id)}
            >
              <Icon class="size-4 shrink-0" />
              <span class="hidden md:inline">{entry.label}</span>
            </button>
          </li>
        {/each}
        {#if onLibrary}
          <li class="mt-2 border-t pt-2">
            <button
              type="button"
              class="flex h-8 w-full items-center justify-center gap-2.5 rounded-lg text-left text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:justify-start md:px-2.5"
              aria-label="Library"
              title="Library"
              onclick={onLibrary}
            >
              <Library class="size-4 shrink-0" />
              <span class="hidden md:inline">Library</span>
            </button>
          </li>
        {/if}
        {#if onSignOut}
          <li class="mt-2 border-t pt-2">
            <button
              type="button"
              class="flex h-8 w-full items-center justify-center gap-2.5 rounded-lg text-left text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:justify-start md:px-2.5"
              aria-label="Sign out"
              title="Signs this browser out of Linker; your computers keep running"
              onclick={onSignOut}
            >
              <LogOut class="size-4 shrink-0" />
              <span class="hidden md:inline">Sign out</span>
            </button>
          </li>
        {/if}
      </ul>
      <p class="mt-auto hidden px-4 py-3 text-2xs text-muted-foreground md:block">
        Settings of Linker-Edit on <span class="text-foreground">{app.computer}</span>
      </p>
    </nav>

    <main class="flex min-h-0 min-w-0 flex-1 flex-col">
      <header class="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-5 md:pl-8">
        <h1 class="min-w-0 truncate text-sm font-medium">
          {title}
          {#if machines.length > 1}<span class="font-normal text-muted-foreground md:hidden"> · {app.computer}</span>{/if}
        </h1>
        <button
          type="button"
          class="ml-auto flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label="Close"
          title="Close (Esc)"
          onclick={onClose}
        >
          <X class="size-4" />
        </button>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-6 md:px-8 md:py-8">
          {#if current === "general"}
            <SettingsGroup
              title="This computer"
              description="What {app.computer} is for. Each role turns its part of Linker-Edit on here, and one always stays on."
            >
              {#if app.roles}
                {@const on = app.roles}
                <div class="grid divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                  {#each COMPUTER_ROLES as role (role)}
                    {@const { label, description, Icon } = ROLES[role]}
                    {@const checked = on.includes(role)}
                    <label class="flex cursor-pointer flex-col gap-3 p-4 has-disabled:cursor-default">
                      <span class="flex items-center justify-between gap-3">
                        <Icon class="size-4 {checked ? 'text-primary' : 'text-muted-foreground'}" />
                        <Switch
                          {label}
                          {checked}
                          disabled={checked && on.length === 1}
                          onChange={(next) => send({ type: "set_roles", roles: next ? [...on, role] : on.filter((entry) => entry !== role) })}
                        />
                      </span>
                      <span>
                        <span class="block text-sm">{label}</span>
                        <span class="mt-0.5 block text-xs text-muted-foreground">{description}</span>
                      </span>
                    </label>
                  {/each}
                </div>
              {:else}
                <SettingsRow label="Update Linker-Edit on {app.computer}" description="Its version can't say what the computer is for yet." />
              {/if}
            </SettingsGroup>

            <SettingsGroup title="Appearance">
              <SettingsRow label="Mode" description="Kept per window, so each of your computers can have its own.">
                <Segmented
                  label="Mode"
                  options={[
                    { value: "system", label: "System" },
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                  ]}
                  value={theme}
                  onChange={pickTheme}
                />
              </SettingsRow>
              <SettingsRow label="Theme" description="T3 Code's color themes. Each has a light and a dark side, and the mode picks one. Kept per window too.">
                {#snippet detail()}
                  <div class="mt-3"><ThemePicker value={colorTheme} onChange={pickColorTheme} /></div>
                {/snippet}
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title="Sidebar">
              <SettingsRow
                label="Group threads into project folders"
                description="A folder per project instead of one list of every project's threads. Pinned threads stay on top, Snoozed and Settled below the folders, and running threads stay in their folder. Kept per window."
              >
                <Switch label="Group threads into project folders" checked={sidebarPrefs.folders} onChange={(folders) => sidebarPrefs.setFolders(folders)} />
              </SettingsRow>
              <!-- Older Linker-Edits don't settle threads by themselves. -->
              {#if app.autoSettleAfterDays !== undefined}
                <SettingsRow
                  label="Settle quiet threads"
                  description="Threads with no activity for this long move to Settled by themselves. Writing in one brings it back. Each computer has its own."
                >
                  <Switch
                    label="Settle quiet threads"
                    checked={app.autoSettleAfterDays !== null}
                    onChange={(on) => send({ type: "set_auto_settle", days: on ? AUTO_SETTLE_DAYS.default : null })}
                  />
                </SettingsRow>
                {#if app.autoSettleAfterDays !== null}
                  <SettingsRow label="Days without activity" description="From {AUTO_SETTLE_DAYS.min} to {AUTO_SETTLE_DAYS.max}.">
                    <input
                      type="number"
                      min={AUTO_SETTLE_DAYS.min}
                      max={AUTO_SETTLE_DAYS.max}
                      value={app.autoSettleAfterDays}
                      aria-label="Days without activity before a thread settles"
                      class="h-8 w-20 rounded-md border bg-transparent px-2.5 text-sm tabular-nums outline-none focus:border-primary"
                      onchange={(event) => {
                        const days = Number(event.currentTarget.value);
                        if (Number.isInteger(days) && days >= AUTO_SETTLE_DAYS.min && days <= AUTO_SETTLE_DAYS.max) send({ type: "set_auto_settle", days });
                        else event.currentTarget.value = String(app.autoSettleAfterDays);
                      }}
                    />
                  </SettingsRow>
                {/if}
              {/if}
            </SettingsGroup>

            <!-- Older Linker-Edits neither queue nor steer: they drop a message sent while the agent works. -->
            {#if app.followUp}
              <SettingsGroup title="Chat">
                <SettingsRow
                  label="Follow-up behavior"
                  description="Queue follow-ups while the agent runs or steer the current run. Press {MODIFIER} + Shift + Enter to do the opposite for one message."
                  onReset={app.followUp === "steer" ? undefined : () => send({ type: "set_follow_up", followUp: "steer" })}
                >
                  <Segmented
                    label="Follow-up behavior"
                    options={[
                      { value: "queue", label: "Queue" },
                      { value: "steer", label: "Steer" },
                    ]}
                    value={app.followUp}
                    onChange={(followUp) => send({ type: "set_follow_up", followUp })}
                  />
                </SettingsRow>
              </SettingsGroup>
            {/if}
          {:else if current === "agents"}
            {#if app.agents}
              <AgentsSettings agents={app.agents} computer={onThisComputer ? null : app.computer} {send} />
            {:else}
              <SettingsGroup title="Agents">
                <SettingsRow label="Update Linker-Edit on {app.computer}" description="Its version can't show its agents yet." />
              </SettingsGroup>
            {/if}

            <SettingsGroup title="New threads">
              <SettingsRow label="Start with" description="You can switch agent and model in any thread, even mid-chat.">
                <!-- A select, not segments like Approvals: each option names a model and effort too. -->
                <select
                  class="h-8 max-w-64 rounded-md border bg-transparent px-2.5 text-sm outline-none focus:border-primary"
                  aria-label="New threads start with"
                  value={app.defaultProvider}
                  onchange={(event) => send({ type: "set_default_provider", provider: event.currentTarget.value as Provider })}
                >
                  {#each startWithOptions as option (option.value)}
                    <option value={option.value} disabled={option.disabled}>{option.label}</option>
                  {/each}
                </select>
              </SettingsRow>
              <SettingsRow
                label="Approvals"
                description={app.approvalMode === "auto"
                  ? "Full access: changes run without asking, but deletions wait for your OK. The project is backed up first."
                  : "Supervised: you Allow or Deny each change to Resolve, and Codex stays in the project's folder."}
              >
                <Segmented
                  label="Approvals"
                  options={[
                    { value: "auto", label: "Full access" },
                    { value: "ask", label: "Supervised" },
                  ]}
                  value={app.approvalMode}
                  onChange={(mode) => send({ type: "set_approval_mode", mode })}
                />
              </SettingsRow>
            </SettingsGroup>
          {:else if current === "skills"}
            <SettingsGroup title="Your own skills" description="For every project, with or without a brand. A brand, sub-brand or series has skills of its own on the Brands page.">
              {#if app.ownSkills}
                <SkillsList
                  skills={app.ownSkills}
                  shared={app.skills ?? []}
                  about="How one kind of work is done, such as color grading. The agent sees the list and reads a skill only when the work needs it."
                  sync={app.ownSkillsSync}
                  onImport={(from) => importSkills(null, from)}
                  onRemove={(name) => send({ type: "remove_skill", id: null, name })}
                />
              {:else}
                <SettingsRow label="Update Linker-Edit on {app.computer}" description="Its version can't import skills yet." />
              {/if}
            </SettingsGroup>
          {:else if current === "resolve"}
            <SettingsGroup title="Status">
              <SettingsRow label={status.title}>
                {#snippet detail()}
                  <p class="mt-0.5 flex items-start gap-2 text-xs text-muted-foreground">
                    <span class="mt-1 size-2 shrink-0 rounded-full {status.tone}"></span>
                    <span>{status.detail || "Checked every 15 seconds while Linker-Edit is idle."}</span>
                  </p>
                {/snippet}
                <button type="button" class="{button} flex items-center gap-1.5" onclick={() => send({ type: "refresh_resolve" })}>
                  <RefreshCw class="size-3.5" />
                  Refresh
                </button>
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={app.computer} description="DaVinci Resolve Studio 21.1.2 or newer, with External scripting set to Local.">
              <SettingsRow
                label="{app.computer} is a video editor"
                description="So Resolve is set up here, and the speech engine too. What the computer is for is in General."
              >
                <button type="button" class={button} onclick={() => onSection("general")}>Change</button>
              </SettingsRow>
              {#if app.setup}
                <SettingsRow
                  label="Resolve's MCP server"
                  description={app.setup.resolveMcp
                    ? "How Linker-Edit drives Resolve. It comes with Resolve Studio."
                    : "Not found. Install Resolve Studio, or set resolveMcp in the config file to where it is, then restart Linker-Edit."}
                >
                  {#snippet detail()}
                    {#if app.setup?.resolveMcp}{@render path(app.setup.resolveMcp)}{/if}
                  {/snippet}
                </SettingsRow>
              {/if}
            </SettingsGroup>
          {:else if current === "figma"}
            {#if app.figma}
              <SettingsGroup title="Status">
                <SettingsRow
                  label={app.figma.state === "connected" ? `Running in ${app.figma.files.length === 1 ? "1 file" : `${app.figma.files.length} files`}` : "Plugin not running"}
                  description={app.figma.state === "connected"
                    ? "Graphic design projects work in these files now."
                    : `Open a design file in Figma desktop on ${app.computer}, then run Plugins › Development › Linker-Edit in it.`}
                >
                  {#snippet detail()}
                    {#if app.figma?.state === "connected"}
                      <ul class="mt-2 flex flex-col gap-1">
                        {#each app.figma.files as file (file.file)}
                          <li class="flex items-center gap-2 text-xs">
                            <span class="size-2 shrink-0 rounded-full bg-success"></span>
                            <span class="min-w-0 truncate">{file.name}</span>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  {/snippet}
                </SettingsRow>
              </SettingsGroup>

              <SettingsGroup
                title="Linker-Edit's Figma plugin"
                description="Graphic design projects change a Figma file through this plugin, in your own Figma: no MCP quota, and the whole file. Import it once in Figma desktop on {app.computer}."
              >
                <SettingsRow label="1. Import it" description="In Figma desktop, open any design file, then Plugins › Development › Import plugin from manifest…, and pick manifest.json in this folder.">
                  {#snippet detail()}{@render path(app.figma!.folder)}{/snippet}
                </SettingsRow>
                <SettingsRow
                  label="2. Run it in the project's file"
                  description="Plugins › Development › Linker-Edit. It stays on in that file while it's open, and connects again when Linker-Edit restarts."
                />
                <SettingsRow
                  label="3. Work"
                  description="A graphic design project works in the first file you run the plugin in, or the one you pick in its settings. Linker-Edit writes this folder again when it starts, so a new release needs no new import."
                />
              </SettingsGroup>
            {:else}
              <SettingsGroup title="Figma">
                <SettingsRow label="Not in this version" description="Update Linker-Edit on {app.computer} to make graphic designs in Figma." />
              </SettingsGroup>
            {/if}
          {:else if current === "transcription"}
            <SettingsGroup
              title="Speech engine"
              description="whisper.cpp with the large-v3-turbo model: most languages, with a time for every word, on this computer's GPU when it has one."
            >
              <SettingsRow label={transcription.action === "ready" ? "Ready" : "whisper.cpp"} description={transcription.text}>
                {#snippet detail()}
                  {#if transcription.percent !== undefined}
                    <div class="mt-2 h-1 overflow-hidden rounded-full bg-border">
                      <div
                        class="h-full rounded-full bg-primary transition-[width] {transcription.percent === null ? 'w-1/3 animate-pulse' : ''}"
                        style:width={transcription.percent === null ? undefined : `${transcription.percent}%`}
                      ></div>
                    </div>
                    {#if transcription.percent !== null}
                      <p class="mt-1 text-2xs text-muted-foreground">{transcription.percent}%</p>
                    {/if}
                  {/if}
                {/snippet}
                {#if transcription.action === "setup"}
                  <button type="button" class={primaryButton} onclick={() => send({ type: "transcription_setup" })}>
                    {transcription.actionLabel}
                  </button>
                {:else if transcription.action === "cancel"}
                  <button type="button" class={button} onclick={() => send({ type: "transcription_cancel" })}>Cancel</button>
                {:else if transcription.action === "ready"}
                  <span class="flex items-center gap-1.5 text-xs text-success"><Check class="size-3.5" />Installed</span>
                {/if}
              </SettingsRow>
            </SettingsGroup>
            {#if app.setup}
              <SettingsGroup title="Where it's kept">
                <SettingsRow label="Transcripts" description="One text file and one JSON file with word times per clip, kept until the clip changes.">
                  {#snippet detail()}{@render path(app.setup!.folders.transcripts)}{/snippet}
                </SettingsRow>
                <SettingsRow label="Speech engine and model">
                  {#snippet detail()}{@render path(app.setup!.folders.tools)}{/snippet}
                </SettingsRow>
              </SettingsGroup>
            {/if}
          {:else if current === "remote"}
            <LinkerConnectSettings
              connect={app.connect}
              computer={app.computer}
              onRefresh={() => send({ type: "refresh_connect" })}
              onSetEnabled={(enabled) => send({ type: "set_connect", enabled })}
              onSetTunnel={(tunnel) => send({ type: "set_connect_tunnel", tunnel })}
              onUnlink={(computerId) => send({ type: "connect_unlink", computerId })}
              onSignOutDevice={(deviceId) => send({ type: "connect_sign_out_device", deviceId })}
              onSignIn={() => onSection("account")}
            />
            <section class="flex flex-col gap-2">
              <h2 class="px-1 text-sm font-medium">Tailscale</h2>
              <p class="px-1 text-xs text-muted-foreground">
                Or let your other computers use this one over
                <a class="text-primary underline underline-offset-2" href="https://tailscale.com" target="_blank" rel="noreferrer">Tailscale</a>.
                Resolve and the agents keep running here; only devices logged in to your Tailscale account get in.
              </p>
              <div class="rounded-xl border bg-card p-4">
                <RemoteAccessSettings
                  remote={app.remote}
                  onRefresh={() => send({ type: "refresh_remote_access" })}
                  onSetEnabled={(enabled) => send({ type: "set_remote_access", enabled })}
                />
              </div>
            </section>
          {:else if current === "storage"}
            <ComputersStorageSettings />
          {:else if current === "account"}
            <SettingsGroup title="Linker" description="Optional. Brings your Linker account, and later its projects, to Linker-Edit. Nothing else needs it.">
              {#if app.linker.state === "signed_in"}
                {@const linker = app.linker}
                <div class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                  <div class="flex min-w-0 flex-1 items-center gap-3">
                    {#if linker.picture}
                      <img src={linker.picture} alt="" referrerpolicy="no-referrer" class="size-9 shrink-0 rounded-full object-cover" />
                    {:else}
                      <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                        {linker.name.slice(0, 1).toUpperCase()}
                      </span>
                    {/if}
                    <div class="min-w-0">
                      <p class="truncate text-sm font-medium">{linker.name}</p>
                      <p class="truncate text-xs text-muted-foreground">
                        {linker.plan ? `Linker ${linker.plan}` : "Linker"}{linker.email ? ` · ${linker.email}` : ""}
                      </p>
                    </div>
                  </div>
                  <div class="flex shrink-0 gap-2">
                    <a class="{button} flex items-center gap-1.5" href={linker.appUrl} target="_blank" rel="noreferrer">
                      <ExternalLink class="size-3.5" />
                      Open Linker
                    </a>
                    <button type="button" class="{button} flex items-center gap-1.5 text-destructive" onclick={() => send({ type: "linker_sign_out" })}>
                      <LogOut class="size-3.5" />
                      Sign out
                    </button>
                  </div>
                </div>
              {:else if app.linker.state === "signing_in"}
                <SettingsRow label="Finish signing in in your browser" description="Linker-Edit is waiting for Linker to send you back.">
                  <a class={button + " flex items-center"} href={SIGN_IN} target="_blank" rel="noreferrer">Open it again</a>
                  <button type="button" class={button} onclick={() => send({ type: "linker_cancel_sign_in" })}>Cancel</button>
                </SettingsRow>
              {:else}
                <SettingsRow
                  label="Not signed in"
                  description={onThisComputer ? "Signing in opens Linker in your browser." : `Sign in on ${app.computer} itself: Linker sends your browser back to it.`}
                >
                  {#snippet detail()}
                    {#if app.linker.state === "signed_out" && app.linker.problem}
                      <p class="mt-1 text-xs text-destructive">{app.linker.problem}</p>
                    {/if}
                  {/snippet}
                  {#if onThisComputer}
                    <a class="{primaryButton} flex items-center gap-1.5" href={SIGN_IN} target="_blank" rel="noreferrer">
                      <LogIn class="size-3.5" />
                      Sign in with Linker
                    </a>
                  {/if}
                </SettingsRow>
              {/if}
            </SettingsGroup>

            {#if app.googleDrive}
              {@const drive = app.googleDrive}
              <SettingsGroup title="Google Drive" description="Where Linker-Edit will keep your projects for all your computers. It sees only the files it makes and the ones you pick.">
                {#if drive.state === "not_set_up"}
                  <SettingsRow label="Not set up in this build" description="This Linker-Edit has no Google sign-in yet, so it can't use Google Drive." />
                {:else if drive.state === "signed_in"}
                  <SettingsRow label={drive.email} description={drive.name ? `Signed in as ${drive.name}.` : "Signed in."}>
                    <button type="button" class="{button} flex items-center gap-1.5 text-destructive" onclick={() => send({ type: "google_sign_out" })}>
                      <LogOut class="size-3.5" />
                      Sign out
                    </button>
                  </SettingsRow>
                {:else if drive.state === "signing_in"}
                  <SettingsRow label="Finish signing in in your browser" description="Linker-Edit is waiting for Google to send you back.">
                    <a class={button + " flex items-center"} href={GOOGLE_SIGN_IN} target="_blank" rel="noreferrer">Open it again</a>
                    <button type="button" class={button} onclick={() => send({ type: "google_cancel_sign_in" })}>Cancel</button>
                  </SettingsRow>
                {:else}
                  <SettingsRow
                    label="Not signed in"
                    description={onThisComputer ? "Signing in opens Google in your browser." : `Sign in on ${app.computer} itself: Google sends your browser back to it.`}
                  >
                    {#snippet detail()}
                      {#if drive.problem}
                        <p class="mt-1 text-xs text-destructive">{drive.problem}</p>
                      {/if}
                    {/snippet}
                    {#if onThisComputer}
                      <a class="{primaryButton} flex items-center gap-1.5" href={GOOGLE_SIGN_IN} target="_blank" rel="noreferrer">
                        <LogIn class="size-3.5" />
                        Sign in
                      </a>
                    {/if}
                  </SettingsRow>
                {/if}
              </SettingsGroup>
            {/if}
          {:else if current === "about"}
            <SettingsGroup title="Linker-Edit">
              <SettingsRow label={channelOf(app.version) === "nightly" ? releaseName(app.version) : `Version ${releaseName(app.version)}`}>
                {#snippet detail()}
                  <p class="mt-0.5 text-xs {updateLine.tone === 'error' ? 'text-destructive' : 'text-muted-foreground'}">{updateLine.text}</p>
                  {#if app.appUpdate?.status === "downloading" && app.appUpdate.percent !== null}
                    <div class="mt-2 h-1 overflow-hidden rounded-full bg-border">
                      <div class="h-full rounded-full bg-primary transition-[width]" style:width="{app.appUpdate.percent}%"></div>
                    </div>
                  {/if}
                  {#if app.appUpdate?.notes.length && (app.appUpdate.status === "downloaded" || app.appUpdate.status === "available")}
                    <ul class="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                      {#each app.appUpdate.notes as note, index (index)}
                        <li>{note}</li>
                      {/each}
                    </ul>
                  {/if}
                {/snippet}
                {#if app.appUpdate?.status === "downloaded" && !app.appUpdate.waiting}
                  <button type="button" class={primaryButton} onclick={() => send({ type: "install_app_update" })}>
                    {onThisComputer ? "Restart to update" : `Restart ${app.computer} to update`}
                  </button>
                {:else if app.appUpdate?.status === "downloaded"}
                  <button type="button" class={button} onclick={() => send({ type: "cancel_app_update" })}>Not now</button>
                {:else if app.appUpdate?.status === "available" && app.appUpdate.downloadUrl}
                  <a class="{primaryButton} flex items-center" href={app.appUpdate.downloadUrl} target="_blank" rel="noreferrer">Download it</a>
                {:else if app.appUpdate}
                  <button
                    type="button"
                    class={button}
                    disabled={app.appUpdate.status === "checking" || app.appUpdate.status === "downloading"}
                    onclick={() => send({ type: "check_app_update" })}
                  >
                    Check for updates
                  </button>
                {/if}
              </SettingsRow>
              {#if app.appUpdate}
                <SettingsRow label="Update channel" description="Stable gets numbered releases. Nightly gets each night's build first: newer features, and more likely to break.">
                  <Segmented
                    label="Update channel"
                    options={([
                      { value: "stable", label: "Stable" },
                      { value: "nightly", label: "Nightly" },
                    ] as const).map((option) => ({ ...option, disabled: app.appUpdate?.status === "checking" || app.appUpdate?.status === "downloading" }))}
                    value={app.appUpdate.channel}
                    onChange={(channel) => send({ type: "set_app_update_channel", channel })}
                  />
                </SettingsRow>
              {/if}
              <SettingsRow label="Releases" description="What changed in each version, and the installers for your other computers.">
                <a class="{button} flex items-center gap-1.5" href={releasesUrl(app.version)} target="_blank" rel="noreferrer">
                  <ExternalLink class="size-3.5" />
                  Open
                </a>
              </SettingsRow>
            </SettingsGroup>

            {#if folders.length}
              <SettingsGroup
                title="Files on {app.computer}"
                description="To keep them somewhere else, set them in the config file (see linker-edit.config.example.json), then restart Linker-Edit."
              >
                {#each folders as folder (folder.label)}
                  <SettingsRow label={folder.label}>
                    {#snippet detail()}{@render path(folder.path)}{/snippet}
                  </SettingsRow>
                {/each}
              </SettingsGroup>
            {/if}
          {/if}
        </div>
      </div>
    </main>
  </div>
</dialog>
