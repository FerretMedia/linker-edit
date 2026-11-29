<script lang="ts">
  import { untrack } from "svelte";
  import Cloud from "@lucide/svelte/icons/cloud";
  import HardDrive from "@lucide/svelte/icons/hard-drive";
  import Server from "@lucide/svelte/icons/server";
  import { PROJECT_KINDS } from "#shared/project-kind.ts";
  import type { CollectionSummary, ProjectIcon as Icon, ProjectSummary } from "#shared/protocol.ts";
  import { placeOptions } from "#lib/brands.ts";
  import { COLLECTION_PICKER_LABEL, LIBRARY_LABEL, NO_COLLECTION } from "#lib/labels.ts";
  import Dialog from "./Dialog.svelte";
  import Switch from "./Switch.svelte";
  import IconPicker from "./sidebar/IconPicker.svelte";
  import ProjectIcon from "./sidebar/ProjectIcon.svelte";

  let {
    project,
    collections,
    relinkTo,
    figmaFiles,
    onSave,
    onMove,
    onRelink,
    onLinkFigma,
    onRemove,
    onClose,
  }: {
    project: ProjectSummary;
    /** Every brand, sub-brand and series, to put the project in one. */
    collections: CollectionSummary[];
    /** The project open in Resolve when no Linker-Edit project has it, to link this one to. */
    relinkTo: string | null;
    /** The Figma files Linker-Edit's plugin runs in now, for a graphic design project to work in. */
    figmaFiles: { file: string; name: string }[];
    onSave: (changes: { name?: string; icon?: Icon | null; autonomous?: boolean }) => void;
    /** Puts the project in a brand, sub-brand or series, or in none. */
    onMove: (collectionId: string | null) => void;
    onRelink: () => void;
    /** Links a graphic design project to one of figmaFiles, or with null to the next file the plugin runs in. */
    onLinkFigma: (file: string | null) => void;
    onRemove: () => void;
    onClose: () => void;
  } = $props();

  // A form edits a copy; the props are only its starting values.
  const initial = untrack(() => project);
  // Empty while the project shows its Resolve project's name, so a rename in Resolve still shows.
  const initialName = initial.name === initial.link?.name ? "" : initial.name;
  let name = $state(initialName);
  let icon = $state<Icon | null>(initial.icon);
  let autonomous = $state(initial.autonomous);
  let picking = $state(false);
  const KIND_ICON = { local: HardDrive, network: Server, cloud: Cloud };
  const initialCollection = untrack(() => collections.find((collection) => collection.projectIds.includes(initial.id))?.id ?? "");
  let collectionId = $state(initialCollection);
  const initialFigma = initial.figma?.file ?? "";
  let figmaFile = $state(initialFigma);

  // Each brand followed by what is in it, then those from before brands.
  const collectionOptions = $derived(placeOptions(collections));


  function save() {
    onSave({
      ...(name.trim() === initialName ? {} : { name }),
      ...(JSON.stringify(icon) === JSON.stringify(initial.icon) ? {} : { icon }),
      ...(autonomous === initial.autonomous ? {} : { autonomous }),
    });
    if (collectionId !== initialCollection) onMove(collectionId || null);
    if (figmaFile !== initialFigma) onLinkFigma(figmaFile || null);
    onClose();
  }

  function remove() {
    if (confirm(`Remove "${project.name}" from Linker-Edit? Its folder, edit history and Resolve project stay; you can add it again.`)) {
      onRemove();
      onClose();
    }
  }

  const field = "h-8 w-full rounded-md border bg-transparent px-2.5 text-sm outline-none focus:border-primary";
</script>

