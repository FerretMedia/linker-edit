<script lang="ts">
  // The sidebar's foot: Linker-Edit's own parts, in T3 Code's SidebarFooter spacing (MIT, see NOTICE).
  import AudioLines from "@lucide/svelte/icons/audio-lines";
  import Layers from "@lucide/svelte/icons/layers";
  import ChartNoAxesColumn from "@lucide/svelte/icons/chart-no-axes-column";
  import LogOut from "@lucide/svelte/icons/log-out";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Settings from "@lucide/svelte/icons/settings";
  import { PROJECT_KINDS } from "#shared/project-kind.ts";
  import type { AppMeta, ClientMessage } from "#shared/protocol.ts";
  import { useHost } from "#lib/hostContext.ts";
  import { rolesOf } from "#lib/roles.ts";
  import { figmaStatusLine, gimpStatusLine, resolveStatusLine, type SettingsSection } from "#lib/settings.ts";
  import AppUpdateCard from "../AppUpdateCard.svelte";
  import LinkerAccountRow from "../LinkerAccount.svelte";

  let {
    app,
    machine,
    asked,
    send,
    onSettings,
    onBrands,
    onUsage,
    onSignOut,
    onCheckAppUpdate,
  }: {
    /** The open machine's; null while none is connected. */
    app: AppMeta | null;
    /** The open machine's name, when there's more than one. */
    machine: string | null;
    /** The user just asked to check for updates, so the card also says when there's nothing new. */
    asked: boolean;
    /** To the open machine. */
    send: (message: ClientMessage) => void;
    /** Opens Settings, at a section when given. */
    onSettings: (section?: SettingsSection) => void;
    onBrands: () => void;
    /** Opens the usage page, as T3 Code's sidebar does. */
    onUsage: () => void;
    /** On a web address: signs this browser out of Linker. */
    onSignOut: (() => void) | null;
    onCheckAppUpdate: () => void;
  } = $props();
  const host = useHost();

  const remotePage = $derived(!host().local);
  const status = $derived(app ? resolveStatusLine(app.resolve) : null);
  const openProject = $derived(app?.projects.find((project) => project.id === app.projectId));
  const worksIn = $derived(openProject ? PROJECT_KINDS[openProject.kind].worksIn : null);
  const gimpLine = $derived(app?.gimp && worksIn === "gimp" ? gimpStatusLine(app.gimp) : null);
  const figmaLine = $derived(app?.figma && openProject && worksIn === "figma" ? figmaStatusLine(app.figma, openProject.figma ?? null) : null);
  // Resolve and its speech engine are for a computer that edits video; there's nothing of theirs to show on another.
  const video = $derived(!!app && rolesOf(app).includes("video"));
  // States the user has to act on; Settings, Resolve, explains them in full.
  const resolveNeedsYou = $derived(app?.resolve.state === "setup_needed" || app?.resolve.state === "blocked" || app?.resolve.state === "unreachable");

  const transcribing = $derived.by(() => {
    if (!app) return null;
    const transcription = app.transcription;
    switch (transcription.state) {
      case "idle":
        if (!video) return null;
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
</script>

<div class="flex flex-col gap-1 px-(--sidebar-content-inset) pt-1 pb-(--sidebar-content-inset)">
  {#if transcribing}
    <div class="flex items-start gap-2.5 px-2.5 py-2" title={transcribing.detail}>
      <AudioLines class="mt-0.5 size-3.5 shrink-0 text-primary" />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-xs font-medium">{transcribing.title}</span>
        <span class="mt-0.5 block truncate text-2xs text-muted-foreground">{transcribing.detail}</span>
      </span>
      {#if transcribing.action}
        <button
          type="button"
          class="shrink-0 text-2xs text-primary hover:underline"
          onclick={() => send({ type: transcribing.action === "setup" ? "transcription_setup" : "transcription_cancel" })}
        >
          {transcribing.action === "setup" ? "Set up" : "Cancel"}
        </button>
      {/if}
    </div>
  {/if}

  {#if app?.appUpdate}
    <div class="-mx-2">
      <AppUpdateCard
        update={app.appUpdate}
        computer={app.computer}
        {remotePage}
        {asked}
        onInstall={() => send({ type: "install_app_update" })}
        onCancel={() => send({ type: "cancel_app_update" })}
        onCheck={onCheckAppUpdate}
      />
    </div>
  {:else if app?.update}
    <div class="rounded-lg px-2.5 py-2 shadow-[0_0_0_1px_var(--border)]">
      <span class="block text-xs font-medium">Linker-Edit {app.update} is out</span>
      <span class="mt-0.5 block text-2xs text-muted-foreground">
        Stop this one, then run <code class="font-mono">npx linker-edit@latest</code>.
      </span>
    </div>
  {/if}

  {#if app}
    <div class="-mx-2">
      <LinkerAccountRow
        linker={app.linker}
        computer={app.computer}
        onCancel={() => send({ type: "linker_cancel_sign_in" })}
        onSignOut={() => send({ type: "linker_sign_out" })}
      />
    </div>
  {/if}

  {#snippet note(line: ReturnType<typeof resolveStatusLine>, program: string, refresh: () => void, action = "Click to refresh", Icon = RefreshCw)}
    <button
      type="button"
      class="group block w-full cursor-pointer rounded-(--control-radius) px-2 py-1.5 text-left hover:bg-sidebar-row-hover"
      onclick={refresh}
      title={[machine && `${program} on ${machine}`, line.title, line.detail, action].filter(Boolean).join("\n")}
    >
      {#if machine}
        <span class="block truncate ps-4 text-2xs text-muted-foreground">{machine}</span>
      {/if}
      <span class="flex items-center gap-2">
        <span class="size-2 shrink-0 rounded-full {line.tone}"></span>
        <span class="min-w-0 flex-1 truncate text-xs font-medium">{line.title}</span>
        <Icon class="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
      </span>
      {#if line.detail}
        <span class="mt-0.5 line-clamp-3 ps-4 text-2xs text-muted-foreground">{line.detail}</span>
      {/if}
    </button>
  {/snippet}

  {#if app?.gimp && gimpLine}
    <div>
      {@render note(gimpLine, "GIMP", () => send({ type: "refresh_gimp" }))}
      {#if app.gimp.state === "not_installed"}
        <div class="mb-1 flex flex-wrap gap-x-3 ps-6 text-2xs">
          <a class="text-primary hover:underline" href={app.gimp.download} target="_blank" rel="noreferrer">Get GIMP at gimp.org</a>
        </div>
      {/if}
    </div>
  {:else if figmaLine}
    {@render note(figmaLine, "Figma", () => onSettings("figma"), "Click for the plugin's setup", Settings)}
  {:else if app && status && video}
    <div>
      {@render note(status, "Resolve", () => send({ type: "refresh_resolve" }))}
      {#if resolveNeedsYou}
        <div class="mb-1 flex flex-wrap gap-x-3 ps-6 text-2xs">
          <button type="button" class="cursor-pointer text-primary hover:underline" onclick={() => onSettings("resolve")}>Details</button>
          {#if app.resolve.state === "setup_needed"}
            <button
              type="button"
              class="cursor-pointer text-left text-primary hover:underline"
              onclick={() => onSettings("general")}
            >
              No Resolve on {machine ?? "this computer"}?
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  <div class="flex items-start gap-1">
    <button
      type="button"
      class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground/80 outline-hidden ring-ring hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground"
      aria-label="Settings"
      title="Settings (Ctrl+,)"
      onclick={() => onSettings()}
    >
      <Settings />
    </button>
    <button
      type="button"
      class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground/80 outline-hidden ring-ring hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground"
      aria-label="Brands"
      title="Brands"
      onclick={onBrands}
    >
      <Layers />
    </button>
    <button
      type="button"
      class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground/80 outline-hidden ring-ring hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground"
      aria-label="Usage"
      title="Usage (Ctrl+U)"
      onclick={onUsage}
    >
      <ChartNoAxesColumn />
    </button>
    {#if onSignOut}
      <button
        type="button"
        class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground/80 outline-hidden ring-ring hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset [&>svg]:size-4 [&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground"
        aria-label="Sign out"
        title="Sign out of Linker in this browser"
        onclick={onSignOut}
      >
        <LogOut />
      </button>
    {/if}
  </div>
</div>
