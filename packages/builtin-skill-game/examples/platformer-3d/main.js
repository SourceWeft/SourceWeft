// Skyhop Isles: a 3D floating-island platformer. three.js + Rapier reference game.
//
// Structure to keep when you change the game:
//  - Rapier (WebAssembly) is initialised once; the page declares runtime.compute
//  - the hero is a kinematic capsule moved by Rapier's KinematicCharacterController;
//    gravity, coyote time and jump buffering are game rules on top of it
//  - rules and physics run in fixed 1/60 s steps; rendering interpolates
//  - one input layer: keyboard, mouse drag, and a touch joystick + jump button
//  - window.sourceweftGame exposes { status, score } (plus lives, gems) for the playtest

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { createHero } from "./hero.js";
import { buildLevel, buildSky, GEMS_NEEDED, PALETTE, SPAWN } from "./level.js";
import { createParticles } from "./particles.js";
import { setAudioRunning, sfx, unlockAudio } from "./audio.js";

const $ = (id) => document.getElementById(id);
const canvas = $("game");
const ui = {
  overlay: $("overlay"),
  title: $("title"),
  hint: $("hint"),
  controls: $("controls"),
  stats: $("stats"),
  play: $("play"),
  hud: $("hud"),
  gems: $("gems"),
  sub: $("sub"),
  lives: $("lives"),
  pause: $("pause"),
  toast: $("toast"),
  flash: $("flash"),
  touch: $("touch"),
  stick: $("stick"),
  knob: $("knob"),
  jump: $("jump"),
};
const storage = window.sourceweft?.storage;

// ── tuning ──────────────────────────────────────────────────────────────────
const STEP = 1 / 60;
const LIVES = 3;
const RUN_SPEED = 6.5;
const GROUND_ACCEL = 60;
const AIR_ACCEL = 24;
const RISE_GRAVITY = 26;
const FALL_GRAVITY = 42; // heavier on the way down: snappy, readable arcs
const JUMP_SPEED = 10.5;
const COYOTE_TIME = 0.12; // jump shortly after leaving a ledge
const JUMP_BUFFER = 0.14; // a press just before landing still jumps
const VOID_Y = -14;
const CAPSULE_HALF = 0.3;
const CAPSULE_RADIUS = 0.35;
const FOOT = CAPSULE_HALF + CAPSULE_RADIUS + 0.02; // capsule centre to feet

const game = {
  status: "loading", // loading | ready | playing | paused | over | won
  score: 0,
  best: 0,
  gems: 0,
  lives: LIVES,
  time: 0,
  levelTime: 0,
  respawn: 0,
  invulnerable: 0,
  ended: 0, // seconds since the run ended (drives the end animation)
  portalOpen: false,
  shake: 0,
};
window.sourceweftGame = {
  get status() {
    return game.status;
  },
  get score() {
    return game.score;
  },
  get lives() {
    return game.lives;
  },
  get gems() {
    return game.gems;
  },
};

// ── renderer, post-processing, lights ───────────────────────────────────────
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
} catch (error) {
  ui.title.textContent = "WebGL is unavailable";
  ui.hint.textContent = "This game needs a browser with WebGL enabled.";
  throw error;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // soft edges come from shadow.radius
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(PALETTE.horizon, 34, 125);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);

// Render into a multisampled HDR target so emissive gems can bloom.
const composer = new EffectComposer(
  renderer,
  new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.55, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());

scene.add(new THREE.HemisphereLight(0xc6ccff, 0x7a4f6e, 1.25));
const sun = new THREE.DirectionalLight(PALETTE.sun, 2.7);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 4;
Object.assign(sun.shadow.camera, {
  left: -16,
  right: 16,
  top: 16,
  bottom: -16,
  near: 1,
  far: 70,
});
scene.add(sun, sun.target);
const { sky, sunDirection } = buildSky(scene);
const SUN_OFFSET = sunDirection.clone().multiplyScalar(30);

// Adaptive quality: start with bloom and MSAA, step down while frames are slow
// (an old phone, or software rendering) and never step back up mid-session.
const QUALITY = [
  { composer: true, samples: 4, ratio: 2 },
  { composer: true, samples: 0, ratio: 1.5 },
  { composer: false, samples: 0, ratio: 1.25 },
  { composer: false, samples: 0, ratio: 1 },
];
// A software renderer (a VM, a blocklisted GPU) starts on the lightest level and
// never compiles the bloom shaders at all.
const gl = renderer.getContext();
const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
const gpuName = String(
  gl.getParameter(
    debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
  ) || "",
);
const softwareGpu = /swiftshader|llvmpipe|software/i.test(gpuName);
let qualityLevel = 0;
let quality = QUALITY[0];
const frameWindow = { start: 0, frames: 0, slow: 0, warmup: 1 };
function setQuality(level) {
  qualityLevel = level;
  quality = QUALITY[level];
  for (const target of [composer.renderTarget1, composer.renderTarget2]) {
    target.samples = quality.samples;
    target.dispose(); // reallocated with the new sample count on next use
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.ratio));
  resize();
  frameWindow.warmup = 1;
}
function adaptQuality(now) {
  if (game.status !== "ready" && game.status !== "playing") {
    frameWindow.frames = 0;
    return;
  }
  if (frameWindow.frames++ === 0) frameWindow.start = now;
  const seconds = (now - frameWindow.start) / 1000;
  if (seconds < 1.2 || frameWindow.frames < 6) return;
  const fps = (frameWindow.frames - 1) / seconds;
  frameWindow.frames = 0;
  // Skip the first window after a change: it includes shader compilation.
  if (frameWindow.warmup-- > 0) return;
  frameWindow.slow = fps < 32 ? frameWindow.slow + 1 : 0;
  if (frameWindow.slow >= 2 && qualityLevel < QUALITY.length - 1) {
    frameWindow.slow = 0;
    setQuality(qualityLevel + 1);
  }
}

