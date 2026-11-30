<script setup lang="ts">
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/vue/segmented-control";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import HarnessMark from "../components/HarnessMark.vue";
import {
  DAY,
  HOUR,
  MIN,
  activityOf,
  concurrency,
  groupsOf,
  type Burst,
  type Chat,
  type Sub,
} from "../lib/activity";
import { fmt, harnessName, plural } from "../lib/report";
import { useLoadsheet } from "../lib/state";
import { esc, hideTip, showTip } from "../lib/ui";
import { modelName } from "../lib/wrapped/share-input";

/**
  Every chat and subagent of the last 3 days on one timeline, as the scan's activity runs hold them: a row per chat,
  grouped by project, its bursts joined by an idle line and its subagents in thin lanes under them. Drag or wheel to
  pan, ctrl+wheel to zoom. A shared report carries no usage, so no activity.
*/
const { report } = useLoadsheet();
const act = computed(() => activityOf(report.value));
const running = computed(() => act.value.liveChats + act.value.liveSubs);
const where = computed(() => {
  const n = report.value.machines.filter((m) => m.reachable).length;
  return n > 1 ? `on ${plural(n, "machine")}` : "on this machine";
});

const harnesses = computed(() => {
  const n = new Map<string, number>();
  for (const c of act.value.chats) n.set(c.harness, (n.get(c.harness) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
});
const RANGES = [
  { v: "6", label: "6h" },
  { v: "24", label: "24h" },
  { v: "72", label: "3 days" },
];
const view = reactive({
  harness: "all",
  liveOnly: false,
  range: "24",
  closed: new Set<string>(),
  open: new Set<string>(),
});
const shown = computed(() =>
  act.value.chats.filter(
    (c) => (view.harness === "all" || c.harness === view.harness) && (!view.liveOnly || c.live),
  ),
);
const groups = computed(() => groupsOf(shown.value));
const conc = computed(() => concurrency(shown.value, act.value.since, act.value.now));

/** Row heights; the list's CSS sets the same. */
const ROW = { g: 32, r: 44, s: 26 } as const;
type Row =
  | { kind: "g"; y: number; h: number; project: string; chats: Chat[] }
  | { kind: "r"; y: number; h: number; c: Chat }
  | { kind: "s"; y: number; h: number; c: Chat; s: Sub };
const rows = computed(() => {
  const out: Row[] = [];
  let y = 0;
  for (const g of groups.value) {
    out.push({ kind: "g", y, h: ROW.g, project: g.project, chats: g.chats });
    y += ROW.g;
    if (view.closed.has(g.project)) continue;
    for (const c of g.chats) {
      out.push({ kind: "r", y, h: ROW.r, c });
      y += ROW.r;
      if (view.open.has(c.key))
        for (const s of c.subs) {
          out.push({ kind: "s", y, h: ROW.s, c, s });
          y += ROW.s;
        }
    }
  }
  return { list: out, height: y };
});

// ─── formatting
const pad = (n: number) => String(n).padStart(2, "0");
const hm = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dayName = (t: number) =>
  new Date(t).toLocaleDateString("en", { weekday: "short", day: "numeric" });
const dur = (ms: number) => {
  const m = Math.round(ms / MIN);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${pad(m % 60)}m` : ""}`;
};
const model = (id: string) => (id ? modelName(id) : "");
const ago = (c: Chat) => (c.live ? "running" : dur(act.value.now - c.end));

// ─── canvas
const scroller = ref<HTMLElement>();
const top = ref<HTMLElement>();
const axis = ref<HTMLCanvasElement>();
const tl = ref<HTMLCanvasElement>();
const col = ref<HTMLElement>();
const probe = ref<HTMLElement>();
// "Now" leaves this share of the viewport after now; a range's hours all fit before it.
const AHEAD = 0.1;
const spanOf = (hours: number) => (hours * HOUR) / (1 - AHEAD);
const span = ref(spanOf(24));
const t1 = ref(0);
const hover = ref<{ c: Chat; s?: Sub }>();
let W = 0;
let TH = 0;
let dpr = 1;
const AH = 92;
let C: Record<string, string> = {};

function readTokens() {
  const el = probe.value;
  if (!el) return;
  const rgb = (v: string, a = 1) => {
    el.style.color = a === 1 ? v : `color-mix(in srgb, ${v} ${a * 100}%, transparent)`;
    return getComputedStyle(el).color;
  };
  C = {
    fg: rgb("var(--foreground)"),
    fgSoft: rgb("var(--foreground)", 0.22),
    muted: rgb("var(--muted-foreground)"),
    dim: rgb("var(--ui-text-dimmed)"),
    line: rgb("var(--border)"),
    line2: rgb("var(--input)"),
    sunk: rgb("var(--secondary)"),
    group: rgb("var(--background)"),
    acc: rgb("var(--acc)"),
    accSoft: rgb("var(--acc)", 0.22),
    accHl: rgb("var(--acc)", 0.07),
    onAcc: rgb("var(--background)"),
    "claude-code": rgb("var(--logo-claude)"),
    codex: rgb("var(--logo-codex)"),
    other: rgb("var(--k-harness)"),
    sub: rgb("var(--k-agent)"),
    idle: rgb("var(--input)"),
  };
  const st = getComputedStyle(el);
  C.mono = st.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace";
  C.sans = st.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif";
}

const X = (t: number) => ((t - (t1.value - span.value)) / span.value) * W;
const T = (x: number) => t1.value - span.value + (x / W) * span.value;

function size() {
  const c = col.value;
  if (!c || !tl.value || !axis.value || !scroller.value || !top.value) return;
  dpr = window.devicePixelRatio || 1;
  W = c.clientWidth;
  const topH = top.value.offsetHeight;
  TH = Math.max(80, scroller.value.clientHeight - topH);
  c.style.minHeight = `${TH}px`;
  tl.value.style.top = `${topH}px`;
  tl.value.style.height = `${TH}px`;
  tl.value.width = W * dpr;
  tl.value.height = TH * dpr;
  axis.value.width = W * dpr;
  axis.value.height = AH * dpr;
}

function ticks() {
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720].map((m) => m * MIN);
  const step = steps.find((s) => (s / span.value) * W >= 64) ?? DAY;
  const off = new Date().getTimezoneOffset() * MIN;
  const out: number[] = [];
  for (
    let t = Math.ceil((t1.value - span.value - off) / step) * step + off;
    t <= t1.value;
    t += step
  )
    out.push(t);
  return out;
}

function draw() {
  if (!W) return;
  drawAxis();
  drawTimeline();
}

function drawAxis() {
  const c = axis.value?.getContext("2d");
  if (!c) return;
  const { since, now } = act.value;
  const { main, sub, peak } = conc.value;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, AH);
  const stripTop = 30;
  const stripH = AH - stripTop - 4;
  c.font = `500 11px ${C.sans}`;
  c.textBaseline = "middle";
  const d0 = new Date(t1.value - span.value);
  d0.setHours(0, 0, 0, 0);
  for (let t = d0.getTime(); t < t1.value; t += DAY) {
    c.fillStyle = C.fg!;
    c.fillText(dayName(t), Math.max(0, X(t)) + 6, 10);
    if (X(t) > 0) {
      c.fillStyle = C.line2!;
      c.fillRect(Math.round(X(t)), 0, 1, AH);
    }
  }
  c.font = `11px ${C.mono}`;
  for (const t of ticks()) {
    c.fillStyle = C.dim!;
    c.fillText(hm(t), X(t) + 4, 23);
    c.fillStyle = C.line!;
    c.fillRect(Math.round(X(t)), 16, 1, 14);
  }
  c.fillStyle = C.sunk!;
  if (X(since) > 0) c.fillRect(0, stripTop, X(since), stripH);
  if (peak) {
    const sy = (v: number) => stripTop + stripH - (v / peak) * stripH;
    const cols = Math.ceil(W);
    const chats = new Float32Array(cols);
    const all = new Float32Array(cols);
    for (let x = 0; x < cols; x++) {
      const a = Math.floor((T(x) - since) / MIN);
      const b = Math.floor((T(x + 1) - since) / MIN);
      let m = 0;
      let s = 0;
      for (let i = Math.max(0, a); i <= Math.min(main.length - 1, Math.max(a, b)); i++)
        if (main[i]! + sub[i]! > s) {
          s = main[i]! + sub[i]!;
          m = main[i]!;
        }
      chats[x] = m;
      all[x] = s;
    }
    const area = (arr: Float32Array, fill: string) => {
      c.fillStyle = fill;
      c.beginPath();
      c.moveTo(0, sy(0));
      for (let x = 0; x < cols; x++) {
        c.lineTo(x, sy(arr[x]!));
        c.lineTo(x + 1, sy(arr[x]!));
      }
      c.lineTo(cols, sy(0));
      c.fill();
    };
    area(all, C.accSoft!);
    area(chats, C.acc!);
  }
  const nx = X(now);
  if (nx >= 0 && nx <= W) {
    c.fillStyle = C.acc!;
    c.fillRect(Math.round(nx), stripTop - 4, 1.5, AH);
    const label = `now ${hm(now)}`;
    c.font = `600 11px ${C.mono}`;
    const w = c.measureText(label).width + 10;
    const lx = Math.min(W - w - 2, nx - w / 2);
    c.beginPath();
    c.roundRect(lx, 2, w, 17, 4);
    c.fill();
    c.fillStyle = C.onAcc!;
    c.fillText(label, lx + 5, 11);
  }
}

