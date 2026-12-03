// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vite-plus/test";
import type { WrappedOptions } from "../src/lib/wrapped/story";
import { Wrapped, createLoadsheet, exampleReport } from "../src/index";

// The story itself needs a real browser; a stand-in keeps the slide it is on and reports moves the way it does.
const story = vi.hoisted(() => ({
  opt: undefined as WrappedOptions | undefined,
  slide: 0,
  next: () => {},
}));
vi.mock("../src/lib/wrapped/story", () => ({
  mountWrapped: (_host: HTMLElement, _data: unknown, opt: WrappedOptions) => {
    story.opt = opt;
    const go = (n: number) => {
      if (n === story.slide) return;
      story.slide = n;
      opt.onSlide?.(n);
    };
    story.next = () => go(story.slide + 1);
    go(opt.slide ?? 1);
    return {
      api: {
        go,
        next: () => go(story.slide + 1),
        prev: () => go(story.slide - 1),
        get slide() {
          return story.slide;
        },
      },
      openShare: () => {},
      destroy: () => {},
    };
  },
}));

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function mount(url: string) {
  story.slide = 0;
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: { render: () => null } },
      { path: "/report/usage", name: "usage", component: { render: () => null } },
      { path: "/wrapped", name: "wrapped", component: Wrapped },
    ],
  });
  await router.push("/");
  await router.push(url);
  const el = document.createElement("div");
  document.body.append(el);
  createApp({ render: () => h(RouterView) })
    .use(
      createLoadsheet({ report: { ...exampleReport }, shareBase: () => "https://loadsheet.dev/" }),
    )
    .use(router)
    .mount(el);
  await settle();
  const slideInUrl = () => router.currentRoute.value.query.slide;
  return { router, slideInUrl };
}

describe("Wrapped and the browser's history", () => {
  it("gives each slide the reader steps to its own entry, so Back and Forward walk the slides", async () => {
    const { router, slideInUrl } = await mount("/wrapped");
    expect(slideInUrl()).toBe("1");

    story.next();
    await settle();
    story.next();
    await settle();
    expect(slideInUrl()).toBe("3");

    router.back();
    await settle();
    expect(slideInUrl()).toBe("2");
    expect(story.slide).toBe(2);

    router.back();
    await settle();
    expect(slideInUrl()).toBe("1");
    expect(story.slide).toBe(1);

    router.forward();
    await settle();
    expect(story.slide).toBe(2);

    // Back once more leaves Wrapped for the page before it, not a slide behind
    router.back();
    await settle();
    router.back();
    await settle();
    expect(router.currentRoute.value.name).toBe("home");
  });

  it("starts on the slide the address names, without an extra entry", async () => {
    const { router, slideInUrl } = await mount("/wrapped?slide=4");
    expect(story.slide).toBe(4);
    expect(slideInUrl()).toBe("4");
    router.back();
    await settle();
    expect(router.currentRoute.value.name).toBe("home");
  });

  it("follows an address it is sent to", async () => {
    const { router, slideInUrl } = await mount("/wrapped");
    await router.push({ name: "wrapped", query: { slide: "5" } });
    await settle();
    expect(story.slide).toBe(5);
    expect(slideInUrl()).toBe("5");
  });
});