const cam = {
  yaw: 0,
  yawGoal: 0,
  pitch: 0.3,
  distance: 6.6,
  current: 6.6,
  target: new THREE.Vector3(),
  shakeOffset: new THREE.Vector3(),
  viewX: 0,
  viewY: 0,
};

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(width, height);
  camera.aspect = width / height;
  // Portrait phones need a wider view and a farther camera to see the next jump.
  const portrait = camera.aspect < 0.8;
  camera.fov = portrait ? 72 : camera.aspect > 1.9 ? 50 : 55;
  cam.distance = portrait ? 7.8 : 6.6;
  camera.updateProjectionMatrix();
  placeStick(null);
}
window.addEventListener("resize", resize);

// ── world ───────────────────────────────────────────────────────────────────
let world;
let level;
let controller;
let heroBody;
let heroCollider;
const hero = createHero();
scene.add(hero.root);
const particles = createParticles(scene);

// A soft blob under the hero makes jump landings easy to judge.
const blob = new THREE.Mesh(
  new THREE.CircleGeometry(0.42, 24),
  new THREE.MeshBasicMaterial({
    color: 0x2b1d3a,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  }),
);
blob.rotation.x = -Math.PI / 2;
scene.add(blob);

// Floating motes drifting around the camera add depth to the air.
const MOTES = 180;
const motePositions = new Float32Array(MOTES * 3);
for (let i = 0; i < MOTES * 3; i++)
  motePositions[i] = (Math.random() - 0.5) * 40;
const moteGeometry = new THREE.BufferGeometry();
moteGeometry.setAttribute(
  "position",
  new THREE.BufferAttribute(motePositions, 3),
);
const motes = new THREE.Points(
  moteGeometry,
  new THREE.PointsMaterial({
    color: 0xffe2c8,
    size: 0.09,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }),
);
motes.frustumCulled = false;
scene.add(motes);

const player = {
  pos: SPAWN.clone().add(new THREE.Vector3(0, FOOT, 0)),
  prev: new THREE.Vector3(),
  render: new THREE.Vector3(),
  vel: new THREE.Vector3(),
  grounded: false,
  coyote: 0,
  buffer: 0,
  jumpHeld: false,
  ground: null,
  checkpoint: SPAWN.clone(),
  groundY: 0,
  stepTimer: 0,
};
player.prev.copy(player.pos);

function buildWorld() {
  world = new RAPIER.World({ x: 0, y: 0, z: 0 }); // the hero applies its own gravity
  level = buildLevel(scene, world, RAPIER);
  heroBody = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      player.pos.x,
      player.pos.y,
      player.pos.z,
    ),
  );
  heroCollider = world.createCollider(
    RAPIER.ColliderDesc.capsule(CAPSULE_HALF, CAPSULE_RADIUS),
    heroBody,
  );
  controller = world.createCharacterController(0.02);
  controller.enableAutostep(0.35, 0.2, false);
  controller.enableSnapToGround(0.3);
  controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
  controller.setSlideEnabled(true);
  world.step(); // fill the query structures before the first ray cast
}

// ── input ───────────────────────────────────────────────────────────────────
const keys = new Set();
const stick = { id: null, x: 0, y: 0, cx: 0, cy: 0 };
const drag = { id: null, x: 0, y: 0 };
const touchDevice =
  navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches;
const GAME_KEYS = [
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  " ",
  "w",
  "a",
  "s",
  "d",
  "q",
  "e",
];

function jumpPressed() {
  unlockAudio();
  player.buffer = JUMP_BUFFER;
  player.jumpHeld = true;
}
function jumpReleased() {
  player.jumpHeld = false;
}

window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (GAME_KEYS.includes(key)) event.preventDefault();
  unlockAudio();
  if (key === "escape" || key === "p") return togglePause();
  if (game.status !== "playing") {
    if ((key === " " || key === "enter") && !event.repeat) press();
    return;
  }
  if (key === " " && !event.repeat) jumpPressed();
  keys.add(key);
});
window.addEventListener("keyup", (event) => {
  const key = event.key.toLowerCase();
  keys.delete(key);
  if (key === " ") jumpReleased();
});

