import { fill } from "../copy.ts";
import { HARNESS_NAMES as HARNESS, modelName, provider } from "../share-input.ts";
import { ACTIONS } from "./nav.ts";
import {
  clamp,
  comma,
  type Ctx,
  div,
  esc,
  fPct,
  gridRect,
  HARNESS_ICON,
  logo,
  longDate,
  nm,
  type Story,
  weekday,
} from "./state.ts";
import { bezier, col, CSS_EZ, DUR, T_OUT, T_SET } from "./style.ts";

/* ---------- text: never travels, only wipes ---------- */
const OPEN = "inset(-25% -8% -35% -8%)";

const SHUT_R = "inset(-25% -8% -35% 108%)";

const SHUT_L = "inset(-25% 108% -35% -8%)";

const SHUT_B = "inset(135% -8% -35% -8%)";

const BRAND_K = 1.5;

function fmtNum(v: number, it: any) {
  let s = v.toFixed(it.dec || 0);
  if (it.sep) s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (it.pre || "") + s + (it.suf || "");
}

function makeText(st: Story, it: any, S: any) {
  const { doc, textEl } = st;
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
    const dx = (it.x2 - it.x) * st.CW,
      dy = (it.y2 - it.y) * st.CH,
      t = 1.5 * st.U;
    el.classList.add("rule");
    el.style.width = Math.hypot(dx, dy) + "px";
    el.style.height = t + "px";
    el.style.marginTop = -t / 2 + "px";
    el.style.transformOrigin = "0 50%";
    el.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
  } else if (it.k === "rule") {
    el.style.width = it.wpx ? it.wpx * st.U + "px" : (it.w / 12) * 100 + "%";
    el.style.height = it.hpx ? it.hpx * st.U + "px" : (it.h / 8) * 100 + "%";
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
      ACTIONS[it.act]?.(st, el);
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
function baselineOf(st: Story, el: HTMLElement) {
  const { doc } = st;
  const m = doc.createElement("span");
  m.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
  el.append(m);
  const y = m.getBoundingClientRect().bottom;
  m.remove();
  return y;
}

/* place text relative to other text, so longer copy pushes its neighbours instead of running into them */
function layoutText(st: Story, items: any[], els: HTMLElement[]) {
  const byId: Record<string, HTMLElement> = {};
  items.forEach((it, i) => {
    if (it.id) byId[it.id] = els[i]!;
  });
  items.forEach((it, i) => {
    const el = els[i]!;
    if (it.fit) {
      const max = it.fit * st.CW,
        w = el.getBoundingClientRect().width;
      if (w > max) el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) * max) / w + "px";
    }
    const ref = (id: string) => byId[id]!.getBoundingClientRect();
    if (it.below) {
      const r = ref(it.below);
      el.style.top =
        Math.max(it.y != null ? it.y * st.CH : 0, r.bottom + (it.gap ?? 0) * st.U) + "px";
    }
    if (it.top) el.style.top = ref(it.top).top + (it.dy ?? 0) * st.U + "px";
    if (it.alignX) el.style.left = ref(it.alignX).left + "px";
    if (it.baseOn)
      // a list's lines are block spans: the marker goes in the last one, not on a new line after it
      el.style.top =
        el.offsetTop +
        baselineOf(st, byId[it.baseOn]!) -
        baselineOf(st, (el.lastElementChild as HTMLElement) || el) +
        "px";
    if (it.after) {
      const r = ref(it.after);
      el.style.left = r.right + (it.gap ?? 0) * st.U + "px";
      el.style.top = r.top + (it.dy ?? 0) * st.U + "px";
    }
    if (it.side) {
      const r = ref(it.side),
        left = r.right + (it.gap ?? 0) * st.U;
      el.dataset.side = it.side;
      byId[it.side]!.dataset.sideRef = it.side;
      el.style.left = left + "px";
      el.style.width = Math.max(0, it.right * st.CW - left) + "px";
      el.style.top = r.top + "px";
      el.style.top = r.top + baselineOf(st, byId[it.side]!) - baselineOf(st, el) + "px";
    }
  });
}

export const fTok = (n: number) =>
  n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : comma(n);

export const popRow = (k: string, v: string, mix?: boolean) =>
  `<div class="prow${mix ? " mix" : ""}"><span>${k}</span><span>${v}</span></div>`;

function popHtml(st: Ctx, d: any) {
  const { D, COPY } = st;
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
            .map(([k, t]) => row(`${logo(st, icon(k))}${nm(name(k))}`, fPct(t / total), true))
            .join(""),
        );
    }
  return h + groups.map((g) => '<div class="ps"></div>' + g).join("");
}

