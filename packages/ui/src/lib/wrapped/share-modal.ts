/**
 * The share dialog, three numbered steps: pick one of three cards drawn on a canvas (its items behind "What's on it"),
 * copy the image, post it. Self-contained, so any page with Wrapped's data can mount it. Nothing is uploaded.
 */

import { fill } from "./copy.ts";

/** What the card shows: numbers raw, names already formatted for display. */
export interface ShareInput {
  /** The window's length in days. */
  days: number;
  /** Tokens in the window. */
  tokens: number;
  /** The value at public API prices, or null. */
  usd: number | null;
  /** The top model; `logo` is monochrome SVG markup or null. */
  topModel: { name: string; share: number; logo: string | null } | null;
  /** The headline harness's setup figures; null leaves out the Setup card. */
  setup: {
    harness: string;
    unusedSkills: number;
    installedSkills: number;
    backPerChat: number;
    favoriteSkill: { name: string; uses: number } | null;
  } | null;
  /** Requests per weekday (Monday first) and hour, 7 arrays of 24; null leaves out the Rhythm card. */
  heat: number[][] | null;
  /** Mean hours a day the agents ran, or null. */
  hoursPerDay: number | null;
  /** All agent sessions' working time added up, formatted ("212 days"), or null. */
  agentTime: string | null;
}

export type ShareModal = ReturnType<typeof mountShareModal>;

