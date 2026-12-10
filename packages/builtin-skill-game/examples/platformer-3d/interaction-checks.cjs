// Playtest for Skyhop Isles: start, collect the first gem, walk off the edge
// until every life is gone, then restart.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  assert.equal((await state(page)).status, "ready");

  await page.getByRole("button", { name: "Play" }).click();
  await waitForState(page, (s) => s.status === "playing");
  const lives = () => page.evaluate(() => window.sourceweftGame.lives);
  assert.equal(await lives(), 3, "a run starts with three lives");

  // Real input on both kinds of device: keys on desktop, the on-screen
  // joystick (CDP touch events, so the page sees genuine touches) on phones.
  let cdp = null;
  let stickAt = null;
  if (touch) {
    cdp = await page.context().newCDPSession(page);
    const box = await page.locator("#stick").boundingBox();
    stickAt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: stickAt.x, y: stickAt.y, id: 1 }],
    });
  }
  const push = async (dx, dy, key) => {
    if (touch)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: stickAt.x + dx, y: stickAt.y + dy, id: 1 }],
      });
    else await page.keyboard.down(key);
  };
  const release = async (key) => {
    if (touch)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    else await page.keyboard.up(key);
  };

  // Walk forward: the first gem sits two steps ahead of the spawn point.
  await push(0, -60, "ArrowUp");
  const scored = await waitForState(page, (s) => s.score > 0, {
    timeout: 15_000,
  });
  assert.ok(scored.score >= 100, "walking into the first gem scores it");
  assert.ok(await framesChange(page), "the hero and camera move");

  // Then hold left until the island ends: every fall costs a life.
  await push(-60, 0, "ArrowLeft");
  if (!touch) await page.keyboard.up("ArrowUp");
  await page.waitForFunction(() => window.sourceweftGame.lives < 3, null, {
    timeout: 30_000,
  });
  const over = await waitForState(page, (s) => s.status === "over", {
    timeout: 60_000,
  });
  await release("ArrowLeft");
  assert.equal(await lives(), 0, "the run ends when the last life is lost");
  assert.ok(over.score >= 100, "the gem still counts on the end screen");

  // Restart from the end screen: a fresh run with full lives and no score.
  await page.getByRole("button", { name: "Play again" }).click();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.equal(again.score, 0, "a new run starts from zero");
  assert.equal(await lives(), 3, "lives are restored");

  // A short hop so the final screenshot shows the hero in motion.
  if (touch)
    await page.touchscreen.tap(viewport.width - 70, viewport.height - 70);
  else await page.keyboard.press("Space");
  await sleep(250);
  return true;
};
