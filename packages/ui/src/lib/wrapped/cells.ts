/**
 * The projects slide's cell chart: one cell per project, its area following its share. A short physics run packs the
 * cells into a cluster once; each cell is drawn as its circle cut by the power bisectors with its neighbours, over a
 * gooey membrane. After the layout only the radii and the membrane's flood move.
 *
 * World units are stage units (px / U), so the cluster keeps its look on every screen size.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CellLayout {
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
  const ns = raw.map((v, j) => {
    const a = j * 2.39996,
      d = Math.sqrt(j) * R * k * 0.3,
      x = gx + Math.cos(a) * d,
      y = gy + Math.sin(a) * d;
    return { x, y, px: x, py: y, vx: 0, vy: 0, r: Math.max(MIN_R, v * k) };
  });
  for (let step = 0; step < 700; step++) {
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
    for (let it = 0; it < 3; it++)
      for (let i = 0; i < ns.length; i++)
        for (let j = i + 1; j < ns.length; j++) {
          const a = ns[i]!,
            b = ns[j]!;
          let dx = b.x - a.x,
            dy = b.y - a.y,
            d = Math.hypot(dx, dy);
          if (d < 0.01) {
            dx = 0.01 * (i - j);
            dy = 0.01;
            d = Math.hypot(dx, dy);
          }
          const min = (a.r + b.r) * (i === hard || j === hard ? 1 : 1 - SQUISH) + GAP;
          if (d >= min) continue;
          const ov = (min - d) * 0.6,
            wa = (b.r * b.r) / (a.r * a.r + b.r * b.r + 1e-6);
          a.x -= (dx / d) * ov * wa;
          a.y -= (dy / d) * ov * wa;
          b.x += (dx / d) * ov * (1 - wa);
          b.y += (dy / d) * ov * (1 - wa);
        }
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
  const t = new Float64Array(ANGLES);
  for (let i = 0; i < ANGLES; i++) {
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
    t[i] = Math.max(0, best);
  }
  let a = t,
    b = new Float64Array(ANGLES);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < ANGLES; i++) {
      let s = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) s += a[(i + k + ANGLES) % ANGLES]!;
      b[i] = Math.min(s / (2 * SMOOTH + 1), n.r);
    }
    [a, b] = [b, a];
  }
  const pts: Pt[] = [];
  let mean = 0;
  for (let i = 0; i < ANGLES; i++) {
    const th = (i / ANGLES) * Math.PI * 2;
    pts.push([n.x + Math.cos(th) * a[i]!, n.y + Math.sin(th) * a[i]!]);
    mean += a[i]!;
  }
  return { pts, rm: mean / ANGLES };
}

// a closed Catmull-Rom curve through the points
function pathOf(p: Pt[]) {
  const N = p.length,
    f = (v: number) => v.toFixed(1);
  let d = `M${f(p[0]![0])},${f(p[0]![1])}`;
  for (let i = 0; i < N; i++) {
    const p0 = p[(i - 1 + N) % N]!,
      p1 = p[i]!,
      p2 = p[(i + 1) % N]!,
      p3 = p[(i + 2) % N]!;
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d + "Z";
}

// mono 14px is about 8.4px a character; a label line must fit in ~1.65 x the cell's mean radius
const fits = (s: string, rm: number) => s.length * 8.4 <= rm * 1.65;
const smooth = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

let mounts = 0;

export type Cells = ReturnType<typeof mountCells>;

/**
 * Draws a layout into a new SVG in `parent`. `start` is "grown" for every cell at full size, "empty" for every cell at
 * nothing (`size` grows them), or "flooded" for only the ghosts, under a membrane that covers the stage.
 */
