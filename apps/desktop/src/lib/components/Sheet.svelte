<script lang="ts">
  import type { Snippet } from "svelte";

  // Slides in over the chat from one side, like T3 Code's sheets. It stays mounted while closed, so what it holds,
  // such as the sidebar's shortcuts and read marks, keeps working.
  let {
    side,
    open,
    label,
    onClose,
    children,
  }: { side: "left" | "right"; open: boolean; label: string; onClose: () => void; children: Snippet } = $props();

  function onKeydown(event: KeyboardEvent) {
    // A search field or a dialog inside takes its own Escape first.
    if (open && event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) onClose();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- Open, it takes clicks even over the title bar; closed, it hides once it has slid out. -->
<div class="fixed inset-0 z-40 transition-[visibility] duration-200 {open ? '[-webkit-app-region:no-drag]' : 'pointer-events-none invisible'}">
  <button
    type="button"
    tabindex="-1"
    aria-label="Close {label}"
    class="absolute inset-0 bg-black/40 transition-opacity duration-200 motion-reduce:transition-none {open ? '' : 'opacity-0'}"
    onclick={onClose}
  ></button>
  <!-- translate-none while open: a translate would move the sidebar's fixed menus with it. The left one leaves a strip
       to tap; the right one fills a phone, and is a title bar row of its own, so Windows' and Linux's window buttons
       leave room in its header. -->
  <div
    role="dialog"
    aria-label={label}
    class="absolute inset-y-0 flex shadow-xl transition-transform duration-200 ease-out motion-reduce:transition-none *:max-w-full {side === 'left'
      ? 'left-0 max-w-[calc(100%-3rem)]'
      : 'title-bar-row right-0 max-w-full max-sm:left-0 max-sm:*:w-full'} {open ? 'translate-none' : side === 'left' ? '-translate-x-full' : 'translate-x-full'}"
  >
    {@render children()}
  </div>
</div>
