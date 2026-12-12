// Playtest for Crystal Keep: build, defend, fast-forward to an ending, restart.
const assert = require("node:assert/strict");

module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState, framesChange, sleep } = helpers;
  assert.equal((await state(page)).status, "ready");

  // Buttons are clicked on desktop and tapped on the phones.
  const press = async (name) => {
    const button = page.getByRole("button", { name, exact: true });
    await button.waitFor({ state: "visible" });
    if (!touch) return button.click();
    const box = await button.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };
  // Tiles are found through the game's own projection, then tapped for real.
  const tapTile = async (col, row) => {
    const point = await page.evaluate(
      ([c, r]) => window.sourceweftGame.tileCenter(c, r),
      [col, row],
    );
    if (touch) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
  };
  const gold = async () => Number(await page.locator("#gold").textContent());
  const buildBolt = async (col, row) => {
    await tapTile(col, row);
    await page
      .getByRole("button", { name: "Build Bolt" })
      .waitFor({ state: "visible" });
    if (touch) await press("Build Bolt");
    else await page.keyboard.press("1");
  };
  const startWave = async () => {
    if (touch) {
      const box = await page.locator("#wave-btn").boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    } else await page.keyboard.press("Space");
  };

  await press("Play");
  await waitForState(page, (s) => s.status === "playing");
  const startGold = await gold();

  // Build a Bolt tower between two bends of the road; it costs gold.
  await buildBolt(3, 3);
  await sleep(200);
  assert.equal(
    await gold(),
    startGold - 50,
    "building a Bolt tower should cost 50 gold",
  );

  // Start the first wave: the tower must shoot enemies down for points.
  await startWave();
  const scored = await waitForState(page, (s) => s.score > 0, {
    timeout: 40_000,
  });
  assert.ok(scored.score > 0, "defeating an enemy should score");
  assert.ok(await framesChange(page), "enemies and shots should move");

  // Sell the tower again (70% back), leaving the road undefended.
  const beforeSell = await gold();
  if (await page.locator("#panel").isVisible()) await press("Close");
  await tapTile(3, 3);
  await page
    .getByRole("button", { name: /^Sell/ })
    .waitFor({ state: "visible" });
  if (touch) await press(/^Sell/);
  else await page.keyboard.press("s");
  await sleep(200);
  assert.ok((await gold()) >= beforeSell + 35, "selling should refund gold");

  // Fast-forward to 3x and call every remaining wave: the keep must fall.
  if (touch) {
    await press("Game speed");
    await press("Game speed");
  } else {
    await page.keyboard.press("f");
    await page.keyboard.press("f");
  }
  assert.equal(await page.locator("#speed").textContent(), "3x");
  for (let i = 0; i < 7; i++) {
    await startWave();
    await sleep(300);
  }
  const end = await waitForState(
    page,
    (s) => s.status === "over" || s.status === "won",
    { timeout: 60_000 },
  ).catch(async (error) => {
    const hud = await page.locator("#hud").innerText();
    throw new Error(`${error.message}; HUD: ${hud.replace(/\s+/g, " ")}`);
  });
  assert.equal(end.status, "over", "an undefended keep should fall");

  // Restart resets the run: zero score, starting gold, no towers.
  await press("Play again");
  const again = await waitForState(page, (s) => s.status === "playing");
  assert.equal(again.score, 0, "a new run starts from zero");
  assert.equal(await gold(), startGold, "a new run starts with fresh gold");

  // Leave a lively board for the final screenshot: two towers and a wave.
  await buildBolt(3, 3);
  await buildBolt(4, 6);
  await startWave();
  await sleep(4000);
  assert.equal((await state(page)).status, "playing");
  return true;
};
