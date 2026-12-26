<script lang="ts">
  import { untrack } from "svelte";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import CloudDownload from "@lucide/svelte/icons/cloud-download";
  import FilePlus from "@lucide/svelte/icons/file-plus-2";
  import FolderInput from "@lucide/svelte/icons/folder-input";
  import HardDrive from "@lucide/svelte/icons/hard-drive";
  import ImageIcon from "@lucide/svelte/icons/image";
  import Monitor from "@lucide/svelte/icons/monitor";
  import MonitorUp from "@lucide/svelte/icons/monitor-up";
  import { folderName } from "#shared/folder-name.ts";
  import { showsKind } from "#shared/project-kind.ts";
  import { GRAPHIC_PRESETS, type AppState, type GraphicPreset, type ProjectSource } from "#shared/protocol.ts";
  import { stackTemplates } from "#shared/templates.ts";
  import { isOpen, lineage, roots, subtree } from "#lib/brands.ts";
  import { trimSeparators } from "#lib/browsePath.ts";
  import { COLLECTION_LABEL } from "#shared/collection-labels.ts";
  import { GRAPHIC_PRESET_LABEL, NO_COLLECTION, NOT_IN_A_BRAND } from "#lib/labels.ts";
  import type { MachineConnection } from "#lib/machines.svelte.ts";
  import { rolesOf } from "#lib/roles.ts";
  import Dialog from "./Dialog.svelte";
  import FolderPicker from "./FolderPicker.svelte";
  import PathField from "./PathField.svelte";
  import Segmented from "./Segmented.svelte";

  let {
    machines,
    mirror: mirrorOf = null,
    addOpen = null,
    onAdd,
    onMirror,
    onClose,
  }: {
    /** Every machine, this computer first: the project is added on the one chosen, and its threads run there. */
    machines: MachineConnection[];
    /** Opens on Google Drive with this project of the machine's Drive picked. */
    mirror?: { machineId: string; folderId: string } | null;
    /** Opens at where the folder goes for the project open in Resolve on this machine, by its id. */
    addOpen?: string | null;
    /** collectionId is the brand, sub-brand or series it goes in. */
    onAdd: (machineId: string, source: ProjectSource, collectionId: string | null) => void;
    /** Keeps a copy of a project on the machine's Google Drive in a new folder inside dir. */
    onMirror: (machineId: string, folderId: string, dir: string) => void;
    onClose: () => void;
  } = $props();

  // Like T3 Code, a first step chooses the machine when there's more than one.
  const multi = untrack(() => machines.length > 1);
  let machineId = $state<string | null>(untrack(() => mirrorOf?.machineId ?? addOpen ?? (multi ? null : (machines[0]?.id ?? null))));
  const machine = $derived(machines.find((entry) => entry.id === machineId) ?? null);
  const server = $derived(machine?.server ?? null);
  const resolve = $derived(server?.state?.resolve ?? { state: "checking" as const });
  /** Null while it loads. */
  const library = $derived(server?.library ?? null);
  const browseFolders = (path: string) => server?.browseFolders(path) ?? Promise.resolve({ error: "Not connected." });

  // Where it goes: a brand, then something in it, each kept by the machine the project is added on.
  const collections = $derived(server?.state?.collections ?? []);
  const tops = $derived(roots(collections));
  let rootId = $state("");
  let placeId = $state("");
  const root = $derived(tops.find((entry) => entry.id === rootId) ?? null);
  const inside = $derived(root ? subtree(collections, root).slice(1) : []);
  const STATUS = { connecting: "Connecting…", offline: "Offline" };

  const TABS = [
    { value: "new", label: "New", Icon: FilePlus },
    { value: "open", label: "Open in Resolve", Icon: MonitorUp },
    { value: "library", label: "Resolve projects", Icon: HardDrive },
    { value: "drive", label: "Google Drive", Icon: CloudDownload },
    { value: "folder", label: "Folder", Icon: FolderInput },
  ] as const;

  // An older server would add a project that isn't there, and a build without a Google client has no Drive.
  const googleDrive = $derived(server?.state?.googleDrive ?? { state: "not_set_up" as const });
  const tabs = $derived(
    TABS.filter((item) => (item.value !== "new" || server?.state?.createsProjects) && (item.value !== "drive" || googleDrive.state !== "not_set_up")),
  );
  const cloudOpen = $derived(resolve.state === "connected" && !!resolve.database && !["disk", "postgresql"].includes(resolve.database.type.toLowerCase()));

  const openProject = $derived(resolve.state === "connected" ? resolve.project : null);
  // Starts where the likely project is; the user picks the tab after that.
  function tabFor(id: string | null): (typeof TABS)[number]["value"] {
    const open = machines.find((entry) => entry.id === id)?.server.state?.resolve;
    return open?.state === "connected" && open.project ? "open" : "library";
  }
  let tab = $state<(typeof TABS)[number]["value"]>(untrack(() => (mirrorOf ? "drive" : addOpen ? "open" : tabFor(machineId))));
  /** The project picked in Open in Resolve or Resolve projects, before choosing where its folder goes. */
  let linking = $state<{ kind: "open" } | Omit<Extract<ProjectSource, { kind: "library" }>, "parent"> | null>(untrack(() => (addOpen ? { kind: "open" } : null)));
  const linkingName = $derived(linking?.kind === "library" ? linking.name : openProject);
  /** The folder picked by hand; until then Location follows the brand, sub-brand or series picked. */
  let pickedParent = $state<string | null>(null);
  function choose(id: string) {
    machineId = id;
    tab = tabFor(id);
    rootId = "";
    placeId = "";
    linking = null;
    pickedParent = null;
  }
  let filter = $state("");
  let newName = $state("");
  let folder = $state("");
  let folderStatus = $state<{ exists: boolean; isProject: boolean } | null>(null);
  const folderHint = $derived.by(() => {
    if (!folder.trim()) return "Pick the folder of a Linker-Edit project.";
    if (!folderStatus) return "Checking the folder…";
    if (!folderStatus.exists) return "There's no such folder.";
    if (!folderStatus.isProject) return "Go into a folder marked as a Linker-Edit project to add it.";
    return null;
  });

  function addFolder() {
    if (folderStatus?.isProject) add({ kind: "folder", dir: trimSeparators(folder) });
  }

  $effect(() => {
    // Asks the machine's Resolve for its projects each time the tab opens, so the list is current.
    if (tab !== "library" || !server?.connected) return;
    untrack(() => {
      server.library = null;
      server.send({ type: "load_library" });
    });
  });

  // --- Google Drive: the projects in Linker-Edit/ there, and where this computer keeps a copy ---
  const onDrive = $derived(server?.state?.driveProjects ?? null);
  let driveFilter = $state("");
  let pickedFolder = $state<string | null>(untrack(() => mirrorOf?.folderId ?? null));
  const pickedProject = $derived(onDrive?.projects.find((project) => project.folderId === pickedFolder && !project.projectId) ?? null);
  const driveProjects = $derived.by(() => {
    const query = driveFilter.trim().toLowerCase();
    return (onDrive?.projects ?? [])
      .filter((project) => !query || [...project.place, project.name].join("/").toLowerCase().includes(query))
      .toSorted((a, b) => [...a.place, a.name].join("/").localeCompare([...b.place, b.name].join("/")));
  });

  $effect(() => {
    // Looks at Drive again each time the tab opens, for what other computers put there.
    if (tab !== "drive" || !server?.connected) return;
    untrack(() => server.send({ type: "refresh_drive" }));
  });

  function mirror() {
    if (!machineId || !pickedProject || !parent) return;
    onMirror(machineId, pickedProject.folderId, parent);
    onClose();
  }

  const projects = $derived.by(() => {
    if (!library || "error" in library) return [];
    const query = filter.trim().toLowerCase();
    return library.projects.filter((project) => !query || `${project.folder.join("/")}/${project.name}`.toLowerCase().includes(query));
  });

  const otherDatabases = $derived.by(() => {
    if (!library || "error" in library) return [];
    return library.databases.filter((db) => db.name !== library.database?.name || (db.host ?? "") !== (library.database?.host ?? ""));
  });

  function add(source: ProjectSource) {
    if (!machineId) return;
    onAdd(machineId, source, placeId || rootId || null);
    onClose();
  }

  // A video in Resolve, a graphic in GIMP, or a graphic design in Figma, as the computer's roles say. An older server makes no graphics or designs.
  const KINDS = [
    { value: "video", label: "Video", title: "Edited in Resolve" },
    { value: "graphic", label: "Graphic", title: "Made in GIMP" },
    { value: "design", label: "Graphic design", title: "Made in Figma" },
  ] as const;
  const figma = $derived(server?.state?.figma);
  /** The kinds of project a computer takes; none on a manager only. */
  const kindsOn = (state: AppState | null | undefined) =>
    KINDS.filter(
      (entry) =>
        (!state || showsKind(entry.value, rolesOf(state))) &&
        (entry.value === "video" || (entry.value === "graphic" ? state?.gimp !== undefined : state?.figma !== undefined)),
    );
  const kinds = $derived(kindsOn(server?.state));
  let picked = $state<(typeof KINDS)[number]["value"]>("video");
  const kind = $derived(kinds.some((entry) => entry.value === picked) ? picked : (kinds[0]?.value ?? null));
  const gimp = $derived(server?.state?.gimp ?? { state: "checking" as const });
  let graphicName = $state("");
  let start = $state<GraphicPreset | "file" | "template">("youtube_thumbnail");
  let graphicFile = $state("");
  // A copy from Drive keeps the brand, sub-brand or series it has there.
  const placing = $derived(collections.length > 0 && !(tab === "drive" && kind === "video"));
  const place = $derived(placing ? collections.find((entry) => entry.id === (placeId || rootId)) : undefined);
  // A new project's folder goes in the location of where it goes, and one in none and a copy from Drive in the projects folder.
  const parent = $derived(trimSeparators(pickedParent ?? place?.location?.dir ?? server?.state?.setup?.folders.projects ?? ""));
  // The templates of where it goes, stacked on Your own: a more specific one of the same name wins. An older server has none.
  const templates = $derived(
    server?.state?.templates ? stackTemplates([server.state.templates, ...(place ? lineage(collections, place).map((entry) => entry.templates ?? []) : [])]) : null,
  );
  let templateName = $state("");
  const template = $derived(start === "template" ? templates?.find((entry) => entry.name === templateName) : undefined);
  const canAddGraphic = $derived(
    !!graphicName.trim() && (start === "file" ? !!graphicFile : start === "template" ? !!template : gimp.state === "found"),
  );

  $effect(() => {
    // Another brand or series may not have the template picked.
    if (start === "template" && !template) untrack(() => (start = "youtube_thumbnail"));
  });

  function pickTemplate(name: string) {
    start = "template";
    templateName = name;
    if (!graphicName.trim()) graphicName = name;
  }

  $effect(() => {
    // A graphic started from a file is named after it, until the user names it.
    const picked = graphicFile.split(/[\\/]/).at(-1)?.replace(/\.xcf$/i, "");
    if (picked && untrack(() => !graphicName.trim())) graphicName = picked;
  });

  let designName = $state("");
  /** The Figma file picked, by id; "" for the next one the plugin runs in, and null for the first one running now. */
  let designFile = $state<string | null>(null);
  const figmaFiles = $derived(figma?.state === "connected" ? figma.files : []);
  const pickedFile = $derived(designFile ?? figmaFiles[0]?.file ?? "");
  function addDesign() {
    const name = designName.trim();
    if (name && parent) add({ kind: "design", name, file: pickedFile || null, parent });
  }

  function addGraphic() {
    if (!canAddGraphic || !parent) return;
    const name = graphicName.trim();
    add({ kind: "graphic", name, from: start === "file" ? { file: graphicFile } : start === "template" ? { template: templateName } : { preset: start }, parent });
  }

  const field = "h-8 w-full rounded-md border bg-transparent px-2.5 text-sm text-foreground outline-none focus:border-primary";
