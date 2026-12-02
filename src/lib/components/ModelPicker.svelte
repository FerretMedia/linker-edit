<script lang="ts">
  // T3 Code's model picker: a provider rail, the tab's models with a search, and the chosen model's effort levels.
  import { Check, ChevronDown, LoaderCircle, Search, Star } from "@lucide/svelte";
  import { tick } from "svelte";
  import type { AgentChoice, AppMeta, Provider } from "#shared/protocol.ts";
  import { effortLabel, PROVIDER_LABEL } from "#lib/labels.ts";
  import { chosenModel, modelRows, pickModel, PROVIDERS, type ModelRow } from "#lib/models.ts";
  import ClaudeIcon from "./ClaudeIcon.svelte";
  import OpenAIIcon from "./OpenAIIcon.svelte";

  let {
    agent,
    models,
    favorites,
    side = "top",
    onPick,
    onToggleFavorite,
  }: {
    agent: AgentChoice;
    models: AppMeta["models"];
    favorites: string[];
    /** Above the trigger in the composer, below it elsewhere. */
    side?: "top" | "bottom";
    onPick: (agent: AgentChoice) => void;
    onToggleFavorite: (key: string) => void;
  } = $props();

  const listId = $props.id();
  let open = $state(false);
  let tab = $state<Provider | "favorites">("claude");
  let query = $state("");
  let highlighted = $state(0);
  // What was starred when the picker opened stays in Favorites until it closes, so taking a star off moves nothing.
  let starredAtOpen = $state<string[]>([]);
  // Moves the popover sideways to keep it inside the window.
  let shift = $state(0);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let popover = $state<HTMLDivElement>();
  let search = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();
  let effortColumn = $state<HTMLDivElement>();

  const chosen = $derived(chosenModel(models, agent));
  const effort = $derived(agent.effort ?? chosen?.defaultEffort ?? null);
  const searching = $derived(query.trim() !== "");
  const starred = $derived(new Set(favorites));
  const rows = $derived(modelRows(models, tab, new Set([...starredAtOpen, ...favorites]), query));
  const tabList = $derived(tab === "favorites" ? null : models[tab]);

  const isChosen = (row: ModelRow) => row.provider === agent.provider && row.model.id === chosen?.id;
  // A phone would cover the list with its keyboard, so search waits for a tap there.
  const focusSearch = () => !matchMedia("(pointer: coarse)").matches && search?.focus();

  async function show() {
    open = true;
    query = "";
    starredAtOpen = [...favorites];
    tab = favorites.length > 0 ? "favorites" : agent.provider;
    highlighted = Math.max(0, rows.findIndex(isChosen));
    await tick();
    place();
    popover?.scrollIntoView({ block: "nearest" });
    focusSearch();
    reveal();
  }

  function close(refocus = false) {
    open = false;
    if (refocus) trigger.focus();
  }

  function place() {
    if (!popover) return;
    const left = root.getBoundingClientRect().left;
    shift = Math.max(16 - left, Math.min(0, window.innerWidth - 16 - left - popover.offsetWidth));
  }

  function reveal() {
    list?.querySelector(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function showTab(next: Provider | "favorites") {
    tab = next;
    query = "";
    highlighted = Math.max(0, rows.findIndex(isChosen));
    focusSearch();
  }

  async function choose(row: ModelRow) {
    onPick(pickModel(agent, row.provider, row.model));
    // As in T3 Code: the effort comes next.
    await tick();
    effortColumn?.focus();
  }

  function onSearchKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      highlighted = Math.min(rows.length - 1, Math.max(0, highlighted + (event.key === "ArrowDown" ? 1 : -1)));
      reveal();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[highlighted];
      if (row) void choose(row);
    } else if (event.key === "ArrowRight" && search?.selectionStart === query.length) {
      event.preventDefault();
      effortColumn?.focus();
    }
  }

  function onEffortKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      search?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const levels = [...(effortColumn?.querySelectorAll<HTMLButtonElement>("[data-effort]") ?? [])];
    const at = levels.indexOf(document.activeElement as HTMLButtonElement);
    const from = at === -1 ? levels.findIndex((level) => level.getAttribute("aria-checked") === "true") : at;
    levels[Math.min(levels.length - 1, Math.max(0, from + (at === -1 ? 0 : event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      // Only the picker closes, not the settings page around it.
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.target !== search) {
      // Typing anywhere in the picker searches.
      search?.focus();
    }
  }

  function closeOnOutside(event: PointerEvent) {
    if (open && !root.contains(event.target as Node)) close();
  }
</script>

<svelte:window onpointerdown={closeOnOutside} onresize={() => open && place()} />

{#snippet providerIcon(provider: Provider, size = "size-3.5")}
  {#if provider === "claude"}
    <ClaudeIcon class="{size} shrink-0" />
  {:else}
    <OpenAIIcon class="{size} shrink-0" />
  {/if}
{/snippet}

{#snippet railButton(value: Provider | "favorites", label: string)}
  <button
    type="button"
    class="relative flex aspect-square w-full items-center justify-center rounded-md transition-colors hover:bg-foreground/10 {tab === value
      ? 'bg-foreground/10'
      : ''}"
    aria-label={label}
    aria-pressed={tab === value}
    title={label}
    onclick={() => showTab(value)}
  >
    {#if value === "favorites"}
      <Star class="size-4.5 fill-current" />
    {:else}
      {@render providerIcon(value, "size-5")}
    {/if}
    {#if tab === value}
      <span class="absolute top-1/2 -right-1 h-5 w-0.75 -translate-y-1/2 rounded-full bg-primary"></span>
    {/if}
  </button>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="relative min-w-0" bind:this={root} onkeydown={onKeydown}>
  <button
    bind:this={trigger}
    type="button"
    class="flex h-7 max-w-44 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:max-w-72"
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={() => (open ? close() : show())}
  >
    {@render providerIcon(agent.provider)}
    <span class="min-w-0 truncate text-foreground">{chosen?.name ?? agent.model ?? PROVIDER_LABEL[agent.provider]}</span>
    {#if effort}
      <span class="shrink-0">{effortLabel(effort)}</span>
    {/if}
    <ChevronDown class="size-3 shrink-0 opacity-70" />
  </button>

  {#if open}
    <div
      bind:this={popover}
      role="dialog"
      aria-label="Model and effort"
      class="absolute left-0 z-50 flex w-[min(34.5rem,calc(100vw-2rem))] overflow-hidden rounded-lg border bg-card shadow-lg shadow-black/10 max-sm:flex-col sm:h-86.5 {side ===
      'top'
        ? 'bottom-full mb-1.5'
        : 'top-full mt-1.5'}"
      style:translate="{shift}px 0"
    >
      <div class="flex min-h-0 min-w-0 flex-1 max-sm:h-64 max-sm:flex-none">
        {#if !searching}
          <div class="flex w-11 shrink-0 flex-col gap-1 bg-muted/30 p-1" role="toolbar" aria-orientation="vertical" aria-label="Providers">
            {@render railButton("favorites", "Favorites")}
            <div class="border-b" aria-hidden="true"></div>
            {#each PROVIDERS as provider (provider)}
              {@render railButton(provider, PROVIDER_LABEL[provider])}
            {/each}
          </div>
        {/if}

        <div class="flex min-w-0 flex-1 flex-col bg-muted/40 {searching ? '' : 'border-l'}">
          <div class="shrink-0 px-3 pt-2.5">
            <div class="flex h-8 items-center gap-2 border-b pb-1.5">
              <Search class="size-3.5 shrink-0 text-muted-foreground" />
              <input
                bind:this={search}
                bind:value={query}
                oninput={() => (highlighted = 0)}
                onkeydown={onSearchKeydown}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={rows[highlighted] ? `${listId}-${highlighted}` : undefined}
                aria-label="Search models"
                placeholder="Search models…"
                autocomplete="off"
                spellcheck="false"
                class="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/70"
              />
            </div>
          </div>

          <div bind:this={list} id={listId} role="listbox" aria-label="Models" class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1.5">
            {#each rows as row, index (row.key)}
              {@const favorite = starred.has(row.key)}
              <div
                id="{listId}-{index}"
                role="option"
                tabindex="-1"
                aria-selected={isChosen(row)}
                data-index={index}
                class="group flex h-8 cursor-pointer items-center gap-2 rounded-md pr-1 pl-2 text-sm {index === highlighted ? 'bg-accent' : ''}"
                onpointermove={() => (highlighted = index)}
                onclick={() => choose(row)}
                onkeydown={(event) => event.key === "Enter" && choose(row)}
              >
                {@render providerIcon(row.provider)}
                <span class="min-w-0 truncate" title={row.model.name}>{row.model.name}</span>
                {#if isChosen(row)}
                  <Check class="size-3.5 shrink-0" />
                {/if}
                <span class="flex-1"></span>
                <button
                  type="button"
                  tabindex="-1"
                  class="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  aria-label={favorite ? `Remove ${row.model.name} from favorites` : `Add ${row.model.name} to favorites`}
                  title={favorite ? "Remove from favorites" : "Add to favorites"}
                  onclick={(event) => {
                    event.stopPropagation();
                    onToggleFavorite(row.key);
                  }}
                >
                  <Star
                    class="size-3.5 {favorite ? 'fill-current text-warning' : ''} {!favorite || (tab === 'favorites' && !searching)
                      ? `pointer-coarse:opacity-100 opacity-0 group-hover:opacity-100 ${index === highlighted ? 'opacity-100' : ''}`
                      : ''}"
                  />
                </button>
              </div>
            {:else}
              <div class="flex h-full min-h-24 flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground">
                {#if searching}
                  No models match "{query.trim()}".
                {:else if tab === "favorites"}
                  <Star class="size-4" />
                  Star a model to keep it here.
                {:else if tabList === null}
                  <LoaderCircle class="size-4 animate-spin" />
                  Loading {PROVIDER_LABEL[tab]}'s models…
                {:else if tabList && "error" in tabList}
                  <span>Couldn't list {PROVIDER_LABEL[tab]}'s models: {tabList.error}</span>
                {:else}
                  {PROVIDER_LABEL[tab]} lists no models.
                {/if}
              </div>
            {/each}
          </div>
        </div>
      </div>

      <div
        bind:this={effortColumn}
        role="radiogroup"
        aria-label="Effort"
        tabindex="-1"
        class="flex min-h-0 w-48 shrink-0 flex-col border-l bg-muted/40 outline-none max-sm:w-full max-sm:border-t max-sm:border-l-0"
        onkeydown={onEffortKeydown}
      >
        <div class="shrink-0 px-3 pt-2.5">
          <div class="flex h-8 items-center gap-2 border-b pb-1.5 text-sm">
            <span class="text-muted-foreground">Effort</span>
            <span class="ms-auto min-w-0 truncate text-xs text-muted-foreground">{chosen?.name ?? ""}</span>
          </div>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-1.5 pb-1.5">
          {#each chosen?.efforts ?? [] as level (level)}
            <button
              type="button"
              role="radio"
              aria-checked={level === effort}
              data-effort
              tabindex={level === effort ? 0 : -1}
              class="flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
              onclick={() => {
                onPick({ ...agent, effort: level });
                close(true);
              }}
            >
              <span class="min-w-0 flex-1 truncate">{effortLabel(level)}</span>
              {#if level === effort}
                <Check class="size-3.5" />
              {:else if level === chosen?.defaultEffort}
                <span class="text-xs text-muted-foreground/70">Default</span>
              {/if}
            </button>
          {:else}
            <div class="flex h-8 items-center px-2 text-sm text-muted-foreground">No effort levels</div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>
