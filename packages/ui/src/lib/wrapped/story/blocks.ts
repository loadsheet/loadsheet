import { type CellSpec, mountCells } from "../cells.ts";
import { later } from "./nav.ts";
import { clamp, type Ctx, div, gridRect, lerp, rnd, type Story } from "./state.ts";
import { col, CSS_EZ, EZ_Y, PAIR, SAMPLES, T_OUT, T_SET } from "./style.ts";

/* ---------- accents: never scale with the block (counter-scaled) ---------- */
const COVER: Record<string, number> = { stripes: 1, hatch: 1 };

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

export function applyStatic(B: any) {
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

export function visualNow(B: any) {
  if (!B.tr) return { ...B.rest };
  const p = progressOf(B.tr);
  return p >= 1 ? { ...B.rest } : sampleBlock(B.tr, p);
}

export const isMoving = (B: any) => B.tr && progressOf(B.tr) < 1;

/* ---------- fills: colour changes wipe across the block ---------- */
export function setFillInstant(B: any, c: string) {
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

export const accKey = (s: any) => (s ? s.t + ":" + s.c + ":" + (s.name || "") : "");

export const anchorOf = (s: any) => s.at || [0.5, 0.5];

export function accSize(st: Story, s: any, L: any) {
  return COVER[s.t] ? Math.hypot(st.W, st.H) * 1.02 : s.px ? s.px * st.U : s.s * Math.min(L.w, L.h);
}

export function styleShape(st: Ctx, shape: HTMLElement, s: any, a: number) {
  const { ICON } = st;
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
    shape.style.background = `repeating-linear-gradient(135deg, ${c} 0 ${11 * st.U}px, transparent ${11 * st.U}px ${26 * st.U}px)`;
  else if (s.t === "hatch")
    shape.style.background = `repeating-linear-gradient(135deg, ${c} 0 ${2.5 * st.U}px, transparent ${2.5 * st.U}px ${9 * st.U}px)`;
}

export function placeAcc(A: any, L: any, f: number[]) {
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
function fromRect(st: Story, T: any, how: any, V0s: Record<string, any>) {
  const { pool } = st;
  const L = T.L;
  if (how && typeof how === "string" && pool[how])
    return { ...V0s[how], op: 1, r: Math.min(T.V.r, V0s[how].r + 1) };
  if (Array.isArray(how)) {
    const g = gridRect(st, how, 7 * st.U);
    return { ...g, r: T.V.r, op: 1 };
  }
  if (how === "bottom") return { x: L.x, y: L.y + L.h, w: L.w, h: 0, r: T.V.r, op: 1 };
  return { x: L.x + L.w / 2, y: L.y + L.h / 2, w: 0, h: 0, r: 0, op: 1 };
}

export function moveBlock(st: Story, B: any, T: any, o: any, V0s: Record<string, any>) {
  const { pool } = st;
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
    V0 = fromRect(st, T, T.from, V0s);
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
        size = accSize(st, next, L),
        k0 = (s.k * A.size) / size;
      A.size = size;
      placeAcc(A, L, fT);
      styleShape(st, A.shape, next, size);
      A.tr = { k0, kT: 1, f0: s.f, fT, op0: s.op, opT: 1, ez: o.ez, delay: o.delay, dur: o.dur };
      A.k = 1;
      A.f = fT;
      A.op = 1;
      if (A.revealPending) reveal(st, A, o.delay + o.dur * 0.6);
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
      size = accSize(st, next, L),
      fT = anchorOf(next);
    const A = { el, shape, spec: next, key: accKey(next), size, k: 1, f: fT, op: 1, tr: null };
    placeAcc(A, L, fT);
    styleShape(st, shape, next, size);
    keep.push(A);
    reveal(st, A, o.delay + o.dur * 0.6);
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

function reveal(st: Story, A: any, delay: number) {
  if (A.reveal) A.reveal.cancel();
  A.revealPending = true;
  A.reveal = A.shape.animate(
    [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(72% at 50% 50%)" }],
    { duration: 520, delay, easing: T_SET, fill: "backwards" },
  );
  A.reveal.onfinish = () => {
    A.revealPending = false;
  };
  later(
    st,
    () => {
      A.revealPending = false;
    },
    delay,
  );
}

function randomPointIn(st: Ctx, rects: any[], r: () => number) {
  if (!rects.length) return [st.W / 2, st.H / 2];
  const v = rects[Math.floor(r() * rects.length)];
  return [v.x + v.w * (0.15 + 0.7 * r()), v.y + v.h * (0.15 + 0.7 * r())];
}

export function enterParts(st: Story, list: any[], V0s: Record<string, any>, instant: boolean) {
  const { partsEl } = st;
  const srcs = Object.values(V0s).filter(
    (v) => v.w > 2 && v.h > 2 && v.op > 0.2 && !(v.w >= st.W - 2 && v.h >= st.H - 2),
  );
  const r = rnd(7);
  list.forEach((p) => {
    const el = div("pt", partsEl),
      d = p.d * st.U,
      x = p.x * st.CW,
      y = p.y * st.CH;
    el.style.width = el.style.height = d + "px";
    el.style.left = x - d / 2 + "px";
    el.style.top = y - d / 2 + "px";
    el.style.background = col(p.c);
    st.parts.push({ el, x, y });
    if (instant) return;
    const [sx, sy] = randomPointIn(st, srcs, r),
      delay = 140 + (x / st.W) * 320 + r() * 140;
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

export function exitParts(st: Story, T: Record<string, any>, instant: boolean) {
  const old = st.parts;
  st.parts = [];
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
    const [tx, ty] = randomPointIn(st, dst, r);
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

export function setBgInstant(st: Story, c: string) {
  const { doc, bgEl } = st;
  bgEl.replaceChildren();
  const d = div("", bgEl);
  d.style.background = col(c);
  st.bgColor = c;
  doc.body.style.background = col(c);
}

export function wipeBg(
  st: Story,
  c: string,
  cx: number,
  cy: number,
  delay: number,
  dur: number,
  shape?: string,
) {
  const { doc, bgEl } = st;
  if (c === st.bgColor) return;
  const d = div("", bgEl);
  d.style.background = col(c);
  st.bgColor = c;
  const R = Math.hypot(Math.max(cx, st.W - cx), Math.max(cy, st.H - cy)) + 4;
  const kf =
    shape === "band"
      ? [
          { clipPath: `inset(0px ${(st.W - cx).toFixed(1)}px 0px ${cx.toFixed(1)}px)` },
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

export function showCells(
  st: Story,
  C: { layout: any; cells: CellSpec[] },
  start: "grown" | "empty" | "flooded",
) {
  const { cellsEl } = st;
  dropCells(st);
  st.cells = mountCells(cellsEl, { ...C, unit: st.U, stage: { w: st.W, h: st.H }, start });
  return st.cells;
}

export function dropCells(st: Story) {
  st.cells?.destroy();
  st.cells = null;
}

export function leaveCells(st: Story) {
  if (!st.cells) return;
  const c = st.cells;
  st.cells = null;
  c.svg.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 320,
    easing: T_OUT,
    fill: "forwards",
  });
  window.setTimeout(() => c.destroy(), 380);
}

// the cells come up from the hero outwards while it lands
export function growCells(st: Story, C: any, delay = 260) {
  const c = showCells(st, C, "empty"),
    d = c.distances(0);
  for (let i = 0; i < c.count; i++) later(st, () => c.size(i, true), delay + d[i]! * 160);
}

// 7 → 8: the membrane turns orange and swells into slide 8's background while the other cells sink into it
export function floodCells(st: Story, S: any) {
  const c = st.cells!,
    d = c.distances(0);
  c.tint(true);
  c.swell(true, PAIR + 50, () => {
    if (st.cells !== c) return;
    setBgInstant(st, S.bg);
    dropCells(st);
  });
  for (let i = 1; i < c.count; i++) later(st, () => c.size(i, false), d[i]! * PAIR * 0.35);
}

// 8 → 7: the orange drains back into the membrane and the cells come back up, the far ones last
export function drainCells(st: Story, S: any) {
  const c = st.cells || showCells(st, S.cells, "flooded"),
    d = c.distances(0);
  setBgInstant(st, S.bg);
  c.swell(false, PAIR);
  later(st, () => c.tint(false), PAIR * 0.55);
  c.size(0, true); // already whole, unless the cells were still growing when the flood began
  for (let i = 1; i < c.count; i++)
    later(st, () => c.size(i, true), PAIR * 0.25 + (1 - d[i]!) * PAIR * 0.4);
}