function drawTimeline() {
  const c = tl.value?.getContext("2d");
  if (!c || !scroller.value) return;
  const { since, now } = act.value;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, TH);
  const scroll = scroller.value.scrollTop;
  const lo = t1.value - span.value;
  const hi = t1.value;
  c.fillStyle = C.line!;
  for (const t of ticks()) c.fillRect(Math.round(X(t)), 0, 1, TH);
  const d0 = new Date(lo);
  d0.setHours(0, 0, 0, 0);
  c.fillStyle = C.line2!;
  for (let t = d0.getTime() + DAY; t < hi; t += DAY) c.fillRect(Math.round(X(t)), 0, 1, TH);
  if (X(since) > 0) {
    c.fillStyle = C.sunk!;
    c.fillRect(0, 0, X(since), TH);
  }
  for (const r of rows.value.list) {
    if (r.y + r.h <= scroll || r.y >= scroll + TH) continue;
    const y = r.y - scroll;
    if (r.kind === "g") {
      c.fillStyle = C.group!;
      c.fillRect(0, y, W, r.h);
      if (r.y) {
        c.fillStyle = C.line!;
        c.fillRect(0, y, W, 1);
      }
      c.fillStyle = C.fgSoft!;
      for (const ch of r.chats)
        for (const b of ch.bursts)
          if (b.b > lo && b.a < hi)
            c.fillRect(X(b.a), y + r.h / 2 - 1, Math.max(1, X(b.b) - X(b.a)), 2);
      continue;
    }
    const h = hover.value;
    if (h && h.c === r.c && (r.kind === "r" ? !h.s : h.s === r.s)) {
      c.fillStyle = C.accHl!;
      c.fillRect(0, y, W, r.h);
    }
    if (r.kind === "r") drawChat(c, r.c, y, lo, hi, now);
    else drawSub(c, r.s, y, lo, hi);
  }
  const nx = X(now);
  if (nx >= 0 && nx <= W) {
    c.fillStyle = C.acc!;
    c.fillRect(Math.round(nx), 0, 1.5, TH);
  }
}

