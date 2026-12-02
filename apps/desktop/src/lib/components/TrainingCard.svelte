<script lang="ts">
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import GraduationCap from "@lucide/svelte/icons/graduation-cap";
  import X from "@lucide/svelte/icons/x";
  import type { CollectionSummary } from "#shared/protocol.ts";
  import { collectionLabel } from "#lib/labels.ts";
  import { TRAIN_BUTTON, type Training } from "#lib/training.ts";
  import TrainingState from "./TrainingState.svelte";

  // The top of a brand's, sub-brand's or series' editor: how far it is trained, what it learned from, and the one
  // button that trains it.
  let {
    collection,
    training,
    onTrain,
    onRemoveExample,
  }: {
    collection: CollectionSummary;
    training: Training;
    /** Opens its training thread; null on a computer not for video. */
    onTrain: (() => void) | null;
    onRemoveExample: (name: string) => void;
  } = $props();

  const label = $derived(collectionLabel(collection.kind));
  const lessons = $derived(collection.lessons.length);
  // The badge says the state; this says what it means and what to do.
  const sentence = $derived.by(() => {
    if (training.state === "untrained")
      return `Point it at finished Resolve projects and videos of this ${label.lower}. The agent studies how they are cut, asks what it can't see, and proposes the rules below.`;
    if (training.state === "training")
      return training.now
        ? "The agent is at work in its training thread. Open it to watch, or to answer what it asks."
        : "The agent hasn't kept notes on an example yet. Pick up where it left off.";
    return `It learned from ${training.examples === 1 ? "1 example" : `${training.examples} examples`}${
      lessons ? ` and ${lessons === 1 ? "1 lesson" : `${lessons} lessons`} from your feedback` : ""
    }, and follows the rules below. Train it again on newer videos, or on one part such as sound.`;
  });
</script>

<section class="flex flex-col gap-3 p-4" aria-label="Training">
  <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-6">
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p class="flex items-center gap-2 text-sm font-medium">
          <GraduationCap class="size-4 text-muted-foreground" />
          Training
        </p>
        <TrainingState {training} />
      </div>
      <p class="mt-1 text-xs text-muted-foreground">{sentence}</p>
      {#if !onTrain}
        <p class="mt-1 text-xs text-muted-foreground">Training runs on a computer that edits video.</p>
      {/if}
    </div>
    {#if onTrain}
      <button
        type="button"
        class="h-8 shrink-0 self-start rounded-md bg-primary px-3 text-xs whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90"
        onclick={onTrain}
      >
        {TRAIN_BUTTON[training.state]}
      </button>
    {/if}
  </div>

  {#if collection.examples.length}
    <div class="flex flex-col gap-1.5">
      <p class="text-xs text-muted-foreground">Learned from, with the agent's notes on each:</p>
      <ul class="divide-y rounded-md border" aria-label="Examples {collection.name} learned from">
        {#each collection.examples as example (example.name)}
          <li class="flex items-center gap-2 py-1 pr-1 pl-2.5">
            <span class="min-w-0 flex-1 truncate text-sm" title={example.file}>{example.name}</span>
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
              aria-label="Remove the notes on {example.name}"
              title="Remove these notes. The video stays."
              onclick={() => onRemoveExample(example.name)}
            >
              <X class="size-3.5" />
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if training.state === "trained"}
    <p class="flex items-start gap-2 rounded-md bg-muted/60 px-2.5 py-2 text-xs">
      <ArrowRight class="mt-px size-3.5 shrink-0 text-muted-foreground" />
      <span>
        {#if collection.autonomous}
          <span class="font-medium">Works on its own</span> is on: give a new project in {collection.name} footage, and the agent makes its whole first cut without asking.
        {:else}
          Next: turn on <span class="font-medium">Works on its own</span> below, and the agent makes the whole first cut of a new project in
          {collection.name} without asking.
        {/if}
      </span>
    </p>
  {/if}
</section>
