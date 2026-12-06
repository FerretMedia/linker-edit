<script lang="ts">
  // T3 Code's update button at the right of the sidebar's foot (MIT, see NOTICE). Its states are in updateButton.ts.
  import Check from "@lucide/svelte/icons/check";
  import Download from "@lucide/svelte/icons/download";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import { MediaQuery } from "svelte/reactivity";
  import type { AppUpdate, ClientMessage } from "#shared/protocol.ts";
  import {
    DOWNLOAD_PROGRESS_CIRCUMFERENCE,
    DOWNLOAD_PROGRESS_RADIUS,
    describeUpdateButton,
    downloadProgressOffset,
    shouldContinueCheckAnimation,
  } from "#lib/updateButton.ts";

  let {
    appUpdate,
    npmUpdate,
    computer,
    remotePage,
    send,
  }: {
    appUpdate: AppUpdate | null;
    npmUpdate: string | null;
    computer: string;
    remotePage: boolean;
    send: (message: ClientMessage) => void;
  } = $props();

  const reducedMotion = new MediaQuery("prefers-reduced-motion: reduce");
  let showManualCheckResult = $state(false);
  let latched = $state(false);
  let canHover = $state(true);
  const model = $derived(
    describeUpdateButton({
      appUpdate,
      npmUpdate,
      computer,
      remotePage,
      showManualCheckResult,
      canHover,
      isAnimationLatched: latched,
      prefersReducedMotion: reducedMotion.current,
    }),
  );

  let hovered = $state(false);
  let focused = $state(false);
  let pinned = $state(false);
  const open = $derived(!!model && (hovered || focused || pinned || model.autoOpen));
  let wrapper: HTMLDivElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    if (reducedMotion.current) latched = false;
    else if (appUpdate?.status === "checking") latched = true;
  });

  $effect(() => {
    if (!showManualCheckResult || model?.icon === "checking") return;
    const timer = setTimeout(() => (showManualCheckResult = false), 4000);
    return () => clearTimeout(timer);
  });

  function close() {
    clearTimeout(leaveTimer);
    hovered = focused = pinned = showManualCheckResult = false;
  }

  function run(kind: "check" | "install" | "cancel") {
    if (kind === "check") {
      showManualCheckResult = true;
      latched = !reducedMotion.current;
      send({ type: "check_app_update" });
    } else {
      send({ type: kind === "install" ? "install_app_update" : "cancel_app_update" });
    }
  }

  function onclick() {
    if (!model || model.disabled) return;
    const action = model.action;
    if (action.kind === "open_url") window.open(action.url, "_blank", "noreferrer");
    else if (action.kind === "popover") pinned = !pinned;
    else if (action.kind !== "none") run(action.kind);
  }

  function place(node: HTMLElement) {
    void model;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = node.offsetWidth;
    const left = rect.left + rect.width / 2 - width / 2;
    node.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
    node.style.bottom = `${innerHeight - rect.top + 8}px`;
  }

  function onWindowPointerDown(event: PointerEvent) {
    if (open && !wrapper?.contains(event.target as Node)) close();
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    if (wrapper?.contains(document.activeElement)) trigger?.focus();
    close();
  }

  const primaryButton = "h-8 rounded-md bg-primary px-3 text-xs whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90";
  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent";
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydowncapture={onWindowKeydown} onresize={close} />

