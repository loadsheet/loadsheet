import { wrappedData } from "@loadsheet/core";
import { describe, expect, it } from "vite-plus/test";
import { exampleReport } from "../src/index";
import { COPY, fill, mergeCopy } from "../src/lib/wrapped/copy";
import { ICONS } from "../src/lib/wrapped/icons";
import {
  fmtSpan,
  modelName,
  provider,
  shareInputFromWrapped,
} from "../src/lib/wrapped/share-input";

const span = COPY.slides.rhythm.span;

describe("Wrapped's words", () => {
  it("fill their slots and leave unknown ones as they are", () => {
    expect(fill(COPY.title, { days: 30 })).toBe("loadsheet Wrapped — your last 30 days");
    expect(fill("{a} and {b}", { a: 1 })).toBe("1 and {b}");
  });

  it("take an override deep, without changing the approved copy", () => {
    const copy = mergeCopy({ slides: { tokens: { head: "TOKENS" } } });
    expect(copy.slides.tokens.head).toBe("TOKENS");
    expect(copy.slides.tokens.body).toBe(COPY.slides.tokens.body);
    expect(COPY.slides.tokens.head).toBe("tokens");
    expect(mergeCopy(undefined)).toEqual(COPY);
  });
});

describe("Wrapped's names and spans", () => {
  it("say a span in the biggest unit that reads well", () => {
    expect(fmtSpan(30, span)).toBe("30 hours");
    expect(fmtSpan(24 * 12, span)).toBe("12 days");
    expect(fmtSpan(24 * 30.44 * 4, span)).toBe("4 months");
    expect(fmtSpan(24 * 30.44 * 14, span)).toBe("1 year 2 months");
  });

  it("name models and their providers", () => {
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelName("gpt-5.5-codex")).toBe("GPT-5.5 Codex");
    expect(provider("claude-opus-5-5")).toBe("anthropic");
    expect(provider("gpt-5.5")).toBe("openai");
    expect(provider("grok-4")).toBe("xai");
    expect(provider("kimi-k2")).toBeNull();
  });

  it("ship each logo as a monochrome SVG, the MIT ones with their notice", () => {
    for (const [name, svg] of Object.entries(ICONS)) {
      expect(svg, name).toMatch(/^<svg [^>]*fill="currentColor"[^>]*aria-hidden="true"/);
      expect(svg, name).not.toMatch(/<title>|#[0-9a-f]{3,6}\b/i);
    }
    for (const name of ["openai", "xai", "antigravity"])
      expect(ICONS[name], name).toContain("<metadata>@lobehub/icons, MIT License");
  });
});

describe("the share card's input", () => {
  const data = wrappedData(exampleReport, { icons: ICONS })!;

  it("is built from the example report", () => {
    expect(data.derived.headlineHarness).toBeTruthy();
  });

  it("holds totals from the report and never a project's name", () => {
    const input = shareInputFromWrapped(data, { span });
    expect(input.tokens).toBe(data.totals.tokens);
    expect(input.days).toBe(data.window.days);
    const text = JSON.stringify(input);
    for (const p of data.projects) expect(text).not.toContain(p.project);
  });

  it("leaves the Rhythm card out when no request has a known hour", () => {
    const input = shareInputFromWrapped(
      { ...data, rhythm: undefined, agentTime: undefined },
      { span },
    );
    expect(input.heat).toBeNull();
    expect(input.hoursPerDay).toBeNull();
    expect(input.agentTime).toBeNull();
  });
});
