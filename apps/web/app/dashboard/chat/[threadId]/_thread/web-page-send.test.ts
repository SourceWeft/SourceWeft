// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import {
  addPendingWebPage,
  getPendingWebPages,
  setPendingWebPages,
} from "../../../../../lib/pending-web-pages";
import {
  releaseWebPages,
  restoreWebPages,
  wireWebPages,
} from "./web-page-send";

const KEY = "thread:t1";
afterEach(() => setPendingWebPages(KEY, []));

function add(text: string) {
  const added = addPendingWebPage(KEY, {
    url: "https://example.com/a",
    title: "A",
    text,
    kind: "page",
    truncated: false,
  });
  if (!added.ok) throw new Error("not added");
  return added.page;
}

const texts = () => getPendingWebPages(KEY).map((page) => page.text);

test("sending takes only the pages the message carries", () => {
  const sent = add("one");
  add("added while it was queued");
  releaseWebPages({ webPages: [sent], webPagesKey: KEY });
  releaseWebPages({ webPages: [sent], webPagesKey: KEY });
  expect(texts()).toEqual(["added while it was queued"]);
});

test("a message that did not go out gets its pages back, once", () => {
  const sent = add("one");
  releaseWebPages({ webPages: [sent], webPagesKey: KEY });
  add("two");
  restoreWebPages({ webPages: [sent], webPagesKey: KEY });
  restoreWebPages({ webPages: [sent], webPagesKey: KEY });
  expect(texts()).toEqual(["one", "two"]);
});

test("restoring never leaves more than a message may carry", () => {
  const sent = [add("one"), add("two")];
  releaseWebPages({ webPages: sent, webPagesKey: KEY });
  add("three");
  add("four");
  restoreWebPages({ webPages: sent, webPagesKey: KEY });
  expect(texts()).toEqual(["one", "two", "three"]);
});

test("a message without pages touches nothing", () => {
  add("one");
  releaseWebPages({});
  restoreWebPages({ webPagesKey: KEY });
  expect(texts()).toEqual(["one"]);
});

test("the request carries pages without the local id", () => {
  const page = add("one");
  expect(wireWebPages([page])).toEqual([
    {
      url: "https://example.com/a",
      title: "A",
      text: "one",
      kind: "page",
      truncated: false,
    },
  ]);
  expect(wireWebPages(undefined)).toBeUndefined();
});