/** Floating joystick: rests bottom-left, jumps to wherever the thumb lands. */
function placeStick(x, y) {
  const rest = x === null;
  stick.cx = rest ? 96 : x;
  stick.cy = rest ? window.innerHeight - 104 : y;
  ui.stick.style.left = `${stick.cx}px`;
  ui.stick.style.top = `${stick.cy}px`;
}
function moveStick(x, y) {
  let dx = x - stick.cx;
  let dy = y - stick.cy;
  const length = Math.hypot(dx, dy);
  const max = 50;
  if (length > max) {
    dx *= max / length;
    dy *= max / length;
  }
  stick.x = dx / max;
  stick.y = dy / max;
  ui.knob.style.transform = `translate(${dx}px, ${dy}px)`;
}
function releaseStick() {
  stick.id = null;
  stick.x = stick.y = 0;
  ui.knob.style.transform = "";
  placeStick(null);
}

canvas.addEventListener("pointerdown", (event) => {
  unlockAudio();
  const touch = event.pointerType === "touch";
  if (
    touch &&
    game.status === "playing" &&
    event.clientX < window.innerWidth * 0.5 &&
    stick.id === null
  ) {
    stick.id = event.pointerId;
    placeStick(
      Math.max(70, Math.min(event.clientX, window.innerWidth * 0.5 - 70)),
      Math.max(70, Math.min(event.clientY, window.innerHeight - 70)),
    );
    moveStick(event.clientX, event.clientY);
  } else if (drag.id === null) {
    // Right side of a touch screen, or any mouse drag: orbit the camera.
    drag.id = event.pointerId;
    drag.x = event.clientX;
    drag.y = event.clientY;
  }
  canvas.setPointerCapture?.(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (event.pointerId === stick.id) moveStick(event.clientX, event.clientY);
  else if (event.pointerId === drag.id) {
    const scale = event.pointerType === "touch" ? 0.008 : 0.005;
    cam.yawGoal -= (event.clientX - drag.x) * scale;
    cam.yaw = cam.yawGoal;
    cam.pitch = THREE.MathUtils.clamp(
      cam.pitch + (event.clientY - drag.y) * scale,
      0.08,
      1.15,
    );
    drag.x = event.clientX;
    drag.y = event.clientY;
  }
});
function pointerEnd(event) {
  if (event.pointerId === stick.id) releaseStick();
  if (event.pointerId === drag.id) drag.id = null;
}
canvas.addEventListener("pointerup", pointerEnd);
canvas.addEventListener("pointercancel", pointerEnd);

ui.jump.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  ui.jump.classList.add("down");
  jumpPressed();
});
for (const type of ["pointerup", "pointercancel", "pointerleave"])
  ui.jump.addEventListener(type, () => {
    ui.jump.classList.remove("down");
    jumpReleased();
  });
ui.play.addEventListener("click", press);
ui.pause.addEventListener("click", togglePause);

function pauseNow() {
  if (game.status !== "playing") return;
  game.status = "paused";
  keys.clear();
  releaseStick();
  jumpReleased();
  setAudioRunning(false);
  syncOverlay();
}
window.addEventListener("blur", pauseNow);
document.addEventListener(
  "visibilitychange",
  () => document.hidden && pauseNow(),
);

function togglePause() {
  if (game.status === "playing") pauseNow();
  else if (game.status === "paused") press();
}

function press() {
  unlockAudio();
  if (ui.overlay.hidden) return; // only from a visible card (the end card appears after a beat)
  if (
    game.status === "ready" ||
    game.status === "over" ||
    game.status === "won"
  )
    startRun();
  else if (game.status === "paused") {
    game.status = "playing";
    setAudioRunning(true);
  }
  syncOverlay();
}

/** Combined move input as x (right) and y (forward), length at most 1. */
const moveInput = new THREE.Vector2();
function readInput() {
  let x = stick.x;
  let y = -stick.y;
  if (keys.has("a") || keys.has("arrowleft")) x -= 1;
  if (keys.has("d") || keys.has("arrowright")) x += 1;
  if (keys.has("w") || keys.has("arrowup")) y += 1;
  if (keys.has("s") || keys.has("arrowdown")) y -= 1;
  moveInput.set(x, y);
  if (moveInput.lengthSq() > 1) moveInput.normalize();
  return moveInput;
}

// ── HUD and overlay ─────────────────────────────────────────────────────────
const HEART =
  '<svg viewBox="0 0 26 24" aria-hidden="true"><path fill="#ff6b7d" stroke="#fff6e8" stroke-width="1.5" d="M13 22 3.6 12.8A5.6 5.6 0 0 1 13 5a5.6 5.6 0 0 1 9.4 7.8Z"/></svg>';
ui.lives.innerHTML = HEART.repeat(LIVES);