/** Mounts the dialog in `root`, hidden until `open()`; `copy` is Wrapped's COPY.share. */
export function mountShareModal(root: HTMLElement, input: ShareInput, copy: any) {
  const T = copy,
    K = copy.card;
  const esc = (s: unknown) =>
    String(s).replace(
      /[&<>"]/g,
      (ch) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[ch]!,
    );
  const W = 1200,
    H = 675,
    SCALE = 2,
    THUMB = 0.6;
  const SITE = "https://loadsheet.dev/wrapped",
    CMD = "npx loadsheet wrapped";
  const P = {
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
    empty: "#e6e4dc",
  } as const;
  const PIXEL = '"Geist Pixel Square","Geist Mono",monospace',
    SANS = "Geist,ui-sans-serif,system-ui,sans-serif",
    MONO = '"Geist Mono",ui-monospace,monospace';

  /* ---------- numbers ---------- */
  const trim = (s: string) => s.replace(/\.?0+$/, "");
  const short = (n: number) =>
    n >= 1e9
      ? trim((n / 1e9).toFixed(2)) + "B"
      : n >= 1e6
        ? trim((n / 1e6).toFixed(1)) + "M"
        : n >= 1e3
          ? trim((n / 1e3).toFixed(1)) + "k"
          : String(Math.round(n));
  const int = (n: number) => Math.round(n).toLocaleString("en-US");
  const pct = (s: number) =>
    (s * 100 >= 10 ? Math.round(s * 100) : trim((s * 100).toFixed(1))) + "%";

  /* ---------- templates and their items ---------- */
  const TEMPLATES: Record<string, string[]> = {
    overview: ["days", "usd", "model"],
  };
  if (input.setup) TEMPLATES.setup = ["back", "favorite"];
  // no requests with a known hour: no heat map, so no Rhythm card
  if (input.heat) TEMPLATES.rhythm = ["hours", "agentTime"];
  const has: Record<string, boolean> = {
    days: true,
    usd: input.usd != null,
    model: !!input.topModel,
    back: !!input.setup,
    favorite: !!input.setup?.favoriteSkill,
    hours: input.hoursPerDay != null,
    agentTime: !!input.agentTime,
  };
  const state = {
    tpl: "overview",
    copied: false,
    show: Object.fromEntries(Object.keys(has).map((k) => [k, has[k]])) as Record<string, boolean>,
  };
  const on = (k: string) => !!(has[k] && state.show[k]);

  /* ---------- post text + intents: no numbers in the text, so the toggles stay the only thing that decides what is shared ---------- */
  const postText = () => fill(T.post, { cmd: CMD });
  const graphemes = (s: string) => [...new Intl.Segmenter().segment(s)].length;
  const intents = () => {
    const t = postText();
    return {
      x:
        "https://x.com/intent/tweet?text=" +
        encodeURIComponent(t) +
        "&url=" +
        encodeURIComponent(SITE),
      bluesky: "https://bsky.app/intent/compose?text=" + encodeURIComponent(t + " " + SITE),
      // the feed composer, unlike share-offsite, takes a pasted image
      linkedin:
        "https://www.linkedin.com/feed/?shareActive=true&text=" +
        encodeURIComponent(t + " " + SITE),
      xLength: t.length + 1 + 23,
      blueskyLength: graphemes(t + " " + SITE),
    };
  };

  /* ---------- DOM ---------- */
  root.classList.add("lss");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "lss-title");
  root.innerHTML = `<style>
.lss{--bg:${P.ink};--fg:${P.paper};--line:color-mix(in srgb,${P.paper} 26%,transparent);--hover:${P.dim};--sub:${P.h2};--mute:${P.h};--off:${P.dim};--knob:${P.h};--solid:${P.paper};--solid-fg:${P.ink};--solid-hover:#fff;--lock:${P.instr2};--focus:${P.skill2};--pick:${P.instr2};--card-edge:0 0 0 1px rgb(246 245 240/.08);--scrim:rgb(10 10 9/.72)}
@media (prefers-color-scheme:light){.lss{--bg:${P.paper};--fg:${P.ink};--line:color-mix(in srgb,${P.ink} 20%,transparent);--hover:#e8e6df;--sub:#55554f;--mute:#77776f;--off:#d9d7cf;--knob:#fff;--solid:${P.ink};--solid-fg:${P.paper};--solid-hover:#000;--lock:${P.instr};--focus:${P.skill};--pick:${P.instr};--card-edge:0 0 0 1px rgb(28 28 26/.1),0 12px 32px rgb(28 28 26/.12);--scrim:rgb(28 28 26/.5)}}
.lss{position:fixed;inset:0;z-index:100;background:var(--scrim);color:var(--fg);font-family:${SANS};-webkit-font-smoothing:antialiased;overflow:auto;display:grid;place-items:center;padding:24px;cursor:default;user-select:text;-webkit-user-select:text}
.lss[hidden],.lss [hidden]{display:none!important}
.lss *{box-sizing:border-box}
.lss-in{display:flex;flex-direction:column;gap:24px;width:100%;max-width:1180px;padding:28px;border-radius:16px;background:var(--bg);box-shadow:0 24px 80px rgb(0 0 0/.35)}
.lss-canvas{display:none}
.lss button{font:600 15px/1 ${SANS};letter-spacing:-.01em;color:inherit;background:none;border:1.5px solid var(--line);border-radius:8px;padding:12px 16px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:background-color .15s,border-color .15s,transform .1s}
.lss button:hover{border-color:var(--fg)}
.lss button:active{transform:scale(.97)}
.lss button:focus-visible,.lss-card:has(input:focus-visible),.lss input[type=checkbox]:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.lss button.solid{background:var(--solid);color:var(--solid-fg);border-color:var(--solid)}
.lss button.solid:hover{background:var(--solid-hover)}
.lss button svg{width:16px;height:16px;flex:none}
.lss-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.lss h2{margin:0;font-size:24px;font-weight:700;letter-spacing:-.04em;line-height:1.1;text-wrap:balance}
.lss-x{padding:8px!important;border-color:transparent!important}
.lss-x:hover{background:var(--hover)}
.lss-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.lss-steps>li{display:grid;grid-template-columns:28px minmax(0,1fr);column-gap:14px;position:relative;padding-bottom:24px}
.lss-steps>li:last-child{padding-bottom:0}
.lss-steps>li:not(:last-child)::before{content:"";position:absolute;left:13.25px;top:34px;bottom:6px;width:1.5px;border-radius:1px;background:var(--line)}
.lss-n{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font:600 13px/1 ${MONO};border:1.5px solid var(--line);color:var(--sub);transition:background-color .2s,border-color .2s,color .2s}
.lss-n i{font-style:normal}
.lss-n svg{display:none;width:14px;height:14px;stroke-width:2}
.lss [data-state=done]>.lss-n{background:${P.instr};border-color:${P.instr};color:${P.paper}}
.lss [data-state=done]>.lss-n i{display:none}
.lss [data-state=done]>.lss-n svg{display:block}
.lss [data-state=now]>.lss-n{background:var(--fg);border-color:var(--fg);color:var(--bg)}
.lss-st{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;margin-bottom:10px}
.lss h3{margin:0;font-size:16px;font-weight:600;line-height:1.2;letter-spacing:-.01em}
.lss [data-state=next] h3{opacity:.6}
.lss-pop{position:relative}
.lss button.sm{padding:6px 8px;font-size:13px;border-color:transparent;color:var(--sub)}
.lss button.sm:hover,.lss button.sm[aria-expanded=true]{background:var(--hover);color:var(--fg)}
.lss-popover{position:absolute;right:0;top:calc(100% + 6px);width:260px;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:8px 14px;box-shadow:0 12px 32px rgb(0 0 0/.4);z-index:2}
.lss-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;border:0;margin:0;padding:0}
.lss-card{display:flex;flex-direction:column;gap:10px;cursor:pointer;padding:8px;border-radius:12px;border:1.5px solid transparent;font-weight:600;transition:border-color .15s,background-color .15s}
@media (hover:hover){.lss-card:hover{background:var(--hover)}}
.lss-card:has(input:checked){border-color:var(--pick)}
.lss-card input{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}
.lss-thumb{display:block;width:100%;height:auto;aspect-ratio:16/9;border-radius:7px;background:${P.paper};box-shadow:var(--card-edge)}
.lss-acts{display:flex;gap:8px}
.lss-acts button,.lss-nets button{height:48px}
.lss-acts .solid{padding:0 24px;min-width:180px}
.lss-acts .icon{padding:0;width:48px}
.lss-nets{display:grid;grid-template-columns:repeat(3,150px);gap:8px}
.lss-rows{display:flex;flex-direction:column}
.lss-row{display:flex;align-items:center;gap:10px;padding:6px 0;min-height:34px;cursor:pointer;font-size:15px}
.lss-row.off{opacity:.4;cursor:default}
.lss-row .n{flex:1;min-width:0}
.lss input[type=checkbox]{appearance:none;-webkit-appearance:none;margin:0;flex:none;width:34px;height:20px;border-radius:10px;background:var(--off);position:relative;cursor:pointer;transition:background-color .15s}
.lss input[type=checkbox]::after{content:"";position:absolute;left:3px;top:3px;width:14px;height:14px;border-radius:50%;background:var(--knob);transition:transform .15s cubic-bezier(.2,.8,.2,1),background-color .15s}
.lss input[type=checkbox]:checked{background:${P.instr}}
.lss input[type=checkbox]:checked::after{transform:translateX(14px);background:${P.paper}}
.lss input[type=checkbox]:disabled{cursor:default}
.lss-toast{position:fixed;left:50%;bottom:32px;transform:translate(-50%,16px);opacity:0;background:var(--fg);color:var(--bg);font:600 15px/1.2 ${SANS};padding:14px 20px;border-radius:10px;pointer-events:none;transition:opacity .2s,transform .25s cubic-bezier(.2,.8,.2,1);z-index:2}
.lss-toast.on{opacity:1;transform:translate(-50%,0)}
@media (max-width:960px){.lss{padding:0;place-items:start stretch}.lss-in{padding:20px 16px;border-radius:0;min-height:100%}}
@media (max-width:640px){.lss-cards{gap:6px}.lss-card{padding:4px;gap:6px;font-size:13px}.lss-thumb{border-radius:4px}.lss-acts .solid{flex:1;min-width:0}.lss-nets{grid-template-columns:repeat(auto-fit,minmax(88px,1fr))}.lss-nets button{padding:0 4px;gap:6px;font-size:14px}}
@media (prefers-reduced-motion:reduce){.lss *{transition:none!important}}
</style>
<div class="lss-in">
  <div class="lss-head"><h2 id="lss-title">${esc(T.title)}</h2><button class="lss-x" type="button" data-act="close" aria-label="${esc(T.close)}">${ico("close")}</button></div>
  <canvas class="lss-canvas" width="${W * SCALE}" height="${H * SCALE}" aria-hidden="true"></canvas>
  <ol class="lss-steps">
    <li data-step="1"><span class="lss-n" aria-hidden="true"><i>1</i>${ico("check")}</span><div>
      <div class="lss-st"><h3 id="lss-pick">${esc(T.steps.pick)}</h3><span class="lss-pop"><button class="sm" type="button" data-act="items" aria-expanded="false" aria-controls="lss-items">${ico("sliders")}${esc(T.itemsLabel)}</button><div class="lss-popover" id="lss-items" hidden><div class="lss-rows" data-items></div></div></span></div>
      <fieldset class="lss-cards" aria-labelledby="lss-pick">${Object.keys(TEMPLATES)
        .map(
          (k) =>
            `<label class="lss-card"><input type="radio" name="lss-tpl" value="${k}"${k === state.tpl ? " checked" : ""}><canvas class="lss-thumb" data-thumb="${k}" width="${Math.round(W * THUMB)}" height="${Math.round(H * THUMB)}" aria-hidden="true"></canvas>${esc(T.templates[k].name)}</label>`,
        )
        .join("")}</fieldset>
    </div></li>
    <li data-step="2"><span class="lss-n" aria-hidden="true"><i>2</i>${ico("check")}</span><div>
      <div class="lss-st"><h3>${esc(T.steps.copy)}</h3></div>
      <div class="lss-acts"><button class="solid" type="button" data-act="copy"></button><button class="icon" type="button" data-act="download" aria-label="${esc(T.download)}">${ico("down")}</button></div>
    </div></li>
    <li data-step="3"><span class="lss-n" aria-hidden="true"><i>3</i>${ico("check")}</span><div>
      <div class="lss-st"><h3>${esc(T.steps.post)}</h3></div>
      <div class="lss-nets">${(["x", "linkedin", "bluesky"] as const)
        .map((n) => `<button type="button" data-act="${n}">${ico(n)}${esc(T.networks[n])}</button>`)
        .join("")}</div>
    </div></li>
  </ol>
</div>
<div class="lss-toast" role="status" aria-live="polite"></div>`;

  function ico(k: string) {
    const p = (
      {
        copy: '<rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/>',
        down: '<path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M2.5 13.5h11"/>',
        close: '<path d="m3.5 3.5 9 9m0-9-9 9"/>',
        check: '<path d="m3.5 8.5 3 3 6-7"/>',
        sliders:
          '<path d="M2.5 4.5h7m3 0h1m-11 7h1m3 0h7"/><circle cx="11" cy="4.5" r="1.5"/><circle cx="5" cy="11.5" r="1.5"/>',
        x: '<path fill="currentColor" stroke="none" d="M12.2 1.5h2.2L9.6 7l5.6 7.5h-4.4L7.4 10l-3.9 4.5H1.3l5.1-5.9L1 1.5h4.5l3.1 4.1Zm-.8 11.7h1.2L4.7 2.8H3.4Z"/>',
        bluesky:
          '<path fill="currentColor" stroke="none" d="M4.2 2.6C5.8 3.8 7.5 6.2 8 7.4c.5-1.2 2.2-3.6 3.8-4.8 1.2-.9 3.1-1.5 3.1.6 0 .4-.2 3.5-.4 4-.6 2-2.7 2.5-4.5 2.2 3.2.5 4 2.3 2.2 4.1-3.3 3.4-4.8-.9-5.1-2l-.1-.3-.1.3c-.3 1.1-1.8 5.4-5.1 2-1.8-1.8-1-3.6 2.2-4.1-1.8.3-3.9-.2-4.5-2.2-.2-.5-.4-3.6-.4-4 0-2.1 1.9-1.5 3.1-.6Z"/>',
        linkedin:
          '<path fill="currentColor" stroke="none" d="M2 2.9C2 2.4 2.4 2 2.9 2h10.2c.5 0 .9.4.9.9v10.2c0 .5-.4.9-.9.9H2.9a.9.9 0 0 1-.9-.9Zm3.6 9.6V6.6H3.8v5.9Zm-.9-6.7c.6 0 1-.4 1-1s-.4-1-1-1-1 .4-1 1 .4 1 1 1Zm7.8 6.7V9.3c0-1.8-1-2.7-2.3-2.7-1 0-1.5.6-1.7 1V6.6H6.7v5.9h1.8V9.6c0-.8.2-1.5 1.1-1.5s1 .8 1 1.5v2.9Z"/>',
      } as Record<string, string>
    )[k];
    return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  }

  const $ = (s: string) => root.querySelector<HTMLElement>(s)!;
  const canvas = $(".lss-canvas") as HTMLCanvasElement,
    toastEl = $(".lss-toast"),
    popover = $(".lss-popover"),
    popBtn = $("[data-act=items]");
  const thumbs = Object.fromEntries(
    [...root.querySelectorAll<HTMLCanvasElement>("[data-thumb]")].map((el) => [
      el.dataset.thumb!,
      el,
    ]),
  );

  function renderItems() {
    $("[data-items]").innerHTML = TEMPLATES[state.tpl]!.map(
      (k) =>
        `<label class="lss-row${has[k] ? "" : " off"}"><input type="checkbox" role="switch" data-item="${k}"${on(k) ? " checked" : ""}${has[k] ? "" : " disabled"}><span class="n">${esc(T.items[k])}</span></label>`,
    ).join("");
  }

  // step 1 is always done, as a card is always picked; step 2 is done once the current image is copied
  function renderSteps() {
    $("[data-act=copy]").innerHTML = state.copied
      ? `${ico("check")}${esc(T.copiedButton)}`
      : `${ico("copy")}${esc(T.copy)}`;
    for (const li of root.querySelectorAll<HTMLElement>("[data-step]")) {
      const n = Number(li.dataset.step);
      const done = n === 1 || (n === 2 && state.copied);
      const now = n === (state.copied ? 3 : 2);
      li.dataset.state = done ? "done" : now ? "now" : "next";
    }
  }
  function setPopover(open: boolean) {
    popover.hidden = !open;
    popBtn.setAttribute("aria-expanded", String(open));
  }

  root.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "lss-tpl") {
      select(t.value);
      return;
    }
    if (t.dataset.item) {
      state.show[t.dataset.item] = t.checked;
      draw();
    }
  });

  /* ---------- canvas drawing ---------- */
  let c: CanvasRenderingContext2D = null!;
  const font = (f: string, ls = 0) => {
    c.font = f;
    if ("letterSpacing" in c) c.letterSpacing = ls + "px";
  };
  function fitSize(text: string, f: (size: number) => string, max: number, width: number, ls = 0) {
    font(f(max), ls * max);
    const w = c.measureText(text).width;
    return w <= width ? max : Math.floor((max * width) / w);
  }
  function ellipsize(text: string, width: number) {
    if (c.measureText(text).width <= width) return text;
    while (text.length > 1 && c.measureText(text + "…").width > width) text = text.slice(0, -1);
    return text + "…";
  }
  function rect(x: number, y: number, w: number, h: number, color: string, r = 6) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fillStyle = color;
    c.fill();
  }
  function hatch(
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    alpha: number,
    lw = 2.5,
    gap = 9,
    r = 6,
  ) {
    c.save();
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.clip();
    c.strokeStyle = color;
    c.globalAlpha = alpha;
    c.lineWidth = lw;
    c.beginPath();
    for (let t = -h; t < w + h; t += gap) {
      c.moveTo(x + t, y + h);
      c.lineTo(x + t + h, y);
    }
    c.stroke();
    c.restore();
  }
  function disc(x: number, y: number, r: number, color: string) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  }
  const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  const mix = (a: string, b: string, t: number) => {
    const A = hex(a),
      B = hex(b);
    return `rgb(${A.map((v, i) => Math.round(v + (B[i]! - v) * t)).join(",")})`;
  };
  const MARK = [
    ["M7 3h10v26H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z", "ink"],
    ["M19 3h6a4 4 0 0 1 4 4v7H19Z", "mcp"],
    ["M19 16h4.5v13H19Z", "instr"],
    ["M25.5 16H29v9a4 4 0 0 1-3.5 4Z", "skill"],
  ];
  function mark(x: number, y: number, size: number, ink: string) {
    c.save();
    c.translate(x, y);
    c.scale(size / 32, size / 32);
    for (const [d, k] of MARK) {
      c.fillStyle = k === "ink" ? ink : P[k as keyof typeof P];
      c.fill(new Path2D(d));
    }
    c.restore();
  }
  // the top model's provider logo, painted in paper
  let LOGO: HTMLImageElement | null = null;
  const logoReady =
    !input.topModel || !input.topModel.logo
      ? Promise.resolve()
      : new Promise<void>((res) => {
          const img = new Image(),
            svg = input
              .topModel!.logo!.replace(/currentColor/g, P.paper)
              .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" ');
          img.onload = () => {
            LOGO = img;
            res();
          };
          img.onerror = () => res();
          img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        });
  const M = 48,
    LW = 540,
    RX = 640,
    RW = W - M - RX,
    TOP = M,
    BOT = H - M;

  function frame() {
    c.fillStyle = P.paper;
    c.fillRect(0, 0, W, H);
    mark(M - 2, M - 4, 34, P.ink);
    font(`400 25px ${PIXEL}`);
    c.fillStyle = P.ink;
    c.fillText(K.brand, M + 42, M + 22);
    const lw = c.measureText(K.brand + " ").width;
    c.fillStyle = P.mcp;
    c.fillText(K.brand2, M + 42 + lw, M + 22);
    // the command, bottom left
    const cy = H - M - 50;
    font(`500 22px ${MONO}`);
    const cmdW = c.measureText("$ " + CMD).width + 40;
    rect(M, cy, cmdW, 50, P.ink, 8);
    c.fillStyle = P.instr2;
    c.fillText("$", M + 20, cy + 32);
    c.fillStyle = P.paper;
    c.fillText(CMD, M + 20 + c.measureText("$ ").width, cy + 32);
    font(`500 18px ${MONO}`);
    c.fillStyle = P.dim;
    c.fillText("loadsheet.dev", M + cmdW + 20, cy + 31);
  }
  // stacks the visible tiles down the right column; an empty column gets a quiet hatched block, never a hole
  function tiles(
    list: {
      show: boolean;
      weight: number;
      paint(x: number, y: number, w: number, h: number): void;
    }[],
  ) {
    const shown = list.filter((t) => t.show),
      G = 8;
    if (!shown.length) {
      rect(RX, TOP, RW, BOT - TOP, P.empty);
      hatch(RX, TOP, RW, BOT - TOP, P.ink, 0.12, 2, 10);
      return;
    }
    const total = shown.reduce((a, t) => a + t.weight, 0),
      free = BOT - TOP - G * (shown.length - 1);
    let y = TOP;
    for (const t of shown) {
      const h = Math.round((free * t.weight) / total);
      t.paint(RX, y, RW, h);
      y += h + G;
    }
  }
  function hero(value: string, color: string, line1: string, line2: string, sub: boolean) {
    const s = fitSize(value, (x) => `400 ${x}px ${PIXEL}`, 170, LW, -0.01);
    font(`400 ${s}px ${PIXEL}`, -0.01 * s);
    c.fillStyle = color;
    c.fillText(value, M - 6, 262);
    font(`700 50px ${SANS}`, -2.2);
    c.fillStyle = P.ink;
    c.fillText(line1, M, 324);
    if (line2) {
      const w = c.measureText(line1 + " ").width;
      if (sub) {
        c.fillStyle = P.h;
        c.fillText(line2, M + w, 324);
      } else c.fillText(line2, M, 378);
    }
  }

  const DRAW: Record<string, () => void> = {
    overview() {
      hero(
        short(input.tokens),
        P.ink,
        K.tokens,
        on("days") ? fill(K.inDays, { days: input.days }) : "",
        true,
      );
      tiles([
        {
          show: on("usd"),
          weight: 1.15,
          paint(x, y, w, h) {
            rect(x, y, w, h, P.skill!);
            c.save();
            c.beginPath();
            c.roundRect(x, y, w, h, 6);
            c.clip();
            disc(x + w - 20, y + 20, Math.min(w, h) * 0.34, P.skill2);
            c.restore();
            const v = input.usd! < 1 ? "<$1" : "$" + int(input.usd!),
              s = fitSize(v, (z) => `400 ${z}px ${PIXEL}`, 88, w - 48);
            font(`400 ${s}px ${PIXEL}`);
            c.fillStyle = P.paper;
            c.fillText(v, x + 22, y + h - 66);
            font(`600 22px ${SANS}`, -0.3);
            c.fillText(K.usd, x + 24, y + h - 28);
          },
        },
        {
          show: on("model"),
          weight: 1,
          paint(x, y, w, h) {
            rect(x, y, w, h, P.ink);
            const m = input.topModel!;
            if (LOGO) c.drawImage(LOGO, x + w - 70, y + 24, 44, 44);
            const s = fitSize(m.name, (z) => `400 ${z}px ${PIXEL}`, 64, w - 48 - (LOGO ? 60 : 0));
            font(`400 ${s}px ${PIXEL}`);
            c.fillStyle = P.paper;
            c.fillText(m.name, x + 22, y + h - 66);
            font(`600 22px ${SANS}`, -0.3);
            c.fillStyle = P.instr2;
            c.fillText(fill(K.modelShare, { share: pct(m.share) }), x + 24, y + h - 28);
          },
        },
      ]);
    },
    setup() {
      const setup = input.setup!;
      hero(
        String(setup.unusedSkills),
        P.dead,
        fill(K.unused, { n: setup.unusedSkills }),
        fill(K.unused2, { harness: setup.harness }),
        false,
      );
      // one square per installed skill, the unused ones hatched red
      const n = setup.installedSkills,
        gw = LW,
        gh = 96,
        y0 = 404;
      if (n > 0) {
        const cell = Math.max(6, Math.min(26, Math.floor(Math.sqrt((gw * gh) / n)))),
          cols = Math.max(1, Math.floor(gw / cell));
        for (let i = 0; i < n; i++) {
          const x = M + (i % cols) * cell,
            y = y0 + Math.floor(i / cols) * cell,
            dead = i >= n - setup.unusedSkills;
          rect(x, y, cell - 3, cell - 3, dead ? P.dead2 : P.skill, 2);
        }
      }
      tiles([
        {
          show: on("back"),
          weight: 1.15,
          paint(x, y, w, h) {
            rect(x, y, w, h, P.ink);
            const v = "+" + short(setup.backPerChat),
              s = fitSize(v, (z) => `400 ${z}px ${PIXEL}`, 88, w - 48);
            font(`400 ${s}px ${PIXEL}`);
            c.fillStyle = P.instr2;
            c.fillText(v, x + 20, y + 24 + s * 0.78);
            font(`600 22px ${SANS}`, -0.3);
            c.fillStyle = P.paper;
            c.fillText(K.back, x + 24, y + h - 54);
            c.fillText(fill(K.back2, { harness: setup.harness }), x + 24, y + h - 26);
          },
        },
        {
          show: on("favorite"),
          weight: 1,
          paint(x, y, w, h) {
            rect(x, y, w, h, P.instr2);
            const f = setup.favoriteSkill!;
            font(`600 20px ${SANS}`, -0.3);
            c.fillStyle = P.ink;
            c.fillText(K.favorite, x + 24, y + 38);
            const s = fitSize(f.name, (z) => `700 ${z}px ${SANS}`, 38, w - 48, -0.03);
            font(`700 ${s}px ${SANS}`, -0.03 * s);
            c.fillText(ellipsize(f.name, w - 48), x + 24, y + h - 64);
            font(`400 30px ${PIXEL}`);
            c.fillText(fill(K.favoriteUses, { uses: int(f.uses) }), x + 24, y + h - 24);
          },
        },
      ]);
    },
    rhythm() {
      const R = input.heat!,
        flat = R.flat(),
        max = Math.max(1, ...flat);
      if (on("hours"))
        hero(
          String(input.hoursPerDay),
          P.ink,
          fill(K.hours, { n: input.hoursPerDay }),
          K.hours2,
          false,
        );
      if (on("agentTime")) {
        const y = on("hours") ? 470 : 262,
          s = fitSize(input.agentTime!, (z) => `400 ${z}px ${PIXEL}`, on("hours") ? 52 : 96, LW);
        font(`400 ${s}px ${PIXEL}`);
        c.fillStyle = P.instr;
        c.fillText(input.agentTime!, M - 2, y);
        font(`600 24px ${SANS}`, -0.3);
        c.fillStyle = P.ink;
        c.fillText(K.agentTime, M, y + 36);
      }
      // the week x hour map of requests, the right half of the card
      const gx = on("hours") || on("agentTime") ? 652 : 160,
        gw = W - M - gx,
        gy = 112,
        cw = gw / 24,
        ch = Math.min(52, (H - M - 120 - gy) / 7);
      R.forEach((row, d) =>
        row.forEach((v, h) => {
          const q = Math.sqrt(v / max);
          rect(
            gx + h * cw,
            gy + d * ch,
            cw - 3,
            ch - 3,
            v === max ? P.mcp2 : v ? mix(P.empty, P.instr, 0.12 + 0.88 * q) : P.empty,
            3,
          );
        }),
      );
      font(`500 14px ${MONO}`);
      c.fillStyle = P.h;
      K.weekdays.forEach((w: string, d: number) => {
        c.textAlign = "right";
        c.fillText(w, gx - 10, gy + d * ch + ch / 2 + 4);
      });
      c.textAlign = "left";
      [0, 6, 12, 18].forEach((h) =>
        c.fillText(String(h).padStart(2, "0"), gx + h * cw, gy + 7 * ch + 18),
      );
    },
  };

  function paint(cv: HTMLCanvasElement, tpl: string, k: number) {
    c = cv.getContext("2d")!;
    c.setTransform(k, 0, 0, k, 0, 0);
    c.textBaseline = "alphabetic";
    c.textAlign = "left";
    c.globalAlpha = 1;
    frame();
    DRAW[tpl]!();
    if ("letterSpacing" in c) c.letterSpacing = "0px";
  }
  function draw() {
    for (const [k, el] of Object.entries(thumbs)) paint(el, k, THUMB);
    paint(canvas, state.tpl, SCALE); // the full card last, so the last fillText calls are the card's
    state.copied = false; // the image changed, so what's on the clipboard is stale
    renderSteps();
    pending = null;
    scheduleBlob();
  }
  function select(tpl: string) {
    if (!TEMPLATES[tpl]) return;
    state.tpl = tpl;
    const r = root.querySelector<HTMLInputElement>(`input[name=lss-tpl][value=${tpl}]`);
    if (r) r.checked = true;
    renderItems();
    draw();
  }

  /* ---------- PNG ---------- */
  let pending: Promise<Blob> | null = null,
    blobTimer = 0;
  const makeBlob = () =>
    new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/png"),
    );
  function scheduleBlob() {
    clearTimeout(blobTimer);
    blobTimer = window.setTimeout(() => {
      void png();
    }, 120);
  }
  // Returns a promise synchronously so ClipboardItem can take it inside the click (Safari).
  function png(): Promise<Blob> {
    if (pending) return pending;
    const encoding = (pending = makeBlob());
    void encoding.catch(() => {
      if (pending === encoding) pending = null;
    });
    return encoding;
  }
  const snapshot = () => ({ blob: png(), filename: `loadsheet-wrapped-${state.tpl}.png` });
  type Snapshot = ReturnType<typeof snapshot>;

  function copyImage({ blob }: Snapshot) {
    if (!navigator.clipboard || typeof ClipboardItem === "undefined")
      return Promise.reject(new Error("no clipboard"));
    return navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }
  async function download({ blob, filename }: Snapshot) {
    const url = URL.createObjectURL(await blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  let toastTimer = 0;
  function toast(msg: string) {
    toastEl.textContent = msg;
    toastEl.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), 3200);
  }
  const openTab = (url: string) => window.open(url, "_blank", "noopener");
  // Copies the image, or downloads it when the clipboard refuses or stalls. False when the dialog was closed or
  // destroyed, or a redraw replaced `pending`, meanwhile: that image is stale, so nothing was handed off.
  async function copyStep() {
    const card = snapshot();
    const current = () => !destroyed && card.blob === pending;
    const ok = await Promise.race([
      copyImage(card).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((r) => setTimeout(() => r(false), 1500)),
    ]);
    if (!current()) return false;
    if (!ok) {
      await card.blob;
      if (!current()) return false;
      await download(card);
    }
    if (ok) state.copied = true; // a redraw resets it
    renderSteps();
    toast(ok ? T.copied : T.copyFailed);
    return true;
  }
  // Intents can't carry an image, so every post copies it again (the clipboard may hold something else by now),
  // before opening: a new tab steals focus and Chrome rejects clipboard writes from an unfocused page.
  async function postTo(net: "x" | "bluesky" | "linkedin") {
    const url = intents()[net];
    if (await copyStep()) openTab(url);
  }

  root.addEventListener("click", (e) => {
    if (e.target === root) {
      close();
      return;
    } // the scrim
    const target = e.target as Element;
    const b = target.closest<HTMLElement>("[data-act]");
    const act = b?.dataset.act;
    if (act === "items") {
      setPopover(!!popover.hidden);
      return;
    }
    if (!target.closest(".lss-pop")) setPopover(false);
    if (act === "copy") void copyStep();
    else if (act === "download") void download(snapshot()).then(() => toast(T.downloaded));
    else if (act === "x" || act === "bluesky" || act === "linkedin") void postTo(act);
    else if (act === "close") close();
  });
  // Escape closes; Tab stays inside the dialog
  function onKey(e: KeyboardEvent) {
    if (root.hidden) return;
    if (e.key === "Escape") {
      if (!popover.hidden) {
        setPopover(false);
        popBtn.focus();
      } else close();
      return;
    }
    if (e.key !== "Tab") return;
    const f = [
      ...root.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        "button, input:not([disabled])",
      ),
    ].filter((el) => el.offsetParent !== null || el.type === "radio");
    const list = f.filter((el) => el.type !== "radio" || el.checked);
    if (!list.length) return;
    const first = list[0]!,
      last = list[list.length - 1]!;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  document.addEventListener("keydown", onKey);

  let lastFocus: HTMLElement | null = null;
  let destroyed = false;
  function open() {
    lastFocus = document.activeElement as HTMLElement | null;
    root.hidden = false;
    root.tabIndex = -1;
    root.style.outline = "none";
    root.focus({ preventScroll: true });
  }
  function close() {
    setPopover(false);
    pending = null; // a copy still in flight is now stale: it won't download or open a composer
    root.hidden = true;
    root.dispatchEvent(new CustomEvent("share:close", { bubbles: true }));
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  /** Takes the dialog's document listener and timers away, for a page that unmounts it. */
  function destroy() {
    destroyed = true;
    document.removeEventListener("keydown", onKey);
    clearTimeout(blobTimer);
    clearTimeout(toastTimer);
    root.replaceChildren();
  }

  renderItems();
  draw();
  const ready = Promise.all([
    document.fonts.load(`400 40px ${PIXEL}`),
    document.fonts.load(`700 40px ${SANS}`),
    document.fonts.load(`500 20px ${SANS}`),
    document.fonts.load(`600 20px ${SANS}`),
    document.fonts.load(`500 20px ${MONO}`),
    logoReady,
  ])
    .then(() => document.fonts.ready)
    .then(() => {
      if (!destroyed) draw();
    });

  return {
    open,
    close,
    destroy,
    select,
    ready,
    draw,
    png,
    intents,
    postText,
    state,
    root,
    templates: Object.keys(TEMPLATES),
  };
}
