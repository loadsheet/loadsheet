import { defineQuery, type QueryRow } from "./query.ts";

/** The most of a MEMORY.md index Claude Code loads at the start of a session. */
const LOADED_LINES = 200;
const LOADED_BYTES = 25 * 1024;

export const memoryWeight = defineQuery({
  id: "memory-weight",
  title: "Memory weight",
  why: "How much each project's auto memory weighs: the files in its memory folder, and the lines and bytes of the MEMORY.md index every session in that project loads.",
  when: "Before trimming memory, to find the index that grew into a notebook and the folder that kept dated state.",
  related: ["first-turn-context"],
  run: (tables) => {
    const indexes = tables.items
      .filter((item) => item.kind === "memory" && item.memoryLines !== null)
      .sort(
        (a, b) =>
          (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0) ||
          (a.harness < b.harness ? -1 : +(a.harness > b.harness)) ||
          (a.name < b.name ? -1 : +(a.name > b.name)),
      );
    const rows: QueryRow[] = indexes.map((item) => ({
      project: item.name,
      files: item.memoryFiles,
      lines: item.memoryLines,
      bytes: item.memoryBytes,
      stale: item.memoryStale,
    }));
    const total = (key: "memoryFiles" | "memoryLines" | "memoryBytes" | "memoryStale") =>
      indexes.reduce((sum, item) => sum + (item[key] ?? 0), 0);
    const whole = indexes.filter(
      (item) => (item.memoryLines ?? 0) <= LOADED_LINES && (item.memoryBytes ?? 0) <= LOADED_BYTES,
    ).length;
    return {
      sections: [
        {
          title: "Memory indexes",
          columns: [
            { key: "project", label: "project" },
            { key: "files", label: "files", format: "count" as const },
            { key: "lines", label: "lines", format: "count" as const },
            { key: "bytes", label: "bytes", format: "count" as const },
            { key: "stale", label: "stale", format: "count" as const },
          ],
          rows,
        },
        {
          title: "Total",
          columns: [
            { key: "indexes", label: "indexes" },
            { key: "files", label: "files", format: "count" as const },
            { key: "lines", label: "lines", format: "count" as const },
            { key: "bytes", label: "bytes", format: "count" as const },
            { key: "stale", label: "stale", format: "count" as const },
          ],
          rows: [
            {
              indexes: `${indexes.length} ${indexes.length === 1 ? "index" : "indexes"}`,
              files: total("memoryFiles"),
              lines: total("memoryLines"),
              bytes: total("memoryBytes"),
              stale: total("memoryStale"),
            },
          ],
        },
      ],
      coverage: [
        {
          join: `memory indexes on disk a session would load whole (${LOADED_LINES} lines, 25KB)`,
          matched: whole,
          total: indexes.length,
          unit: "indexes",
        },
      ],
      notes: [
        "Claude Code names a project's memory folder after its git repository's root, so every worktree of a repository shares one row; ~ stands for the home directory's own folder name.",
        "files: every file in the memory folder, MEMORY.md among them, archive/ left out; a folder with no MEMORY.md loads nothing and has no row.",
        "stale: memories that name a pull request, branch or date and are unchanged for 30 days, judged where they were read; no memory's text is kept.",
        "Rows are indexes on disk, not ones a session was seen to load: the user settings and the environment can turn auto memory off and leave out every row, but a project's own .claude/settings.json can turn it off for that project, which loadsheet does not read.",
        "Memory is as it is now: the window and --split-at do not apply.",
      ],
    };
  },
});
