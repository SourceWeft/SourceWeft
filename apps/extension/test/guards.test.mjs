import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

async function load(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
}

const { ARM_MS, isDeliberate, createQueue, createCooldown } =
  await load("../lib/guards.ts");

test("an answer that was already under way when the question appeared is not one", () => {
  const shownAt = 1_000;
  const armed = shownAt + ARM_MS;
  assert.equal(isDeliberate({ shownAt, now: armed - 1 }), false);
  assert.equal(
    isDeliberate({ shownAt, now: armed + 5, pressedAt: armed - 1 }),
    false,
  );
  assert.equal(
    isDeliberate({ shownAt, now: armed + 5, pressedAt: armed + 1 }),
    true,
  );
  // A keyboard activation has no press of its own.
  assert.equal(isDeliberate({ shownAt, now: armed }), true);
});

test("jobs run one after another, and a failed one does not stop the next", async () => {
  const queue = createQueue();
  const log = [];
  let release;
  const first = queue(async () => {
    log.push("first starts");
    await new Promise((resolve) => (release = resolve));
    log.push("first ends");
  });
  const failing = queue(async () => {
    log.push("failing");
    throw new Error("x");
  });
  const last = queue(async () => void log.push("last"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["first starts"]);
  release();
  await assert.rejects(failing);
  await Promise.all([first, last]);
  assert.deepEqual(log, ["first starts", "first ends", "failing", "last"]);
});

test("a refused question is not asked again for a while", () => {
  let time = 0;
  const cooldown = createCooldown(30_000, () => time);
  assert.equal(cooldown.blocked("a"), false);
  cooldown.refuse("a");
  time = 29_999;
  assert.equal(cooldown.blocked("a"), true);
  assert.equal(cooldown.blocked("b"), false);
  time = 30_000;
  assert.equal(cooldown.blocked("a"), false);
});
