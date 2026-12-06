<script lang="ts">
  import CloudAlert from "@lucide/svelte/icons/cloud-alert";
  import CloudCheck from "@lucide/svelte/icons/cloud-check";
  import FileUp from "@lucide/svelte/icons/file-up";
  import FolderUp from "@lucide/svelte/icons/folder-up";
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import Monitor from "@lucide/svelte/icons/monitor";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Upload from "@lucide/svelte/icons/upload";
  import X from "@lucide/svelte/icons/x";
  import { parseGitLink, repoLabel, webUrl } from "#shared/gitSource.ts";
  import type { ProjectKind, SavedSkill, SkillImportResult, SkillSync, SkippedFile } from "#shared/protocol.ts";
  import { droppedFiles, importSummary, listed, pickedFiles, readForImport, type PickedFile, type SkillImport } from "#lib/skillFiles.ts";

  // Skills of a brand, sub-brand or series, or your own: the list, and skill files dropped on it or picked to import.
  let {
    skills,
    shared,
    about,
    sync,
    onImport,
    onRemove,
  }: {
    skills: SavedSkill[];
    /** The skills every project gets: one of the same name here adds to it. */
    shared: { name: string; kind?: ProjectKind }[];
    /** What these skills are for, under the heading. */
    about: string;
    /** How the list stands with Linker; missing from older servers. */
    sync: SkillSync | undefined;
    onImport: (from: SkillImport) => Promise<SkillImportResult | { error: string }>;
    onRemove: (name: string) => void;
  } = $props();

  let over = $state(false);
  // dragenter and dragleave come for every element inside too.
  let depth = 0;
  // What an import is doing while it runs, such as "Getting skills from o/r…"; null when none runs.
  let progress = $state<string | null>(null);
  let menu = $state(false);
  // The field to paste a Git link in; null while it's closed.
  let gitLink = $state<string | null>(null);
  let notice = $state<{ text: string; error: boolean; skipped: SkippedFile[] } | null>(null);
  let root: HTMLDivElement;
  let fileInput: HTMLInputElement;
  let folderInput: HTMLInputElement;

  /** The kind of project a skill here is listed in, as the agent's list has it: its own, else the one it adds to. */
  const kindOf = (skill: SavedSkill) => skill.kind ?? shared.find((other) => other.name === skill.name)?.kind;

  const SYNC_ICON = { synced: CloudCheck, local: Monitor, problem: CloudAlert };
  const notSynced = (name: string) => sync?.skipped.find((skip) => skip.name === name)?.reason;

  const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");

  // Where the skills listed here came from in Git, as "owner/repo", each once.
  const repos = $derived([...new Set(skills.flatMap((skill) => (skill.source ? [parseGitLink(skill.source)] : [])).flatMap((source) => (source ? [repoLabel(source)] : [])))]);

  /** Runs an import and shows what it did. get gives what to send, or an error, and what was left out before sending. */
  async function run(doing: string, get: () => Promise<{ from: SkillImport | null; skipped: SkippedFile[] } | { error: string }>, failed: string) {
    progress = doing;
    notice = null;
    try {
      const got = await get();
      if ("error" in got) {
        notice = { text: got.error, error: true, skipped: [] };
        return;
      }
      const result = got.from ? await onImport(got.from) : { imported: [], replaced: [], skipped: [] };
      if ("error" in result) {
        notice = { text: result.error, error: true, skipped: [] };
        return;
      }
      const all = { ...result, skipped: [...got.skipped, ...result.skipped] };
      notice = { text: importSummary(all), error: all.imported.length === 0 && !all.current?.length, skipped: all.skipped };
    } catch (error) {
      notice = { text: `${failed}: ${error instanceof Error ? error.message : String(error)}`, error: true, skipped: [] };
    } finally {
      progress = null;
    }
  }

  const importFiles = (picked: Promise<PickedFile[]>) =>
    run(
      "Importing…",
      async () => {
        const read = await readForImport(await picked);
        return "error" in read ? read : { from: read.files.length ? { files: read.files } : null, skipped: read.skipped };
      },
      "Couldn't read what was dropped",
    );

  function importGit(event: SubmitEvent) {
    event.preventDefault();
    const link = gitLink?.trim() ?? "";
    const source = parseGitLink(link);
    if (!source) {
      notice = { text: "That isn't a link to a Git repository, such as https://github.com/owner/repo.", error: true, skipped: [] };
      return;
    }
    gitLink = null;
    void run(`Getting skills from ${repoLabel(source)}…`, async () => ({ from: { git: link }, skipped: [] }), "Couldn't import from Git");
  }

  const update = () => run(`Checking ${listed(repos)} for changes…`, async () => ({ from: { update: true }, skipped: [] }), "Couldn't update from Git");

  function picked(event: Event & { currentTarget: HTMLInputElement }) {
    const files = pickedFiles(event.currentTarget.files ?? new DataTransfer().files);
    event.currentTarget.value = "";
    if (files.length) void importFiles(Promise.resolve(files));
  }

  function remove(skill: SavedSkill) {
    if (!confirm(`Remove the skill "${skill.name}"? Its folder is deleted, with any other files in it.`)) return;
    onRemove(skill.name);
  }

  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50";
  const item = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent";
