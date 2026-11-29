<script setup lang="ts">
import {
  NO_REPOSITORY,
  REPORT_THREADS,
  threadName,
  threadTotals,
  unreadUsageStores,
  usageRange,
  usageTokens,
  usageTotals,
  type UsageRow,
} from "@loadsheet/core";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import CopyButton from "../components/CopyButton.vue";
import SkillCoverage from "../components/SkillCoverage.vue";
import SkillSunburst from "../components/SkillSunburst.vue";
import SortHeader from "../components/SortHeader.vue";
import StateBox from "../components/StateBox.vue";
import TableBar from "../components/TableBar.vue";
import TableSpark from "../components/TableSpark.vue";
import { partialBy } from "../lib/coverage";
import { fmt, harnessName, plural } from "../lib/report";
import { useLoadsheet } from "../lib/state";
import { skillLinks } from "../lib/sunburst";
import { compareBy, useSort } from "../lib/table";
import { SPARK_DAYS, usageDaily, usageRows } from "../lib/usage";

/**
  Usage over the days the report holds, as `loadsheet usage` counts it, one question per tab: Projects (sessions,
  compactions and tokens by org, opening onto each project, every harness summed last), Threads (the heaviest
  threads by title) and Skill calls (the sunburst, the skills it holds, and
  which projects call each skill). `?tab=` holds the tab; a tab shows only
  when it has rows. A shared report carries no usage.
*/
const { report, shared } = useLoadsheet();
const route = useRoute();
const router = useRouter();
const totals = computed(() => usageTotals(report.value.usage));
const unread = computed(() => unreadUsageStores(report.value));
const counted = computed(
  () => !!(totals.value.all.sessions || totals.value.all.tokens || totals.value.subagentSessions),
);
const threads = computed(() => threadTotals(report.value.usage));
const skillCalls = computed(() => skillLinks(report.value.usage).reduce((n, l) => n + l.n, 0));

const tabs = computed(() =>
  [
    { id: "projects", label: "Projects", has: true },
    { id: "threads", label: "Threads", has: threads.value.length > 0 },
    { id: "skills", label: "Skill calls", has: skillCalls.value > 0 },
  ].filter((t) => t.has),
);
/** One tab is no tab list: Projects renders on its own, with no tabpanel naming a tab that isn't there. */
const multi = computed(() => tabs.value.length > 1);
const tabsRoot = computed(() =>
  multi.value ? { value: tab.value, "onUpdate:value": (id: string) => (tab.value = id) } : {},
);
const tab = computed({
  get: () => tabs.value.find((t) => t.id === route.query.tab)?.id ?? tabs.value[0]!.id,
  set: (id: string) =>
    void router.replace({
      query: { ...route.query, tab: id === tabs.value[0]!.id ? undefined : id },
      hash: route.hash,
    }),
});

const where = computed(() => {
  const r = report.value;
  const read = r.machines.filter((m) => m.reachable).length;
  const machines =
    read === r.machines.length
      ? plural(read, "machine")
      : `${fmt(read)} of ${plural(r.machines.length, "machine")}`;
  return r.machines.length > 1 ? `on ${machines}` : "on this machine";
});
const threadTokens = computed(() => threads.value.reduce((n, t) => n + t.tokens, 0));
const head = computed(() => {
  const range = `${usageRange(report.value.usage)}, ${where.value}`;
  if (tab.value === "threads")
    return {
      title: `${threads.value.length >= REPORT_THREADS ? `${fmt(threads.value.length)} heaviest threads` : plural(threads.value.length, "thread")}, ${usageTokens(threadTokens.value)} tokens`,
      sub: `By thread, ${range}.`,
    };
  if (tab.value === "skills")
    return {
      title: plural(skillCalls.value, "skill call"),
      sub: `By harness, project and skill, ${range}.`,
    };
  return {
    title: `${plural(totals.value.all.sessions, "session")}, ${usageTokens(totals.value.all.tokens)} tokens`,
    sub: `By org and project, ${range}.`,
  };
});

/** The usage's days as a phrase for the move prompts: "in the last 30 days", or "from … to …". */
/** The Skill calls tab's harness, set by the sunburst's chips and followed by the grid under it. */
const harness = ref<string | null>(null);
const span = computed(() => {
  const days = report.value.config.usageWindow;
  if (days !== undefined) return `in the last ${plural(days, "day")}`;
  const range = usageRange(report.value.usage);
  return range?.startsWith("on ") ? range : range ? `from ${range}` : "";
});

