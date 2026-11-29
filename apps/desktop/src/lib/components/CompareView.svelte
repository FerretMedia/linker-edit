<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import ChevronsLeftRight from "@lucide/svelte/icons/chevrons-left-right";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import ImageOff from "@lucide/svelte/icons/image-off";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import type { PlayableTimeline } from "#shared/protocol.ts";
  import { useHost } from "#lib/hostContext.ts";
  import { comparedMoment, matchMoment } from "#lib/player.ts";

  let {
    projectId,
    timeline,
    replaces,
    time,
    blocked,
  }: {
    projectId: string | null;
    /** The AI timeline, whose playhead picks the moment. */
    timeline: PlayableTimeline;
    /** The timeline it would replace. */
    replaces: { id: string; name: string };
    time: number;
    /** Why Resolve can't export pictures now; null when it can. */
    blocked: string | null;
  } = $props();
  const host = useHost();

  // Scrubbing moves the playhead every frame: Resolve is asked once it rests this long.
  const REST_MS = 200;

  /** One side's picture: on its way (over the last one, if any), shown, absent at this moment, or failed. */
  type Picture = { state: "loading"; url: string | null } | { state: "ready"; url: string } | { state: "none" } | { state: "error"; message: string };
  type Side = "before" | "ai";

  let pictures = $state<Record<Side, Picture>>({ before: { state: "loading", url: null }, ai: { state: "loading", url: null } });
  let before = $state<PlayableTimeline | null>(null);
  let beforeError = $state<string | null>(null);
  let divider = $state(50);
  let area: HTMLElement | undefined = $state();
  let dragging = false;

  const moment = $derived(comparedMoment(timeline, time));
  // Where the playhead's moment is in the replaced timeline: undefined while it loads, null when it isn't there.
  const beforeTime = $derived(before ? matchMoment(timeline, before, moment) : undefined);

  // A reason both sides share, such as another project open in Resolve, is said once over both.
  const notice = $derived(
    blocked ??
      (pictures.ai.state === "error" && pictures.before.state === "error" && pictures.ai.message === pictures.before.message ? pictures.ai.message : null),
  );

  const urlOf = (picture: Picture) => (picture.state === "ready" || picture.state === "loading" ? picture.url : null);

  function show(side: Side, next: Picture) {
    untrack(() => {
      const old = urlOf(pictures[side]);
      if (old && old !== urlOf(next)) URL.revokeObjectURL(old);
      pictures[side] = next;
    });
  }

  /** Has Resolve export timeline `id` at `at` seconds into one side, keeping the last picture up meanwhile. */
  function load(side: Side, id: string, at: number) {
    show(side, { state: "loading", url: untrack(() => urlOf(pictures[side])) });
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ id, at: String(at) });
        if (projectId) params.set("project", projectId);
        const response = await host().api(`/api/still?${params}`, { signal: controller.signal });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? `Resolve's picture didn't load (${response.status}).`);
        }
        const url = URL.createObjectURL(await response.blob());
        if (controller.signal.aborted) URL.revokeObjectURL(url);
        else show(side, { state: "ready", url });
      } catch (error) {
        if (!controller.signal.aborted) show(side, { state: "error", message: error instanceof Error ? error.message : String(error) });
      }
    }, REST_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }

  $effect(() => {
    // The replaced timeline's clips, for finding the same moment in it.
    const params = new URLSearchParams({ id: replaces.id });
    if (projectId) params.set("project", projectId);
    const controller = new AbortController();
    before = null;
    beforeError = null;
    host()
      .api(`/api/timeline?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as PlayableTimeline | { error: string };
        if ("error" in body) throw new Error(body.error);
        before = body;
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) beforeError = error instanceof Error ? error.message : String(error);
      });
    return () => controller.abort();
  });

  $effect(() => {
    // A reloaded AI timeline may look different at the same time.
    void timeline;
    if (!blocked) return load("ai", timeline.id, moment);
  });

  $effect(() => {
    if (blocked) return;
    if (beforeError) show("before", { state: "error", message: beforeError });
    else if (beforeTime === null) show("before", { state: "none" });
    else if (beforeTime !== undefined) return load("before", replaces.id, beforeTime);
  });

  onDestroy(() => {
    for (const picture of Object.values(pictures)) {
      const url = urlOf(picture);
      if (url) URL.revokeObjectURL(url);
    }
  });

  function drag(event: PointerEvent) {
    const rect = area!.getBoundingClientRect();
    divider = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100));
  }

  function onKey(event: KeyboardEvent) {
    const step = event.shiftKey ? 10 : 2;
    const next = { ArrowLeft: divider - step, ArrowRight: divider + step, Home: 0, End: 100 }[event.key];
    if (next === undefined) return;
    // The stage steps frames with these keys; here they move the divider.
    event.preventDefault();
    event.stopPropagation();
    divider = Math.min(100, Math.max(0, next));
  }
</script>

{#snippet side(picture: Picture, label: string, region: string)}
  {#if picture.state === "ready" || (picture.state === "loading" && picture.url)}
    <img src={picture.url} alt="{label} at this moment" draggable="false" class="size-full object-contain transition-opacity {picture.state === 'loading' ? 'opacity-60' : ''}" />
  {:else}
    <div class="absolute inset-y-0 flex flex-col items-center justify-center gap-1.5 overflow-hidden bg-neutral-900 px-4 text-center text-white/70" style={region}>
      {#if picture.state === "loading"}
        <LoaderCircle class="size-5 animate-spin" />
      {:else if picture.state === "none"}
        <ImageOff class="size-5 shrink-0" />
        <p class="text-xs font-medium">No matching frame</p>
        <p class="text-2xs text-white/50">"{replaces.name}" has nothing from this moment.</p>
      {:else if picture.state === "error" && !notice}
        <CircleAlert class="size-5 shrink-0" />
        <p class="text-2xs text-white/60">{picture.message}</p>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet badge(label: string, picture: Picture, place: string)}
  <span
    class="pointer-events-none absolute top-2 z-20 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[0.625rem] font-medium tracking-wide text-white uppercase {place}"
  >
    {#if picture.state === "loading"}<LoaderCircle class="size-3 animate-spin" />{/if}
    {label}
  </span>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={area}
  class="relative size-full cursor-ew-resize touch-none overflow-hidden bg-black select-none"
  onpointerdown={(event) => {
    dragging = true;
    area!.setPointerCapture(event.pointerId);
    drag(event);
  }}
  onpointermove={(event) => dragging && drag(event)}
  onpointerup={() => (dragging = false)}
  onpointercancel={() => (dragging = false)}
>
  <div class="absolute inset-0">
    {@render side(pictures.before, "Before", `left: 0; right: ${100 - divider}%`)}
  </div>
  <div class="absolute inset-0" style="clip-path: inset(0 0 0 {divider}%)">
    {@render side(pictures.ai, "AI", `left: ${divider}%; right: 0`)}
  </div>
  {@render badge("Before", pictures.before, "left-2")}
  {@render badge("AI", pictures.ai, "right-2")}

  <div class="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgb(0_0_0/40%)]" style="left: {divider}%"></div>
  <div
    class="absolute top-1/2 z-10 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-neutral-900 shadow-md outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
    style="left: {divider}%"
    role="slider"
    tabindex="0"
    aria-label="Divider between before and AI"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(divider)}
    aria-valuetext="{Math.round(divider)}% before"
    onkeydown={onKey}
  >
    <ChevronsLeftRight class="size-4" />
  </div>

  {#if notice}
    <div class="absolute inset-0 z-30 flex items-center justify-center bg-black/75 px-6 text-center text-xs text-white/80">{notice}</div>
  {/if}
</div>
