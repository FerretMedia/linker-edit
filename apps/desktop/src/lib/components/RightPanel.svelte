<script lang="ts" module>
  import FileText from "@lucide/svelte/icons/file-text";
  import Image from "@lucide/svelte/icons/image";
  import MonitorPlay from "@lucide/svelte/icons/monitor-play";
  import History from "@lucide/svelte/icons/rotate-ccw-clock";
  import type { ProjectPanel } from "#shared/project-kind.ts";

  /** Each panel's tab, and how wide the panel is while it shows. */
  const TABS: Record<ProjectPanel, { label: string; Icon: typeof FileText; width: string }> = {
    preview: { label: "Preview", Icon: MonitorPlay, width: "w-[32rem]" },
    history: { label: "History", Icon: History, width: "w-[24rem]" },
    file: { label: "Project file", Icon: FileText, width: "w-[24rem]" },
    graphic: { label: "Graphic", Icon: Image, width: "w-[24rem]" },
  };
</script>

<script lang="ts">
  // The panel beside the chat, like T3 Code's right panel: a tab per panel the project has, and the open one below.
  import type { Snippet } from "svelte";
  import X from "@lucide/svelte/icons/x";

  let {
    panels,
    active,
    rendering,
    onSelect,
    onClose,
    children,
  }: {
    /** The project's panels, a tab each in this order. */
    panels: readonly ProjectPanel[];
    active: ProjectPanel;
    /** Resolve is rendering a preview: the Preview tab says so. */
    rendering: boolean;
    onSelect: (panel: ProjectPanel) => void;
    onClose: () => void;
    children: Snippet;
  } = $props();
</script>

<aside class="flex {TABS[active].width} shrink-0 flex-col border-l bg-sidebar">
  <div class="title-bar flex h-13 shrink-0 items-center gap-2 border-b px-3">
    <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Right panel">
      {#each panels as name (name)}
        {@const tab = TABS[name]}
        {@const selected = name === active}
        <button
          type="button"
          role="tab"
          id="right-panel-{name}"
          aria-selected={selected}
          aria-controls="right-panel-body"
          class="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors {selected
            ? 'bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70'
            : 'text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground'}"
          onclick={() => onSelect(name)}
        >
          <tab.Icon class="size-3.5" />
          {tab.label}
          {#if name === "preview" && rendering}
            <span class="size-1.5 rounded-full bg-primary" title="Rendering"></span>
          {/if}
        </button>
      {/each}
    </div>
    <button
      type="button"
      class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      aria-label="Close panel"
      title="Close panel"
      onclick={onClose}
    >
      <X class="size-4" />
    </button>
  </div>

  <div class="flex min-h-0 flex-1 flex-col" role="tabpanel" id="right-panel-body" aria-labelledby="right-panel-{active}">
    {@render children()}
  </div>
</aside>
