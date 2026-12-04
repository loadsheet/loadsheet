import { fill } from "../copy.ts";
import { fmtSpan } from "../share-input.ts";
import { esc } from "../../ui.ts";
import { comma, type Ctx, dayAxis, fDur, fPct, longDate, need, tokUnit, weekday } from "./state.ts";
import { col, P } from "./style.ts";
import type { BarHit, BlockSpec, Grid, Slide, TextItem } from "./types.ts";

// 5 — busiest day: the dollars column narrows into the orange bar; the other days rise from the floor, rippling out from it
export function busiestSlide(st: Ctx): Slide {
  const { D, COPY, BUSY_I, DAY_IDS } = st;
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
    blocks: Record<string, BlockSpec> = {},
    text: TextItem[] = [],
    // hover or focus a day: its numbers, and its top agents and models when the build found them.
    // The target is the bar itself; a near-zero bar's target grows upward to a minimum height so it stays hoverable
    hits: BarHit[] = [],
    bi = BUSY_I;
  days.forEach((d, i) => {
    const id = need(DAY_IDS[i]),
      top = i === bi,
      v = d.tokens / max,
      r: Grid = [x0 + i * slot, base - Math.max(v, 0.012) * maxH, slot, Math.max(v, 0.012) * maxH];
    hits.push({ id, r, gap: 5, minH: 20, day: d });
    blocks[id] = {
      r,
      c: top ? "mcp2" : "instr2",
      rad: 3,
      gap: 5,
      z: top ? 3 : 2,
      from: top ? "e" : "bottom",
      delay: top ? 0 : 60 + Math.abs(i - bi) * 13,
      acc: top ? { t: "circle", c: "paper", s: 0.7, at: [0.5, 0] } : null,
    };
  });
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
}

// 6b — together: the same day bars, now each day's most agents at once; the day with the record in orange
export function togetherSlide(st: Ctx): Slide {
  const { D, COPY, DAY_IDS } = st;
  const C = COPY.slides.together,
    T = need(D.together);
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
  const blocks: Record<string, BlockSpec> = {},
    text: TextItem[] = [];
  vals.forEach((val, i) => {
    const v = val / max;
    blocks[need(DAY_IDS[i])] = {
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
    ...dayAxis(x0, span, slot, base + 0.12, days, ri, need(days[ri]).day),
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
}

// 6 — rhythm: the day columns re-pack into a weekday x hour grid of requests
export function rhythmSlide(st: Ctx): Slide {
  const { D, COPY, N, DAY_IDS } = st;
  const C = COPY.slides.rhythm,
    Rh = need(D.rhythm),
    R = Rh.requests;
  const flat = R.flat(),
    max = Math.max(...flat),
    total = flat.reduce((a, b) => a + b, 0);
  const byHour = Array.from({ length: 24 }, (_, h) => R.reduce((a, row) => a + need(row[h]), 0)),
    byDay = R.map((row) => row.reduce((a, b) => a + b, 0)),
    dayTotal = (i: number) => need(byDay[i]);
  const bh = byHour.indexOf(Math.max(...byHour)),
    bd = byDay.indexOf(Math.max(...byDay));
  const act = Object.values(Rh.activeHoursPerDay),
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
  const blocks: Record<string, BlockSpec> = {},
    text: TextItem[] = [];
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
    share: fPct(dayTotal(bd) / total),
    weekend: fPct((dayTotal(5) + dayTotal(6)) / total),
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
          (N >= 7 || (i !== 1 && i !== 2)) && !(i === 2 && bd >= 5 && dayTotal(11 - bd) === 0),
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
}

// 6c — turns: the grid collapses into nine bars of how long a turn took; the median's bar is the orange one
export function turnsSlide(st: Ctx): Slide {
  const { D, COPY, DAY_IDS } = st;
  const C = COPY.slides.turns,
    T = need(D.turnLengths);
  const bs = T.buckets,
    max = Math.max(...bs.map((b) => b.n), 1),
    total = bs.reduce((a, b) => a + b.n, 0);
  // the bucket the median turn falls in
  let acc = 0,
    mi = 0;
  for (const [i, b] of bs.entries()) {
    acc += b.n;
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
  const blocks: Record<string, BlockSpec> = {},
    text: TextItem[] = [];
  bs.forEach((b, i) => {
    const v = b.n / max,
      id = i === mi ? "e" : need(others[i]);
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
}
