<script lang="ts">
  import type { Provider } from "#shared/protocol.ts";
  import AntigravityIcon from "./AntigravityIcon.svelte";
  import ClaudeIcon from "./ClaudeIcon.svelte";
  import OpenAIIcon from "./OpenAIIcon.svelte";

  let { provider, class: className = "" }: { provider: Provider; class?: string } = $props();
</script>

{#if provider === "claude"}
  <ClaudeIcon class={className} />
{:else if provider === "codex"}
  <OpenAIIcon class={className} />
{:else}
  <AntigravityIcon class={className} />
{/if}
