import { join, resolve } from "node:path";
import {
  createCappedFetch,
  installedStateDir,
  placePaths,
  standardPlaces,
} from "@loadsheet/fleet/io";
import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => vi.unstubAllEnvs());

it("keeps default state per program even when called from an installed CLI", () => {
  const installed = resolve("installed-state");
  const argv = process.argv;
  process.argv = [process.execPath, join(installed, "app", "cli.mjs")];
  vi.stubEnv("XDG_STATE_HOME", undefined);
  vi.stubEnv("LOCALAPPDATA", undefined);
  try {
    const first = placePaths(standardPlaces("first")).lock();
    const second = placePaths(standardPlaces("second")).lock();
    expect(first).not.toBe(second);
    expect(first).not.toBe(join(installed, "sync.lock"));
    expect(installedStateDir()).toBe(installed);
    expect(standardPlaces("first", installedStateDir()).state).toBe(installed);

    const xdg = resolve("xdg-state");
    vi.stubEnv("XDG_STATE_HOME", xdg);
    expect(standardPlaces("first", installedStateDir()).state).toBe(join(xdg, "first"));
  } finally {
    process.argv = argv;
  }
});

it("keeps overlapping fetches and their budgets separate without patching global fetch", async () => {
  const original = globalThis.fetch;
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const firstUrl = "https://example.test/first";
  const secondUrl = "https://example.test/second";
  const transport: typeof fetch = (url) => (url === firstUrl ? first.promise : second.promise);
  const capped = (program: string, allowed: string) =>
    createCappedFetch(
      standardPlaces(program),
      [],
      { before: (url) => (url === allowed ? undefined : "out of budget"), after: () => undefined },
      transport,
    );
  const fetchFirst = capped("first", firstUrl);
  const fetchSecond = capped("second", secondUrl);
  const pendingFirst = fetchFirst(firstUrl);
  const pendingSecond = fetchSecond(secondUrl);
  expect(globalThis.fetch).toBe(original);
  first.resolve(new Response("first"));
  expect(await (await pendingFirst).text()).toBe("first");
  await expect(fetchSecond(firstUrl)).rejects.toThrow("out of budget");
  second.resolve(new Response("second"));
  expect(await (await pendingSecond).text()).toBe("second");
  expect(globalThis.fetch).toBe(original);
});

it("inherits Request cancellation unless init overrides it", async () => {
  const capped = createCappedFetch(standardPlaces("test"), []);
  const reason = new Error("request canceled");
  const request = new Request("data:text/plain,ok", { signal: AbortSignal.abort(reason) });

  await expect(capped(request)).rejects.toBe(reason);
  await expect(capped(request, { signal: undefined })).rejects.toBe(reason);
  await expect(capped(request, { signal: null }).then((response) => response.text())).resolves.toBe(
    "ok",
  );
  const override = new AbortController();
  await expect(
    capped(request, { signal: override.signal }).then((response) => response.text()),
  ).resolves.toBe("ok");
  const overrideReason = new Error("override canceled");
  override.abort(overrideReason);
  await expect(capped(request, { signal: override.signal })).rejects.toBe(overrideReason);
});
