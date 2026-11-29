<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ChatItem } from "#shared/protocol.ts";
  import type { Stage, TurnStages } from "#shared/stages.ts";
  import ToolIcon from "./ToolIcon.svelte";
  import ToolRow from "./ToolRow.svelte";

  // A long turn: the stages it went through instead of its tool rows. The row stays at the top while the turn
  // scrolls by, so a running turn always shows where it is.
  let {
    stages,
    tools,
    running,
    children,
  }: { stages: TurnStages; tools: Extract<ChatItem, { kind: "tool" }>[]; running: boolean; children: Snippet } = $props();

  // The stage whose tool rows are open, or "all" for every row in the order they ran.
  let open = $state<Stage | "all" | null>(null);
  const shown = $derived(open === "all" ? tools : (stages.steps.find(({ stage }) => stage === open)?.tools ?? []));
  const toggle = (next: Stage | "all") => (open = open === next ? null : next);
</script>

<div class="flex flex-col gap-4">
  <div
    class="sticky top-0 z-10 -mx-1 -my-1 flex flex-wrap items-center gap-x-0.5 gap-y-1 bg-background py-1 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-2 after:bg-linear-to-b after:from-background"
  >
    {#each stages.steps as { stage }, index (stage)}
      {@const current = running && stage === stages.latest}
      {#if index > 0}
        <ToolIcon kind="chevron" class="size-3 shrink-0 text-muted-foreground/40" />
      {/if}
      <button
        type="button"
        class="flex h-7 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/70 focus-visible:outline-none {open ===
        stage
          ? 'bg-card text-foreground shadow-sm shadow-black/10 ring-1 ring-border'
          : current
            ? 'text-foreground'
            : 'text-muted-foreground'}"
        aria-expanded={open === stage}
        aria-current={current ? "step" : undefined}
        onclick={() => toggle(stage)}
      >
        {#if current}
          <span class="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"></span>
        {/if}
        {stage}
      </button>
    {/each}
    <button
      type="button"
      class="ms-auto flex h-7 items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/70 focus-visible:outline-none {open ===
      'all'
        ? 'bg-card text-foreground shadow-sm shadow-black/10 ring-1 ring-border'
        : ''}"
      aria-expanded={open === "all"}
      onclick={() => toggle("all")}
    >
      {tools.length} tool calls
      <ToolIcon kind="chevron" class="size-3 opacity-70 transition-transform duration-200 {open === 'all' ? 'rotate-90' : ''}" />
    </button>
  </div>
  {#if shown.length > 0}
    <div class="-mt-3 flex flex-col">
      {#each shown as tool (tool.id)}
        <ToolRow item={tool} />
      {/each}
    </div>
  {/if}
  {@render children()}
</div>
