<script lang="ts">
  import { trainingLabel, type Training } from "#lib/training.ts";

  // How far a brand, sub-brand or series is trained, as a dot and a few words.
  let { training }: { training: Training } = $props();

  const dot = $derived(
    training.state === "trained"
      ? "bg-success"
      : training.state === "training"
        ? `bg-primary ${training.now ? "motion-safe:animate-pulse" : ""}`
        : "bg-muted-foreground/40",
  );
</script>

<span class="inline-flex min-w-0 items-center gap-1.5 text-xs {training.state === 'training' && training.now ? 'text-foreground' : 'text-muted-foreground'}">
  <span class="size-1.5 shrink-0 rounded-full {dot}"></span>
  <span class="truncate">{trainingLabel(training)}</span>
</span>
