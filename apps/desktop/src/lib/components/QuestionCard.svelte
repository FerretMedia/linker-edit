<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import MessageCircleQuestionMark from "@lucide/svelte/icons/message-circle-question-mark";
  import type { Answers, QuestionRequest } from "#shared/protocol.ts";

  let { request, onAnswer }: { request: QuestionRequest; onAnswer: (answers: Answers | null) => void } = $props();

  // Per question: the options picked, and the user's own words, which take the picks' place.
  let picks = $state<Record<number, string[]>>({});
  let typed = $state<Record<number, string>>({});
  let index = $state(0);
  let pointed = $state<string | null>(null);
  let advance: ReturnType<typeof setTimeout> | undefined;

  const question = $derived(request.questions[index]!);
  const last = $derived(index === request.questions.length - 1);
  const own = (at: number) => (typed[at] ?? "").trim();
  const isPicked = (label: string) => !own(index) && (picks[index] ?? []).includes(label);

  /** The answer Claude gets: the user's own words, or the picked labels; null while there's none. */
  function answerTo(at: number): string | null {
    return own(at) || (picks[at] ?? []).join(", ") || null;
  }

  const ready = $derived(last ? request.questions.every((_, at) => answerTo(at) !== null) : answerTo(index) !== null);
  const preview = $derived(
    question.options.find((option) => option.label === pointed && option.preview !== undefined)?.preview ??
      question.options.find((option) => isPicked(option.label) && option.preview !== undefined)?.preview,
  );

  function pick(label: string) {
    typed[index] = "";
    if (question.multiSelect) {
      const current = picks[index] ?? [];
      picks[index] = current.includes(label) ? current.filter((picked) => picked !== label) : [...current, label];
      return;
    }
    picks[index] = [label];
    // A moment to see the pick before the next question; the last one waits for Submit.
    if (last) return;
    const from = index;
    clearTimeout(advance);
    advance = setTimeout(() => {
      if (index === from) index += 1;
    }, 200);
  }

  function next() {
    if (!ready) return;
    if (last) onAnswer(Object.fromEntries(request.questions.map((asked, at) => [asked.question, answerTo(at)!])));
    else index += 1;
  }

  function back() {
    clearTimeout(advance);
    index -= 1;
  }

  $effect(() => () => clearTimeout(advance));

  function onkeydown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
    if ((event.target as Element | null)?.closest("input, textarea, [contenteditable]:not([contenteditable='false']), [role='dialog']")) return;
    const option = question.options[Number(event.key) - 1];
    if (!option) return;
    event.preventDefault();
    pick(option.label);
  }
</script>

<svelte:document {onkeydown} />

<div class="rounded-2xl border border-primary/30 bg-card px-4 py-3 shadow-composer" role="group" aria-label="Claude's question">
  <div class="flex items-center gap-2 text-sm">
    <MessageCircleQuestionMark class="size-4 shrink-0 text-primary" />
    {#if question.header}
      <span class="min-w-0 truncate rounded bg-primary/15 px-1.5 text-2xs text-primary">{question.header}</span>
    {/if}
    {#if request.questions.length > 1}
      <span class="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">{index + 1} of {request.questions.length}</span>
    {/if}
  </div>
  <p class="mt-2 text-sm font-medium select-text">{question.question}</p>
  {#if question.multiSelect}
    <p class="text-2xs text-muted-foreground">Pick one or more.</p>
  {/if}

  <div class="mt-2 flex flex-col gap-1.5" role={question.multiSelect ? "group" : "radiogroup"} aria-label={question.question}>
    {#each question.options as option, at (option.label)}
      {@const picked = isPicked(option.label)}
      <button
        type="button"
        role={question.multiSelect ? "checkbox" : "radio"}
        aria-checked={picked}
        class="flex w-full items-center gap-2.5 rounded-md border px-2.5 py-1.5 text-left transition-colors {picked
          ? 'border-primary bg-primary/10 text-foreground'
          : 'hover:bg-accent'}"
        onclick={() => pick(option.label)}
        onpointerenter={() => (pointed = option.label)}
        onpointerleave={() => (pointed = null)}
      >
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-sm text-foreground">{option.label}</span>
          {#if option.description}
            <span class="text-2xs text-muted-foreground">{option.description}</span>
          {/if}
        </span>
        {#if picked}
          <Check class="size-3.5 shrink-0 text-primary" />
        {:else if at < 9}
          <kbd
            aria-hidden="true"
            class="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-foreground/[0.07] px-1 font-sans text-xs font-medium text-muted-foreground select-none pointer-coarse:hidden"
          >
            {at + 1}
          </kbd>
        {/if}
      </button>
    {/each}
    <label
      class="flex w-full items-center gap-2.5 rounded-md border px-2.5 py-1.5 transition-colors {own(index)
        ? 'border-primary bg-primary/10'
        : 'hover:bg-accent'}"
    >
      <span class="shrink-0 text-sm text-foreground">Other</span>
      <input
        class="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        placeholder="Type your own answer"
        bind:value={typed[index]}
        onkeydown={(event) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          next();
        }}
      />
    </label>
  </div>

  {#if question.options.some((option) => option.preview !== undefined)}
    <pre
      class="mt-2 h-32 overflow-auto rounded-md border bg-muted px-2.5 py-2 font-mono text-xs leading-5 whitespace-pre-wrap select-text {preview === undefined
        ? 'text-muted-foreground'
        : 'text-foreground'}"
      aria-label="Preview">{preview ?? "Point at an option, or pick one, to preview it."}</pre>
  {/if}

  <div class="mt-3 flex flex-wrap items-center justify-end gap-2">
    <button type="button" class="me-auto h-7 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-accent" onclick={() => onAnswer(null)}>
      Dismiss
    </button>
    {#if index > 0}
      <button type="button" class="h-7 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-accent" onclick={back}>Back</button>
    {/if}
    <button
      type="button"
      class="h-7 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity enabled:hover:opacity-90 disabled:opacity-40"
      disabled={!ready}
      onclick={next}
    >
      {last ? "Submit" : "Next"}
    </button>
  </div>
</div>
