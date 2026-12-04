import type { Report } from "@loadsheet/schema";

export const k = (n: number) => (n < 100 ? String(Math.round(n)) : `${(n / 1000).toFixed(1)}k`);
/** Tokens in thousands, with anything under 100 as `<0.1k`. */
export const thousands = (n: number) => (n < 100 ? "<0.1k" : k(n));
export const minus = (n: number) => `−${k(n)}`;
/** Tokens a month, in the unit that keeps the figure short: 41.7B, 3.2M, 12.0k. */
export const big = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : k(n);
/** Tokens counted over the report's window, as a 30-day month. */
export const monthly = (report: Report, tokens: number) => (tokens * 30) / report.config.window;
