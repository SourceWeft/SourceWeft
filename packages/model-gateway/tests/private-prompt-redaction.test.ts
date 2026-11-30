import assert from "node:assert/strict";
import { test } from "node:test";

import { createGenerationObservation } from "../src/observe/generation";
import { redactPrivatePromptBlocks } from "../src/observe/redact";

const SENTINEL = "SENTINEL-private-memory-7f3a";

// Long enough that the 500-character preview ends between the memory and the
// closing tag: redacting after the cut would keep the memory.
const prompt = [
  "p".repeat(300),
  "<user_memory>",
  `<memory id="m" scope="user">${SENTINEL} ${"m".repeat(400)}</memory>`,
  "</user_memory>",
  "after",
].join("\n");

const shapes = {
  "string content": prompt,
  "content parts": [{ type: "text", text: prompt }],
  "parts split inside the block": [
    { type: "text", text: prompt.slice(0, prompt.indexOf(SENTINEL)) },
    { type: "text", text: prompt.slice(prompt.indexOf(SENTINEL)) },
  ],
  "serialized messages": JSON.stringify([{ role: "system", content: prompt }]),
};

for (const [name, content] of Object.entries(shapes)) {
  test(`an observed chat call carries no memory with ${name}`, () => {
    const { start } = createGenerationObservation({
      operation: "chat.stream",
      payload: {
        model: "test",
        messages: [{ role: "system", content: content as never }],
      },
      target: {
        provider: "p",
        providerModel: "m",
        routeDecision: { mode: "GLOBAL", strategy: "single" },
      } as never,
    });
    const observed = JSON.stringify(start);

    assert.ok(prompt.indexOf(SENTINEL) < 500);
    assert.equal(observed.includes(SENTINEL), false);
    assert.ok(observed.includes("[REDACTED]"));
  });
}

test("an observed chat call carries no memory from a memory tool result", () => {
  // The memory tool echoes the saved memory so the owner's chat card can show
  // it; replayed as a tool message it must not reach an admin-readable trace.
  const result = JSON.stringify({
    type: "memory_tool_result",
    ok: true,
    action: "added",
    memory: { id: "m", scope: "user", content: `${SENTINEL} ${"m".repeat(600)}` },
  });
  const { start } = createGenerationObservation({
    operation: "chat.stream",
    payload: {
      model: "test",
      messages: [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "c1", name: "memory_save", args: { content: SENTINEL } },
          ],
        },
        { role: "tool", toolCallId: "c1", content: result },
      ],
    } as never,
    target: {
      provider: "p",
      providerModel: "m",
      routeDecision: { mode: "GLOBAL", strategy: "single" },
    } as never,
  });
  const observed = JSON.stringify(start);

  assert.equal(observed.includes(SENTINEL), false);
  assert.ok(observed.includes("redacted"));
});

// Payloads are untrusted and redacted whole: a long backslash run must not
// block the event loop. Quadratic backtracking takes many seconds here.
test("redaction stays fast on a long run of backslashes", () => {
  const run = "\\".repeat(200_000);
  const inputs = [
    run,
    `${run} user_memory`,
    `user_memory ${run}`,
    `<user_memory>${run}`,
    `<user_memory>\n${run}`,
    `<user_memory>\n${run}</user_memory>`,
  ];

  for (const input of inputs) {
    const startedAt = performance.now();
    redactPrivatePromptBlocks(input);
    assert.ok(performance.now() - startedAt < 1000, input.slice(0, 20));
  }
});