<Dialog title="Project settings" {onClose}>
  <div class="flex items-end gap-3">
    <div class="flex flex-col gap-1 text-xs text-muted-foreground">
      Icon
      <button
        type="button"
        class="flex size-8 items-center justify-center rounded-md border transition-colors hover:bg-accent"
        aria-label="Choose project icon"
        title="Choose project icon"
        onclick={() => (picking = true)}
      >
        <ProjectIcon {icon} name={name.trim() || project.name} class="size-5" />
      </button>
    </div>
    <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
      Name
      <input class={field} placeholder={project.link?.name ?? project.name} bind:value={name} />
    </label>
  </div>
  {#if icon}
    <button type="button" class="-mt-2 self-start text-2xs text-muted-foreground hover:text-foreground hover:underline" onclick={() => (icon = null)}>
      Use the letters of its name
    </button>
  {/if}

  <label class="flex flex-col gap-1 text-xs text-muted-foreground">
    {COLLECTION_PICKER_LABEL}
    <select class={field} bind:value={collectionId}>
      <option value="">{NO_COLLECTION}</option>
      {#each collectionOptions as option (option.id)}
        <option value={option.id} disabled={option.disabled && option.id !== initialCollection}>{option.label}</option>
      {/each}
    </select>
    {#if !collections.length}
      <span>Brands are your Linker orgs. Sign in with Linker to use them.</span>
    {/if}
  </label>

  {#if project.kind === "video"}
    <div class="flex items-center gap-3 text-xs">
      <div class="min-w-0 flex-1">
        <p class="text-sm">Works on its own</p>
        <p class="text-muted-foreground">Given footage, the agent makes the whole first cut without asking, then says what it decided.</p>
      </div>
      <Switch label="Works on its own" checked={autonomous} onChange={(on) => (autonomous = on)} />
    </div>
  {/if}

  {#if PROJECT_KINDS[project.kind].worksIn === "figma"}
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      Figma file
      <select class={field} bind:value={figmaFile}>
        {#if initial.figma && !figmaFiles.some((file) => file.file === initial.figma?.file)}
          <option value={initial.figma.file}>{initial.figma.name} (plugin not running)</option>
        {/if}
        {#each figmaFiles as file (file.file)}
          <option value={file.file}>{file.name}</option>
        {/each}
        <option value="">The next file I run the plugin in</option>
      </select>
      <span>Files show here while Linker-Edit's plugin runs in them, in Figma desktop.</span>
    </label>
  {:else}
    <div class="flex flex-col gap-1 text-xs">
      <span class="text-muted-foreground">Resolve project</span>
      {#if project.link}
        {@const KindIcon = KIND_ICON[project.link.kind]}
        <p class="flex items-center gap-1.5 text-sm">
          <KindIcon class="size-3.5 shrink-0 text-muted-foreground" />
          {project.link.name}
          <span class="text-muted-foreground">· {LIBRARY_LABEL[project.link.kind]}{project.local.database ? ` "${project.local.database.name}"` : ""}</span>
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">Not linked yet. The first message you send links it to the project open in Resolve.</p>
      {/if}
      {#if relinkTo}
        <button
          type="button"
          class="mt-1 h-7 self-start rounded-md border px-2.5 text-xs transition-colors hover:bg-accent"
          onclick={() => {
            onRelink();
            onClose();
          }}
        >
          Link to "{relinkTo}", open in Resolve now
        </button>
      {/if}
    </div>
  {/if}


  <div class="flex flex-col gap-1 text-xs">
    <span class="text-muted-foreground">Folder</span>
    <p class="font-mono text-2xs break-all select-all">{project.dir}</p>
  </div>

  <div class="flex items-center gap-2 border-t pt-4">
    <button type="button" class="h-8 rounded-md px-2.5 text-sm text-destructive transition-colors hover:bg-destructive/10" onclick={remove}>
      Remove from Linker-Edit
    </button>
    <button
      type="button"
      class="ml-auto h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
      onclick={save}
    >
      Save
    </button>
  </div>
</Dialog>

{#if picking}
  <IconPicker current={icon} projectName={name.trim() || project.name} onSelect={(next) => (icon = next)} onClose={() => (picking = false)} />
{/if}
