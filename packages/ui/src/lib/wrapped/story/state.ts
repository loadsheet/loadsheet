import { type WrappedData, wrappedFixes } from "@loadsheet/core";
import type { Cells } from "../cells.ts";
import { fill, type WrappedCopy } from "../copy.ts";
import { HARNESS_NAMES as HARNESS } from "../share-input.ts";
import type { ShareModal } from "../share-modal.ts";
import type { WrappedOptions } from "../story.ts";

/* ---------- formatting, shared by every slide ---------- */
const MON = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const dt = (s: string) => new Date(s + "T12:00:00Z");

export const dayN = (s: string) => Math.round(dt(s).getTime() / 864e5);

// a day chart's axis: first and last day dimmed, the marked day bright under its bar. An end label the
// marked one would overlap, or that names the same date, gives way, and a marked day near the right edge
// ends at its bar's right edge.
export const dayAxis = (
  x0: number,
  span: number,
  slot: number,
  y: number,
  days: { day: string }[],
  mark: number,
  markDay: string,
) => {
  const LABEL = 0.6,
    at = x0 + mark * slot,
    right = at + LABEL > x0 + span;
  return [
    days[0]!.day !== markDay &&
      at - x0 >= LABEL && { k: "m", x: x0 + 0.02, y, t: shortDate(days[0]!.day), o: 0.6 },
    right
      ? { k: "m", x: at + slot, y, a: "r", t: shortDate(markDay) }
      : { k: "m", x: at + 0.02, y, t: shortDate(markDay) },
    days[days.length - 1]!.day !== markDay &&
      x0 + span - (right ? at + slot : at + LABEL) >= LABEL && {
        k: "m",
        x: x0 + span,
        y,
        a: "r",
        t: shortDate(days[days.length - 1]!.day),
        o: 0.6,
      },
  ].filter(Boolean);
};

export const longDate = (s: string) => {
  const d = dt(s);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};

// with the year when it isn't the year the window ends in: "6 December 2025"
export const longDateIn = (s: string, last: string) =>
  longDate(s) + (s.slice(0, 4) === last.slice(0, 4) ? "" : " " + s.slice(0, 4));

