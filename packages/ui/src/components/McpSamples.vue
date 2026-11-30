<script setup lang="ts">
import { computed } from "vue";
import { type McpRefusedCall, refusalText } from "../lib/mcp";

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
}>();
defineEmits<{ sample: [] }>();

const called = computed(() => [...new Set(props.sampled)]);
</script>

<template>
  <section class="mc-sec" aria-labelledby="mc-samples">
    <h3 id="mc-samples" class="mc-sh">Sample calls</h3>
    <template v-if="canSample">
      <p class="mc-small">
        Calls each tool marked read-only once from this tab, with your sign-in, to measure its
        answer. Tools that aren't marked read-only are never called.
      </p>
      <div>
        <button
          type="button"
          data-slot="button"
          data-size="sm"
          :disabled="sampling"
          @click="$emit('sample')"
        >
          {{ sampling ? "Calling…" : called.length ? "Call them again" : "Call read-only tools" }}
        </button>
      </div>
    </template>
    <template v-if="called.length">
      <p class="mc-who">Called</p>
      <ul class="mc-tools mc-called">
        <li v-for="name in called" :key="name">
          <span class="mc-tn">{{ name }}</span>
        </li>
      </ul>
    </template>
    <template v-if="refused?.length">
      <p class="mc-who">Not called</p>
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
