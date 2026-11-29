<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import type { AgentStatus, ClientMessage, Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { agentStatusLine } from "#lib/settings.ts";
  import { relativeTime } from "#lib/sidebar.ts";
  import ProviderIcon from "./ProviderIcon.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import Switch from "./Switch.svelte";

  // Like T3 Code's Settings → Providers: each agent with its switch, and the one picked in detail beside them.
  let {
    agents,
    computer,
    send,
  }: {
    agents: AgentStatus[];
    /** The computer these agents are on, when it isn't the one in front of the user. */
    computer: string | null;
    send: (message: ClientMessage) => void;
  } = $props();

  let picked = $state<Provider | null>(null);
  // Opens on the first agent that needs attention (signed out or errored), not an uninstalled optional one.
  const selected = $derived(
    agents.find((agent) => agent.provider === picked) ?? agents.find((agent) => agent.state === "signed_out" || agent.state === "error") ?? agents[0]!,
  );
  const isLastOn = (agent: AgentStatus) => {
    if (agent.state === "disabled") return false;
    const others = agents.filter((each) => each.provider !== agent.provider && each.state !== "disabled");
    if (others.length === 0) return true;
    return agent.state !== "not_installed" && !others.some((each) => each.state !== "not_installed");
  };

  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
  const checked = (agent: AgentStatus) => {
    if (!agent.checkedAt) return "";
    const ago = relativeTime(agent.checkedAt, now);
    return ago === "now" ? "Checked just now." : `Checked ${ago} ago.`;
  };

  const statusText = $derived.by(() => {
    const { state, account, message } = selected;
    const label = PROVIDER_LABEL[selected.provider];
    if (state === "disabled") return `Off: ${label} can't be picked, and threads on it can't send until you turn it on.`;
    if (state === "checking") return "Checking…";
    if (state === "error") return `${message ?? `${label} couldn't start.`} ${checked(selected)}`;
    if (state === "signed_out" || state === "not_installed") return checked(selected);
    const who = [account?.email && `Signed in as ${account.email}`, account?.plan].filter(Boolean).join(" · ");
    return `${who ? `${who}. ` : ""}${checked(selected)}`;
  });

  let copied = $state(false);
  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50";
</script>

{#snippet icon(provider: Provider)}
  <span class="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
    <ProviderIcon {provider} class="size-4" />
  </span>
{/snippet}

{#snippet version(agent: AgentStatus)}
  {#if agent.version}<code class="font-mono text-2xs text-muted-foreground">v{agent.version}</code>{/if}
{/snippet}

<SettingsGroup title="Agents">
  <div class="flex flex-col overflow-hidden rounded-xl md:flex-row">
    <ul class="flex flex-col divide-y border-b md:w-72 md:shrink-0 md:border-r md:border-b-0">
      {#each agents as agent (agent.provider)}
        {@const line = agentStatusLine(agent)}
        {@const label = PROVIDER_LABEL[agent.provider]}
        {@const lastOn = isLastOn(agent)}
        <li class="flex items-center gap-3 pr-4 {agent.provider === selected.provider ? 'bg-accent' : ''} {agent.state === 'disabled' ? 'text-muted-foreground' : ''}">
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left"
            aria-current={agent.provider === selected.provider ? "true" : undefined}
            onclick={() => (picked = agent.provider)}
          >
            {@render icon(agent.provider)}
            <span class="min-w-0">
              <span class="flex items-baseline gap-1.5 text-sm">{label} {@render version(agent)}</span>
              <span class="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span class="size-1.5 shrink-0 rounded-full {line.tone}"></span>
                <span class="truncate">{line.title}</span>
              </span>
            </span>
          </button>
          <span title={lastOn ? `${label} is the only agent that's on, so it stays on.` : undefined}>
            <Switch
              label="{label} on"
              checked={agent.state !== "disabled"}
              disabled={lastOn}
              onChange={(enabled) => send({ type: "set_agent_enabled", provider: agent.provider, enabled })}
            />
          </span>
        </li>
      {/each}
    </ul>

    <div class="min-w-0 flex-1 divide-y">
      <div class="flex items-center gap-3 p-4">
        {@render icon(selected.provider)}
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-medium">{PROVIDER_LABEL[selected.provider]}</h3>
          {#if selected.bundled !== undefined}
            <p class="text-xs text-muted-foreground">
              {selected.bundled ? "Comes with Linker-Edit." : "Installed separately."}
            </p>
          {/if}
        </div>
        {@render version(selected)}
      </div>
      {#if selected.state === "not_installed"}
        <div class="flex flex-col gap-2 p-4">
          <p class="flex items-center gap-2 text-sm">
            <span class="size-2 shrink-0 rounded-full bg-muted-foreground"></span>
            Not installed
          </p>
          <p class="text-xs text-muted-foreground">
            {PROVIDER_LABEL[selected.provider]} isn't installed{computer ? ` on ${computer}` : " on this computer"} yet. Install the
            <code class="font-mono text-2xs">agy</code> CLI so it's on PATH, or set
            <code class="font-mono text-2xs">antigravity</code> in <code class="font-mono text-2xs">linker-edit.config.json</code>, then check again.
          </p>
        </div>
      {:else if selected.state === "signed_out"}
        <div class="flex flex-col gap-2 p-4">
          <p class="flex items-center gap-2 text-sm">
            <span class="size-2 shrink-0 rounded-full bg-destructive"></span>
            Signed out
          </p>
          <p class="text-xs text-muted-foreground">
            {PROVIDER_LABEL[selected.provider]} threads can't start until you sign in. Run this in a terminal{computer ? ` on ${computer}` : ""}, then check again:
          </p>
          <div class="flex items-center gap-2 rounded-md border bg-muted py-1 pr-1 pl-3">
            <code class="min-w-0 flex-1 font-mono text-xs break-all select-all">{selected.signIn}</code>
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="Copy command"
              title="Copy command"
              onclick={() => copy(selected.signIn)}
            >
              {#if copied}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
            </button>
          </div>
        </div>
      {/if}
      <SettingsRow label="Status" description={statusText}>
        <button
          type="button"
          class="{button} flex items-center gap-1.5"
          disabled={selected.state === "checking" || selected.state === "disabled"}
          onclick={() => send({ type: "check_agents" })}
        >
          <RefreshCw class="size-3.5 {selected.state === 'checking' ? 'animate-spin' : ''}" />
          Check again
        </button>
      </SettingsRow>
    </div>
  </div>
</SettingsGroup>
