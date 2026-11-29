<script setup lang="ts">
import { computed } from "vue";

/** A row's tokens per day as one line, scaled to its own busiest day. */
const props = defineProps<{ values: readonly number[] }>();
const W = 64;
const H = 18;
const points = computed(() => {
  const max = Math.max(...props.values, 1);
  const step = props.values.length > 1 ? W / (props.values.length - 1) : 0;
  return props.values
    .map((v, i) => `${(i * step).toFixed(1)},${(H - 1 - (v / max) * (H - 2)).toFixed(1)}`)
    .join(" ");
});
</script>

<template>
  <svg class="spark" :width="W" :height="H" :viewBox="`0 0 ${W} ${H}`" aria-hidden="true">
    <polyline :points="points" fill="none" stroke-width="1.5" stroke-linejoin="round" />
  </svg>
</template>