function syncHud() {
  const total = level?.gems.length ?? 10;
  ui.gems.textContent = game.portalOpen
    ? `${game.gems} / ${total}`
    : `${game.gems} / ${GEMS_NEEDED}`;
  ui.sub.textContent = game.best
    ? `Score ${game.score}   Best ${game.best}`
    : `Score ${game.score}`;
  [...ui.lives.children].forEach((heart, i) =>
    heart.classList.toggle("lost", i >= game.lives),
  );
}

let toastTimer = 0;
function toast(text, seconds = 1.8) {
  ui.toast.textContent = text;
  ui.toast.classList.add("show");
  toastTimer = seconds;
}

function controlRow(label, ...chips) {
  const keysCell = document.createElement("span");
  keysCell.className = "keys";
  for (const chip of chips) {
    const kbd = document.createElement("kbd");
    kbd.textContent = chip;
    keysCell.append(kbd);
  }
  const text = document.createElement("span");
  text.textContent = label;
  ui.controls.append(keysCell, text);
}
if (touchDevice) {
  controlRow("Move", "Left thumb");
  controlRow("Jump", "Right button");
  controlRow("Look around", "Drag right side");
} else {
  controlRow("Move", "W A S D", "Arrows");
  controlRow("Jump (hold for higher)", "Space");
  controlRow("Look around", "Drag mouse", "Q E");
}

const clockText = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function syncOverlay() {
  const playing = game.status === "playing";
  const ended = game.status === "over" || game.status === "won";
  // End screens wait a moment so the fall or the portal can play out.
  ui.overlay.hidden = playing || (ended && game.ended < 1.1);
  ui.hud.hidden = !(playing || game.status === "paused" || ended);
  ui.touch.hidden = !(playing && touchDevice);
  ui.controls.hidden = ended;
  ui.stats.hidden = !ended;
  if (game.status === "ready") {
    ui.title.textContent = "Skyhop Isles";
    ui.hint.textContent = `Collect ${GEMS_NEEDED} gems, then reach the portal`;
    ui.play.textContent = "Play";
    ui.play.disabled = false;
  } else if (game.status === "paused") {
    ui.title.textContent = "Paused";
    ui.hint.textContent = "The islands will wait for you";
    ui.play.textContent = "Continue";
  } else if (ended) {
    const won = game.status === "won";
    ui.title.textContent = won ? "You made it!" : "Out of lives";
    ui.hint.textContent = won
      ? "The portal carried you home"
      : "The clouds caught you this time";
    ui.stats.textContent =
      `Gems ${game.gems}   Time ${clockText(game.time)}   Score ${game.score}` +
      (game.score >= game.best && game.score > 0
        ? "   New best!"
        : `   Best ${game.best}`);
    ui.play.textContent = "Play again";
  }
}

async function loadBest() {
  try {
    game.best = Number(await storage?.get("best")) || 0;
  } catch {
    game.best = 0;
  }
  syncHud();
}

// ── rules ───────────────────────────────────────────────────────────────────
function startRun() {
  Object.assign(game, {
    status: "playing",
    score: 0,
    gems: 0,
    lives: LIVES,
    time: 0,
    levelTime: 0,
    respawn: 0,
    invulnerable: 0,
    ended: 0,
    portalOpen: false,
    shake: 0,
  });
  for (const piece of level.pieces) {
    if (piece.kind !== "crumble") continue;
    restoreCrumble(piece);
  }
  for (const gem of level.gems) {
    gem.taken = false;
    gem.t = 0;
    gem.mesh.visible = true;
    gem.mesh.position.copy(gem.home);
    gem.mesh.scale.setScalar(1);
  }
  setPortal(false);
  player.checkpoint.copy(SPAWN);
  respawn();
  game.invulnerable = 0; // blink only after a fall, not on a fresh start
  cam.yaw = Math.atan2(Math.sin(cam.yaw), Math.cos(cam.yaw)); // shortest swing home
  cam.yawGoal = 0;
  setAudioRunning(true);
  syncHud();
}

function respawn() {
  player.pos.copy(player.checkpoint).y += FOOT + 0.05;
  player.prev.copy(player.pos);
  player.vel.set(0, 0, 0);
  player.grounded = false;
  player.ground = null;
  player.groundY = player.checkpoint.y;
  player.buffer = 0;
  heroBody.setTranslation(player.pos, true);
  heroBody.setNextKinematicTranslation(player.pos);
  hero.root.visible = true;
  hero.root.scale.setScalar(1);
  hero.face(Math.PI + cam.yawGoal);
  hero.impulse(6);
  game.invulnerable = 1.2;
  particles.burst(player.checkpoint, {
    count: 14,
    hex: 0xffffff,
    intensity: 1.6,
    size: 0.14,
    spread: 3,
    up: 1.5,
    life: 0.6,
  });
}

function loseLife() {
  game.lives -= 1;
  game.shake = 0.45;
  sfx.fall();
  ui.flash.style.transition = "none";
  ui.flash.style.opacity = "0.35";
  requestAnimationFrame(() => {
    ui.flash.style.transition = "";
    ui.flash.style.opacity = "0";
  });
  syncHud();
  if (game.lives <= 0) finish("over");
  else game.respawn = 0.9;
}

