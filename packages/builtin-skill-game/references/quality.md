# Playtest

`qa.cjs` plays your game in a fresh offline browser on three viewports and calls your `interaction-checks.cjs` as `async (page, helpers) => true`. A game is only checked by playing it, so the module is required.

## What QA already checks

Runtime exceptions and console errors, any network request, CSP violations, missing glyphs for DOM and Canvas text, a page that scrolls, and a screen that never changes. Phones run with touch events.

## Helpers (second argument)

- `viewport` (`{ name, width, height }`) and `touch` (true on the phone viewports).
- `state(page)`: reads `window.sourceweftGame` as `{ status, score }`.
- `waitForState(page, predicate, { timeout })`: polls until `predicate(state)` is true; throws with the last state otherwise.
- `framesChange(page)`: true when the picture changes between screenshots taken a moment apart.
- `frameHash(page)`, `sleep(ms)`.

Use `page.keyboard`, `page.mouse` and `page.touchscreen.tap(x, y)` for input; choose by `touch`. Software rendering is slow, so wait for states, not for a number of frames, and never assert a frame rate.

## Metrics in qa.json

`metrics` records the page size (`bytes`, `gzipBytes`) and every check records `metrics.readyMs` (navigation until the game leaves `loading`) and the frame rate while your checks ran (`fps`, `p95FrameMs`, `worstFrameMs`). They are for comparison, never a pass or fail: the sandbox renders WebGL in software, far slower than a player's device. Do not report sandbox frame rate as the game's performance.

## What your checks must cover

1. The game reaches a ready state and starts from the documented input.
2. Input changes the game: the score moves, or the picture changes, after steering, jumping or firing.
3. A run can be lost (or won) without cheating: the playtest reaches `over`. Design the game so a player who does nothing eventually loses, or script the failing play.
4. Restart works from the end screen and resets the score.

Example, from the templates:

```js
const assert = require("node:assert/strict");
module.exports = async (page, helpers) => {
  const { viewport, touch, state, waitForState } = helpers;
  const begin = () =>
    touch
      ? page.touchscreen.tap(viewport.width / 2, viewport.height / 2)
      : page.keyboard.press("Space");
  await begin();
  await waitForState(page, (s) => s.status === "playing");
  await waitForState(page, (s) => s.status === "over", { timeout: 45_000 });
  await begin();
  await waitForState(page, (s) => s.status === "playing");
  return true;
};
```

Never return `true` without asserting; never weaken an assertion to pass.

## What it cannot show

It proves the game runs and can be played through, not that it is fun, balanced or smooth on a real device. The visual review looks at the start and play screenshots of every viewport; fix layout problems it finds. Say plainly what was not tested: real touch devices, gamepads, pointer lock, audio and frame rate.
