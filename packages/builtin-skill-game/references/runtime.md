# Runtime: what a game may use

## Libraries (provisioned, pinned, offline)

Import them from `main.js`; the bundler resolves only these and your own files:

| Import                      | Version | Use                                        |
| --------------------------- | ------- | ------------------------------------------ |
| `three`, `three/addons/...` | 0.187.0 | 3D rendering, loaders, controls            |
| `@dimforge/rapier3d-compat` | 0.21.0  | 3D physics (WebAssembly inside the script) |
| `@dimforge/rapier2d-compat` | 0.21.0  | 2D physics                                 |

Anything else (`import x from "lodash"`, a URL, a file outside the project, a computed import that leaves the project) fails the build. Plain Canvas 2D, WebAudio and DOM need no import. Do not add a CDN `<script>`.

## Your own assets

- Images (`.png .jpg .webp .gif .svg`) and audio (`.mp3 .wav .ogg`) import as data URLs: `import sprite from "./sprite.png"; image.src = sprite;`
- Models and binaries (`.glb .bin .wasm`) import as bytes (`Uint8Array`): `new GLTFLoader().parseAsync(bytes.buffer, "")`.
- Shaders (`.glsl .vert .frag`) import as text.
- Procedural geometry and WebAudio synthesis cost no bytes; prefer them. The whole page must stay under 25 MB, and three.js with Rapier already take about 5 MB.
- `generate_image` can make textures and sprites; save them in the project and import them.
- Meshopt-compressed models work with `three/addons/libs/meshopt_decoder.module.js`. Draco and KTX2 decoders are not available: ship uncompressed or Meshopt models.

## What the page declares

Put these in the `sourceweft:artifact` metadata `capabilities`. Declare only what the game uses; an undeclared capability stays blocked.

- `runtime.compute`: WebAssembly and Web Workers. Required for Rapier. three.js alone and Canvas 2D do not need it.
- `runtime.device`: gamepad, accelerometer/gyroscope, autoplay and screen wake lock.
- `runtime.pointer-lock`: `canvas.requestPointerLock()` for mouse look. Always keep a way to play without it.
- `storage`: best scores and settings, see `storage.md`.

The frame has no network, no `localStorage`, no `eval` or `new Function`, and no popups. `renderer.getContext()` WebGL works; WebGL2 is available in current browsers but check for WebGL failure and show a message instead of a blank screen.

## Text

Embedded fonts are chosen from the names found in the page. Name the family in CSS (a custom property such as `--game-font`) and read it from script for Canvas text, as the templates do. Characters in your source files are embedded automatically. Text drawn in WebGL textures follows the same rule. A symbol the font lacks (hearts, arrows) must be drawn as a shape.
