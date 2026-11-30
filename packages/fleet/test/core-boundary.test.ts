// The core: the parts of @loadsheet/fleet another program builds on, which know nothing of fleetrc.
// Each entry names a built file and the source folder it comes from; a later unit that moves more
// of fleetrc into the core adds its entry here.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const fleetDir = fileURLToPath(new URL("../", import.meta.url));

const CORE = [
  { dist: ["io.mjs", "io.d.mts"], src: "src/io" },
  { dist: ["definitions.mjs", "definitions.d.mts"], src: "src/definitions" },
  { dist: ["hosts.mjs", "hosts.d.mts"], src: "src/hosts" },
  { dist: ["sync.mjs", "sync.d.mts"], src: "src/sync" },
];

/** Names that belong to fleetrc, the program, and its old name. */
const PROGRAM_NAMES = /fleetrc|skillfleet/i;

/** Relative specifiers a file imports or re-exports, statically or with `import()`. */
function relativeImports(text: string): string[] {
  const found: string[] = [];
  for (const [, , specifier] of text.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{1,2}\/[^"']+)\1/g,
  ))
    found.push(specifier!);
  return found;
}

/** Every built file `entry` reaches, itself included. */
function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of relativeImports(readFileSync(file, "utf8"))) {
      const target = resolve(dirname(file), specifier);
      // A declaration file names a shared chunk by its .mjs; the types are in its .d.mts.
      visit(file.endsWith(".d.mts") ? target.replace(/\.mjs$/, ".d.mts") : target);
    }
  };
  visit(join(fleetDir, "dist", entry));
  return [...seen];
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("core boundary", () => {
  for (const { dist, src } of CORE) {
    for (const entry of dist)
      it(`dist/${entry} and what it imports never name fleetrc`, () => {
        expect(existsSync(join(fleetDir, "dist", entry)), "build the package first").toBe(true);
        const named = reachable(entry).flatMap((file) =>
          readFileSync(file, "utf8")
            .split("\n")
            .flatMap((line, at) =>
              PROGRAM_NAMES.test(line)
                ? [`${relative(fleetDir, file)}:${at + 1}: ${line.trim().slice(0, 160)}`]
                : [],
            ),
        );
        expect(named).toEqual([]);
      });

    it(`${src} imports nothing from outside the core`, () => {
      const root = join(fleetDir, src);
      const core = CORE.map((entry) => join(fleetDir, entry.src));
      const outside = sourceFiles(root).flatMap((file) =>
        relativeImports(readFileSync(file, "utf8"))
          .filter((specifier) => {
            const target = resolve(dirname(file), specifier);
            return !core.some((folder) => target === folder || target.startsWith(folder + sep));
          })
          .map((specifier) => `${relative(fleetDir, file)} imports ${specifier}`),
      );
      expect(outside).toEqual([]);
    });
  }

  it("top-level modules import the core only through each folder's index.ts", () => {
    const core = CORE.map((entry) => join(fleetDir, entry.src));
    const top = readdirSync(join(fleetDir, "src"), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => join(entry.parentPath, entry.name));
    const around = top.flatMap((file) =>
      relativeImports(readFileSync(file, "utf8"))
        .filter((specifier) => {
          const target = resolve(dirname(file), specifier);
          const folder = core.find((dir) => target.startsWith(dir + sep));
          return folder !== undefined && target !== join(folder, "index.ts");
        })
        .map((specifier) => `${relative(fleetDir, file)} imports ${specifier}`),
    );
    expect(around).toEqual([]);
  });
});
