/**
 * The projects slide's cell chart: one cell per project, its area following its share. A short physics run packs the
 * cells into a cluster once; each cell is drawn as its circle cut by the power bisectors with its neighbours, over a
 * gooey membrane. After the layout only the radii and the membrane's flood move.
 *
 * World units are stage units (px / U), so the cluster keeps its look on every screen size.
 */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CellLayout {
  /** Centres and radii, in world units. */
  nodes: { x: number; y: number; r: number }[];
  /** World to stage: `stage = cam.x + world * cam.s`, in the fit box's units. */
  cam: { s: number; x: number; y: number };
}

export interface CellSpec {
  fill: string;
  ink: string;
  /** A private repository's diagonal lines: their colour and opacity. */
  hatch?: [string, number] | null;
  label: string;
  share: string;
  /** A favicon data URI, drawn on a chip above the label of a big enough cell. */
  fav?: string | null;
  /** Drawn by the story as a block, so only its membrane is drawn here. */
  ghost?: boolean;
}

const GAP = 4,
  PAD = 12,
  RIM = 2,
  MIN_R = 18,
  DENSITY = 0.74,
  GRAVITY = 0.016,
  EXP = 0.42,
  SQUISH = 0.1,
  ANGLES = 64,
  SMOOTH = 3,
  GOO = 10,
  TAU = 96; // ms; a radius closes 16% of its distance per 60 Hz frame

/** `list[i]`; an index outside the list is a RangeError, not an undefined to trip over later. */
function at<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new RangeError(`index ${i} is outside 0..${list.length - 1}`);
  return v;
}

/** A moving cell of the packing run. */
interface Body {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  r: number;
}

/** Two bodies that press on each other, the `hard` one never; `sep` breaks a tie between two on the same spot. */
interface Pair {
  a: Body;
  b: Body;
  hard: boolean;
  sep: number;
}

/** Pulls each body towards the centre, with the speed capped, and moves it. */
function drift(ns: Body[], gx: number, gy: number) {
  for (const n of ns) {
    n.vx += (gx - n.x) * GRAVITY;
    n.vy += (gy - n.y) * GRAVITY;
    const v = Math.hypot(n.vx, n.vy);
    if (v > 14) {
      n.vx *= 14 / v;
      n.vy *= 14 / v;
    }
    n.px = n.x;
    n.py = n.y;
    n.x += n.vx;
    n.y += n.vy;
  }
}

/** Pushes two overlapping bodies apart, the smaller one further. */
function press({ a, b, hard, sep }: Pair) {
  let dx = b.x - a.x,
    dy = b.y - a.y,
    d = Math.hypot(dx, dy);
  if (d < 0.01) {
    dx = 0.01 * sep;
    dy = 0.01;
    d = Math.hypot(dx, dy);
  }
  const min = (a.r + b.r) * (hard ? 1 : 1 - SQUISH) + GAP;
  if (d >= min) return;
  const ov = (min - d) * 0.6,
    wa = (b.r * b.r) / (a.r * a.r + b.r * b.r + 1e-6);
  a.x -= (dx / d) * ov * wa;
  a.y -= (dy / d) * ov * wa;
  b.x += (dx / d) * ov * (1 - wa);
  b.y += (dy / d) * ov * (1 - wa);
}

/**
 * Packs one cell per value around the fit box's centre, the first at the middle. Neighbours press into each other a
 * little, except into the `hard` cell, which stays a whole circle so a round block can stand in for it.
 */
