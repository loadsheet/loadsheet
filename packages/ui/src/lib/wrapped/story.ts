/**
 * loadsheet Wrapped: the approved v5 story, one slide per fact, its blocks morphing from slide to slide. A
 * transcription of the prototype's engine; it reads `document` and `window`, so it runs only in the browser, from a
 * view's onMounted. Everything it adds to the page, `destroy()` takes away again.
 */
import { type WrappedData, wrappedFixes } from "@loadsheet/core";
import { type Cells, type CellSpec, layoutCells, mountCells } from "./cells.ts";
import { type WrappedCopy, fill } from "./copy.ts";
import {
  HARNESS_NAMES as HARNESS,
  fmtSpan,
  modelName,
  provider,
  shareInputFromWrapped,
} from "./share-input.ts";
import { type ShareModal, mountShareModal } from "./share-modal.ts";

export interface WrappedOptions {
  copy: WrappedCopy;
  /** The slide to start on, from 1. */
  slide?: number;
  /** Plays the story on its own, a slide every few seconds. */
  auto?: boolean;
  /** Opens the share dialog at the start. */
  share?: boolean;
  /** Called with the slide on screen, from 1, as it changes. */
  onSlide?: (slide: number) => void;
  /** The last slide's Share button: the host records the open dialog (e.g. as `#share`). */
  onShare?: () => void;
  /** The dialog closed. */
  onShareClose?: () => void;
}

/* ---------- palette (loadsheet kind tokens, light + bright) ---------- */
const P: Record<string, string> = {
  ink: "#1c1c1a",
  paper: "#f6f5f0",
  mcp: "#c2410c",
  mcp2: "#f08a4b",
  instr: "#15803d",
  instr2: "#3fbf78",
  skill: "#2563eb",
  skill2: "#6ba6f7",
  agent: "#0e7490",
  agent2: "#2fc1dd",
  pskill: "#4338ca",
  pskill2: "#a5b4fc",
  dead: "#b91c1c",
  dead2: "#f87171",
  deadbg: "#f6dcd5",
  h: "#8f8f88",
  h2: "#c4c4be",
  dim: "#3a3a37",
};
const col = (c: string) => P[c] || c;

// The prototype's stylesheet, every rule under #story so the page's own base styles never reach the story.
const CSS = `
#story{--ink:${P.ink};--paper:${P.paper};--u:1px;--fg:var(--ink);--sans:"Geist",ui-sans-serif,system-ui,sans-serif;--mono:"Geist Mono",ui-monospace,monospace;--pixel:"Geist Pixel Square","Geist Mono",monospace;--focus:${P.skill2}}
#story,#story *{box-sizing:border-box}
#story{position:fixed;inset:0;z-index:40;overflow:hidden;background:var(--paper);color:var(--ink);font:400 16px/normal var(--sans);letter-spacing:normal;font-synthesis:initial;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:none;-webkit-tap-highlight-color:transparent}
#story #world,#story #ghost{position:absolute;inset:0}
#story #bg,#story #blocks,#story #parts,#story #text{position:absolute;inset:0}
#story #bg{z-index:0}#story #blocks{z-index:1;isolation:isolate}#story #parts{z-index:2;pointer-events:none}#story #text{z-index:3}
#story #bg>div{position:absolute;inset:0}
#story .blk{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;contain:layout}
#story .fills,#story .accs{position:absolute;inset:0}
#story .fill{position:absolute;inset:0}
#story .acc{position:absolute;transform-origin:50% 50%;will-change:transform}
#story .shape{position:absolute;inset:0}
#story .shape.circle{border-radius:50%}
#story .shape.ring{border-radius:50%;border-style:solid}
#story .pt{position:absolute;border-radius:50%;will-change:transform,opacity}
#story #text{pointer-events:none}
#story .t{position:absolute;white-space:pre;margin:0}
#story .t.num{font-family:var(--pixel);font-weight:400;font-size:calc(var(--u)*260);line-height:.8;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
#story .t.h{font-weight:700;font-size:calc(var(--u)*104);line-height:.9;letter-spacing:-.05em;text-wrap-style:balance}
#story .t.p{font-weight:500;font-size:calc(var(--u)*27);line-height:1.22;letter-spacing:-.015em;white-space:normal;text-wrap:balance}
#story .t.p.long{text-wrap:pretty}
#story .t.p.list>span{display:block}
#story .t.p.list>span+span{margin-top:.28em}
#story .t.p.list>span.tot{margin-top:calc(var(--u)*22);text-wrap:pretty}
#story .t.m{font-family:var(--mono);font-weight:500;font-size:calc(var(--u)*14);line-height:1.3;font-variant-numeric:tabular-nums}
#story .t.m b{font-weight:500;opacity:.66;margin-left:.6em}
#story .t.m.stack b{display:block;margin-left:0}
#story .t.m.pile span{display:flex;gap:.6em;line-height:1.45}
#story .t.m.pile span.hd{opacity:.6}
#story .t.m.pile i{font-style:normal;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#story .t.m.pile b{margin-left:0}
#story .t.m.chip{display:block;white-space:pre;color:inherit;font-family:var(--mono);font-weight:500;line-height:1.3;background:var(--chip);padding:calc(var(--u)*1) calc(var(--u)*5);border-radius:calc(var(--u)*3)}
#story .t.rule{background:currentColor}
#story .t.btn{pointer-events:auto;font-weight:600;font-size:calc(var(--u)*22);line-height:normal;letter-spacing:-.01em;padding:calc(var(--u)*17) calc(var(--u)*28);border-radius:calc(var(--u)*8);border:calc(var(--u)*2) solid currentColor;cursor:pointer;background:transparent;color:inherit;font-family:inherit}
#story .t.btn.solid{background:currentColor}
#story .t.btn.solid span{color:var(--btn-on)}
#story .t.btn:active{transform:scale(.96)}
#story .t.btn:focus-visible{outline:calc(var(--u)*3) solid var(--focus);outline-offset:calc(var(--u)*3)}
#story #chrome{position:absolute;inset:0;pointer-events:none;color:var(--fg);z-index:50}
#story #prog{position:absolute;left:calc(var(--u)*24);right:calc(var(--u)*24);top:calc(var(--u)*18);display:flex;gap:calc(var(--u)*6)}
#story .seg{flex:1;height:calc(var(--u)*4);border-radius:calc(var(--u)*2);background:color-mix(in srgb,currentColor 24%,transparent);overflow:hidden}
#story .seg>div{display:block;height:100%;background:currentColor;transform-origin:0 50%;transform:scaleX(0)}
#story #mark{position:absolute;left:calc(var(--u)*20);bottom:calc(var(--u)*18);display:flex;align-items:center;gap:calc(var(--u)*8);font-family:var(--pixel);font-size:calc(var(--u)*17);line-height:1;color:var(--ink);padding:calc(var(--u)*7) calc(var(--u)*12) calc(var(--u)*7) calc(var(--u)*8);isolation:isolate;transform-origin:0 0}
#story #markBg{position:absolute;inset:0;z-index:-1;background:var(--paper);border-radius:calc(var(--u)*7);box-shadow:0 0 0 calc(var(--u)*1) rgb(28 28 26/.16),0 calc(var(--u)*2) calc(var(--u)*8) rgb(28 28 26/.14)}
#story #markBy{pointer-events:auto;color:inherit;opacity:.55;text-decoration:none;margin-left:calc(var(--u)*2)}#story #markBy:hover{opacity:1;text-decoration:underline}#story #markBy:focus-visible{opacity:1;outline:calc(var(--u)*2) solid var(--focus);outline-offset:calc(var(--u)*2);border-radius:calc(var(--u)*2)}
#story #mark svg{width:calc(var(--u)*20);height:calc(var(--u)*20)}
#story #toast{position:absolute;left:50%;bottom:calc(var(--u)*24);transform:translateX(-50%);font-family:var(--mono);font-size:calc(var(--u)*14);padding:calc(var(--u)*9) calc(var(--u)*14);border-radius:calc(var(--u)*6);background:var(--paper);color:var(--ink);opacity:0;pointer-events:none}
#share{font-size:16px;line-height:normal;letter-spacing:normal;cursor:default;user-select:text;-webkit-user-select:text}
#story .lg{display:inline-block;width:1.2em;height:1.2em;vertical-align:-.27em;margin-right:.42em}
#story .lg svg{display:block;width:100%;height:100%}
#story .t.vc{transform:translateY(-50%)}
#story .t.m.wrap{white-space:normal}
#story .t.m.ax{font-size:calc(var(--u)*12);letter-spacing:.02em}
#story .shape.logo svg{display:block;width:100%;height:100%}
#story .nm{white-space:nowrap}
#story .shape.fav{border-radius:22%;background-color:var(--paper);background-repeat:no-repeat;background-position:50% 50%;background-size:68% 68%}
#story #hits{position:absolute;inset:0;z-index:4;pointer-events:none}
#story .hit{position:absolute;pointer-events:auto;outline:none;border-radius:calc(var(--u)*4)}
#story .hit::after{content:'';position:absolute;left:calc(var(--u)*-3);right:calc(var(--u)*-3);top:var(--bt,calc(var(--u)*-3));bottom:calc(var(--u)*-3);border-radius:calc(var(--u)*5);pointer-events:none}
#story .hit:focus-visible::after{box-shadow:0 0 0 calc(var(--u)*2) var(--focus)}
#story #pop{position:absolute;left:0;top:0;min-width:calc(var(--u)*220);padding:max(8px,calc(var(--u)*12)) max(10px,calc(var(--u)*14));border-radius:max(6px,calc(var(--u)*8));background:var(--paper);color:var(--ink);font-family:var(--mono);font-size:max(12px,calc(var(--u)*13));line-height:1.25;max-width:calc(100% - 24px);font-variant-numeric:tabular-nums;box-shadow:0 0 0 calc(var(--u)*1) rgb(28 28 26/.16),0 calc(var(--u)*6) calc(var(--u)*24) rgb(0 0 0/.28);opacity:0;pointer-events:none;white-space:nowrap}
#story #pop .pd{font-family:var(--sans);font-weight:600;font-size:max(13px,calc(var(--u)*15));white-space:normal;overflow-wrap:anywhere;letter-spacing:-.01em;margin-bottom:calc(var(--u)*8)}
#story #pop .prow{display:flex;justify-content:space-between;gap:max(14px,calc(var(--u)*18))}
#story #pop .prow+.prow{margin-top:calc(var(--u)*3)}
#story #pop .prow span:first-child{opacity:.62}
#story #pop .prow.mix span:first-child{opacity:1}
#story #pop .ps{height:calc(var(--u)*1);background:currentColor;opacity:.14;margin:calc(var(--u)*8) 0}
#story .cells{position:absolute;inset:0;z-index:0;pointer-events:none}
#story .cells svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible}
#story .cc .rim circle{fill:#d6d5cd;transition:fill .6s}
#story .cc .mem circle{fill:#e9e8e1;transition:fill .6s}
#story .cc.flood .rim circle,#story .cc.flood .mem circle{fill:${P.mcp2}}
#story .cc .shape{stroke:transparent;stroke-width:2;transition:stroke .15s}
#story .cc .cell.hl .shape{stroke:var(--ink)}
#story .cc .chip{fill:var(--paper)}
#story .cc .label{font:500 14px var(--mono);font-variant-numeric:tabular-nums;transition:opacity .2s}
#story .cc .label .s{opacity:.66}
#story .t.mid{transform:translate(-50%,-50%);text-align:center}
#story .hit.round,#story .hit.round::after{border-radius:50%}
#story .hit.dot{border-radius:0}
#story .hit.dot::after{inset:var(--di);border-radius:50%}
#story .hit.dot.on:not(:focus-visible)::after{box-shadow:0 0 0 calc(var(--u)*1.5) var(--ink)}
`;

