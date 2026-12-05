<script lang="ts">
  import Brain from "@lucide/svelte/icons/brain";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Star from "@lucide/svelte/icons/star";
  import { isAgentInstalling, type AgentModel, type AgentStatus, type ModelSelection, type Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { effortOptions, effortShown, inPicker, keptEffort, listedModel } from "#lib/models.ts";
  import { agentStatusLine } from "#lib/settings.ts";
  import ProviderIcon from "./ProviderIcon.svelte";

  // Like T3 Code's composer: the agent and model in one menu, grouped by agent, and the model's effort in another.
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
  let open = $state<"model" | "effort" | null>(null);
  let root: HTMLDivElement;

  const DEFAULT_PROVIDERS: readonly Provider[] = ["claude", "codex"];

  const listed = $derived(listedModel(agents?.find((agent) => agent.provider === provider), model));
  const efforts = $derived(listed ? effortOptions(listed) : []);
  const effortText = $derived(effortShown(listed, effort));

  const isCurrent = (value: Provider, each: AgentModel) => value === provider && each.id === (model ?? listed?.id);

  const groups = $derived(
    (agents ? agents.map((agent) => agent.provider) : DEFAULT_PROVIDERS).map((value) => {
      const agent = agents?.find((each) => each.provider === value);
      const installing = isAgentInstalling(agent?.install);
      // A signed-out one can still be picked: a message checks again, in case it signed in since.
      const reason = agent && (installing || (agent.state !== "ready" && agent.state !== "checking")) ? agentStatusLine(agent).title : null;
      const unavailable = agent?.state === "disabled" || agent?.state === "not_installed" || installing;
      const tooltip =
        agent?.state === "disabled"
          ? `${PROVIDER_LABEL[value]} is off in Settings → Agents`
          : installing
            ? `${PROVIDER_LABEL[value]} is installing`
            : agent?.state === "not_installed"
              ? `${PROVIDER_LABEL[value]} isn't installed`
              : undefined;
      // A hidden model still shows in the thread that runs it.
      const models = unavailable || !agent ? [] : (agent.models ?? []).filter((each) => inPicker(agent, each.id) || isCurrent(value, each));
      // The thread's own model still shows when the CLI no longer lists it.
      const unlisted = value === provider && model && models.length && !models.some((each) => each.id === model) ? [{ id: model, name: model, efforts: [] }] : [];
      return { value, agent, unavailable, reason, tooltip, models: [...models, ...unlisted] };
    }),
  );

  const starred = (agent: AgentStatus, id: string) => !!agent.favoriteModels?.includes(id);
  const favoriteKey = (provider: Provider, id: string) => `${provider}:${id}`;
  // What was in Favorites when the menu opened stays until it closes, so unstarring a row doesn't move the rows under the pointer.
  let kept = $state<string[]>([]);
  // In agent order, then the CLI's, whatever order they were starred in; only what the menu offers anyway.
  const favorites = $derived(
    groups.flatMap(({ agent, models }) =>
      agent ? models.filter((each) => starred(agent, each.id) || kept.includes(favoriteKey(agent.provider, each.id))).map((each) => ({ agent, each })) : [],
    ),
  );

  function pickModel(agent: AgentStatus, picked: AgentModel) {
    open = null;
    if (isCurrent(agent.provider, picked)) return;
    // Another agent's model starts at that agent's effort for new threads; the same agent's keeps its own.
    const from = agent.provider === provider ? effort : agent.newThreads?.effort;
    onSelect({ provider: agent.provider, model: picked.id, effort: keptEffort(picked, from) });
  }

  function closeOnOutside(event: PointerEvent) {
    if (open && !root.contains(event.target as Node)) open = null;
  }

  const trigger = "flex h-7 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
  const menu = "absolute bottom-full left-0 z-50 mb-1.5 rounded-lg border bg-card p-1 shadow-lg shadow-black/10";
  const item = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors enabled:hover:bg-accent";
</script>

{#snippet modelRow(agent: AgentStatus, each: AgentModel, inFavorites: boolean)}
  {@const isStarred = starred(agent, each.id)}
  <div class="group/row flex items-center rounded-md transition-colors hover:bg-accent" role="none">
    <button
      type="button"
      role="menuitemradio"
      aria-checked={isCurrent(agent.provider, each)}
      class="flex h-8 min-w-0 flex-1 items-center gap-2 pr-1 text-sm {inFavorites ? 'pl-2' : 'pl-7.5'}"
      onclick={() => pickModel(agent, each)}
    >
      {#if inFavorites}<ProviderIcon provider={agent.provider} class="size-3.5 shrink-0" />{/if}
      <span class="min-w-0 flex-1 truncate text-left">{each.name}</span>
      {#if isCurrent(agent.provider, each)}<Check class="size-3.5 shrink-0 text-muted-foreground" />{/if}
    </button>
    <button
      type="button"
      class="mr-1 grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground {isStarred
        ? ''
        : 'opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 pointer-coarse:opacity-100'}"
      aria-label="{isStarred ? 'Remove' : 'Add'} {each.name} {isStarred ? 'from' : 'to'} favorites"
      title={isStarred ? "Remove from favorites" : "Add to favorites"}
      onclick={() => onFavorite(agent.provider, each.id, !isStarred)}
    >
      <Star class="size-3.5 {isStarred ? 'fill-current text-warning' : ''}" />
    </button>
  </div>
{/snippet}

<svelte:window onpointerdown={closeOnOutside} onkeydown={(event) => event.key === "Escape" && (open = null)} />

<div class="flex items-center gap-0.5" bind:this={root}>
  <div class="relative">
    <button
      type="button"
      class={trigger}
      aria-haspopup="menu"
      aria-expanded={open === "model"}
      title="Agent and model"
      onclick={() => {
        open = open === "model" ? null : "model";
        kept = agents?.flatMap((agent) => (agent.favoriteModels ?? []).map((id) => favoriteKey(agent.provider, id))) ?? [];
      }}
    >
      <ProviderIcon {provider} class="size-3.5 shrink-0" />
      <span class="max-w-40 truncate">{listed?.name ?? model ?? PROVIDER_LABEL[provider]}</span>
      <ChevronDown class="size-3 shrink-0 opacity-70" />
    </button>
    {#if open === "model"}
      <div class="{menu} max-h-[min(26rem,60vh)] w-64 overflow-y-auto" role="menu" aria-label="Agent and model">
        {#if favorites.length}
          <div role="group" aria-label="Favorites">
            <div class="flex h-7 items-center gap-2 px-2 pt-1 text-xs text-muted-foreground" role="presentation">
              <Star class="size-3.5" />
              Favorites
            </div>
            {#each favorites as { agent, each } (favoriteKey(agent.provider, each.id))}
              {@render modelRow(agent, each, true)}
            {/each}
          </div>
        {/if}
        {#each groups as { value, agent, unavailable, reason, tooltip, models } (value)}
          {#if models.length && agent}
            <div class="flex h-7 items-center gap-2 px-2 pt-1 text-xs text-muted-foreground" role="presentation">
              <ProviderIcon provider={value} class="size-3.5" />
              <span class="flex-1">{PROVIDER_LABEL[value]}</span>
              {#if reason}<span class="text-2xs">{reason}</span>{/if}
            </div>
            {#each models as each (each.id)}
              {@render modelRow(agent, each, false)}
            {/each}
          {:else}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={provider === value}
              disabled={unavailable}
              title={tooltip}
              class="{item} {reason ? 'text-muted-foreground' : ''} {unavailable ? 'opacity-60' : ''}"
              onclick={() => {
                open = null;
                if (value !== provider) onSelect({ provider: value });
              }}
            >
              <ProviderIcon provider={value} class="size-3.5" />
              <span class="flex-1 text-left">{PROVIDER_LABEL[value]}</span>
              {#if reason}<span class="text-2xs">{reason}</span>{/if}
              {#if provider === value}<Check class="size-3.5 text-muted-foreground" />{/if}
            </button>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
  {#if effortText && listed}
    <div class="relative">
      <button
        type="button"
        class={trigger}
        aria-haspopup="menu"
        aria-expanded={open === "effort"}
        title="Effort: more thinking is slower and uses more of your plan"
        onclick={() => (open = open === "effort" ? null : "effort")}
      >
        <Brain class="size-3.5" />
        {effortText}
        <ChevronDown class="size-3 opacity-70" />
      </button>
      {#if open === "effort"}
        <div class="{menu} w-44" role="menu" aria-label="Effort">
          <p class="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">Effort · {listed.name}</p>
          {#each efforts as option (option.value)}
            {@const checked = option.value === (effort ?? listed.defaultEffort ?? "")}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              class={item}
              onclick={() => {
                open = null;
                if (!checked) onSelect({ provider, model: model ?? listed.id, effort: option.value || undefined });
              }}
            >
              <span class="flex-1 text-left">{option.label}</span>
              {#if checked}<Check class="size-3.5 text-muted-foreground" />{/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
