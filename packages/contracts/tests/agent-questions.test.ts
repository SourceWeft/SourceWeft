import assert from "node:assert/strict";
import test from "node:test";
import {
  TOOL_CONFIRMATION_FINISH_REASON,
  USER_QUESTION_FINISH_REASON,
  isUserPausedFinishReason,
} from "../src/agent-questions";
import { CURRENT_PAGE_FINISH_REASON } from "../src/on-screen";

test("the existing paused reasons still count as paused", () => {
  assert.equal(isUserPausedFinishReason(USER_QUESTION_FINISH_REASON), true);
  assert.equal(
    isUserPausedFinishReason(TOOL_CONFIRMATION_FINISH_REASON),
    true,
  );
});

test("the new finish reason counts as paused", () => {
  assert.equal(isUserPausedFinishReason(CURRENT_PAGE_FINISH_REASON), true);
});

test("an unrelated or missing reason is not paused", () => {
  assert.equal(isUserPausedFinishReason("stop"), false);
  assert.equal(isUserPausedFinishReason(null), false);
  assert.equal(isUserPausedFinishReason(undefined), false);
});