function finish(status) {
  game.status = status;
  game.ended = 0;
  if (status === "won") {
    // Bonus for lives left and for speed.
    game.score +=
      game.lives * 250 + Math.max(0, Math.round((120 - game.time) * 10));
    sfx.win();
  } else sfx.lose();
  keys.clear();
  releaseStick();
  if (game.score > game.best) {
    game.best = game.score;
    storage?.set("best", game.best).catch(() => {});
  }
  syncHud();
  syncOverlay();
}

function setPortal(open) {
  game.portalOpen = open;
  level.portal.swirl.uniforms.open.value = open ? 1 : 0;
  level.portal.ringMaterial.emissive.set(open ? 0x3fdcff : 0x000000);
  level.portal.ringMaterial.emissiveIntensity = open ? 1.6 : 0;
}

function restoreCrumble(piece) {
  piece.state = "solid";
  piece.timer = 0;
  piece.fall = 0;
  piece.cur.copy(piece.base);
  piece.prev.copy(piece.base);
  piece.body.setTranslation(piece.base, true);
  piece.body.setNextKinematicTranslation(piece.base);
  piece.collider.setEnabled(true);
  piece.mesh.visible = true;
}

/** Move kinematic platforms; each records how far it moved this step. */
function updatePlatforms(dt) {
  game.levelTime += dt;
  for (const piece of level.pieces) {
    if (piece.kind === "mover") {
      piece.prev.copy(piece.cur);
      // A clamped sine pauses briefly at both ends of the path.
      const wave = THREE.MathUtils.clamp(
        Math.sin(game.levelTime * piece.speed) * 1.35,
        -1,
        1,
      );
      piece.cur.copy(piece.base).addScaledVector(piece.axis, wave * piece.amp);
      piece.delta.subVectors(piece.cur, piece.prev);
      piece.body.setNextKinematicTranslation(piece.cur);
    } else if (piece.kind === "crumble") {
      piece.prev.copy(piece.cur);
      piece.timer += dt;
      if (piece.state === "shaking" && piece.timer > 0.55) {
        piece.state = "falling";
        piece.timer = 0;
        piece.collider.setEnabled(false);
        sfx.crumble();
        particles.burst(piece.cur, {
          count: 10,
          hex: 0xf0b77e,
          size: 0.16,
          spread: 2.5,
          up: 0.5,
          life: 0.8,
          gravity: -6,
        });
      } else if (piece.state === "falling") {
        piece.fall += 22 * dt;
        piece.cur.y -= piece.fall * dt;
        if (piece.timer > 2.6) {
          piece.state = "returning";
          piece.timer = 0;
          piece.cur.copy(piece.base);
          piece.collider.setEnabled(true);
        }
      } else if (piece.state === "returning" && piece.timer > 0.35)
        piece.state = "solid";
      piece.delta.subVectors(piece.cur, piece.prev);
      piece.body.setNextKinematicTranslation(piece.cur);
    }
  }
}

const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
const desired = new THREE.Vector3();
const forward = new THREE.Vector3();
const right = new THREE.Vector3();

