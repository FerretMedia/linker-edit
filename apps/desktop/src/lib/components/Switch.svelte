<script lang="ts">
  let {
    label,
    checked,
    disabled = false,
    onChange,
  }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void } = $props();
</script>

<button
  type="button"
  role="switch"
  aria-label={label}
  aria-checked={checked}
  {disabled}
  class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 {checked
    ? 'bg-primary'
    : 'bg-input'}"
  onclick={() => onChange(!checked)}
>
  <span class="inline-block size-4 rounded-full bg-white shadow-sm transition-transform {checked ? 'translate-x-4.5' : 'translate-x-0.5'}"></span>
</button>