/** The days `loadsheet usage --days` bounded the usage to; empty when it holds every day. */
const bound = computed(() => {
  const days = report.value.config.usageWindow;
  return days === undefined ? "" : ` in the last ${plural(days, "day")}`;
});

// Projects.
/** Percent of a row's sessions that compacted, whole, as the table writes it. */
const rate = (row: UsageRow) =>
  row.sessions ? Math.round((row.compacted / row.sessions) * 100) : 0;
type ProjectCol = "sessions" | "compacted" | "tokens";
const { sort, by } = useSort<ProjectCol>("tokens");
const value = (row: UsageRow) => (sort.key === "compacted" ? rate(row) : row[sort.key]);
const open = reactive(new Set<string>());
const more = reactive(new Set<string>());
const rows = computed(() =>
  usageRows(totals.value, open, more, (a, b) => compareBy(value, sort.dir)(a, b)),
);
/** Every row but the total, which the bars and tints measure against. */
const parts = computed(() =>
  rows.value.flatMap((r) => (r.t !== "more" && r.key !== "all" ? [r.row] : [])),
);
const maxOf = (pick: (row: UsageRow) => number) =>
  parts.value.reduce((max, row) => Math.max(max, pick(row)), 0);
const daily = computed(() => usageDaily(report.value.usage));

function toggle(key: string) {
  if (open.has(key)) open.delete(key);
  else open.add(key);
}
function onKey(e: KeyboardEvent, go: () => void) {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  go();
}

// Threads.
/** Threads the table lists before "Show more", and how many more each press shows. */
const THREADS_TOP = 5;
const THREADS_STEP = 25;
const threadsShown = ref(THREADS_TOP);
const threadRows = computed(() => threads.value.slice(0, threadsShown.value));
const threadsRest = computed(() => {
  const rest = threads.value.slice(threadsShown.value);
  return {
    n: Math.min(rest.length, THREADS_STEP),
    tokens: rest.reduce((n, each) => n + each.tokens, 0),
  };
});
</script>

