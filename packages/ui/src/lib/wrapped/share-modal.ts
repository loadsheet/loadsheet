/**
 * The share dialog, three numbered steps: pick one of three cards drawn on a canvas (its items behind "What's on it"),
 * copy the image, post it. Self-contained, so any page with Wrapped's data can mount it. Nothing is uploaded.
 */

import type { ShareCopy } from "./copy.ts";
import type { Item, ShareInput } from "./share-modal/cards.ts";
import {
  type Network,
  type Session,
  copyStep,
  createSession,
  download,
  draw,
  png,
  postTo,
  select,
  showItems,
  toast,
  whenReady,
} from "./share-modal/session.ts";
import { setPopover } from "./share-modal/markup.ts";

export type { ShareInput };
export type ShareModal = ReturnType<typeof mountShareModal>;

const NETWORKS: readonly Network[] = ["x", "bluesky", "linkedin"];

const isItem = (s: Session, k: string | undefined): k is Item => k !== undefined && k in s.has;

/** Mounts the dialog in `root`, hidden until `open()`; `copy` is Wrapped's COPY.share. */
export function mountShareModal(root: HTMLElement, input: ShareInput, copy: ShareCopy) {
  const s = createSession(root, input, copy);

  root.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.name === "lss-tpl") select(s, t.value);
    else if (isItem(s, t.dataset.item)) {
      s.state.show[t.dataset.item] = t.checked;
      draw(s);
    }
  });

  root.addEventListener("click", (e) => {
    if (e.target === root) {
      close(); // the scrim
      return;
    }
    const target = e.target;
    if (!(target instanceof Element)) return;
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "items") {
      setPopover(s.dom, s.dom.popover.hidden !== false);
      return;
    }
    if (!target.closest(".lss-pop")) setPopover(s.dom, false);
    const net = NETWORKS.find((n) => n === act);
    if (act === "copy") void copyStep(s);
    else if (act === "download") void download(s).then(() => toast(s, copy.downloaded));
    else if (net) void postTo(s, net);
    else if (act === "close") close();
  });

  // Escape closes; Tab stays inside the dialog
  function onKey(e: KeyboardEvent) {
    if (root.hidden) return;
    if (e.key === "Escape") {
      if (s.dom.popover.hidden) close();
      else {
        setPopover(s.dom, false);
        s.dom.popBtn.focus();
      }
      return;
    }
    if (e.key !== "Tab") return;
    const list = [
      ...root.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        "button, input:not([disabled])",
      ),
    ].filter(
      (el) =>
        (el.offsetParent !== null || el.type === "radio") && (el.type !== "radio" || el.checked),
    );
    const first = list.at(0),
      last = list.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  document.addEventListener("keydown", onKey);

  function open() {
    const active = document.activeElement;
    s.lastFocus = active instanceof HTMLElement || active instanceof SVGElement ? active : null;
    root.hidden = false;
    root.tabIndex = -1;
    root.style.outline = "none";
    root.focus({ preventScroll: true });
  }
  function close() {
    setPopover(s.dom, false);
    s.pending = null; // a copy still in flight is now stale: it won't download or open a composer
    root.hidden = true;
    root.dispatchEvent(new CustomEvent("share:close", { bubbles: true }));
    s.lastFocus?.focus();
  }
  /** Takes the dialog's document listener and timers away, for a page that unmounts it. */
  function destroy() {
    s.destroyed = true;
    document.removeEventListener("keydown", onKey);
    clearTimeout(s.blobTimer);
    clearTimeout(s.toastTimer);
    root.replaceChildren();
  }

  showItems(s);
  draw(s);
  const ready = whenReady(s);

  return {
    open,
    close,
    destroy,
    select: (tpl: string) => select(s, tpl),
    ready,
    draw: () => draw(s),
    png: () => png(s),
    state: s.state,
    templates: s.cards.map((c) => c.tpl),
  };
}
