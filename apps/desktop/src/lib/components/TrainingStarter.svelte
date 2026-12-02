<script lang="ts">
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Check from "@lucide/svelte/icons/check";
  import Search from "@lucide/svelte/icons/search";
  import type { CollectionSummary, FolderListing, ProjectSummary, ResolveLibrary, ResolveStatus } from "#shared/protocol.ts";
  import { trimSeparators } from "#lib/browsePath.ts";
  import { NOT_IN_A_BRAND } from "#lib/labels.ts";
  import { learnsFrom, STUDY_PARTS, trainingChoices, trainingMessage, type StudyPart, type TrainingSource } from "#lib/training.ts";
  import PathField from "./PathField.svelte";

  // How an empty training thread starts: what to learn from, what to study, and what the agent can't see. It writes
  // the first message for the user.
  let {
    collection,
    collections,
    projects,
    resolve,
    library,
    onLoadLibrary,
    disabled,
    browseFolders,
    onStart,
  }: {
    collection: CollectionSummary;
    collections: CollectionSummary[];
    projects: ProjectSummary[];
    resolve: ResolveStatus;
    /** Resolve's answer to load_library; null while it is asked. */
    library: ResolveLibrary | { error: string } | null;
    onLoadLibrary: () => void;
    /** Why it can't start now, as a tooltip; null when it can. */
    disabled: string | null;
    browseFolders: (path: string) => Promise<FolderListing | { error: string }>;
    onStart: (text: string) => void;
  } = $props();

  const resolveUp = $derived(resolve.state === "connected");
  $effect(() => {
    // Asks Resolve for its projects once it runs, so the list is current.
    if (resolveUp) untrack(onLoadLibrary);
  });
  const listed = $derived(resolveUp && library && !("error" in library) ? library : null);
  const resolveNote = $derived.by(() => {
    if (resolve.state === "checking") return "Looking for Resolve…";
    if (resolve.state === "not_running") return "Resolve isn't running, so its library isn't listed. Once it runs, the agent can look there itself.";
    if (!resolveUp) return "Resolve can't be reached, so its library isn't listed. Once it can, the agent can look there itself.";
    if (library === null) return "Asking Resolve for its projects…";
    return "error" in library ? `Resolve didn't list its projects: ${library.error}` : null;
  });

  const choices = $derived(trainingChoices(collection, collections, projects, listed));
  // Those in what it trains are ticked to begin with.
  const picked = new SvelteSet<string>(untrack(() => choices.filter((choice) => choice.inside).map((choice) => choice.key)));
  let query = $state("");
  const where = (source: TrainingSource) =>
    source.kind === "project" ? `Linker-Edit · ${source.place ?? NOT_IN_A_BRAND}` : `Resolve's library · ${source.folder.join(" / ") || "top folder"}`;
  const shown = $derived.by(() => {
    const words = query.trim().toLowerCase();
    return choices.filter(({ source }) => !words || `${source.name} ${where(source)}`.toLowerCase().includes(words));
  });

  const study = new SvelteSet<StudyPart>(Object.keys(STUDY_PARTS) as StudyPart[]);
  let folders = $state({ finished: "", raw: "", assets: "" });
  let notes = $state("");
  const FOLDERS = [
    { key: "finished", label: "Finished videos", hint: "Videos as they were published." },
    { key: "raw", label: "Raw footage", hint: "What some of them were cut from. It shows what an editor leaves out." },
    { key: "assets", label: "Brand assets", hint: "Logo, intro, music, LUTs." },
  ] as const;

  const sources = $derived(choices.filter((choice) => picked.has(choice.key)).map((choice) => choice.source));
  const folderCount = $derived(Object.values(folders).filter((folder) => folder.trim()).length);
  const blocked = $derived(disabled ?? (study.size ? null : "Pick something to study."));

  function toggle<T>(set: SvelteSet<T>, value: T) {
    if (!set.delete(value)) set.add(value);
  }

  function start() {
    if (blocked) return;
    const clean = (folder: string) => trimSeparators(folder.trim());
    onStart(
      trainingMessage({
        name: collection.name,
        projects: sources,
        folders: { finished: clean(folders.finished), raw: clean(folders.raw), assets: clean(folders.assets) },
        study: [...study],
        notes: notes.trim(),
      }),
    );
  }
