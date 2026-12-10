# Game design checklist

Build the loop first, then the polish. Everything below is already shaped in the templates; keep the structure when you rewrite them.

## Loop and state

- Fixed timestep for rules and physics (1/60 s accumulator, clamp the frame time to 0.1 s), render every animation frame. Never tie gameplay speed to the frame rate.
- One `game` state object with a `status`: `ready`, `playing`, `paused`, `over` (and `won`). The HUD and overlays read it.
- Expose `window.sourceweftGame = { status, score }` (getters). The playtest reads it; it also documents the game's real state.
- Pause on `blur`, on `Escape` and `P`. Never run the simulation while hidden; browsers throttle timers anyway.
- Restart must be one action from the game over screen and reset every piece of state.

## Input

- Provide keyboard and touch from the start. One input layer produces the same actions for both: lanes and jump from keys or swipes, steer from keys or drag, aim and fire from click or tap.
- `touch-action: none` and `user-select: none` on the playfield; `preventDefault` on game keys so the page does not scroll.
- Touch targets at least 44 px. Do not rely on hover, right click or a keyboard only key.
- Gamepad (needs `runtime.device`): poll `navigator.getGamepads()` each frame; dead zone 0.15.

## Audio

- Create the `AudioContext` inside the first user gesture and `resume()` it; before that, stay silent.
- Short synthesized blips (oscillator + exponential gain ramp) give feedback for free. Keep volumes low and offer a way to mute if there is music.

## Phones

- The canvas fills the viewport (`100%` of a fixed, non-scrolling body). Handle `resize` and rotation; cap `devicePixelRatio` at 2.
- Keep the playfield readable at 390×844 and 844×390: HUD at the edges, text lines short, overlay text wrapped, nothing important under the notch (`env(safe-area-inset-*)`).
- In 3D, widen the field of view when the aspect is narrow so the whole play area is visible.

## Performance

- Allocate nothing per frame: pool obstacles, particles and projectiles; reuse vectors.
- three.js: share geometries and materials, use `InstancedMesh` for hundreds of copies, keep shadow maps at 1024, few lights, no per-frame traversal. Prefer emissive materials and fog over post-processing.
- Rapier: use box, ball and capsule colliders, enable CCD only for fast projectiles, let bodies sleep, remove bodies that leave the play area.
- Canvas 2D: draw only what is visible, batch paths of one colour.

## Feel

- Feedback on every action within one frame: particles, a short screen shake on damage (decays in 0.3–0.5 s), a sound, a number that pops. Ease movement (exponential smoothing) instead of snapping.
- Difficulty ramps with time; the first seconds are fair and teach the controls. A game over is reachable and a restart is instant.
- A clear goal on the start screen: the title, the controls, the objective, in three short lines.

## Look

- Choose one palette of 4–5 colours with a dark background and one bright accent. Use gradients, glow and fog for depth, not texture files.
- Procedural shapes (boxes, spheres, paths) with consistent materials look deliberate; mixed styles do not.
- HUD in the embedded font, large enough to read on a phone (20 px and up).