</script>

{#snippet location(name: string)}
  <div class="flex flex-col gap-1 text-xs text-muted-foreground">
    Location
    <PathField bind:value={() => parent, (value) => (pickedParent = value)} label="Location" title="Where the project's folder goes" browse={browseFolders} />
    <span class="min-h-4 truncate text-2xs">
      {#if name.trim()}New folder: <span class="text-foreground">{folderName(name)}</span>{/if}
    </span>
  </div>
{/snippet}

<Dialog title="Add project" {onClose}>
  {#if !machine}
    <p class="text-sm text-muted-foreground">Which computer is the project on? Its threads run there.</p>
    <ul class="flex flex-col gap-1" aria-label="Computers">
      {#each machines as entry (entry.id)}
        <li>
          <button
            type="button"
            class="flex h-11 w-full items-center gap-3 rounded-lg border px-3 text-left transition-colors hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent"
            disabled={entry.status !== "connected" || kindsOn(entry.server.state).length === 0}
            onclick={() => choose(entry.id)}
          >
            <Monitor class="size-4 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate text-sm">{entry.name}</span>
            {#if entry.status !== "connected"}
              <span class="shrink-0 text-2xs text-muted-foreground">{STATUS[entry.status]}</span>
            {:else if kindsOn(entry.server.state).length === 0}
              <span class="shrink-0 text-2xs text-muted-foreground">Manager only</span>
            {:else if entry.machine.via === "this"}
              <span class="shrink-0 text-2xs text-muted-foreground">This computer</span>
            {/if}
          </button>
        </li>
      {:else}
        <li class="text-xs text-muted-foreground">No computer yet: Linker-Edit needs to run on the one the project is on.</li>
      {/each}
    </ul>
  {:else}
    {#if multi}
      <button
        type="button"
        class="-mt-2 flex items-center gap-1 self-start text-xs text-muted-foreground transition-colors hover:text-foreground"
        title="Choose another computer"
        onclick={() => (machineId = null)}
      >
        <ChevronLeft class="size-3.5" />
        <Monitor class="size-3.5" />
        On {machine.name}
      </button>
    {/if}
    {#if placing}
      <div class="flex flex-col gap-2 sm:flex-row">
        <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          {COLLECTION_LABEL.brand.one}
          <select class={field} bind:value={rootId} onchange={() => (placeId = "")}>
            <option value="">{NO_COLLECTION}</option>
            {#each tops.filter((entry) => entry.kind === "brand") as entry (entry.id)}
              <option value={entry.id} disabled={!isOpen(collections, entry)}>{entry.name}</option>
            {/each}
            {#if tops.some((entry) => entry.kind !== "brand")}
              <optgroup label={NOT_IN_A_BRAND}>
                {#each tops.filter((entry) => entry.kind !== "brand") as entry (entry.id)}
                  <option value={entry.id}>{entry.name}</option>
                {/each}
              </optgroup>
            {/if}
          </select>
        </label>
        {#if root && inside.length}
          <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            {COLLECTION_LABEL.subbrand.one} or {COLLECTION_LABEL.series.lower}
            <select class={field} bind:value={placeId}>
              <option value="">Directly in {root.name}</option>
              {#each inside as { collection } (collection.id)}
                <option value={collection.id}>{lineage(collections, collection).slice(1).map((entry) => entry.name).join(" / ")}</option>
              {/each}
            </select>
          </label>
        {/if}
      </div>
    {/if}
    {#if kinds.length > 1 && kind && !linking}
      <Segmented label="Kind of project" options={kinds} value={kind} onChange={(value) => (picked = value)} />
    {/if}
    {#if !kind}
      <p class="text-sm text-muted-foreground">
        {machine.name} is a manager only, so it holds no projects. Add the project on another computer, or turn on Video editor or Graphics
        editor in its Settings, General.
      </p>
    {:else if kind === "design" && figma}
      <form
        class="flex flex-col gap-3"
        onsubmit={(event) => {
          event.preventDefault();
          addDesign();
        }}
      >
        <label class="flex flex-col gap-1 text-xs text-muted-foreground">
          Name
          <input class={field} maxlength="120" placeholder="Channel art" bind:value={designName} />
        </label>
        {#if figmaFiles.length}
          <label class="flex flex-col gap-1 text-xs text-muted-foreground">
            Figma file
            <select class={field} value={pickedFile} onchange={(event) => (designFile = event.currentTarget.value)}>
              {#each figmaFiles as file (file.file)}
                <option value={file.file}>{file.name}</option>
              {/each}
              <option value="">The next file I run the plugin in</option>
            </select>
          </label>
        {/if}
        {@render location(designName)}
        <div class="flex items-center gap-3">
          <p class="flex-1 text-xs text-muted-foreground">
            {#if pickedFile}
              The agent works in {figmaFiles.find((file) => file.file === pickedFile)?.name}, through Linker-Edit's plugin in Figma on {machine.name}.
            {:else if figma.state === "no_plugin"}
              Linker-Edit's plugin isn't running in Figma on {machine.name}. The project takes the first file you run it in: Settings › Figma
              shows how to set it up.
            {:else}
              The project takes the next file you run Linker-Edit's plugin in.
            {/if}
          </p>
          <button
            type="submit"
            class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            disabled={!designName.trim() || !parent}
          >
            Add
          </button>
        </div>
      </form>
    {:else if kind === "graphic"}
      <form
        class="flex flex-col gap-3"
        onsubmit={(event) => {
          event.preventDefault();
          addGraphic();
        }}
      >
        <label class="flex flex-col gap-1 text-xs text-muted-foreground">
          Name
          <input class={field} maxlength="120" placeholder="Episode 12 thumbnail" bind:value={graphicName} />
        </label>
        {#if templates?.length}
          <div class="flex flex-col gap-1 text-xs text-muted-foreground">
            <span id="graphic-templates">Start from a template</span>
            <div class="grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto" role="radiogroup" aria-labelledby="graphic-templates">
              {#each templates as entry (entry.name)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={start === "template" && templateName === entry.name}
                  class="flex min-w-0 flex-col overflow-hidden rounded-md border text-left transition-colors {start === 'template' &&
                  templateName === entry.name
                    ? 'border-primary bg-primary/10'
                    : 'hover:bg-accent'}"
                  title={entry.file}
                  onclick={() => pickTemplate(entry.name)}
                >
                  <span class="relative flex aspect-video items-center justify-center bg-muted">
                    {#if entry.preview}
                      <img src={machine.host.url(entry.preview.url)} alt="" class="absolute inset-0 size-full object-contain" loading="lazy" />
                    {:else}
                      <ImageIcon class="size-4" />
                    {/if}
                  </span>
                  <span class="truncate px-1.5 py-1 text-xs text-foreground">{entry.name}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
        <div class="flex flex-col gap-1 text-xs text-muted-foreground">
          <span id="graphic-start">{templates?.length ? "Or start from" : "Start from"}</span>
          <div class="grid grid-cols-2 gap-1.5" role="radiogroup" aria-labelledby="graphic-start">
            {#each [...(Object.keys(GRAPHIC_PRESETS) as GraphicPreset[]), "file" as const] as option (option)}
              <button
                type="button"
                role="radio"
                aria-checked={start === option}
                class="flex flex-col items-start rounded-md border px-2.5 py-1.5 text-left transition-colors {start === option
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'hover:bg-accent'}"
                onclick={() => (start = option)}
              >
                <span class="text-sm text-foreground">{option === "file" ? "A GIMP file" : GRAPHIC_PRESET_LABEL[option]}</span>
                <span class="text-2xs text-muted-foreground">
                  {option === "file" ? "Any .xcf, copied in" : GRAPHIC_PRESETS[option].join("×")}
                </span>
              </button>
            {/each}
          </div>
          {#if templates && !templates.length}
            <p class="text-2xs">
              No templates for {place?.name ?? "graphics outside a brand"} yet. Add your GIMP files to it, or to Your own, on the Brands page,
              and new graphics can start from them.
            </p>
          {/if}
        </div>
        {#if start === "file"}
          <PathField
            bind:value={graphicFile}
            label="GIMP file"
            title="Start from a GIMP file"
            placeholder="Choose a .xcf file…"
            accept=".xcf"
            browse={browseFolders}
          />
        {/if}
        {@render location(graphicName)}
        <div class="flex items-center gap-3">
          <p class="flex-1 text-xs text-muted-foreground">
            {#if start === "template"}
              A copy of {templateName} goes in the project's graphics/ folder, and the template stays as it is.
            {:else if start === "file"}
              A copy goes in the project's graphics/ folder, and your file stays as it is.
            {:else if gimp.state === "not_installed"}
              GIMP isn't installed on {machine.name}. <a class="text-primary hover:underline" href={gimp.download} target="_blank" rel="noreferrer"
                >Get GIMP 3.2 or newer</a
              >, or start from a GIMP file.
            {:else if gimp.state === "checking"}
              Looking for GIMP on {machine.name}…
            {:else}
              A blank {GRAPHIC_PRESETS[start].join("×")} graphic, made in GIMP {gimp.version}.
            {/if}
          </p>
          <button
            type="submit"
            class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            disabled={!canAddGraphic || !parent}
          >
            Add
          </button>
        </div>
      </form>
    {:else if linking}
      <button
        type="button"
        class="-mt-1 flex items-center gap-1 self-start text-xs text-muted-foreground transition-colors hover:text-foreground"
        onclick={() => (linking = null)}
      >
        <ChevronLeft class="size-3.5" />
        {TABS.find((item) => item.value === tab)?.label}
      </button>
      <div class="rounded-lg border p-3">
        <p class="truncate text-sm font-medium">{linkingName ?? "No project is open in Resolve"}</p>
        <p class="truncate text-xs text-muted-foreground">
          {#if linking.kind === "library"}
            {[linking.database?.name ?? "Resolve", ...linking.folder].join(" / ")}
          {:else if resolve.state === "connected" && resolve.database}
            {resolve.database.name} · {resolve.database.type}
          {:else}
            Open in Resolve now
          {/if}
        </p>
      </div>
      {@render location(linkingName ?? "")}
      <button
        type="button"
        class="h-8 self-end rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
        disabled={!linkingName || !parent}
        onclick={() => linking && add({ ...linking, parent })}
      >
        Create
      </button>
    {:else}
      <div class="flex gap-1 rounded-lg bg-accent p-1" role="tablist">
        {#each tabs as item (item.value)}
          <button
            type="button"
            role="tab"
            aria-selected={tab === item.value}
            class="flex h-7 flex-auto items-center justify-center gap-1.5 rounded-md text-xs transition-colors {tab === item.value
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'}"
            onclick={() => (tab = item.value)}
          >
            <item.Icon class="size-3.5 max-sm:hidden" />
            {item.label}
          </button>
        {/each}
      </div>

      {#if tab === "new"}
        <form
          class="flex flex-col gap-3"
          onsubmit={(event) => {
            event.preventDefault();
            if (newName.trim() && parent && !cloudOpen) add({ kind: "new", name: newName.trim(), parent });
          }}
        >
          <label class="flex flex-col gap-1 text-xs text-muted-foreground">
            Project name
            <input class={field} maxlength="120" bind:value={newName} />
          </label>
          {@render location(newName)}
          <div class="flex items-center gap-3">
            <p class="flex-1 text-xs text-muted-foreground">
              {#if cloudOpen}
                Resolve has a library open that Linker-Edit makes no projects in. Open a local or network one in Resolve's Project Manager first.
              {:else}
              Makes an empty project in {resolve.state === "connected" && resolve.database ? `"${resolve.database.name}"` : "the database Resolve has open"}
              and opens it.{#if openProject}&nbsp;Resolve saves and closes "{openProject}" first.{/if}
              {/if}
            </p>
            <button
              type="submit"
              class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
              disabled={!newName.trim() || !parent || cloudOpen}
            >
              Make
            </button>
          </div>
        </form>
      {:else if tab === "open"}
        {#if openProject && resolve.state === "connected"}
          <div class="flex items-center gap-3 rounded-lg border p-3">
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{openProject}</p>
              <p class="text-xs text-muted-foreground">
                {resolve.database ? `${resolve.database.name} · ${resolve.database.type}` : "Open in Resolve now"}
              </p>
            </div>
            <button
              type="button"
              class="h-8 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90"
              onclick={() => (linking = { kind: "open" })}
            >
              Add
            </button>
          </div>
        {:else}
          <p class="text-sm text-muted-foreground">Open a project in Resolve to add it here, or pick one from Resolve projects.</p>
        {/if}
      {:else if tab === "library"}
        {#if library === null}
          <p class="py-6 text-center text-xs text-muted-foreground">Asking Resolve for its projects…</p>
        {:else if "error" in library}
          <p class="text-sm text-destructive">{library.error}</p>
        {:else}
          <input class={field} placeholder="Filter projects" bind:value={filter} />
          <div class="-mx-1 max-h-72 overflow-y-auto">
            {#each projects as project (`${project.folder.join("/")}/${project.name}`)}
              <button
                type="button"
                class="flex w-full flex-col rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                onclick={() => (linking = { kind: "library", name: project.name, folder: project.folder, database: library.database })}
              >
                <span class="truncate text-sm">{project.name}</span>
                {#if project.folder.length}
                  <span class="truncate text-2xs text-muted-foreground">{project.folder.join(" / ")}</span>
                {/if}
              </button>
            {:else}
              <p class="py-4 text-center text-xs text-muted-foreground">No projects match.</p>
            {/each}
          </div>
          <p class="text-xs text-muted-foreground">
            From {library.database ? `"${library.database.name}"` : "the database Resolve has open"}.
            {#if otherDatabases.length}
              Resolve also has {otherDatabases.map((db) => `"${db.name}"`).join(", ")}: switch to it in Resolve's Project Manager to see its
              projects here.
            {/if}
          </p>
        {/if}
      {:else if tab === "drive"}
        {#if googleDrive.state !== "signed_in"}
          <p class="text-sm text-muted-foreground">
            Sign in to Google Drive in <a class="text-primary hover:underline" href="#settings/account" onclick={onClose}>Settings</a> to add the projects
            on it.
          </p>
        {:else}
          <input class={field} placeholder="Filter projects" aria-label="Filter projects on Google Drive" bind:value={driveFilter} />
          <div class="-mx-1 max-h-60 overflow-y-auto" role="radiogroup" aria-label="Projects on Google Drive">
            {#each driveProjects as project (project.folderId)}
              <button
                type="button"
                role="radio"
                aria-checked={pickedFolder === project.folderId}
                disabled={!!project.projectId}
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors disabled:opacity-60 {pickedFolder === project.folderId
                  ? 'bg-primary/10'
                  : 'hover:bg-accent disabled:hover:bg-transparent'}"
                onclick={() => (pickedFolder = project.folderId)}
              >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm">{project.name}</span>
                  <span class="truncate text-2xs text-muted-foreground">{project.place.join(" / ") || NO_COLLECTION}</span>
                </span>
                {#if project.projectId}
                  <span class="shrink-0 text-2xs text-muted-foreground">On {machine.name}</span>
                {/if}
              </button>
            {:else}
              <p class="py-4 text-center text-xs text-muted-foreground">
                {#if onDrive?.listing || !onDrive}
                  Looking at Google Drive…
                {:else if driveFilter.trim()}
                  No projects match.
                {:else}
                  No projects on Google Drive yet. Put one there with Move to Drive in its menu in the sidebar.
                {/if}
              </p>
            {/each}
          </div>
          {#if onDrive?.problem}
            <p class="text-xs text-destructive">{onDrive.problem}</p>
          {/if}
          {#if pickedProject}
            <PathField
              bind:value={() => parent, (value) => (pickedParent = value)}
              label="Keep a copy in"
              title="Where the copy of {pickedProject.name} goes"
              browse={browseFolders}
            />
            <div class="flex items-center gap-3">
              <p class="min-w-0 flex-1 text-xs text-muted-foreground">
                {pickedProject.name} downloads into a folder of its own there, and stays in sync with Google Drive both ways.
              </p>
              <button
                type="button"
                class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                disabled={!parent}
                onclick={mirror}
              >
                Mirror here
              </button>
            </div>
          {/if}
        {/if}
      {:else}
        <FolderPicker
          bind:value={folder}
          bind:status={folderStatus}
          browse={browseFolders}
          native={machine.host.local}
          autofocus
          label="Project folder"
          onSubmit={addFolder}
        />
        <div class="flex items-center gap-3">
          <p class="flex-1 text-xs text-muted-foreground">
            {folderHint ?? "A Linker-Edit project folder, such as a teammate's edit history you cloned. It stays where it is."}
          </p>
          <button
            type="button"
            class="h-8 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            disabled={!folderStatus?.isProject}
            onclick={addFolder}
          >
            Add
          </button>
        </div>
      {/if}
    {/if}
  {/if}
</Dialog>
