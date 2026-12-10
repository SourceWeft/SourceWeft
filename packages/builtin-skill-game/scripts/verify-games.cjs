"use strict";
// Build and playtest every starter template exactly as the skill instructs, so a
// template that no longer builds or plays fails CI.
//
//   node verify-games.cjs [output-directory] [template ...]
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const out = path.resolve(process.argv[2] || "output/html-games");
const templates = process.argv.slice(3).length
  ? process.argv.slice(3)
  : fs
      .readdirSync(path.join(root, "templates"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

const results = [];
for (const name of templates) {
  const dir = path.join(out, name);
  const project = path.join(dir, "project");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(root, "templates", name), project, { recursive: true });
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
  results.push(result);
  console.log(JSON.stringify(result));
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, "summary.json"),
  JSON.stringify(results, null, 2),
);
if (results.some((result) => !result.passed)) process.exitCode = 1;