const inView = (b: Burst, lo: number, hi: number) => b.b >= lo && b.a <= hi;

function drawChat(
  c: CanvasRenderingContext2D,
  ch: Chat,
  y: number,
  lo: number,
  hi: number,
  now: number,
) {
  c.font = `11px ${C.mono}`;
  c.textBaseline = "middle";
  if (ch.end < lo || ch.start > hi) {
    c.fillStyle = C.dim!;
    if (ch.end < lo) c.fillText(`← ${hm(ch.end)}`, 6, y + 15);
    else {
      const t = `${hm(ch.start)} →`;
      c.fillText(t, W - c.measureText(t).width - 6, y + 15);
    }
    return;
  }
  const by = y + 8;
  const bh = 14;
  c.fillStyle = C.idle!;
  const sa = Math.max(X(ch.start), -5);
  const sb = Math.min(X(ch.end), W + 5);
  c.fillRect(sa, by + bh / 2 - 0.5, sb - sa, 1);
  c.fillStyle = C[ch.harness] ?? C.other!;
  for (const b of ch.bursts) {
    if (!inView(b, lo, hi)) continue;
    c.beginPath();
    c.roundRect(X(b.a), by, Math.max(2, X(b.b) - X(b.a)), bh, 3);
    c.fill();
  }
  c.fillStyle = C.sub!;
  ch.subs.forEach((s, i) => {
    const ly = by + bh + 4 + ch.lanes[i]! * 4;
    for (const b of s.bursts)
      if (inView(b, lo, hi)) c.fillRect(X(b.a), ly, Math.max(2, X(b.b) - X(b.a)), 2.5);
  });
  const lx = Math.max(X(ch.end), ch.live ? X(now) + 4 : 0);
  const txt = `${dur(ch.active)} active · ${plural(ch.requests, "request")}`;
  if (lx + 8 + c.measureText(txt).width < W - 4) {
    c.fillStyle = ch.live ? C.acc! : C.muted!;
    c.fillText(txt, lx + 8, by + bh / 2 + 1);
  }
  if (ch.live) {
    c.fillStyle = C.acc!;
    c.beginPath();
    c.arc(X(now), by + bh / 2, 4, 0, 7);
    c.fill();
  }
}

