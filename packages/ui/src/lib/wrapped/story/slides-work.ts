import { type CellSpec, layoutCells } from "../cells.ts";
import { fill } from "../copy.ts";
import { HARNESS_NAMES as HARNESS, modelName, provider } from "../share-input.ts";
import { comma, type Ctx, esc, fPct, fRate, logo, nm } from "./state.ts";
import { col, P } from "./style.ts";
import { fTok, popRow } from "./text.ts";

// 7 — projects as cells, one per project and named: the top one sits in the middle as a round block (it becomes
// the top Models bar), the rest are drawn by the cell layer; projects past the list share one "N more" cell
export function projectsSlide(st: Ctx) {
  const { D, COPY, W, H, CW, CH, U } = st;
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
}

// 8 — models: the top project's cell becomes the top row; the other rows grow out of the left edge, top to bottom
export function modelsSlide(st: Ctx) {
  const { D, COPY, CW, U } = st;
  const C = COPY.slides.models;
  // shares from raw tokens: core rounds them, and 99.999% must not read 100%
  const raw = (m: (typeof D.models)[number]) =>
    D.totals.tokens ? m.tokens / D.totals.tokens : m.share;
  const ms = [...D.models].sort((a, b) => b.share - a.share),
    top = ms.slice(0, 5),
    rest = 1 - top.reduce((a, m) => a + raw(m), 0);
  const rows: [string, number, string | null][] = top.map((m) => [
    `${logo(st, provider(m.model))}${nm(modelName(m.model))}`,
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
}

// 8b — tone: the model rows turn red and re-measure, now one per harness by the share of its sessions with a yell
export function toneSlide(st: Ctx) {
  const { D, COPY } = st;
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
      html: `${logo(st, h)}${nm(HARNESS[h] || h)}<b>${fRate(rate)}</b>`,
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
}