</script>

<svelte:window
  onpointerdown={(event) => menu && !root.contains(event.target as Node) && (menu = false)}
  onkeydowncapture={(event) => {
    // Before the page's own Escape; preventDefault() also suppresses an ancestor <dialog>'s native Escape cancel.
    if (event.key === "Escape" && menu) {
      event.preventDefault();
      menu = false;
    }
  }}
/>

<div
  bind:this={root}
  class="flex flex-col gap-2 p-4 outline-2 -outline-offset-4 transition-colors {over ? 'bg-primary/5 outline-primary outline-dashed' : 'outline-transparent'}"
  role="region"
  aria-label="Skills"
  ondragenter={(event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth += 1;
    over = true;
  }}
  ondragover={(event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
  }}
  ondragleave={() => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) over = false;
  }}
  ondrop={(event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth = 0;
    over = false;
    void importFiles(droppedFiles(event.dataTransfer!));
  }}
>
  <div class="flex items-center gap-2">
    <p class="flex-1 text-sm">Skills</p>
    {#if repos.length}
      <button type="button" class="{button} flex items-center gap-1.5" disabled={!!progress} title="Take what changed in {listed(repos)}" onclick={update}>
        <RefreshCw class="size-3.5" />
        Update from Git
      </button>
    {/if}
    <div class="relative">
      <button type="button" class="{button} flex items-center gap-1.5" aria-haspopup="menu" aria-expanded={menu} disabled={!!progress} onclick={() => (menu = !menu)}>
        <Upload class="size-3.5" />
        Import
      </button>
      {#if menu}
        <div class="absolute top-full right-0 z-50 mt-1 w-40 rounded-lg border bg-card p-1 shadow-lg shadow-black/10" role="menu">
          <button type="button" role="menuitem" class={item} onclick={() => ((menu = false), fileInput.click())}>
            <FileUp class="size-3.5 shrink-0" />
            Files
          </button>
          <button type="button" role="menuitem" class={item} onclick={() => ((menu = false), folderInput.click())}>
            <FolderUp class="size-3.5 shrink-0" />
            A folder
          </button>
          <button type="button" role="menuitem" class={item} onclick={() => ((menu = false), (gitLink = ""))}>
            <GitBranch class="size-3.5 shrink-0" />
            From Git…
          </button>
        </div>
      {/if}
    </div>
    <input bind:this={fileInput} type="file" class="hidden" multiple accept=".md,.zip,.skill" aria-label="Import skill files" onchange={picked} />
    <input bind:this={folderInput} type="file" class="hidden" webkitdirectory aria-label="Import a folder of skills" onchange={picked} />
  </div>
  <p class="text-xs text-muted-foreground">{about}</p>
  {#if sync}
    {@const Icon = SYNC_ICON[sync.state]}
    <p class="flex items-center gap-1.5 text-xs {sync.state === 'problem' ? 'text-destructive' : 'text-muted-foreground'}">
      <Icon class="size-3.5 shrink-0" aria-hidden="true" />
      {sync.text}
    </p>
  {/if}

  {#if gitLink !== null}
    <form class="flex items-center gap-2" onsubmit={importGit}>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
        aria-label="Link to a Git repository"
        placeholder="Paste a link, such as https://github.com/owner/repo"
        inputmode="url"
        autocomplete="off"
        spellcheck="false"
        autofocus
        bind:value={gitLink}
        onkeydown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            gitLink = null;
          }
        }}
      />
      <button
        type="submit"
        class="h-8 rounded-md bg-primary px-3 text-xs whitespace-nowrap text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        disabled={!gitLink.trim()}
      >
        Import
      </button>
      <button
        type="button"
        class="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="Cancel"
        onclick={() => (gitLink = null)}
      >
        <X class="size-3.5" />
      </button>
    </form>
  {/if}

  {#if progress}
    <p class="flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs text-muted-foreground" role="status">
      <LoaderCircle class="size-3.5 shrink-0 animate-spin text-primary" />
      {progress}
    </p>
  {/if}

  {#if notice}
    <div class="flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs {notice.error ? 'border-destructive/40 text-destructive' : ''}" role="status">
      <div class="min-w-0 flex-1">
        <p>{notice.text}</p>
        {#if notice.skipped.length}
          <details class="mt-1 text-muted-foreground">
            <summary class="cursor-pointer select-none">What was skipped</summary>
            <ul class="mt-1 flex flex-col gap-1">
              {#each notice.skipped as skip (skip.path)}
                <li class="select-text"><code class="font-mono text-2xs break-all text-foreground">{skip.path}</code> · {skip.reason}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </div>
      <button
        type="button"
        class="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="Dismiss"
        onclick={() => (notice = null)}
      >
        <X class="size-3.5" />
      </button>
    </div>
  {/if}

  {#if skills.length}
    <ul class="divide-y rounded-md border bg-card">
      {#each skills as skill (skill.name)}
        {@const source = skill.source ? parseGitLink(skill.source) : null}
        {@const href = source && webUrl(source)}
        <li class="flex items-center gap-2 px-2.5 py-1.5">
          <div class="min-w-0 flex-1" title={skill.file}>
            <p class="flex min-w-0 items-center gap-1.5">
              <span class="truncate text-sm">{skill.name}</span>
              {#if source}
                <svelte:element
                  this={href ? "a" : "span"}
                  class="shrink-0 rounded border px-1 font-mono text-2xs text-muted-foreground {href ? 'transition-colors hover:text-foreground' : ''}"
                  href={href || undefined}
                  target={href ? "_blank" : undefined}
                  rel={href ? "noreferrer" : undefined}
                  title="Imported from {skill.source}">{repoLabel(source)}</svelte:element
                >
              {/if}
            </p>
            {#if notSynced(skill.name)}
              <p class="text-xs break-words text-destructive">Not on Linker: {notSynced(skill.name)}</p>
            {:else if shared.some((other) => other.name === skill.name)}
              <p class="truncate text-xs text-muted-foreground"><span class="text-foreground">Adds to the one every {kindOf(skill) ? `${kindOf(skill)} ` : ""}project gets</span>{skill.description ? ` · ${skill.description}` : ""}</p>
            {:else if skill.description}
              <p class="truncate text-xs text-muted-foreground">{skill.description}</p>
            {/if}
          </div>
          {#if kindOf(skill)}
            <span class="shrink-0 rounded-md border px-1.5 py-0.5 text-2xs text-muted-foreground" title="Listed only in {kindOf(skill)} projects">
              {kindOf(skill)} projects
            </span>
          {/if}
          <button
            type="button"
            class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
            aria-label="Remove the skill {skill.name}"
            title="Remove this skill"
            onclick={() => remove(skill)}
          >
            <X class="size-3.5" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="rounded-md border border-dashed px-3 py-3 text-center text-xs text-muted-foreground {over ? 'border-primary text-foreground' : ''}">
    {over ? "Drop to import" : "Drop a SKILL.md, a skill's folder, a folder of skills, or a .zip or .skill file here. A skill of the same name is replaced."}
  </p>
</div>
