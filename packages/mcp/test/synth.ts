/**
 * Synthetic answers from an inventory planning server for a `demo` organization: an order list with
 * dotted keys, UUIDs, constant columns and midnight timestamps, and a stock chart with colors. Every
 * value is invented by a seeded generator, so the same call returns the same text, and its sizes
 * match the answers the research measured with Claude's token counter.
 */
export interface DemoGenerator {
  orders(rows?: number): DemoOrders;
  chart(points?: number): DemoChart;
}

export interface DemoOrders {
  data: { [key: string]: string | number | null }[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  totals: { [key: string]: number };
}

export interface DemoChart {
  isLumpy: boolean;
  series: { label: string; color: string; data: { x: string; y: number }[] }[];
}

const WORDS = ["Desk", "Lamp", "Cable", "Stand", "Mouse", "Pad", "Hub", "Dock", "Cover", "Rest"];

/** A generator with its own seeded sequence; two generators with one seed return the same answers. */
export function demoGenerator(seed = 7): DemoGenerator {
  let state = seed;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const hex = (n: number) =>
    Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(random() * 16)]).join("");
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
  const word = () => WORDS[Math.floor(random() * 10)];
  const name = () => `${word()} ${word()} ${Math.floor(random() * 900 + 100)}`;
  const day = (i: number) => new Date(Date.UTC(2026, 9, 1 + i * 7)).toISOString().slice(0, 10);

  return {
    orders(rows = 20) {
      const data = Array.from({ length: rows }, (_, i) => ({
        "Item.id": uuid(),
        "Item.sku": String(100000 + Math.floor(random() * 900000)),
        "Item.name": name(),
        "Policy.abc_class": ["AA", "AB", "BA", "CB"][i % 4]!,
        "Policy.life_cycle": "Active",
        "Policy.stock_policy": "mts",
        "OrderLine.date": `${day(i)}T00:00:00.000`,
        "OrderLine.quantity": Math.floor(random() * 5000),
        "OrderLine.value": random() * 100000,
        "OrderLine.id": uuid(),
        "OrderLine.reference": `PO-${Math.floor(random() * 99999)}`,
        "Vendor.name": null,
        "Vendor.id": uuid(),
        "Location.code": "WH1",
      }));
      return {
        data,
        total: 412,
        page: 1,
        pageSize: rows,
        hasMore: true,
        totals: { "OrderLine.quantity": random() * 1e6, "OrderLine.value": random() * 1e7 },
      };
    },
    chart(points = 52) {
      const line = (label: string, color: string) => ({
        label,
        color,
        data: Array.from({ length: points }, (_, i) => ({
          x: `${day(i)}T00:00:00.000`,
          y: random() * 2000,
        })),
      });
      return {
        isLumpy: false,
        series: [
          line("On hand", "rgba(38, 132, 255, 0.8)"),
          line("Safety stock", "#ff8800"),
          line("Reorder point", "rgba(0, 0, 0, 0.4)"),
        ],
      };
    },
  };
}
