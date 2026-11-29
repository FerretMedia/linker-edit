<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { isAgentInstalling, type AgentStatus, type Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { agentStatusLine } from "#lib/settings.ts";
  import ProviderIcon from "./ProviderIcon.svelte";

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

  const DEFAULT_PROVIDERS: readonly Provider[] = ["claude", "codex"];

  const choices = $derived(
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
      return { value, unavailable, reason, tooltip };
    }),
  );

  function closeOnOutside(event: PointerEvent) {
    if (open && !root.contains(event.target as Node)) open = false;
  }
</script>

<svelte:window onpointerdown={closeOnOutside} onkeydown={(event) => event.key === "Escape" && (open = false)} />

<div class="relative" bind:this={root}>
  <button
    type="button"
    class="flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    <ProviderIcon {provider} class="size-3.5" />
    {PROVIDER_LABEL[provider]}
    <ChevronDown class="size-3 opacity-70" />
  </button>
  {#if open}
    <div
      class="absolute bottom-full left-0 z-50 mb-1.5 w-56 rounded-lg border bg-card p-1 shadow-lg shadow-black/10"
      role="menu"
    >
      {#each choices as { value, unavailable, reason, tooltip } (value)}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={provider === value}
          disabled={unavailable}
          title={tooltip}
          class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors enabled:hover:bg-accent {reason ? 'text-muted-foreground' : ''} {unavailable ? 'opacity-60' : ''}"
          onclick={() => {
            open = false;
            if (value !== provider) onSelect(value);
          }}
        >
          <ProviderIcon provider={value} class="size-3.5" />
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
