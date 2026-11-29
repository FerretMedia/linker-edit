<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import type { AgentStatus, Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { agentStatusLine } from "#lib/settings.ts";
  import ClaudeIcon from "./ClaudeIcon.svelte";
  import OpenAIIcon from "./OpenAIIcon.svelte";

  let {
    provider,
    agents,
    onSelect,
  }: {
    provider: Provider;
    /** Missing from older servers. */
    agents?: AgentStatus[];
    onSelect: (provider: Provider) => void;
  } = $props();
  let open = $state(false);
  let root: HTMLDivElement;

  const choices = $derived(
    (["claude", "codex"] as const).map((value) => {
      const agent = agents?.find((each) => each.provider === value);
      // A signed-out one can still be picked: a message checks again, in case it signed in since.
      const reason = agent && agent.state !== "ready" && agent.state !== "checking" ? agentStatusLine(agent).title : null;
      return { value, off: agent?.state === "disabled", reason };
    }),
  );

  function closeOnOutside(event: PointerEvent) {
    if (open && !root.contains(event.target as Node)) open = false;
  }
</script>

<svelte:window onpointerdown={closeOnOutside} onkeydown={(event) => event.key === "Escape" && (open = false)} />

{#snippet providerIcon(value: Provider)}
  {#if value === "claude"}
    <ClaudeIcon class="size-3.5" />
  {:else}
    <OpenAIIcon class="size-3.5" />
  {/if}
{/snippet}

<div class="relative" bind:this={root}>
  <button
    type="button"
    class="flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    {@render providerIcon(provider)}
    {PROVIDER_LABEL[provider]}
    <ChevronDown class="size-3 opacity-70" />
  </button>
  {#if open}
    <div
      class="absolute bottom-full left-0 z-50 mb-1.5 w-52 rounded-lg border bg-card p-1 shadow-lg shadow-black/10"
      role="menu"
    >
      {#each choices as { value, off, reason } (value)}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={provider === value}
          disabled={off}
          title={off ? `${PROVIDER_LABEL[value]} is off in Settings → Agents` : undefined}
          class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors enabled:hover:bg-accent {reason ? 'text-muted-foreground' : ''} {off ? 'opacity-60' : ''}"
          onclick={() => {
            open = false;
            if (value !== provider) onSelect(value);
          }}
        >
          {@render providerIcon(value)}
          <span class="flex-1 text-left">{PROVIDER_LABEL[value]}</span>
          {#if reason}
            <span class="text-2xs">{reason}</span>
          {/if}
          {#if provider === value}
            <Check class="size-3.5 text-muted-foreground" />
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>
