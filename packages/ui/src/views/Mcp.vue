<script setup lang="ts">
import { useEventListener, usePreferredReducedMotion } from "@vueuse/core";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import Cmd from "../components/Cmd.vue";
import CopyIcon from "../components/CopyIcon.vue";
import McpAdvice from "../components/McpAdvice.vue";
import McpAnswers from "../components/McpAnswers.vue";
import McpBudget from "../components/McpBudget.vue";
import McpClientMark from "../components/McpClientMark.vue";
import McpProblem from "../components/McpProblem.vue";
import McpSamples from "../components/McpSamples.vue";
import SiteTop from "../components/SiteTop.vue";
import {
  type McpCheck,
  type McpCheckError,
  type McpProblem as McpProblemGroup,
  type McpRefusedCall,
  type McpSamplePreview,
  type McpSignIn,
  anchorOf,
  andList,
  clientStatus,
  hostOf,
  localCommand,
  mcpAuthPrompt,
  mcpFailure,
  mcpFixPrompt,
  mcpHash,
  mcpProblems,
  mcpTarget,
  mcpUrl,
  mcpVerdict,
  plural,
  shortUrl,
} from "../lib/mcp";
import { copied, copy, esc, hideTip, tipUnder } from "../lib/ui";

/**
  Checks an MCP server against every client. The host runs the check: it gets `check` with the URL, then passes the
  `url` it checked with `pending`, then `result` or `error`. When a server that wants a token offers an OAuth sign-in
  (`error.oauth`), the host says through `signIn` whether this browser can do it, and gets `signIn` when the visitor
  presses the button. Instead of a URL, the visitor can paste or drop a recorded session; the view emits `paste` with its
  text and the host checks it and passes `result` with no `url`. A URL fragment such as `#MCP0001-get-blog-post` (`mcpAnchor()`) scrolls to that diagnostic once
  the result is on screen and marks it. Under the problems sit loadsheet's advice on the tools list, the tokens it costs
  before any call, and each recorded call's answer, when `result` has them. When the host can call tools from this tab
  (`canSample`) or has tried (`refused`), the sample calls follow; the view emits `sample` when the visitor asks for
  them, and the host passes `sampling` while it calls, then `sampleFailed` when it couldn't call at all.
*/
const props = defineProps<{
  url?: string;
  pending?: boolean;
  result?: McpCheck;
  error?: McpCheckError;
  signIn?: McpSignIn;
  refused?: McpRefusedCall[];
  canSample?: boolean;
  sampling?: boolean;
  samplePreview?: McpSamplePreview[];
  previewRefused?: McpRefusedCall[];
  sampleFailed?: { reason: string; status?: number };
}>();
const emit = defineEmits<{
  check: [url: string];
  paste: [session: string];
  signIn: [];
  sample: [selected?: string[]];
  cancelSample: [];
}>();

// What happens in a client that has a problem, beside its name.
const SAYS: Record<string, string> = { warn: "problem", error: "breaks" };

const TRY = ["https://mcp.deepwiki.com/mcp", "https://nuxt.com/mcp", "https://mcp.linear.app/mcp"];

const draft = ref(props.url ?? "");
watch(
  () => props.url,
  (u) => u && (draft.value = u),
);
function check(value = draft.value) {
  const url = mcpUrl(value);
  draft.value = url;
  emit("check", url);
}

const session = ref("");
function paste() {
  if (session.value.trim()) emit("paste", session.value);
}
/** A dropped file's text goes into the box, then gets checked. */
async function dropped(event: DragEvent) {
  const file = event.dataTransfer?.files[0];
  if (!file) return;
  session.value = await file.text();
  paste();
}

