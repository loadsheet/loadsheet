/** The dialog's markup and styles, and the few functions that change its text after it is drawn. */

import type { ShareCopy } from "../copy.ts";
import { esc } from "../../ui.ts";
import { H, MONO, P, SANS, SCALE, THUMB, W } from "./canvas.ts";
import type { Item, Tpl } from "./cards.ts";

const CSS = `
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
`;

const PATHS = {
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
};

function ico(k: keyof typeof PATHS) {
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[k]}</svg>`;
}

/** The dialog's markup, one radio and thumbnail per card, `checked` picked. */
function dialogHtml(T: ShareCopy, templates: readonly Tpl[], checked: Tpl) {
  return `<style>${CSS}</style>
<div class="lss-in">
  <div class="lss-head"><h2 id="lss-title">${esc(T.title)}</h2><button class="lss-x" type="button" data-act="close" aria-label="${esc(T.close)}">${ico("close")}</button></div>
  <canvas class="lss-canvas" width="${W * SCALE}" height="${H * SCALE}" aria-hidden="true"></canvas>
  <ol class="lss-steps">
    <li data-step="1"><span class="lss-n" aria-hidden="true"><i>1</i>${ico("check")}</span><div>
      <div class="lss-st"><h3 id="lss-pick">${esc(T.steps.pick)}</h3><span class="lss-pop"><button class="sm" type="button" data-act="items" aria-expanded="false" aria-controls="lss-items">${ico("sliders")}${esc(T.itemsLabel)}</button><div class="lss-popover" id="lss-items" hidden><div class="lss-rows" data-items></div></div></span></div>
      <fieldset class="lss-cards" aria-labelledby="lss-pick">${templates.map((k) => `<label class="lss-card"><input type="radio" name="lss-tpl" value="${k}"${k === checked ? " checked" : ""}><canvas class="lss-thumb" data-thumb="${k}" width="${Math.round(W * THUMB)}" height="${Math.round(H * THUMB)}" aria-hidden="true"></canvas>${esc(T.templates[k].name)}</label>`).join("")}</fieldset>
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
}

/** The dialog's parts the code reaches into after it is drawn. */
export interface Dom {
  root: HTMLElement;
  /** The full-size card, which the PNG is cut from. */
  canvas: HTMLCanvasElement;
  toast: HTMLElement;
  popover: HTMLElement;
  /** The button that opens the popover of items. */
  popBtn: HTMLElement;
  /** Where the items of the picked card are listed. */
  items: HTMLElement;
  copyBtn: HTMLElement;
  /** One radio per card. */
  radios: HTMLInputElement[];
  steps: HTMLElement[];
  /** Each card's thumbnail, its `dataset.thumb` the card's key. */
  thumbs: HTMLCanvasElement[];
}

function pick<T extends Element>(root: HTMLElement, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`the share dialog has no ${selector}`);
  return el;
}

/** Writes the dialog into `root`, hidden until it opens, and finds its parts. */
export function mountMarkup(
  root: HTMLElement,
  T: ShareCopy,
  templates: readonly Tpl[],
  checked: Tpl,
): Dom {
  root.classList.add("lss");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "lss-title");
  root.innerHTML = dialogHtml(T, templates, checked);
  return {
    root,
    canvas: pick<HTMLCanvasElement>(root, ".lss-canvas"),
    toast: pick(root, ".lss-toast"),
    popover: pick(root, ".lss-popover"),
    popBtn: pick(root, "[data-act=items]"),
    items: pick(root, "[data-items]"),
    copyBtn: pick(root, "[data-act=copy]"),
    radios: [...root.querySelectorAll<HTMLInputElement>("input[name=lss-tpl]")],
    steps: [...root.querySelectorAll<HTMLElement>("[data-step]")],
    thumbs: [...root.querySelectorAll<HTMLCanvasElement>("[data-thumb]")],
  };
}

/** Lists a card's items as switches; an item the input has no figure for is greyed out and disabled. */
export function renderItems(
  dom: Dom,
  T: ShareCopy,
  items: readonly Item[],
  has: Record<Item, boolean>,
  show: Record<Item, boolean>,
) {
  dom.items.innerHTML = items
    .map(
      (k) =>
        `<label class="lss-row${has[k] ? "" : " off"}"><input type="checkbox" role="switch" data-item="${k}"${show[k] ? " checked" : ""}${has[k] ? "" : " disabled"}><span class="n">${esc(T.items[k])}</span></label>`,
    )
    .join("");
}

// step 1 is always done, as a card is always picked; step 2 is done once the current image is copied
export function renderSteps(dom: Dom, T: ShareCopy, copied: boolean) {
  dom.copyBtn.innerHTML = copied
    ? `${ico("check")}${esc(T.copiedButton)}`
    : `${ico("copy")}${esc(T.copy)}`;
  for (const li of dom.steps) {
    const n = Number(li.dataset.step);
    const done = n === 1 || (n === 2 && copied);
    const now = n === (copied ? 3 : 2);
    li.dataset.state = done ? "done" : now ? "now" : "next";
  }
}

export function setPopover(dom: Dom, open: boolean) {
  dom.popover.hidden = !open;
  dom.popBtn.setAttribute("aria-expanded", String(open));
}
