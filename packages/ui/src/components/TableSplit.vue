<script setup lang="ts">
/**
  A composition cell, such as merged, closed and open out of every pull request: one track split into its parts,
  the first in the accent, and the label beside it.
*/
const props = defineProps<{ parts: readonly number[]; label: string }>();
const total = () => props.parts.reduce((a, b) => a + b, 0);
const width = (part: number) => `${total() ? (part / total()) * 100 : 0}%`;
</script>

<template>
  <span class="tcell"
    ><span class="trk split" aria-hidden="true"
      ><i
        v-for="(part, i) in parts"
        :key="i"
        :class="`p${i}`"
        :style="{ width: width(part) }" /></span
    ><span class="num">{{ label }}</span></span
  >
</template>