const r = computed(() => (props.pending ? undefined : props.result));
const labels = computed(() =>
  Object.fromEntries(r.value?.clients.map((c) => [c.id, c.label]) ?? []),
);
const status = computed(() => (r.value ? clientStatus(r.value) : {}));
// Clients with a problem get a row each; the rest, notes included, sit together as marks that name themselves on hover.
const hit = computed(() => r.value?.clients.filter((c) => SAYS[status.value[c.id] ?? "ok"]) ?? []);
const fine = computed(
  () => r.value?.clients.filter((c) => !SAYS[status.value[c.id] ?? "ok"]) ?? [],
);
const problems = computed(() => (r.value ? mcpProblems(r.value) : []));
const real = computed(() => problems.value.filter((p) => p.severity !== "info"));
const notes = computed(() => problems.value.filter((p) => p.severity === "info"));
const verdict = computed(() => (r.value ? mcpVerdict(r.value) : undefined));
const sampled = computed(() => r.value?.answers?.map((a) => a.tool) ?? []);
const prompt = computed(() =>
  r.value ? mcpFixPrompt(r.value, props.url || undefined, problems.value) : "",
);
const serverLine = computed(() => {
  const s = r.value?.server;
  const name = `${s?.name ?? "Server"}${s?.version ? ` ${s.version}` : ""}`;
  return [name, plural(r.value?.toolCount ?? 0, "tool"), props.url && shortUrl(props.url)]
    .filter(Boolean)
    .join(" · ");
});

// The problem the URL fragment points at: marked, unfolded and scrolled to whenever a result lands or the fragment changes.
// Shallow, so `target.problem` stays the very object `problems` holds and the cards can compare against it.
const target = shallowRef<ReturnType<typeof mcpTarget>>();
// A card's id is its code, on the first card of each code: notes on a code can follow its problems.
const cardIds = computed(() => {
  const ids = new Map<McpProblemGroup, string>();
  for (const p of problems.value) if (![...ids.values()].includes(p.code)) ids.set(p, p.code);
  return ids;
});
const motion = usePreferredReducedMotion();
async function aim() {
  target.value = r.value ? mcpTarget(problems.value, anchorOf(location.hash)) : undefined;
  if (!target.value) return;
  await nextTick();
  const el =
    document.querySelector(".mc-prob[data-on] li[data-on]") ??
    document.querySelector(".mc-prob[data-on]");
  el?.scrollIntoView({
    block: "center",
    behavior: motion.value === "reduce" ? "auto" : "smooth",
  });
}
watch(r, aim, { flush: "post" });
useEventListener("hashchange", aim);
onMounted(() => {
  if (r.value) void aim();
});
/** Puts an anchor in the address bar and copies the whole link, the server's URL with it. */
function link(anchor: string) {
  history.replaceState(history.state, "", mcpHash(anchor));
  target.value = mcpTarget(problems.value, anchor);
  copy(location.href, "Link copied", `link:${anchor}`);
}

const failed = computed(() => (props.pending ? undefined : props.error));
const failure = computed(() => (failed.value ? mcpFailure(failed.value) : undefined));
const host = computed(() => (props.url ? hostOf(props.url) : ""));
// The sign-in states, once the host says where signing in stands; without OAuth or `signIn`, the token command.
const oauth = computed(() => (failed.value?.oauth ? props.signIn : undefined));
const answered = computed(() =>
  failed.value?.status
    ? `${host.value} answered HTTP ${failed.value.status}.`
    : `${host.value} won't answer without a token.`,
);
const ask = computed(() =>
  mcpAuthPrompt(failed.value?.command ?? "", host.value, oauth.value === "blocked"),
);
</script>

