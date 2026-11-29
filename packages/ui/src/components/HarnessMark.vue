<script lang="ts">
/** Whether a harness has a mark of its own rather than the plain square the others share. */
export const hasMark = (id: string) => id === "claude-code" || id === "codex";
</script>

<script setup lang="ts">
/** A harness's mark for its switch: Claude Code's starburst, Codex's cloud with its prompt, a plain square otherwise. */
defineProps<{ id: string }>();
const CODEX_MARK_LICENSE = `MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
const RAYS = [
  [9.53, 8.47, 14.69, 10.07],
  [8.96, 9.28, 11.36, 12.48],
  [8.02, 9.6, 8.09, 14.6],
  [7.08, 9.31, 5, 12.25],
  [6.49, 8.52, 1.37, 10.26],
  [6.47, 7.53, 2.46, 6.29],
  [7.04, 6.72, 4.17, 2.88],
  [7.98, 6.4, 7.92, 2.6],
  [8.92, 6.69, 11.98, 2.36],
  [9.51, 7.48, 13.21, 6.23],
] as const;
</script>

<template>
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" class="hmark">
    <g
      v-if="id === 'claude-code'"
      stroke="var(--logo-claude)"
      stroke-width="1.9"
      stroke-linecap="round"
    >
      <line v-for="(r, i) in RAYS" :key="i" :x1="r[0]" :y1="r[1]" :x2="r[2]" :y2="r[3]" />
    </g>
    <template v-else-if="id === 'codex'">
      <!-- Codex's mark, from @lobehub/icons (MIT). -->
      <metadata>{{ CODEX_MARK_LICENSE }}</metadata>
      <defs>
        <linearGradient
          id="hmark-codex"
          x1="12"
          x2="12"
          y1="0"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop stop-color="#b1a7ff" />
          <stop offset=".5" stop-color="#7a9dff" />
          <stop offset="1" stop-color="#3941ff" />
        </linearGradient>
      </defs>
      <path
        transform="scale(.6667)"
        fill="url(#hmark-codex)"
        fill-rule="evenodd"
        d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"
      />
    </template>
    <rect v-else x="2" y="2" width="12" height="12" rx="3" fill="var(--k-harness)" />
  </svg>
</template>
