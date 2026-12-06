<script lang="ts" module>
  /** A project a new thread can start in. */
  export interface DraftHeroProject {
    id: string;
    name: string;
    icon: ProjectIcon | null;
  }
</script>

<script lang="ts">
  // T3 Code's new thread headline (apps/web/src/components/chat/DraftHeroHeadline.tsx and DraftHeroProjectHeading.tsx;
  // MIT, see NOTICE): "What should we build in <project>?", the project a picker, and "or start without a project" under
  // it. A thread without a project asks "What should we work on?", with the picker under it reading No project.
  import FolderPlus from "@lucide/svelte/icons/folder-plus";
  import Search from "@lucide/svelte/icons/search";
  import { tick } from "svelte";
  import type { ProjectIcon } from "#shared/protocol.ts";
  import ProjectIconView from "./sidebar/ProjectIcon.svelte";

  let {
    projects,
    current,
    onPick,
    onAddProject,
    onStartWithoutProject,
  }: {
    /** The projects it can move to, in the sidebar's order; the open one among them. */
    projects: DraftHeroProject[];
    /** The open thread's project; null for one without a project. */
    current: DraftHeroProject | null;
    onPick: (projectId: string) => void;
    onAddProject: () => void;
    /** Missing when the server can't start a thread without a project. */
    onStartWithoutProject?: () => void;
  } = $props();

  const ADD = "add-project";
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥⌘N" : "Ctrl+Alt+N";

  let open = $state(false);
  let query = $state("");
  let highlighted = $state(0);
  let trigger: HTMLButtonElement | undefined = $state();
  let popup: HTMLDivElement | undefined = $state();
  let position = $state({ left: 0, top: 0 });

  const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const items = $derived.by(() => {
    const all = [...projects.map((project) => ({ value: project.id, label: project.name, project })), { value: ADD, label: "Add project", project: null }];
    const words = fold(query).split(/\s+/).filter(Boolean);
    // As in T3 Code, a search leaves Add project out.
    return words.length === 0 ? all : all.filter((item) => item.project && words.every((word) => fold(item.label).includes(word)));
  });

  async function show() {
    query = "";
    open = true;
    await tick();
    if (!trigger || !popup) return;
    const rect = trigger.getBoundingClientRect();
    const width = popup.offsetWidth;
    const centered = rect.left + rect.width / 2 - width / 2;
    position = { left: Math.max(8, Math.min(centered, innerWidth - width - 8)), top: rect.bottom + 6 };
    highlighted = Math.max(0, items.findIndex((item) => item.value === current?.id));
    popup.querySelector<HTMLInputElement>("input")?.focus();
  }

  function close(refocus = false) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function choose(item: (typeof items)[number] | undefined) {
    if (!item) return;
    close();
    if (item.value === ADD) onAddProject();
    else if (item.value !== current?.id) onPick(item.value);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) highlighted = (highlighted + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(items[highlighted]);
    }
  }

  $effect(() => {
    void query;
    highlighted = Math.min(highlighted, Math.max(0, items.length - 1));
  });

  function onWindowPointerDown(event: PointerEvent) {
    if (!open) return;
    const target = event.target as Node;
    if (popup?.contains(target) || trigger?.contains(target)) return;
    close();
  }

  const inlineButton =
    "inline-flex min-w-0 max-w-full shrink cursor-pointer items-center font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";
</script>

<svelte:window onpointerdown={onWindowPointerDown} onresize={() => close()} />

{#snippet picker()}
  <button
    bind:this={trigger}
    type="button"
    class="{inlineButton} text-foreground {open ? 'underline' : ''}"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label="Project: {current?.name ?? 'No project'}"
    title={current?.name}
    onclick={() => (open ? close() : void show())}
  >
    <span class="block min-w-0 truncate">{current?.name ?? "No project"}</span>
  </button>
{/snippet}

<div class="flex w-full flex-col items-center">
  {#if current}
    <h2 class="flex w-full flex-wrap items-baseline justify-center gap-x-2 text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">
      <span>What should we build in</span>
      <span class="flex min-w-0 max-w-full items-baseline">{@render picker()}<span>?</span></span>
    </h2>
  {:else}
    <h2 class="w-full text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">What should we work on?</h2>
  {/if}
  <p class="mt-2 flex h-6 w-full items-center justify-center text-sm">
    {#if current}
      {#if onStartWithoutProject}
        <button type="button" class="{inlineButton} text-muted-foreground hover:text-foreground" title={shortcut} onclick={onStartWithoutProject}>
          or start without a project
        </button>
      {/if}
    {:else if projects.length > 0}
      {@render picker()}
    {/if}
  </p>
</div>

{#if open}
  <div
    bind:this={popup}
    class="fixed z-[120] flex max-h-[min(28rem,calc(100vh-4rem))] w-[min(18rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-lg border border-foreground/10 bg-popover text-left text-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
    style="left: {position.left}px; top: {position.top}px"
  >
    <label class="block min-w-0 shrink-0 cursor-text px-3 pt-2.5">
      <span class="relative block -translate-y-px border-b border-border/70 pb-1.5 transition-colors focus-within:border-ring">
        <Search aria-hidden="true" class="pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-muted-foreground/55" />
        <input
          bind:value={query}
          type="text"
          role="combobox"
          aria-label="Search projects"
          aria-expanded="true"
          aria-controls="draft-project-list"
          aria-activedescendant={items[highlighted] ? `draft-project-${highlighted}` : undefined}
          placeholder="Search projects..."
          onkeydown={onKeydown}
          class="h-6.5 w-full bg-transparent ps-5 text-sm leading-6.5 outline-none placeholder:text-muted-foreground/70"
        />
      </span>
    </label>
    {#if items.length === 0}
      <p class="px-3 py-2 text-xs font-medium text-muted-foreground">No matching projects.</p>
    {/if}
    <ul id="draft-project-list" role="listbox" aria-label="Projects" class="min-h-0 overflow-y-auto p-1">
      {#each items as item, index (item.value)}
        <!-- The keys go through the search field, as in a combobox. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="draft-project-{index}"
          role="option"
          aria-selected={item.value === current?.id}
          data-highlighted={index === highlighted || undefined}
          class="flex min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm outline-none select-none hover:bg-foreground/[0.09] data-highlighted:bg-foreground/[0.09]"
          onpointermove={() => (highlighted = index)}
          onclick={() => choose(item)}
        >
          {#if item.project}
            <ProjectIconView icon={item.project.icon} name={item.project.name} class="size-4 shrink-0" />
          {:else}
            <FolderPlus class="size-4 shrink-0 text-muted-foreground" />
          {/if}
          <span class="min-w-0 truncate">{item.label}</span>
        </li>
      {/each}
    </ul>
  </div>
{/if}