function updatePlayer(dt) {
  player.prev.copy(player.pos);
  if (game.respawn > 0) {
    // Keep falling into the clouds, then come back at the last island.
    player.vel.y = Math.max(player.vel.y - FALL_GRAVITY * dt, -30);
    player.pos.addScaledVector(player.vel, dt);
    game.respawn -= dt;
    if (game.respawn <= 0) respawn();
    return;
  }
  game.time += dt;
  game.invulnerable = Math.max(0, game.invulnerable - dt);

  // Camera-relative movement: "forward" is away from the camera.
  const input = readInput();
  // Use the yaw the camera is heading to, so a camera still swinging into
  // place (after Play, or Q/E) does not bend the path.
  forward.set(-Math.sin(cam.yawGoal), 0, -Math.cos(cam.yawGoal));
  right.set(Math.cos(cam.yawGoal), 0, -Math.sin(cam.yawGoal));
  const targetX = (right.x * input.x + forward.x * input.y) * RUN_SPEED;
  const targetZ = (right.z * input.x + forward.z * input.y) * RUN_SPEED;
  const accel = (player.grounded ? GROUND_ACCEL : AIR_ACCEL) * dt;
  player.vel.x += THREE.MathUtils.clamp(targetX - player.vel.x, -accel, accel);
  player.vel.z += THREE.MathUtils.clamp(targetZ - player.vel.z, -accel, accel);

  // Jump with coyote time and a buffered press.
  player.coyote = player.grounded ? COYOTE_TIME : player.coyote - dt;
  player.buffer -= dt;
  if (player.buffer > 0 && player.coyote > 0) {
    player.vel.y = JUMP_SPEED;
    player.buffer = 0;
    player.coyote = 0;
    player.grounded = false;
    player.ground = null;
    hero.impulse(-7);
    sfx.jump();
    particles.burst(footPoint(), {
      count: 6,
      size: 0.1,
      spread: 1.6,
      up: 0.4,
      life: 0.4,
    });
  }
  // Releasing jump early cuts the rise: tap for a hop, hold for a leap.
  const gravity =
    player.vel.y > 0 && player.jumpHeld ? RISE_GRAVITY : FALL_GRAVITY;
  player.vel.y = Math.max(player.vel.y - gravity * dt, -30);

  // Ride whatever we stand on, then let the controller resolve collisions.
  desired.copy(player.vel).multiplyScalar(dt);
  if (player.ground?.delta) desired.add(player.ground.delta);
  controller.computeColliderMovement(heroCollider, desired);
  const moved = controller.computedMovement();
  player.pos.x += moved.x;
  player.pos.y += moved.y;
  player.pos.z += moved.z;
  heroBody.setNextKinematicTranslation(player.pos);

  const wasGrounded = player.grounded;
  const impact = player.vel.y;
  player.grounded = controller.computedGrounded() && player.vel.y <= 0;
  if (player.vel.y > 0 && moved.y < desired.y * 0.5) player.vel.y = 0; // bumped a ceiling
  if (player.grounded) {
    player.vel.y = 0;
    player.ground = groundUnder();
    if (!wasGrounded) land(impact);
    standOn(player.ground);
  } else player.ground = null;

  // Footsteps and a little run dust.
  const speed = Math.hypot(player.vel.x, player.vel.z);
  player.stepTimer -= dt;
  if (player.grounded && speed > 2.5 && player.stepTimer <= 0) {
    player.stepTimer = 0.27;
    sfx.step();
    particles.burst(footPoint(), {
      count: 1,
      size: 0.09,
      spread: 0.6,
      up: 0.6,
      life: 0.45,
      drag: 4,
    });
  }

  // Falling far below the last ground means the void took us.
  if (player.pos.y < Math.max(VOID_Y, player.groundY - 12)) loseLife();
}

function footPoint() {
  return new THREE.Vector3(
    player.pos.x,
    player.pos.y - FOOT + 0.05,
    player.pos.z,
  );
}

function groundUnder() {
  ray.origin.x = player.pos.x;
  ray.origin.y = player.pos.y;
  ray.origin.z = player.pos.z;
  const hit = world.castRay(
    ray,
    FOOT + 0.35,
    true,
    undefined,
    undefined,
    heroCollider,
  );
  return hit ? (level.byCollider.get(hit.collider.handle) ?? null) : null;
}

function land(impact) {
  const strength = THREE.MathUtils.clamp(-impact / 22, 0, 1);
  hero.impulse(4 + strength * 9);
  sfx.land(strength);
  particles.burst(footPoint(), {
    count: 6 + Math.round(strength * 10),
    size: 0.12 + strength * 0.06,
    spread: 2 + strength * 2.5,
    up: 0.6,
    life: 0.55,
  });
  if (strength > 0.7) game.shake = Math.max(game.shake, 0.18);
}

function standOn(piece) {
  if (!piece) return;
  player.groundY = player.pos.y - FOOT;
  if (piece.kind === "island") player.checkpoint.copy(piece.spawn);
  if (piece.kind === "crumble" && piece.state === "solid") {
    piece.state = "shaking";
    piece.timer = 0;
    sfx.crumble();
  }
}

function updateGems(dt) {
  for (const gem of level.gems) {
    if (gem.taken) continue;
    // A generous cylinder around the whole body: jumping through a gem counts.
    const g = gem.mesh.position;
    if (
      Math.hypot(g.x - player.pos.x, g.z - player.pos.z) < 0.9 &&
      Math.abs(g.y - player.pos.y) < 1.2
    ) {
      gem.taken = true;
      game.gems += 1;
      game.score += 100;
      sfx.gem(game.gems);
      particles.burst(gem.mesh.position, {
        count: 16,
        hex: PALETTE.gem,
        intensity: 2.4,
        size: 0.08,
        spread: 3.5,
        up: 2,
        life: 0.7,
        gravity: -4,
      });
      ui.gems.classList.remove("pop");
      void ui.gems.offsetWidth; // restart the CSS animation
      ui.gems.classList.add("pop");
      if (game.gems === GEMS_NEEDED) {
        setPortal(true);
        sfx.portal();
        toast("The portal is open!", 2.4);
      }
      syncHud();
    }
  }
  // The locked portal explains itself when touched.
  const portal = level.portal.position;
  const near =
    Math.hypot(player.pos.x - portal.x, player.pos.z - portal.z) < 1.3 &&
    Math.abs(player.pos.y - portal.y) < 1.8;
  if (near && game.portalOpen) finish("won");
  else if (near && toastTimer <= 0)
    toast(`Find ${GEMS_NEEDED - game.gems} more gems`);
}

