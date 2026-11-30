<script setup lang="ts">
import { computed, ref } from "vue";
import SortHeader from "./SortHeader.vue";
import TableBar from "./TableBar.vue";
import { fmt } from "../lib/report";
import { type McpCheckBudget, plural } from "../lib/mcp";
import { compareBy, useSort } from "../lib/table";

/**
  What a server costs before any call, per tool: its description, input schema and whole entry in Claude tokens, heaviest
  first, the top five and then "Show N more". The instructions get their own row, since the tools' total leaves them out,
  and output schemas a column of their own, plain, since whether clients pass them to the model is unverified.
*/
const props = defineProps<{ budget: McpCheckBudget }>();

const TOP = 5;
type Col = "description" | "inputSchema" | "total" | "outputSchema";
const { sort, by } = useSort<Col>("total");
const open = ref(false);
const rows = computed(() => [...props.budget.tools].sort(compareBy((t) => t[sort.key], sort.dir)));
const shown = computed(() => (open.value ? rows.value : rows.value.slice(0, TOP)));
const rest = computed(() => rows.value.slice(TOP));
const max = (col: Col) =>
  Math.max(
    0,
    ...props.budget.tools.map((t) => t[col]),
    col === "total" ? props.budget.instructions : 0,
  );
const sum = (col: Col) => props.budget.tools.reduce((n, t) => n + t[col], 0);
const ratio = computed(() => props.budget.ratio.toLocaleString("en-US"));
</script>

<template>
  <section class="mc-sec" aria-labelledby="mc-budget">
    <h3 id="mc-budget" class="mc-sh">Tokens before any call</h3>
    <p class="mc-small">
      What initialize and tools/list put in context, in Claude tokens at {{ ratio }} characters
      each. Total leaves out output schemas: whether clients pass them to the model is unverified.
    </p>
    <div class="ccard">
      <table class="ctable mc-bt">
        <thead>
          <tr>
            <th>Tool</th>
            <SortHeader col="description" :sort="sort" right @sort="by('description')"
              >Description</SortHeader
            >
            <SortHeader col="inputSchema" :sort="sort" right @sort="by('inputSchema')"
              >Input schema</SortHeader
            >
            <SortHeader col="total" :sort="sort" right @sort="by('total')">Total</SortHeader>
            <SortHeader col="outputSchema" :sort="sort" right @sort="by('outputSchema')"
              >Output schema <span class="mc-unv">unverified</span></SortHeader
            >
          </tr>
        </thead>
        <tbody>
          <tr v-if="budget.instructions" class="mc-ins">
            <td><span class="nm">Instructions</span></td>
            <td class="r num mc-na">–</td>
            <td class="r num mc-na">–</td>
            <td class="r">
              <TableBar
                :value="budget.instructions"
                :max="max('total')"
                :label="fmt(budget.instructions)"
              />
            </td>
            <td class="r num mc-na">–</td>
          </tr>
          <tr v-for="t in shown" :key="t.tool">
            <td><span class="mc-tn">{{ t.tool }}</span></td>
            <td class="r">
              <TableBar
                :value="t.description"
                :max="max('description')"
                :label="fmt(t.description)"
              />
            </td>
            <td class="r">
              <TableBar
                :value="t.inputSchema"
                :max="max('inputSchema')"
                :label="fmt(t.inputSchema)"
              />
            </td>
            <td class="r">
              <TableBar :value="t.total" :max="max('total')" :label="fmt(t.total)" />
            </td>
            <td class="r num mc-out">{{ t.outputSchema ? fmt(t.outputSchema) : "–" }}</td>
          </tr>
          <tr v-if="rest.length" class="more-row">
            <td colspan="5">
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
                    >{{ fmt(rest.reduce((n, t) => n + t.total, 0)) }} tokens in the rest</span
                  ></template
                >
              </button>
            </td>
          </tr>
          <tr class="all">
            <td>
              <span class="nm">All {{ plural(budget.tools.length, "tool") }}</span>
            </td>
            <td class="r num">{{ fmt(sum("description")) }}</td>
            <td class="r num">{{ fmt(sum("inputSchema")) }}</td>
            <td class="r num">{{ fmt(budget.total) }}</td>
            <td class="r num mc-out">{{ fmt(budget.outputSchemas) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