function drawSub(c: CanvasRenderingContext2D, s: Sub, y: number, lo: number, hi: number) {
  c.fillStyle = C.idle!;
  const a = Math.max(X(s.start), -5);
  const b = Math.min(X(s.end), W + 5);
  if (b > a) c.fillRect(a, y + 13, b - a, 1);
  c.fillStyle = C.sub!;
  for (const r of s.bursts) {
    if (!inView(r, lo, hi)) continue;
    c.beginPath();
    c.roundRect(X(r.a), y + 9, Math.max(2, X(r.b) - X(r.a)), 8, 2);
    c.fill();
  }
  if (X(s.end) < W - 40 && X(s.end) > 0) {
    c.font = `10.5px ${C.mono}`;
    c.textBaseline = "middle";
    c.fillStyle = C.dim!;
    c.fillText(dur(s.end - s.start), X(s.end) + 6, y + 13.5);
  }
}

// ─── panning and zooming
function clamp() {
  const { since, now } = act.value;
  span.value = Math.min(Math.max(span.value, 20 * MIN), spanOf(72) + 2 * HOUR);
  t1.value = Math.min(Math.max(t1.value, since + span.value - HOUR), now + span.value * 0.5);
}
function zoomAt(f: number, px: number) {
  const t = T(px);
  span.value *= f;
  clamp();
  t1.value = t + (1 - px / W) * span.value;
  clamp();
}
const toNow = () => {
  t1.value = act.value.now + span.value * AHEAD;
  clamp();
};
function setRange(v: string) {
  view.range = v;
  span.value = spanOf(Number(v));
  toNow();
}
function zoom(f: number) {
  zoomAt(f, W * 0.8);
  view.range = "";
}

let drag:
  | { x: number; y: number; t1: number; top: number; moved: boolean; touch: boolean }
  | undefined;
const dragging = ref(false);
function down(e: PointerEvent, el: "axis" | "tl") {
  drag = {
    x: e.clientX,
    y: e.clientY,
    t1: t1.value,
    top: scroller.value?.scrollTop ?? 0,
    moved: false,
    touch: e.pointerType === "touch" && el === "tl",
  };
  if (!drag.touch) {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    dragging.value = true;
  }
  hideTip();
}
function move(e: PointerEvent, el: "axis" | "tl") {
  if (drag) {
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    t1.value = drag.t1 - (dx / W) * span.value;
    clamp();
    if (!drag.touch && el === "tl" && scroller.value) scroller.value.scrollTop = drag.top - dy;
    return;
  }
  if (el === "tl") hoverAt(e);
}
function up(e: PointerEvent, el: "axis" | "tl") {
  const was = drag;
  drag = undefined;
  dragging.value = false;
  if (was && !was.moved && el === "tl") {
    const row = rowAt(e).row;
    if (row?.kind === "r" && row.c.subs.length) toggleChat(row.c);
  }
}
function cancel() {
  drag = undefined;
  dragging.value = false;
}
function leave() {
  if (drag) return;
  hideTip();
  hover.value = undefined;
}
function wheel(e: WheelEvent, el: "axis" | "tl") {
  const r = (e.currentTarget as Element).getBoundingClientRect();
  if (e.ctrlKey || e.metaKey || (el === "axis" && Math.abs(e.deltaY) > Math.abs(e.deltaX))) {
    e.preventDefault();
    zoomAt(Math.exp(e.deltaY * 0.002), e.clientX - r.left);
    view.range = "";
    return;
  }
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
    e.preventDefault();
    t1.value += ((e.deltaX || e.deltaY) / W) * span.value;
    clamp();
  }
}
function key(e: KeyboardEvent) {
  // Arrows also move between a segmented control's items.
  if (
    (e.target as HTMLElement | null)?.closest?.('input,textarea,[data-slot^="segmented-control"]')
  )
    return;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    t1.value += span.value * (e.key === "ArrowLeft" ? -0.15 : 0.15);
    clamp();
  } else if (e.key === "+" || e.key === "=") zoom(0.7);
  else if (e.key === "-") zoom(1 / 0.7);
}

