import assert from "node:assert/strict";
import { test } from "vitest";
import type { AgentCitation } from "../citation-registry";
import { normalizeAssistantCitations, stripCitationMarkers } from "./citations";

test("stripCitationMarkers removes canonical and variant markers and the space before them", () => {
  assert.equal(
    stripCitationMarkers("The plan shipped [citation:c1] on time."),
    "The plan shipped on time.",
  );
  // Full-width brackets and a multi-key marker are variants a model emits.
  assert.equal(
    stripCitationMarkers("Done 【citation:c1, c2】 and dusted."),
    "Done and dusted.",
  );
  // A zero-width space inside the marker is still stripped.
  assert.equal(
    stripCitationMarkers("Result [​citation:c9​] here."),
    "Result here.",
  );
});

test("stripCitationMarkers leaves text without markers untouched and empties a marker-only message", () => {
  assert.equal(stripCitationMarkers("No markers here."), "No markers here.");
  // A message that is only a marker strips to empty; the chat-history reader
  // drops such a message rather than returning the un-stripped original.
  assert.equal(stripCitationMarkers("[citation:only]"), "");
  assert.equal(stripCitationMarkers("【citation:a, b】"), "");
});

test("stripCitationMarkers is linear in the text length (no catastrophic backtracking)", () => {
  // A long whitespace run around a marker used to backtrack O(n^2) via the
  // leading `[ \t]*` and the unbounded interior `\s*`; both now cost ~0ms.
  const spaces = " ".repeat(100_000);
  const started = Date.now();
  assert.equal(stripCitationMarkers(`hi [citation:c1]${spaces}end`), "hi end");
  // A crafted marker-shaped run of spaces must not hang either.
  stripCitationMarkers(`[citation:${spaces}]tail`);
  // No marker at all: the fast path keeps the regex off the text entirely.
  stripCitationMarkers(`plain${spaces}text`);
  assert.ok(
    Date.now() - started < 500,
    "stripCitationMarkers must stay linear on 100k-char input",
  );
});

function citation(key: string, chunkId = `chunk-${key}`): AgentCitation {
  return {
    citation: key,
    sourceId: "source-1",
    sourceTitle: "Source",
    documentId: "document-1",
    chunkId,
    chunkNo: 0,
    score: 1,
    excerpt: "excerpt",
    quoteText: "excerpt",
    origin: "search_sources",
  };
}

test("normalizeAssistantCitations does not insert missing markers", () => {
  const available = ["c1", "c2", "c3", "c4", "c5"].map((key) => citation(key));

  const result = normalizeAssistantCitations({
    assistantText: "The answer uses the evidence but does not emit markers.",
    citations: available,
  });

  assert.equal(
    result.text,
    "The answer uses the evidence but does not emit markers.",
  );
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    [],
  );
  assert.equal(result.invalidKeys.length, 0);
  assert.equal(result.removedInvalidCitations, false);
  assert.equal(result.markerCount, 0);
  assert.equal(result.validMarkerCount, 0);
});

test("normalizeAssistantCitations keeps supported standard citation markers", () => {
  const result = normalizeAssistantCitations({
    assistantText: "Supported [citation:c1] and [citation:c2].",
    citations: [citation("c1"), citation("c2"), citation("c3")],
  });

  assert.equal(result.text, "Supported [citation:c1] and [citation:c2].");
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c1", "c2"],
  );
  assert.deepEqual(result.invalidKeys, []);
  assert.equal(result.removedInvalidCitations, false);
  assert.equal(result.markerCount, 2);
  assert.equal(result.validMarkerCount, 2);
});

test("normalizeAssistantCitations preserves markers inside table value cells", () => {
  const result = normalizeAssistantCitations({
    assistantText: [
      "| Field | Value |",
      "|---|---|",
      "| Invoice total | 50.00 [citation:c1] |",
    ].join("\n"),
    citations: [citation("c1"), citation("c2")],
  });

  assert.equal(
    result.text,
    [
      "| Field | Value |",
      "|---|---|",
      "| Invoice total | 50.00 [citation:c1] |",
    ].join("\n"),
  );
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c1"],
  );
  assert.deepEqual(result.invalidKeys, []);
  assert.equal(result.removedInvalidCitations, false);
  assert.equal(result.markerCount, 1);
  assert.equal(result.validMarkerCount, 1);
});

test("normalizeAssistantCitations does not accept shortened citation markers", () => {
  const result = normalizeAssistantCitations({
    assistantText: "The model shortened the citation [c1].",
    citations: [citation("c1"), citation("c2")],
  });

  assert.equal(result.text, "The model shortened the citation [c1].");
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    [],
  );
  assert.deepEqual(result.invalidKeys, []);
  assert.equal(result.removedInvalidCitations, false);
  assert.equal(result.markerCount, 0);
  assert.equal(result.validMarkerCount, 0);
});

test("normalizeAssistantCitations removes unsupported citation markers", () => {
  const result = normalizeAssistantCitations({
    assistantText: "Supported [citation:c1]. Unsupported [citation:c9].",
    citations: [citation("c1"), citation("c2")],
  });

  assert.equal(result.text, "Supported [citation:c1]. Unsupported.");
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c1"],
  );
  assert.deepEqual(result.invalidKeys, ["c9"]);
  assert.equal(result.removedInvalidCitations, true);
  assert.equal(result.markerCount, 2);
  assert.equal(result.validMarkerCount, 1);
});

test("normalizeAssistantCitations removes non-canonical citation-like markers", () => {
  const result = normalizeAssistantCitations({
    assistantText:
      "Keep [citation:c1]. Remove 【citation: c1】 and [citation: c1] and [citation:c1,c2].",
    citations: [citation("c1"), citation("c2")],
  });

  assert.equal(result.text, "Keep [citation:c1]. Remove and and.");
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c1"],
  );
  assert.deepEqual(result.invalidKeys, ["c1", "c1,c2"]);
  assert.equal(result.removedInvalidCitations, true);
  assert.equal(result.markerCount, 4);
  assert.equal(result.validMarkerCount, 1);
});

test("normalizeAssistantCitations removes unsupported citation markers before Chinese punctuation", () => {
  const result = normalizeAssistantCitations({
    assistantText: "支持 [citation:c1]。不支持 [citation:c9]。",
    citations: [citation("c1"), citation("c2")],
  });

  assert.equal(result.text, "支持 [citation:c1]。不支持。");
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c1"],
  );
  assert.deepEqual(result.invalidKeys, ["c9"]);
  assert.equal(result.removedInvalidCitations, true);
  assert.equal(result.markerCount, 2);
  assert.equal(result.validMarkerCount, 1);
});

test("normalizeAssistantCitations preserves markers that reference existing chunk ids", () => {
  const result = normalizeAssistantCitations({
    assistantText:
      "The domain expires on the documented date [citation:043e27f7-c8e0-438e-a47f-adcf8b06088e:chunk-4].",
    citations: [
      citation("c1", "other-chunk"),
      citation("c2", "043e27f7-c8e0-438e-a47f-adcf8b06088e:chunk-4"),
    ],
  });

  assert.equal(
    result.text,
    "The domain expires on the documented date [citation:c2].",
  );
  assert.deepEqual(
    result.citations.map((item) => item.citation),
    ["c2"],
  );
  assert.deepEqual(result.invalidKeys, []);
  assert.equal(result.removedInvalidCitations, false);
  assert.equal(result.markerCount, 1);
  assert.equal(result.validMarkerCount, 1);
});