export const shortDate = (s: string) => {
  const d = dt(s);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]!.slice(0, 3)}`;
};

export const weekday = (s: string) => WD[dt(s).getUTCDay()]!;

export const comma = (n: number) =>
  Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export const fK = (n: number) => (n / 1e3).toFixed(1) + "k";

export const fUsd = (n: number) => (n > 0 && n < 1 ? "<$1" : "$" + comma(n));

// a share under 1% or just short of all of it never rounds to "0%" or "100%"
export const fPct = (s: number) =>
  s * 100 < 1 ? "<1%" : s < 1 && Math.round(s * 100) === 100 ? ">99%" : Math.round(s * 100) + "%";

// 448M, 2.79B, 1.90T, 3.4M, 820k: a token headline keeps two to four digits at any volume
export const tokUnit = (n: number): [number, string, number] =>
  n >= 1e12
    ? [1e12, "T", 2]
    : n >= 1e9
      ? [1e9, "B", 2]
      : n >= 1e6
        ? [1e6, "M", n < 1e7 ? 1 : 0]
        : n >= 1e3
          ? [1e3, "k", 0]
          : [1, "", 0];

// Yelling rates sit under a few percent, where "<1%" would hide every difference.
export const fRate = (s: number) =>
  s < 0.1 ? (s ? (s * 100).toFixed(s < 0.001 ? 2 : 1) : "0") + "%" : fPct(s);

export const esc = (s: unknown) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c as "&"],
  );

export const nm = (s: string) => `<span class="nm">${esc(s)}</span>`;

export const shortK = (n: number) =>
  n >= 1e9
    ? (n / 1e9).toFixed(n >= 1e11 ? 0 : 1).replace(/\.0$/, "") + "B"
    : n >= 1e6
      ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M"
      : n >= 1000
        ? (n / 1000).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, "") + "k"
        : String(Math.round(n));

export const HARNESS_ICON: Record<string, string> = {
  "claude-code": "claude",
  codex: "openai",
  grok: "xai",
  antigravity: "antigravity",
  opencode: "opencode",
};

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const rnd = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
};

/** The numbers every slide reads, all derived from D, and the stage size `measure` keeps current. */
export function createContext(D: WrappedData, COPY: WrappedCopy) {
  // monochrome logos in the text colour: agents by harness, models by provider
  const ICON: Record<string, string> = D.icons || {};
  /* ---------- derived numbers (all from D) ---------- */
  const W0 = D.window,
    N = dayN(W0.lastDay) - dayN(W0.firstDay) + 1;
  // skills and doctor figures come only from D.derived, for the headline harness (never summed across harnesses)
  const HH = D.derived.headlineHarness,
    HD = HH ? D.derived.perHarness[HH] : undefined,
    HNAME = HH ? HARNESS[HH] || HH : "";
  const BACK = HD?.contextBack;
  /* ---------- block pool: 48 lettered ids, plus 168 for the rhythm grid (more when the window has more days) ---------- */
  const extra = Math.max(168, D.perDay.length);
  const IDS = [
    ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV".split(""),
    ...Array.from({ length: extra }, (_, i) => "x" + i),
  ];
  // the dollars slide's column becomes its orange bar, and that bar becomes the rhythm grid's orange peak cell
  const BUSY_I = Math.max(
    0,
    D.perDay.findIndex((d) => d.day === D.busiestDay.byTokens.day),
  );
  const DAY_IDS: string[] = (() => {
    const rest = [
      "f",
      "g",
      "h",
      "i",
      ...IDS.slice(0, 48).filter((i) => !"efghi".includes(i)),
      ...IDS.slice(48),
    ];
    return Array.from({ length: Math.max(48, D.perDay.length) }, (_, i) =>
      i === BUSY_I ? "e" : rest.shift()!,
    );
  })();
  // the harnesses with days on disk, most days first; the welcome dots and the days strips share ids and colours
  const HARNESS_ROWS = D.harnesses
    .map((h) => h.harness)
    .filter((h) => W0.perHarness[h])
    .map((h) => {
      const s = W0.perHarness[h]!;
      return { h, s, n: dayN(s.lastDay) - dayN(s.firstDay) + 1 };
    })
    .sort((a, b) => b.n - a.n);
  const H_COLOR: Record<string, string> = {
    "claude-code": "skill",
    codex: "ink",
    antigravity: "instr",
    grok: "mcp",
    opencode: "pskill",
  };
  const H_ID: Record<string, string> = {
    "claude-code": "d",
    codex: "a",
    antigravity: "b",
    grok: "c",
    opencode: "e",
  };
  const DAYS_ROWS = { y0: 1.3, rh: 1.0, bh: 0.48 };
  // no harness with a sheet or no installed skill in it, no skills quadrant and no doctor
  const priced = D.models
    .filter((m) => m.priced && (m.usd ?? 0) > 0)
    .sort((a, b) => b.usd! - a.usd!);
  const installed = HH ? D.skills.filter((s) => s.installed && s.harness === HH) : [];
  const has: Record<string, boolean> = {
    dollars: priced.length > 0,
    rhythm: !!D.rhythm,
    // a busiest day needs more than one day to beat
    busiest: D.perDay.length > 1,
    projects: D.projects.length > 0,
    quadrant: !!HD?.usesMeasured && installed.length > 0 && installed.some((s) => s.tokens > 0),
    doctor: !!BACK && BACK.contextWindow > 0 && BACK.tokensPerChat > 0,
    // a limit slide about a harness that took under a tenth of your tokens is about someone else's habits
    limits:
      !!D.limits &&
      D.limits.perWeek.some((w) => w.peakPct > 0) &&
      (D.harnesses.find((h) => h.harness === D.limits!.harness)?.tokens ?? 0) >=
        0.1 * D.totals.tokens,
    compactions: D.totals.compactions > 0,
    // core leaves these out when there is too little data for them
    // under one agent at a typical busiest hour, "0.7 agents running" reads as nothing ran
    // the record's UTC day needs a bar: an hour of work past UTC midnight, or a `--via` filter, can leave it without one
    together:
      !!D.together &&
      D.together.avgPeak >= 1 &&
      D.perDay.some((d) => d.day === D.together!.peakDay),
    turns: !!D.turnLengths,
    tone: !!D.tone,
  };
  // the share of tokens that were cache reads, of everything the models read
  const readTokens = D.totals.input + D.totals.cacheRead + D.totals.cacheWrite,
    cacheShare = readTokens > 0 ? D.totals.cacheRead / readTokens : 0;
  return {
    D,
    COPY,
    ICON,
    W0,
    N,
    HH,
    HD,
    HNAME,
    BACK,
    extra,
    IDS,
    BUSY_I,
    DAY_IDS,
    HARNESS_ROWS,
    H_COLOR,
    H_ID,
    DAYS_ROWS,
    priced,
    installed,
    has,
    readTokens,
    cacheShare,
    W: 0,
    H: 0,
    CW: 0,
    CH: 0,
    U: 0,
  };
}

export type Ctx = ReturnType<typeof createContext>;

/** The story while it is mounted: its context, its elements and what changes from slide to slide. */
export interface Story extends Ctx {
  opt: WrappedOptions;
  doc: Document;
  html: HTMLElement;
  cleanups: (() => void)[];
  storyEl: HTMLElement;
  slides: ((st: Ctx) => any)[];
  bgEl: HTMLElement;
  partsEl: HTMLElement;
  textEl: HTMLElement;
  worldEl: HTMLElement;
  chromeEl: HTMLElement;
  pool: Record<string, any>;
  parts: { el: HTMLElement; x: number; y: number }[];
  bgColor: string | null;
  cellsEl: HTMLElement;
  cells: Cells | null;
  hitsEl: HTMLElement;
  popEl: HTMLElement;
  popFor: HTMLElement | null;
  settleAt: number;
  lastPt: { x: number; y: number } | null;
  realMove: boolean;
  hitHtml: WeakMap<HTMLElement, string>;
  liveText: HTMLElement[];
  markEl: HTMLElement;
  markBgEl: HTMLElement;
  brandAnims: Animation[];
  AUTO: boolean;
  RM: MediaQueryList;
  cur: number;
  gen: number;
  timers: number[];
  destroyed: boolean;
  segs: HTMLElement[];
  segAnim: Animation | null;
  paused: boolean;
  autoTimer: number;
  shown: string | null;
  shareEl: HTMLElement;
  toastEl: HTMLElement;
  SHARE: ShareModal;
  wheelLock: number;
  wheelAt: number;
  downAt: number;
  holdTimer: number;
  held: boolean;
  downX: number;
  downY: number;
  rz: number;
}

export const listen = (
  st: Story,
  target: EventTarget,
  type: string,
  fn: (e: any) => void,
  options?: AddEventListenerOptions | boolean,
) => {
  const { cleanups } = st;
  target.addEventListener(type, fn, options);
  cleanups.push(() => target.removeEventListener(type, fn, options));
};

export const logo = (st: Ctx, k: string | null | undefined) =>
  k && st.ICON[k] ? `<span class="lg" aria-hidden="true">${st.ICON[k]}</span>` : "";

// the doctor's fix rows for the headline harness, biggest saving first, then settings; the same rows the local dashboard copies
export function fixRows(st: Ctx) {
  const { D, COPY, HH } = st;
  const C = COPY.slides.doctor;
  const titles = {
    "hide-unused": C.hide,
    "shorten-descriptions": C.shorten,
    "hide-manual-only": C.hideManual,
    "fit-list": C.fitList,
    "keep-year": C.keepYear,
  };
  return wrappedFixes(D, HH).map(({ kind, count, saves }) => ({
    title: fill(titles[kind], { n: count ?? 0 }),
    saves,
  }));
}

export const fixPrompt = (st: Ctx) =>
  [
    fill(st.COPY.slides.doctor.prompt, { harness: st.HNAME }),
    ...fixRows(st).map(
      (r) =>
        `- ${r.title}${r.saves ? fill(st.COPY.slides.doctor.saves, { n: shortK(r.saves) }) : ""}`,
    ),
  ].join("\n");

export function measure(st: Story) {
  const { storyEl } = st;
  st.W = innerWidth;
  st.H = innerHeight;
  st.CW = st.W / 12;
  st.CH = st.H / 8;
  st.U = Math.min(st.W / 1440, st.H / 900);
  storyEl.style.setProperty("--u", st.U + "px");
}

export function gridRect(st: Ctx, [x, y, w, h]: number[], gap: number) {
  const e = 1e-6,
    g = gap / 2;
  let l = x! * st.CW,
    t = y! * st.CH,
    r = (x! + w!) * st.CW,
    b = (y! + h!) * st.CH;
  if (x! > e) l += g;
  if (y! > e) t += g;
  if (x! + w! < 12 - e) r -= g;
  if (y! + h! < 8 - e) b -= g;
  return { x: l, y: t, w: Math.max(r - l, 1), h: Math.max(b - t, 1) };
}

export const days1 = (st: Ctx, n: number) =>
  fill(st.COPY.dayCount, { n, unit: n === 1 ? st.COPY.day : st.COPY.days });

export const fDur = (sec: number) =>
  sec < 60
    ? `${Math.round(sec)} s`
    : sec < 3600
      ? `${Math.round(sec / 60)} min`
      : `${(sec / 3600).toFixed(1).replace(/\.0$/, "")} h`;

export const div = (cls: string, parent: Element) => {
  const d = parent.ownerDocument.createElement("div");
  if (cls) d.className = cls;
  parent.append(d);
  return d;
};
