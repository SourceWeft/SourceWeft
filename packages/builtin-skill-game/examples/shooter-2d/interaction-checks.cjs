// Playtest for Dusk Raider: start, shoot the first walker for points, jump,
// then stand still until the wave wears the hero down, and restart.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  // The game publishes where its touch pads are, in CSS pixels.
  const pads = await page.evaluate(() => window.sourceweftGame.pads);
  const begin = () =>
    touch
      ? page.touchscreen.tap(viewport.width / 2, viewport.height * 0.3)
      : page.keyboard.press("Enter");
  const tapPad = (name) => page.touchscreen.tap(pads[name].x, pads[name].y);

  assert.equal((await state(page)).status, "ready");
  assert.ok(await framesChange(page), "the title screen should animate");

  await begin();
  const first = await waitForState(page, (s) => s.status === "playing");
  assert.equal(first.score, 0, "a run starts from zero");

  // Fire to the right, where the first walkers come from, until one falls.
  const deadline = Date.now() + 15_000;
  if (!touch) await page.keyboard.down("x");
  while ((await state(page)).score === 0 && Date.now() < deadline) {
    if (touch) await tapPad("fire");
    await sleep(120);
  }
  if (!touch) await page.keyboard.up("x");
  const scored = await state(page);
  assert.ok(scored.score > 0, "shooting a walker should score");

  // Jump: the picture keeps changing while the hero moves.
  if (touch) await tapPad("jump");
  else await page.keyboard.press("Space");
  assert.ok(
    await framesChange(page),
    "the picture should change while playing",
  );

  // Stand still: walkers and drones close in and take the three lives.
  await waitForState(page, (s) => s.status === "over", { timeout: 50_000 });

  // The end screen waits a moment before it accepts a restart.
  await sleep(1200);
  await begin();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.equal(again.score, 0, "a new run should start from zero");

  // Leave a moment of fresh play (and shots) for the final screenshot.
  if (touch)
    for (let i = 0; i < 6; i++) (await tapPad("fire"), await sleep(100));
  else {
    await page.keyboard.down("x");
    await sleep(700);
    await page.keyboard.up("x");
  }
  return true;
};