function update(dt) {
  if (game.status === "paused" || game.status === "loading") return;
  updatePlatforms(dt);
  world.step();
  if (game.status === "playing") {
    updatePlayer(dt);
    if (game.status === "playing") updateGems(dt);
  }
}

// ── rendering ───────────────────────────────────────────────────────────────
const lookTarget = new THREE.Vector3();
const offset = new THREE.Vector3();
const camRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });

function updateCamera(dt) {
  const r = player.render;
  // Look a little ahead of the hero; stop following down into the void.
  lookTarget.set(
    r.x + player.vel.x * 0.12,
    Math.max(r.y + 0.5, player.groundY - 1.5),
    r.z + player.vel.z * 0.12,
  );
  if (game.status === "ready") cam.yawGoal += dt * 0.12; // slow attract orbit
  if (keys.has("q")) cam.yawGoal += dt * 2;
  if (keys.has("e")) cam.yawGoal -= dt * 2;
  cam.yaw += (cam.yawGoal - cam.yaw) * (1 - Math.exp(-dt * 5));
  cam.target.x += (lookTarget.x - cam.target.x) * (1 - Math.exp(-dt * 9));
  cam.target.z += (lookTarget.z - cam.target.z) * (1 - Math.exp(-dt * 9));
  cam.target.y += (lookTarget.y - cam.target.y) * (1 - Math.exp(-dt * 4));

  // Pull the camera in when terrain is between it and the hero.
  offset.set(
    Math.sin(cam.yaw) * Math.cos(cam.pitch),
    Math.sin(cam.pitch),
    Math.cos(cam.yaw) * Math.cos(cam.pitch),
  );
  // The start screen shows a wider establishing shot of the island.
  const wanted = game.status === "ready" ? cam.distance * 1.7 : cam.distance;
  let distance = wanted;
  let blocked = false;
  if (world) {
    camRay.origin.x = cam.target.x;
    camRay.origin.y = cam.target.y;
    camRay.origin.z = cam.target.z;
    camRay.dir.x = offset.x;
    camRay.dir.y = offset.y;
    camRay.dir.z = offset.z;
    const hit = world.castRay(
      camRay,
      wanted,
      true,
      undefined,
      undefined,
      heroCollider,
    );
    if (hit) {
      distance = Math.max(1.6, hit.timeOfImpact - 0.35);
      blocked = true;
    }
  }
  // Snap in at once when blocked, ease back out slowly.
  cam.current =
    blocked && distance < cam.current
      ? distance
      : cam.current + (distance - cam.current) * (1 - Math.exp(-dt * 2.5));

  game.shake = Math.max(0, game.shake - dt);
  const shake = game.shake * game.shake * 1.4;
  cam.shakeOffset.set(
    (Math.random() - 0.5) * shake,
    (Math.random() - 0.5) * shake,
    (Math.random() - 0.5) * shake,
  );
  camera.position
    .copy(cam.target)
    .addScaledVector(offset, cam.current)
    .add(cam.shakeOffset);

  // While a menu card is up, shift the picture into the space beside it.
  const portrait = camera.aspect < 0.8;
  const card = !ui.overlay.hidden;
  const ease = 1 - Math.exp(-dt * 4);
  cam.viewX += ((card && !portrait ? -0.2 : 0) - cam.viewX) * ease;
  cam.viewY += ((card && portrait ? 0.2 : 0) - cam.viewY) * ease;
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (Math.abs(cam.viewX) + Math.abs(cam.viewY) > 0.001)
    camera.setViewOffset(
      width,
      height,
      cam.viewX * width,
      cam.viewY * height,
      width,
      height,
    );
  else if (camera.view?.enabled) camera.clearViewOffset();
  camera.lookAt(cam.target);
  sky.position.copy(camera.position);

  // The shadow camera follows the hero so shadows stay crisp.
  sun.target.position.copy(cam.target);
  sun.position.copy(cam.target).add(SUN_OFFSET);
}

const footRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
function updateVisuals(dt, alpha, now) {
  // Interpolate between the last two physics steps for smooth motion.
  player.render.lerpVectors(player.prev, player.pos, alpha);
  for (const piece of level.pieces) {
    if (!piece.mesh) continue;
    piece.mesh.position.lerpVectors(piece.prev, piece.cur, alpha);
    if (piece.kind === "crumble") {
      const shaking = piece.state === "shaking" ? 0.06 : 0;
      piece.mesh.position.x += (Math.random() - 0.5) * shaking;
      piece.mesh.position.z += (Math.random() - 0.5) * shaking;
      piece.mesh.rotation.z = piece.state === "falling" ? piece.timer * 0.6 : 0;
      const grow =
        piece.state === "returning"
          ? THREE.MathUtils.smoothstep(piece.timer, 0, 0.35)
          : 1;
      piece.mesh.scale.setScalar(Math.max(0.01, grow));
    }
  }

  const speed = Math.hypot(player.vel.x, player.vel.z);
  hero.root.position.set(
    player.render.x,
    player.render.y - FOOT,
    player.render.z,
  );
  if (game.status === "won") {
    // Spin and shrink into the portal.
    const t = Math.min(1, game.ended / 0.9);
    hero.root.position.lerp(level.portal.position, t);
    hero.root.rotation.y += dt * 14 * t;
    hero.root.scale.setScalar(Math.max(0.01, 1 - t));
  } else {
    hero.root.visible =
      game.invulnerable <= 0 || Math.floor(now / 80) % 2 === 0;
    hero.animate(dt, {
      speed,
      heading: Math.atan2(player.vel.x, player.vel.z),
      grounded: player.grounded,
      vy: player.vel.y,
      moving: speed > 0.6,
    });
  }

  // Blob shadow on whatever is below the hero.
  footRay.origin.x = player.render.x;
  footRay.origin.y = player.render.y;
  footRay.origin.z = player.render.z;
  const hit = world.castRay(
    footRay,
    30,
    true,
    undefined,
    undefined,
    heroCollider,
  );
  blob.visible = !!hit && game.status !== "won";
  if (hit) {
    const drop = hit.timeOfImpact - FOOT;
    blob.position.set(
      player.render.x,
      player.render.y - hit.timeOfImpact + 0.03,
      player.render.z,
    );
    blob.scale.setScalar(THREE.MathUtils.clamp(1 - drop * 0.12, 0.35, 1));
    blob.material.opacity = THREE.MathUtils.clamp(
      0.32 - drop * 0.03,
      0.08,
      0.32,
    );
  }

  // Gems spin and bob; taken gems fly up and vanish.
  const time = now / 1000;
  for (const gem of level.gems) {
    if (gem.taken) {
      if (!gem.mesh.visible) continue;
      gem.t += dt;
      gem.mesh.position.y += dt * 4;
      gem.mesh.scale.setScalar(Math.max(0.01, 1 - gem.t * 3));
      gem.mesh.rotation.y += dt * 20;
      if (gem.t > 0.33) gem.mesh.visible = false;
    } else {
      gem.mesh.rotation.y = time * 2 + gem.index;
      gem.mesh.position.y =
        gem.home.y + Math.sin(time * 2.5 + gem.index) * 0.12;
    }
  }

  // Portal swirl and its sparkles once open.
  const portal = level.portal;
  portal.swirl.uniforms.time.value = time;
  portal.ring.rotation.z = time * (game.portalOpen ? 0.6 : 0.1);
  if (game.portalOpen && Math.random() < dt * 14)
    particles.burst(portal.position, {
      count: 1,
      hex: 0x9ff8ff,
      intensity: 2,
      size: 0.07,
      spread: 1.6,
      up: 1.4,
      life: 1,
      gravity: 0.5,
      drag: 1,
    });

  // Motes wrap around the camera target so the air never runs out.
  const positions = moteGeometry.attributes.position.array;
  for (let i = 0; i < MOTES; i++) {
    const k = i * 3;
    positions[k + 1] += dt * (0.2 + (i % 5) * 0.06);
    for (let axis = 0; axis < 3; axis++) {
      const centre = cam.target.getComponent(axis);
      let value = positions[k + axis] - centre;
      if (value > 20) value -= 40;
      else if (value < -20) value += 40;
      positions[k + axis] = value + centre;
    }
  }
  moteGeometry.attributes.position.needsUpdate = true;
  particles.update(dt);
}

// ── loop ────────────────────────────────────────────────────────────────────
let last = performance.now();
let accumulator = 0;
function frame(now) {
  // Clamp long frames (a hidden tab, a hitch); up to 15 fixed steps per frame
  // keep the game at real speed even on a very slow renderer.
  const elapsed = Math.min((now - last) / 1000, 0.25);
  last = now;
  // Nothing to draw until Rapier and the level are ready.
  if (!world) return requestAnimationFrame(frame);
  if (game.status !== "paused") {
    accumulator += elapsed;
    while (accumulator >= STEP) {
      update(STEP);
      accumulator -= STEP;
    }
  }
  if (game.status === "over" || game.status === "won") {
    game.ended += elapsed;
    if (ui.overlay.hidden && game.ended >= 1.1) syncOverlay();
  }
  if (toastTimer > 0) {
    toastTimer -= elapsed;
    if (toastTimer <= 0) ui.toast.classList.remove("show");
  }
  updateVisuals(elapsed, accumulator / STEP, now);
  updateCamera(elapsed);
  sfx.setWind(THREE.MathUtils.clamp(-player.vel.y / 25, 0, 1));
  adaptQuality(now);
  if (quality.composer) composer.render();
  else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

async function main() {
  setQuality(softwareGpu ? QUALITY.length - 1 : 0); // also sizes the canvas
  await RAPIER.init();
  buildWorld();
  cam.target.copy(player.pos);
  await loadBest();
  game.status = "ready";
  syncOverlay();
}
requestAnimationFrame(frame);
main().catch((error) => {
  ui.title.textContent = "This game could not start";
  ui.hint.textContent = String(error?.message || error);
});
