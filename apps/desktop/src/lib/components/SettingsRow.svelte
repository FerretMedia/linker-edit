<script lang="ts">
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import type { Snippet } from "svelte";

  // One setting: what it is on the left, its control on the right, stacked when the window is narrow.
  let {
    label,
    description,
    detail,
    onReset,
    children,
  }: {
    label: string;
    description?: string;
    detail?: Snippet;
    /** Given while the setting isn't its default, as in T3 Code. */
    onReset?: () => void;
    children?: Snippet;
  } = $props();
</script>

<div class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-6">
  <div class="min-w-0 flex-1">
    <p class="text-sm">
      {label}
      {#if onReset}
        <button
          type="button"
          class="-my-2 ml-1 inline-flex size-7 items-center justify-center rounded-md align-middle text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label="Reset to default"
          title="Reset to default"
          onclick={onReset}
        >
          <RotateCcw class="size-3" />
        </button>
      {/if}
    </p>
    {#if description}
      <p class="mt-0.5 text-xs text-muted-foreground">{description}</p>
    {/if}
    {@render detail?.()}
  </div>
  {#if children}
    <div class="flex shrink-0 items-center gap-2">
      {@render children()}
    </div>
  {/if}
</div>
