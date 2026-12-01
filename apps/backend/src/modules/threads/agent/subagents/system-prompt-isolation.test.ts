import assert from "node:assert/strict";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { MemorySaver } from "@langchain/langgraph";
import { StateBackend, createDeepAgent } from "deepagents";
import { test } from "vitest";
import { ScriptedChatModel } from "../../../../test/chat-model";
import { createExploreSubagent } from "./explore";
import { createGeneralPurposeSubagent } from "./general-purpose";
import { createPlanSubagent } from "./plan";

// The root agent's system prompt carries the user's private memories. A
// delegate must be built from its own prompt, never the root's: this runs the
// installed SDK, so it fails if a delegate starts inheriting it.
test("task delegates never receive the root system prompt", async () => {
  const marker = "<user_memory>private-note</user_memory>";
  const types = ["general-purpose", "explore", "plan"];
  const seen: string[] = [];
  let rootCalls = 0;
  const model = new ScriptedChatModel((messages) => {
    const all = JSON.stringify(messages.map((message) => message.content));
    seen.push(all);
    if (!all.includes("delegate the work")) return new AIMessage("child done");
    return rootCalls++ === 0
      ? new AIMessage({
          content: "",
          tool_calls: types.map((type) => ({
            id: `task-${type}`,
            name: "task",
            args: { description: `job for ${type}`, subagent_type: type },
          })),
        })
      : new AIMessage("root done");
  });
  const backend = new StateBackend();
  const delegate = { availableTools: [], middleware: [] };

  const agent = createDeepAgent({
    model: model as never,
    systemPrompt: marker,
    backend,
    checkpointer: new MemorySaver(),
    subagents: [
      createGeneralPurposeSubagent({ ...delegate, interruptOn: {} }),
      createExploreSubagent({ ...delegate, backend }),
      createPlanSubagent({ ...delegate, backend }),
    ],
  });
  await agent.invoke(
    { messages: [new HumanMessage("delegate the work")] },
    { configurable: { thread_id: "system-prompt-isolation" } },
  );

  const children = seen.filter((all) => !all.includes("delegate the work"));
  assert.equal(children.length, types.length);
  assert.ok(children.every((all) => !all.includes("private-note")));
  // The marker was really in play: the root saw it.
  assert.ok(seen.some((all) => all.includes("private-note")));
});