// ─── hover and tooltips
function rowAt(e: PointerEvent) {
  const r = tl.value!.getBoundingClientRect();
  const y = e.clientY - r.top + (scroller.value?.scrollTop ?? 0);
  return {
    row: rows.value.list.find((q) => y >= q.y && y < q.y + q.h),
    px: e.clientX - r.left,
    py: y,
  };
}
function hoverAt(e: PointerEvent) {
  const { row, px, py } = rowAt(e);
  if (!row || row.kind === "g") {
    hideTip();
    hover.value = undefined;
    return;
  }
  const t = T(px);
  const tol = (6 / W) * span.value;
  const near = (l: { start: number; end: number }) => t >= l.start - tol && t <= l.end + tol;
  if (row.kind === "s") {
    hover.value = { c: row.c, s: row.s };
    if (near(row.s)) showTip(e, subTip(row.s, row.c));
    else hideTip();
    return;
  }
  const ch = row.c;
  const lanes = row.y + 8 + 14 + 2;
  const s =
    py >= lanes
      ? ch.subs.find(
          (x, i) =>
            Math.abs(py - (lanes + 2 + ch.lanes[i]! * 4)) <= 3 &&
            x.bursts.some((b) => t >= b.a - tol && t <= b.b + tol),
        )
      : undefined;
  hover.value = s ? { c: ch, s } : { c: ch };
  if (s) showTip(e, subTip(s, ch));
  else if (near(ch)) showTip(e, chatTip(ch, t));
  else hideTip();
}
const kv = (rows: [string, string][]) =>
  rows.map(([k, v]) => `<br><span class="dim">${k}</span> <b>${esc(v)}</b>`).join("");
function chatTip(c: Chat, t: number) {
  const b = c.bursts.find((x) => t >= x.a && t <= x.b);
  return (
    `<strong>${esc(c.title)}</strong><br>${esc(`${c.project}, ${harnessName(c.harness)}`)}` +
    kv([
      ["Model", model(c.model) || "–"],
      ["Span", `${hm(c.start)} → ${c.live ? "now" : hm(c.end)}`],
      ["Active", `${dur(c.active)} in ${plural(c.bursts.length, "burst")}`],
      ...(b
        ? [
            ["This burst", `${hm(b.a)}–${hm(b.b)}, ${plural(b.requests, "request")}`] as [
              string,
              string,
            ],
          ]
        : []),
      ["Requests", fmt(c.requests)],
      ["Subagents", fmt(c.subs.length)],
    ])
  );
}
function subTip(s: Sub, c: Chat) {
  return (
    `<strong>${esc(s.type || "Subagent")}</strong><br>${esc(`in ${c.title}`)}` +
    kv([
      ["Model", model(s.model) || "–"],
      ["Ran", `${hm(s.start)} → ${s.live ? "now" : hm(s.end)}, ${dur(s.end - s.start)}`],
      ["Requests", fmt(s.requests)],
    ])
  );
}

