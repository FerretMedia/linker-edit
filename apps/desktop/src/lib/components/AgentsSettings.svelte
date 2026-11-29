<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import { isAgentInstalling, type AgentInstall, type AgentStatus, type ClientMessage, type Provider } from "#shared/protocol.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import { effortOptions, inPicker, keptEffort, listedModel, startingModel } from "#lib/models.ts";
  import { agentInstallProgress, agentStatusLine, agentUpdateVersion } from "#lib/settings.ts";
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
    agents.find((agent) => agent.provider === picked) ??
      agents.find((agent) => agent.state === "signed_out" || agent.state === "error" || agent.install?.phase === "error") ??
      agents[0]!,
  );
  const selectedLabel = $derived(PROVIDER_LABEL[selected.provider]);
  // What new threads on it start with, set here; the model is the CLI's default until one is picked.
  const newModel = $derived(selected.newThreads?.model);
  const newEffort = $derived(selected.newThreads?.effort);
  const defaultModel = $derived(listedModel(selected, newModel));
  const hiddenCount = $derived(selected.models?.filter((each) => !inPicker(selected, each.id)).length ?? 0);
  const installing = $derived(isAgentInstalling(selected.install));
  const updateVersion = $derived(agentUpdateVersion(selected.install));

  let confirmRemove = $state<Provider | null>(null);
  $effect(() => {
    if (confirmRemove && (confirmRemove !== selected.provider || !selected.install?.canRemove || installing)) {
      confirmRemove = null;
    }
  });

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
    if (installing) return "Installing…";
    if (state === "disabled") return `Off: ${selectedLabel} can't be picked, and threads on it can't send until you turn it on.`;
    if (state === "checking") return "Checking…";
    if (state === "error") return `${message ?? `${selectedLabel} couldn't start.`} ${checked(selected)}`;
    if (state === "signed_out" || state === "not_installed") return checked(selected);
    const who = [account?.email && `Signed in as ${account.email}`, account?.plan].filter(Boolean).join(" · ");
    return `${who ? `${who}. ` : ""}${checked(selected)}`;
  });

  const runtimeDescription = $derived.by(() => {
    const install = selected.install;
    if (!install || isAgentInstalling(install)) return undefined;
    if (install.installedVersion) {
      const base = `Managed copy (v${install.installedVersion}).`;
      return updateVersion ? `${base} Update to v${updateVersion} available.` : base;
    }
    if (!install.canInstall) return install.message ?? "Automatic installation isn't available for this computer.";
    if (selected.state === "disabled") return "Not installed.";
    return selected.version ? `Using agy on PATH (v${selected.version}).` : "Using agy on PATH.";
  });

  let copied = $state<string | null>(null);
  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
    setTimeout(() => (copied = null), 1500);
  }

  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50";
  const select = "block h-8 w-full max-w-64 rounded-md border bg-transparent px-2.5 text-sm outline-none focus:border-primary";
  const primaryButton = "h-8 rounded-md bg-primary px-3 text-xs whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50";
</script>

