// Playtest for the Block Topple template. Rewrite the assertions for your own game.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  await waitForState(page, (s) => s.status === "ready", { timeout: 30_000 });

  await page.getByRole("button", { name: "Play" }).click();
  await waitForState(page, (s) => s.status === "playing");

  // Throw every ball at the middle of the tower.
  const x = viewport.width / 2;
  const y = viewport.height * 0.45;
  for (let shot = 0; shot < 5; shot++) {
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await sleep(900);
  }
  assert.ok(
    await framesChange(page),
    "the scene should move while blocks fall",
  );

  const done = await waitForState(page, (s) => s.status === "over", {
    timeout: 60_000,
  });
  assert.ok(done.score > 0, "the throws should knock some blocks off");

  await page.getByRole("button", { name: "Play again" }).click();
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.equal(again.score, 0, "a new round starts from zero");
  return true;
};
