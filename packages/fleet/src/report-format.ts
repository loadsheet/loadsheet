import { tildify } from "./io/index.ts";
import type { Report } from "./sync/index.ts";

/** A report as fleetrc writes it: the engine's, with the version under the program's name. */
export type FleetrcReport = Report & { fleetrc: string };

const list = (names: readonly string[]) => names.join(", ");

/** The human summary `sync` prints. */
export function formatReport(report: Report): string {
  const lines: string[] = [];
  const verb = report.dryRun ? "would link" : "linked";
  const folders = report.targets.filter((target) => !target.skipped && !target.former).length;
  const files = report.files.total;
  const merged = report.entries?.total ?? 0;
  lines.push(
    `fleetrc: ${verb} ${report.skills.total} skills into ${folders} folder${folders === 1 ? "" : "s"}${files ? ` and ${files} file${files === 1 ? "" : "s"}` : ""}${merged ? `, with ${merged} MCP server and hook entr${merged === 1 ? "y" : "ies"}` : ""}${report.offline ? " (offline)" : ""}`,
  );
  if (report.skills.added.length) lines.push(`  + added: ${list(report.skills.added)}`);
  if (report.skills.updated.length) lines.push(`  ~ updated: ${list(report.skills.updated)}`);
  if (report.skills.removed.length) lines.push(`  - removed: ${list(report.skills.removed)}`);
  const itemAt = (path: string) => report.files.links.find((link) => link.path === path);
  for (const path of report.files.added) {
    const link = itemAt(path);
    lines.push(`  + ${tildify(path)}${link ? ` (${link.item} from ${link.source})` : ""}`);
  }
  if (report.files.updated.length) lines.push(`  ~ updated: ${list(report.files.updated)}`);
  for (const path of report.files.removed) lines.push(`  - ${tildify(path)}`);
  for (const path of report.files.adopted)
    lines.push(`  adopted ${tildify(path)}: it already links where fleetrc links`);
  const entries = report.entries;
  if (entries) {
    for (const id of entries.added) lines.push(`  + ${id}`);
    if (entries.updated.length) lines.push(`  ~ updated: ${list(entries.updated)}`);
    for (const id of entries.removed) lines.push(`  - ${id}`);
    for (const id of entries.adopted)
      lines.push(`  adopted ${id}: it already holds what the manifest gives it`);
    for (const { id, file } of entries.held)
      lines.push(
        `  held ${id}: edited in ${tildify(file)} since fleetrc wrote it, so it was left as it is${id.startsWith("mcp/") ? `; see \`fleetrc diff ${id}\`` : ""}; delete it there to take the manifest's`,
      );
    for (const { id, file } of entries.foreign)
      lines.push(
        `  foreign ${id}: ${tildify(file)} already has one fleetrc did not write; left as it is`,
      );
    if (entries.review.length)
      lines.push(
        `  review: Codex runs ${entries.review.length === 1 ? "this hook" : "these hooks"} only once approved; approve in /hooks: ${list(entries.review)}`,
      );
    for (const file of entries.skipped)
      lines.push(`  skipped ${tildify(file)}: tried again next sync`);
  }
  for (const renamed of report.renamed) lines.push(`  renamed ${renamed.from} -> ${renamed.to}`);
  for (const source of report.sources) {
    if (source.status === "updated" && source.from && source.to && source.from !== source.to)
      lines.push(`  ${source.id}: ${source.from.slice(0, 7)} -> ${source.to.slice(0, 7)}`);
  }
  for (const held of report.held)
    lines.push(
      `  held ${held.source}: ${held.reason}${held.files.length ? `: ${list(held.files)}` : ""}`,
    );
  const review = new Map<string, string[]>();
  for (const pending of report.pending) {
    if (pending.reason !== "review") continue;
    review.set(pending.source, [...(review.get(pending.source) ?? []), pending.skill]);
  }
  for (const [source, skills] of review)
    lines.push(
      `  review ${source}: updates for ${list(skills)}; see \`fleetrc diff <skill>\`, apply with \`fleetrc update ${source}\``,
    );
  for (const pending of report.pending)
    if (pending.reason === "fork")
      lines.push(
        `  fork ${pending.skill}: ${pending.source} changed it since you forked it (${list(pending.files)}); see \`fleetrc diff ${pending.skill}\`, merge with \`fleetrc merge ${pending.skill}\``,
      );
  for (const edited of report.edited) {
    const behind = report.pending.some(
      (pending) => pending.skill === edited.skill && pending.reason === "edited",
    );
    lines.push(
      `  edited ${edited.skill} (${edited.source}): ${list(edited.files)}${behind ? "; upstream changed too, see `fleetrc diff " + edited.skill + "` or `fleetrc merge " + edited.skill + "`" : ""}`,
    );
  }
  for (const shadow of report.shadowed)
    lines.push(`  shadowed: ${shadow.skill} from ${shadow.loser} (${shadow.winner} wins)`);
  for (const target of report.targets) {
    if (target.skipped) lines.push(`  skipped ${target.skipped}`);
    const changes = [
      target.created.length && `${target.created.length} new`,
      target.replaced.length && `${target.replaced.length} relinked`,
      target.removed.length && `${target.removed.length} removed`,
    ].filter(Boolean);
    if (changes.length) lines.push(`  ${tildify(target.dir)}: ${changes.join(", ")}`);
  }
  for (const hook of report.hooks) {
    lines.push(`  hook ${hook.name}: ${hook.code === 0 ? "ran" : `failed (exit ${hook.code})`}`);
    for (const line of hook.output.trim().split("\n").filter(Boolean).slice(-5))
      lines.push(`    ${line}`);
  }
  for (const warning of new Set([
    ...report.warnings,
    ...report.targets.flatMap((target) => target.warnings),
  ]))
    lines.push(`  warning: ${warning}`);
  for (const error of report.errors) lines.push(`  error: ${error}`);
  return lines.join("\n");
}
