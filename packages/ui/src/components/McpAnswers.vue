<script setup lang="ts">
import { computed, ref } from "vue";
import SortHeader from "./SortHeader.vue";
import TableBar from "./TableBar.vue";
import TableSplit from "./TableSplit.vue";
import { fmt } from "../lib/report";
import {
  type McpCheckAnswer,
  adviceTitle,
  adviceWhere,
  causeTitle,
  mcpMd,
  percent,
  placesOf,
} from "../lib/mcp";
import { compareBy, useSort } from "../lib/table";

/**
  Each call's answer: its tool, what every cause removes together as a share of the answer, and its tokens; the most
  removable first, the top five and then "Show N more". Under each answer, one row per cause with its own share of the
  whole answer, since causes overlap and never add up; then the answer's advice and what each client does with it.
  `labels` names the clients.
*/
const props = defineProps<{ answers: McpCheckAnswer[]; labels: Record<string, string> }>();

const TOP = 5;
type Col = "removable" | "tokens";
const { sort, by } = useSort<Col>("removable");
const value = (a: McpCheckAnswer, col: Col) =>
  col === "removable" ? a.removable.tokens : a.tokens;
const rows = computed(() =>
  [...props.answers].sort(compareBy((a) => value(a, sort.key), sort.dir)),
);
const open = ref(false);
const shown = computed(() => (open.value ? rows.value : rows.value.slice(0, TOP)));
const rest = computed(() => rows.value.slice(TOP));
const max = computed(() => Math.max(0, ...props.answers.map((a) => a.tokens)));
const causes = (a: McpCheckAnswer) => [...a.causes].sort((x, y) => y.tokens - x.tokens);
const removable = (a: McpCheckAnswer) =>
  a.removable.tokens ? `${percent(a.removable.share)} · ${fmt(a.removable.tokens)}` : "0%";
</script>

<template>
  <section class="mc-sec" aria-labelledby="mc-answers">
    <h3 id="mc-answers" class="mc-sh">What the answers cost</h3>
    <p class="mc-small">
      Claude tokens per answer. Removable is what dropping every cause under it saves together; the
      causes overlap, so each shows its own share.
    </p>
    <div class="ccard">
      <table class="ctable mc-at">
        <thead>
          <tr>
            <th>Call</th>
            <SortHeader col="removable" :sort="sort" right @sort="by('removable')"
              >Removable</SortHeader
            >
            <SortHeader col="tokens" :sort="sort" right @sort="by('tokens')">Tokens</SortHeader>
          </tr>
        </thead>
        <tbody>
          <template v-for="a in shown" :key="a.call">
            <tr class="mc-ans">
              <td>
                <span class="mc-tn">{{ a.tool }}</span
                ><span v-if="a.isError" class="chip mc-err">error</span>
              </td>
              <td class="r">
                <TableSplit
                  :parts="[a.removable.tokens, Math.max(0, a.tokens - a.removable.tokens)]"
                  :label="removable(a)"
                />
              </td>
              <td class="r">
                <TableBar :value="a.tokens" :max="max" :label="fmt(a.tokens)" />
              </td>
            </tr>
            <tr v-for="c in causes(a)" :key="`${a.call}:${c.cause}`" class="mc-cause">
              <td>
                <span class="nm">{{ causeTitle(c.cause) }}</span>
                <template v-if="c.keys?.length">
                  <code v-for="k in c.keys" :key="k" class="mc-key">{{ k }}</code>
                </template>
                <span v-else class="mc-where">{{ placesOf(c.count) }}</span>
              </td>
              <td class="r">
                <TableSplit
                  :parts="[c.tokens, Math.max(0, a.tokens - c.tokens)]"
                  :label="percent(c.share)"
                />
              </td>
              <td class="r num mc-out">{{ fmt(c.tokens) }}</td>
            </tr>
            <tr v-if="a.advice.length || a.clientFindings.length" class="mc-anote">
              <td colspan="3">
                <ul>
                  <li v-for="(x, i) in a.advice" :key="`a${i}`">
                    <i class="mc-dot s-info" />
                    <span>
                      <b>{{ adviceTitle(x.rule) }}</b>
                      <span v-html="mcpMd(x.message)" />
                      <code v-for="k in x.keys ?? []" :key="k" class="mc-key">{{ k }}</code>
                      <span v-if="adviceWhere(x)" class="mc-where">{{ adviceWhere(x) }}</span>
                      <span class="mc-own" v-html="mcpMd(x.fix)" />
                    </span>
                  </li>
                  <li v-for="(f, i) in a.clientFindings" :key="`f${i}`">
                    <i class="mc-dot" :class="`s-${f.severity}`" />
                    <span
                      ><b>{{ labels[f.client] ?? f.client }}</b>
                      <span v-html="mcpMd(f.message)" />
                      <a v-if="f.source?.url" :href="f.source.url" target="_blank" rel="noopener"
                        >Source</a
                      ></span
                    >
                  </li>
                </ul>
              </td>
            </tr>
          </template>
          <tr v-if="rest.length" class="more-row">
            <td colspan="3">
              <button type="button" class="more-b" @click="open = !open">
                <span class="mi" :class="{ up: open }"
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
                <template v-if="open">Show less</template>
                <template v-else
                  >Show {{ rest.length }} more<span class="mv num"
                    >{{ fmt(rest.reduce((n, a) => n + a.removable.tokens, 0)) }} removable tokens in
                    the rest</span
                  ></template
                >
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
