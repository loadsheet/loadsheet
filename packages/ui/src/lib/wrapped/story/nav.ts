import { fill } from "../copy.ts";
import {
  accKey,
  accSize,
  anchorOf,
  applyStatic,
  drainCells,
  dropCells,
  enterParts,
  exitParts,
  floodCells,
  growCells,
  isMoving,
  leaveCells,
  moveBlock,
  placeAcc,
  setBgInstant,
  setFillInstant,
  showCells,
  styleShape,
  visualNow,
  wipeBg,
} from "./blocks.ts";
import { clamp, type Ctx, div, fixPrompt, gridRect, type Story } from "./state.ts";
import {
  col,
  DUR,
  EXIT_DUR,
  EZ,
  EZ_EXIT,
  EZ_FLOOD,
  EZ_RE,
  EZ_RISE,
  EZ_X,
  PAIR,
  STAG,
  T_IN,
} from "./style.ts";
import { enterText, exitText, placeBrand, showPop } from "./text.ts";

const HOLD = 3500;

/* ---------- resolve a slide into targets ---------- */
export function resolve(st: Ctx, S: any) {
  const { IDS } = st;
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
        s = d * st.U;
      L = { x: cx * st.CW - s / 2, y: cy * st.CH - s / 2, w: s, h: s };
      r = s / 2;
    } else {
      L = gridRect(st, b.r, (b.gap ?? S.gap ?? 7) * st.U);
      r = Math.min((b.rad ?? 6) * st.U, L.w / 2, L.h / 2);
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

export function later(st: Story, fn: () => void, ms: number) {
  const g = st.gen;
  st.timers.push(
    window.setTimeout(() => {
      if (g === st.gen) fn();
    }, ms),
  );
}

function transition(st: Story, S: any, T: Record<string, any>, from: string | null) {
  const { IDS, pool } = st;
  st.timers.forEach(clearTimeout);
  st.timers = [];
  // a flood keeps the old slide (text and leaving blocks) on stage until it is spreading over them
  const flood = S.verb === "flood",
    hold = flood ? 320 : 0;
  exitText(st, false, hold);
  exitParts(st, T, false);
  const V0s: Record<string, any> = {};
  for (const id of IDS) V0s[id] = visualNow(pool[id]);
  const interrupted = IDS.some((id) => isMoving(pool[id]));
  // projects ↔ models is one move: hero "a" turns into the top row while the cells' membrane becomes the background
  const pair =
    from === "projects" && S.name === "models" && st.cells
      ? 1
      : from === "models" && S.name === "projects"
        ? -1
        : 0;

  if (pair > 0) floodCells(st, S);
  else if (pair < 0) drainCells(st, S);
  else {
    leaveCells(st);
    if (S.cells) growCells(st, S.cells);
  }
  if (!pair && S.bgFrom) {
    const v = V0s[S.bgFrom];
    if (
      !pool[S.bgFrom].hidden &&
      v.x <= 1 &&
      v.y <= 1 &&
      v.x + v.w >= st.W - 1 &&
      v.y + v.h >= st.H - 1
    )
      setBgInstant(st, S.bg);
  }
  const src = S.wipeFrom && V0s[S.wipeFrom];
  const cx = S.wipeX != null ? S.wipeX * st.CW : src && src.w > 0 ? src.x + src.w / 2 : st.W / 2,
    cy = src && src.w > 0 ? src.y + src.h / 2 : st.H / 2;
  if (!pair) wipeBg(st, S.bg, cx, cy, S.wipeAt ?? 60, S.wipeDur ?? 900, S.wipe);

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
      st,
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
      st,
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
      later(
        st,
        () => {
          const B = pool[id];
          if (B.tr && B.tr.anim) B.tr.anim.cancel();
          B.tr = null;
          B.accs.forEach((A: any) => A.el.remove());
          B.accs = [];
          B.hidden = true;
          B.rest = { x: st.W / 2, y: st.H / 2, w: 0, h: 0, r: 0, op: 0 };
          applyStatic(B);
        },
        land + 40,
      );
  if (S.parts) enterParts(st, S.parts, V0s, false);

  // the words start while the move is still settling (its decelerating half), so blocks and text land as one motion
  enterText(st, S, hold + base + Math.round(dur * 0.42), false);
  st.settleAt = performance.now() + Math.max(land, hold + base + Math.round(dur * 0.42) + 640);
}

export function applyInstant(st: Story, S: any, T: Record<string, any>, crossfade: boolean) {
  const { storyEl, IDS, worldEl, pool, cellsEl } = st;
  st.timers.forEach(clearTimeout);
  st.timers = [];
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
  exitText(st, true);
  exitParts(st, T, true);
  setBgInstant(st, S.bg);
  dropCells(st);
  cellsEl.replaceChildren();
  if (S.cells) showCells(st, S.cells, "grown");
  for (const id of IDS) {
    const B = pool[id],
      t = T[id];
    B.tr = null;
    B.accsEl.replaceChildren();
    B.accs = [];
    if (t.hidden || t.absorb) {
      B.hidden = true;
      B.rest = { x: st.W / 2, y: st.H / 2, w: 0, h: 0, r: 0, op: 0 };
      B.L = { x: st.W / 2 - 50, y: st.H / 2 - 50, w: 100, h: 100 };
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
        size = accSize(st, t.acc, t.L),
        f = anchorOf(t.acc);
      const A = { el, shape, spec: t.acc, key: accKey(t.acc), size, k: 1, f, op: 1, tr: null };
      placeAcc(A, t.L, f);
      styleShape(st, shape, t.acc, size);
      A.el.style.transform = "none";
      B.accs.push(A);
    }
  }
  if (S.parts) enterParts(st, S.parts, {}, true);
  enterText(st, S, 0, true);
  st.settleAt = performance.now();
  if (ghost) {
    const g = ghost;
    g.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 150,
      easing: "linear",
      fill: "forwards",
    }).onfinish = () => g.remove();
  }
}