export function layoutCells(values: number[], fit: Box, hard = 0): CellLayout {
  const raw = values.map((v) => Math.max(v, 0) ** EXP);
  const R = Math.sqrt(raw.reduce((a, b) => a + b * b, 0) / DENSITY) || 1,
    k = (Math.min(fit.w, fit.h) / 2 - PAD - 4) / R,
    gx = fit.x + fit.w / 2,
    gy = fit.y + fit.h / 2;
  const ns: Body[] = raw.map((v, j) => {
    const a = j * 2.39996,
      d = Math.sqrt(j) * R * k * 0.3,
      x = gx + Math.cos(a) * d,
      y = gy + Math.sin(a) * d;
    return { x, y, px: x, py: y, vx: 0, vy: 0, r: Math.max(MIN_R, v * k) };
  });
  const pairs = ns.flatMap((a, i) =>
    ns.slice(i + 1).map((b, o) => ({
      a,
      b,
      hard: i === hard || i + 1 + o === hard,
      sep: -(o + 1),
    })),
  );
  for (let step = 0; step < 700; step++) {
    drift(ns, gx, gy);
    for (let it = 0; it < 3; it++) pairs.forEach(press);
    for (const n of ns) {
      n.vx = (n.x - n.px) * 0.8;
      n.vy = (n.y - n.py) * 0.8;
      if (Math.hypot(n.vx, n.vy) < 0.04) n.vx = n.vy = 0;
    }
  }
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const n of ns) {
    x0 = Math.min(x0, n.x - n.r - PAD);
    x1 = Math.max(x1, n.x + n.r + PAD);
    y0 = Math.min(y0, n.y - n.r - PAD);
    y1 = Math.max(y1, n.y + n.r + PAD);
  }
  const s = Math.min(1, (fit.w - 8) / (x1 - x0), (fit.h - 8) / (y1 - y0));
  return {
    nodes: ns.map(({ x, y, r }) => ({ x, y, r })),
    cam: {
      s,
      x: fit.x + fit.w / 2 - (s * (x0 + x1)) / 2,
      y: fit.y + fit.h / 2 - (s * (y0 + y1)) / 2,
    },
  };
}

type Pt = [number, number];
interface Disc {
  x: number;
  y: number;
  r: number;
}

// the cell's circle, cut at the power bisector with each neighbour less half the gap, smoothed twice
function shapeOf(n: Disc, near: Disc[]) {
  const cut = Array.from({ length: ANGLES }, (_, i) => {
    const th = (i / ANGLES) * Math.PI * 2,
      ux = Math.cos(th),
      uy = Math.sin(th);
    let best = n.r;
    for (const m of near) {
      const dx = m.x - n.x,
        dy = m.y - n.y,
        ud = ux * dx + uy * dy;
      if (ud <= 0) continue;
      const dd = Math.hypot(dx, dy),
        s = (dd * dd + n.r * n.r - m.r * m.r) / (2 * dd) - GAP / 2;
      best = Math.min(best, (s * dd) / ud);
    }
    return Math.max(0, best);
  });
  // a ring: the angle after the last is the first
  const blur = (t: number[]) =>
    t.map((_, i) => {
      let s = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) s += at(t, (i + k + ANGLES) % ANGLES);
      return Math.min(s / (2 * SMOOTH + 1), n.r);
    });
  const reach = blur(blur(cut));
  const pts = reach.map((v, i): Pt => {
    const th = (i / ANGLES) * Math.PI * 2;
    return [n.x + Math.cos(th) * v, n.y + Math.sin(th) * v];
  });
  return { pts, rm: reach.reduce((a, b) => a + b, 0) / ANGLES };
}