{#if model}
  <div
    bind:this={wrapper}
    class="ml-auto shrink-0"
    role="presentation"
    onpointerenter={() => {
      clearTimeout(leaveTimer);
      hovered = true;
    }}
    onpointerleave={() => {
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => (hovered = false), 150);
    }}
    onfocusin={(event) => (focused = event.target !== trigger || !!trigger?.matches(":focus-visible"))}
    onfocusout={(event) => {
      if (!wrapper?.contains(event.relatedTarget as Node | null)) focused = false;
    }}
  >
    <button
      bind:this={trigger}
      type="button"
      data-testid="sidebar-update-button"
      aria-label={model.label}
      aria-disabled={model.disabled}
      aria-haspopup={model.popover ? "dialog" : undefined}
      aria-expanded={model.popover ? open : undefined}
      class={[
        "inline-flex size-8 items-center justify-center rounded-full outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        model.disabled ? "cursor-default" : "cursor-pointer",
        model.surface === "elevated"
          ? ["bg-sidebar-control-surface text-sidebar-foreground", !model.disabled && "hover:bg-sidebar-row-hover"]
          : ["text-(--sidebar-icon-color)", model.disabled ? "opacity-60" : "hover:bg-sidebar-row-hover hover:text-sidebar-foreground"],
        model.ring === "warning" && "ring-1 ring-warning/40 ring-inset",
        model.ring === "error" && "ring-1 ring-destructive/40 ring-inset",
      ]}
      onpointerdown={(event) => (canHover = event.pointerType === "mouse")}
      {onclick}
    >
      {#if model.icon === "idle" || model.icon === "checking"}
        <RefreshCw
          aria-hidden="true"
          class="size-4 {model.icon === 'checking' ? 'motion-safe:animate-spin' : ''}"
          onanimationiteration={() =>
            (latched = shouldContinueCheckAnimation({ isChecking: appUpdate?.status === "checking", prefersReducedMotion: reducedMotion.current }))}
        />
      {:else if model.icon === "available"}
        <span class="relative grid size-4 place-items-center">
          <Download class="size-4" aria-hidden="true" />
          <span aria-hidden="true" class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-current ring-2 ring-sidebar-control-surface"></span>
        </span>
      {:else if model.icon === "downloading"}
        <span class="relative grid size-8 place-items-center">
          <svg aria-hidden="true" class="absolute inset-0 size-8 -rotate-90" viewBox="0 0 32 32">
            <circle cx="16" cy="16" r={DOWNLOAD_PROGRESS_RADIUS} fill="none" stroke-width="1.5" class="stroke-current/22" />
            <circle
              cx="16"
              cy="16"
              r={DOWNLOAD_PROGRESS_RADIUS}
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-dasharray={DOWNLOAD_PROGRESS_CIRCUMFERENCE}
              stroke-dashoffset={downloadProgressOffset(model.percent)}
              class="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
            />
          </svg>
          <Download class="size-4" aria-hidden="true" />
        </span>
      {:else}
        <span class="relative grid size-4 place-items-center">
          <RotateCw aria-hidden="true" class="size-4 [&>path:first-child]:[stroke-dasharray:100] [&>path:first-child]:[stroke-dashoffset:-15]" />
          <span aria-hidden="true" class="absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full bg-foreground text-background">
            <Check class="size-2" strokeWidth={3} />
          </span>
        </span>
      {/if}
    </button>

    {#if open && model.popover}
      {@const popover = model.popover}
      <div
        role="dialog"
        aria-label={popover.title}
        class="fixed z-50 w-max max-w-[min(22rem,calc(100vw-1rem))] rounded-lg border border-border bg-popover p-3 text-foreground shadow-lg shadow-black/10"
        {@attach place}
      >
        <p class="text-sm font-medium">{popover.title}</p>
        {#if popover.subtitle}
          <p class="text-xs text-muted-foreground">{popover.subtitle}</p>
        {/if}
        {#if popover.detail}
          <p class={["mt-1.5 text-xs break-words", popover.detailTone === "error" ? "text-destructive" : "text-muted-foreground"]}>{popover.detail}</p>
        {/if}
        {#if popover.command}
          <code class="mt-1.5 block rounded-md bg-muted px-2 py-1 font-mono text-xs select-all">{popover.command}</code>
        {/if}
        {#if popover.notes.length > 0}
          <p class="mt-2.5 text-xs font-medium">What's new</p>
          <ul class="mt-1 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-4 text-xs text-muted-foreground">
            {#each popover.notes as note, index (index)}
              <li>{note}</li>
            {/each}
          </ul>
        {/if}
        {#if popover.action || popover.link}
          <div class="mt-3 flex items-center gap-3">
            {#if popover.action}
              {@const action = popover.action}
              <button type="button" class={action.kind === "cancel" ? button : primaryButton} onclick={() => {
                  trigger?.focus();
                  run(action.kind);
                }}>{action.label}</button>
            {/if}
            {#if popover.link}
              <a class="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={popover.link.href} target="_blank" rel="noreferrer">
                {popover.link.label}
                <ExternalLink class="size-3" aria-hidden="true" />
              </a>
            {/if}
          </div>
        {/if}
      </div>
    {:else if open}
      <div
        role="tooltip"
        class="pointer-events-none fixed z-50 rounded-md border border-border bg-popover px-2.5 py-1 text-xs whitespace-nowrap text-foreground shadow-md"
        {@attach place}
      >
        {model.label}
      </div>
    {/if}
  </div>
{/if}
