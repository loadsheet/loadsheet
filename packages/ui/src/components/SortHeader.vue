<script setup lang="ts">
import type { Sort } from "../lib/table";

/** A column header that sorts the table by its column; pressing it again flips the direction. */
defineProps<{ col: string; sort: Sort; right?: boolean }>();
defineEmits<{ sort: [col: string] }>();
</script>

<template>
  <th
    :class="{ r: right }"
    :aria-sort="sort.key === col ? (sort.dir === 'desc' ? 'descending' : 'ascending') : undefined"
  >
    <slot name="help" /><button
      type="button"
      class="sh"
      :class="{ on: sort.key === col }"
      @click="$emit('sort', col)"
    >
      <slot /><svg
        class="sa"
        :class="{ up: sort.key === col && sort.dir === 'asc' }"
        width="10"
        height="10"
        viewBox="0 0 10 10"
        aria-hidden="true"
      >
        <path
          d="M2.5 4 5 6.5 7.5 4"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
  </th>
</template>
