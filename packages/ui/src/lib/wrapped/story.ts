/**
 * loadsheet Wrapped: the approved v5 story, one slide per fact, its blocks morphing from slide to slide. A
 * transcription of the prototype's engine; it reads `document` and `window`, so it runs only in the browser, from a
 * view's onMounted. Everything it adds to the page, `destroy()` takes away again.
 */
import type { WrappedData } from "@loadsheet/core";
import { fill, type WrappedCopy } from "./copy.ts";
import { modelName, shareInputFromWrapped } from "./share-input.ts";
import { mountShareModal, type ShareModal } from "./share-modal.ts";
import { applyStatic, dropCells, setBgInstant } from "./story/blocks.ts";
import {
  applyInstant,
  go,
  next,
  openShare,
  prev,
  release,
  resolve,
  shareOpen,
} from "./story/nav.ts";
import { compactionsSlide, doctorSlide, quadrantSlide } from "./story/slides-context.ts";
import { busiestSlide, rhythmSlide, togetherSlide, turnsSlide } from "./story/slides-time.ts";
import {
  daysSlide,
  dollarsSlide,
  limitsSlide,
  tokensSlide,
  welcomeSlide,
} from "./story/slides-usage.ts";
import { modelsSlide, projectsSlide, toneSlide } from "./story/slides-work.ts";
import {
  clamp,
  createContext,
  type Ctx,
  div,
  fixPrompt,
  listen,
  measure,
  type Story,
} from "./story/state.ts";
import { CSS, MARK_SVG } from "./story/style.ts";
import { hidePop, placeBrand } from "./story/text.ts";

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

// the faces the slides measure with must be loaded first, or the layout is measured in a fallback font
const FONTS = ['400 40px "Geist Pixel Square"', '700 40px "Geist"', '500 14px "Geist Mono"'];

/* ---------- slides, all from D ----------
     text items: {k, x, y, w, s, ...} in grid units. Layout helpers, resolved in order once the text is on the page:
     fit: max width, shrinks the font; below: id + gap (U px) stacks under it, y as the floor;
     side: id, sits right of a number with its last baseline on the number's baseline, up to `right`;
     after: id, starts right of it at the same top; top: id, shares its top;
     baseOn: id, its last baseline on that one's last baseline. */
const SLIDES: [string, (st: Ctx) => any][] = [
  ["welcome", welcomeSlide],
  ["days", daysSlide],
  ["tokens", tokensSlide],
  ["dollars", dollarsSlide],
  ["limits", limitsSlide],
  ["busiest", busiestSlide],
  ["together", togetherSlide],
  ["rhythm", rhythmSlide],
  ["turns", turnsSlide],
  ["projects", projectsSlide],
  ["models", modelsSlide],
  ["tone", toneSlide],
  ["compactions", compactionsSlide],
  ["quadrant", quadrantSlide],
  ["doctor", doctorSlide],
];

