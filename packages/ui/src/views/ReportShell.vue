<script setup lang="ts">
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/vue/segmented-control";
import { computed } from "vue";
import { useRoute } from "vue-router";
import CopyIcon from "../components/CopyIcon.vue";
import HarnessMark from "../components/HarnessMark.vue";
import Logo from "../components/Logo.vue";
import StateBox from "../components/StateBox.vue";
import ThemeToggle from "../components/ThemeToggle.vue";
import CopyButton from "../components/CopyButton.vue";
import { useHarness } from "../lib/harness";
import { usePickReport } from "../lib/open";
import { harnessName, shareLink } from "../lib/report";
import { useLoadsheet } from "../lib/state";
import { copied, copy } from "../lib/ui";

const h = useHarness();
const route = useRoute();
// The switch changes Setup and its fixes; the usage page counts every harness at once.
const shown = computed(() =>
  route.name !== "report" && route.name !== "fixes"
    ? []
    : h.all.value.filter((x) => x.hasReport || x.id === h.current.value),
);
const pickReport = usePickReport();
const { report, shared, linkError, shareBase, shareForm } = useLoadsheet();
/** The report's pages. Setup is the report and its fixes; Usage is there only when the report holds usage. */
const pages = computed(() => {
  const keep = { query: { h: route.query.h, r: route.query.r }, hash: route.hash };
  return [
    { label: "Setup", to: { name: "report", ...keep }, on: route.name !== "usage" },
    ...(report.value.usage
      ? [{ label: "Usage", to: { name: "usage", ...keep }, on: route.name === "usage" }]
      : []),
  ];
});
const wrapped = computed(() => !shared.value && !!report.value.usage?.tokens?.length);
async function share() {
  copy(
    await shareLink(
      report.value,
      shareBase(),
      route.path,
      typeof route.query.h === "string" ? route.query.h : undefined,
      shareForm,
    ),
    "Link copied. The report travels in the link itself",
    "share",
  );
}
</script>

<template>
  <header class="bar">
    <div class="left">
      <RouterLink :to="{ name: 'home' }" class="home-link" aria-label="loadsheet home"
        ><Logo :size="19" word
      /></RouterLink>
      <nav v-if="pages.length > 1" class="pages" aria-label="Report pages">
        <RouterLink
          v-for="p in pages"
          :key="p.label"
          :to="p.to"
          :aria-current="p.on ? 'page' : undefined"
          >{{ p.label }}</RouterLink
        >
      </nav>
    </div>
    <SegmentedControl
      v-if="shown.length > 1"
      class="harness"
      aria-label="Harness"
      :value="h.current.value"
      @update:value="(v) => v && h.set(v)"
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem v-for="x in shown" :key="x.id" :value="x.id"
        ><HarnessMark :id="x.id" /><span class="hl">{{
          harnessName(x.id)
        }}</span></SegmentedControlItem
      >
    </SegmentedControl>
    <div class="right">
      <RouterLink v-if="wrapped" data-slot="button" data-size="sm" :to="{ name: 'wrapped' }"
        ><span><span class="wl">See your </span>Wrapped</span></RouterLink
      >
      <button type="button" data-slot="button" data-size="sm" class="share" @click="share">
        <CopyIcon v-if="copied.key === 'share'" done />Share
      </button>
      <ThemeToggle />
    </div>
  </header>
  <main v-if="linkError" class="pg-body">
    <StateBox title="This link doesn’t hold a report">
      The address is cut short or was made by a newer loadsheet. Ask for the link again, or open the
      JSON file.
      <template #actions>
        <button type="button" data-slot="button" data-variant="solid" @click="pickReport">
          Open a report file
        </button>
        <RouterLink data-slot="button" :to="{ name: 'home' }">Go home</RouterLink>
      </template>
    </StateBox>
  </main>
  <main v-else-if="h.empty.value && route.name !== 'usage'" class="pg-body">
    <StateBox :title="report.usage ? 'No setup data' : 'No sessions found'">
      <template v-if="report.usage">No startup-context data was recorded for this report.</template>
      <template v-else
        >loadsheet found no agent sessions to read. Run your agent once, then run this
        again.</template
      >
      <template #actions>
        <RouterLink
          v-if="report.usage || report.coverage.some((row) => row.unread?.length)"
          data-slot="button"
          :to="{ name: 'usage', query: route.query, hash: route.hash }"
          >Usage by project</RouterLink
        >
        <div class="cmd">
          <code><span class="pr" aria-hidden="true">$</span>npx loadsheet --ui</code>
          <CopyButton text="npx loadsheet --ui" label="Copy command" />
        </div>
      </template>
    </StateBox>
  </main>
  <RouterView v-else />
</template>
