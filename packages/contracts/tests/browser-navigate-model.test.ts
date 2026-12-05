import assert from "node:assert/strict";
import test from "node:test";
import {
  browserNavigateModelArgsSchema,
  toBrowserNavigateWireArgs,
  browserActionArgsSchemas,
} from "../src/browser";

test("navigate model schema accepts an object root and rejects a bare string", () => {
  // Object-root: a plain object parses; the model never sees a top-level union.
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ direction: "back" }).success,
    true,
  );
  assert.equal(
    browserNavigateModelArgsSchema.safeParse("https://example.com").success,
    false,
  );
});

test("navigate requires exactly one of url or direction", () => {
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ url: "https://example.com" })
      .success,
    true,
  );
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ direction: "back" }).success,
    true,
  );
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ tabId: 3, direction: "forward" })
      .success,
    true,
  );
  // Neither, nor both.
  assert.equal(browserNavigateModelArgsSchema.safeParse({}).success, false);
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ tabId: 1 }).success,
    false,
  );
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({
      url: "https://example.com",
      direction: "back",
    }).success,
    false,
  );
  // Non-http url is rejected.
  assert.equal(
    browserNavigateModelArgsSchema.safeParse({ url: "file:///etc/passwd" })
      .success,
    false,
  );
});

test("the mapped wire args satisfy the wire union", () => {
  for (const model of [
    { url: "https://example.com/path?q=1" },
    { tabId: 7, url: "https://example.com" },
    { direction: "back" as const },
    { tabId: 2, direction: "forward" as const },
  ]) {
    const parsed = browserNavigateModelArgsSchema.parse(model);
    const wire = toBrowserNavigateWireArgs(parsed);
    assert.equal(
      browserActionArgsSchemas.navigate.safeParse(wire).success,
      true,
      JSON.stringify(wire),
    );
  }
});
