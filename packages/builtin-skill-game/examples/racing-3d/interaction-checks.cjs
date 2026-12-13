// Playtest for Sunset Circuit: start a race, drive forward with real input
// (keys on the desktop, the on-screen GAS pad on phones), steer, then let the
// clock run out and restart.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  assert.equal((await state(page)).status, "ready");

  await page.getByRole("button", { name: "Play" }).click();
  const start = await waitForState(page, (s) => s.status === "playing");
  assert.equal(start.score, 0, "a race starts with no progress");

  // Hold the gas through the countdown until the car has covered some track.
  let cdp = null;
  let gas = null;
  if (touch) {
    const box = await page.locator("#gas").boundingBox();
    assert.ok(box, "the GAS pad should be on screen on a phone");
    gas = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [gas],
    });
  } else await page.keyboard.down("ArrowUp");
  const driving = await waitForState(page, (s) => s.score >= 20, {
    timeout: 45_000,
  });
  // Lift off at once: the car coasts to a stop well before the first gate.
  if (touch)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  else await page.keyboard.up("ArrowUp");
  assert.ok(await framesChange(page), "the view should move while coasting");

  // Steer a little.
  if (touch) {
    const right = await page.locator("#right").boundingBox();
    await page.touchscreen.tap(
      right.x + right.width / 2,
      right.y + right.height / 2,
    );
  } else {
    await page.keyboard.down("ArrowLeft");
    await sleep(300);
    await page.keyboard.up("ArrowLeft");
  }
  const later = await state(page);
  assert.ok(later.score >= driving.score, "progress never goes backwards");

  // A driver who stops passes no more gates: the clock runs out.
  const end = await waitForState(page, (s) => s.status === "over", {
    timeout: 75_000,
  });
  assert.ok(end.score >= 20, "the final score keeps the distance driven");

  await page.getByRole("button", { name: "Play again" }).click();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.equal(again.score, 0, "a new race starts from zero");
  await sleep(500);
  return true;
};
