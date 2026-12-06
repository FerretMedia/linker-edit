<script lang="ts">
  import ArrowUpToLine from "@lucide/svelte/icons/arrow-up-to-line";
  import CornerDownRight from "@lucide/svelte/icons/corner-down-right";
  import Pencil from "@lucide/svelte/icons/pencil";
  import X from "@lucide/svelte/icons/x";
  import type { QueuedMessage } from "#shared/protocol.ts";

  // The thread's queued messages, above the composer as in T3 Code; the next one first.
  let {
    queue,
    busy,
    onSteer,
    onEdit,
    onRemove,
    onToFront,
  }: {
    queue: QueuedMessage[];
    busy: boolean;
    onSteer: (id: string) => void;
    onEdit: (message: QueuedMessage) => void;
    onRemove: (id: string) => void;
    onToFront: (id: string) => void;
  } = $props();

  const iconButton =
    "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
</script>

<ol class="flex flex-col gap-1.5">
  {#each queue as message, index (message.id)}
    <li class="flex items-center gap-2 rounded-lg border bg-card py-1.5 pr-1.5 pl-3" aria-label="Queued message {index + 1} of {queue.length}, not sent">
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm">{message.text}</p>
        <p class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span class="rounded-full border px-1.5 text-[0.6875rem] leading-4">Queued</span>
          <!-- The queue moves on by itself only as a turn ends. -->
          {index > 0 ? `queued, ${index} ahead` : busy ? "queued, next in line" : "paused, Send starts it"}
        </p>
      </div>
      <button
        type="button"
        class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2 text-xs transition-colors hover:bg-accent"
        title={busy ? "Send it into the running turn now" : "Send it now"}
        onclick={() => onSteer(message.id)}
      >
        <CornerDownRight class="size-3.5" />
        {busy ? "Steer" : "Send"}
      </button>
      <button type="button" class={iconButton} aria-label="Edit queued message" title="Edit queued message" onclick={() => onEdit(message)}>
        <Pencil class="size-3.5" />
      </button>
      {#if index > 0}
        <button
          type="button"
          class={iconButton}
          aria-label="Move this command to the front of the queue"
          title="Move this command to the front of the queue"
          onclick={() => onToFront(message.id)}
        >
          <ArrowUpToLine class="size-3.5" />
        </button>
      {:else}
        <!-- Keeps each row's buttons in line. -->
        <span class="size-7 shrink-0"></span>
      {/if}
      <button type="button" class={iconButton} aria-label="Remove from queue" title="Remove from queue" onclick={() => onRemove(message.id)}>
        <X class="size-3.5" />
      </button>
    </li>
  {/each}
</ol>
