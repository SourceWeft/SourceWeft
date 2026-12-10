// Playtest for the Neon Lanes template. Rewrite the assertions for your own game.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  assert.equal((await state(page)).status, "ready");

  await page.getByRole("button", { name: "Play" }).click();
  await waitForState(page, (s) => s.status === "playing");
  const first = await state(page);

  // Input: change lane and jump, the picture must keep moving.
  if (touch) {
    const x = viewport.width / 2;
    const y = viewport.height * 0.6;
    await page.touchscreen.tap(x, y);
  } else {
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowUp");
  }
  await sleep(400);
  const later = await waitForState(page, (s) => s.score > first.score);
  assert.ok(later.score > first.score, "the score should grow while running");
  assert.ok(await framesChange(page), "the road should scroll");

  // A runner that never steers meets the first obstacle in the middle lane.
  await waitForState(page, (s) => s.status === "over", { timeout: 45_000 });
  await page.getByRole("button", { name: "Play again" }).click();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.ok(again.score < 10, "a new run should start from zero");
  return true;
};
