"use strict";
// Playtest a built game in a fresh offline browser, on a desktop and on a phone
// held both ways, and write screenshots for the visual review.
//
//   node qa.cjs /workspace/index.html /workspace/qa /workspace/game/interaction-checks.cjs
//
// The interaction module is required: a game is only checked by playing it.
// It exports `async function (page, helpers)` and returns true once every
// assertion about the game has passed (see references/quality.md).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 720, touch: false },
  { name: "phone-portrait", width: 390, height: 844, touch: true },
  { name: "phone-landscape", width: 844, height: 390, touch: true },
];
// Software rendering is slow, so every wait is in time, never in frames.
const SETTLE_MS = 600;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function frameHash(page) {
  const image = await page.screenshot({ type: "png" });
  return crypto.createHash("sha256").update(image).digest("hex");
}

/** True when the picture differs between samples taken `intervalMs` apart. */
async function framesChange(page, { samples = 3, intervalMs = 300 } = {}) {
  const hashes = new Set([await frameHash(page)]);
  for (let i = 1; i < samples; i++) {
    await sleep(intervalMs);
    hashes.add(await frameHash(page));
  }
  return hashes.size > 1;
}

/** The game's public state: `window.sourceweftGame` ({ status, score }). */
async function state(page) {
  return page.evaluate(() => {
    const game = window.sourceweftGame;
    if (!game) return null;
    return { status: game.status, score: game.score };
  });
}

async function waitForState(page, predicate, { timeout = 15_000 } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await state(page);
    if (last && predicate(last)) return last;
    await sleep(100);
  }
  throw new Error(
    `Game state never matched within ${timeout} ms; last state: ${JSON.stringify(last)}`,
  );
}

/** Milliseconds from navigation until the game reports a state other than loading. */
async function readyTime(page) {
  await page.waitForFunction(
    () => window.sourceweftGame && window.sourceweftGame.status !== "loading",
    null,
    { timeout: 30_000, polling: 50 },
  );
  return Math.round(await page.evaluate(() => performance.now()));
}

/** Start counting animation frames; `frameStats` reads the result. */
async function countFrames(page) {
  await page.evaluate(() => {
    const record = { gaps: [], start: performance.now() };
    let last = record.start;
    const tick = (now) => {
      record.gaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__sourceweftQaFrames = record;
  });
}

async function frameStats(page) {
  return page.evaluate(() => {
    const { gaps, start } = window.__sourceweftQaFrames;
    const seconds = (performance.now() - start) / 1000;
    const sorted = [...gaps].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
    return {
      fps: Math.round((gaps.length / seconds) * 10) / 10,
      p95FrameMs: Math.round(p95),
      worstFrameMs: Math.round(sorted.at(-1) || 0),
      seconds: Math.round(seconds * 10) / 10,
    };
  });
}

async function screenshot(page, directory, viewport, name) {
  const file = path.resolve(directory, `${viewport.name}-${name}.jpg`);
  await page.screenshot({ path: file, type: "jpeg", quality: 90 });
  return {
    viewport: viewport.width,
    name: `${viewport.name}-${name}`,
    path: file,
    width: viewport.width,
    height: viewport.height,
  };
}

async function main(file, directory, interactionScript) {
  const runtime = process.env.SOURCEWEFT_HTML_RUNTIME;
  if (!runtime) throw new Error("SOURCEWEFT_HTML_RUNTIME is required");
  const { openDocument, inspect } = require(path.join(runtime, "browser.cjs"));
  if (!file || !directory || !interactionScript)
    throw new Error(
      "Usage: qa.cjs index.html qa-directory interaction-checks.cjs",
    );
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "qa.json"),
    JSON.stringify({ passed: false, status: "running" }),
  );
  const bytes = fs.readFileSync(file);
  const digest =
    "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex");
  const checks = [];
  const images = [];
  for (const viewport of VIEWPORTS) {
    const session = await openDocument(
      file,
      { width: viewport.width, height: viewport.height },
      { bytes, touch: viewport.touch },
    );
    try {
      const { page } = session;
      const extra = [];
      const readyMs = await readyTime(page);
      await sleep(SETTLE_MS);
      const start = await frameHash(page);
      images.push(await screenshot(page, directory, viewport, "start"));
      await countFrames(page);
      const result = await require(path.resolve(interactionScript))(page, {
        viewport,
        touch: viewport.touch,
        frameHash,
        framesChange,
        state,
        waitForState,
        sleep,
      });
      if (result !== true)
        throw new Error(
          "Interaction checks must complete their assertions and return true",
        );
      const frames = await frameStats(page);
      images.push(await screenshot(page, directory, viewport, "play"));
      const end = await frameHash(page);
      if (start === end && !(await framesChange(page)))
        extra.push("The screen never changed while the game was played");
      const size = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        width: innerWidth,
        height: innerHeight,
      }));
      if (
        size.scrollWidth > size.width + 1 ||
        size.scrollHeight > size.height + 1
      )
        extra.push(
          `The page scrolls (${size.scrollWidth}x${size.scrollHeight} in a ${size.width}x${size.height} viewport); a game must fit the screen`,
        );
      const inspected = await inspect(session);
      checks.push({
        viewport,
        ...inspected,
        metrics: { readyMs, ...frames },
        issues: [...inspected.issues, ...extra],
      });
    } finally {
      await session.close();
    }
  }
  const unchanged =
    digest ===
    "sha256:" +
      crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const report = {
    passed: unchanged && checks.every((c) => !c.issues.length),
    contentDigest: digest,
    unchanged,
    // Informational, never a pass/fail gate: the sandbox renders WebGL in
    // software, so frame rate here is far below a player's device.
    metrics: { bytes: bytes.length, gzipBytes: zlib.gzipSync(bytes).length },
    checks,
    // Every screenshot, in review order: pass all of these paths to
    // review_html_visuals.
    images,
    visualReview: "not_run",
  };
  fs.writeFileSync(
    path.join(directory, "qa.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

module.exports = { VIEWPORTS, frameHash, framesChange, state, waitForState };

if (require.main === module)
  main(...process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
