<script lang="ts">
  // A graphic project's panel: the agent's latest render of its newest graphic, and Open in GIMP to finish it by hand.
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Image from "@lucide/svelte/icons/image";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import X from "@lucide/svelte/icons/x";
  import type { GimpStatus, GraphicView } from "#shared/protocol.ts";
  import { useHost } from "#lib/hostContext.ts";

  let {
    graphic,
    gimp,
    computer,
    onOpen,
    onClose,
  }: {
    /** Undefined while it loads. */
    graphic: GraphicView | null | undefined;
    gimp: GimpStatus | undefined;
    /** Where GIMP opens: the server's computer. */
    computer: string;
    onOpen: (name: string) => void;
    onClose: () => void;
  } = $props();
  const host = useHost();

  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
</script>

<aside class="flex w-[24rem] shrink-0 flex-col border-l bg-sidebar">
  <header class="title-bar flex h-13 shrink-0 items-center gap-2 border-b px-4">
    <Image class="size-4 text-muted-foreground" />
    <h2 class="text-sm font-medium">Graphic</h2>
    <button
      type="button"
      class="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={onClose}
      title="Close graphic"
    >
      <X class="size-4" />
    </button>
  </header>

  <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
    {#if graphic === undefined}
      <p class="py-6 text-center text-xs text-muted-foreground">Loading the graphic…</p>
    {:else if graphic === null}
      <p class="py-6 text-center text-xs text-muted-foreground">No graphic yet. The agent makes one in graphics/ when you ask for it.</p>
    {:else}
      <div class="flex items-baseline gap-2">
        <p class="min-w-0 flex-1 truncate font-mono text-xs" title="graphics/{graphic.name}.xcf">{graphic.name}.xcf</p>
        {#if graphic.render}
          <p class="shrink-0 text-2xs text-muted-foreground">Rendered {time.format(new Date(graphic.render.renderedAt))}</p>
        {/if}
      </div>
      {#if graphic.render}
        <img
          src={host().url(graphic.render.url)}
          alt="Latest render of {graphic.name}"
          class="w-full rounded-md border bg-muted"
        />
      {:else}
        <p class="rounded-md border border-dashed px-3 py-8 text-center text-xs text-muted-foreground">No render yet. Each render the agent makes shows here.</p>
      {/if}
      {#if graphic.outdatedInGimp}
        <p class="flex gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
          <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />
          <span>
            The agent changed this graphic after you opened it in GIMP, and GIMP still shows the version from before. Saving there would undo
            the agent's change: use File › Revert in GIMP first, or open it again from here.
          </span>
        </p>
      {/if}
      <div class="flex items-center gap-3">
        <button
          type="button"
          class="flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-card px-3 text-xs transition-colors hover:bg-accent disabled:opacity-50 disabled:hover:bg-card"
          disabled={gimp?.state !== "found"}
          title="Opens {graphic.name}.xcf in GIMP on {computer}"
          onclick={() => graphic && onOpen(graphic.name)}
        >
          <ExternalLink class="size-3.5" />
          Open in GIMP
        </button>
        {#if gimp?.state === "not_installed"}
          <a class="text-xs text-primary hover:underline" href={gimp.download} target="_blank" rel="noreferrer">Get GIMP 3.2 or newer</a>
        {:else}
          <p class="text-2xs text-muted-foreground">To finish it by hand. The agent loads what you save there.</p>
        {/if}
      </div>
    {/if}
  </div>
</aside>