/** Mounts the story into `host` and starts it. */
export function mountWrapped(host: HTMLElement, D: WrappedData, opt: WrappedOptions) {
  const doc = host.ownerDocument;
  const html = doc.documentElement;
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
  const $ = (s: string) => storyEl.querySelector<HTMLElement>(s)!;
  const ctx = createContext(D, opt.copy);
  const slides = SLIDES.filter(([name]) => ctx.has[name] ?? true).map(([, make]) => make);
  const shareEl = host.querySelector<HTMLElement>("#share")!;
  // The share dialog opens from the story's CTA or #share; it gets a plain object, not D.
  const SHARE = mountShareModal(
    shareEl,
    shareInputFromWrapped(D, {
      harness: ctx.HNAME,
      span: opt.copy.slides.rhythm.span,
      modelName,
      logo: (k) => (k && ctx.ICON[k]) || null,
    }),
    opt.copy.share,
  );
  const prog = $("#prog");
  const st: Story = {
    ...ctx,
    opt,
    doc,
    html,
    cleanups: [],
    storyEl,
    slides,
    bgEl: $("#bg"),
    partsEl: $("#parts"),
    textEl: $("#text"),
    worldEl: $("#world"),
    chromeEl: $("#chrome"),
    pool: {},
    parts: [],
    bgColor: null,
    cellsEl: $("#cells"),
    cells: null,
    hitsEl: $("#hits"),
    popEl: $("#pop"),
    popFor: null,
    settleAt: 0,
    lastPt: null,
    realMove: false,
    hitHtml: new WeakMap(),
    liveText: [],
    markEl: $("#mark"),
    markBgEl: $("#markBg"),
    brandAnims: [],
    AUTO: !!opt.auto,
    RM: matchMedia("(prefers-reduced-motion: reduce)"),
    cur: -1,
    gen: 0,
    timers: [],
    destroyed: false,
    // progress segments, story style
    segs: slides.map(() => {
      const s = div("seg", prog);
      div("", s);
      return s;
    }),
    segAnim: null,
    paused: false,
    autoTimer: 0,
    shown: null,
    shareEl,
    toastEl: $("#toast"),
    SHARE,
    wheelLock: 0,
    wheelAt: 0,
    downAt: 0,
    holdTimer: 0,
    held: false,
    downX: 0,
    downY: 0,
    rz: 0,
  };
  doc.title = fill(st.N === 1 ? opt.copy.titleOne : opt.copy.title, { days: st.N });
  storyEl.querySelector("#markText")!.textContent = opt.copy.mark;
  // the author's credit: the one live link in the chrome, so a tap on it opens X instead of turning the slide
  const byEl = storyEl.querySelector<HTMLAnchorElement>("#markBy")!;
  byEl.textContent = opt.copy.by;
  byEl.href = opt.copy.byHref;
  for (const t of ["pointerdown", "pointerup", "click"])
    byEl.addEventListener(t, (e) => e.stopPropagation());

  measure(st);
  const blocksEl = $("#blocks");
  for (const id of st.IDS) {
    const el = div("blk", blocksEl);
    el.dataset.id = id;
    const fills = div("fills", el),
      accs = div("accs", el);
    const L = { x: st.W / 2 - 50, y: st.H / 2 - 50, w: 100, h: 100 };
    st.pool[id] = {
      id,
      el,
      fillsEl: fills,
      accsEl: accs,
      accs: [],
      L,
      tr: null,
      hidden: true,
      color: null,
      rest: { x: st.W / 2, y: st.H / 2, w: 0, h: 0, r: 0, op: 0 },
    };
    applyStatic(st.pool[id]);
  }
  listen(
    st,
    window,
    "pointermove",
    (e: PointerEvent) => {
      st.realMove =
        !!st.lastPt &&
        (e.clientX !== st.lastPt.x || e.clientY !== st.lastPt.y) &&
        performance.now() >= st.settleAt;
      st.lastPt = { x: e.clientX, y: e.clientY };
    },
    true,
  );
  shareEl.hidden = true;
  listen(st, shareEl, "share:close", () => opt.onShareClose?.());
  listen(st, window, "keydown", (e: KeyboardEvent) => {
    if (shareOpen(st)) return; // the card handles its own keys, Escape included
    if (e.key === "Escape" && st.popFor?.classList.contains("dot")) {
      e.preventDefault();
      hidePop(st);
      return;
    }
    const target = e.target as Element | null;
    if (target?.closest && target.closest("button, a") && (e.key === " " || e.key === "Enter"))
      return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "Enter" || e.key === "PageDown") {
      e.preventDefault();
      next(st);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      prev(st);
    } else if (e.key === "Home") go(st, 0);
    else if (e.key === "End") go(st, slides.length - 1);
  });
  listen(
    st,
    window,
    "wheel",
    (e: WheelEvent) => {
      if (shareOpen(st)) return;
      e.preventDefault();
      const now = performance.now(),
        d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (now < st.wheelLock) {
        st.wheelLock = Math.min(st.wheelAt + 2400, Math.max(st.wheelLock, now + 160));
        return;
      }
      if (Math.abs(d) < 4) return;
      st.wheelAt = now;
      st.wheelLock = now + 900;
      (d > 0 ? next : prev)(st);
    },
    { passive: false },
  );
  listen(st, storyEl, "pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return;
    st.downAt = performance.now();
    st.held = false;
    st.downX = e.clientX;
    st.downY = e.clientY;
    st.holdTimer = window.setTimeout(() => {
      st.held = true;
      st.paused = true;
      if (st.segAnim) st.segAnim.pause();
    }, 220);
  });
  listen(st, storyEl, "pointermove", (e: PointerEvent) => {
    if (st.downAt && Math.hypot(e.clientX - st.downX, e.clientY - st.downY) > 12)
      clearTimeout(st.holdTimer);
  });
  listen(st, storyEl, "pointerup", (e: PointerEvent) => release(st, e));
  listen(st, storyEl, "pointercancel", (e: PointerEvent) => release(st, e));
  listen(st, storyEl, "contextmenu", (e: Event) => e.preventDefault());
  listen(st, window, "resize", () => {
    clearTimeout(st.rz);
    st.rz = window.setTimeout(() => {
      if (st.cur < 0) return;
      measure(st);
      const S = slides[st.cur]!(st);
      applyInstant(st, S, resolve(st, S), false);
      placeBrand(st, S, true);
    }, 80);
  });

  /* ---------- start ---------- */
  const api: WrappedApi = {
    fixPrompt: () => fixPrompt(st),
    go: (n) => go(st, n - 1),
    next: () => next(st),
    prev: () => prev(st),
    get slide() {
      return st.cur + 1;
    },
    count: slides.length,
    share: SHARE,
  };
  window.wrapped = api;
  const requestedSlide = opt.slide ?? 1;
  const startAt = Number.isInteger(requestedSlide)
    ? clamp(requestedSlide - 1, 0, slides.length - 1)
    : 0;
  setBgInstant(st, slides[startAt]!(st).bg);
  if (opt.share) openShare(st, true);
  // the faces the slides measure with must be loaded first, or the layout is measured in a fallback font
  void Promise.all(FONTS.map((f) => doc.fonts.load(f)))
    .catch(() => undefined)
    .then(() => doc.fonts.ready)
    .then(() =>
      requestAnimationFrame(() => {
        if (!st.destroyed) go(st, startAt, true);
      }),
    );

  return {
    api,
    /** Opens or closes the share dialog, as `#share` comes and goes. */
    openShare: (on: boolean) => openShare(st, on),
    destroy() {
      st.destroyed = true;
      st.gen++;
      st.timers.forEach(clearTimeout);
      clearTimeout(st.autoTimer);
      clearTimeout(st.rz);
      clearTimeout(st.holdTimer);
      st.segAnim?.cancel();
      dropCells(st);
      for (const fn of st.cleanups) fn();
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
