<script lang="ts">
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ShieldCheck from "@lucide/svelte/icons/shield-check";
  import ShieldOff from "@lucide/svelte/icons/shield-off";
  import Square from "@lucide/svelte/icons/square";
  import type { AgentStatus, ApprovalMode, ContextUsage, FollowUp, ModelSelection, Provider } from "#shared/protocol.ts";
  import { formatTokens } from "#lib/context.ts";
  import { MODIFIER, withModifier } from "#lib/keys.ts";
  import { PROVIDER_LABEL } from "#lib/labels.ts";
  import ContextMeter from "./ContextMeter.svelte";
  import ModelPicker from "./ModelPicker.svelte";

  let {
    draft = $bindable(),
    provider,
    model,
    effort,
    agents,
    approvalMode,
    busy,
    followUp,
    canSend,
    context,
    compactChip,
    onSend,
    onStop,
    onSelectProvider,
    onFavoriteModel,
    onSetApprovalMode,
    onCompact,
    onToggleCompactChip,
    chat = false,
  }: {
    draft: string;
    provider: Provider;
    model?: string | null;
    effort?: string | null;
    agents?: AgentStatus[];
    approvalMode: ApprovalMode;
    busy: boolean;
    /** What sending does while the agent works; the modifier key does the other. */
    followUp: FollowUp;
    canSend: boolean;
    context: ContextUsage | null;
    /** Shown when Claude's cache has expired on a big chat: "compact" summarizes before sending. */
    compactChip: "compact" | "full" | null;
    onSend: (mode: FollowUp) => void;
    onStop: () => void;
    onSelectProvider: (selection: ModelSelection) => void;
    onFavoriteModel: (provider: Provider, model: string, favorite: boolean) => void;
    onSetApprovalMode: (mode: ApprovalMode) => void;
    /** A thread without a project, where the agent edits nothing. */
    chat?: boolean;
    onCompact: () => void;
    onToggleCompactChip: () => void;
  } = $props();

  let textarea: HTMLTextAreaElement;
  export const focus = () => textarea.focus();

  const asking = $derived(approvalMode === "ask");
  const other = $derived<FollowUp>(followUp === "steer" ? "queue" : "steer");

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing) return;
    // Shift + Enter is a new line; with the modifier too, it sends doing the other thing, as in T3 Code.
    const flip = event.shiftKey && withModifier(event);
    if (event.shiftKey && !flip) return;
    event.preventDefault();
    if (canSend) onSend(flip ? other : followUp);
  }
</script>

<div class="relative rounded-2xl border border-composer-outline bg-card shadow-composer dark:shadow-none">
  <textarea
    bind:this={textarea}
    bind:value={draft}
    onkeydown={onKeydown}
    rows="2"
    placeholder={busy ? `Tell ${PROVIDER_LABEL[provider]} what to change…` : chat ? `Ask ${PROVIDER_LABEL[provider]} anything…` : `Ask ${PROVIDER_LABEL[provider]} to edit…`}
    class="field-sizing-content block max-h-64 min-h-16 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[0.9375rem] leading-relaxed outline-none placeholder:text-muted-foreground/70"
  ></textarea>
  <div class="flex items-center gap-1 px-2 pb-2">
    <ModelPicker {provider} {model} {effort} {agents} onSelect={onSelectProvider} onFavorite={onFavoriteModel} />
    <span class="mx-0.5 h-4 w-px bg-border"></span>
    <button
      type="button"
      class="flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-60"
      title={asking
        ? provider === "codex"
          ? "Supervised: Resolve changes wait for your OK. Codex's shell commands and file edits run sandboxed in the project folder. Click for full access."
          : "Supervised: changes and scripts wait for your OK. Click for full access."
        : "Full access: changes run without asking, but deletions wait for your OK. The project is backed up first, and the edit history keeps every version. Click to approve changes first."}
      onclick={() => onSetApprovalMode(asking ? "auto" : "ask")}
    >
      {#if asking}
        <ShieldCheck class="size-3.5" />
        Supervised
      {:else}
        <ShieldOff class="size-3.5" />
        Full access
      {/if}
    </button>
    <div class="flex-1"></div>
    {#if context}
      <ContextMeter {context} canCompact={provider === "claude" && !busy} {onCompact} />
    {/if}
    {#if compactChip && context && !busy}
      <button
        type="button"
        class="flex h-7 items-center rounded-full border px-2.5 text-xs transition-colors hover:bg-accent {compactChip === 'compact'
          ? 'text-foreground'
          : 'text-muted-foreground'}"
        title={compactChip === "compact"
          ? `Claude's cache has expired. Sending summarizes the chat (${formatTokens(context.usedTokens)} tokens) first, so it isn't all reread. Click to send the full chat instead.`
          : "Sends the full chat. Click to summarize it first."}
        onclick={onToggleCompactChip}
      >
        {compactChip === "compact" ? "Compact" : "Full"}
      </button>
    {/if}
    {#if !busy || canSend}
      <span class="group relative flex">
        <button
          type="button"
          class="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-30"
          aria-label={!busy ? "Send" : followUp === "steer" ? "Steer message" : "Queue message"}
          disabled={!canSend}
          onclick={(event) => onSend(withModifier(event) ? other : followUp)}
        >
          <ArrowUp class="size-4" strokeWidth={2.5} />
        </button>
        {#if busy}
          {@render tip(`Click to ${followUp}, ${MODIFIER}-click to ${other}`)}
        {/if}
      </span>
    {/if}
    {#if busy}
      <span class="group relative flex">
        <button
          type="button"
          class="flex size-8 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85"
          aria-label="Interrupt"
          onclick={onStop}
        >
          <Square class="size-3 fill-current" />
        </button>
        {@render tip("Interrupt")}
      </span>
    {/if}
  </div>
</div>

<!-- Shown at once, unlike a title: the shortcut is the point. -->
{#snippet tip(text: string)}
  <span
    role="tooltip"
    class="pointer-events-none absolute right-0 bottom-full z-50 mb-1.5 hidden rounded-md border bg-card px-2 py-1 text-xs whitespace-nowrap text-foreground shadow-lg shadow-black/10 group-hover:block group-has-focus-visible:block"
  >
    {text}
  </span>
{/snippet}