function updateProgress(st: Story, n: number) {
  const { html, slides, AUTO, RM, segs } = st;
  if (st.segAnim) {
    st.segAnim.cancel();
    st.segAnim = null;
  }
  segs.forEach((s, i) => {
    (s.firstChild as HTMLElement).style.transform = `scaleX(${i < n ? 1 : 0})`;
  });
  const bar = segs[n]!.firstChild as HTMLElement;
  bar.style.transform = "scaleX(1)";
  clearTimeout(st.autoTimer);
  const hold = n === slides.length - 1 ? HOLD + 1500 : HOLD;
  const done = () => {
    if (st.cur < slides.length - 1) go(st, st.cur + 1);
    else html.dataset.done = "1";
  };
  if (RM.matches) {
    if (AUTO) st.autoTimer = window.setTimeout(done, hold);
    return;
  }
  st.segAnim = bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
    duration: AUTO ? hold : 420,
    easing: AUTO ? "linear" : T_IN,
  });
  if (AUTO) st.segAnim.onfinish = done;
  if (st.paused) st.segAnim.pause();
}

export function go(st: Story, n: number, first?: boolean) {
  const { opt, html, slides, chromeEl, RM } = st;
  if (st.destroyed) return;
  n = clamp(n, 0, slides.length - 1);
  if (n === st.cur && !first) return;
  st.cur = n;
  st.gen++;
  const S = slides[n]!(st),
    T = resolve(st, S),
    from = st.shown;
  st.shown = S.name;
  const setChrome = () => {
    chromeEl.style.setProperty("--fg", col(S.fg));
    chromeEl.style.color = col(S.fg);
  };
  html.dataset.slide = String(n + 1);
  opt.onSlide?.(n + 1);
  updateProgress(st, n);
  if (RM.matches) {
    applyInstant(st, S, T, !first);
    setChrome();
  } else {
    transition(st, S, T, from);
    later(st, setChrome, first ? 0 : 520);
  }
  placeBrand(st, S, first || RM.matches, 90);
}

export const next = (st: Story) => go(st, st.cur + 1);

export const prev = (st: Story) => go(st, st.cur - 1);

function toast(st: Story, msg: string) {
  const { toastEl } = st;
  toastEl.textContent = msg;
  toastEl.getAnimations().forEach((a) => a.cancel());
  toastEl.animate(
    [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }],
    { duration: 2400, easing: "linear" },
  );
}

export const shareOpen = (st: Story) => !st.shareEl.hidden;

/** What the story's buttons do, by their `act`. */
export const ACTIONS: Record<string, (st: Story, el?: HTMLElement) => void> = {
  share: (st, el) => {
    if (el) el.focus({ preventScroll: true });
    st.opt.onShare?.();
    openShare(st, true);
  },
  fix: (st) => {
    const C = st.COPY.slides.doctor;
    (navigator.clipboard ? navigator.clipboard.writeText(fixPrompt(st)) : Promise.reject()).then(
      () => toast(st, fill(C.copied, { harness: st.HNAME })),
      () => toast(st, fill(C.copyFailed, { harness: st.HNAME })),
    );
  },
};

export function openShare(st: Story, on: boolean) {
  const { RM, shareEl, SHARE } = st;
  if (on === shareOpen(st)) return;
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

export const release = (st: Story, e: PointerEvent) => {
  const { hitHtml } = st;
  clearTimeout(st.holdTimer);
  if (!st.downAt) return;
  st.downAt = 0;
  if (st.held) {
    st.held = false;
    st.paused = false;
    if (st.segAnim && st.segAnim.playState === "paused") st.segAnim.play();
    return;
  }
  if (e.type !== "pointerup") return;
  const dx = e.clientX - st.downX,
    dy = e.clientY - st.downY;
  const hit =
    e.pointerType !== "mouse" && Math.hypot(dx, dy) <= 12
      ? (e.target as Element).closest<HTMLElement>("#hits .hit")
      : null;
  if (hit) {
    showPop(st, hit, hitHtml.get(hit)!);
    return;
  }
  if (Math.hypot(dx, dy) > 40) {
    ((Math.abs(dx) >= Math.abs(dy) ? dx : dy) < 0 ? next : prev)(st);
    return;
  }
  (e.clientX < innerWidth * 0.3 ? prev : next)(st);
};
