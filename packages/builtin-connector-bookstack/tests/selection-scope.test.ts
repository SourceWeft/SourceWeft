import assert from "node:assert/strict";
import test from "node:test";
import { BookstackError } from "../src/errors";
import { resolveScope } from "../src/selection-scope";

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

test("an empty selection means every visible page", () => {
  assert.deepEqual(resolveScope([]), {
    all: true,
    bookIds: [],
    chapterIds: [],
    pageIds: [],
  });
});

test("ids are parsed from the kind-qualified form, unique and ascending", () => {
  assert.deepEqual(
    resolveScope([
      { id: "book:12", kind: "book" },
      { id: "chapter:7", kind: "chapter" },
      { id: "page:300", kind: "page" },
      { id: "book:3", kind: "book" },
      { id: "book:12", kind: "book" },
      { id: "page:20", kind: "page" },
    ]),
    {
      all: false,
      bookIds: [3, 12],
      chapterIds: [7],
      pageIds: [20, 300],
    },
  );
});

test("narrower selections inside a selected book or chapter are kept", () => {
  assert.deepEqual(
    resolveScope([
      { id: "book:1", kind: "book" },
      { id: "chapter:10", kind: "chapter" },
      { id: "page:100", kind: "page" },
    ]),
    { all: false, bookIds: [1], chapterIds: [10], pageIds: [100] },
  );
});

test("a ten-digit id is accepted", () => {
  assert.deepEqual(resolveScope([{ id: "page:9999999999", kind: "page" }]), {
    all: false,
    bookIds: [],
    chapterIds: [],
    pageIds: [9_999_999_999],
  });
});

test("a malformed id or a kind that does not match the prefix is CONFIG_INVALID", () => {
  for (const item of [
    { id: "book:0", kind: "book" },
    { id: "book:01", kind: "book" },
    { id: "book:-1", kind: "book" },
    { id: "book:12345678901", kind: "book" },
    { id: "book:1.5", kind: "book" },
    { id: "shelf:1", kind: "shelf" },
    { id: "1", kind: "book" },
    { id: "book:", kind: "book" },
    { id: " book:1", kind: "book" },
    { id: "book:1\n", kind: "book" },
    { id: "book:1", kind: "chapter" },
    { id: "page:1", kind: "book" },
    { id: "chapter:1", kind: "" },
  ]) {
    assert.equal(
      codeOf(() => resolveScope([item])),
      "CONFIG_INVALID",
      JSON.stringify(item),
    );
  }
});