</script>

{#snippet part(number: number, title: string)}
  <h3 class="flex items-center gap-2 text-sm font-medium">
    <span class="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-2xs text-muted-foreground">{number}</span>
    {title}
  </h3>
{/snippet}

<form
  class="my-auto flex w-full max-w-xl flex-col gap-8 self-center py-10"
  onsubmit={(event) => {
    event.preventDefault();
    start();
  }}
>
  <div class="text-center">
    <h2 class="text-2xl font-semibold tracking-tight">Train Linker-Edit on {collection.name}</h2>
    <p class="mt-2 text-sm text-muted-foreground">
      Pick finished work of {collection.name}. The agent studies it in depth, asks what it can't see, and proposes the rules for you to accept.
    </p>
  </div>

  <section class="flex flex-col gap-3">
    {@render part(1, "What to learn from")}
    <div class="overflow-hidden rounded-xl border bg-card">
      <label class="flex items-center gap-2 border-b px-3">
        <Search class="size-3.5 shrink-0 text-muted-foreground" />
        <input class="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none" placeholder="Search projects" aria-label="Search finished Resolve projects" bind:value={query} />
      </label>
      <ul class="max-h-64 overflow-y-auto p-1" aria-label="Finished Resolve projects">
        {#each shown as choice (choice.key)}
          <li>
            <label class="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent">
              <input type="checkbox" class="size-4 shrink-0 accent-primary" checked={picked.has(choice.key)} onchange={() => toggle(picked, choice.key)} />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm">{choice.source.name}</span>
                <span class="block truncate text-2xs text-muted-foreground">{where(choice.source)}</span>
              </span>
            </label>
          </li>
        {:else}
          <li class="px-2 py-4 text-center text-xs text-muted-foreground">{query.trim() ? "No projects match." : "No finished Resolve projects to list."}</li>
        {/each}
      </ul>
      {#if resolveNote}
        <p class="border-t px-3 py-2 text-xs text-muted-foreground">{resolveNote}</p>
      {/if}
    </div>

    {#each FOLDERS as folder (folder.key)}
      <div class="flex flex-col gap-1">
        <span class="text-sm">{folder.label} <span class="text-xs text-muted-foreground">· optional</span></span>
        <PathField bind:value={folders[folder.key]} label={folder.label} clearable browse={browseFolders} />
        <span class="text-xs text-muted-foreground">{folder.hint}</span>
      </div>
    {/each}
  </section>

  <section class="flex flex-col gap-3">
    {@render part(2, "What to study")}
    <div class="flex flex-wrap gap-2">
      {#each Object.entries(STUDY_PARTS) as [key, label] (key)}
        {@const on = study.has(key as StudyPart)}
        <button
          type="button"
          class="flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-left text-sm leading-tight transition-colors {on
            ? 'border-primary/50 bg-primary/10 text-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
          aria-pressed={on}
          onclick={() => toggle(study, key as StudyPart)}
        >
          {#if on}<Check class="size-3.5 shrink-0 text-primary" />{/if}
          {label}
        </button>
      {/each}
    </div>
    <p class="text-xs text-muted-foreground">Cutting gets the most detail. Turn parts off to train it again on just the rest.</p>
  </section>

  <section class="flex flex-col gap-3">
    {@render part(3, "What it can't see")}
    <textarea
      class="field-sizing-content min-h-16 w-full rounded-md border bg-transparent px-2.5 py-1.5 text-sm outline-none focus:border-primary"
      aria-label="What it can't see"
      placeholder="Who watches, where the music comes from, which videos belong to which format…"
      bind:value={notes}
    ></textarea>
  </section>

  <div class="flex items-center gap-3 border-t pt-4">
    <div class="min-w-0 flex-1">
      <p class="text-sm">{learnsFrom(sources.length, folderCount)}</p>
      <p class="text-xs text-muted-foreground">Or just write in the box below.</p>
    </div>
    <button
      type="submit"
      class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
      disabled={blocked !== null}
      title={blocked ?? undefined}
    >
      Start training
    </button>
  </div>
</form>
