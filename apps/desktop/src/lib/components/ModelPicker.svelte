<script lang="ts">
  // T3 Code's composer model picker, docked with its effort column: one button opens a rail of agents under
  // Favorites, a search over every agent's models, the tab's models with stars, and the model's effort levels.
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Search from "@lucide/svelte/icons/search";
  import Star from "@lucide/svelte/icons/star";
  import { tick } from "svelte";
  import type { AgentStatus, ModelSelection, Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { effortOptions, effortShown, keptEffort, listedModel, modelKey, pickerAgents, pickerRows, type PickerRow, type PickerTab } from "#lib/models.ts";
  import ProviderIcon from "./ProviderIcon.svelte";

  let {
    provider,
    model,
    effort,
    agents,
    onSelect,
    onFavorite,
  }: {
    provider: Provider;
    /** The thread's; null or missing is the agent's default. */
    model?: string | null;
    effort?: string | null;
    /** Missing from older servers, which list no models either: then only agents are offered. */
    agents?: AgentStatus[];
    onSelect: (selection: ModelSelection) => void;
    onFavorite: (provider: Provider, model: string, favorite: boolean) => void;
  } = $props();

  const listId = $props.id();
  // Space kept between the popup and the window's edges, and between it and the button.
  const MARGIN = 16;
  const GAP = 6;

  let open = $state(false);
  let tab = $state<PickerTab>("favorites");
  let query = $state("");
  let highlighted = $state(0);
  // What was starred when the picker opened stays in place until it closes, so taking a star off moves no row.
  let kept = $state<string[]>([]);
  // A model picked here: its effort levels take focus once the server has switched the thread to it.
  let picked = $state<PickerRow | null>(null);
  let indicatorTop = $state<number | null>(null);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let popover = $state<HTMLDivElement>();
  let backdrop = $state<HTMLDivElement>();
  let rail = $state<HTMLDivElement>();
  let search = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();
  let levels = $state<HTMLDivElement>();

  const listed = $derived(listedModel(agents?.find((agent) => agent.provider === provider), model));
  const label = $derived(listed?.name ?? model ?? PROVIDER_LABEL[provider]);
  // "Opus 5.5 Default" would read as a model's name, so the button leaves a default effort out, as Settings does.
  const effortText = $derived.by(() => {
    const shown = effortShown(listed, effort);
    return shown === "Default" ? null : shown;
  });
  const efforts = $derived(listed?.efforts.length ? effortOptions(listed) : []);
  const checkedEffort = $derived(effort ?? listed?.defaultEffort ?? "");
  const railAgents = $derived(pickerAgents(agents, provider, model));
  const starred = $derived(new Set(agents?.flatMap((agent) => (agent.favoriteModels ?? []).map((id) => modelKey(agent.provider, id))) ?? []));
  const searching = $derived(query.trim() !== "");
  const rows = $derived(pickerRows(railAgents, tab, new Set([...kept, ...starred]), query));
  const tabAgent = $derived(searching ? undefined : railAgents.find((each) => each.provider === tab));

  const isCurrent = (row: PickerRow) => row.provider === provider && (!row.model || row.model.id === (model ?? listed?.id));
  const rowKey = (row: PickerRow) => (row.model ? modelKey(row.provider, row.model.id) : row.provider);
  // A phone would raise its keyboard over the list, so search waits for a tap there.
  const coarse = () => matchMedia("(pointer: coarse)").matches;

  async function show() {
    kept = [...starred];
    query = "";
    tab = pickerRows(railAgents, "favorites", starred, "").length ? "favorites" : provider;
    highlighted = Math.max(0, rows.findIndex(isCurrent));
    open = true;
    await tick();
    if (coarse()) backdrop?.showPopover();
    popover?.showPopover();
    place();
    if (coarse()) popover?.focus();
    else search?.focus({ preventScroll: true });
    reveal();
  }

  function close(refocus = false) {
    open = false;
    picked = null;
    if (refocus) trigger.focus();
  }

  // Above the button, lined up with its left edge; where the space above is short it slides down over the
  // composer instead, as T3 Code's does, so a short window still gets the whole picker.
  // The visual viewport is what's on screen: a phone shows only part of a page wider than it.
  function place() {
    if (!popover) return;
    const box = trigger.getBoundingClientRect();
    const view = visualViewport ?? { offsetLeft: 0, offsetTop: 0, width: innerWidth, height: innerHeight };
    popover.style.maxHeight = `${view.height - 2 * MARGIN}px`;
    popover.style.left = `${Math.max(view.offsetLeft + MARGIN, Math.min(box.left, view.offsetLeft + view.width - MARGIN - popover.offsetWidth))}px`;
    const height = popover.offsetHeight;
    popover.style.top = `${Math.max(view.offsetTop + MARGIN, Math.min(box.top - GAP - height, view.offsetTop + view.height - MARGIN - height))}px`;
  }

  // A window resize, and on a phone its keyboard coming up, resize the visual viewport.
  $effect(() => {
    if (!open) return;
    visualViewport?.addEventListener("resize", place);
    return () => visualViewport?.removeEventListener("resize", place);
  });

  function reveal() {
    list?.querySelector(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function showTab(next: PickerTab) {
    tab = next;
    highlighted = Math.max(0, rows.findIndex(isCurrent));
    if (!coarse()) requestAnimationFrame(() => search?.focus({ preventScroll: true }));
  }

  /** The checked level, else the first; the column's levels follow the model the thread runs. */
  function focusEffort() {
    const level = levels?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? levels?.querySelector<HTMLElement>('[role="radio"]');
    level?.focus({ preventScroll: true });
    level?.scrollIntoView({ block: "nearest" });
  }

  function choose(row: PickerRow) {
    if (isCurrent(row)) return focusEffort();
    picked = row;
    if (!row.model) return onSelect({ provider: row.provider });
    // Another agent's model starts at that agent's effort for new threads; the same agent's keeps its own.
    const from = row.provider === provider ? effort : agents?.find((agent) => agent.provider === row.provider)?.newThreads?.effort;
    onSelect({ provider: row.provider, model: row.model.id, effort: keptEffort(row.model, from) });
  }

  $effect(() => {
    if (picked && isCurrent(picked)) {
      picked = null;
      focusEffort();
    }
  });

  // The bar beside the open tab slides to it.
  $effect(() => {
    void railAgents;
    const item = rail?.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
    indicatorTop = item ? item.offsetTop + item.offsetHeight / 2 - 10 : null;
  });

  const plain = (event: KeyboardEvent) => !event.altKey && !event.ctrlKey && !event.metaKey;

  function onSearchKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (!searching && plain(event) && ((event.key === "ArrowLeft" && !event.shiftKey && query.length === 0) || (event.key === "Tab" && event.shiftKey))) {
      const button = rail?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? rail?.querySelector<HTMLButtonElement>("button");
      if (button) {
        event.preventDefault();
        button.focus();
      }
    } else if (event.key === "ArrowRight" && plain(event) && !event.shiftKey && search?.selectionStart === query.length) {
      // The column shows the thread's model's levels, so a highlighted model is picked first.
      event.preventDefault();
      const row = rows[highlighted];
      if (row) choose(row);
      else focusEffort();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[highlighted];
      if (row) choose(row);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      highlighted = Math.min(rows.length - 1, Math.max(0, highlighted + (event.key === "ArrowDown" ? 1 : -1)));
      reveal();
    }
  }

  function onRailKeydown(event: KeyboardEvent) {
    if (!plain(event) || event.shiftKey) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      search?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = [...(rail?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  }

  // Up and Down move between levels, and a typed letter finds one by its name.
  function onLevelsKeydown(event: KeyboardEvent) {
    if (!plain(event) || event.isComposing) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      search?.focus();
      return;
    }
    const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (!arrow && (event.key.length !== 1 || event.key.trim() === "")) return;
    const rows = [...(levels?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = arrow
      ? rows[Math.min(rows.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))]
      : [...rows.slice(at + 1), ...rows.slice(0, at + 1)].find((row) => row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()));
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }

  // Before the page's own Escape, so only the picker closes.
  function onWindowKeydown(event: KeyboardEvent) {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  function closeOnOutside(event: PointerEvent) {
    if (open && !root.contains(event.target as Node)) close();
  }
</script>

<svelte:window onkeydowncapture={onWindowKeydown} onpointerdown={closeOnOutside} />

{#snippet railButton(value: PickerTab, name: string, dimmed: boolean)}
  <button
    type="button"
    data-tab={value}
    class="relative isolate flex aspect-square w-full cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none {dimmed
      ? 'opacity-50'
      : ''}"
    tabindex={tab === value ? 0 : -1}
    aria-pressed={tab === value}
    aria-label={name}
    title={name}
    onclick={() => showTab(value)}
  >
    {#if value === "favorites"}
      <Star class="size-5 shrink-0 fill-current" aria-hidden="true" />
    {:else}
      <ProviderIcon provider={value} class="size-5" />
    {/if}
  </button>
{/snippet}

<div class="relative min-w-0" bind:this={root}>
  <button
    bind:this={trigger}
    type="button"
    class="group/trigger flex h-7 max-w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-sm whitespace-nowrap text-foreground/80 transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-label={[label, effortText].filter(Boolean).join(", ")}
    title="Agent, model and effort"
    onclick={() => (open ? close() : show())}
  >
    <ProviderIcon {provider} class="size-3.5 shrink-0" />
    <span class="max-w-56 min-w-0 truncate">{label}</span>
    {#if effortText}
      <span class="-ms-0.5 max-w-24 min-w-0 truncate text-muted-foreground group-hover/trigger:text-foreground group-aria-expanded/trigger:text-foreground">{effortText}</span>
    {/if}
    <ChevronDown class="size-3 shrink-0 opacity-70" />
  </button>

  {#if open}
    <!-- On touch, a tap outside lands here, so closing doesn't also press what's under it. Escape closes it too. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div bind:this={backdrop} popover="manual" class="fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-0" onclick={() => close()}></div>
    <div
      bind:this={popover}
      popover="manual"
      role="dialog"
      aria-label="Model and effort"
      tabindex="-1"
      class="fixed inset-auto m-0 flex w-[min(34.5rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-lg border border-foreground/10 bg-popover p-0 text-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
    >
      <!-- One fixed height, so a tab with more models never resizes the popup. Short windows shrink it. -->
      <div class="flex h-86.5 min-h-0 max-sm:h-auto max-sm:flex-col">
        <div class="relative flex w-screen max-w-90 flex-row overflow-hidden max-sm:h-56 max-sm:w-full max-sm:max-w-none">
          {#if !searching}
            <div
              bind:this={rail}
              role="toolbar"
              tabindex="-1"
              aria-orientation="vertical"
              aria-label="Agents"
              class="w-11 shrink-0 overflow-hidden bg-muted/30"
              onkeydown={onRailKeydown}
            >
              <div class="h-full overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div class="relative flex min-h-full flex-col gap-1 p-1">
                  {#if indicatorTop !== null}
                    <div
                      class="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out"
                      style:top="{indicatorTop}px"
                    ></div>
                  {/if}
                  {@render railButton("favorites", "Favorites", false)}
                  <div class="border-b border-border/70" aria-hidden="true"></div>
                  {#each railAgents as agent (agent.provider)}
                    {@const name = PROVIDER_LABEL[agent.provider]}
                    {@render railButton(agent.provider, agent.blocked ?? (agent.status ? `${name} · ${agent.status}` : name), !!agent.blocked)}
                  {/each}
                </div>
              </div>
            </div>
          {/if}

          <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40 {searching ? '' : 'border-l border-border/70'}">
            <label class="block min-w-0 shrink-0 cursor-text px-3 pt-2.5">
              <div class="relative -translate-y-px border-b border-border/70 pb-1.5 transition-colors focus-within:border-ring">
                <Search class="pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-muted-foreground/55" aria-hidden="true" />
                <input
                  bind:this={search}
                  bind:value={query}
                  oninput={() => (highlighted = 0)}
                  onkeydown={onSearchKeydown}
                  type="text"
                  role="combobox"
                  aria-expanded="true"
                  aria-autocomplete="list"
                  aria-controls={listId}
                  aria-activedescendant={rows[highlighted] ? `${listId}-${highlighted}` : undefined}
                  aria-label="Search models"
                  placeholder="Search models…"
                  autocomplete="off"
                  spellcheck="false"
                  class="h-6.5 w-full min-w-0 bg-transparent ps-5 text-base leading-6.5 outline-none placeholder:text-muted-foreground sm:text-sm"
                />
              </div>
            </label>

            <div class="relative min-h-0 overflow-hidden pr-px {rows.length ? 'flex-1' : 'h-0'}">
              <div
                bind:this={list}
                id={listId}
                role="listbox"
                aria-label="Models"
                class="h-full overflow-x-hidden overflow-y-auto overscroll-y-contain py-1.5 [scrollbar-gutter:stable]"
              >
                <div class="flex flex-col gap-0.5 pr-px pl-2">
                  {#each rows as row, index (rowKey(row))}
                    {@const name = row.model?.name ?? PROVIDER_LABEL[row.provider]}
                    {@const favorite = !!row.model && starred.has(modelKey(row.provider, row.model.id))}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <div
                      id="{listId}-{index}"
                      role="option"
                      tabindex="-1"
                      aria-selected={isCurrent(row)}
                      aria-label={row.model ? `${name}, ${PROVIDER_LABEL[row.provider]}` : name}
                      data-index={index}
                      data-highlighted={index === highlighted ? "" : undefined}
                      class="group relative flex min-h-8 w-full max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm outline-none hover:bg-foreground/[0.09] data-highlighted:bg-foreground/[0.09]"
                      onpointermove={() => (highlighted = index)}
                      onclick={() => choose(row)}
                    >
                      <ProviderIcon provider={row.provider} class="size-4 shrink-0" />
                      <div class="flex min-w-0 flex-1 items-center gap-2 text-left">
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                          class="min-w-0 truncate leading-snug"
                          onpointerenter={(event) => {
                            const box = event.currentTarget;
                            box.title = box.scrollWidth > box.clientWidth ? name : "";
                          }}
                        >
                          {name}
                        </div>
                        {#if isCurrent(row)}<Check class="size-3.5 shrink-0" aria-hidden="true" />{/if}
                      </div>
                      {#if row.model}
                        {@const id = row.model.id}
                        <button
                          type="button"
                          class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:size-6"
                          aria-label="{favorite ? 'Remove' : 'Add'} {name} {favorite ? 'from' : 'to'} favorites"
                          title={favorite ? "Remove from favorites" : "Add to favorites"}
                          onclick={(event) => {
                            event.stopPropagation();
                            onFavorite(row.provider, id, !favorite);
                          }}
                          onkeydown={(event) => event.stopPropagation()}
                        >
                          <Star
                            class="size-3.5 sm:size-3 {favorite ? 'fill-current text-warning' : ''} {!favorite || (tab === 'favorites' && !searching)
                              ? 'opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100'
                              : ''}"
                          />
                        </button>
                      {/if}
                    </div>
                  {/each}
                </div>
              </div>
            </div>
            {#if tabAgent?.blocked || tabAgent?.status}
              <p class="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground">{tabAgent.blocked ?? tabAgent.status}</p>
            {:else if !rows.length}
              <p class="p-2 text-center text-sm text-muted-foreground">{tab === "favorites" && !searching ? "No favorites yet" : "No models found"}</p>
            {/if}
          </div>
        </div>

        <div
          class="flex min-h-0 w-48 flex-col border-l border-border/70 bg-muted/40 max-sm:h-64 max-sm:w-full max-sm:border-t max-sm:border-l-0 sm:shrink-0"
        >
          <!-- Matches the search row's box, so one rule runs across the top of the popup. -->
          <div class="shrink-0 px-3 pt-2.5">
            <div class="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-sm">
              <span class="text-muted-foreground">Effort</span>
              <span class="ms-auto min-w-0 truncate text-xs text-muted-foreground">{label}</span>
            </div>
          </div>
          <!-- pt-2.5 puts the first level on the same line as the first model. -->
          <div
            bind:this={levels}
            role="radiogroup"
            aria-label="Effort"
            tabindex="-1"
            class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5 outline-none"
            onkeydown={onLevelsKeydown}
          >
            {#each efforts as option, index (option.value)}
              {@const checked = option.value === checkedEffort}
              {@const isDefault = !!option.value && option.value === listed?.defaultEffort}
              <button
                type="button"
                role="radio"
                aria-checked={checked}
                data-effort-level={option.label}
                tabindex={checked || (index === 0 && !efforts.some((each) => each.value === checkedEffort)) ? 0 : -1}
                class="flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09]"
                onclick={() => {
                  if (!checked && listed) onSelect({ provider, model: model ?? listed.id, effort: option.value || undefined });
                }}
              >
                <span class="min-w-0 flex-1 truncate">{option.label}</span>
                {#if checked}
                  {#if isDefault}<span class="sr-only">Default</span>{/if}
                  <Check class="size-3.5" aria-hidden="true" />
                {:else if isDefault}
                  <span class="text-xs text-muted-foreground/70">Default</span>
                {/if}
              </button>
            {:else}
              <div class="flex h-8 items-center px-2 text-sm text-muted-foreground">No effort levels</div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>