export function showPop(st: Story, el: HTMLElement, html: string) {
  const { hitsEl, popEl, RM } = st;
  st.popFor?.classList.remove("on");
  st.popFor = el;
  el.classList.add("on");
  popEl.innerHTML = html;
  st.cells?.highlight(el.dataset.cell ? +el.dataset.cell : null);
  popEl.setAttribute("aria-hidden", "false");
  const r = el.dataset,
    pw = popEl.offsetWidth,
    ph = popEl.offsetHeight,
    m = 12 * st.U;
  // above the bar while that stays inside the chart; beside it on tall bars, so it never covers the headline
  const chartTop = Math.min(
    ...[...hitsEl.children].map((c) => +(c as HTMLElement).dataset.top! || Infinity),
  );
  let x = clamp(+r.cx! - pw / 2, m, st.W - pw - m),
    y = +r.top! - ph - 12 * st.U;
  // a skill dot's pile has open space above it, and the lists beside it would be covered
  const overDot = el.classList.contains("dot") && y >= m;
  if (y < chartTop && !overDot) {
    const cx = +r.cx!,
      hw = +(r.hw || 0),
      side = 16 * st.U + hw,
      beside = clamp(+r.top!, chartTop, st.H - ph - m);
    if (cx + side + pw <= st.W - m) [x, y] = [cx + side, beside];
    else if (cx - side - pw >= m) [x, y] = [cx - side - pw, beside];
    else {
      // no room on either side, as on a phone: centred under the target, or above it when it sits low
      const below = +r.top! + 2 * hw + 12 * st.U;
      y = below + ph <= st.H - m ? below : Math.max(m, +r.top! - ph - 12 * st.U);
    }
  }
  popEl.getAnimations().forEach((a) => a.cancel());
  popEl.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
  popEl.style.opacity = "1";
  if (!RM.matches)
    popEl.animate(
      [
        { opacity: 0, transform: `translate(${x.toFixed(1)}px,${(y + 6 * st.U).toFixed(1)}px)` },
        { opacity: 1, transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)` },
      ],
      { duration: 160, easing: T_SET },
    );
}

export function hidePop(st: Story, el?: HTMLElement) {
  const { popEl } = st;
  if (el && el !== st.popFor) return;
  st.popFor?.classList.remove("on");
  st.popFor = null;
  st.cells?.highlight(null);
  popEl.setAttribute("aria-hidden", "true");
  popEl.getAnimations().forEach((a) => a.cancel());
  popEl.style.opacity = "0";
}

// one line per popover row, its cells joined by spaces
function plainText(st: Story, html: string) {
  const { doc } = st;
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
function enterHits(st: Story, S: any) {
  const { hitsEl, hitHtml } = st;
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
      if (h.dot) el.style.setProperty("--di", r - h.dot - 3 * st.U + "px");
      html = h.html;
    } else {
      const bar = gridRect(st, h.r, h.gap * st.U),
        minH = h.minH * st.U,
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
      el.style.setProperty("--bt", bar.y - top - 3 * st.U + "px"); // the focus ring hugs the bar, even where the target is taller
      html = popHtml(st, d);
    }
    el.tabIndex = 0;
    el.setAttribute("aria-label", plainText(st, html));
    hitHtml.set(el, html);
    el.setAttribute("aria-describedby", "pop");
    el.addEventListener("pointermove", () => {
      if (st.realMove && st.popFor !== el) showPop(st, el, html);
    });
    // a finger lifting off also leaves; touch closes the popover by tapping elsewhere
    el.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && hidePop(st, el));
    el.addEventListener("focus", () => showPop(st, el, html));
    el.addEventListener("blur", () => hidePop(st, el));
  }
}

function exitHits(st: Story) {
  const { hitsEl } = st;
  hidePop(st);
  hitsEl.replaceChildren();
}

export function exitText(st: Story, immediate: boolean, delay = 0) {
  exitHits(st);
  for (const el of st.liveText) {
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
  st.liveText = [];
}

function countUp(st: Story, el: HTMLElement, it: any, delay: number, g: number) {
  const dur = 1100,
    ez = bezier(0.16, 1, 0.3, 1);
  el.textContent = fmtNum(0, it);
  setTimeout(() => {
    if (g !== st.gen) return;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (g !== st.gen) return;
      const p = clamp((now - t0) / dur, 0, 1);
      el.textContent = p >= 1 ? fmtNum(it.count, it) : fmtNum(it.count * ez(p), it);
      if (p < 1) requestAnimationFrame(tick);
      else el.dataset.counted = "1";
    };
    requestAnimationFrame(tick);
  }, delay);
}

export function enterText(st: Story, S: any, at: number, instant: boolean) {
  const items: any[] = S.text || [];
  const els = items.map((it) => makeText(st, it, S));
  layoutText(st, items, els);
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
    st.liveText.push(el);
    el.style.clipPath = OPEN;
    if (instant) {
      el.dataset.shown = "1";
      if (it.count != null) el.dataset.counted = "1";
      continue;
    }
    const shut = it.k === "num" || it.dir === "b" ? SHUT_B : SHUT_L;
    const rise = /^(num|h|p|btn)$/.test(it.k) ? 16 * st.U : 0,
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
    if (it.count != null) countUp(st, el, it, delay, st.gen);
  }
  enterHits(st, S);
}

function brandTarget(st: Story, S: any) {
  const { markEl } = st;
  const hint = S.brand && st.liveText.find((el) => el.dataset.tid === S.brand);
  if (!hint) return { t: "none", bg: 1 };
  // the logo's left edge on the hint's left edge, the chip's ground faded out so it reads as a credit line
  const r = hint.getBoundingClientRect(),
    k = BRAND_K;
  const x = r.left - 8 * st.U * k - markEl.offsetLeft,
    y = r.bottom + 16 * st.U - 7 * st.U * k - markEl.offsetTop;
  return { t: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${k})`, bg: 0 };
}

export function placeBrand(st: Story, S: any, instant: boolean, delay = 0) {
  const { markEl, markBgEl } = st;
  const T = brandTarget(st, S),
    from = getComputedStyle(markEl).transform,
    fromBg = +getComputedStyle(markBgEl).opacity;
  st.brandAnims.forEach((a) => a.cancel());
  st.brandAnims = [];
  markEl.style.transform = T.t;
  markBgEl.style.opacity = String(T.bg);
  if (instant) return;
  // the chip travels with the blocks' move; its ground fades out early on the way in, back in late on the way out
  st.brandAnims = [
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