export function mountCells(
  parent: HTMLElement,
  o: {
    layout: CellLayout;
    cells: CellSpec[];
    /** px per world unit. */
    unit: number;
    stage: { w: number; h: number };
    start: "grown" | "empty" | "flooded";
  },
) {
  const doc = parent.ownerDocument,
    NS = "http://www.w3.org/2000/svg",
    id = `wrapped-cells-${++mounts}`,
    { cam } = o.layout,
    U = o.unit;
  const mk = (name: string, attrs: Record<string, string | number>, into?: Element) => {
    const e = doc.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, String(attrs[k]));
    into?.append(e);
    return e;
  };
  const svg = mk("svg", { class: "cc", "aria-hidden": "true" }) as SVGSVGElement;
  svg.classList.toggle("flood", o.start === "flooded");
  const defs = mk("defs", {}, svg);
  // the filter region in world units: the stage, with a margin
  const k = U * cam.s,
    vw = o.stage.w / k,
    vh = o.stage.h / k;
  const f = mk(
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
  mk("feGaussianBlur", { in: "SourceGraphic", stdDeviation: GOO, result: "b" }, f);
  mk(
    "feColorMatrix",
    { in: "b", mode: "matrix", values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11" },
    f,
  );
  let hatches = 0;
  const hatch = (base: string, line: string, op: number) => {
    const hid = `${id}-h${hatches++}`;
    const p = mk(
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
    mk("rect", { width: 9, height: 9, fill: base }, p);
    mk("rect", { width: 2, height: 9, fill: line, opacity: op }, p);
    return `url(#${hid})`;
  };
  const view = mk(
    "g",
    {
      transform: `translate(${(cam.x * U).toFixed(2)} ${(cam.y * U).toFixed(2)}) scale(${k.toFixed(5)})`,
    },
    svg,
  );
  const rimG = mk("g", { class: "rim", filter: `url(#${id}-goo)` }, view),
    memG = mk("g", { class: "mem", filter: `url(#${id}-goo)` }, view),
    cellsG = mk("g", {}, view);

  const nodes = o.layout.nodes.map((p, i) => {
    const d = o.cells[i]!,
      g = mk("g", { class: "cell" }, cellsG);
    const r0 = o.start === "grown" || (o.start === "flooded" && d.ghost) ? p.r : 0;
    const n = {
      ...p,
      base: p.r,
      tr: r0,
      r: r0,
      d,
      g,
      rimC: mk("circle", { cx: p.x, cy: p.y }, rimG),
      memC: mk("circle", { cx: p.x, cy: p.y }, memG),
      shape: d.ghost
        ? null
        : mk(
            "path",
            { class: "shape", fill: d.hatch ? hatch(d.fill, d.hatch[0], d.hatch[1]) : d.fill },
            g,
          ),
      chip: null as Element | null,
      img: null as Element | null,
      text: null as Element | null,
      t1: null as Element | null,
    };
    if (!d.ghost) {
      if (d.fav) {
        n.chip = mk("rect", { class: "chip", width: 34, height: 34, rx: 7 }, g);
        n.img = mk("image", { href: d.fav, width: 22, height: 22 }, g);
      }
      n.text = mk("text", { class: "label", "text-anchor": "middle", fill: d.ink }, g);
      n.t1 = mk("tspan", {}, n.text);
      const t2 = mk("tspan", { class: "s", x: 0, y: 0 }, n.text);
      t2.textContent = d.share;
    }
    return n;
  });
  let flood = o.start === "flooded" ? full() : 0,
    swelling: { t0: number; ms: number; from: number; to: number; done?: () => void } | null = null,
    raf = 0,
    last = 0;

  function full() {
    return Math.hypot(o.stage.w, o.stage.h) / k;
  }
  function render() {
    const live = nodes.filter((n) => n.r > 0.3);
    for (const n of nodes) {
      const vis = n.r > 0.3,
        grow = Math.min(1, n.r / 14);
      n.rimC.setAttribute("r", ((vis ? n.r + PAD * grow : 0) + flood).toFixed(2));
      n.memC.setAttribute(
        "r",
        ((vis ? Math.max(0, n.r + (PAD - RIM) * grow) : 0) + flood).toFixed(2),
      );
      if (!n.shape) continue;
      if (!vis) {
        n.shape.setAttribute("d", "");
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
      n.shape.setAttribute("d", pathOf(pts));
      let cx = 0,
        cy = 0;
      for (const [x, y] of pts) {
        cx += x;
        cy += y;
      }
      cx /= pts.length;
      cy /= pts.length;
      const whole = n.d.label,
        short = whole.split("/").pop()!,
        name = fits(whole, rm) ? whole : fits(short, rm) ? short : null;
      const settled = n.r > n.base * 0.8;
      n.t1!.textContent = name || "";
      n.t1!.setAttribute("x", cx.toFixed(1));
      n.t1!.setAttribute("y", (cy - 1).toFixed(1));
      const t2 = n.t1!.nextSibling as Element;
      t2.setAttribute("x", cx.toFixed(1));
      t2.setAttribute("y", (cy + 16).toFixed(1));
      (n.text as SVGElement).style.opacity = name && rm > 24 && settled ? "1" : "0";
      if (n.chip) {
        const ok = rm > 70 && settled ? "1" : "0";
        n.chip.setAttribute("x", (cx - 17).toFixed(1));
        n.chip.setAttribute("y", (cy - 58).toFixed(1));
        n.img!.setAttribute("x", (cx - 11).toFixed(1));
        n.img!.setAttribute("y", (cy - 52).toFixed(1));
        (n.chip as SVGElement).style.opacity = (n.img as SVGElement).style.opacity = ok;
      }
    }
  }
  function tick(now: number) {
    raf = 0;
    if (!svg.isConnected) return;
    const dt = Math.min(64, now - (last || now)),
      a = 1 - Math.exp(-dt / TAU);
    last = now;
    let moving = false;
    for (const n of nodes) {
      if (n.r === n.tr) continue;
      n.r += (n.tr - n.r) * a;
      if (Math.abs(n.tr - n.r) < 0.3) n.r = n.tr;
      else moving = true;
    }
    if (swelling) {
      // the flood runs on the clock, so a slow frame rate still lands on time
      const sw = swelling,
        t = Math.min(1, (now - sw.t0) / sw.ms);
      flood = sw.from + (sw.to - sw.from) * smooth(t);
      if (t >= 1) {
        swelling = null;
        sw.done?.();
      } else moving = true;
    }
    render();
    if (moving) wake();
  }
  function wake() {
    if (!raf) raf = requestAnimationFrame(tick);
  }
  render();
  parent.append(svg);

  return {
    svg,
    count: nodes.length,
    /** Each cell's distance from cell `from`, 0 to 1 at the farthest. */
    distances(from: number) {
      const c = nodes[from]!,
        d = nodes.map((n) => Math.hypot(n.x - c.x, n.y - c.y)),
        far = Math.max(...d, 1);
      return d.map((v) => v / far);
    },
    /** Sends cell `i` to its full size, or to nothing. */
    size(i: number, on: boolean) {
      const n = nodes[i]!;
      n.tr = on ? n.base : 0;
      last = 0;
      wake();
    },
    /** Swells the membrane over the whole stage, or drains it back, in `ms`. */
    swell(on: boolean, ms: number, done?: () => void) {
      swelling = { t0: performance.now(), ms, from: flood, to: on ? full() : 0, done };
      last = 0;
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
      cancelAnimationFrame(raf);
      raf = 0;
      svg.remove();
    },
  };
}
