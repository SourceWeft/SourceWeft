"use strict";
// Build and playtest every starter template and reference example exactly as
// the skill instructs, so a game that no longer builds or plays fails CI, and
// record size, load time and frame rate for each (summary.json / summary.md).
//
//   node verify-games.cjs [output-directory] [templates/name | examples/name ...]
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const out = path.resolve(process.argv[2] || "output/html-games");
const games = process.argv.slice(3).length
  ? process.argv.slice(3)
  : ["templates", "examples"].flatMap((kind) =>
      fs
        .readdirSync(path.join(root, kind), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${kind}/${entry.name}`),
    );

const results = [];
for (const name of games) {
  const dir = path.join(out, name);
  const project = path.join(dir, "project");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(root, name), project, { recursive: true });
  const file = path.join(dir, "index.html");
  let result = { name, passed: true };
  for (const [script, args] of [
    ["build.cjs", [project, file]],
    [
      "qa.cjs",
      [
        file,
        path.join(dir, "qa"),
        path.join(project, "interaction-checks.cjs"),
      ],
    ],
  ]) {
    const run = spawnSync(
      process.execPath,
      [path.join(__dirname, script), ...args],
      {
        env: process.env,
        encoding: "utf8",
        timeout: 600_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    fs.writeFileSync(
      path.join(dir, script + ".log"),
      (run.stdout || "") + (run.stderr || ""),
    );
    if (run.error || run.status !== 0) {
      result = { name, passed: false, stage: script };
      break;
    }
    if (script === "build.cjs") result.bytes = fs.statSync(file).size;
  }
  const qa = path.join(dir, "qa", "qa.json");
  if (fs.existsSync(qa)) {
    const report = JSON.parse(fs.readFileSync(qa, "utf8"));
    if (report.metrics) {
      result.gzipBytes = report.metrics.gzipBytes;
      result.viewports = Object.fromEntries(
        report.checks.map((check) => [check.viewport.name, check.metrics]),
      );
    }
  }
  results.push(result);
  console.log(JSON.stringify(result));
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, "summary.json"),
  JSON.stringify(results, null, 2),
);
const mb = (n) => (n / 1024 / 1024).toFixed(2);
fs.writeFileSync(
  path.join(out, "summary.md"),
  [
    "| Game | Passed | Size MB | Gzip MB | Ready ms (desktop / portrait / landscape) | FPS (desktop / portrait / landscape) | Worst frame ms (desktop) |",
    "| --- | --- | ---: | ---: | --- | --- | ---: |",
    ...results.map((r) => {
      const v = Object.values(r.viewports || {});
      return `| ${r.name} | ${r.passed ? "yes" : `no (${r.stage})`} | ${r.bytes ? mb(r.bytes) : "-"} | ${r.gzipBytes ? mb(r.gzipBytes) : "-"} | ${v.map((m) => m.readyMs).join(" / ") || "-"} | ${v.map((m) => m.fps).join(" / ") || "-"} | ${v[0]?.worstFrameMs ?? "-"} |`;
    }),
  ].join("\n") + "\n",
);
if (results.some((result) => !result.passed)) process.exitCode = 1;