<template>
  <main class="pg-body narrow">
    <p v-if="!shared && unread.length" role="status">
      Usage is incomplete. Could not read: {{ unread.join(", ") }}.
    </p>
    <template v-if="report.usage && counted">
      <div class="ph">
        <div>
          <h1 class="px">{{ head.title }}</h1>
          <p class="sub">{{ head.sub }}</p>
        </div>
      </div>
      <component :is="multi ? Tabs : 'div'" v-bind="tabsRoot" class="utabs">
        <TabsList v-if="multi" aria-label="Usage">
          <TabsTab v-for="t in tabs" :key="t.id" :value="t.id">{{ t.label }}</TabsTab>
        </TabsList>
        <component :is="multi ? TabsPanel : 'div'" v-bind="multi ? { value: 'projects' } : {}">
          <div class="ccard">
            <table class="ctable ut">
              <thead>
                <tr>
                  <th>Org</th>
                  <SortHeader col="sessions" :sort="sort" right @sort="by('sessions')"
                    >Sessions</SortHeader
                  >
                  <SortHeader col="compacted" :sort="sort" right @sort="by('compacted')"
                    >Compacted</SortHeader
                  >
                  <SortHeader col="tokens" :sort="sort" right @sort="by('tokens')"
                    >Tokens</SortHeader
                  >
                  <th v-if="daily.size" class="sp">{{ SPARK_DAYS }} days</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="r in rows" :key="r.key">
                  <tr v-if="r.t === 'more'" class="more-row" :class="{ l1: r.level }">
                    <td :colspan="daily.size ? 5 : 4">
                      <button type="button" class="more-b" @click="more.add(r.list)">
                        <span class="mi"
                          ><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                            <path
                              d="M2.5 4.5 6 8l3.5-3.5"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.5"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            /></svg
                        ></span>
                        Show {{ r.n }} more<span class="mv num"
                          >{{ usageTokens(r.tokens) }} tokens</span
                        >
                      </button>
                    </td>
                  </tr>
                  <tr
                    v-else
                    :class="[
                      r.t === 'grp' ? 'grp' : 'it l1',
                      {
                        open: r.t === 'grp' && r.open,
                        all: r.key === 'all',
                        h: r.key.startsWith('all:'),
                        nr: r.row.name === NO_REPOSITORY,
                      },
                    ]"
                    :tabindex="r.t === 'grp' && r.canOpen ? 0 : undefined"
                    :aria-expanded="r.t === 'grp' && r.canOpen ? r.open : undefined"
                    @click="r.t === 'grp' && r.canOpen && toggle(r.key)"
                    @keydown="r.t === 'grp' && r.canOpen && onKey($event, () => toggle(r.key))"
                  >
                    <td>
                      <span v-if="r.t === 'grp'" class="car"
                        ><svg
                          v-if="r.canOpen"
                          width="12"
                          height="12"
                          viewBox="0 0 12 12"
                          aria-hidden="true"
                        >
                          <path
                            d="M4.5 2.5 8 6 4.5 9.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          /></svg></span
                      ><span class="nm">{{ r.label }}</span
                      ><span v-if="r.key === 'all' && totals.subagentSessions" class="note"
                        >plus {{ plural(totals.subagentSessions, "subagent session") }}</span
                      >
                    </td>
                    <template v-if="r.key === 'all'">
                      <td class="r num">{{ fmt(r.row.sessions) }}</td>
                      <td class="r num">{{ rate(r.row) }}%</td>
                      <td class="r num">{{ usageTokens(r.row.tokens) }}</td>
                    </template>
                    <template v-else>
                      <td class="r">
                        <TableBar
                          :value="r.row.sessions"
                          :max="maxOf((x) => x.sessions)"
                          :label="fmt(r.row.sessions)"
                        />
                      </td>
                      <!-- No tint: a session read only from Codex's state shows no compactions, observed or not. -->
                      <td class="r num">{{ rate(r.row) }}%</td>
                      <td class="r">
                        <TableBar
                          :value="r.row.tokens"
                          :max="maxOf((x) => x.tokens)"
                          :label="usageTokens(r.row.tokens)"
                        />
                      </td>
                    </template>
                    <td v-if="daily.size" class="sp">
                      <TableSpark v-if="daily.get(r.key)" :values="daily.get(r.key)!" />
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </component>
        <TabsPanel v-if="threads.length" value="threads">
          <div class="ccard">
            <table class="ctable tt">
              <thead>
                <tr>
                  <th>Thread</th>
                  <th>Harness</th>
                  <th class="r">Tokens</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in threadRows" :key="`${t.harness}:${t.id}`" :class="{ nt: !t.title }">
                  <td>
                    <span class="nm">{{ threadName(t) }}</span>
                  </td>
                  <td class="hn">{{ harnessName(t.harness) }}</td>
                  <td class="r">
                    <TableBar
                      :value="t.tokens"
                      :max="threads[0]!.tokens"
                      :label="usageTokens(t.tokens)"
                    />
                  </td>
                </tr>
                <tr v-if="threadsRest.n" class="more-row">
                  <td colspan="3">
                    <button type="button" class="more-b" @click="threadsShown += THREADS_STEP">
                      <span class="mi"
                        ><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path
                            d="M2.5 4.5 6 8l3.5-3.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          /></svg
                      ></span>
                      Show {{ threadsRest.n }} more<span class="mv num"
                        >{{ usageTokens(threadsRest.tokens) }} tokens in the rest</span
                      >
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </TabsPanel>
        <TabsPanel v-if="skillCalls" value="skills">
          <SkillSunburst v-model:harness="harness" :usage="report.usage" :sheets="report.sheet" />
          <SkillCoverage
            :usage="report.usage"
            :sheets="report.sheet"
            :harness="harness"
            :readings="report.coverage"
            :partial="partialBy(report.config).length > 0"
            :span="span"
          />
        </TabsPanel>
      </component>
    </template>
    <StateBox v-else-if="shared" title="Usage stays on your machines">
      A shared link leaves out your projects and their sessions and tokens. Run this where your
      agents run to see them.
      <template #actions>
        <div class="cmd">
          <code><span class="pr" aria-hidden="true">$</span>npx loadsheet usage</code>
          <CopyButton text="npx loadsheet usage" label="Copy command" />
        </div>
      </template>
    </StateBox>
    <StateBox v-else-if="!unread.length" title="Nothing to count yet">
      No session{{ bound }} said its project or tokens.
    </StateBox>
  </main>
</template>
