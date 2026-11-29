<script lang="ts">
  // The graphic changed after the user opened it in their own GIMP, which still shows it as it was.
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
</script>

<p class="flex gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
  <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />
  <span>
    This graphic changed after you opened it in GIMP, and GIMP still shows the version from before. Saving there would undo that change: use
    File › Revert in GIMP first, or open it in GIMP again from the Graphic panel.
  </span>
</p>
