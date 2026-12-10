// Playtest for the Starfall template. Rewrite the assertions for your own game:
// start it, prove input changes the picture, reach game over, restart.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange } = helpers;
  const begin = () =>
    touch
      ? page.touchscreen.tap(viewport.width / 2, viewport.height / 2)
      : page.keyboard.press("Space");

  assert.equal((await state(page)).status, "ready");
  assert.ok(await framesChange(page), "the title screen should animate");

  await begin();
  await waitForState(page, (s) => s.status === "playing");
  const first = await state(page);

  // Steer, then check the score moves and the picture keeps changing.
  if (touch)
    await page.touchscreen.tap(viewport.width * 0.25, viewport.height / 2);
  else await page.keyboard.down("ArrowLeft");
  await helpers.sleep(500);
  if (!touch) await page.keyboard.up("ArrowLeft");
  const later = await waitForState(page, (s) => s.score > first.score);
  assert.ok(later.score > first.score, "the score should grow while playing");
  assert.ok(
    await framesChange(page),
    "the picture should change while playing",
  );

  // Stand still: rocks aimed at the ship end the run.
  await waitForState(page, (s) => s.status === "over", { timeout: 45_000 });

  // Restart from the game over screen.
  await begin();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.ok(again.score < 5, "a new run should start from zero");
  return true;
};
