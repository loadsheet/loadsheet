// @vitest-environment happy-dom
import { type WrappedData, wrappedData } from "@loadsheet/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { exampleReport } from "../src/index";
import { COPY } from "../src/lib/wrapped/copy";
import { ICONS } from "../src/lib/wrapped/icons";
import { mountWrapped } from "../src/lib/wrapped/story";

// FNV-1a over the text: enough to tell two renders apart
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};

const data = wrappedData(exampleReport, { icons: ICONS })!;
// the example has no prices, times, limits or tone; this one has every slide
const days = data.perDay.map((d) => d.day);
const rich: WrappedData = {
  ...data,
  models: data.models.map((m, i) => ({
    ...m,
    priced: i !== 1,
    usd: i !== 1 ? 1200 / (i + 1) : undefined,
  })),
  dollars: {
    ...data.dollars,
    usd: 2100,
    pricedTokens: data.totals.tokens * 0.9,
    unpricedTokens: data.totals.tokens * 0.1,
  },
  rhythm: {
    requests: Array.from({ length: 7 }, (_, w) =>
      Array.from({ length: 24 }, (_, h) => (h > 8 && h < 23 ? ((w * 7 + h * 3) % 11) * 4 : 0)),
    ),
    activeHoursPerDay: Object.fromEntries(days.map((d, i) => [d, 6 + i])),
  },
  agentTime: { hours: 31.5, mainHours: 20, subHours: 11.5, days: 31.5 / 24 },
  together: {
    avgPeak: 2.4,
    peak: 4.2,
    peakAt: `${days[1]}T14:30`,
    peakDay: days[1]!,
    perDay: Object.fromEntries(days.map((d, i) => [d, 1.5 + i])),
  },
  turnLengths: {
    count: 412,
    medianSeconds: 48,
    p90Seconds: 610,
    buckets: ["10 s", "30 s", "1 min", "5 min", "15 min", "1 h"].map((label, i) => ({
      label,
      n: [40, 90, 120, 100, 50, 12][i]!,
    })),
  },
  limits: {
    harness: "codex",
    weeks: 4,
    maxedWeeks: 1,
    usdPer1Pct: 2.5,
    usdFullWeek: 250,
    claudeReached: 3,
    perWeek: [20, 55, 100, 70].map((peakPct, i) => ({
      resetsAt: 1_763_000_000 + i * 604_800,
      peakPct,
      usd: peakPct * 2.5,
    })),
  },
  tone: {
    prompts: 900,
    yelled: 27,
    sessions: 120,
    sessionsYelled: 14,
    shouted: 9,
    swore: 12,
    thanked: 80,
    perHarness: {
      "claude-code": { prompts: 700, yelled: 25, sessions: 90, sessionsYelled: 12 },
      codex: { prompts: 200, yelled: 2, sessions: 30, sessionsYelled: 2 },
    },
  },
};

// every animation the story starts, in order, with its element, keyframes and timing
let log: string[] = [];
let reduced = false;
const describeEl = (el: Element) =>
  `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${el.getAttribute("class") ?? ""}[${(el as HTMLElement).dataset?.id ?? ""}]`;

function fakeAnimation(): Animation {
  const anim = {
    playState: "running",
    currentTime: 0,
    onfinish: null,
    finished: Promise.resolve(),
    cancel() {
      anim.playState = "idle";
    },
    pause() {
      anim.playState = "paused";
    },
    play() {
      anim.playState = "running";
    },
    finish() {
      anim.playState = "finished";
    },
    commitStyles() {},
    addEventListener() {},
    removeEventListener() {},
    effect: null,
  };
  return anim as unknown as Animation;
}

