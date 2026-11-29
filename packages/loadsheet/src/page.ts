// After a text report, the same Report as the web UI's single HTML file, written to loadsheet's cache,
// and a box that links to it: the person opens the web view without running anything else.
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Style } from "@loadsheet/core";
import { defaultCacheDir } from "@loadsheet/kit/node";
import type { Report } from "@loadsheet/schema";
import { injectReport, webDir } from "./ui.ts";

/**
 * Writes the page to `report.html` in loadsheet's cache, or with `cache: false` to a new folder of
 * its own in the system's temporary folder. Undefined when this build has no web UI.
 */
export const writePage = async (report: Report, cache: boolean): Promise<string | undefined> => {
  const web = webDir();
  if (web === undefined) return undefined;
  const html = injectReport(await readFile(join(web, "index.html"), "utf8"), report);
  let dir: string;
  if (cache) {
    dir = defaultCacheDir({ home: homedir(), env: process.env });
    await mkdir(dir, { recursive: true });
  } else {
    dir = await mkdtemp(join(tmpdir(), "loadsheet-"));
  }
  const file = join(dir, "report.html");
  // Through a temporary file, so a browser that opens the page never reads half of it.
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, html, { mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return file;
};

/** A path under the home as `~/…`: the home path stays out of text that may be pasted elsewhere. */
const tildify = (path: string) => {
  const home = homedir();
  return path.startsWith(home + sep)
    ? `~/${path
        .slice(home.length + 1)
        .split(sep)
        .join("/")}`
    : path;
};

/**
 * A box that links to the page. The link's text is the path with `~`; with `link`, the text is an
 * OSC 8 hyperlink to the file's URL, so a terminal opens it on click while the copied text still
 * holds no home path. `hash` opens the page at a view, such as `#/report/usage`.
 */
export const pageBox = (file: string, hash: string, style: Style, link: boolean): string => {
  const title = "Open the report in your browser";
  const shown = tildify(file);
  const href = `${pathToFileURL(file).href}${hash}`;
  const anchor = link ? `\u001B]8;;${href}\u001B\\${shown}\u001B]8;;\u001B\\` : shown;
  const width = Math.max(title.length, shown.length) + 4;
  const row = (text: string, styled: string) =>
    `${style("dim", "│")}  ${styled}${" ".repeat(width - 2 - text.length)}${style("dim", "│")}`;
  return [
    style("dim", `╭${"─".repeat(width)}╮`),
    row(title, style("bold", title)),
    row(shown, style("cyan", anchor)),
    style("dim", `╰${"─".repeat(width)}╯`),
    "",
  ].join("\n");
};