{#snippet icon(provider: Provider)}
  <span class="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
    <ProviderIcon {provider} class="size-4" />
  </span>
{/snippet}

{#snippet command(text: string)}
  <div class="flex items-center gap-2 rounded-md border bg-muted py-1 pr-1 pl-3">
    <code class="min-w-0 flex-1 font-mono text-xs break-all select-all">{text}</code>
    <button
      type="button"
      class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      aria-label="Copy command"
      title="Copy command"
      onclick={() => copy(text)}
    >
      {#if copied === text}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
    </button>
  </div>
{/snippet}

{#snippet version(agent: AgentStatus)}
  {#if agent.version}<code class="font-mono text-2xs text-muted-foreground">v{agent.version}</code>{/if}
{/snippet}

{#snippet progressBar(install: AgentInstall)}
  {@const indeterminate = install.phase !== "downloading" || install.percent === null}
  <div class="mt-2 h-1 overflow-hidden rounded-full bg-border">
    <div
      class="h-full rounded-full bg-primary transition-[width] {indeterminate ? 'w-1/3 animate-pulse' : ''}"
      style:width={indeterminate ? undefined : `${install.percent}%`}
    ></div>
  </div>
{/snippet}

{#snippet confirmRemoveActions()}
  <button
    type="button"
    class="{button} text-destructive"
    onclick={() => {
      confirmRemove = null;
      send({ type: "remove_agent_install", provider: selected.provider });
    }}
  >
    Remove?
  </button>
  <button type="button" class={button} onclick={() => (confirmRemove = null)}>Cancel</button>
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
          {#if selected.install && installing}
            <p class="flex items-center gap-2 text-sm">
              <span class="size-2 shrink-0 rounded-full bg-warning"></span>
              Installing
            </p>
            <div>
              <p class="text-xs text-muted-foreground tabular-nums">{agentInstallProgress(selected.install)}</p>
              {@render progressBar(selected.install)}
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <button type="button" class={button} onclick={() => send({ type: "cancel_agent_install", provider: selected.provider })}>Cancel</button>
            </div>
          {:else if selected.install?.phase === "error"}
            <p class="flex items-center gap-2 text-sm">
              <span class="size-2 shrink-0 rounded-full bg-destructive"></span>
              Install failed
            </p>
            <p class="text-xs text-destructive">{selected.install.message ?? `Couldn't install ${selectedLabel}. Try again.`}</p>
            {#if selected.install.canInstall || selected.install.canRemove}
              <div class="mt-1 flex flex-wrap items-center gap-2">
                {#if confirmRemove === selected.provider}
                  {@render confirmRemoveActions()}
                {:else}
                  {#if selected.install.canInstall}
                    <button type="button" class={primaryButton} onclick={() => send({ type: "install_agent", provider: selected.provider })}>Retry install</button>
                  {/if}
                  {#if selected.install.canRemove}
                    <button type="button" class={button} onclick={() => (confirmRemove = selected.provider)}>Remove</button>
                  {/if}
                {/if}
              </div>
            {/if}
          {:else if selected.install?.canInstall}
            <p class="flex items-center gap-2 text-sm">
              <span class="size-2 shrink-0 rounded-full bg-muted-foreground"></span>
              Not installed
            </p>
            <p class="text-xs text-muted-foreground">
              {selectedLabel} isn't installed{computer ? ` on ${computer}` : " on this computer"} yet. Install it to run {selectedLabel} threads.
            </p>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              {#if confirmRemove === selected.provider}
                {@render confirmRemoveActions()}
              {:else}
                <button type="button" class={primaryButton} onclick={() => send({ type: "install_agent", provider: selected.provider })}>
                  Install {selectedLabel}
                </button>
                {#if selected.install.canRemove}
                  <button type="button" class={button} onclick={() => (confirmRemove = selected.provider)}>Remove</button>
                {/if}
              {/if}
            </div>
          {:else}
            <p class="flex items-center gap-2 text-sm">
              <span class="size-2 shrink-0 rounded-full bg-muted-foreground"></span>
              Not installed
            </p>
            <p class="text-xs text-muted-foreground">
              {#if selected.install?.message}
                {selected.install.message}
              {:else}
                {selectedLabel} isn't installed{computer ? ` on ${computer}` : " on this computer"} yet.
              {/if}
              Install the <code class="font-mono text-2xs">agy</code> CLI so it's on PATH, or set
              <code class="font-mono text-2xs">antigravity</code> in <code class="font-mono text-2xs">linker-edit.config.json</code>, then check again.
            </p>
            {#if selected.install?.canRemove}
              <div class="mt-1 flex flex-wrap items-center gap-2">
                {#if confirmRemove === selected.provider}
                  {@render confirmRemoveActions()}
                {:else}
                  <button type="button" class={button} onclick={() => (confirmRemove = selected.provider)}>Remove</button>
                {/if}
              </div>
            {/if}
          {/if}
        </div>
      {:else if selected.state === "signed_out"}
        <div class="flex flex-col gap-2 p-4">
          <p class="flex items-center gap-2 text-sm">
            <span class="size-2 shrink-0 rounded-full bg-destructive"></span>
            Signed out
          </p>
          <p class="text-xs text-muted-foreground">
            {selectedLabel} threads can't start until you sign in. Run this in a terminal{computer ? ` on ${computer}` : ""}, then check again:
          </p>
          {@render command(selected.signIn)}
          {#if selected.signInFullPath}
            <p class="mt-1 text-xs text-muted-foreground">
              Or, without <code class="font-mono text-2xs">{selected.signIn.split(" ")[0]}</code> on PATH, sign in the copy Linker-Edit runs:
            </p>
            {@render command(selected.signInFullPath)}
          {/if}
        </div>
      {/if}
      {#if selected.install && selected.state !== "not_installed"}
        {@const install = selected.install}
        <SettingsRow label="Runtime" description={runtimeDescription}>
          {#snippet detail()}
            {#if installing}
              <p class="mt-0.5 text-xs text-muted-foreground tabular-nums">{agentInstallProgress(install)}</p>
              {@render progressBar(install)}
              <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <button type="button" class={button} onclick={() => send({ type: "cancel_agent_install", provider: selected.provider })}>Cancel</button>
              </div>
            {:else}
              {#if install.phase === "error" && install.message}
                <p class="mt-1 text-xs text-destructive">{install.message}</p>
              {/if}
              {#if install.canInstall || install.canRemove}
                <div class="mt-2.5 flex flex-wrap items-center gap-2">
                  {#if confirmRemove === selected.provider}
                    {@render confirmRemoveActions()}
                  {:else}
                    {#if install.canInstall}
                      {#if install.phase === "error"}
                        <button type="button" class={primaryButton} onclick={() => send({ type: "install_agent", provider: selected.provider })}>Retry install</button>
                      {:else if install.installedVersion && updateVersion}
                        <button type="button" class={primaryButton} onclick={() => send({ type: "install_agent", provider: selected.provider })}>
                          Update to v{updateVersion}
                        </button>
                      {:else if install.installedVersion}
                        <button type="button" class={button} onclick={() => send({ type: "install_agent", provider: selected.provider })}>Reinstall</button>
                      {:else if selected.state === "disabled"}
                        <button type="button" class={primaryButton} onclick={() => send({ type: "install_agent", provider: selected.provider })}>
                          Install {selectedLabel}
                        </button>
                      {:else}
                        <button type="button" class={button} onclick={() => send({ type: "install_agent", provider: selected.provider })}>Install managed copy</button>
                      {/if}
                    {/if}
                    {#if install.canRemove}
                      <button type="button" class={button} onclick={() => (confirmRemove = selected.provider)}>Remove</button>
                    {/if}
                  {/if}
                </div>
              {/if}
            {/if}
          {/snippet}
        </SettingsRow>
      {/if}
      <SettingsRow label="Status" description={statusText}>
        <button
          type="button"
          class="{button} flex items-center gap-1.5"
          disabled={selected.state === "checking" || selected.state === "disabled" || installing}
          onclick={() => send({ type: "check_agents" })}
        >
          <RefreshCw class="size-3.5 {selected.state === 'checking' ? 'animate-spin' : ''}" />
          Check again
        </button>
      </SettingsRow>
      <!-- Older Linker-Edits list no models. -->
      {#if selected.models && selected.state !== "not_installed"}
        <!-- Each control below its words: this pane is narrow, and an agent can offer six efforts. -->
        <SettingsRow
          label="Model"
          description={selected.models.length
            ? `For new ${selectedLabel} threads. Each thread can pick its own.`
            : selected.state === "signed_out"
              ? `Sign in to see ${selectedLabel}'s models.`
              : `Check again to see ${selectedLabel}'s models.`}
        >
          {#snippet detail()}
            {#if selected.models?.length}
              <select
                class="{select} mt-2.5"
                aria-label="Model for new {selectedLabel} threads"
                value={newModel ?? defaultModel?.id}
                onchange={(event) => {
                  const model = event.currentTarget.value;
                  const picked = selected.models?.find((each) => each.id === model);
                  send({ type: "set_agent_defaults", provider: selected.provider, model, effort: keptEffort(picked, newEffort) });
                }}
              >
                {#each selected.models as each (each.id)}
                  <option value={each.id}>{each.name}</option>
                {/each}
                <!-- Still shown, and still run, after the CLI stopped listing it. -->
                {#if newModel && !defaultModel}
                  <option value={newModel}>{newModel}</option>
                {/if}
              </select>
            {/if}
          {/snippet}
        </SettingsRow>
        {#if defaultModel?.efforts.length}
          <SettingsRow label="Effort" description="More thinking is slower and uses more of your plan.">
            {#snippet detail()}
              <select
                class="{select} mt-2.5"
                aria-label="Effort for new {selectedLabel} threads"
                value={newEffort ?? defaultModel.defaultEffort ?? ""}
                onchange={(event) =>
                  send({
                    type: "set_agent_defaults",
                    provider: selected.provider,
                    model: newModel ?? defaultModel.id,
                    effort: event.currentTarget.value || undefined,
                  })}
              >
                {#each effortOptions(defaultModel) as option (option.value)}
                  <option value={option.value}>{option.label}</option>
                {/each}
              </select>
            {/snippet}
          </SettingsRow>
        {/if}
        {#if selected.models.length}
          <SettingsRow
            label="Models in the picker"
            description="{selected.models.length - hiddenCount} shown · {hiddenCount} hidden. A thread already on a hidden model keeps it."
          >
            {#snippet detail()}
              <ul class="mt-2.5">
                {#each selected.models ?? [] as each (each.id)}
                  {@const starts = each.id === startingModel(selected)}
                  {@const shown = inPicker(selected, each.id)}
                  <li class="flex items-center gap-3 py-1.5">
                    <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 text-sm {shown ? '' : 'text-muted-foreground'}">
                      {each.name}
                      <code class="font-mono text-2xs break-all text-muted-foreground">{each.id}</code>
                    </span>
                    {#if starts}
                      <span class="rounded border px-1 text-2xs leading-4 text-muted-foreground">default</span>
                    {/if}
                    <span title={starts ? `New ${selectedLabel} threads start with it, so it stays in the picker.` : undefined}>
                      <Switch
                        label="Show {each.name} in the picker"
                        checked={shown}
                        disabled={starts}
                        onChange={(show) => send({ type: "set_model_hidden", provider: selected.provider, model: each.id, hidden: !show })}
                      />
                    </span>
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SettingsRow>
        {/if}
      {/if}
    </div>
  </div>
</SettingsGroup>
