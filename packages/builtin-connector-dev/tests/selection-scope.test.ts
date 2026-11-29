import assert from "node:assert/strict";
import test from "node:test";
import { DevError } from "../src/errors";
import { resolveScope } from "../src/selection-scope";

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof DevError, String(error));
    return error.code;
  }
  assert.fail("expected a DevError");
}

test("users, organizations and article ids are split by kind", () => {
  assert.deepEqual(
    resolveScope([
      { id: "user:ben", kind: "user" },
      { id: "org:acme", kind: "org" },
      { id: "article:300", kind: "article" },
    ]),
    { users: ["ben"], orgs: ["acme"], articleIds: [300] },
  );
});

test("usernames are lower-cased, duplicates dropped, order preserved", () => {
  assert.deepEqual(
    resolveScope([
      { id: "user:Zed", kind: "user" },
      { id: "user:ada", kind: "user" },
      { id: "user:ZED", kind: "user" },
      { id: "article:20", kind: "article" },
      { id: "article:3", kind: "article" },
      { id: "article:20", kind: "article" },
      { id: "org:Acme", kind: "org" },
      { id: "org:acme", kind: "org" },
    ]),
    { users: ["zed", "ada"], orgs: ["acme"], articleIds: [20, 3] },
  );
});

test("an empty selection resolves to empty lists", () => {
  assert.deepEqual(resolveScope([]), { users: [], orgs: [], articleIds: [] });
});

test("a kind that differs from the id prefix is CONFIG_INVALID", () => {
  assert.equal(
    codeOf(() => resolveScope([{ id: "user:ben", kind: "org" }])),
    "CONFIG_INVALID",
  );
});

test("malformed ids are CONFIG_INVALID", () => {
  for (const id of [
    "ben",
    "user:",
    "user:b/n",
    "user:../x",
    "user:" + "a".repeat(31),
    "article:0",
    "article:012",
    "article:12345678901",
    "article:abc",
    "tag:js",
    "article:1?x=2",
  ]) {
    const kind = id.split(":")[0] ?? "";
    assert.equal(
      codeOf(() => resolveScope([{ id, kind }])),
      "CONFIG_INVALID",
      id,
    );
  }
});