// a closed Catmull-Rom curve through the points
function pathOf(p: Pt[]) {
  const N = p.length,
    f = (v: number) => v.toFixed(1);
  let d = `M${f(at(p, 0)[0])},${f(at(p, 0)[1])}`;
  for (let i = 0; i < N; i++) {
    const p0 = at(p, (i - 1 + N) % N),
      p1 = at(p, i),
      p2 = at(p, (i + 1) % N),
      p3 = at(p, (i + 2) % N);
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d + "Z";
}

// mono 14px is about 8.4px a character; a label line must fit in ~1.65 x the cell's mean radius
const fits = (s: string, rm: number) => s.length * 8.4 <= rm * 1.65;
const smooth = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** What a cell draws unless it is a ghost: its shape, its two-line label, and a chip with the favicon. */
interface Art {
  shape: SVGPathElement;
  text: SVGTextElement;
  name: SVGTSpanElement;
  share: SVGTSpanElement;
  chip: { box: SVGRectElement; img: SVGImageElement } | null;
}

interface CellNode extends Disc {
  /** The full radius, and the one it is moving to. */
  base: number;
  tr: number;
  spec: CellSpec;
  g: SVGGElement;
  rim: SVGCircleElement;
  mem: SVGCircleElement;
  art: Art | null;
}

interface Swell {
  t0: number;
  ms: number;
  from: number;
  to: number;
  done?: () => void;
}

/** What moves after the mount: the membrane's flood, a swell in progress, and the animation frame. */
interface Anim {
  flood: number;
  swelling: Swell | null;
  raf: number;
  last: number;
}

interface CellsOptions {
  layout: CellLayout;
  cells: CellSpec[];
  /** px per world unit. */
  unit: number;
  stage: { w: number; h: number };
  /** "grown" is every cell at full size, "empty" every cell at nothing (`size` grows them). */
  start: "grown" | "empty" | "flooded";
}

const NS = "http://www.w3.org/2000/svg";

function mk<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  name: K,
  attrs: Record<string, string | number>,
  into?: Element,
): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  into?.append(e);
  return e;
}