// ─── the list
function toggleGroup(project: string) {
  if (view.closed.has(project)) view.closed.delete(project);
  else view.closed.add(project);
}
function toggleChat(c: Chat) {
  if (!c.subs.length) return;
  if (view.open.has(c.key)) view.open.delete(c.key);
  else view.open.add(c.key);
}
function pick(c: Chat) {
  toggleChat(c);
  if (c.end < t1.value - span.value || c.start > t1.value) {
    t1.value = Math.min(act.value.now + span.value * 0.1, c.end + span.value * 0.15);
    clamp();
  }
}
function onKey(e: KeyboardEvent, go: () => void) {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  go();
}

let theme: MutationObserver | undefined;
let dark: MediaQueryList | undefined;
const retheme = () => {
  readTokens();
  draw();
};
const resize = () => {
  size();
  draw();
};
onMounted(() => {
  toNow();
  readTokens();
  size();
  draw();
  addEventListener("resize", resize);
  addEventListener("keydown", key);
  theme = new MutationObserver(retheme);
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "class"],
  });
  dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", retheme);
});
onBeforeUnmount(() => {
  removeEventListener("resize", resize);
  removeEventListener("keydown", key);
  theme?.disconnect();
  dark?.removeEventListener("change", retheme);
  hideTip();
});
watch(
  () => rows.value.height,
  () => nextTick(resize),
);
watch([t1, span, hover, rows, conc], draw);
</script>