beforeEach(() => {
  log = [];
  reduced = false;
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("matchMedia", () => ({
    matches: reduced,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: () => Promise.resolve([]), ready: Promise.resolve() },
  });
  Element.prototype.animate = function (this: Element, frames, options) {
    log.push(`${describeEl(this)} ${JSON.stringify(frames)} ${JSON.stringify(options)}`);
    return fakeAnimation();
  };
  Element.prototype.getAnimations = () => [];
  // the share dialog draws its card on a canvas happy-dom doesn't have; a context that draws nothing will do
  const context = new Proxy(
    {},
    {
      get: (_, k) =>
        k === "measureText"
          ? (t: string) => ({
              width: t.length * 8,
              actualBoundingBoxAscent: 10,
              actualBoundingBoxDescent: 3,
            })
          : k === "createLinearGradient" || k === "createPattern"
            ? () => ({ addColorStop() {} })
            : () => undefined,
      set: () => true,
    },
  );
  HTMLCanvasElement.prototype.getContext = (() => context) as never;
  HTMLCanvasElement.prototype.toBlob = () => undefined;
  vi.stubGlobal("Path2D", class {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function start(d: WrappedData, opt: { slide?: number } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const story = mountWrapped(host, d, { copy: COPY, ...opt });
  await vi.advanceTimersByTimeAsync(50);
  return { host, story };
}

// the page after a slide settles, with the animations it took to get there
async function walk(d: WrappedData) {
  const { host, story } = await start(d);
  const out: Record<string, string> = {};
  for (let n = 1; n <= story.api.count; n++) {
    log = [];
    story.api.go(n);
    await vi.advanceTimersByTimeAsync(4000);
    out[`${n} ${document.documentElement.dataset.slide}`] =
      `${fnv(host.innerHTML)} ${fnv(log.join("\n"))}`;
  }
  // and back again, so every slide's leaving runs from its next
  for (let n = story.api.count - 1; n >= 1; n--) {
    log = [];
    story.api.go(n);
    await vi.advanceTimersByTimeAsync(4000);
    out[`back ${n}`] = `${fnv(host.innerHTML)} ${fnv(log.join("\n"))}`;
  }
  story.destroy();
  return out;
}

describe("the Wrapped story", () => {
  it("has a slide for everything the example holds", async () => {
    const { story } = await start(data);
    expect(story.api.count).toMatchInlineSnapshot(`9`);
    expect(document.title).toMatchInlineSnapshot(`"loadsheet Wrapped — your last 3 days"`);
    story.destroy();
    expect(document.title).toBe("");
  });

  it("renders and moves every slide the same, forwards and back", async () => {
    expect(await walk(data)).toMatchInlineSnapshot(`
      {
        "1 1": "570cea7b 811c9dc5",
        "2 2": "59a061a9 407c9561",
        "3 3": "610ce1f0 0267f735",
        "4 4": "13b59e34 f2b1c908",
        "5 5": "122e8a64 efa1d801",
        "6 6": "bf83c51a cefd3930",
        "7 7": "41cc74a6 bf1c4f60",
        "8 8": "954d517b eeccf1ff",
        "9 9": "e84f7f92 af271428",
        "back 1": "9d1a5615 39585146",
        "back 2": "ce137e3a 593533c7",
        "back 3": "c0f28b05 91cab7fc",
        "back 4": "c4757806 f4bbd857",
        "back 5": "7a56e063 50f9f96f",
        "back 6": "547cacad 9af4b234",
        "back 7": "0ee2ad8a 9c1dd971",
        "back 8": "a889fa55 48aa9e67",
      }
    `);
  });

  it("renders every slide the same with reduced motion", async () => {
    reduced = true;
    expect(await walk(data)).toMatchInlineSnapshot(`
      {
        "1 1": "9a161579 811c9dc5",
        "2 2": "98710891 18cd6bc2",
        "3 3": "1012a028 18cd6bc2",
        "4 4": "a8a52304 18cd6bc2",
        "5 5": "a793b9cd 18cd6bc2",
        "6 6": "dd0640d8 18cd6bc2",
        "7 7": "348a5146 18cd6bc2",
        "8 8": "49d7f1e6 18cd6bc2",
        "9 9": "7ca59b76 18cd6bc2",
        "back 1": "418e6d1b 18cd6bc2",
        "back 2": "2c15bfc3 18cd6bc2",
        "back 3": "56379ca3 18cd6bc2",
        "back 4": "f0a8b0de 18cd6bc2",
        "back 5": "96950d9f 18cd6bc2",
        "back 6": "f9a49fe0 18cd6bc2",
        "back 7": "53132f7f 18cd6bc2",
        "back 8": "0f64adbb 18cd6bc2",
      }
    `);
  });

  it("renders and moves every slide of a full year the same", async () => {
    const { story } = await start(rich);
    expect(story.api.count).toMatchInlineSnapshot(`15`);
    story.destroy();
    expect(await walk(rich)).toMatchInlineSnapshot(`
      {
        "1 1": "c4882e26 811c9dc5",
        "10 10": "0b2bc195 8b01a1bc",
        "11 11": "3e7000cd 2a6e4b61",
        "12 12": "bdfa998d 9d6f0c0f",
        "13 13": "2613a882 9841d61e",
        "14 14": "4f20074c fd570d52",
        "15 15": "28b5f664 bf70568f",
        "2 2": "1e4782d0 407c9561",
        "3 3": "8c82d9ff 0267f735",
        "4 4": "a6d11a9f 6822e4e7",
        "5 5": "8728db8f 93a9615f",
        "6 6": "2a897b2c f6bc75f1",
        "7 7": "3816dfc3 5c27a2ed",
        "8 8": "54be40b5 2efc2c55",
        "9 9": "8020f083 fc755156",
        "back 1": "014465d2 34698e42",
        "back 10": "0e5fc329 cc59f04b",
        "back 11": "5bfcdf32 cb2577e6",
        "back 12": "92c0ca05 3df8d03d",
        "back 13": "cf02556d 94f00410",
        "back 14": "c0a5fe75 9d584a9f",
        "back 2": "37348b46 2b84c3f1",
        "back 3": "543cf943 3df0fff0",
        "back 4": "b654ccff 8b927c29",
        "back 5": "eedb9872 374d4c50",
        "back 6": "80bd6015 d3232d55",
        "back 7": "c4e1aa0b 5e9ab918",
        "back 8": "a0cff4a2 0466ae8a",
        "back 9": "7584659a e7402680",
      }
    `);
  });

  it("renders every slide of a full year the same with reduced motion", async () => {
    reduced = true;
    expect(await walk(rich)).toMatchInlineSnapshot(`
      {
        "1 1": "223be5d0 811c9dc5",
        "10 10": "70fc719d 18cd6bc2",
        "11 11": "c66d91d6 18cd6bc2",
        "12 12": "17b613b7 18cd6bc2",
        "13 13": "0b92f66f 18cd6bc2",
        "14 14": "d6d5300d 18cd6bc2",
        "15 15": "16da309d 18cd6bc2",
        "2 2": "3e5f00b8 18cd6bc2",
        "3 3": "ca256517 18cd6bc2",
        "4 4": "f223dc3c 18cd6bc2",
        "5 5": "7e82e37a 18cd6bc2",
        "6 6": "18547c34 18cd6bc2",
        "7 7": "0f96538c 18cd6bc2",
        "8 8": "ddbda72b 18cd6bc2",
        "9 9": "70c407db 18cd6bc2",
        "back 1": "992e85d0 18cd6bc2",
        "back 10": "eebdfccf 18cd6bc2",
        "back 11": "5e935b38 18cd6bc2",
        "back 12": "6adacc71 18cd6bc2",
        "back 13": "ac8ade7c 18cd6bc2",
        "back 14": "ec77ded4 18cd6bc2",
        "back 2": "6e566473 18cd6bc2",
        "back 3": "e3ec637c 18cd6bc2",
        "back 4": "2ba79c18 18cd6bc2",
        "back 5": "195e353e 18cd6bc2",
        "back 6": "7bf8debf 18cd6bc2",
        "back 7": "abb11d89 18cd6bc2",
        "back 8": "c91c5a9f 18cd6bc2",
        "back 9": "2d0c0d14 18cd6bc2",
      }
    `);
  });

  it("renders the slides a sparse window leaves", async () => {
    const sparse: WrappedData = {
      ...data,
      rhythm: undefined,
      together: undefined,
      turnLengths: undefined,
      tone: undefined,
      limits: undefined,
      perDay: data.perDay.slice(-1),
    };
    expect(await walk(sparse)).toMatchInlineSnapshot(`
      {
        "1 1": "d1c1cbe7 811c9dc5",
        "2 2": "bf86132d 407c9561",
        "3 3": "39b593c4 0267f735",
        "4 4": "3dead795 20372c55",
        "5 5": "a5d192f4 cefd3930",
        "6 6": "50b95f1a db97f83b",
        "7 7": "a46f9f7b 44fbe5f0",
        "8 8": "d99901a6 4bbd9dee",
        "back 1": "91aff4f7 39585146",
        "back 2": "5cd39c08 593533c7",
        "back 3": "e825b57d 38cdd6c7",
        "back 4": "d0c44187 50f9f96f",
        "back 5": "9ba1e44c de59c4a9",
        "back 6": "b2cd9c4f 83331b82",
        "back 7": "2c22dcb9 82af229f",
      }
    `);
  });

  it("advances and goes back when tapping the story", async () => {
    const { host, story } = await start(data);
    const storyEl = host.querySelector("#story")!;
    const tap = async (clientX: number) => {
      const init = { bubbles: true, clientX, pointerType: "touch" };
      storyEl.dispatchEvent(new PointerEvent("pointerdown", init));
      storyEl.dispatchEvent(new PointerEvent("pointerup", init));
      await vi.advanceTimersByTimeAsync(2000);
    };
    await tap(1200);
    expect(story.api.slide).toBe(2);
    await tap(120);
    expect(story.api.slide).toBe(1);
    story.destroy();
  });

  it("starts on the slide asked for, and answers keys and wheel", async () => {
    const { host, story } = await start(data, { slide: 3 });
    expect(story.api.slide).toBe(3);
    const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
    key("ArrowRight");
    await vi.advanceTimersByTimeAsync(2000);
    key("End");
    await vi.advanceTimersByTimeAsync(2000);
    const atEnd = story.api.slide;
    key("Home");
    await vi.advanceTimersByTimeAsync(2000);
    const atHome = story.api.slide;
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
    await vi.advanceTimersByTimeAsync(2000);
    const afterWheel = story.api.slide;
    expect([atEnd, atHome, afterWheel]).toMatchInlineSnapshot(`
      [
        9,
        1,
        2,
      ]
    `);
    story.openShare(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(fnv(host.innerHTML)).toMatchInlineSnapshot(`"413687b6"`);
    expect(story.api.fixPrompt()).toMatchInlineSnapshot(`
      "Apply these loadsheet fixes to my Claude Code setup. Run \`npx loadsheet --json\` to get the exact edits.
      - Shorten 1 long descriptions (saves 110 tokens per chat)
      - Hide 1 skills listed for weeks and never used (saves 53 tokens per chat)
      - Hide 1 manual-only skills from the model (saves 47 tokens per chat)"
    `);
    story.destroy();
    expect(host.innerHTML).toBe("");
    expect(window.wrapped).toBeUndefined();
  });
});
