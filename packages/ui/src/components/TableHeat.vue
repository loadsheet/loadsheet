<script setup lang="ts">
import { computed } from "vue";
import { heatOf, type Better } from "../lib/table";

/**
  A rate cell: the rate, tinted by how far it sits from the All row's, teal where it is better and amber where it is
  worse, with the difference written out. A rate from too few samples (`low`) shows untinted and muted.
*/
const props = withDefaults(
  defineProps<{
    label: string;
    value: number;
    all: number;
    /** The largest distance in the column, which the full tint stands for. */
    spread: number;
    better: Better;
    low?: boolean;
    digits?: number;
    unit?: string;
  }>(),
  { low: false, digits: 0, unit: "" },
);
const heat = computed(() =>
  props.low
    ? { level: 0, delta: "" }
    : heatOf(props.value, props.all, props.spread, props.better, props.digits, props.unit),
);
</script>

<template>
  <td
    class="r num heat"
    :class="[heat.tone, { low }]"
    :style="heat.tone ? { '--heat': heat.level.toFixed(2) } : undefined"
  >
    {{ label }}<span v-if="heat.delta" class="dl">{{ heat.delta }}</span>
  </td>
</template>
