<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  type McpRefusedCall,
  type McpSamplePreview,
  refusalText,
  sampleFailureText,
} from "../lib/mcp";

/**
  The sample calls: which tools were called, which were refused and why, and, when the host can call tools from this
  tab (`canSample`), the button that asks it to call the read-only ones. It only renders what the host passes and emits
  `sample`; the host makes the calls.
*/
const props = defineProps<{
  /** The tools whose answers are on the page. */
  sampled: string[];
  refused?: McpRefusedCall[];
  canSample?: boolean;
  /** True while the host is calling. */
  sampling?: boolean;
  preview?: McpSamplePreview[];
  previewRefused?: McpRefusedCall[];
  /** Why the host couldn't call at all. */
  failed?: { reason: string; status?: number };
  /** The tab calls with the visitor's sign-in. */
  signedIn?: boolean;
}>();
defineEmits<{ sample: [selected?: string[]]; cancel: [] }>();

const called = computed(() => [...new Set(props.sampled)]);
const selected = ref<string[]>([]);
watch(
  () => props.preview,
  () => {
    selected.value = [];
  },
);
</script>

<template>
  <section class="mc-sec" aria-labelledby="mc-samples">
    <h3 id="mc-samples" class="mc-sh">Sample calls</h3>
    <template v-if="canSample">
      <p class="mc-small">
        Review the tools and arguments before making calls from this tab{{
          signedIn ? " with your sign-in" : ""
        }}. Read-only is the server's claim, not a guarantee: a call could change your data. Select
        only calls you trust. Nothing goes to loadsheet.dev.
      </p>
      <p v-if="failed" class="mc-small">{{ sampleFailureText(failed) }}</p>
      <form v-if="preview" @submit.prevent="$emit('sample', selected.slice())">
        <ul v-if="preview.length" class="mc-per">
          <li v-for="call in preview" :key="call.name">
            <label>
              <input v-model="selected" type="checkbox" :value="call.name" />
              <span class="mc-tn">{{ call.name }}</span>
              <code>{{ JSON.stringify(call.arguments) }}</code>
            </label>
          </li>
        </ul>
        <template v-if="previewRefused?.length">
          <p class="mc-who">Skipped in this preview</p>
          <ul class="mc-per">
            <li v-for="(r, i) in previewRefused" :key="i">
              <span class="mc-tn">{{ r.name }}</span>
              <span>{{ refusalText(r) }}</span>
            </li>
          </ul>
        </template>
        <p v-else-if="!preview.length" class="mc-none">No tools to preview.</p>
        <button
          type="button"
          v-if="preview.length"
          data-slot="button"
          data-size="sm"
          :disabled="!selected.length || sampling"
        >
          Call selected tools
        </button>
        <button type="button" data-slot="button" data-size="sm" @click="$emit('cancel')">
          Cancel
        </button>
      </form>
      <div v-else>
        <button
          type="button"
          data-slot="button"
          data-size="sm"
          :disabled="sampling"
          @click="$emit('sample')"
        >
          {{ sampling ? "Working…" : "Preview sample calls" }}
        </button>
      </div>
    </template>
    <template v-if="called.length">
      <p class="mc-who">{{ preview ? "Called in the last run" : "Called" }}</p>
      <ul class="mc-tools mc-called">
        <li v-for="name in called" :key="name">
          <span class="mc-tn">{{ name }}</span>
        </li>
      </ul>
    </template>
    <template v-if="refused?.length">
      <p class="mc-who">{{ preview ? "Not called in the last run" : "Not called" }}</p>
      <ul class="mc-per">
        <li v-for="(r, i) in refused" :key="i">
          <span class="mc-tn">{{ r.name }}</span>
          <span>{{ refusalText(r) }}</span>
        </li>
      </ul>
    </template>
    <p v-else-if="refused && !called.length && !canSample" class="mc-none">No calls were made.</p>
  </section>
</template>
