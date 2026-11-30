import assert from "node:assert/strict";
import { test } from "node:test";

import { createGenerationObservation } from "../src/observe/generation";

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
