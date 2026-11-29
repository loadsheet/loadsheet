<script setup lang="ts">
import { computed } from "vue";

/** A count or token cell: the number, and a track scaled to the column's largest row. */
const props = defineProps<{ value: number; max: number; label: string }>();
const width = computed(
  () => `${props.max > 0 ? Math.min(100, (props.value / props.max) * 100) : 0}%`,
);
</script>

<template>
  <span class="tcell"
    ><span class="trk" aria-hidden="true"><i :style="{ width }" /></span
    ><span class="num">{{ label }}</span></span
  >
</template>