/** The goo filter: a blur, then a contrast that turns it back into a sharp edge. The region is the stage in world units. */
function addGoo(doc: Document, defs: Element, id: string, o: CellsOptions, k: number) {
  const { cam } = o.layout,
    vw = o.stage.w / k,
    vh = o.stage.h / k;
  const f = mk(
    doc,
    "filter",
    {
      id: `${id}-goo`,
      filterUnits: "userSpaceOnUse",
      x: -cam.x / cam.s - vw * 0.1,
      y: -cam.y / cam.s - vh * 0.1,
      width: vw * 1.2,
      height: vh * 1.2,
    },
    defs,
  );
  mk(doc, "feGaussianBlur", { in: "SourceGraphic", stdDeviation: GOO, result: "b" }, f);
  mk(
    doc,
    "feColorMatrix",
    { in: "b", mode: "matrix", values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11" },
    f,
  );
}

/** Adds a diagonal-line pattern to `defs` per call and returns the paint that fills with it. */
function hatchMaker(doc: Document, defs: Element, id: string) {
  let hatches = 0;
  return (base: string, line: string, op: number) => {
    const hid = `${id}-h${hatches++}`;
    const p = mk(
      doc,
      "pattern",
      {
        id: hid,
        width: 9,
        height: 9,
        patternUnits: "userSpaceOnUse",
        patternTransform: "rotate(45)",
      },
      defs,
    );
    mk(doc, "rect", { width: 9, height: 9, fill: base }, p);
    mk(doc, "rect", { width: 2, height: 9, fill: line, opacity: op }, p);
    return `url(#${hid})`;
  };
}

interface Layers {
  rim: Element;
  mem: Element;
  cells: Element;
}

function buildNode(
  doc: Document,
  p: Disc,
  spec: CellSpec,
  start: CellsOptions["start"],
  layers: Layers,
  hatch: ReturnType<typeof hatchMaker>,
): CellNode {
  const g = mk(doc, "g", { class: "cell" }, layers.cells);
  const r0 = start === "grown" || (start === "flooded" && spec.ghost) ? p.r : 0;
  const node: CellNode = {
    ...p,
    base: p.r,
    tr: r0,
    r: r0,
    spec,
    g,
    rim: mk(doc, "circle", { cx: p.x, cy: p.y }, layers.rim),
    mem: mk(doc, "circle", { cx: p.x, cy: p.y }, layers.mem),
    art: null,
  };
  if (spec.ghost) return node;
  const shape = mk(
    doc,
    "path",
    {
      class: "shape",
      fill: spec.hatch ? hatch(spec.fill, spec.hatch[0], spec.hatch[1]) : spec.fill,
    },
    g,
  );
  const chip = spec.fav
    ? {
        box: mk(doc, "rect", { class: "chip", width: 34, height: 34, rx: 7 }, g),
        img: mk(doc, "image", { href: spec.fav, width: 22, height: 22 }, g),
      }
    : null;
  const text = mk(doc, "text", { class: "label", "text-anchor": "middle", fill: spec.ink }, g);
  const name = mk(doc, "tspan", {}, text);
  const share = mk(doc, "tspan", { class: "s", x: 0, y: 0 }, text);
  share.textContent = spec.share;
  node.art = { shape, text, name, share, chip };
  return node;
}

/** Places a cell's label and chip on the shape's centre, and shows each only where it fits and the cell has grown. */
function placeLabel(n: CellNode, art: Art, pts: Pt[], rm: number) {
  let cx = 0,
    cy = 0;
  for (const [x, y] of pts) {
    cx += x;
    cy += y;
  }
  cx /= pts.length;
  cy /= pts.length;
  const whole = n.spec.label,
    short = whole.slice(whole.lastIndexOf("/") + 1),
    name = fits(whole, rm) ? whole : fits(short, rm) ? short : null;
  const settled = n.r > n.base * 0.8;
  art.name.textContent = name ?? "";
  art.name.setAttribute("x", cx.toFixed(1));
  art.name.setAttribute("y", (cy - 1).toFixed(1));
  art.share.setAttribute("x", cx.toFixed(1));
  art.share.setAttribute("y", (cy + 16).toFixed(1));
  art.text.style.opacity = name && rm > 24 && settled ? "1" : "0";
  if (art.chip) {
    const ok = rm > 70 && settled ? "1" : "0";
    art.chip.box.setAttribute("x", (cx - 17).toFixed(1));
    art.chip.box.setAttribute("y", (cy - 58).toFixed(1));
    art.chip.img.setAttribute("x", (cx - 11).toFixed(1));
    art.chip.img.setAttribute("y", (cy - 52).toFixed(1));
    art.chip.box.style.opacity = art.chip.img.style.opacity = ok;
  }
}

/** Sets every cell's membrane radii, then redraws the shape and label of each one that is visible. */
function render(nodes: CellNode[], flood: number) {
  const live = nodes.filter((n) => n.r > 0.3);
  for (const n of nodes) {
    const vis = n.r > 0.3,
      grow = Math.min(1, n.r / 14);
    n.rim.setAttribute("r", ((vis ? n.r + PAD * grow : 0) + flood).toFixed(2));
    n.mem.setAttribute("r", ((vis ? Math.max(0, n.r + (PAD - RIM) * grow) : 0) + flood).toFixed(2));
    const { art } = n;
    if (!art) continue;
    if (!vis) {
      art.shape.setAttribute("d", "");
      n.g.style.opacity = "0";
      continue;
    }
    n.g.style.opacity = "";
    const near = live.filter(
      (m) =>
        m !== n &&
        Math.abs(m.x - n.x) < n.r + m.r + GAP + 2 &&
        Math.hypot(m.x - n.x, m.y - n.y) < n.r + m.r + GAP + 2,
    );
    const { pts, rm } = shapeOf(n, near);
    art.shape.setAttribute("d", pathOf(pts));
    placeLabel(n, art, pts, rm);
  }
}

/** One animation frame: the radii close in on their targets, and the flood follows the clock. True while anything moves. */
function advance(nodes: CellNode[], anim: Anim, now: number) {
  const dt = Math.min(64, now - (anim.last || now)),
    a = 1 - Math.exp(-dt / TAU);
  anim.last = now;
  let moving = false;
  for (const n of nodes) {
    if (n.r === n.tr) continue;
    n.r += (n.tr - n.r) * a;
    if (Math.abs(n.tr - n.r) < 0.3) n.r = n.tr;
    else moving = true;
  }
  const sw = anim.swelling;
  if (sw) {
    // the flood runs on the clock, so a slow frame rate still lands on time
    const t = Math.min(1, (now - sw.t0) / sw.ms);
    anim.flood = sw.from + (sw.to - sw.from) * smooth(t);
    if (t >= 1) {
      anim.swelling = null;
      sw.done?.();
    } else moving = true;
  }
  return moving;
}

let mounts = 0;

export type Cells = ReturnType<typeof mountCells>;

/**
 * Draws a layout into a new SVG in `parent`. `start` is "grown" for every cell at full size, "empty" for every cell at
 * nothing (`size` grows them), or "flooded" for only the ghosts, under a membrane that covers the stage.
 */
export function mountCells(parent: HTMLElement, o: CellsOptions) {
  const doc = parent.ownerDocument,
    id = `wrapped-cells-${++mounts}`,
    { cam } = o.layout,
    k = o.unit * cam.s;
  const svg = mk(doc, "svg", { class: "cc", "aria-hidden": "true" });
  svg.classList.toggle("flood", o.start === "flooded");
  const defs = mk(doc, "defs", {}, svg);
  addGoo(doc, defs, id, o, k);
  const hatch = hatchMaker(doc, defs, id);
  const view = mk(
    doc,
    "g",
    {
      transform: `translate(${(cam.x * o.unit).toFixed(2)} ${(cam.y * o.unit).toFixed(2)}) scale(${k.toFixed(5)})`,
    },
    svg,
  );
  const layers = {
    rim: mk(doc, "g", { class: "rim", filter: `url(#${id}-goo)` }, view),
    mem: mk(doc, "g", { class: "mem", filter: `url(#${id}-goo)` }, view),
    cells: mk(doc, "g", {}, view),
  };
  const nodes = o.layout.nodes.map((p, i) =>
    buildNode(doc, p, at(o.cells, i), o.start, layers, hatch),
  );
  const full = () => Math.hypot(o.stage.w, o.stage.h) / k;
  const anim: Anim = { flood: o.start === "flooded" ? full() : 0, swelling: null, raf: 0, last: 0 };

  function tick(now: number) {
    anim.raf = 0;
    if (!svg.isConnected) return;
    const moving = advance(nodes, anim, now);
    render(nodes, anim.flood);
    if (moving) wake();
  }
  function wake() {
    if (!anim.raf) anim.raf = requestAnimationFrame(tick);
  }
  render(nodes, anim.flood);
  parent.append(svg);

  return {
    svg,
    count: nodes.length,
    /** Each cell's distance from cell `from`, 0 to 1 at the farthest. */
    distances(from: number) {
      if (nodes.length === 0) return [];
      const c = at(nodes, from),
        d = nodes.map((n) => Math.hypot(n.x - c.x, n.y - c.y)),
        far = Math.max(...d, 1);
      return d.map((v) => v / far);
    },
    /** Sends cell `i` to its full size, or to nothing. */
    size(i: number, on: boolean) {
      const n = at(nodes, i);
      n.tr = on ? n.base : 0;
      anim.last = 0;
      wake();
    },
    /** Swells the membrane over the whole stage, or drains it back, in `ms`. */
    swell(on: boolean, ms: number, done?: () => void) {
      anim.swelling = { t0: performance.now(), ms, from: anim.flood, to: on ? full() : 0, done };
      anim.last = 0;
      wake();
    },
    /** The membrane in slide 8's orange, or back in the paper greys. */
    tint(on: boolean) {
      svg.classList.toggle("flood", on);
    },
    highlight(i: number | null) {
      nodes.forEach((n, j) => n.g.classList.toggle("hl", j === i));
    },
    destroy() {
      cancelAnimationFrame(anim.raf);
      anim.raf = 0;
      svg.remove();
    },
  };
}