const MARK_SVG = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 3h10v26H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z" fill="currentColor"/><path d="M19 3h6a4 4 0 0 1 4 4v7H19Z" fill="${P.mcp}"/><rect x="19" y="16" width="4.5" height="13" fill="${P.instr}"/><path d="M25.5 16H29v9a4 4 0 0 1-3.5 4Z" fill="${P.skill}"/></svg>`;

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
const dayN = (s: string) => Math.round(dt(s).getTime() / 864e5);
// a day chart's axis: first and last day dimmed, the marked day bright under its bar. An end label the
// marked one would overlap, or that names the same date, gives way, and a marked day near the right edge
// ends at its bar's right edge.
const dayAxis = (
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
const longDate = (s: string) => {
  const d = dt(s);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
// with the year when it isn't the year the window ends in: "6 December 2025"
const longDateIn = (s: string, last: string) =>
  longDate(s) + (s.slice(0, 4) === last.slice(0, 4) ? "" : " " + s.slice(0, 4));
const shortDate = (s: string) => {
  const d = dt(s);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]!.slice(0, 3)}`;
};
const weekday = (s: string) => WD[dt(s).getUTCDay()]!;
const comma = (n: number) =>
  Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const fK = (n: number) => (n / 1e3).toFixed(1) + "k";
const fUsd = (n: number) => (n > 0 && n < 1 ? "<$1" : "$" + comma(n));
// a share under 1% or just short of all of it never rounds to "0%" or "100%"
const fPct = (s: number) =>
  s * 100 < 1 ? "<1%" : s < 1 && Math.round(s * 100) === 100 ? ">99%" : Math.round(s * 100) + "%";
// 448M, 2.79B, 1.90T, 3.4M, 820k: a token headline keeps two to four digits at any volume
const tokUnit = (n: number): [number, string, number] =>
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
const fRate = (s: number) =>
  s < 0.1 ? (s ? (s * 100).toFixed(s < 0.001 ? 2 : 1) : "0") + "%" : fPct(s);
const esc = (s: unknown) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c as "&"],
  );
const nm = (s: string) => `<span class="nm">${esc(s)}</span>`;
const shortK = (n: number) =>
  n >= 1e9
    ? (n / 1e9).toFixed(n >= 1e11 ? 0 : 1).replace(/\.0$/, "") + "B"
    : n >= 1e6
      ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M"
      : n >= 1000
        ? (n / 1000).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, "") + "k"
        : String(Math.round(n));
const HARNESS_ICON: Record<string, string> = {
  "claude-code": "claude",
  codex: "openai",
  grok: "xai",
  antigravity: "antigravity",
  opencode: "opencode",
};

/* ---------- easing ---------- */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1,
    bx = 3 * (x2 - x1) - cx,
    ax = 1 - cx - bx;
  const cy = 3 * y1,
    by = 3 * (y2 - y1) - cy,
    ay = 1 - cy - by;
  const X = (t: number) => ((ax * t + bx) * t + cx) * t,
    Y = (t: number) => ((ay * t + by) * t + cy) * t;
  const dX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const d = X(t) - x;
      if (Math.abs(d) < 1e-6) return Y(t);
      const s = dX(t);
      if (Math.abs(s) < 1e-6) break;
      t -= d / s;
    }
    let lo = 0,
      hi = 1;
    t = x;
    while (hi - lo > 1e-6) {
      if (X(t) < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return Y(t);
  };
}
const EZ = bezier(0.7, 0, 0.2, 1); // the move
const EZ_RE = bezier(0.2, 0.62, 0.25, 1); // retarget: leaves with velocity, no dead stop
const EZ_EXIT = bezier(0.3, 0, 0.1, 1); // a leaving block gets out of the way early
const EZ_FLOOD = bezier(0.45, 0, 0.2, 1); // the flood starts growing sooner, so the stage never empties
const EZ_RISE = bezier(0.5, 0, 0.12, 1); // a column climbing from the floor: slow start, long glide
// projects <-> models, in one move: the top project's cell stretches into the top bar (across in EZ_X, its row in EZ_Y)
const EZ_X = bezier(0.65, 0, 0.35, 1),
  EZ_Y = bezier(0.2, 0.8, 0.2, 1),
  PAIR = 850;
const CSS_EZ = "cubic-bezier(.7,0,.2,1)";
const T_IN = "cubic-bezier(.16,1,.3,1)",
  T_OUT = "cubic-bezier(.7,0,.84,0)";
const T_SET = "cubic-bezier(.2,.75,.2,1)"; // text and accents arriving during a move: the move's own decelerating tail
const DUR = 700,
  STAG = 30,
  SAMPLES = 32,
  EXIT_DUR = 360;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rnd = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
};

/** What `window.wrapped` holds while the story is mounted, for the checks and the console. */
export interface WrappedApi {
  fixPrompt: () => string;
  go: (slide: number) => void;
  next: () => void;
  prev: () => void;
  readonly slide: number;
  count: number;
  share: ShareModal;
}

declare global {
  interface Window {
    wrapped?: WrappedApi;
  }
}

/** Mounts the story into `host` and starts it. */
export function mountWrapped(host: HTMLElement, D: WrappedData, opt: WrappedOptions) {
  const COPY = opt.copy;
  const doc = host.ownerDocument;
  const html = doc.documentElement;
  const cleanups: (() => void)[] = [];
  const listen = (
    target: EventTarget,
    type: string,
    fn: (e: any) => void,
    options?: AddEventListenerOptions | boolean,
  ) => {
    target.addEventListener(type, fn, options);
    cleanups.push(() => target.removeEventListener(type, fn, options));
  };

  // the page around the story: its title, its scroll and its background, all given back on destroy
  const before = {
    title: doc.title,
    bodyBg: doc.body.style.background,
    bodyOverflow: doc.body.style.overflow,
    htmlOverflow: html.style.overflow,
  };
  doc.body.style.overflow = "hidden";
  html.style.overflow = "hidden";
  const styleEl = doc.createElement("style");
  styleEl.dataset.wrapped = "";
  styleEl.textContent = CSS;
  doc.head.append(styleEl);
  host.innerHTML = `<div id="story">
  <div id="world"><div id="bg"></div><div id="cells" class="cells"></div><div id="blocks"></div><div id="parts"></div><div id="text" aria-live="polite"></div><div id="hits"></div></div>
  <div id="chrome">
    <div id="pop" role="tooltip" aria-hidden="true"></div>
    <div id="prog"></div>
    <div id="mark"><div id="markBg"></div>${MARK_SVG}<span id="markText"></span><a id="markBy" target="_blank" rel="noopener"></a></div>
    <div id="toast" role="status"></div>
  </div>
</div>
<div id="share" hidden></div>`;
  const storyEl = host.querySelector<HTMLElement>("#story")!;

  // monochrome logos in the text colour: agents by harness, models by provider
  const ICON: Record<string, string> = D.icons || {};
  const logo = (k: string | null | undefined) =>
    k && ICON[k] ? `<span class="lg" aria-hidden="true">${ICON[k]}</span>` : "";

  /* ---------- derived numbers (all from D) ---------- */
  const W0 = D.window,
    N = dayN(W0.lastDay) - dayN(W0.firstDay) + 1;
  doc.title = fill(N === 1 ? COPY.titleOne : COPY.title, { days: N });
  storyEl.querySelector("#markText")!.textContent = COPY.mark;
  // the author's credit: the one live link in the chrome, so a tap on it opens X instead of turning the slide
  const byEl = storyEl.querySelector<HTMLAnchorElement>("#markBy")!;
  byEl.textContent = COPY.by;
  byEl.href = COPY.byHref;
  for (const t of ["pointerdown", "pointerup", "click"])
    byEl.addEventListener(t, (e) => e.stopPropagation());
  // skills and doctor figures come only from D.derived, for the headline harness (never summed across harnesses)
  const HH = D.derived.headlineHarness,
    HD = HH ? D.derived.perHarness[HH] : undefined,
    HNAME = HH ? HARNESS[HH] || HH : "";
  const BACK = HD?.contextBack;
  // the doctor's fix rows for the headline harness, biggest saving first, then settings; the same rows the local dashboard copies
  function fixRows() {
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
  const fixPrompt = () =>
    [
      fill(COPY.slides.doctor.prompt, { harness: HNAME }),
      ...fixRows().map(
        (r) =>
          `- ${r.title}${r.saves ? fill(COPY.slides.doctor.saves, { n: shortK(r.saves) }) : ""}`,
      ),
    ].join("\n");

  /* ---------- stage metrics: 12 x 8 grid over the whole viewport ---------- */
  let W = 0,
    H = 0,
    CW = 0,
    CH = 0,
    U = 0;
  function measure() {
    W = innerWidth;
    H = innerHeight;
    CW = W / 12;
    CH = H / 8;
    U = Math.min(W / 1440, H / 900);
    storyEl.style.setProperty("--u", U + "px");
  }
  function gridRect([x, y, w, h]: number[], gap: number) {
    const e = 1e-6,
      g = gap / 2;
    let l = x! * CW,
      t = y! * CH,
      r = (x! + w!) * CW,
      b = (y! + h!) * CH;
    if (x! > e) l += g;
    if (y! > e) t += g;
    if (x! + w! < 12 - e) r -= g;
    if (y! + h! < 8 - e) b -= g;
    return { x: l, y: t, w: Math.max(r - l, 1), h: Math.max(b - t, 1) };
  }

  /* ---------- block pool: 48 lettered ids, plus 168 for the rhythm grid (more when the window has more days) ---------- */
  const extra = Math.max(168, D.perDay.length);
  const IDS = [
    ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV".split(""),
    ...Array.from({ length: extra }, (_, i) => "x" + i),
  ];
  // the busiest-day columns, in day order; the rhythm grid re-packs them. The busiest day is always 'e':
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
  const days1 = (n: number) => fill(COPY.dayCount, { n, unit: n === 1 ? COPY.day : COPY.days });

  // what the data holds decides which slides there are: no priced model, no dollars; no request times, no rhythm;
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
  const fDur = (sec: number) =>
    sec < 60
      ? `${Math.round(sec)} s`
      : sec < 3600
        ? `${Math.round(sec / 60)} min`
        : `${(sec / 3600).toFixed(1).replace(/\.0$/, "")} h`;

  /* ---------- slides, all from D ----------
     text items: {k, x, y, w, s, ...} in grid units. Layout helpers, resolved in order once the text is on the page:
     fit: max width, shrinks the font; below: id + gap (U px) stacks under it, y as the floor;
     side: id, sits right of a number with its last baseline on the number's baseline, up to `right`;
     after: id, starts right of it at the same top; top: id, shares its top;
     baseOn: id, its last baseline on that one's last baseline. */
  const ALL: [string, () => any][] = [
    // 1 — welcome: one dot per harness in a row right of the headline, with the count under it; each dot
    // stretches into its strip on the next slide
    [
      "welcome",
      () => {
        const C = COPY.slides.welcome;
        // the row is centred in the right half; many harnesses tighten the gap before the dots would leave it
        const blocks: Record<string, any> = {},
          n = HARNESS_ROWS.length,
          dh = 1.25,
          d = (dh * CH) / CW,
          span = 4.6,
          gap = n > 1 ? Math.min(0.28 * d, (span - n * d) / (n - 1)) : 0,
          fits = n === 1 || gap >= 0.1 * d,
          // past that the dots shrink, with the gap a tenth of the shrunk dot so the row never collapses
          size = fits ? d : span / (n + 0.1 * (n - 1)),
          g = n > 1 ? (fits ? gap : 0.1 * size) : 0,
          rowW = n * size + (n - 1) * g,
          x0 = 8.85 - rowW / 2,
          yTop = 2.2,
          hgt = (size * CW) / CH;
        HARNESS_ROWS.forEach(({ h }, i) => {
          blocks[H_ID[h] || IDS[10 + i]!] = {
            r: [x0 + i * (size + g), yTop + (dh - hgt) / 2, size, hgt],
            c: H_COLOR[h] || "h",
            rad: 999,
            gap: 0,
            z: 2,
            // the dots land one after another, left to right
            delay: i * 90,
            acc:
              HARNESS_ICON[h] && ICON[HARNESS_ICON[h]]
                ? { t: "logo", name: HARNESS_ICON[h], c: "paper", px: Math.round(44 * (size / d)) }
                : null,
          };
        });
        const v = {
          days: N,
          from: longDate(W0.firstDay),
          to: longDate(W0.lastDay),
          harnesses: new Intl.ListFormat("en", { type: "conjunction" }).format(
            HARNESS_ROWS.map((r) => HARNESS[r.h] || r.h),
          ),
        };
        return {
          name: "welcome",
          bg: "paper",
          fg: "ink",
          verb: "repack",
          stagger: 0,
          blocks,
          text: [
            {
              id: "h",
              k: "h",
              x: 0.8,
              y: 1.6,
              s: 104,
              t: fill(N === 1 ? C.headOne : C.head, v),
              fit: 5.0,
            },
            { k: "p", x: 0.8, below: "h", gap: 36, w: 4.7, o: 0.7, t: C.local },
            { id: "st", k: "p", x: x0, y: yTop + (dh + hgt) / 2 + 0.3, t: fill(C.stat, { n }) },
            {
              k: "m",
              cls: "wrap",
              x: x0,
              below: "st",
              gap: 8,
              w: 11.4 - x0,
              o: 0.6,
              t: v.harnesses,
            },
            { id: "hint", k: "m", x: 0.8, y: 6.5, t: fill(C.hint, v), o: 0.6 },
            ...(!has.doctor
              ? [
                  {
                    id: "s",
                    k: "btn",
                    x: 0.8,
                    y: 5.3,
                    solid: true,
                    t: COPY.slides.doctor.share,
                    act: "share",
                  },
                  // settings fixes save no tokens, so they come without a doctor slide; the prompt stays one press away
                  ...(HH && fixRows().length
                    ? [
                        {
                          id: "f",
                          k: "btn",
                          after: "s",
                          gap: 14,
                          t: COPY.slides.doctor.fix,
                          act: "fix",
                        },
                      ]
                    : []),
                ]
              : []),
          ],
          // the brand chip sits under the hint as a large credit, then travels to its footer corner on the next slide
          brand: "hint",
        };
      },
    ],
    // 2 — N days: one coverage strip per harness, most days first; every label starts at the axis, above its lane
    [
      "days",
      () => {
        const C = COPY.slides.days;
        // "still on disk" only when Claude Code's cleanup is what cut the history off: core found a retention
        // no longer than the window (the keep-a-year fix) and the chats span about the 30-day default
        const cleanup = D.doctor.settingsFixes.some(
            (f) => f.harness === "claude-code" && f.rule === "short-history",
          ),
          // `--days` cut usage history, so the first chat here need not be the oldest on the machine, and
          // the cleanup can't explain what the cut dropped from other harnesses
          full = W0.usageDays !== undefined,
          trimmed =
            !full &&
            cleanup &&
            HARNESS_ROWS.some((r) => r.h === "claude-code" && r.n >= 28 && r.n <= 31);
        const x0 = 5.5,
          span = 5.9,
          d0 = dayN(W0.firstDay),
          dw = span / N,
          { y0, rh, bh } = DAYS_ROWS;
        const blocks: Record<string, any> = {},
          text: any[] = [];
        HARNESS_ROWS.forEach(({ h, s, n }, i) => {
          const a = dayN(s.firstDay) - d0,
            y = y0 + i * rh;
          blocks[H_ID[h] || IDS[10 + i]!] = {
            r: [x0 + a * dw, y, n * dw, bh],
            c: H_COLOR[h] || "h",
            rad: 6,
            gap: 0,
          };
          text.push({
            k: "m",
            s: 15,
            x: x0,
            y: y - 0.3,
            html: `${logo(HARNESS_ICON[h])}${nm(HARNESS[h] || h)}<b>${days1(n)}</b>`,
          });
          // a faint lane under each strip ties a short, late strip back to its label
          if (i < HARNESS_ROWS.length - 1)
            text.push({ k: "rule", x: x0, y: y + bh + 0.1, w: span, hpx: 1, o: 0.12 });
        });
        const order = HARNESS_ROWS;
        // the date axis: a rule under the last strip, a tick every 7 days and at both ends, the dates under the end ticks
        const yR = y0 + (order.length - 1) * rh + bh + 0.2,
          tk = 0.09;
        text.push({ k: "rule", x: x0, y: yR, w: span, hpx: 1.5, o: 0.45 });
        for (let d = 0; d <= N; d += 7)
          text.push({ k: "rule", x: x0 + d * dw, y: yR, wpx: 1.5, h: tk, o: 0.45 });
        if (N % 7) text.push({ k: "rule", x: x0 + span, y: yR, wpx: 1.5, h: tk, o: 0.45 });
        text.push({ k: "m", x: x0, y: yR + tk + 0.06, t: shortDate(W0.firstDay), o: 0.6 });
        // one day: its date once
        if (W0.lastDay !== W0.firstDay)
          text.push({
            k: "m",
            x: x0 + span,
            y: yR + tk + 0.06,
            a: "r",
            t: shortDate(W0.lastDay),
            o: 0.6,
          });
        text.push(
          { id: "n", k: "num", x: 0.8, y: 1.05, count: N, fit: 4.4 },
          {
            id: "h",
            k: "h",
            x: 0.8,
            below: "n",
            gap: 6,
            s: 96,
            t: fill(trimmed ? C.head : full ? C.headFull : C.headNew, { days: N }),
            fit: 4.4,
          },
          {
            k: "p",
            x: 0.8,
            below: "h",
            gap: 40,
            w: 4.3,
            t: fill(
              trimmed
                ? C.body
                : full
                  ? N === 1
                    ? C.bodyFullOne
                    : C.bodyFull
                  : N === 1
                    ? C.bodyOne
                    : C.bodyNew,
              {
                from: longDateIn(W0.firstDay, W0.lastDay),
                to: longDate(W0.lastDay),
              },
            ),
          },
        );
        return { name: "days", bg: "paper", fg: "ink", gap: 0, verb: "repack", blocks, text };
      },
    ],
    // 3 — tokens: flood
    [
      "tokens",
      () => {
        const C = COPY.slides.tokens,
          novels = D.totals.tokens / 1e5,
          unit = tokUnit(D.totals.tokens);
        return {
          name: "tokens",
          bg: "paper",
          fg: "paper",
          verb: "flood",
          blocks: {
            d: {
              r: [0, 0, 12, 8],
              c: "skill",
              rad: 0,
              z: 10,
              acc: { t: "circle", c: "skill2", s: 1.5, at: [1, 1] },
            },
          },
          text: [
            {
              id: "n",
              k: "num",
              x: 0.8,
              y: 1.0,
              s: 230,
              count: D.totals.tokens / unit[0],
              dec: unit[2],
              suf: unit[1],
              fit: 10.4,
            },
            { id: "h", k: "h", x: 0.8, below: "n", gap: 2, s: 150, t: C.head, fit: 10.4 },
            {
              k: "p",
              x: 0.8,
              below: "h",
              gap: 44,
              w: 4.6,
              // under 100k tokens there is no whole novel to count; three figures, like the headline
              t: [
                fill(novels < 1 ? C.bodySmall : C.body, {
                  novels:
                    novels >= 1e6
                      ? (novels / 1e6).toFixed(1) + " million"
                      : Number(novels.toPrecision(3)).toLocaleString("en-US"),
                }),
                fill(D.totals.sessions.subagent ? C.startedAgents : C.started, {
                  sessions: comma(D.totals.sessions.main),
                  subagents: comma(D.totals.sessions.subagent),
                }),
              ].join(" "),
            },
          ],
        };
      },
    ],
    // 4 — dollars: the flood becomes the background; the top model's column rises from the floor, the others are labels
    [
      "dollars",
      () => {
        const C = COPY.slides.dollars;
        const top = priced[0]!;
        // "N more" counts every other model, unpriced ones included; its dollars are whatever the shown ones leave
        const others = priced.slice(1, 5),
          restN = D.models.length - 1 - others.length,
          rest = D.dollars.usd - top.usd! - others.reduce((a, m) => a + m.usd!, 0);
        const solo = !others.length;
        const cx = solo ? 7.4 : 6.55,
          cw = solo ? 3.4 : 2.5,
          lp = 46;
        const blocks = {
          d: { r: [0, 0, 12, 8], c: "skill", rad: 0, z: 0, absorb: true },
          e: {
            r: [cx, 1.25, cw, 6.75],
            c: "paper",
            rad: 8,
            from: "bottom",
            z: 2,
            dur: 1150,
            delay: 120,
            acc: {
              t: "logo",
              name: provider(top.model),
              c: "skill",
              px: lp,
              at: [0.5, ((lp / 2 + 30) * U) / (6.75 * CH)],
            },
          },
        };
        const text: any[] = [
          {
            k: "m",
            s: 17,
            cls: "stack",
            x: cx + 0.14,
            y: 1.25 + ((lp + 50) * U) / CH,
            c: "skill",
            html: `${nm(modelName(top.model))}<b>${fUsd(top.usd!)}</b>`,
          },
        ];
        // the rest, as compact labels right of the column, bottom-aligned
        const rows = others.map(
          (m) => `${logo(provider(m.model))}${nm(modelName(m.model))}<b>${fUsd(m.usd!)}</b>`,
        );
        if (restN > 0 && rest >= 0.5)
          rows.push(`${esc(fill(COPY.more, { n: restN }))}<b>${fUsd(rest)}</b>`);
        const lx = cx + cw + 0.3,
          lh = 0.42;
        rows.forEach((html, i) =>
          text.push({ k: "m", s: 16, x: lx, y: 7.45 - (rows.length - i) * lh, html }),
        );
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 1.15,
            s: 150,
            // under a dollar, a fixed "<$1" rather than "$0" or a count from "<$0"
            ...(D.dollars.usd < 1
              ? { t: fUsd(D.dollars.usd) }
              : { count: D.dollars.usd, pre: "$" }),
            sep: true,
            fit: 5.4,
          },
          { id: "h", k: "h", x: 0.8, below: "n", gap: 30, t: C.head, fit: 5.4 },
          {
            id: "b",
            k: "p",
            x: 0.8,
            below: "h",
            gap: 40,
            w: 4.6,
            t: fill(D.dollars.unpricedTokens > 0 ? C.partial : C.body, {
              date: shortDate(D.dollars.prices.fetched),
              // a share, not two 13-digit counts: ">99%" when only a sliver has no price
              priced: fPct(
                D.dollars.pricedTokens / (D.dollars.pricedTokens + D.dollars.unpricedTokens),
              ),
            }),
          },
        );
        if (cacheShare >= 0.01)
          text.push({
            k: "p",
            x: 0.8,
            below: "b",
            gap: 22,
            w: 4.6,
            c: "skill2",
            html: fill(esc(C.cache), { cache: `<b>${(cacheShare * 100).toFixed(1)}%</b>` }),
          });
        return {
          name: "dollars",
          bg: "skill",
          fg: "paper",
          verb: "rise",
          bgFrom: "d",
          blocks,
          text,
        };
      },
    ],
    // 5 — limits: the column becomes the page; each week of the plan's limit rises as a bar, full weeks in orange
    [
      "limits",
      () => {
        const C = COPY.slides.limits,
          L = D.limits!;
        const weeks = L.perWeek,
          x0 = 6.1,
          span = 5.35,
          slot = span / weeks.length,
          base = 7.05,
          maxH = 4.9;
        // the week that held the most dollars is 'e', so the busiest-day bar comes out of it next
        const top = weeks.reduce((b, w, i) => (w.usd > weeks[b]!.usd ? i : b), 0),
          rest = DAY_IDS.filter((id) => id !== "e");
        const blocks: Record<string, any> = {},
          text: any[] = [];
        weeks.forEach((w, i) => {
          const v = Math.min(w.peakPct, 100) / 100,
            id = i === top ? "e" : rest[i]!;
          blocks[id] = {
            r: [x0 + i * slot, base - Math.max(v, 0.012) * maxH, slot, Math.max(v, 0.012) * maxH],
            c: w.peakPct >= 100 ? "mcp" : "skill",
            rad: 4,
            gap: 8,
            z: i === top ? 3 : 2,
            from: "bottom",
            delay: 80 + i * 40,
          };
        });
        text.push(
          { k: "rule", x: x0, y: base - maxH, w: span, hpx: 1.5, o: 0.35 },
          { k: "m", cls: "ax", x: x0 + span, y: base - maxH - 0.32, a: "r", t: C.full, o: 0.6 },
          { k: "rule", x: x0, y: base, w: span, hpx: 1.5, o: 0.35 },
          {
            k: "m",
            cls: "ax",
            x: x0,
            y: base + 0.12,
            t: shortDate(new Date(weeks[0]!.resetsAt * 1000).toISOString().slice(0, 10)),
            o: 0.6,
          },
          {
            k: "m",
            cls: "ax",
            x: x0 + span,
            y: base + 0.12,
            a: "r",
            t: shortDate(
              new Date(weeks[weeks.length - 1]!.resetsAt * 1000).toISOString().slice(0, 10),
            ),
            o: 0.6,
          },
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 1.15,
            s: 150,
            count: L.usdPer1Pct,
            pre: "$",
            dec: 2,
            fit: 4.8,
          },
          {
            id: "h",
            k: "h",
            x: 0.8,
            below: "n",
            gap: 30,
            s: 72,
            t: fill(C.head, { harness: HARNESS[L.harness] || L.harness }),
            fit: 4.8,
          },
          {
            id: "b",
            k: "p",
            x: 0.8,
            below: "h",
            gap: 36,
            w: 4.7,
            t: fill(L.maxedWeeks ? C.body : C.bodyNever, {
              full: fUsd(L.usdFullWeek),
              maxed: L.maxedWeeks,
              weeks: L.weeks,
            }),
          },
        );
        if (L.claudeReached)
          text.push({
            k: "p",
            x: 0.8,
            below: "b",
            gap: 22,
            w: 4.7,
            o: 0.62,
            t: fill(C.claude, { n: comma(L.claudeReached) }),
          });
        return {
          name: "limits",
          bg: "paper",
          fg: "ink",
          verb: "repack",
          wipeFrom: "e",
          blocks,
          text,
        };
      },
    ],
    // 5 — busiest day: the dollars column narrows into the orange bar; the other days rise from the floor, rippling out from it
    [
      "busiest",
      () => {
        const C = COPY.slides.busiest;
        const days = D.perDay,
          max = Math.max(...days.map((d) => d.tokens)),
          x0 = 0.55,
          span = 10.9,
          slot = span / days.length,
          base = 7.05,
          maxH = 4.7;
        const best = D.busiestDay.byTokens,
          bu = tokUnit(best.tokens),
          blocks: Record<string, any> = {},
          text: any[] = [],
          bi = BUSY_I;
        days.forEach((d, i) => {
          const id = DAY_IDS[i]!,
            top = i === bi,
            v = d.tokens / max;
          blocks[id] = {
            r: [x0 + i * slot, base - Math.max(v, 0.012) * maxH, slot, Math.max(v, 0.012) * maxH],
            c: top ? "mcp2" : "instr2",
            rad: 3,
            gap: 5,
            z: top ? 3 : 2,
            from: top ? "e" : "bottom",
            delay: top ? 0 : 60 + Math.abs(i - bi) * 13,
            acc: top ? { t: "circle", c: "paper", s: 0.7, at: [0.5, 0] } : null,
          };
        });
        // hover or focus a day: its numbers, and its top agents and models when the build found them.
        // The target is the bar itself; a near-zero bar's target grows upward to a minimum height so it stays hoverable
        const hits = days.map((d, i) => ({
          id: DAY_IDS[i]!,
          r: blocks[DAY_IDS[i]!].r,
          gap: 5,
          minH: 20,
          day: d,
        }));
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 0.75,
            s: 200,
            count: best.tokens / bu[0],
            dec: bu[2],
            suf: bu[1],
          },
          {
            k: "p",
            side: "n",
            gap: 12,
            right: 11.45,
            s: 30,
            t: fill(C.side, { weekday: weekday(best.day), date: longDate(best.day) }),
          },
          ...dayAxis(x0, span, slot, base + 0.12, days, bi, best.day),
        );
        // the dark ground opens sideways from behind the narrowing column
        return {
          name: "busiest",
          bg: "ink",
          fg: "paper",
          verb: "split",
          wipeFrom: "e",
          wipe: "band",
          stagger: 0,
          blocks,
          text,
          hits,
        };
      },
    ],
    // 6b — together: the same day bars, now each day's most agents at once; the day with the record in orange
    [
      "together",
      () => {
        const C = COPY.slides.together,
          T = D.together!;
        const days = D.perDay,
          vals = days.map((d) => T.perDay[d.day] ?? 0),
          max = Math.max(...vals, 1),
          x0 = 0.55,
          span = 10.9,
          slot = span / days.length,
          base = 7.05,
          maxH = 3.85;
        // the record is a local hour; its bar is the UTC day with the busiest hour, the same day unless it fell near midnight
        const recDay = T.peakAt.slice(0, 10),
          // the slide only shows when this day has a bar
          ri = days.findIndex((d) => d.day === T.peakDay);
        const blocks: Record<string, any> = {},
          text: any[] = [];
        days.forEach((d, i) => {
          const v = vals[i]! / max;
          blocks[DAY_IDS[i]!] = {
            r: [x0 + i * slot, base - Math.max(v, 0.012) * maxH, slot, Math.max(v, 0.012) * maxH],
            c: i === ri ? "mcp2" : "paper",
            rad: 3,
            gap: 5,
            z: i === ri ? 3 : 2,
            from: "bottom",
          };
        });
        // a tick for every agent, up the left of the bars
        for (let k = 1; k <= max; k++)
          if (max <= 12 || k % Math.ceil(max / 6) === 0)
            text.push({ k: "rule", x: x0, y: base - (k / max) * maxH, w: span, hpx: 1, o: 0.14 });
        text.push(
          { id: "n", k: "num", x: 0.8, y: 0.75, s: 200, count: T.avgPeak, dec: 1 },
          {
            k: "p",
            side: "n",
            gap: 12,
            right: 11.45,
            s: 30,
            t: C.side,
          },
          {
            k: "p",
            x: 0.8,
            below: "n",
            gap: 30,
            w: 10.6,
            s: 25,
            o: 0.85,
            t: fill(C.body, {
              peak: T.peak.toFixed(1).replace(/\.0$/, ""),
              weekday: weekday(recDay),
              date: longDate(recDay),
              time: T.peakAt.slice(11, 16),
            }),
          },
          // the axis names the bar's UTC day; the caption keeps the local date and time of the peak
          ...dayAxis(x0, span, slot, base + 0.12, days, ri, days[ri]!.day),
        );
        return {
          name: "together",
          bg: "agent",
          fg: "paper",
          verb: "repack",
          wipeFrom: DAY_IDS[ri],
          stagger: 0,
          blocks,
          text,
        };
      },
    ],
    // 6 — rhythm: the day columns re-pack into a weekday x hour grid of requests
    [
      "rhythm",
      () => {
        const C = COPY.slides.rhythm,
          R = D.rhythm!.requests;
        const flat = R.flat(),
          max = Math.max(...flat),
          total = flat.reduce((a, b) => a + b, 0);
        const byHour = Array.from({ length: 24 }, (_, h) => R.reduce((a, row) => a + row[h]!, 0)),
          byDay = R.map((row) => row.reduce((a, b) => a + b, 0));
        const bh = byHour.indexOf(Math.max(...byHour)),
          bd = byDay.indexOf(Math.max(...byDay));
        const act = Object.values(D.rhythm!.activeHoursPerDay),
          hours = act.length ? Math.round(act.reduce((a, b) => a + b, 0) / act.length) : 0;
        const gx = 1.4,
          gw = 10.05,
          gy = 4.0,
          gh = 3.15,
          cw = gw / 24,
          ch = gh / 7;
        // the orange busiest-day bar lands in the orange peak cell; every other day column lands in one cell of its hour;
        // the remaining cells spring from the column nearest their hour
        const peak = flat.indexOf(max),
          own: Record<number, string> = { [peak]: "e" };
        DAY_IDS.slice(0, 42).forEach((id, i) => {
          if (id === "e") return;
          const h = Math.round((i / 41) * 23);
          let d = i % 7;
          while (own[d * 24 + h]) d = (d + 1) % 7;
          own[d * 24 + h] = id;
        });
        const blocks: Record<string, any> = {},
          text: any[] = [];
        let xi = 0;
        R.forEach((row, d) =>
          row.forEach((v, h) => {
            const k = d * 24 + h,
              id = own[k] || "x" + xi++,
              q = Math.sqrt(v / max);
            const c =
              k === peak
                ? "mcp2"
                : `color-mix(in oklab, ${P.instr2} ${Math.round(6 + 94 * q)}%, ${P.ink})`;
            blocks[id] = {
              r: [gx + h * cw, gy + d * ch, cw, ch],
              c,
              rad: 3,
              gap: 4,
              z: k === peak ? 3 : 2,
              from: own[k] ? undefined : DAY_IDS[Math.round((h / 23) * 41)],
            };
          }),
        );
        C.weekdays.forEach((w, d) =>
          text.push({ k: "m", cls: "ax", x: 0.8, y: gy + d * ch + ch / 2 - 0.09, t: w, o: 0.6 }),
        );
        [0, 6, 12, 18].forEach((h) =>
          text.push({
            k: "m",
            cls: "ax",
            x: gx + h * cw + 0.02,
            y: gy + gh + 0.1,
            t: String(h).padStart(2, "0"),
            o: 0.6,
          }),
        );
        const two = (n: number) => String(n % 24).padStart(2, "0");
        text.push(
          { id: "n", k: "num", x: 0.8, y: 0.75, s: 200, count: hours, fit: 4.6 },
          {
            id: "h",
            k: "h",
            x: 0.8,
            below: "n",
            gap: 6,
            s: 72,
            t: fill(C.head, { n: hours }),
            fit: 4.8,
          },
        );
        const v = {
          hour: fill(C.hour, { from: two(bh) }),
          weekday: C.weekdayNames[bd],
          share: fPct(byDay[bd]! / total),
          weekend: fPct((byDay[5]! + byDay[6]!) / total),
          night: fPct(byHour.slice(0, 6).reduce((a, b) => a + b, 0) / total),
        };
        // the facts and the agent-time total are one block: it starts on the grid's 12:00 column and its last
        // line sits on the headline's last baseline, so it reads as the headline's caption
        const lx = gx + 12 * cw,
          // a busiest weekday and a weekend share mean nothing in less than a week
          lines = C.lines
            // on a weekend-only week the weekend share repeats the busiest day's
            .filter(
              (_, i) =>
                (N >= 7 || (i !== 1 && i !== 2)) && !(i === 2 && bd >= 5 && byDay[11 - bd]! === 0),
            )
            .map((l) => `<span>${esc(fill(l, v))}</span>`);
        // all sessions' working time, main and subagents, added up; shown only when the build found it
        if (D.agentTime && D.agentTime.hours >= 0.5)
          lines.push(
            `<span class="tot" style="color:${col("instr2")}">${esc(
              fill(C.total, { agentTime: fmtSpan(D.agentTime.hours, C.span), days: N }),
            )}</span>`,
          );
        text.push({
          k: "p",
          cls: "list",
          x: lx,
          baseOn: "h",
          w: 11.45 - lx,
          s: 25,
          html: lines.join(""),
        });
        return {
          name: "rhythm",
          bg: "ink",
          fg: "paper",
          verb: "repack",
          wipeFrom: "e",
          blocks,
          text,
        };
      },
    ],
    // 6c — turns: the grid collapses into nine bars of how long a turn took; the median's bar is the orange one
    [
      "turns",
      () => {
        const C = COPY.slides.turns,
          T = D.turnLengths!;
        const bs = T.buckets,
          max = Math.max(...bs.map((b) => b.n), 1),
          total = bs.reduce((a, b) => a + b.n, 0);
        // the bucket the median turn falls in
        let acc = 0,
          mi = 0;
        for (let i = 0; i < bs.length; i++) {
          acc += bs[i]!.n;
          if (acc >= total / 2) {
            mi = i;
            break;
          }
        }
        const x0 = 5.6,
          span = 5.85,
          slot = span / bs.length,
          base = 6.85,
          maxH = 5.2;
        const others = DAY_IDS.filter((id) => id !== "e");
        const blocks: Record<string, any> = {},
          text: any[] = [];
        bs.forEach((b, i) => {
          const v = b.n / max,
            id = i === mi ? "e" : others[i]!;
          blocks[id] = {
            r: [x0 + i * slot, base - Math.max(v, 0.012) * maxH, slot, Math.max(v, 0.012) * maxH],
            c: i === mi ? "mcp2" : "instr2",
            rad: 4,
            gap: 8,
            z: i === mi ? 3 : 2,
          };
          text.push({
            k: "m",
            cls: "ax",
            x: x0 + i * slot + 0.06,
            y: base + 0.14,
            t: b.label,
            o: i === mi ? 1 : 0.6,
          });
        });
        const min = T.medianSeconds / 60;
        // the median label is wider than its bar: it floats above the tallest bar it runs over
        const MED_W = 1.05,
          medTop = Math.min(
            ...bs
              .map((b, i) => ({ i, top: base - Math.max(b.n / max, 0.012) * maxH }))
              .filter(({ i }) => i >= mi && i * slot < mi * slot + 0.06 + MED_W)
              .map(({ top }) => top),
          );
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 1.0,
            s: 200,
            count: min < 1 ? T.medianSeconds : min,
            dec: min < 1 || min >= 10 ? 0 : 1,
            suf: min < 1 ? " s" : " min",
            fit: 4.4,
          },
          { id: "h", k: "h", x: 0.8, below: "n", gap: 20, s: 72, t: C.head, fit: 4.4 },
          {
            id: "b",
            k: "p",
            x: 0.8,
            below: "h",
            gap: 36,
            w: 4.3,
            t: fill(C.body, { turns: comma(T.count), p90: fDur(T.p90Seconds) }),
          },
          {
            k: "m",
            x: x0 + mi * slot + 0.06,
            y: medTop - 0.36,
            c: "mcp2",
            t: fill(C.median, {
              v: min < 1 ? `${T.medianSeconds} s` : `${min.toFixed(min >= 10 ? 0 : 1)} min`,
            }),
          },
        );
        return {
          name: "turns",
          bg: "ink",
          fg: "paper",
          verb: "repack",
          wipeFrom: "e",
          blocks,
          text,
        };
      },
    ],
    // 7 — projects as cells, one per project and named: the top one sits in the middle as a round block (it becomes
    // the top Models bar), the rest are drawn by the cell layer; projects past the list share one "N more" cell
    [
      "projects",
      () => {
        const C = COPY.slides.projects;
        const ps = D.projects,
          pub = [
            "skill",
            "instr",
            "agent",
            "mcp",
            "pskill",
            "skill2",
            "mcp2",
            "instr2",
            "agent2",
            "pskill2",
          ],
          light = (c: string) =>
            ["skill2", "mcp2", "h2", "paper", "instr2", "agent2", "pskill2"].includes(c);
        let pi = 0,
          qi = 0;
        const items = ps.map((p) => {
          const priv = p.public === false;
          return {
            name: p.project,
            share: p.share,
            tokens: p.tokens,
            sessions: p.sessions as number | null,
            compactions: p.compactions as number | null,
            c: priv ? (qi++ % 2 ? "h" : "ink") : pub[pi++ % pub.length]!,
            priv,
            fav: priv ? null : (D.favicons?.[p.project] ?? null),
          };
        });
        const more = D.projectCount - ps.length;
        if (more > 0)
          items.push({
            name: fill(COPY.more, { n: more }),
            share: Math.max(0, 1 - ps.reduce((a, p) => a + p.share, 0)),
            tokens: Math.max(0, D.totals.tokens - ps.reduce((a, p) => a + p.tokens, 0)),
            sessions: null,
            compactions: null,
            c: "h2",
            priv: false,
            fav: null,
          });
        // beside the words on a wide screen, under them on a tall one
        const layout = layoutCells(
          items.map((it) => it.share),
          W >= H
            ? { x: (4.55 * CW) / U, y: 0, w: (7.45 * CW) / U, h: H / U }
            : { x: 0, y: (3.3 * CH) / U, w: W / U, h: (4.7 * CH) / U },
        );
        const { cam } = layout,
          k = U * cam.s,
          onStage = (n: { x: number; y: number; r: number }) => ({
            x: (cam.x + n.x * cam.s) * U,
            y: (cam.y + n.y * cam.s) * U,
            r: n.r * k,
          });
        const cells: CellSpec[] = items.map((it, i) => ({
          fill: col(it.c),
          ink: col(light(it.c) ? "ink" : "paper"),
          hatch: it.priv ? (it.c === "ink" ? [P.paper!, 0.22] : [P.ink!, 0.25]) : null,
          label: it.name,
          share: fPct(it.share),
          fav: it.fav,
          ghost: i === 0,
        }));
        const top = items[0]!,
          hero = onStage(layout.nodes[0]!);
        // the top cell's favicon chip and name, where the cell layer draws them on every other cell
        const blocks: Record<string, any> = {
          a: {
            dot: [hero.x / CW, hero.y / CH, (2 * hero.r) / U],
            c: top.c,
            z: 3,
            acc: top.priv
              ? {
                  t: "hatch",
                  c: top.c === "ink" ? "paper" : "ink",
                  o: top.c === "ink" ? 0.22 : 0.25,
                }
              : top.fav && layout.nodes[0]!.r > 70
                ? {
                    t: "fav",
                    name: top.name,
                    uri: top.fav,
                    c: "paper",
                    px: 34 * cam.s,
                    at: [0.5, (hero.r - 41 * k) / (2 * hero.r)],
                  }
                : null,
          },
        };
        const short = top.name.split("/").pop()!,
          fitsHero = (t: string) => t.length * 8.4 * k <= hero.r * 1.65,
          heroName = fitsHero(top.name) ? top.name : fitsHero(short) ? short : null;
        const text: any[] = [
          { id: "n", k: "num", x: 0.8, y: 1.05, count: D.projectCount, fit: 3.5 },
          {
            id: "h",
            k: "h",
            x: 0.8,
            below: "n",
            gap: 6,
            t: fill(C.head, { n: D.projectCount }),
            fit: 3.5,
          },
          {
            k: "p",
            x: 0.8,
            below: "h",
            gap: 40,
            w: 3.4,
            // core folds every folder outside a repository into one "no repository" project
            html: fill(
              top.name === "no repository"
                ? D.projectCount > 1
                  ? C.bodyNoRepo
                  : C.bodyOneNoRepo
                : D.projectCount > 1
                  ? C.body
                  : C.bodyOne,
              {
                top: nm(top.name),
                topShare: fPct(top.share),
              },
            ),
          },
          {
            k: "m",
            cls: "mid stack",
            x: hero.x / CW,
            y: (hero.y + 4 * k) / CH,
            s: 14 * cam.s,
            c: light(top.c) ? "ink" : "paper",
            wait: 260,
            html: `${heroName ? nm(heroName) : ""}<b>${fPct(top.share)}</b>`,
          },
        ];
        const pop = C.pop;
        const hits = items.map((it, i) => ({
          round: onStage(layout.nodes[i]!),
          cell: i,
          html:
            `<div class="pd">${esc(it.name)}</div>` +
            popRow(esc(pop.tokens), `${fTok(it.tokens)} · ${fPct(it.share)}`) +
            (it.sessions != null
              ? popRow(esc(pop.sessions), comma(it.sessions)) +
                popRow(esc(pop.compactions), comma(it.compactions ?? 0))
              : ""),
        }));
        return {
          name: "projects",
          bg: "paper",
          fg: "ink",
          verb: "repack",
          wipeFrom: "e",
          blocks,
          text,
          hits,
          cells: { layout, cells },
        };
      },
    ],
    // 8 — models: the top project's cell becomes the top row; the other rows grow out of the left edge, top to bottom
    [
      "models",
      () => {
        const C = COPY.slides.models;
        // shares from raw tokens: core rounds them, and 99.999% must not read 100%
        const raw = (m: (typeof D.models)[number]) =>
          D.totals.tokens ? m.tokens / D.totals.tokens : m.share;
        const ms = [...D.models].sort((a, b) => b.share - a.share),
          top = ms.slice(0, 5),
          rest = 1 - top.reduce((a, m) => a + raw(m), 0);
        const rows: [string, number, string | null][] = top.map((m) => [
          `${logo(provider(m.model))}${nm(modelName(m.model))}`,
          raw(m),
          provider(m.model),
        ]);
        if (ms.length > top.length)
          rows.push([esc(fill(COPY.more, { n: ms.length - top.length })), rest, null]);
        const kinds = ["ink", "paper", "skill", "pskill", "instr", "h"];
        const blocks: Record<string, any> = {},
          text: any[] = [],
          ids = ["a", "j", "k", "l", "m", "n"],
          y0 = 2.55,
          rh = 0.76,
          maxW = 11.45,
          lp = 38;
        rows.forEach(([name, v, prov], i) => {
          const w = Math.max(0.3, (v / Math.max(...rows.map((r) => r[1]))) * maxW),
            y = y0 + i * rh,
            c = kinds[i]!;
          const acc =
            i === 0 && prov
              ? {
                  t: "logo",
                  name: prov,
                  c: "mcp2",
                  px: lp,
                  at: [1 - ((lp / 2 + 24) * U) / (w * CW), 0.5],
                }
              : null;
          blocks[ids[i]!] = {
            r: [0, y, w, rh],
            c,
            rad: 5,
            from: [0, y, 0, rh],
            delay: i ? 90 + i * 45 : 0,
            z: i ? 2 : 3,
            acc,
          };
          const inside = w > 3;
          text.push({
            k: "m",
            cls: "vc",
            s: 17,
            x: inside ? 0.6 : w + 0.18,
            y: y + rh / 2,
            c: inside ? (c === "paper" ? "ink" : "paper") : "ink",
            html: `${name}<b>${fPct(v)}</b>`,
          });
        });
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 0.75,
            s: 180,
            // a near-total share reads ">99%", like its bar label
            count: Math.min(Math.round(raw(ms[0]!) * 100), raw(ms[0]!) < 1 ? 99 : 100),
            pre: raw(ms[0]!) < 1 && Math.round(raw(ms[0]!) * 100) >= 100 ? ">" : "",
            suf: "%",
          },
          {
            k: "p",
            side: "n",
            gap: 34,
            right: 11.45,
            s: 30,
            html:
              ms.length > 1
                ? fill(C.side, {
                    model: nm(modelName(ms[0]!.model)),
                    second: nm(modelName(ms[1]!.model)),
                    secondShare: fPct(raw(ms[1]!)),
                  })
                : fill(C.sideOne, { model: nm(modelName(ms[0]!.model)) }),
          },
        );
        return {
          name: "models",
          bg: "mcp2",
          fg: "ink",
          verb: "split",
          wipeFrom: "a",
          stagger: 0,
          blocks,
          text,
        };
      },
    ],
    // 8b — tone: the model rows turn red and re-measure, now one per harness by the share of its sessions with a yell
    [
      "tone",
      () => {
        const C = COPY.slides.tone,
          T = D.tone!;
        const hs = Object.entries(T.perHarness)
          .map(([h, c]) => ({ h, rate: c.sessions ? c.sessionsYelled / c.sessions : 0 }))
          .sort((a, b) => b.rate - a.rate)
          .slice(0, 6);
        // bars measure against at least a quarter of all sessions, so a harness you yell at half the time fills the row and 3% stays a sliver
        const ids = ["a", "j", "k", "l", "m", "n"],
          x0 = 6.1,
          maxW = 11.45 - x0,
          y0 = 1.3,
          rh = 0.78,
          top = Math.max(hs[0]!.rate, 0.25),
          rate = T.sessions ? T.sessionsYelled / T.sessions : 0,
          pct = rate * 100;
        const blocks: Record<string, any> = {},
          text: any[] = [];
        hs.forEach(({ h, rate }, i) => {
          // every harness tied for the top rate gets the bright bar
          const lead = fRate(rate) === fRate(hs[0]!.rate),
            w = Math.max(0.15, (rate / top) * maxW),
            y = y0 + i * rh;
          blocks[ids[i]!] = {
            r: [x0, y, w, rh],
            c: lead ? "ink" : "deadbg",
            rad: 5,
            from: [x0, y, 0, rh],
            delay: i * 50,
            z: lead ? 3 : 2,
          };
          const inside = w > 3.2;
          text.push({
            k: "m",
            cls: "vc",
            s: 17,
            x: inside ? x0 + 0.25 : x0 + w + 0.15,
            y: y + rh / 2,
            c: inside ? (lead ? "paper" : "dead") : "paper",
            html: `${logo(h)}${nm(HARNESS[h] || h)}<b>${fRate(rate)}</b>`,
          });
        });
        const best = hs[0]!,
          calm = hs.at(-1)!,
          // rates that print the same count as a tie, so 3 of 30 and 4 of 40 never rank
          tie = hs.length > 1 && fRate(best.rate) === fRate(calm.rate);
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 0.9,
            s: 170,
            // one yell in thousands of chats keeps two decimals rather than reading 0.0%
            count:
              pct < 0.1
                ? pct && Math.max(0.01, Math.round(pct * 100) / 100)
                : pct < 10
                  ? Math.round(pct * 10) / 10
                  : Math.min(Math.round(pct), pct < 100 ? 99 : 100),
            dec: pct < 0.1 ? 2 : pct < 10 ? 1 : 0,
            // a near-total rate reads ">99%", like its bar label
            pre: pct < 100 && Math.round(pct) >= 100 ? ">" : "",
            suf: "%",
            fit: 4.8,
          },
          { id: "h", k: "h", x: 0.8, below: "n", gap: 24, s: 72, t: C.head, fit: 4.8 },
          {
            id: "b",
            k: "p",
            x: 0.8,
            below: "h",
            gap: 36,
            w: 4.8,
            s: 25,
            cls: "list",
            html: [
              // name only the kinds of yelling that happened
              esc(
                fill(
                  T.shouted && T.swore
                    ? C.body
                    : T.shouted
                      ? C.bodyShouted
                      : T.swore
                        ? C.bodySwore
                        : C.bodyPlain,
                  {
                    yelled: comma(T.yelled),
                    prompts: comma(T.prompts),
                    shouted: comma(T.shouted),
                    swore: comma(T.swore),
                  },
                ),
              ),
              // counts next to the rate, so a harness you barely use reads as a few sessions, not a habit
              // rates that print the same get one hedged line, and a printed rate shared with the runner-up names no hardest or easiest
              tie && esc(best.rate ? C.same : C.sameNever),
              !tie &&
                (hs.length === 1 || fRate(best.rate) !== fRate(hs[1]!.rate)) &&
                fill(esc(hs.length > 1 ? C.harness : best.rate ? C.harnessOnly : C.calmNever), {
                  harness: nm(HARNESS[best.h] || best.h),
                  yelled: comma(T.perHarness[best.h]!.sessionsYelled),
                  sessions: comma(T.perHarness[best.h]!.sessions),
                }),
              !tie &&
                hs.length > 1 &&
                fRate(calm.rate) !== fRate(hs.at(-2)!.rate) &&
                fill(esc(calm.rate ? C.calm : C.calmNever), {
                  harness: nm(HARNESS[calm.h] || calm.h),
                  yelled: comma(T.perHarness[calm.h]!.sessionsYelled),
                  sessions: comma(T.perHarness[calm.h]!.sessions),
                }),
              T.thanked > 0 && esc(fill(C.thanks, { thanks: comma(T.thanked) })),
            ]
              .filter(Boolean)
              .map((l) => `<span>${l}</span>`)
              .join(""),
          },
        );
        return {
          name: "tone",
          bg: "dead",
          fg: "paper",
          verb: "split",
          wipeFrom: "a",
          stagger: 0,
          blocks,
          text,
        };
      },
    ],
    // 9 — compactions: two walls close in from the edges and squeeze the model rows into thin slices between them
    [
      "compactions",
      () => {
        const C = COPY.slides.compactions;
        // the model rows (a, j-n) become the first slices; the rest grow out of the gap. The walls are new blocks, so no row has to stretch into one
        const slices = ["a", "j", "k", "l", "m", "n", "b", "c", "e", "f"],
          kinds = [
            "paper",
            "h2",
            "instr2",
            "pskill2",
            "paper",
            "skill2",
            "h2",
            "paper",
            "mcp2",
            "instr2",
          ];
        const L = 5.75,
          R = 7.2;
        const blocks: Record<string, any> = {
          o: {
            r: [0, 0, L, 8],
            c: "mcp",
            rad: 0,
            z: 2,
            from: [0, 0, 0, 8],
            acc: { t: "stripes", c: "ink", o: 0.1 },
          },
          p: {
            r: [R, 0, 12 - R, 8],
            c: "skill",
            rad: 0,
            z: 2,
            from: [12, 0, 0, 8],
            acc: { t: "circle", c: "skill2", s: 1.1, at: [1, 0] },
          },
        };
        const x0 = L + 0.12,
          sw = (R - L - 0.24) / slices.length;
        slices.forEach((id, i) => {
          const r = [x0 + i * sw, 0.9 + (i % 3) * 0.12, sw, 6.2 - (i % 3) * 0.24];
          blocks[id] = {
            r,
            c: kinds[i],
            rad: 3,
            z: 1,
            gap: 4,
            from: [r[0], 4, r[2], 0],
            delay: 30 + i * 12,
          };
        });
        const main = D.totals.sessions.main;
        return {
          // once the walls are halfway in, the dark ground opens as a band from the gap outward and hides behind them; no circle over the orange
          name: "compactions",
          bg: "ink",
          fg: "paper",
          verb: "squeeze",
          stagger: 0,
          wipe: "band",
          wipeX: (L + R) / 2,
          wipeAt: 340,
          wipeDur: 560,
          blocks,
          text: [
            {
              id: "n",
              k: "num",
              x: 0.55,
              y: 1.0,
              s: 170,
              count: D.totals.compactions,
              sep: true,
              fit: L - 0.95,
            },
            {
              id: "h",
              k: "h",
              x: 0.55,
              below: "n",
              gap: 30,
              s: 72,
              t: fill(C.head, { n: D.totals.compactions }),
              fit: L - 0.95,
            },
            // with no main sessions recorded, the count stands alone
            ...(main > 0
              ? [
                  {
                    k: "p",
                    x: 0.55,
                    below: "h",
                    gap: 36,
                    w: L - 1.0,
                    t: fill(D.totals.sessionsCompacted >= main ? C.bodyAll : C.body, {
                      compacted: comma(D.totals.sessionsCompacted),
                      sessions: comma(main),
                    }),
                  },
                ]
              : []),
          ],
        };
      },
    ],
    // 10 — skills, headline harness only: everything shrinks to dots that stack into two piles, used and never used
    [
      "quadrant",
      () => {
        const C = COPY.slides.quadrant,
          hd = HD!;
        const inst = installed;
        // skill uses come from the sheet, which looks back over its own window, not the whole Wrapped
        const [s0, s1] = D.window.report,
          sheetDays = Math.round((Date.parse(s1) - Date.parse(s0)) / 864e5) + 1;
        const used = inst
            .filter((s) => s.uses > 0)
            .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)),
          never = inst
            .filter((s) => s.uses === 0)
            .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
        // both piles share columns and pitch, so their heights compare like bars; columns grow until the taller fits
        const PW = 3.0,
          BASE = 5.6,
          TALL = 4.4,
          tall = Math.max(used.length, never.length);
        let cols = 10;
        while (Math.ceil(tall / cols) * (PW / cols) * (CW / CH) > TALL) cols++;
        const px = PW / cols,
          py = (px * CW) / CH,
          d = (0.55 * px * CW) / U;
        const piles = [
          { list: used, x: 4.9, c: "skill", ids: ["h", "i", "k", "l", "m"] },
          { list: never, x: 8.45, c: "dead", ids: ["b", "c", "e", "f", "g"] },
        ].filter((p) => p.list.length);
        const blocks: Record<string, any> = {},
          parts: any[] = [],
          text: any[] = [],
          hits: any[] = [];
        // square hit targets fill the pitch, even between round dots
        const reach = Math.min(px * CW, py * CH) / 2,
          last = D.window.report[1];
        for (const p of piles) {
          p.list.forEach((s, i) => {
            const x = p.x + ((i % cols) + 0.5) * px,
              y = BASE - (Math.floor(i / cols) + 0.5) * py;
            if (i < p.ids.length) blocks[p.ids[i]!] = { dot: [x, y, d], c: p.c, z: 3, from: "c" };
            else parts.push({ x, y, d, c: p.c });
            hits.push({
              round: { x: x * CW, y: y * CH, r: reach / 0.92 },
              dot: (d * U) / 2,
              html:
                `<div class="pd">${esc(s.name)}</div>` +
                popRow(
                  esc(C.pop.uses),
                  s.uses ? comma(s.uses) : fill(C.pop.none, { days: sheetDays }),
                ) +
                (s.lastUsed ? popRow(esc(C.pop.lastUsed), esc(longDateIn(s.lastUsed, last))) : "") +
                popRow(esc(C.pop.perChat), comma(s.tokens)),
            });
          });
        }
        const x0 = piles[0]!.x,
          x1 = piles.at(-1)!.x + PW;
        text.push({ k: "rule", x: x0, y: BASE, w: x1 - x0, hpx: 2, o: 0.3 });
        const top = (n: number) => BASE - Math.ceil(n / cols) * py - 0.32;
        const rows = (title: string, list: [string, string][]) =>
          `<span class="hd">${esc(title)}</span>` +
          list.map(([n, v]) => `<span><i>${esc(n)}</i><b>${esc(v)}</b></span>`).join("");
        if (used.length) {
          text.push({
            k: "m",
            x: 4.9,
            y: top(used.length),
            c: "skill",
            t: fill(C.used, { n: used.length }),
          });
          text.push({
            k: "m",
            cls: "pile",
            x: 4.9,
            y: 5.78,
            w: PW,
            html: rows(
              C.mostUsed,
              hd.topUsedSkills.filter((s) => s.uses > 0).map((s) => [s.name, comma(s.uses)]),
            ),
          });
        }
        if (never.length) {
          text.push({
            k: "m",
            x: 8.45,
            y: top(never.length),
            c: "dead",
            t: fill(C.never, { n: never.length, days: sheetDays }),
          });
          const heavy = never.filter((s) => s.tokens > 0).slice(0, 5);
          if (heavy.length)
            text.push({
              k: "m",
              cls: "pile",
              x: 8.45,
              y: 5.78,
              w: PW,
              c: "dead",
              html: rows(
                C.heaviest,
                heavy.map((s) => [s.name, fill(C.perChat, { n: comma(s.tokens) })]),
              ),
            });
        }
        const nu = hd.neverUsed,
          all = !never.length;
        const loaded = inst.reduce((a, s) => a + s.tokens, 0);
        text.push(
          {
            id: "n",
            k: "num",
            x: 0.8,
            y: 0.95,
            s: 210,
            count: all ? inst.length : nu.count,
            fit: 3.6,
          },
          {
            id: "h",
            k: "h",
            x: 0.8,
            below: "n",
            gap: 6,
            s: 72,
            t: fill(all ? C.headAll : C.head, { n: all ? inst.length : nu.count }),
            fit: 3.6,
          },
          {
            id: "b",
            k: "p",
            x: 0.8,
            below: "h",
            gap: 36,
            w: 3.6,
            t: fill(all ? C.bodyAll : C.body, {
              harness: HNAME,
              installed: comma(inst.length),
              tokens: comma(all ? loaded : nu.tokensPerChat),
            }),
          },
        );
        return {
          name: "quadrant",
          bg: "paper",
          fg: "ink",
          verb: "dots",
          blocks,
          text,
          parts,
          hits,
        };
      },
    ],
    // 11 — doctor: dots grow back into one window bar
    [
      "doctor",
      () => {
        const C = COPY.slides.doctor,
          back = BACK!;
        const win = back.contextWindow,
          fix = back.tokensPerChat;
        // without a measured start (no sheet read), the bar shows only what the fixes free
        const starts = back.startsWith;
        const kept = starts != null ? starts - fix : 0,
          free = starts != null ? win - starts : 0;
        const span = 10.8,
          x0 = 0.6,
          wOf = (t: number) => (t / win) * span;
        const segs: [string, number, string, any?][] =
          starts != null
            ? [
                ["a", kept, "skill"],
                ["b", fix, "dead", { t: "hatch", c: "dead2", o: 0.9 }],
                ["e", free, "paper"],
              ]
            : [["b", fix, "dead", { t: "hatch", c: "dead2", o: 0.9 }]];
        const blocks: Record<string, any> = {};
        let x = x0;
        const at: Record<string, number> = {};
        for (const [id, t, c, acc] of segs) {
          blocks[id] = {
            r: [x, 2.85, wOf(t), 1.1],
            c,
            rad: 5,
            z: 2,
            acc: acc || null,
            op: c === "paper" ? 0.14 : 1,
          };
          at[id] = x;
          x += wOf(t);
        }
        const text: any[] = [
          { id: "n", k: "num", x: 0.6, y: 0.8, s: 200, count: fix / 1e3, dec: 1, suf: "k" },
          { k: "p", side: "n", gap: 34, right: 11.4, s: 30, t: fill(C.side, { harness: HNAME }) },
        ];
        if (starts != null)
          text.push({ k: "m", x: x0, y: 4.07, t: fill(C.starts, { n: fK(starts) }), o: 0.7 });
        // above the bar, where it cannot meet the labels under it however thin the red segment is
        text.push({ k: "m", x: at.b, y: 2.5, c: "dead2", t: fill(C.fixes, { n: fK(fix) }) });
        if (starts != null)
          text.push({
            k: "m",
            x: x0 + span,
            y: 4.07,
            a: "r",
            t: fill(C.free, { n: fK(free) }),
            o: 0.7,
          });
        text.push(
          {
            id: "b",
            k: "p",
            x: 0.6,
            y: 4.8,
            w: 7.3,
            s: 28,
            t: fill(C.body, {
              days: N,
              tokens: shortK(back.perRequestTokens),
              usd: fUsd(back.perRequestUsd),
            }),
          },
          // what the cut is made of, the same rows the button copies
          {
            id: "r",
            k: "m",
            x: 0.6,
            below: "b",
            gap: 22,
            w: 9,
            o: 0.8,
            html: fixRows()
              .filter((r) => (r.saves ?? 0) > 0)
              .slice(0, 2)
              .map(
                (r) =>
                  `<span>${esc(r.title)}${r.saves ? esc(fill(C.saves, { n: shortK(r.saves) })) : ""}</span>`,
              )
              .join("<br>"),
          },
          { id: "s", k: "btn", x: 0.6, below: "r", gap: 32, solid: true, t: C.share, act: "share" },
          { id: "f", k: "btn", after: "s", gap: 14, t: C.fix, act: "fix" },
        );
        return {
          name: "doctor",
          bg: "ink",
          fg: "paper",
          verb: "repack",
          wipeFrom: "b",
          blocks,
          text,
        };
      },
    ],
  ];
  const slides = ALL.filter(([name]) => has[name] ?? true).map(([, make]) => make);

  /* ---------- DOM ---------- */
  const $ = (s: string) => storyEl.querySelector<HTMLElement>(s)!;
  const div = (cls: string, parent?: Element) => {
    const d = doc.createElement("div");
    if (cls) d.className = cls;
    if (parent) parent.append(d);
    return d;
  };
  const bgEl = $("#bg"),
    blocksEl = $("#blocks"),
    partsEl = $("#parts"),
    textEl = $("#text"),
    worldEl = $("#world"),
    chromeEl = $("#chrome");
  const pool: Record<string, any> = {};
  measure();
  for (const id of IDS) {
    const el = div("blk", blocksEl);
    el.dataset.id = id;
    const fills = div("fills", el),
      accs = div("accs", el);
    const L = { x: W / 2 - 50, y: H / 2 - 50, w: 100, h: 100 };
    pool[id] = {
      id,
      el,
      fillsEl: fills,
      accsEl: accs,
      accs: [],
      L,
      tr: null,
      hidden: true,
      color: null,
      rest: { x: W / 2, y: H / 2, w: 0, h: 0, r: 0, op: 0 },
    };
    applyStatic(pool[id]);
  }

  /* ---------- block geometry ---------- */
  function sxy(V: any, L: any) {
    return [Math.max(V.w / L.w, 1e-3), Math.max(V.h / L.h, 1e-3)] as const;
  }
  function tf(V: any, L: any) {
    const [sx, sy] = sxy(V, L);
    return `translate(${(V.x - L.x).toFixed(2)}px,${(V.y - L.y).toFixed(2)}px) scale(${sx.toFixed(5)},${sy.toFixed(5)})`;
  }
  function clip(V: any, L: any) {
    const [sx, sy] = sxy(V, L);
    const r = Math.max(0, V.r);
    return `inset(0px round ${(r / sx).toFixed(2)}px / ${(r / sy).toFixed(2)}px)`;
  }
  function setLayout(el: HTMLElement, L: any) {
    el.style.left = L.x + "px";
    el.style.top = L.y + "px";
    el.style.width = L.w + "px";
    el.style.height = L.h + "px";
  }
  function applyStatic(B: any) {
    setLayout(B.el, B.L);
    const V = B.rest;
    B.el.style.transform = tf(V, B.L);
    B.el.style.clipPath = clip(V, B.L);
    B.el.style.opacity = V.op;
  }
  function lerpV(a: any, b: any, e: number) {
    return {
      x: lerp(a.x, b.x, e),
      y: lerp(a.y, b.y, e),
      w: lerp(a.w, b.w, e),
      h: lerp(a.h, b.h, e),
      r: lerp(a.r, b.r, e),
      op: lerp(a.op, b.op, e),
    };
  }
  function progressOf(tr: any) {
    if (!tr || !tr.anim) return 1;
    const a = tr.anim;
    if (a.playState === "finished" || a.playState === "idle") return 1;
    return clamp(((a.currentTime || 0) - tr.delay) / tr.dur, 0, 1);
  }
  function sampleBlock(tr: any, p: number) {
    const e = tr.ez(p);
    const V = lerpV(tr.V0, tr.VT, e);
    if (tr.lead) {
      // the pair's hero finds its row in the first 70% of the move on the way out, in the last 70% on the way back
      const ey = EZ_Y(clamp(tr.lead > 0 ? p / 0.7 : (p - 0.3) / 0.7, 0, 1));
      V.y = lerp(tr.V0.y, tr.VT.y, ey);
      V.h = lerp(tr.V0.h, tr.VT.h, ey);
    }
    if (tr.exit) V.op = lerp(tr.V0.op, 0, clamp(e / 0.7, 0, 1)); // gone well before it reaches zero size
    if (tr.arc) {
      const dx = tr.VT.x + tr.VT.w / 2 - (tr.V0.x + tr.V0.w / 2),
        dy = tr.VT.y + tr.VT.h / 2 - (tr.V0.y + tr.V0.h / 2),
        d = Math.hypot(dx, dy) || 1;
      const k = Math.sin(Math.PI * e) * d * 0.16 * tr.arc;
      V.x += (-dy / d) * k;
      V.y += (dx / d) * k;
    }
    return V;
  }
  function visualNow(B: any) {
    if (!B.tr) return { ...B.rest };
    const p = progressOf(B.tr);
    return p >= 1 ? { ...B.rest } : sampleBlock(B.tr, p);
  }
  const isMoving = (B: any) => B.tr && progressOf(B.tr) < 1;

  /* ---------- fills: colour changes wipe across the block ---------- */
  function setFillInstant(B: any, c: string) {
    B.fillsEl.replaceChildren();
    const f = div("fill", B.fillsEl);
    f.style.background = col(c);
    B.color = c;
  }
  function wipeFill(B: any, c: string, delay: number, dur: number, fade = false) {
    const f = div("fill", B.fillsEl);
    f.style.background = col(c);
    B.color = c;
    const a = f.animate(
      fade
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ clipPath: "inset(0px 100% 0px 0px)" }, { clipPath: "inset(0px 0% 0px 0px)" }],
      { duration: dur, delay, easing: fade ? T_SET : CSS_EZ, fill: "backwards" },
    );
    a.onfinish = () => {
      while (f.previousSibling) f.previousSibling.remove();
    };
  }

  /* ---------- accents: never scale with the block (counter-scaled) ---------- */
  const COVER: Record<string, number> = { stripes: 1, hatch: 1 };
  const accKey = (s: any) => (s ? s.t + ":" + s.c + ":" + (s.name || "") : "");
  const anchorOf = (s: any) => s.at || [0.5, 0.5];
  function accSize(s: any, L: any) {
    return COVER[s.t] ? Math.hypot(W, H) * 1.02 : s.px ? s.px * U : s.s * Math.min(L.w, L.h);
  }
  function styleShape(shape: HTMLElement, s: any, a: number) {
    const c = col(s.c);
    shape.className = "shape " + s.t;
    shape.style.opacity = String(s.o ?? 1);
    if (s.t === "circle") shape.style.background = c;
    else if (s.t === "fav") {
      if (shape.dataset.fav !== s.name) {
        shape.style.backgroundImage = `url("${s.uri}")`;
        shape.dataset.fav = s.name;
      }
    } else if (s.t === "logo") {
      shape.style.background = "none";
      shape.style.color = c;
      if (shape.dataset.logo !== s.name) {
        shape.innerHTML = ICON[s.name] || "";
        shape.dataset.logo = s.name;
      }
    } else if (s.t === "ring") {
      shape.style.borderColor = c;
      shape.style.borderWidth = Math.max(2, a * 0.13) + "px";
    } else if (s.t === "stripes")
      shape.style.background = `repeating-linear-gradient(135deg, ${c} 0 ${11 * U}px, transparent ${11 * U}px ${26 * U}px)`;
    else if (s.t === "hatch")
      shape.style.background = `repeating-linear-gradient(135deg, ${c} 0 ${2.5 * U}px, transparent ${2.5 * U}px ${9 * U}px)`;
  }
  function placeAcc(A: any, L: any, f: number[]) {
    const s = A.size;
    A.el.style.width = A.el.style.height = s + "px";
    A.el.style.left = f[0]! * L.w - s / 2 + "px";
    A.el.style.top = f[1]! * L.h - s / 2 + "px";
  }
  function accNow(A: any) {
    const tr = A.tr;
    if (!tr) return { k: A.k, f: A.f, op: A.op };
    const p = progressOf(tr);
    const e = tr.squash ? clamp(tr.ez(p) / 0.55, 0, 1) : tr.ez(p);
    return {
      k: lerp(tr.k0, tr.kT, e),
      f: [lerp(tr.f0[0], tr.fT[0], e), lerp(tr.f0[1], tr.fT[1], e)],
      op: lerp(tr.op0, tr.opT, e),
    };
  }
  function accTf(k: number, f: number[], fT: number[], L: any, V: any) {
    const [sx, sy] = sxy(V, L);
    const cx = Math.max(sx, 0.04),
      cy = Math.max(sy, 0.04);
    return `translate(${((f[0]! - fT[0]!) * L.w).toFixed(2)}px,${((f[1]! - fT[1]!) * L.h).toFixed(2)}px) scale(${(k / cx).toFixed(5)},${(k / cy).toFixed(5)})`;
  }

  /* ---------- the move ---------- */
  function fromRect(T: any, how: any, V0s: Record<string, any>) {
    const L = T.L;
    if (how && typeof how === "string" && pool[how])
      return { ...V0s[how], op: 1, r: Math.min(T.V.r, V0s[how].r + 1) };
    if (Array.isArray(how)) {
      const g = gridRect(how, 7 * U);
      return { ...g, r: T.V.r, op: 1 };
    }
    if (how === "bottom") return { x: L.x, y: L.y + L.h, w: L.w, h: 0, r: T.V.r, op: 1 };
    return { x: L.x + L.w / 2, y: L.y + L.h / 2, w: 0, h: 0, r: 0, op: 1 };
  }

  function moveBlock(B: any, T: any, o: any, V0s: Record<string, any>) {
    const V0raw = V0s[B.id];
    const accStates = B.accs.map((A: any) => ({ A, s: accNow(A) }));
    const blockAnim = B.tr && B.tr.anim;
    if (blockAnim) blockAnim.cancel();
    for (const A of B.accs) {
      if (A.tr && A.tr.anim) A.tr.anim.cancel();
      A.tr = null;
    }

    const wasHidden = B.hidden && (V0raw.w < 2 || V0raw.h < 2 || V0raw.op < 0.03);
    const L = T.hidden ? B.L : T.L;
    let V0 = V0raw;
    if (wasHidden && !T.hidden) {
      V0 = fromRect(T, T.from, V0s);
      if (T.from && typeof T.from === "string" && pool[T.from])
        setFillInstant(B, pool[T.from].color || T.color);
      else setFillInstant(B, T.color);
    }
    // a leaving block shrinks toward its centre, drops behind everything and fades early
    const VT = T.hidden
      ? { x: V0.x + V0.w * 0.5, y: V0.y + V0.h * 0.5, w: V0.w * 0.0, h: V0.h * 0.0, r: 0, op: 0 }
      : T.V;
    B.L = L;
    setLayout(B.el, L);
    B.el.style.zIndex = T.hidden ? 0 : (T.z ?? 1);

    if (!T.hidden && B.color !== T.color) {
      if (o.lead) wipeFill(B, T.color, o.delay + (o.lead > 0 ? 0 : o.dur * 0.4), o.dur * 0.6, true);
      else wipeFill(B, T.color, o.delay + o.dur * 0.18, o.dur * 0.7);
    }

    const tr: any = {
      V0,
      VT,
      delay: o.delay,
      dur: o.dur,
      ez: o.ez,
      arc: o.arc || 0,
      lead: o.lead || 0,
      exit: !!T.hidden,
    };
    const kf: Keyframe[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const p = i / SAMPLES,
        V = sampleBlock(tr, p);
      kf.push({ offset: p, transform: tf(V, L), clipPath: clip(V, L), opacity: V.op });
    }
    tr.anim = B.el.animate(kf, {
      duration: o.dur,
      delay: o.delay,
      easing: "linear",
      fill: "backwards",
    });
    B.tr = tr;
    B.rest = VT;
    B.hidden = !!T.hidden;
    B.el.style.transform = tf(VT, L);
    B.el.style.clipPath = clip(VT, L);
    B.el.style.opacity = VT.op;

    const next = T.hidden ? null : T.acc;
    let matched = null;
    const keep: any[] = [];
    for (const { A, s } of accStates) {
      if (next && !matched && !A.leaving && A.key === accKey(next)) {
        matched = A;
        A.spec = next;
        const fT = anchorOf(next),
          size = accSize(next, L),
          k0 = (s.k * A.size) / size;
        A.size = size;
        placeAcc(A, L, fT);
        styleShape(A.shape, next, size);
        A.tr = { k0, kT: 1, f0: s.f, fT, op0: s.op, opT: 1, ez: o.ez, delay: o.delay, dur: o.dur };
        A.k = 1;
        A.f = fT;
        A.op = 1;
        if (A.revealPending) reveal(A, o.delay + o.dur * 0.6);
      } else {
        A.leaving = true;
        const cover = COVER[A.spec.t];
        placeAcc(A, L, s.f);
        A.tr = {
          k0: s.k,
          kT: cover ? s.k : 0,
          f0: s.f,
          fT: s.f,
          op0: s.op,
          opT: cover ? 0 : s.op,
          ez: o.ez,
          delay: o.delay,
          dur: o.dur,
          squash: true,
        };
        A.k = A.tr.kT;
        A.f = s.f;
        A.op = A.tr.opT;
      }
      keep.push(A);
    }
    if (next && !matched) {
      const el = div("acc", B.accsEl),
        shape = div("shape", el),
        size = accSize(next, L),
        fT = anchorOf(next);
      const A = { el, shape, spec: next, key: accKey(next), size, k: 1, f: fT, op: 1, tr: null };
      placeAcc(A, L, fT);
      styleShape(shape, next, size);
      keep.push(A);
      reveal(A, o.delay + o.dur * 0.6);
    }
    B.accs = keep;
    for (const A of B.accs) {
      if (!A.tr) {
        A.el.style.transform = accTf(1, A.f, A.f, L, VT);
        continue;
      }
      const ak: Keyframe[] = [];
      for (let i = 0; i <= SAMPLES; i++) {
        const p = i / SAMPLES,
          V = sampleBlock(tr, p),
          e = A.tr.squash ? clamp(A.tr.ez(p) / 0.55, 0, 1) : A.tr.ez(p);
        const k = lerp(A.tr.k0, A.tr.kT, e),
          f = [lerp(A.tr.f0[0], A.tr.fT[0], e), lerp(A.tr.f0[1], A.tr.fT[1], e)];
        ak.push({
          offset: p,
          transform: accTf(k, f, A.tr.fT, L, V),
          opacity: lerp(A.tr.op0, A.tr.opT, e),
        });
      }
      A.tr.anim = A.el.animate(ak, {
        duration: o.dur,
        delay: o.delay,
        easing: "linear",
        fill: "backwards",
      });
      A.el.style.transform = accTf(A.tr.kT, A.tr.fT, A.tr.fT, L, VT);
      A.el.style.opacity = A.tr.opT;
      if (A.leaving) {
        const dead = A;
        A.tr.anim.onfinish = () => {
          dead.el.remove();
          B.accs = B.accs.filter((x: any) => x !== dead);
        };
      }
    }
  }

  function reveal(A: any, delay: number) {
    if (A.reveal) A.reveal.cancel();
    A.revealPending = true;
    A.reveal = A.shape.animate(
      [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(72% at 50% 50%)" }],
      { duration: 520, delay, easing: T_SET, fill: "backwards" },
    );
    A.reveal.onfinish = () => {
      A.revealPending = false;
    };
    later(() => {
      A.revealPending = false;
    }, delay);
  }

  /* ---------- particles: the many small dots of the quadrant ---------- */
  let parts: { el: HTMLElement; x: number; y: number }[] = [];
  function randomPointIn(rects: any[], r: () => number) {
    if (!rects.length) return [W / 2, H / 2];
    const v = rects[Math.floor(r() * rects.length)];
    return [v.x + v.w * (0.15 + 0.7 * r()), v.y + v.h * (0.15 + 0.7 * r())];
  }
  function enterParts(list: any[], V0s: Record<string, any>, instant: boolean) {
    const srcs = Object.values(V0s).filter(
      (v) => v.w > 2 && v.h > 2 && v.op > 0.2 && !(v.w >= W - 2 && v.h >= H - 2),
    );
    const r = rnd(7);
    list.forEach((p) => {
      const el = div("pt", partsEl),
        d = p.d * U,
        x = p.x * CW,
        y = p.y * CH;
      el.style.width = el.style.height = d + "px";
      el.style.left = x - d / 2 + "px";
      el.style.top = y - d / 2 + "px";
      el.style.background = col(p.c);
      parts.push({ el, x, y });
      if (instant) return;
      const [sx, sy] = randomPointIn(srcs, r),
        delay = 140 + (x / W) * 320 + r() * 140;
      el.animate(
        [
          {
            transform: `translate(${(sx! - x).toFixed(1)}px,${(sy! - y).toFixed(1)}px) scale(.5)`,
            opacity: 0,
          },
          { offset: 0.2, opacity: 1 },
          { transform: "translate(0px,0px) scale(1)", opacity: 1 },
        ],
        { duration: 720, delay, easing: CSS_EZ, fill: "backwards" },
      );
    });
  }
  function exitParts(T: Record<string, any>, instant: boolean) {
    const old = parts;
    parts = [];
    if (!old.length) return;
    if (instant) {
      old.forEach((p) => p.el.remove());
      return;
    }
    const dst = Object.values(T)
      .filter((t) => !t.hidden && t.L.w > 2)
      .map((t) => t.L);
    const r = rnd(11);
    for (const p of old) {
      const cs = getComputedStyle(p.el),
        from = cs.transform === "none" ? "translate(0px,0px) scale(1)" : cs.transform,
        op = cs.opacity;
      p.el.getAnimations().forEach((a) => a.cancel());
      const [tx, ty] = randomPointIn(dst, r);
      const a = p.el.animate(
        [
          { transform: from, opacity: op },
          {
            transform: `translate(${(tx! - p.x).toFixed(1)}px,${(ty! - p.y).toFixed(1)}px) scale(.4)`,
            opacity: 0,
          },
        ],
        { duration: 520, delay: r() * 120, easing: CSS_EZ, fill: "forwards" },
      );
      a.onfinish = () => p.el.remove();
    }
  }

  /* ---------- background ---------- */
  let bgColor: string | null = null;
  function setBgInstant(c: string) {
    bgEl.replaceChildren();
    const d = div("", bgEl);
    d.style.background = col(c);
    bgColor = c;
    doc.body.style.background = col(c);
  }
  function wipeBg(c: string, cx: number, cy: number, delay: number, dur: number, shape?: string) {
    if (c === bgColor) return;
    const d = div("", bgEl);
    d.style.background = col(c);
    bgColor = c;
    const R = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) + 4;
    const kf =
      shape === "band"
        ? [
            { clipPath: `inset(0px ${(W - cx).toFixed(1)}px 0px ${cx.toFixed(1)}px)` },
            { clipPath: "inset(0px 0px 0px 0px)" },
          ]
        : [
            { clipPath: `circle(0px at ${cx}px ${cy}px)` },
            { clipPath: `circle(${R}px at ${cx}px ${cy}px)` },
          ];
    const a = d.animate(kf, { duration: dur, delay, easing: CSS_EZ, fill: "backwards" });
    a.onfinish = () => {
      while (d.previousSibling) d.previousSibling.remove();
      doc.body.style.background = col(c);
    };
  }

  /* ---------- the projects' cells: an SVG layer under the blocks, cell 0 a ghost under hero block "a" ---------- */
  const cellsEl = $("#cells");
  let cells: Cells | null = null;
  function showCells(C: { layout: any; cells: CellSpec[] }, start: "grown" | "empty" | "flooded") {
    dropCells();
    cells = mountCells(cellsEl, { ...C, unit: U, stage: { w: W, h: H }, start });
    return cells;
  }
  function dropCells() {
    cells?.destroy();
    cells = null;
  }
  function leaveCells() {
    if (!cells) return;
    const c = cells;
    cells = null;
    c.svg.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 320,
      easing: T_OUT,
      fill: "forwards",
    });
    window.setTimeout(() => c.destroy(), 380);
  }
  // the cells come up from the hero outwards while it lands
  function growCells(C: any, delay = 260) {
    const c = showCells(C, "empty"),
      d = c.distances(0);
    for (let i = 0; i < c.count; i++) later(() => c.size(i, true), delay + d[i]! * 160);
  }
  // 7 → 8: the membrane turns orange and swells into slide 8's background while the other cells sink into it
  function floodCells(S: any) {
    const c = cells!,
      d = c.distances(0);
    c.tint(true);
    c.swell(true, PAIR + 50, () => {
      if (cells !== c) return;
      setBgInstant(S.bg);
      dropCells();
    });
    for (let i = 1; i < c.count; i++) later(() => c.size(i, false), d[i]! * PAIR * 0.35);
  }
  // 8 → 7: the orange drains back into the membrane and the cells come back up, the far ones last
  function drainCells(S: any) {
    const c = cells || showCells(S.cells, "flooded"),
      d = c.distances(0);
    setBgInstant(S.bg);
    c.swell(false, PAIR);
    later(() => c.tint(false), PAIR * 0.55);
    c.size(0, true); // already whole, unless the cells were still growing when the flood began
    for (let i = 1; i < c.count; i++)
      later(() => c.size(i, true), PAIR * 0.25 + (1 - d[i]!) * PAIR * 0.4);
  }

  /* ---------- text: never travels, only wipes ---------- */
  const OPEN = "inset(-25% -8% -35% -8%)",
    SHUT_R = "inset(-25% -8% -35% 108%)",
    SHUT_L = "inset(-25% 108% -35% -8%)",
    SHUT_B = "inset(135% -8% -35% -8%)";
  function fmtNum(v: number, it: any) {
    let s = v.toFixed(it.dec || 0);
    if (it.sep) s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (it.pre || "") + s + (it.suf || "");
  }
  function makeText(it: any, S: any) {
    const el = doc.createElement(it.k === "btn" ? "button" : "div");
    el.className = "t " + it.k + (it.cls ? " " + it.cls : "");
    textEl.append(el);
    if (it.id) el.dataset.tid = it.id;
    if (it.x != null) el.style.left = (it.x / 12) * 100 + "%";
    if (it.a === "r") {
      el.style.right = ((12 - it.x) / 12) * 100 + "%";
      el.style.left = "auto";
      el.style.textAlign = "right";
    }
    if (it.y != null) el.style.top = (it.y / 8) * 100 + "%";
    if (it.w != null && it.k !== "rule") el.style.width = (it.w / 12) * 100 + "%";
    if (it.s) el.style.fontSize = `calc(var(--u)*${it.s})`;
    el.style.color = col(it.c || S.fg);
    if (it.chip) el.style.setProperty("--chip", col(it.chip));
    if (it.o != null) el.style.opacity = it.o;
    if (it.k === "line") {
      const dx = (it.x2 - it.x) * CW,
        dy = (it.y2 - it.y) * CH,
        t = 1.5 * U;
      el.classList.add("rule");
      el.style.width = Math.hypot(dx, dy) + "px";
      el.style.height = t + "px";
      el.style.marginTop = -t / 2 + "px";
      el.style.transformOrigin = "0 50%";
      el.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    } else if (it.k === "rule") {
      el.style.width = it.wpx ? it.wpx * U + "px" : (it.w / 12) * 100 + "%";
      el.style.height = it.hpx ? it.hpx * U + "px" : (it.h / 8) * 100 + "%";
    } else if (it.k === "btn") {
      (el as HTMLButtonElement).type = "button";
      const s = doc.createElement("span");
      s.textContent = it.t;
      el.append(s);
      if (it.solid) {
        el.classList.add("solid");
        el.style.setProperty("--btn-on", col(S.bg));
      }
      el.addEventListener("pointerdown", (e) => e.stopPropagation());
      el.addEventListener("pointerup", (e) => e.stopPropagation());
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        ACTIONS[it.act]?.(el);
      });
    } else if (it.html) el.innerHTML = it.html;
    else if (it.count != null) {
      el.textContent = fmtNum(it.count, it);
      el.dataset.final = el.textContent;
      el.style.width =
        el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).fontSize) + 0.04 + "em";
    } else el.textContent = it.t;
    return el;
  }
  // the last line's baseline, in viewport px: an empty inline-block sits on it
  function baselineOf(el: HTMLElement) {
    const m = doc.createElement("span");
    m.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
    el.append(m);
    const y = m.getBoundingClientRect().bottom;
    m.remove();
    return y;
  }
  /* place text relative to other text, so longer copy pushes its neighbours instead of running into them */
  function layoutText(items: any[], els: HTMLElement[]) {
    const byId: Record<string, HTMLElement> = {};
    items.forEach((it, i) => {
      if (it.id) byId[it.id] = els[i]!;
    });
    items.forEach((it, i) => {
      const el = els[i]!;
      if (it.fit) {
        const max = it.fit * CW,
          w = el.getBoundingClientRect().width;
        if (w > max)
          el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) * max) / w + "px";
      }
      const ref = (id: string) => byId[id]!.getBoundingClientRect();
      if (it.below) {
        const r = ref(it.below);
        el.style.top = Math.max(it.y != null ? it.y * CH : 0, r.bottom + (it.gap ?? 0) * U) + "px";
      }
      if (it.top) el.style.top = ref(it.top).top + (it.dy ?? 0) * U + "px";
      if (it.alignX) el.style.left = ref(it.alignX).left + "px";
      if (it.baseOn)
        // a list's lines are block spans: the marker goes in the last one, not on a new line after it
        el.style.top =
          el.offsetTop +
          baselineOf(byId[it.baseOn]!) -
          baselineOf((el.lastElementChild as HTMLElement) || el) +
          "px";
      if (it.after) {
        const r = ref(it.after);
        el.style.left = r.right + (it.gap ?? 0) * U + "px";
        el.style.top = r.top + (it.dy ?? 0) * U + "px";
      }
      if (it.side) {
        const r = ref(it.side),
          left = r.right + (it.gap ?? 0) * U;
        el.dataset.side = it.side;
        byId[it.side]!.dataset.sideRef = it.side;
        el.style.left = left + "px";
        el.style.width = Math.max(0, it.right * CW - left) + "px";
        el.style.top = r.top + "px";
        el.style.top = r.top + baselineOf(byId[it.side]!) - baselineOf(el) + "px";
      }
    });
  }
  /* ---------- day popover: hover or focus a busiest-day column ---------- */
  const hitsEl = $("#hits"),
    popEl = $("#pop");
  const fTok = (n: number) =>
    n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : comma(n);
  let popFor: HTMLElement | null = null;
  const popRow = (k: string, v: string, mix?: boolean) =>
    `<div class="prow${mix ? " mix" : ""}"><span>${k}</span><span>${v}</span></div>`;
  function popHtml(d: any) {
    const C = COPY.slides.busiest.pop,
      row = popRow;
    const h =
      `<div class="pd">${esc(fill(C.date, { weekday: weekday(d.day), date: longDate(d.day) }))}</div>` +
      row(esc(C.tokens), fTok(d.tokens)) +
      row(esc(C.sessions), comma(d.sessions)) +
      row(esc(C.subagents), comma(d.subagentSessions)) +
      row(esc(C.requests), comma(d.requests));
    // the day's top agents and models, from the report's per-day usage; a group with one entry says nothing new and is left out
    const mix = D.dayMix && D.dayMix[d.day],
      total = d.tokens || 1,
      groups: string[] = [];
    if (mix)
      for (const [list, name, icon] of [
        [mix.h, (k: string) => HARNESS[k] || k, (k: string) => HARNESS_ICON[k]],
        [mix.m, modelName, provider],
      ] as const) {
        const top = (list || []).filter(([, t]) => t / total >= 0.01).slice(0, 2);
        if (top.length && top[0]![1] / total < 0.995)
          groups.push(
            top
              .map(([k, t]) => row(`${logo(icon(k))}${nm(name(k))}`, fPct(t / total), true))
              .join(""),
          );
      }
    return h + groups.map((g) => '<div class="ps"></div>' + g).join("");
  }
  function showPop(el: HTMLElement, html: string) {
    popFor?.classList.remove("on");
    popFor = el;
    el.classList.add("on");
    popEl.innerHTML = html;
    cells?.highlight(el.dataset.cell ? +el.dataset.cell : null);
    popEl.setAttribute("aria-hidden", "false");
    const r = el.dataset,
      pw = popEl.offsetWidth,
      ph = popEl.offsetHeight,
      m = 12 * U;
    // above the bar while that stays inside the chart; beside it on tall bars, so it never covers the headline
    const chartTop = Math.min(
      ...[...hitsEl.children].map((c) => +(c as HTMLElement).dataset.top! || Infinity),
    );
    let x = clamp(+r.cx! - pw / 2, m, W - pw - m),
      y = +r.top! - ph - 12 * U;
    // a skill dot's pile has open space above it, and the lists beside it would be covered
    const overDot = el.classList.contains("dot") && y >= m;
    if (y < chartTop && !overDot) {
      const cx = +r.cx!,
        hw = +(r.hw || 0),
        side = 16 * U + hw,
        beside = clamp(+r.top!, chartTop, H - ph - m);
      if (cx + side + pw <= W - m) [x, y] = [cx + side, beside];
      else if (cx - side - pw >= m) [x, y] = [cx - side - pw, beside];
      else {
        // no room on either side, as on a phone: centred under the target, or above it when it sits low
        const below = +r.top! + 2 * hw + 12 * U;
        y = below + ph <= H - m ? below : Math.max(m, +r.top! - ph - 12 * U);
      }
    }
    popEl.getAnimations().forEach((a) => a.cancel());
    popEl.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    popEl.style.opacity = "1";
    if (!RM.matches)
      popEl.animate(
        [
          { opacity: 0, transform: `translate(${x.toFixed(1)}px,${(y + 6 * U).toFixed(1)}px)` },
          { opacity: 1, transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)` },
        ],
        { duration: 160, easing: T_SET },
      );
  }
  function hidePop(el?: HTMLElement) {
    if (el && el !== popFor) return;
    popFor?.classList.remove("on");
    popFor = null;
    cells?.highlight(null);
    popEl.setAttribute("aria-hidden", "true");
    popEl.getAnimations().forEach((a) => a.cancel());
    popEl.style.opacity = "0";
  }
  // a popover opens only on a pointer that really moved after the slide settled, never on one resting where a bar lands
  let settleAt = 0,
    lastPt: { x: number; y: number } | null = null,
    realMove = false;
  listen(
    window,
    "pointermove",
    (e: PointerEvent) => {
      realMove =
        !!lastPt &&
        (e.clientX !== lastPt.x || e.clientY !== lastPt.y) &&
        performance.now() >= settleAt;
      lastPt = { x: e.clientX, y: e.clientY };
    },
    true,
  );
  const hitHtml = new WeakMap<HTMLElement, string>();
  // one line per popover row, its cells joined by spaces
  function plainText(html: string) {
    const t = doc.createElement("template");
    t.innerHTML = html;
    return [...t.content.children]
      .filter((r) => !r.classList.contains("ps"))
      .map((r) =>
        r.children.length ? [...r.children].map((c) => c.textContent).join(" ") : r.textContent,
      )
      .join(", ");
  }
  // a hit is a busiest-day column (`r`, a grid rect), or a stage circle (`round`): a project cell or a skill dot (`dot`)
  function enterHits(S: any) {
    for (const h of S.hits || []) {
      const el = div("hit", hitsEl);
      let html: string;
      if (h.round) {
        const { x, y } = h.round,
          r = h.round.r * 0.92;
        el.classList.add(h.dot ? "dot" : "round");
        el.style.left = x - r + "px";
        el.style.top = y - r + "px";
        el.style.width = el.style.height = 2 * r + "px";
        el.dataset.cx = String(x);
        el.dataset.hw = String(r);
        el.dataset.top = String(y - r);
        if (h.cell != null) el.dataset.cell = String(h.cell);
        // a skill dot has no cell to light, so its ring hugs the dot, a little outside it
        if (h.dot) el.style.setProperty("--di", r - h.dot - 3 * U + "px");
        html = h.html;
      } else {
        const bar = gridRect(h.r, h.gap * U),
          minH = h.minH * U,
          d = h.day;
        const hh = Math.max(bar.h, minH),
          top = bar.y + bar.h - hh;
        el.style.left = bar.x + "px";
        el.style.top = top + "px";
        el.style.width = bar.w + "px";
        el.style.height = hh + "px";
        el.dataset.cx = String(bar.x + bar.w / 2);
        el.dataset.top = String(bar.y);
        el.dataset.day = d.day;
        el.dataset.bar = h.id;
        el.style.setProperty("--bt", bar.y - top - 3 * U + "px"); // the focus ring hugs the bar, even where the target is taller
        html = popHtml(d);
      }
      el.tabIndex = 0;
      el.setAttribute("aria-label", plainText(html));
      hitHtml.set(el, html);
      el.setAttribute("aria-describedby", "pop");
      el.addEventListener("pointermove", () => {
        if (realMove && popFor !== el) showPop(el, html);
      });
      // a finger lifting off also leaves; touch closes the popover by tapping elsewhere
      el.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && hidePop(el));
      el.addEventListener("focus", () => showPop(el, html));
      el.addEventListener("blur", () => hidePop(el));
    }
  }
  function exitHits() {
    hidePop();
    hitsEl.replaceChildren();
  }

  let liveText: HTMLElement[] = [];
  function exitText(immediate: boolean, delay = 0) {
    exitHits();
    for (const el of liveText) {
      if (immediate) {
        el.remove();
        continue;
      }
      const from = getComputedStyle(el).clipPath;
      el.getAnimations().forEach((a) => a.cancel());
      el.setAttribute("aria-hidden", "true");
      el.classList.add("leaving");
      if (el.dataset.shown !== "1" || !from || from === "none") {
        el.remove();
        continue;
      }
      const a = el.animate([{ clipPath: from }, { clipPath: SHUT_R }], {
        duration: 220,
        delay,
        easing: T_OUT,
        fill: "forwards",
      });
      a.onfinish = () => el.remove();
    }
    liveText = [];
  }
  function countUp(el: HTMLElement, it: any, delay: number, g: number) {
    const dur = 1100,
      ez = bezier(0.16, 1, 0.3, 1);
    el.textContent = fmtNum(0, it);
    setTimeout(() => {
      if (g !== gen) return;
      const t0 = performance.now();
      const tick = (now: number) => {
        if (g !== gen) return;
        const p = clamp((now - t0) / dur, 0, 1);
        el.textContent = p >= 1 ? fmtNum(it.count, it) : fmtNum(it.count * ez(p), it);
        if (p < 1) requestAnimationFrame(tick);
        else el.dataset.counted = "1";
      };
      requestAnimationFrame(tick);
    }, delay);
  }
  function enterText(S: any, at: number, instant: boolean) {
    const items: any[] = S.text || [];
    const els = items.map((it) => makeText(it, S));
    layoutText(items, els);
    const isLabel = (it: any) => it.k === "m" || it.k === "rule" || it.k === "line";
    // reading order: the number, then the headline, the sentence and the buttons, 70ms apart; the chart labels follow in a quick run
    const plan: [number, number][] = [];
    let li = 0,
      mi = 0;
    items.forEach((it, i) => {
      if (it.k === "num") plan.push([i, at]);
    });
    const hasNum = plan.length > 0;
    items.forEach((it, i) => {
      if (isLabel(it)) plan.push([i, at + 110 + li++ * 12 + (it.wait ?? 0)]);
      else if (it.k !== "num") plan.push([i, at + (mi++ + (hasNum ? 1 : 0)) * 70]);
    });
    for (const [i, delay] of plan) {
      const it = items[i],
        el = els[i]!;
      liveText.push(el);
      el.style.clipPath = OPEN;
      if (instant) {
        el.dataset.shown = "1";
        if (it.count != null) el.dataset.counted = "1";
        continue;
      }
      const shut = it.k === "num" || it.dir === "b" ? SHUT_B : SHUT_L;
      const rise = /^(num|h|p|btn)$/.test(it.k) ? 16 * U : 0,
        d = it.k === "num" ? 640 : isLabel(it) ? 420 : 520;
      el.animate(
        rise
          ? [
              { clipPath: shut, transform: `translateY(${rise.toFixed(1)}px)` },
              { clipPath: OPEN, transform: "translateY(0px)" },
            ]
          : [{ clipPath: shut }, { clipPath: OPEN }],
        { duration: d, delay, easing: T_SET, fill: "backwards" },
      );
      setTimeout(() => {
        el.dataset.shown = "1";
      }, delay);
      if (it.count != null) countUp(el, it, delay, gen);
    }
    enterHits(S);
  }

  /* ---------- the brand chip: a large credit under the welcome hint, the small footer chip everywhere else ---------- */
  const markEl = $("#mark"),
    markBgEl = $("#markBg"),
    BRAND_K = 1.5;
  let brandAnims: Animation[] = [];
  function brandTarget(S: any) {
    const hint = S.brand && liveText.find((el) => el.dataset.tid === S.brand);
    if (!hint) return { t: "none", bg: 1 };
    // the logo's left edge on the hint's left edge, the chip's ground faded out so it reads as a credit line
    const r = hint.getBoundingClientRect(),
      k = BRAND_K;
    const x = r.left - 8 * U * k - markEl.offsetLeft,
      y = r.bottom + 16 * U - 7 * U * k - markEl.offsetTop;
    return { t: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${k})`, bg: 0 };
  }
  function placeBrand(S: any, instant: boolean, delay = 0) {
    const T = brandTarget(S),
      from = getComputedStyle(markEl).transform,
      fromBg = +getComputedStyle(markBgEl).opacity;
    brandAnims.forEach((a) => a.cancel());
    brandAnims = [];
    markEl.style.transform = T.t;
    markBgEl.style.opacity = String(T.bg);
    if (instant) return;
    // the chip travels with the blocks' move; its ground fades out early on the way in, back in late on the way out
    brandAnims = [
      markEl.animate([{ transform: from }, { transform: T.t }], {
        duration: DUR,
        delay,
        easing: CSS_EZ,
        fill: "backwards",
      }),
      markBgEl.animate([{ opacity: fromBg }, { opacity: T.bg }], {
        duration: DUR * 0.5,
        delay: delay + (T.bg ? DUR * 0.45 : 0),
        easing: "linear",
        fill: "backwards",
      }),
    ];
  }

  /* ---------- resolve a slide into targets ---------- */
  function resolve(S: any) {
    const out: Record<string, any> = {};
    for (const id of IDS) {
      const b = S.blocks[id];
      if (!b) {
        out[id] = { hidden: true };
        continue;
      }
      let L, r;
      if (b.dot) {
        const [cx, cy, d] = b.dot,
          s = d * U;
        L = { x: cx * CW - s / 2, y: cy * CH - s / 2, w: s, h: s };
        r = s / 2;
      } else {
        L = gridRect(b.r, (b.gap ?? S.gap ?? 7) * U);
        r = Math.min((b.rad ?? 6) * U, L.w / 2, L.h / 2);
      }
      out[id] = {
        hidden: false,
        L,
        V: { ...L, r, op: b.op ?? 1 },
        color: b.c,
        acc: b.acc || null,
        z: b.z ?? 1,
        from: b.from,
        dot: !!b.dot,
        absorb: b.absorb,
      };
    }
    return out;
  }

  /* ---------- navigation ---------- */
  const AUTO = !!opt.auto;
  const RM = matchMedia("(prefers-reduced-motion: reduce)");
  const HOLD = 3500;
  let cur = -1,
    gen = 0,
    timers: number[] = [],
    destroyed = false;
  function later(fn: () => void, ms: number) {
    const g = gen;
    timers.push(
      window.setTimeout(() => {
        if (g === gen) fn();
      }, ms),
    );
  }

  function transition(S: any, T: Record<string, any>, from: string | null) {
    timers.forEach(clearTimeout);
    timers = [];
    // a flood keeps the old slide (text and leaving blocks) on stage until it is spreading over them
    const flood = S.verb === "flood",
      hold = flood ? 320 : 0;
    exitText(false, hold);
    exitParts(T, false);
    const V0s: Record<string, any> = {};
    for (const id of IDS) V0s[id] = visualNow(pool[id]);
    const interrupted = IDS.some((id) => isMoving(pool[id]));
    // projects ↔ models is one move: hero "a" turns into the top row while the cells' membrane becomes the background
    const pair =
      from === "projects" && S.name === "models" && cells
        ? 1
        : from === "models" && S.name === "projects"
          ? -1
          : 0;

    if (pair > 0) floodCells(S);
    else if (pair < 0) drainCells(S);
    else {
      leaveCells();
      if (S.cells) growCells(S.cells);
    }
    if (!pair && S.bgFrom) {
      const v = V0s[S.bgFrom];
      if (
        !pool[S.bgFrom].hidden &&
        v.x <= 1 &&
        v.y <= 1 &&
        v.x + v.w >= W - 1 &&
        v.y + v.h >= H - 1
      )
        setBgInstant(S.bg);
    }
    const src = S.wipeFrom && V0s[S.wipeFrom];
    const cx = S.wipeX != null ? S.wipeX * CW : src && src.w > 0 ? src.x + src.w / 2 : W / 2,
      cy = src && src.w > 0 ? src.y + src.h / 2 : H / 2;
    if (!pair) wipeBg(S.bg, cx, cy, S.wipeAt ?? 60, S.wipeDur ?? 900, S.wipe);

    // leavers first and fast, underneath; then the blocks that stay or arrive, biggest first
    const active = IDS.filter((id) => !(T[id].hidden && pool[id].hidden));
    // blocks already on stage set off first, so none sits parked in its old shape while the rest moves; new ones follow
    const leavers = active.filter((id) => T[id].hidden),
      movers = active
        .filter((id) => !T[id].hidden)
        .map((id) => ({
          id,
          on: pool[id].hidden ? 0 : 1,
          a: Math.max(V0s[id].w * V0s[id].h, T[id].L.w * T[id].L.h),
        }))
        .sort((p, q) => q.on - p.on || q.a - p.a);
    leavers.forEach((id, i) =>
      moveBlock(
        pool[id],
        T[id],
        {
          delay: (interrupted ? 0 : hold) + Math.min(i * 6, 90),
          dur: interrupted ? 260 : EXIT_DUR,
          ez: EZ_EXIT,
        },
        V0s,
      ),
    );

    const dur = interrupted ? 560 : DUR,
      ez = interrupted ? EZ_RE : flood ? EZ_FLOOD : EZ;
    // a slide can set its own order through per-block delays (stagger: 0)
    const step =
      movers.length > 1
        ? S.stagger != null && !interrupted
          ? S.stagger
          : Math.min(interrupted ? 14 : STAG, 330 / (movers.length - 1))
        : 0;
    const base = interrupted ? 0 : leavers.length ? 130 : 90;
    let land = base;
    movers.forEach(({ id }, i) => {
      const delay = base + i * step;
      const b = S.blocks[id],
        bd = !interrupted && b.dur ? b.dur : dur,
        bdl = delay + (!interrupted && b.delay ? b.delay : 0);
      const hero = pair && id === "a" && !interrupted;
      moveBlock(
        pool[id],
        T[id],
        hero
          ? { delay: 0, dur: PAIR, ez: EZ_X, lead: pair }
          : {
              delay: bdl,
              dur: bd,
              ez: b.dur && !interrupted ? EZ_RISE : ez,
              arc: S.verb === "dots" && T[id].dot ? (i % 2 ? 1 : -1) : 0,
            },
        V0s,
      );
      land = Math.max(land, hero ? PAIR : bdl + bd);
    });
    for (const id of IDS)
      if (T[id].absorb)
        later(() => {
          const B = pool[id];
          if (B.tr && B.tr.anim) B.tr.anim.cancel();
          B.tr = null;
          B.accs.forEach((A: any) => A.el.remove());
          B.accs = [];
          B.hidden = true;
          B.rest = { x: W / 2, y: H / 2, w: 0, h: 0, r: 0, op: 0 };
          applyStatic(B);
        }, land + 40);
    if (S.parts) enterParts(S.parts, V0s, false);

    // the words start while the move is still settling (its decelerating half), so blocks and text land as one motion
    enterText(S, hold + base + Math.round(dur * 0.42), false);
    settleAt = performance.now() + Math.max(land, hold + base + Math.round(dur * 0.42) + 640);
  }

  function applyInstant(S: any, T: Record<string, any>, crossfade: boolean) {
    timers.forEach(clearTimeout);
    timers = [];
    let ghost: HTMLElement | null = null;
    if (crossfade) {
      ghost = worldEl.cloneNode(true) as HTMLElement;
      ghost.id = "ghost";
      ghost.setAttribute("aria-hidden", "true");
      // the cells' SVG keeps its ids under new names, so its filter and hatches still resolve in the copy
      ghost.querySelectorAll("[id]").forEach((n) => {
        if (n.closest(".cc")) n.id += "-ghost";
        else n.removeAttribute("id");
      });
      ghost.querySelectorAll(".cc [filter], .cc [fill]").forEach((n) => {
        for (const a of ["filter", "fill"]) {
          const v = n.getAttribute(a);
          if (v?.startsWith("url(#")) n.setAttribute(a, v.replace(/\)$/, "-ghost)"));
        }
      });
      worldEl.after(ghost);
    }
    storyEl.getAnimations({ subtree: true }).forEach((a) => {
      const target = (a.effect as KeyframeEffect | null)?.target;
      if (!ghost || !(target && ghost.contains(target))) a.cancel();
    });
    exitText(true);
    exitParts(T, true);
    setBgInstant(S.bg);
    dropCells();
    cellsEl.replaceChildren();
    if (S.cells) showCells(S.cells, "grown");
    for (const id of IDS) {
      const B = pool[id],
        t = T[id];
      B.tr = null;
      B.accsEl.replaceChildren();
      B.accs = [];
      if (t.hidden || t.absorb) {
        B.hidden = true;
        B.rest = { x: W / 2, y: H / 2, w: 0, h: 0, r: 0, op: 0 };
        B.L = { x: W / 2 - 50, y: H / 2 - 50, w: 100, h: 100 };
        applyStatic(B);
        continue;
      }
      B.hidden = false;
      B.L = t.L;
      B.rest = t.V;
      B.el.style.zIndex = t.z;
      setFillInstant(B, t.color);
      applyStatic(B);
      if (t.acc) {
        const el = div("acc", B.accsEl),
          shape = div("shape", el),
          size = accSize(t.acc, t.L),
          f = anchorOf(t.acc);
        const A = { el, shape, spec: t.acc, key: accKey(t.acc), size, k: 1, f, op: 1, tr: null };
        placeAcc(A, t.L, f);
        styleShape(shape, t.acc, size);
        A.el.style.transform = "none";
        B.accs.push(A);
      }
    }
    if (S.parts) enterParts(S.parts, {}, true);
    enterText(S, 0, true);
    settleAt = performance.now();
    if (ghost) {
      const g = ghost;
      g.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 150,
        easing: "linear",
        fill: "forwards",
      }).onfinish = () => g.remove();
    }
  }

  /* progress segments, story style */
  const prog = $("#prog");
  const segs = slides.map(() => {
    const s = div("seg", prog);
    div("", s);
    return s;
  });
  let segAnim: Animation | null = null,
    paused = false,
    autoTimer = 0;
  function updateProgress(n: number) {
    if (segAnim) {
      segAnim.cancel();
      segAnim = null;
    }
    segs.forEach((s, i) => {
      (s.firstChild as HTMLElement).style.transform = `scaleX(${i < n ? 1 : 0})`;
    });
    const bar = segs[n]!.firstChild as HTMLElement;
    bar.style.transform = "scaleX(1)";
    clearTimeout(autoTimer);
    const hold = n === slides.length - 1 ? HOLD + 1500 : HOLD;
    const done = () => {
      if (cur < slides.length - 1) go(cur + 1);
      else html.dataset.done = "1";
    };
    if (RM.matches) {
      if (AUTO) autoTimer = window.setTimeout(done, hold);
      return;
    }
    segAnim = bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
      duration: AUTO ? hold : 420,
      easing: AUTO ? "linear" : T_IN,
    });
    if (AUTO) segAnim.onfinish = done;
    if (paused) segAnim.pause();
  }

  let shown: string | null = null;
  function go(n: number, first?: boolean) {
    if (destroyed) return;
    n = clamp(n, 0, slides.length - 1);
    if (n === cur && !first) return;
    cur = n;
    gen++;
    const S = slides[n]!(),
      T = resolve(S),
      from = shown;
    shown = S.name;
    const setChrome = () => {
      chromeEl.style.setProperty("--fg", col(S.fg));
      chromeEl.style.color = col(S.fg);
    };
    html.dataset.slide = String(n + 1);
    opt.onSlide?.(n + 1);
    updateProgress(n);
    if (RM.matches) {
      applyInstant(S, T, !first);
      setChrome();
    } else {
      transition(S, T, from);
      later(setChrome, first ? 0 : 520);
    }
    placeBrand(S, first || RM.matches, 90);
  }
  const next = () => go(cur + 1),
    prev = () => go(cur - 1);

  /* ---------- CTAs and the share dialog ---------- */
  const shareEl = host.querySelector<HTMLElement>("#share")!,
    toastEl = $("#toast");
  function toast(msg: string) {
    toastEl.textContent = msg;
    toastEl.getAnimations().forEach((a) => a.cancel());
    toastEl.animate(
      [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }],
      { duration: 2400, easing: "linear" },
    );
  }
  // The share dialog opens from the story's CTA or #share; it gets a plain object, not D.
  const SHARE = mountShareModal(
    shareEl,
    shareInputFromWrapped(D, {
      harness: HNAME,
      span: COPY.slides.rhythm.span,
      modelName,
      logo: (k) => (k && ICON[k]) || null,
    }),
    COPY.share,
  );
  shareEl.hidden = true;
  const shareOpen = () => !shareEl.hidden;
  function openShare(on: boolean) {
    if (on === shareOpen()) return;
    if (!on) {
      SHARE.close();
      return;
    }
    SHARE.open();
    if (RM.matches) return;
    shareEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "linear" });
    shareEl.querySelector(".lss-in")!.animate(
      [
        { transform: "translateY(24px) scale(.97)", opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 420, easing: T_IN },
    );
  }
  listen(shareEl, "share:close", () => opt.onShareClose?.());
  const ACTIONS: Record<string, (el?: HTMLElement) => void> = {
    share: (el) => {
      if (el) el.focus({ preventScroll: true });
      opt.onShare?.();
      openShare(true);
    },
    fix: () => {
      const C = COPY.slides.doctor;
      (navigator.clipboard ? navigator.clipboard.writeText(fixPrompt()) : Promise.reject()).then(
        () => toast(fill(C.copied, { harness: HNAME })),
        () => toast(fill(C.copyFailed, { harness: HNAME })),
      );
    },
  };

  /* ---------- input ---------- */
  listen(window, "keydown", (e: KeyboardEvent) => {
    if (shareOpen()) return; // the card handles its own keys, Escape included
    if (e.key === "Escape" && popFor?.classList.contains("dot")) {
      e.preventDefault();
      hidePop();
      return;
    }
    const target = e.target as Element | null;
    if (target?.closest && target.closest("button, a") && (e.key === " " || e.key === "Enter"))
      return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "Enter" || e.key === "PageDown") {
      e.preventDefault();
      next();
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      prev();
    } else if (e.key === "Home") go(0);
    else if (e.key === "End") go(slides.length - 1);
  });
  // wheel and trackpad: one step per gesture; the lock stretches while momentum keeps arriving
  let wheelLock = 0,
    wheelAt = 0;
  listen(
    window,
    "wheel",
    (e: WheelEvent) => {
      if (shareOpen()) return;
      e.preventDefault();
      const now = performance.now(),
        d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (now < wheelLock) {
        wheelLock = Math.min(wheelAt + 2400, Math.max(wheelLock, now + 160));
        return;
      }
      if (Math.abs(d) < 4) return;
      wheelAt = now;
      wheelLock = now + 900;
      (d > 0 ? next : prev)();
    },
    { passive: false },
  );
  // tap: left third goes back; hold pauses; swipe left or up goes on, right or down goes back
  let downAt = 0,
    holdTimer = 0,
    held = false,
    downX = 0,
    downY = 0;
  listen(storyEl, "pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return;
    downAt = performance.now();
    held = false;
    downX = e.clientX;
    downY = e.clientY;
    holdTimer = window.setTimeout(() => {
      held = true;
      paused = true;
      if (segAnim) segAnim.pause();
    }, 220);
  });
  listen(storyEl, "pointermove", (e: PointerEvent) => {
    if (downAt && Math.hypot(e.clientX - downX, e.clientY - downY) > 12) clearTimeout(holdTimer);
  });
  const release = (e: PointerEvent) => {
    clearTimeout(holdTimer);
    if (!downAt) return;
    downAt = 0;
    if (held) {
      held = false;
      paused = false;
      if (segAnim && segAnim.playState === "paused") segAnim.play();
      return;
    }
    if (e.type !== "pointerup") return;
    const dx = e.clientX - downX,
      dy = e.clientY - downY;
    const hit =
      e.pointerType !== "mouse" && Math.hypot(dx, dy) <= 12
        ? (e.target as Element).closest<HTMLElement>("#hits .hit")
        : null;
    if (hit) {
      showPop(hit, hitHtml.get(hit)!);
      return;
    }
    if (Math.hypot(dx, dy) > 40) {
      ((Math.abs(dx) >= Math.abs(dy) ? dx : dy) < 0 ? next : prev)();
      return;
    }
    (e.clientX < innerWidth * 0.3 ? prev : next)();
  };
  listen(storyEl, "pointerup", release);
  listen(storyEl, "pointercancel", release);
  listen(storyEl, "contextmenu", (e: Event) => e.preventDefault());

  let rz = 0;
  listen(window, "resize", () => {
    clearTimeout(rz);
    rz = window.setTimeout(() => {
      if (cur < 0) return;
      measure();
      const S = slides[cur]!();
      applyInstant(S, resolve(S), false);
      placeBrand(S, true);
    }, 80);
  });

  /* ---------- start ---------- */
  const api: WrappedApi = {
    fixPrompt,
    go: (n) => go(n - 1),
    next,
    prev,
    get slide() {
      return cur + 1;
    },
    count: slides.length,
    share: SHARE,
  };
  window.wrapped = api;
  const requestedSlide = opt.slide ?? 1;
  const startAt = Number.isInteger(requestedSlide)
    ? clamp(requestedSlide - 1, 0, slides.length - 1)
    : 0;
  setBgInstant(slides[startAt]!().bg);
  if (opt.share) openShare(true);
  // the faces the slides measure with must be loaded first, or the layout is measured in a fallback font
  const FONTS = ['400 40px "Geist Pixel Square"', '700 40px "Geist"', '500 14px "Geist Mono"'];
  void Promise.all(FONTS.map((f) => doc.fonts.load(f)))
    .catch(() => undefined)
    .then(() => doc.fonts.ready)
    .then(() =>
      requestAnimationFrame(() => {
        if (!destroyed) go(startAt, true);
      }),
    );

  return {
    api,
    /** Opens or closes the share dialog, as `#share` comes and goes. */
    openShare,
    destroy() {
      destroyed = true;
      gen++;
      timers.forEach(clearTimeout);
      clearTimeout(autoTimer);
      clearTimeout(rz);
      clearTimeout(holdTimer);
      segAnim?.cancel();
      dropCells();
      for (const fn of cleanups) fn();
      SHARE.destroy();
      host.querySelectorAll("*").forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
      host.replaceChildren();
      styleEl.remove();
      doc.title = before.title;
      doc.body.style.background = before.bodyBg;
      doc.body.style.overflow = before.bodyOverflow;
      html.style.overflow = before.htmlOverflow;
      delete html.dataset.slide;
      delete html.dataset.done;
      if (window.wrapped === api) delete window.wrapped;
    },
  };
}
