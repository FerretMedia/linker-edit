<script lang="ts">
  // A graphic or graphic design project's panel: the agent's latest render of its newest graphic, and Open in GIMP or
  // Figma to finish it by hand. In a project that changes a template itself, also the template's earlier versions, to put
  // one back.
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Image from "@lucide/svelte/icons/image";
  import X from "@lucide/svelte/icons/x";
  import { figmaFileUrl } from "#shared/figma.ts";
  import type { WorksIn } from "#shared/project-kind.ts";
  import type { FigmaLink, GimpStatus, GraphicView } from "#shared/protocol.ts";
  import GimpOutdatedNote from "#lib/components/GimpOutdatedNote.svelte";
  import { useHost } from "#lib/hostContext.ts";

  let {
    graphic,
    worksIn,
    figmaFile,
    gimp,
    computer,
    onOpen,
    onRestore,
    onClose,
  }: {
    /** Undefined while it loads. */
    graphic: GraphicView | null | undefined;
    worksIn: WorksIn;
    /** A graphic design project's Figma file; null until it has one. */
    figmaFile: FigmaLink | null;
    gimp: GimpStatus | undefined;
    /** Where GIMP opens: the server's computer. */
    computer: string;
    onOpen: (name: string) => void;
    /** Puts back a copy of the template, by its file name in backups/. */
    onRestore: (backup: string) => void;
    onClose: () => void;
  } = $props();
  const host = useHost();

  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

  function putBack(backup: { name: string; savedAt: string }) {
    const when = day.format(new Date(backup.savedAt));
    if (confirm(`Put the template back as it was at ${when}? The template as it is now is kept as a copy too.`)) onRestore(backup.name);
  }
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
      <p class="py-6 text-center text-xs text-muted-foreground">
        {worksIn === "figma"
          ? "No render yet. Each graphic the agent renders in the Figma file shows here."
          : "No graphic yet. The agent makes one in graphics/ when you ask for it."}
      </p>
    {:else}
      <div class="flex items-baseline gap-2">
        {#if worksIn === "figma"}
          <p class="min-w-0 flex-1 truncate text-xs" title="renders/{graphic.name}.png">{graphic.name}</p>
        {:else}
          <p class="min-w-0 flex-1 truncate font-mono text-xs" title={graphic.template?.file ?? `graphics/${graphic.name}.xcf`}>{graphic.name}.xcf</p>
        {/if}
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
      {#if graphic.template}
        <div class="flex flex-col gap-2 rounded-lg border px-3 py-2.5">
          <p class="text-xs text-muted-foreground">
            This is the template itself: what changes here, new graphics made from it start from.
            <span class="block truncate font-mono text-2xs" title={graphic.template.file}>{graphic.template.file}</span>
          </p>
          {#if graphic.template.backups.length}
            <p class="text-xs font-medium">Earlier versions</p>
            <ul class="flex flex-col gap-1" aria-label="Earlier versions of the template">
              {#each graphic.template.backups.slice(0, 10) as backup (backup.name)}
                <li class="flex items-center gap-2">
                  <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">As it was at {day.format(new Date(backup.savedAt))}</span>
                  <button type="button" class="h-7 shrink-0 rounded-md border px-2 text-xs transition-colors hover:bg-accent" onclick={() => putBack(backup)}>
                    Put back
                  </button>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="text-2xs text-muted-foreground">Before each turn here, and before you open it in GIMP, the template is copied, so a change can be put back.</p>
          {/if}
        </div>
      {/if}
      {#if graphic.outdatedInGimp}
        <GimpOutdatedNote />
      {/if}
    {/if}
    {#if worksIn === "figma"}
      <div class="flex items-center gap-3">
        {#if figmaFile?.key}
          <a
            class="flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-card px-3 text-xs transition-colors hover:bg-accent"
            href={figmaFileUrl(figmaFile.key)}
            target="_blank"
            rel="noreferrer"
            title="Opens {figmaFile.name} in Figma"
          >
            <ExternalLink class="size-3.5" />
            Open in Figma
          </a>
          <p class="text-2xs text-muted-foreground">Every change the agent makes is in the file, and undoes there.</p>
        {:else if figmaFile}
          <p class="text-2xs text-muted-foreground">Works in {figmaFile.name}. Open it in Figma desktop to finish it by hand: every change the agent makes is in it.</p>
        {:else}
          <p class="text-2xs text-muted-foreground">
            No Figma file yet. Open the file for this project in Figma desktop on {computer}, and run Plugins › Development › Linker-Edit in it.
          </p>
        {/if}
      </div>
    {:else if graphic}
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