<template>
  <main class="pg-body act-page">
    <div class="ph">
      <div>
        <h1 class="px">
          <template v-if="running"
            ><span class="act-on">{{ fmt(running) }}</span>
            {{ running === 1 ? "agent running now" : "agents running now" }}</template
          >
          <template v-else>Nothing running now</template>
        </h1>
        <p class="sub">
          {{ plural(act.chats.length, "chat") }} and {{ plural(act.subs, "subagent") }} in the last
          3 days, {{ where }}.
        </p>
      </div>
    </div>
    <div class="act-tools">
      <SegmentedControl
        v-if="harnesses.length > 1"
        class="act-seg"
        aria-label="Harness"
        :value="view.harness"
        @update:value="(v) => v && (view.harness = v)"
      >
        <SegmentedControlIndicator />
        <SegmentedControlItem value="all"
          >All <b class="num">{{ fmt(act.chats.length) }}</b></SegmentedControlItem
        >
        <SegmentedControlItem v-for="[id, n] in harnesses" :key="id" :value="id"
          ><HarnessMark :id="id" />{{ harnessName(id) }}
          <b class="num">{{ fmt(n) }}</b></SegmentedControlItem
        >
      </SegmentedControl>
      <button
        type="button"
        class="fchip"
        :aria-pressed="view.liveOnly"
        @click="view.liveOnly = !view.liveOnly"
      >
        <span class="act-pulse" aria-hidden="true" />Only running
      </button>
      <span class="act-sp" />
      <SegmentedControl
        class="act-seg"
        aria-label="Range"
        :value="view.range"
        @update:value="(v) => v && setRange(v)"
      >
        <SegmentedControlIndicator />
        <SegmentedControlItem v-for="r in RANGES" :key="r.v" :value="r.v">{{
          r.label
        }}</SegmentedControlItem>
      </SegmentedControl>
      <button
        type="button"
        data-slot="button"
        data-size="sm"
        class="act-zoom"
        aria-label="Zoom out"
        @click="zoom(1 / 0.6)"
      >
        −
      </button>
      <button
        type="button"
        data-slot="button"
        data-size="sm"
        class="act-zoom"
        aria-label="Zoom in"
        @click="zoom(0.6)"
      >
        +
      </button>
      <button type="button" data-slot="button" data-size="sm" @click="toNow">Now</button>
    </div>
    <div class="act-card">
      <div ref="scroller" class="act-scroll" @scroll.passive="(drawTimeline(), hideTip())">
        <div ref="top" class="act-top">
          <div class="act-peak">
            <div>
              <div class="act-k">Working at once</div>
              <div class="act-n">{{ fmt(conc.peak) }} <small>peak</small></div>
            </div>
            <div v-if="conc.peak" class="act-at">
              {{ plural(conc.peakChats, "chat") }} and {{ plural(conc.peakSubs, "subagent") }},
              {{ dayName(conc.peakAt) }} {{ hm(conc.peakAt) }}
            </div>
          </div>
          <canvas
            ref="axis"
            class="act-axis"
            :class="{ 'act-drag': dragging }"
            aria-label="Time axis and how many agents worked at once"
            @pointerdown="down($event, 'axis')"
            @pointermove="move($event, 'axis')"
            @pointerup="up($event, 'axis')"
            @pointercancel="cancel"
            @pointerleave="leave"
            @wheel="wheel($event, 'axis')"
          />
        </div>
        <div class="act-body">
          <div class="act-list" @pointerleave="hover = undefined">
            <template
              v-for="r in rows.list"
              :key="
                r.kind === 'g'
                  ? `g:${r.project}`
                  : r.kind === 'r'
                    ? r.c.key
                    : `${r.c.key}:${r.s.id}`
              "
            >
              <div
                v-if="r.kind === 'g'"
                class="act-g"
                role="button"
                tabindex="0"
                :aria-expanded="!view.closed.has(r.project)"
                @click="toggleGroup(r.project)"
                @keydown="onKey($event, () => toggleGroup(r.project))"
              >
                <svg class="act-chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path
                    d="M4.5 3 7.5 6 4.5 9"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
                <span class="act-name">{{ r.project }}</span>
                <span class="act-meta"
                  >{{ plural(r.chats.length, "chat")
                  }}<template v-if="r.chats.some((c) => c.subs.length)">
                    · {{ fmt(r.chats.reduce((n, c) => n + c.subs.length, 0)) }} sub</template
                  ><template v-if="r.chats.some((c) => c.live)">
                    ·
                    <span class="act-on"
                      >{{ fmt(r.chats.filter((c) => c.live).length) }} running</span
                    ></template
                  ></span
                >
              </div>
              <div
                v-else-if="r.kind === 'r'"
                class="act-r"
                :class="{ 'act-hl': hover?.c === r.c && !hover.s }"
                role="button"
                tabindex="0"
                :aria-expanded="r.c.subs.length ? view.open.has(r.c.key) : undefined"
                @click="pick(r.c)"
                @keydown="onKey($event, () => pick(r.c))"
                @pointerenter="hover = { c: r.c }"
              >
                <svg
                  v-if="r.c.subs.length"
                  class="act-chev"
                  :data-open="view.open.has(r.c.key) || undefined"
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  aria-hidden="true"
                >
                  <path
                    d="M4.5 3 7.5 6 4.5 9"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
                <div class="act-t1">
                  <HarnessMark :id="r.c.harness" />
                  <span class="act-ti" :class="{ 'act-untitled': !r.c.titled }">{{
                    r.c.title
                  }}</span>
                  <span class="act-state" :class="{ 'act-on': r.c.live }">{{ ago(r.c) }}</span>
                </div>
                <div class="act-t2">
                  <span v-if="r.c.subs.length" class="act-subs"
                    >{{ fmt(r.c.subs.length) }} sub</span
                  >
                  <span>{{ model(r.c.model) }}</span>
                </div>
              </div>
              <div
                v-else
                class="act-s"
                :class="{ 'act-hl': hover?.s === r.s }"
                @pointerenter="hover = { c: r.c, s: r.s }"
              >
                <span class="act-sd" aria-hidden="true" />
                <span class="act-ti">{{ r.s.type || "Subagent" }}</span>
                <span class="act-ty">{{ r.s.live ? "running" : dur(r.s.end - r.s.start) }}</span>
              </div>
            </template>
            <p v-if="!rows.list.length" class="act-empty">
              {{
                act.chats.length
                  ? "No agents match."
                  : "No agent made a request in the last 3 days."
              }}
            </p>
          </div>
          <div ref="col" class="act-col" :style="{ height: `${Math.max(rows.height, 1)}px` }">
            <canvas
              ref="tl"
              class="act-tl"
              :class="{ 'act-drag': dragging }"
              aria-label="Each chat's bursts of requests, and its subagents under them"
              @pointerdown="down($event, 'tl')"
              @pointermove="move($event, 'tl')"
              @pointerup="up($event, 'tl')"
              @pointercancel="cancel"
              @pointerleave="leave"
              @wheel="wheel($event, 'tl')"
            />
          </div>
        </div>
      </div>
    </div>
    <i ref="probe" class="act-probe" aria-hidden="true" />
  </main>
</template>
