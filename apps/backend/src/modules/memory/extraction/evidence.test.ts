import assert from "node:assert/strict";
import { test } from "vitest";
import { evidenceSupports } from "./apply";
import type { MemoryOperation } from "./model";

const userMessages = [
  { id: "m1", text: 'I deploy with <Terraform> & Ansible' },
  { id: "m2", text: "short" },
];

function op(quote: string, messageId = "m1"): MemoryOperation {
  return { op: "add", content: "fact", evidence: { messageId, quote } };
}

test("an exact quote from the named user message is accepted", () => {
  assert.equal(evidenceSupports(op("deploy with"), userMessages), true);
});

test("a fabricated quote is rejected", () => {
  assert.equal(evidenceSupports(op("deploy with Kubernetes"), userMessages), false);
});

test("a quote attributed to a message not in the batch is rejected", () => {
  assert.equal(evidenceSupports(op("deploy with", "a1"), userMessages), false);
});

test("the quote is unescaped before matching, so prompt escaping round-trips", () => {
  // The model copied the escaped form the prompt showed it.
  assert.equal(
    evidenceSupports(op("&lt;Terraform&gt; &amp; Ansible"), userMessages),
    true,
  );
});

test("a quote with fewer than four non-whitespace characters is rejected", () => {
  assert.equal(evidenceSupports(op("  s h  "), userMessages), false);
  assert.equal(evidenceSupports(op("shor", "m2"), userMessages), true);
});
