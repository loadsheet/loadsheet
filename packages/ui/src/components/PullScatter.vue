<script setup lang="ts">
import { computed } from "vue";

/**
  How two rates of the same models relate: one-shot (up is better) against follow-up commits per pull request (left is
  better), one bubble per model sized by its pull requests. The caller leaves out models with too few to read.
*/
export interface ScatterPoint {
  name: string;
  /** Follow-up commits per pull request. */
  followUps: number;
  /** Percent of merged pull requests with no follow-up commit. */
  oneShot: number;
  pulls: number;
}
const props = defineProps<{ points: readonly ScatterPoint[] }>();

/** The x axis ends on the next half commit past the largest value, with a little room. */
const xMax = computed(() =>
  Math.max(0.5, Math.ceil((Math.max(...props.points.map((p) => p.followUps)) * 1.15) / 0.5) * 0.5),
);
const xTicks = computed(() => {
  const step = xMax.value > 3 ? 1 : 0.5;
  return Array.from({ length: Math.floor(xMax.value / step) + 1 }, (_, i) => i * step);
});
const most = computed(() => Math.max(...props.points.map((p) => p.pulls)));
const dots = computed(() =>
  props.points.map((p) => {
    const x = (p.followUps / xMax.value) * 100;
    return {
      ...p,
      x,
      y: 100 - p.oneShot,
      size: Math.round(10 + 22 * Math.sqrt(p.pulls / most.value)),
      left: x > 62,
    };
  }),
);
const label = computed(
  () =>
    `One-shot against follow-up commits per pull request: ${props.points
      .map((p) => `${p.name}, ${p.oneShot}% one-shot, ${p.followUps.toFixed(1)} follow-ups`)
      .join("; ")}.`,
);
</script>

<template>
  <figure class="psc" role="img" :aria-label="label">
    <div class="psc-y" aria-hidden="true">One-shot</div>
    <div class="psc-plot" aria-hidden="true">
      <span v-for="t in [0, 50, 100]" :key="`y${t}`" class="psc-gy" :style="{ top: `${100 - t}%` }"
        ><span>{{ t }}%</span></span
      >
      <span
        v-for="t in xTicks"
        :key="`x${t}`"
        class="psc-gx"
        :style="{ left: `${(t / xMax) * 100}%` }"
        ><span>{{ t }}</span></span
      >
      <span
        v-for="d in dots"
        :key="d.name"
        class="psc-d"
        :class="{ left: d.left }"
        :style="{ left: `${d.x}%`, top: `${d.y}%`, '--d': `${d.size}px` }"
        ><i /><span class="psc-l">{{ d.name }}</span></span
      >
    </div>
    <div class="psc-x" aria-hidden="true">Follow-up commits per pull request</div>
  </figure>
</template>
