<script lang="ts">
  import Image from "@lucide/svelte/icons/image";
  import Pencil from "@lucide/svelte/icons/pencil";
  import Upload from "@lucide/svelte/icons/upload";
  import X from "@lucide/svelte/icons/x";
  import type { GimpStatus, TemplateSummary } from "#shared/protocol.ts";
  import type { Host } from "#lib/host.ts";

  // A folder of templates, Your own or a brand's, sub-brand's or series', with GIMP's preview of each. GIMP files come
  // in by being dropped here or picked, and are copied: the user's own file stays where it was.
  let {
    templates,
    collectionId,
    description,
    host,
    gimp,
    onEdit,
    onRemove,
  }: {
    templates: TemplateSummary[];
    /** Whose they are: a brand's, sub-brand's or series' id, or null for Your own. */
    collectionId: string | null;
    description: string;
    host: Host;
    gimp: GimpStatus | undefined;
    /** Opens the template itself as a graphic project, to change it. */
    onEdit: (name: string) => void;
    onRemove: (name: string) => void;
  } = $props();

  let picker = $state<HTMLInputElement>();
  let dragging = $state(false);
  let adding = $state(false);
  let status = $state<{ text: string; error: boolean } | null>(null);

  const XCF = /\.xcf$/i;
  const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));
  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

  /** Copies each GIMP file in, one at a time; a template of the same name is replaced once the user agrees. */
  async function add(files: File[]) {
    const gimpFiles = files.filter((file) => XCF.test(file.name));
    if (!gimpFiles.length) {
      status = { text: "Only GIMP files (.xcf) can be templates.", error: true };
      return;
    }
    const names = gimpFiles.map((file) => file.name.replace(XCF, ""));
    const replacing = names.filter((name) => templates.some((template) => template.name.toLowerCase() === name.toLowerCase()));
    if (replacing.length && !confirm(`Replace the template${replacing.length === 1 ? "" : "s"} ${listed(replacing)} with the file${replacing.length === 1 ? "" : "s"} you added?`)) return;
    adding = true;
    status = { text: `Adding ${listed(names)}…`, error: false };
    const added: string[] = [];
    const problems: string[] = [];
    for (const file of gimpFiles) {
      const query = new URLSearchParams({ name: file.name, ...(collectionId ? { collection: collectionId } : {}) });
      try {
        const res = await host.api(`/api/templates?${query}`, { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } });
        const body = (await res.json().catch(() => ({}))) as { name?: string; error?: string };
        if (res.ok && body.name) added.push(body.name);
        else problems.push(body.error ?? `${file.name} wasn't added (${res.status}).`);
      } catch (error) {
        problems.push(`${file.name} wasn't added: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const skipped = files.length - gimpFiles.length;
    adding = false;
    status = {
      text: [added.length ? `Added ${listed(added)}.` : "", skipped ? `Left out ${skipped} file${skipped === 1 ? "" : "s"} that ${skipped === 1 ? "isn't a GIMP file" : "aren't GIMP files"}.` : "", ...problems].filter(Boolean).join(" "),
      error: problems.length > 0,
    };
  }

  function picked(event: Event & { currentTarget: HTMLInputElement }) {
    const files = [...(event.currentTarget.files ?? [])];
    // The same files can be picked again.
    event.currentTarget.value = "";
    if (files.length) void add(files);
  }

  function remove(template: TemplateSummary) {
    if (confirm(`Remove the template ${template.name}? Its GIMP file here is deleted; graphics made from it keep their copy.`)) onRemove(template.name);
  }

  const button = "h-8 rounded-md border px-3 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50";
</script>

<div
  class="flex flex-col gap-2 p-4 transition-colors {dragging ? 'bg-primary/5' : ''}"
  role="group"
  aria-label="Templates"
  ondragover={(event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragging = true;
  }}
  ondragleave={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) dragging = false;
  }}
  ondrop={(event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragging = false;
    void add([...(event.dataTransfer?.files ?? [])]);
  }}
>
  <div class="flex items-center gap-2">
    <p class="flex-1 text-sm">Templates</p>
    <input bind:this={picker} type="file" accept=".xcf" multiple hidden onchange={picked} />
    <button type="button" class="{button} flex items-center gap-1.5" disabled={adding} onclick={() => picker?.click()}>
      <Upload class="size-3.5" />
      Add templates
    </button>
  </div>
  <p class="text-xs text-muted-foreground">{description}</p>

  {#if templates.length}
    <ul class="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Templates">
      {#each templates as template (template.name)}
        <li class="flex min-w-0 flex-col overflow-hidden rounded-md border bg-background">
          <div class="relative flex aspect-video items-center justify-center bg-muted">
            {#if template.preview}
              <img src={host.url(template.preview.url)} alt="Preview of {template.name}" class="absolute inset-0 size-full object-contain" loading="lazy" />
            {:else}
              <Image class="size-5 text-muted-foreground" />
            {/if}
          </div>
          <div class="flex items-center gap-1 py-1 pr-1 pl-2">
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs" title={template.file}>{template.name}</p>
              <p class="truncate text-2xs text-muted-foreground" title={template.previewFailed}>
                {#if template.preview}
                  {template.preview.width}×{template.preview.height}
                {:else if template.previewFailed}
                  Can't open it
                {:else if gimp?.state === "found"}
                  Making a preview…
                {:else}
                  GIMP makes its preview
                {/if}
              </p>
            </div>
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="Edit the template {template.name}"
              title="Change the template itself, with the agent or in GIMP"
              onclick={() => onEdit(template.name)}
            >
              <Pencil class="size-3.5" />
            </button>
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
              aria-label="Remove the template {template.name}"
              title="Remove this template"
              onclick={() => remove(template)}
            >
              <X class="size-3.5" />
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {:else}
    <button
      type="button"
      class="flex flex-col items-center gap-1.5 rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground transition-colors hover:bg-accent {dragging
        ? 'border-primary text-foreground'
        : ''}"
      disabled={adding}
      onclick={() => picker?.click()}
    >
      <Image class="size-5" />
      <span class="text-foreground">Drop GIMP files (.xcf) here, or click to pick them</span>
      <span>Each is copied in; your file stays where it is.</span>
    </button>
  {/if}
  {#if status?.text}
    <p class="text-xs {status.error ? 'text-destructive' : 'text-muted-foreground'}" aria-live="polite">{status.text}</p>
  {/if}
</div>
