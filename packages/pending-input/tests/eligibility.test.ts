import assert from "node:assert/strict";
import { test } from "node:test";
import { decideSteer, turnSettingsKey } from "../src/index";

const run = {
  runId: "r1",
  ownerUserId: "u1",
  status: "running",
  userChat: true,
  settingsKey: turnSettingsKey({
    llm: { profileAlias: "chat-default" },
    sourceIds: ["s2", "s1"],
  }),
  sourceScopeIds: ["s1", "s2"],
  usableInputTokens: 1000,
};
const item = {
  authorUserId: "u1",
  holdCode: null,
  usesCommandOrSkill: false,
  settingsKey: turnSettingsKey({
    sourceIds: ["s1", "s2"],
    llm: { profileAlias: "chat-default" },
    content: "x",
  }),
  mentionedSourceIds: ["s1"],
  estimatedTokens: 10,
};

test("all six conditions met steers", () =>
  assert.deepEqual(decideSteer(item, run), { kind: "steer" }));

const cases: Array<[string, unknown, unknown, string]> = [
  ["no run", item, null, "no_active_run"],
  ["held", { ...item, holdCode: "previous_run_failed" }, run, "held"],
  ["other member", { ...item, authorUserId: "u2" }, run, "not_run_owner"],
  [
    "waiting for approval",
    item,
    { ...run, status: "waiting_for_approval" },
    "run_not_running",
  ],
  [
    "cancel requested",
    item,
    { ...run, status: "cancel_requested" },
    "run_not_running",
  ],
  ["scheduled run", item, { ...run, userChat: false }, "run_not_user_chat"],
  [
    "slash command",
    { ...item, usesCommandOrSkill: true },
    run,
    "uses_command_or_skill",
  ],
  [
    "model changed",
    {
      ...item,
      settingsKey: turnSettingsKey({
        llm: { profileAlias: "other" },
        sourceIds: ["s1", "s2"],
      }),
    },
    run,
    "settings_differ",
  ],
  [
    "mention outside scope",
    { ...item, mentionedSourceIds: ["s9"] },
    run,
    "settings_differ",
  ],
  ["over the input limit", { ...item, estimatedTokens: 1001 }, run, "too_large"],
];
for (const [name, i, r, reason] of cases) {
  test(`next turn: ${name}`, () =>
    assert.deepEqual(decideSteer(i as never, r as never), {
      kind: "next_turn",
      reason,
    }));
}
test("size is not checked when either number is unknown", () => {
  assert.deepEqual(
    decideSteer(
      { ...item, estimatedTokens: 5000 },
      { ...run, usableInputTokens: null },
    ),
    { kind: "steer" },
  );
});
test("settings key ignores content fields, key order and id order", () => {
  assert.equal(
    turnSettingsKey({
      content: "a",
      onScreen: { x: 1 },
      timezone: "UTC",
      tools: { search: true },
      sourceIds: ["b", "a"],
    }),
    turnSettingsKey({
      sourceIds: ["a", "b"],
      tools: { search: true },
      llm: null,
    }),
  );
});