<template>
  <div class="land">
    <SiteTop />
    <main class="w mc">
      <div class="mc-head">
        <h1 class="px">Does your MCP server work in every client?</h1>
        <p class="mc-lede">
          Paste its URL. We read its tools once and show what Claude, ChatGPT, Cursor and 6 other
          clients do with them.
        </p>
      </div>
      <form class="mc-check" @submit.prevent="check()">
        <label for="mcp-url" class="sr">MCP server URL</label>
        <input
          id="mcp-url"
          v-model="draft"
          class="inp"
          inputmode="url"
          placeholder="https://mcp.example.com/mcp"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
        />
        <button
          type="submit"
          data-slot="button"
          data-variant="solid"
          data-size="lg"
          :disabled="pending"
        >
          {{ pending ? "Checking…" : "Check" }}
        </button>
      </form>
      <p class="mc-try">
        Try
        <button v-for="u in TRY" :key="u" type="button" class="mc-link" @click="check(u)">
          {{ shortUrl(u) }}
        </button>
      </p>
      <details class="mc-fold mc-paste">
        <summary>Or paste a recorded session</summary>
        <p class="mc-small">
          A tools/list result, or <code>{ initialize, tools, calls }</code>. It's checked in this
          tab and never sent to loadsheet.dev.
        </p>
        <form @submit.prevent="paste">
          <label for="mcp-session" class="sr">Session JSON</label>
          <textarea
            id="mcp-session"
            v-model="session"
            class="inp"
            rows="6"
            placeholder="Paste or drop the JSON here"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            @dragover.prevent
            @drop.prevent="dropped"
          />
          <div>
            <button type="submit" data-slot="button" :disabled="pending || !session.trim()">
              Check JSON
            </button>
          </div>
        </form>
      </details>

      <div aria-live="polite">
        <div v-if="pending" class="mc-loading">
          <span class="mc-sp" aria-hidden="true" />{{
            host ? `Reading tools/list from ${host}…` : "Checking the pasted JSON…"
          }}
        </div>

        <div v-else-if="r && verdict" class="mc-res">
          <aside class="mc-side">
            <p class="mc-srv mono">{{ serverLine }}</p>
            <h2 class="px" :class="{ 's-error': verdict.breaks }">{{ verdict.title }}</h2>
            <button
              v-if="real.length"
              type="button"
              data-slot="button"
              data-variant="solid"
              :data-done="copied.key === prompt || undefined"
              @click="copy(prompt, 'Prompt copied, paste it into your agent')"
            >
              <CopyIcon :done="copied.key === prompt" />Copy fix prompt
            </button>
            <ul v-if="hit.length" class="mc-clients" aria-label="Clients with problems">
              <li v-for="c in hit" :key="c.id" class="mc-cl" :class="`s-${status[c.id]}`">
                <span data-slot="avatar"><McpClientMark :id="c.id" :label="c.label" /></span
                >{{ c.label }}<span>{{ SAYS[status[c.id]!] }}</span>
              </li>
            </ul>
            <div v-if="fine.length" class="mc-fine">
              <ul
                data-slot="vh-avatar-group"
                :aria-label="`Fine in ${andList(fine.map((c) => c.label))}`"
              >
                <li
                  v-for="c in fine"
                  :key="c.id"
                  data-slot="avatar"
                  tabindex="0"
                  :aria-label="c.label"
                  @mouseenter="tipUnder($event, esc(c.label))"
                  @mouseleave="hideTip"
                  @focus="tipUnder($event, esc(c.label))"
                  @blur="hideTip"
                >
                  <McpClientMark :id="c.id" :label="c.label" />
                </li>
              </ul>
              <span v-if="hit.length">{{ fine.length }} fine</span>
            </div>
            <p v-if="r.signedIn" class="mc-small">
              Read in this tab with your sign-in. Nothing was sent to loadsheet.dev.
            </p>
            <details v-if="r.ci" class="mc-fold">
              <summary>Run in CI</summary>
              <p v-if="r.copilotStudioStandardBreaks">Default check</p>
              <Cmd :fix="{ type: 'cmd', text: r.ci }" />
              <p v-if="r.copilotStudioStandardBreaks">
                To fail CI on breaks in Copilot Studio’s standard harness, add
                <code>--copilot-studio-standard</code> when using a loadsheet version that supports
                it. Check with <code>npx loadsheet mcp --help</code>.
              </p>
            </details>
          </aside>
          <div class="mc-main">
            <ol v-if="real.length" class="mc-probs">
              <McpProblem
                v-for="p in real"
                :id="cardIds.get(p)"
                :key="p.code"
                :problem="p"
                :labels="labels"
                :tools="r.toolCount"
                :target="target?.problem === p ? target.anchor : undefined"
                @link="link"
              />
            </ol>
            <p v-else class="mc-none">Nothing to fix.</p>
            <template v-if="notes.length">
              <h3 class="mc-notes">Notes on client behavior</h3>
              <ol class="mc-probs">
                <McpProblem
                  v-for="p in notes"
                  :id="cardIds.get(p)"
                  :key="p.code"
                  :problem="p"
                  :labels="labels"
                  :tools="r.toolCount"
                  :target="target?.problem === p ? target.anchor : undefined"
                  @link="link"
                />
              </ol>
            </template>
            <section v-if="r.advice?.length" class="mc-sec" aria-labelledby="mc-advice">
              <h3 id="mc-advice" class="mc-sh">Advice on the tools list</h3>
              <McpAdvice :advice="r.advice" />
            </section>
            <McpBudget v-if="r.budget?.tools.length" :budget="r.budget" />
            <McpAnswers v-if="r.answers?.length" :answers="r.answers" :labels="labels" />
            <McpSamples
              v-if="canSample || refused"
              :sampled="sampled"
              :refused="refused"
              :can-sample="canSample"
              :sampling="sampling"
              :preview="samplePreview"
              :preview-refused="previewRefused"
              :failed="sampleFailed"
              :signed-in="r.signedIn"
              @sample="emit('sample', $event)"
              @cancel="emit('cancelSample')"
            />
          </div>
        </div>

        <div
          v-else-if="failed?.code === 'auth-required' && failed.command && oauth"
          class="mc-state"
        >
          <h2 class="px">This server needs a sign-in</h2>
          <p v-if="oauth === 'checking'" class="mc-small">
            Checking whether this browser can sign in…
          </p>
          <template v-else-if="oauth === 'blocked'">
            <p v-if="failed.message">{{ failed.message }}</p>
            <p v-else>
              {{ host }} doesn't let a web page sign in, so run the check on your machine, which
              opens the sign-in in your browser:
            </p>
            <Cmd :fix="{ type: 'cmd', text: failed.command }" />
            <div>
              <button
                type="button"
                data-slot="button"
                :data-done="copied.key === ask || undefined"
                @click="copy(ask, 'Prompt copied, paste it into your agent')"
              >
                <CopyIcon :done="copied.key === ask" />Copy prompt for your agent
              </button>
            </div>
            <template v-if="failed.tokenCommand">
              <p>Or run the check with a token you already have:</p>
              <Cmd :fix="{ type: 'cmd', text: failed.tokenCommand }" />
            </template>
          </template>
          <template v-else>
            <p>
              You sign in between this tab and {{ host }}, and the token stays in this tab, never
              reaching loadsheet.dev.
            </p>
            <p v-if="failed.message" class="mc-small">{{ failed.message }}</p>
            <div>
              <button
                type="button"
                data-slot="button"
                data-variant="solid"
                :disabled="oauth === 'signing-in'"
                @click="emit('signIn')"
              >
                {{ oauth === "signing-in" ? "Signing in…" : `Sign in to ${host}` }}
              </button>
            </div>
            <details class="mc-fold">
              <summary>Or run it on your machine</summary>
              <Cmd :fix="{ type: 'cmd', text: failed.command }" />
            </details>
          </template>
        </div>

        <div v-else-if="failed?.code === 'auth-required' && failed.command" class="mc-state">
          <h2 class="px">This server needs a token</h2>
          <p v-if="failed.message">{{ failed.message }}</p>
          <p>
            {{ answered }} loadsheet.dev never asks for your token, so run the same check on your
            machine:
          </p>
          <Cmd :fix="{ type: 'cmd', text: failed.command }" />
          <p class="mc-small">
            Set <code>TOKEN</code> to an API key for this server first. You get the same report in
            your terminal.
          </p>
          <div>
            <button
              type="button"
              data-slot="button"
              :data-done="copied.key === ask || undefined"
              @click="copy(ask, 'Prompt copied, paste it into your agent')"
            >
              <CopyIcon :done="copied.key === ask" />Copy prompt for your agent
            </button>
          </div>
        </div>

        <div v-else-if="failure" class="mc-state err">
          <h2 class="px">{{ failure.title }}</h2>
          <p>{{ failure.text }}</p>
          <p v-if="failure.said" class="mc-said mono">The server said: {{ failure.said }}</p>
          <Cmd v-if="failure.local && url" :fix="{ type: 'cmd', text: localCommand(url) }" />
        </div>
      </div>
    </main>
  </div>
</template>
