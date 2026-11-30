import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Rolldown } from "tsdown";

/**
 * The CLI modules import core only through its barrels (`./io/index.ts`), so the files can later
 * move to a package that imports `@loadsheet/fleet/io` instead. The bundler gives each module that
 * imports a barrel every module the barrel names, so the session hook, which needs a few
 * functions from fs.ts, would load tar and git with them. This rewrites each named import from a
 * barrel into imports from the modules that define the names, in the bundle only, so each chunk
 * loads what it uses, as it did before the barrels.
 */
export function barrelImports(barrels: string[]): Rolldown.Plugin {
  const exportsOf = new Map<string, Map<string, string>>();
  const definitions = (barrel: string) => {
    let names = exportsOf.get(barrel);
    if (names) return names;
    names = new Map();
    const text = readFileSync(barrel, "utf8");
    for (const [, list, from] of text.matchAll(
      /export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g,
    ))
      for (const item of list!.split(",")) {
        const name = item.trim().replace(/^type\s+/, "");
        if (name) names.set(name, join(dirname(barrel), from!));
      }
    exportsOf.set(barrel, names);
    return names;
  };
  /** `from`'s module for each name, grouped. */
  const split = (id: string, barrel: string, list: string) => {
    const names = definitions(barrel);
    const byModule = new Map<string, string[]>();
    for (const item of list
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)) {
      const name = item.replace(/^type\s+/, "").split(/\s+as\s+|\s*:\s*/)[0]!;
      const from = names.get(name);
      if (!from) throw new Error(`${id}: ${barrel} exports no ${name}`);
      byModule.set(from, [...(byModule.get(from) ?? []), item]);
    }
    return [...byModule];
  };
  return {
    name: "fleet-barrel-imports",
    transform(code, id) {
      if (!id.endsWith(".ts") || barrels.includes(id)) return;
      const barrelOf = (specifier: string) => {
        const barrel = join(dirname(id), specifier);
        return barrels.includes(barrel) ? barrel : undefined;
      };
      let changed = false;
      let next = code.replace(
        /import\s+(type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]*\/index\.ts)";/g,
        (all, allType: string | undefined, list: string, specifier: string) => {
          const barrel = barrelOf(specifier);
          if (!barrel) return all;
          changed = true;
          return split(id, barrel, list)
            .map(
              ([from, items]) =>
                `import ${allType ?? ""}{ ${items.join(", ")} } from ${JSON.stringify(from)};`,
            )
            .join("\n");
        },
      );
      // `const { a, b } = await import(barrel)` loads only the modules that define a and b.
      next = next.replace(
        /const\s*\{([^}]*)\}\s*=\s*await\s+import\("(\.[^"]*\/index\.ts)"\)/g,
        (all, list: string, specifier: string) => {
          const barrel = barrelOf(specifier);
          if (!barrel) return all;
          changed = true;
          const modules = split(id, barrel, list).map(
            ([from]) => `import(${JSON.stringify(from)})`,
          );
          return `const {${list}} = Object.assign({}, ...(await Promise.all([${modules.join(", ")}])))`;
        },
      );
      for (const [, specifier] of next.matchAll(/import\("(\.[^"]*\/index\.ts)"\)/g))
        if (barrelOf(specifier!))
          throw new Error(
            `${id}: import a barrel dynamically as \`const { … } = await import(…)\``,
          );
      if (changed) return { code: next, map: null };
    },
  };
}
