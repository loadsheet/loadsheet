<script setup lang="ts">
import { type WrappedData, wrappedData } from "@loadsheet/core";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { type RouteLocationRaw, useRoute, useRouter } from "vue-router";
import CopyButton from "../components/CopyButton.vue";
import StateBox from "../components/StateBox.vue";
import { useLoadsheet } from "../lib/state";
import { mergeCopy } from "../lib/wrapped/copy";
import { ICONS } from "../lib/wrapped/icons";
import { mountWrapped } from "../lib/wrapped/story";

/**
  loadsheet Wrapped: the user's last days with their agents as a story, from the report's usage. `?slide=` holds the
  slide on screen, and the story follows it on Back and Forward; `#share` holds the open share card. A shared report carries no usage, and the example is not the
  user's, so both get the command to run instead.
*/
const { report, shared, isExample } = useLoadsheet();
const route = useRoute();
const router = useRouter();
const elsewhere = computed(() => shared.value || isExample.value);
const hasUsage = computed(() => !elsewhere.value && !!report.value.usage?.tokens?.length);

const host = ref<HTMLElement>();
const empty = ref(false);
let story: ReturnType<typeof mountWrapped> | undefined;

// Each slide the reader steps to is a history entry, so Back and Forward walk the slides. The first slide, a slide
// the address asked for and auto-play take the entry they are on. While the story's own writes are under way, a
// change of `?slide=` is their echo, not Back or Forward.
let started = false,
  following = false,
  writing = 0;
function write(to: RouteLocationRaw, push: boolean) {
  writing++;
  void (push ? router.push(to) : router.replace(to)).finally(() => writing--);
}
function onSlide(slide: number) {
  const step = started && !following && route.query.auto !== "1";
  started = true;
  if (route.query.slide === String(slide)) return;
  write({ query: { ...route.query, slide: String(slide) }, hash: route.hash }, step);
}

onMounted(() => {
  if (!hasUsage.value || !host.value) return;
  // the checks feed fixed data and copy through these two globals
  const w = window as { __DATA_OVERRIDE?: WrappedData; __COPY_OVERRIDE?: object };
  const data = w.__DATA_OVERRIDE ?? wrappedData(report.value, { icons: ICONS });
  if (!data) {
    empty.value = true;
    return;
  }
  story = mountWrapped(host.value, data, {
    copy: mergeCopy(w.__COPY_OVERRIDE),
    slide: typeof route.query.slide === "string" ? Number(route.query.slide) : 1,
    auto: route.query.auto === "1",
    share: route.hash === "#share",
    onSlide,
    onShare: () => write({ query: route.query, hash: "#share" }, true),
    onShareClose: () => {
      if (route.hash === "#share") write({ query: route.query, hash: "" }, false);
    },
  });
});
watch(
  () => route.query.slide,
  (slide) => {
    const n = Number(slide);
    if (!story || !started || writing || !Number.isInteger(n) || n === story.api.slide) return;
    following = true;
    try {
      story.api.go(n);
    } finally {
      following = false;
    }
  },
);
watch(
  () => route.hash,
  (hash) => story?.openShare(hash === "#share"),
);
onBeforeUnmount(() => story?.destroy());
</script>

<template>
  <div v-if="hasUsage && !empty" ref="host" class="wrapped" />
  <main v-else class="pg-body narrow">
    <RouterLink class="back" :to="{ name: 'usage' }">← Usage</RouterLink>
    <StateBox v-if="elsewhere" title="Wrapped stays on your machines">
      Wrapped is drawn from your own sessions and tokens, which never leave your machines. Run this
      where your agents run to see it.
      <template #actions>
        <div class="cmd">
          <code><span class="pr" aria-hidden="true">$</span>npx loadsheet wrapped</code>
          <CopyButton text="npx loadsheet wrapped" label="Copy command" />
        </div>
      </template>
    </StateBox>
    <StateBox v-else title="Nothing to wrap yet">
      No session said its tokens, so there is no story to tell.
    </StateBox>
  </main>
</template>
