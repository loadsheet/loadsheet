<script setup lang="ts">
import CopyButton from "./CopyButton.vue";
import CopyIcon from "./CopyIcon.vue";
import type { FixView } from "../lib/report";
import { copied, copy } from "../lib/ui";

/**
  A fix as you copy it: a command after a `$`, a setting and its file, or a request in words for your agent. With
  `prompt`, a "Prompt" button copies the whole finding for your agent; a request in words then has no bare copy, since
  the prompt holds it.
*/
defineProps<{ fix: FixView; prompt?: string }>();
</script>

<template>
  <div class="cmd" :data-type="fix.type">
    <code v-if="fix.type === 'cmd'" :title="fix.text"
      ><span class="pr" aria-hidden="true">$</span>{{ fix.text }}</code
    >
    <code v-else-if="fix.type === 'set'" :title="`${fix.text} in ${fix.file}`"
      >{{ fix.text }}<span class="muted"> in {{ fix.file }}</span></code
    >
    <span v-else>{{ fix.text }}</span>
    <CopyButton
      v-if="!prompt || fix.type !== 'ask'"
      :text="fix.text"
      :label="
        fix.type === 'cmd'
          ? 'Copy command'
          : fix.type === 'set'
            ? 'Copy setting'
            : 'Copy prompt for your agent'
      "
    />
    <button
      v-if="prompt"
      type="button"
      data-slot="button"
      data-size="sm"
      class="cp cpp"
      :data-done="copied.key === prompt || undefined"
      aria-label="Copy a prompt for your agent: what was found, why it matters, and the fix"
      @click="copy(prompt, 'Copied. Paste it into your agent')"
    >
      <CopyIcon :done="copied.key === prompt" /><span>Prompt</span>
    </button>
  </div>
</template>
