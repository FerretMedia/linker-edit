<script lang="ts">
  import Moon from "@lucide/svelte/icons/moon";
  import Sun from "@lucide/svelte/icons/sun";
  import { THEME_CARDS, type ThemePreview } from "#lib/theme.ts";

  // T3 Code's theme library (ThemeSettings.tsx, ThemePreviewCircles.tsx): each theme's light and dark side as a
  // blurred blend of its canvas, focus and action colors, the picked one's ringed.
  let { value, onChange }: { value: string; onChange: (id: string) => void } = $props();

  const MODES = [
    {
      mode: "light",
      icon: Sun,
      base: "#ffffff",
      edge: "inset 0 0 0 1px rgb(0 0 0 / 0.10), 0 1px 2px rgb(0 0 0 / 0.08)",
      focusAt: "72% 22%",
      actionAt: "18% 82%",
      focusMiddle: 72,
    },
    {
      mode: "dark",
      icon: Moon,
      base: "#09090b",
      edge: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 1px 2px rgb(0 0 0 / 0.18)",
      focusAt: "28% 78%",
      actionAt: "82% 18%",
      focusMiddle: 62,
    },
  ] as const;

  function blend(colors: ThemePreview, { base, focusAt, actionAt, focusMiddle }: (typeof MODES)[number]) {
    return [
      `background-color: color-mix(in oklab, ${colors.canvas} 80%, ${base})`,
      `background-image: radial-gradient(circle at ${focusAt} in oklab, ${colors.focus} 0%, color-mix(in oklab, ${colors.focus} ${focusMiddle}%, transparent) 28%, transparent 58%), radial-gradient(circle at ${actionAt} in oklab, color-mix(in oklab, ${colors.messageAction} 45%, transparent) 0%, transparent 55%)`,
    ].join("; ");
  }
</script>

<div class="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
  {#each THEME_CARDS as card (card.id)}
    {@const picked = card.id === value}
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      class="flex flex-col items-center gap-2 rounded-xl border border-border/70 bg-card/60 px-2 pt-3 pb-2.5 outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3"
      onclick={() => !picked && onChange(card.id)}
    >
      <span class="flex" aria-hidden="true">
        {#each MODES as spec (spec.mode)}
          <span class="relative rounded-full p-1">
            <span class="relative block size-12 overflow-hidden rounded-full border-2 border-background" style:box-shadow={spec.edge}>
              <span class="absolute inset-0 scale-110 rounded-full blur-[3px]" style={blend(card[spec.mode], spec)}></span>
            </span>
            {#if picked}
              <span class="absolute inset-0 rounded-full ring-2 ring-ring ring-inset"></span>
              <span class="absolute right-0 bottom-0 flex size-4 items-center justify-center rounded-full border border-border/70 bg-background text-foreground shadow-sm">
                <spec.icon class="size-2.5" />
              </span>
            {/if}
          </span>
        {/each}
      </span>
      <span class="text-xs {picked ? 'font-medium text-foreground' : 'text-muted-foreground'}">{card.label}</span>
    </button>
  {/each}
</div>
