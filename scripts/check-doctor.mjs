import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const requireFromPackage = createRequire(resolve("package.json"));
const manifestPath = requireFromPackage.resolve("vite-doctor/package.json");
const doctorBin = resolve(
  dirname(manifestPath),
  requireFromPackage(manifestPath).bin["vite-doctor"],
);
const baseline = process.argv[2] ?? "doctor-baseline.json";
const directory = mkdtempSync(join(tmpdir(), "loadsheet-doctor-"));
const reportPath = join(directory, "report.json");

try {
  const reportFd = openSync(reportPath, "w");
  let doctor;
  try {
    doctor = spawnSync(
      process.execPath,
      [
        doctorBin,
        ".",
        "--strict",
        "--max-warnings",
        "0",
        "--baseline",
        baseline,
        "--new-only",
        "--format",
        "json",
      ],
      { stdio: ["ignore", reportFd, "inherit"] },
    );
  } finally {
    closeSync(reportFd);
  }

  if (doctor.error) throw doctor.error;
  const report = readFileSync(reportPath, "utf8");
  if (doctor.status !== 0) {
    if (report) process.stderr.write(report);
    if (doctor.signal) console.error(`Vite Doctor terminated by ${doctor.signal}`);
    process.exitCode = doctor.status ?? 1;
  } else {
    const { diagnostics } = JSON.parse(report);
    if (!Array.isArray(diagnostics)) throw new Error("Vite Doctor report is missing diagnostics");

    for (const { location, severity, rule, message } of diagnostics) {
      const where = location ? `${location.path}:${location.line}:${location.column} ` : "";
      console.error(`${where}${severity} ${rule}: ${message}`);
    }
    if (diagnostics.length > 0) process.exitCode = 1;
    else console.log("Vite Doctor: no new findings");
  }
} finally {
  rmSync(directory, { recursive: true });
}
