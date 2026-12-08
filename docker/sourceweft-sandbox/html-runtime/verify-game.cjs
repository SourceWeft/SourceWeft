"use strict";
// Proves, with the provisioned tooling only, that a single-file 3D game builds
// offline and runs under the published page's policy: WebGL draws, physics
// (WebAssembly) steps, an addon, a texture and a model parse load from the
// bundle, and nothing leaves the page. Run in CI and while building both
// sandbox images.
//
//   node verify-game.cjs [output-directory]
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { bundleGame } = require("./game-bundle.cjs");
const { bundle } = require("./bundle.cjs");
const { openDocument, inspect } = require("./browser.cjs");

// 1x1 green PNG, imported as a data URL texture.
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==";

const GAME = `
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import pixel from "./pixel.png";

async function main() {
  await RAPIER.init();
  await MeshoptDecoder.ready;
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), body);

  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("game") });
  renderer.setSize(320, 240, false);
  renderer.setClearColor(0x102040);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100);
  camera.position.set(0, 1, 6);
  const texture = await new THREE.TextureLoader().loadAsync(pixel);
  const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ map: texture }));
  scene.add(cube);
  const model = await new GLTFLoader().parseAsync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [] }] }), "");

  const state = { frames: 0, startY: body.translation().y };
  renderer.setAnimationLoop(() => {
    world.step();
    cube.position.y = body.translation().y;
    renderer.render(scene, camera);
    state.frames += 1;
    if (state.frames === 20) {
      renderer.setAnimationLoop(null);
      // Read in the same task as the draw, before the buffer is cleared.
      cube.position.y = 1;
      renderer.render(scene, camera);
      const gl = renderer.getContext();
      const read = (x, y) => {
        const pixels = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return Array.from(pixels.slice(0, 3));
      };
      state.center = read(gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
      state.endY = body.translation().y;
      state.model = Boolean(model.scene);
      window.__game = state;
    }
  });
}
main().catch((error) => { window.__game = { error: String(error) }; });
`;

const page = (
  capabilities,
) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="sourceweft:artifact" content='${JSON.stringify({ schemaVersion: 1, ...(capabilities ? { capabilities } : {}) })}'>
<title>Game runtime check</title><style>body{margin:0;background:#000}canvas{width:320px;height:240px}</style></head>
<body><canvas id="game"></canvas><script src="game.js"></script></body></html>`;

async function run(file) {
  const session = await openDocument(file, { width: 640, height: 480 });
  try {
    await session.page.waitForFunction(() => window.__game, null, {
      timeout: 90_000,
    });
    const state = await session.page.evaluate(() => window.__game);
    const report = await inspect(session);
    return { state, issues: report.issues, requests: session.requests };
  } finally {
    await session.close();
  }
}

async function main(directory) {
  const project = path.join(directory, "project");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "main.js"), GAME);
  fs.writeFileSync(
    path.join(project, "pixel.png"),
    Buffer.from(PIXEL, "base64"),
  );
  const script = await bundleGame({
    entry: path.join(project, "main.js"),
    output: path.join(project, "game.js"),
  });

  const build = (name, capabilities) => {
    const draft = path.join(project, `${name}.html`);
    fs.writeFileSync(draft, page(capabilities));
    return bundle({
      source: draft,
      output: path.join(directory, `${name}.html`),
      fontDirectory: process.env.SOURCEWEFT_HTML_FONTS,
    });
  };

  const game = build("game", ["runtime.compute"]);
  const declared = await run(game.file);
  assert.equal(declared.state.error, undefined);
  assert.deepEqual(declared.issues, []);
  assert.deepEqual(declared.requests, []);
  assert.equal(declared.state.model, true);
  assert.ok(
    declared.state.endY < declared.state.startY,
    "physics did not step",
  );
  // The cube carries the green texture, drawn over a dark blue background.
  const [red, green, blue] = declared.state.center;
  assert.ok(
    green > 200 && red < 50 && blue < 50,
    `WebGL did not draw the textured cube: ${declared.state.center}`,
  );

  // Without the declaration the same game must fail: physics needs WebAssembly.
  const strict = await run(build("strict", null).file);
  assert.match(String(strict.state.error), /WebAssembly|Content Security/);
  assert.deepEqual(strict.requests, []);

  const summary = {
    passed: true,
    scriptBytes: script.bytes,
    pageBytes: game.bytes,
    state: declared.state,
  };
  fs.writeFileSync(
    path.join(directory, "game-runtime.json"),
    JSON.stringify(summary, null, 2),
  );
  console.log(JSON.stringify(summary));
}

main(
  path.resolve(
    process.argv[2] ||
      fs.mkdtempSync(path.join(os.tmpdir(), "sourceweft-game-")),
  ),
).catch((error) => {
  console.error(error);
  process.exit(1);
});
