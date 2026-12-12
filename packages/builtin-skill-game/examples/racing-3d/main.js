// Sunset Circuit: a three-lap arcade race against the clock.
// three.js renders a procedural circuit at dusk with bloom; Rapier's ray-cast
// vehicle controller drives the car.
//
// Structure to keep when you change the game:
//  - Rapier (WebAssembly) is initialised once; the page declares runtime.compute
//  - rules and physics advance in fixed 1/60 s steps; rendering every frame
//  - one input layer (keys and touch pads) feeding the same actions
//  - the HUD is plain HTML; window.sourceweftGame exposes { status, score }
//  - the best lap is kept with window.sourceweft.storage when it exists
//
// Files: track.js (circuit, barriers, gates), scenery.js (sky and world),
// car.js (model and vehicle), fx.js (particles, skid marks), audio.js (sound).

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import {
  CHECKPOINTS,
  SAMPLES,
  WALL,
  addTrackColliders,
  buildGantry,
  buildGate,
  buildTrackMeshes,
  createTrack,
} from "./track.js";
import { FOG, SUN, buildScenery, createSky, createStars } from "./scenery.js";
import { Vehicle, createCarModel, syncCar } from "./car.js";
import { Particles, SkidMarks } from "./fx.js";
import { Sound } from "./audio.js";

const STEP = 1 / 60;
const LAPS = 3;
const TOTAL_GATES = LAPS * CHECKPOINTS;
const GATE_SAMPLES = SAMPLES / CHECKPOINTS;
const TIME_START = 20; // seconds on the clock at the green light
const GATE_BONUS = 5; // seconds added by every gate (a tidy lap takes ~32 s)
const COUNTDOWN = 2.4; // three red lights, 0.8 s each
const SPAWN = -10; // grid slot, in samples behind the line

const $ = (id) => document.getElementById(id);
const canvas = $("game");
const ui = {
  hud: $("hud"),
  lap: $("lap"),
  lapTime: $("lapTime"),
  bestLap: $("bestLap"),
  clock: $("clock"),
  time: $("time"),
  bonus: $("bonus"),
  map: $("map"),
  speedo: $("speedo"),
  speed: $("speed"),
  speed2: $("speed2"),
  gauge: document.querySelector("#gauge i"),
  banner: $("banner"),
  touch: $("touch"),
  overlay: $("overlay"),
  kicker: $("kicker"),
  title: $("title"),
  hint: $("hint"),
  keys: $("keys"),
  touchKeys: $("touchKeys"),
  stats: $("stats"),
  finalScore: $("finalScore"),
  finalTime: $("finalTime"),
  finalBest: $("finalBest"),
  badge: $("badge"),
  play: $("play"),
};
const storage = window.sourceweft?.storage;
const sound = new Sound();

const game = {
  status: "loading", // loading | ready | playing | paused | over | won
  score: 0,
  time: TIME_START, // seconds left on the clock
  clock: 0, // race time since the green light
  lapClock: 0,
  countdown: 0,
  gate: 0, // gates passed this run
  index: 0, // nearest track sample
  dist: 0, // signed progress in samples, continuous across laps
  maxDist: 0,
  bestLap: 0, // seconds, 0 = none yet
  newBest: false,
  speed: 0,
  wrong: 0,
  flipped: 0,
  shake: 0,
  scrape: false, // rubbing along a barrier
};
window.sourceweftGame = {
  get status() {
    return game.status;
  },
  get score() {
    return game.score;
  },
};

// ── renderer, scene, post-processing ───────────────────────────────────────
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    powerPreference: "high-performance",
  });
} catch (error) {
  ui.title.textContent = "WebGL is not available";
  ui.hint.textContent = "This game needs a browser with 3D graphics enabled.";
  throw error;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(FOG, 70, 420);
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);

// The sky follows the camera; a blurred copy lights the car's reflections.
const sky = new THREE.Group();
const skyDome = createSky();
skyDome.scale.setScalar(900);
sky.add(skyDome, createStars());
scene.add(sky);
function bakeEnvironment() {
  const envScene = new THREE.Scene();
  const envDome = createSky();
  envDome.scale.setScalar(100);
  envScene.add(envDome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.03, 0.1, 500).texture;
  scene.environmentIntensity = 0.75;
  pmrem.dispose();
}

scene.add(new THREE.HemisphereLight(0x9a90ff, 0x40283a, 1.3));
// The light comes from the sun's side but higher than the visible disc, so
// shadows stay crisp instead of stretching across the whole track.
const LIGHT = new THREE.Vector3(SUN.x, 0.5, SUN.z).normalize();
const sun = new THREE.DirectionalLight(0xffb27a, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
Object.assign(sun.shadow.camera, {
  left: -40,
  right: 40,
  top: 40,
  bottom: -40,
  near: 1,
  far: 320,
});
scene.add(sun, sun.target);

// Render in HDR with MSAA, bloom the bright neon, then tone map.
const target = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  samples: 4,
});
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.4, 0.85);
composer.addPass(bloom);
composer.addPass(new OutputPass());

let baseFov = 60;
let pixelScale = 400; // particle size to pixels
// Dynamic resolution: render fewer pixels when frames are slow, more when fast.
const MAX_RATIO = Math.min(window.devicePixelRatio || 1, 2);
// Start a little low and climb: a fast GPU reaches full quality (with
// multisampling) within seconds, a slow one never stalls at full size.
let quality = 0.75; // fraction of MAX_RATIO, between 0.6 and 1
function resize() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  renderer.setPixelRatio(MAX_RATIO * quality);
  renderer.setSize(width, height, false);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(width, height);
  // Multisampling only at full quality; slow devices get the pixels back.
  const samples = quality >= 0.85 ? 4 : 0;
  for (const t of [composer.renderTarget1, composer.renderTarget2])
    if (t.samples !== samples) {
      t.samples = samples;
      t.dispose();
    }
  camera.aspect = width / height;
  // Narrow portrait screens need a wider view to see the road ahead.
  baseFov = camera.aspect < 0.8 ? 74 : camera.aspect < 1.3 ? 64 : 58;
  drawMapBase();
}

// ── world ──────────────────────────────────────────────────────────────────
const track = createTrack();
buildTrackMeshes(track, scene);
buildScenery(track, scene);
const startLights = buildGantry(track, scene);
const gate = buildGate(scene);
const car = createCarModel();
scene.add(car.group);
car.group.traverse((o) => o.isMesh && (o.receiveShadow = false));
car.headlight.castShadow = false;

const smoke = new Particles(scene, {
  count: 360,
  blending: THREE.NormalBlending,
  gravity: -0.6,
  drag: 1.6,
});
const sparks = new Particles(scene, {
  count: 240,
  blending: THREE.AdditiveBlending,
  gravity: 14,
  drag: 0.6,
});
const skids = new SkidMarks(scene);
const SMOKE = new THREE.Color(0xd8cfe6);
const SPARK = new THREE.Color(3, 1.6, 0.5);
const CYAN = new THREE.Color(0.6, 2.6, 3);
const GOLD = new THREE.Color(3, 2.2, 0.8);

let world = null;
let vehicle = null;

// ── input: keys and touch pads produce the same actions ────────────────────
const keys = new Set();
const pads = {
  gas: false,
  brake: false,
  left: false,
  right: false,
  hand: false,
};
const KEYMAP = {
  ArrowUp: "gas",
  KeyW: "gas",
  ArrowDown: "brake",
  KeyS: "brake",
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  Space: "hand",
};
const input = { gas: 0, brake: 0, left: 0, right: 0, hand: 0, stop: 0 };
const HOLD = { gas: 0, brake: 0, left: 0, right: 0, hand: 0, stop: 1 };
function readInput() {
  for (const action of ["gas", "brake", "left", "right", "hand"])
    input[action] = keys.has(action) || pads[action] ? 1 : 0;
  return input;
}

window.addEventListener("keydown", (event) => {
  const action = KEYMAP[event.code];
  if (action) {
    event.preventDefault();
    keys.add(action);
    sound.unlock();
  }
  if (event.repeat) return;
  if (event.code === "Escape" || event.code === "KeyP") togglePause();
  else if (event.code === "KeyR" && game.status === "playing") respawn();
  else if (
    (event.code === "Enter" || event.code === "Space") &&
    event.target.tagName !== "BUTTON" &&
    ["ready", "over", "won"].includes(game.status)
  )
    press();
});
window.addEventListener("keyup", (event) => keys.delete(KEYMAP[event.code]));

const coarse = window.matchMedia?.("(pointer: coarse)").matches;
if (coarse || navigator.maxTouchPoints > 0)
  document.body.classList.add("touch");
window.addEventListener(
  "touchstart",
  () => document.body.classList.add("touch"),
  { passive: true },
);
for (const pad of document.querySelectorAll(".pad")) {
  const action = pad.dataset.act;
  const set = (on) => {
    pads[action] = on;
    pad.classList.toggle("on", on);
  };
  pad.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    pad.setPointerCapture?.(event.pointerId);
    sound.unlock();
    set(true);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    pad.addEventListener(type, () => set(false));
  pad.addEventListener("contextmenu", (event) => event.preventDefault());
}

ui.play.addEventListener("click", press);
const pauseIfPlaying = () => game.status === "playing" && togglePause();
window.addEventListener("blur", pauseIfPlaying);
document.addEventListener(
  "visibilitychange",
  () => document.hidden && pauseIfPlaying(),
);

function press() {
  sound.unlock();
  if (["ready", "over", "won"].includes(game.status)) startRun();
  else if (game.status === "paused") togglePause();
}

function togglePause() {
  if (game.status === "playing") game.status = "paused";
  else if (game.status === "paused") game.status = "playing";
  else return;
  keys.clear();
  syncOverlay();
}

// ── run lifecycle ──────────────────────────────────────────────────────────
const tmp = new THREE.Vector3();
const forward = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();

function resetRun() {
  const index = track.wrap(SPAWN);
  vehicle.place(track.at(index), track.yaw(index));
  Object.assign(game, {
    score: 0,
    time: TIME_START,
    clock: 0,
    lapClock: 0,
    countdown: 0,
    gate: 0,
    index,
    dist: SPAWN,
    maxDist: SPAWN,
    newBest: false,
    speed: 0,
    wrong: 0,
    flipped: 0,
    shake: 0,
  });
  game.scrape = false;
  smoke.clear();
  sparks.clear();
  skids.clear();
  setLights(0, false);
  placeGate(1);
  syncCar(car, vehicle);
}

function startRun() {
  resetRun();
  game.status = "playing";
  game.countdown = COUNTDOWN;
  // Swing straight into the chase position.
  forward.set(1, 0, 0).applyQuaternion(car.group.quaternion);
  camPos.copy(car.group.position).addScaledVector(forward, -9).setY(3.4);
  camLook.copy(car.group.position).addScaledVector(forward, 4);
  syncOverlay();
  drawMapBase(); // the HUD is visible now, so the map has its real size
}

function finish(status) {
  game.status = status;
  if (status === "won") {
    game.score += Math.ceil(game.time) * 10; // spare seconds are worth points
    gate.group.visible = false;
    sound.win();
  } else sound.lose();
  syncOverlay();
}

function respawn() {
  vehicle.place(track.at(game.index), track.yaw(game.index));
  game.flipped = 0;
  game.shake = 0.3;
}

// Start lights: `count` red bulbs, or all green.
function setLights(count, green) {
  startLights.forEach((m, k) => {
    m.emissive.setHex(green ? 0x22ff66 : k < count ? 0xff1a2a : 0x000000);
  });
}

function placeGate(n) {
  gate.group.visible = n <= TOTAL_GATES;
  if (!gate.group.visible) return;
  const i = track.wrap(n * GATE_SAMPLES);
  track.at(i, 0, 0, gate.group.position);
  gate.group.rotation.y = track.yaw(i);
  gate.glow.color.copy(n % CHECKPOINTS === 0 ? GOLD : CYAN);
  gate.curtain.material.color
    .copy(n % CHECKPOINTS === 0 ? GOLD : CYAN)
    .multiplyScalar(0.4);
}

// ── rules: one fixed step ──────────────────────────────────────────────────
const rearLocal = [
  new THREE.Vector3(-1.3, -0.62, -0.84),
  new THREE.Vector3(-1.3, -0.62, 0.84),
];
const quat = new THREE.Quaternion();

function step() {
  if (game.status === "paused" || !vehicle) return;
  const racing = game.status === "playing" && game.countdown <= 0;
  if (game.status === "playing" && game.countdown > 0) countdownStep();

  const control = racing ? readInput() : HOLD;
  vehicle.drive(control, STEP);
  world.step();
  vehicle.afterStep();

  const body = vehicle.body;
  const v = body.linvel();
  const speed = Math.hypot(v.x, v.z);
  const p = body.translation();
  const r = body.rotation();
  quat.set(r.x, r.y, r.z, r.w);

  // Impacts: a sudden loss of speed means we hit something.
  const drop = game.speed - speed;
  game.speed = speed;
  if (racing && drop > 1.6) impact(drop, p, v);

  // Tyre smoke and skid marks while sliding, spinning up or handbraking.
  const sliding = Math.abs(vehicle.slip) > 3.2 && speed > 6;
  const launch = racing && control.gas && speed < 5;
  if (sliding || launch || (control.hand && speed > 6)) {
    // Marks follow the direction of travel and overlap from step to step.
    const yaw = Math.atan2(-v.z, v.x);
    const length = Math.max(0.5, speed * STEP * 1.4);
    for (const local of rearLocal) {
      tmp.copy(local).applyQuaternion(quat).add(p);
      if (Math.random() < 0.7)
        smoke.emit(
          tmp.x,
          0.3,
          tmp.z,
          (Math.random() - 0.5) * 2,
          0.6 + Math.random(),
          (Math.random() - 0.5) * 2,
          0.9,
          1.1,
          SMOKE,
          2.2,
        );
      if (!launch) skids.add(tmp.x, tmp.z, yaw, length);
    }
  }

  if (!racing) return;
  game.clock += STEP;
  game.lapClock += STEP;
  const before = game.time;
  game.time -= STEP;
  if (game.time < 5 && Math.ceil(game.time) !== Math.ceil(before))
    sound.blip(1200, 0.05, "square", 0.05);

  // Progress along the track: follow the nearest sample.
  const index = track.nearest(p, game.index);
  let delta = index - game.index;
  if (delta > SAMPLES / 2) delta -= SAMPLES;
  if (delta < -SAMPLES / 2) delta += SAMPLES;
  game.index = index;
  game.dist += delta;
  game.maxDist = Math.max(game.maxDist, game.dist);
  game.score = Math.floor((game.maxDist - SPAWN) * track.spacing);

  while (
    game.dist >= (game.gate + 1) * GATE_SAMPLES &&
    game.status === "playing"
  )
    passGate();

  // Scraping a barrier: a shower of sparks from the touching side.
  const side = track.sides[index];
  const lateral =
    (p.x - track.points[index].x) * side.x +
    (p.z - track.points[index].z) * side.z;
  game.scrape = speed > 4 && Math.abs(lateral) > WALL - 1.05;
  if (game.scrape) {
    const s = Math.sign(lateral) * 0.95;
    for (let k = 0; k < 2; k++)
      sparks.emit(
        p.x + side.x * s - v.x * 0.03,
        0.5,
        p.z + side.z * s - v.z * 0.03,
        v.x * 0.3 + (Math.random() - 0.5) * 4,
        1 + Math.random() * 3,
        v.z * 0.3 + (Math.random() - 0.5) * 4,
        0.16,
        0.35,
        SPARK,
      );
    game.shake = Math.max(game.shake, 0.12);
    // Rubbing the wall bleeds speed: hugging it is never the fast line.
    body.setLinvel({ x: v.x * 0.99, y: v.y, z: v.z * 0.99 }, true);
  }

  // Wrong way, and putting a flipped car back on the road.
  const along = v.x * track.tangents[index].x + v.z * track.tangents[index].z;
  game.wrong = along < -3 ? game.wrong + STEP : 0;
  if (game.wrong > 1 && game.wrong - STEP <= 1)
    banner("Wrong way", "small warn");
  const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
  game.flipped = upY < 0.4 || p.y < -2 ? game.flipped + STEP : 0;
  if (game.flipped > 1.5) respawn();

  if (game.status === "playing" && game.time <= 0) {
    game.time = 0;
    finish("over");
  }
}

// Red lights come on one by one under a 3-2-1 count, then all turn green.
function countdownStep() {
  const before = COUNTDOWN - game.countdown;
  game.countdown -= STEP;
  const after = COUNTDOWN - game.countdown;
  if (game.countdown <= 0) {
    setLights(5, true);
    banner("GO!");
    sound.blip(880, 0.5, "square", 0.08);
    return;
  }
  setLights(Math.min(5, Math.floor(after / (COUNTDOWN / 5)) + 1), false);
  const beat = Math.floor(after / 0.8);
  if (before === 0 || beat !== Math.floor(before / 0.8)) {
    banner(String(3 - beat));
    sound.blip(440, 0.18, "square", 0.07);
  }
}

function passGate() {
  game.gate += 1;
  game.time += GATE_BONUS;
  sound.checkpoint();
  pop(`+${GATE_BONUS.toFixed(1)} s`);
  burst(gate.group.position, game.gate % CHECKPOINTS === 0 ? GOLD : CYAN);
  if (game.gate % CHECKPOINTS === 0) {
    // A lap is done.
    const lap = game.lapClock;
    game.lapClock = 0;
    if (!game.bestLap || lap < game.bestLap) {
      game.bestLap = lap;
      game.newBest = true;
      storage?.set("bestLap", Math.round(lap * 1000)).catch(() => {});
    }
    if (game.gate >= TOTAL_GATES) return finish("won");
    sound.lap();
    const next = game.gate / CHECKPOINTS + 1;
    banner(next === LAPS ? "Final lap" : `Lap ${next}`, "small");
  }
  placeGate(game.gate + 1);
}

function impact(strength, p, v) {
  const s = Math.min(1, strength / 10);
  game.shake = Math.max(game.shake, 0.25 + s * 0.6);
  sound.crash(0.3 + s * 0.7);
  for (let k = 0; k < 10 + s * 30; k++)
    sparks.emit(
      p.x + v.x * 0.05,
      0.6,
      p.z + v.z * 0.05,
      (Math.random() - 0.5) * 10,
      2 + Math.random() * 6,
      (Math.random() - 0.5) * 10,
      0.22,
      0.4 + Math.random() * 0.5,
      SPARK,
    );
}

function burst(position, color) {
  for (let k = 0; k < 40; k++) {
    const a = Math.random() * Math.PI * 2;
    sparks.emit(
      position.x,
      1 + Math.random() * 4,
      position.z,
      Math.cos(a) * 6,
      Math.random() * 5,
      Math.sin(a) * 6,
      0.35,
      0.8 + Math.random() * 0.4,
      color,
    );
  }
}

// ── camera ─────────────────────────────────────────────────────────────────
let orbit = 0.6;
const desired = new THREE.Vector3();
function updateCamera(dt) {
  const carPos = car.group.position;
  forward
    .set(1, 0, 0)
    .applyQuaternion(car.group.quaternion)
    .setY(0)
    .normalize();
  const chase = game.status === "playing" || game.status === "paused";
  const speed = Math.abs(game.speed);
  if (chase) {
    // Behind and above, pulled back and lifted a little with speed.
    desired.copy(carPos).addScaledVector(forward, -(7 + speed * 0.06));
    desired.y = carPos.y + 2.4 + speed * 0.015;
    camPos.lerp(desired, 1 - Math.exp(-dt * 6));
    // Keep the camera between the barriers so it never looks through a wall.
    const i = track.nearest(camPos, game.index, 24);
    const side = track.sides[i];
    const lateral =
      (camPos.x - track.points[i].x) * side.x +
      (camPos.z - track.points[i].z) * side.z;
    const limit = WALL - 2.5;
    if (Math.abs(lateral) > limit)
      camPos.addScaledVector(side, Math.sign(lateral) * limit - lateral);
    tmp
      .copy(carPos)
      .addScaledVector(forward, 5)
      .setY(carPos.y + 0.8);
    camLook.lerp(tmp, 1 - Math.exp(-dt * 10));
  } else {
    // Slow orbit around the parked car on the start and end screens; aim
    // below it so the car sits in the upper half, above the menu.
    orbit += dt * 0.18;
    desired.set(Math.cos(orbit) * 9, 2.6, Math.sin(orbit) * 9).add(carPos);
    camPos.lerp(desired, 1 - Math.exp(-dt * 2));
    tmp.copy(carPos).setY(carPos.y - 2.8);
    camLook.lerp(tmp, 1 - Math.exp(-dt * 4));
  }
  camera.position.copy(camPos);
  if (game.shake > 0) {
    const s = game.shake * 0.35;
    camera.position.x += (Math.random() - 0.5) * s;
    camera.position.y += (Math.random() - 0.5) * s;
    game.shake = Math.max(0, game.shake - dt * 2.2);
  }
  camera.lookAt(camLook);
  // Wider field of view with speed sells the rush.
  const fov = baseFov + (chase ? Math.min(speed / 45, 1) * 14 : 0);
  if (Math.abs(camera.fov - fov) > 0.05) {
    camera.fov += (fov - camera.fov) * (1 - Math.exp(-dt * 4));
    camera.updateProjectionMatrix();
  }
  pixelScale =
    (canvas.clientHeight * renderer.getPixelRatio()) /
    (2 * Math.tan((camera.fov * Math.PI) / 360));
  smoke.material.uniforms.scale.value = pixelScale;
  sparks.material.uniforms.scale.value = pixelScale;

  // The sky dome and the shadow-casting sun follow the action.
  sky.position.copy(camera.position);
  sun.position.copy(carPos).addScaledVector(LIGHT, 150);
  sun.target.position.copy(carPos);
}

// ── HUD, minimap, overlay ──────────────────────────────────────────────────
const shown = new Map();
function setText(element, text) {
  if (shown.get(element) !== text) {
    shown.set(element, text);
    element.textContent = text;
  }
}
const formatTime = (s) => {
  const minutes = Math.floor(s / 60);
  const rest = s - minutes * 60;
  return `${minutes}:${rest < 10 ? "0" : ""}${rest.toFixed(2)}`;
};

function banner(text, kind = "") {
  ui.banner.className = "";
  void ui.banner.offsetWidth; // restart the animation
  ui.banner.textContent = text;
  ui.banner.className = `show ${kind}`;
}
function pop(text) {
  ui.bonus.className = "";
  void ui.bonus.offsetWidth;
  ui.bonus.textContent = text;
  ui.bonus.className = "pop";
}

function syncHud() {
  const lap = Math.min(LAPS, Math.floor(game.gate / CHECKPOINTS) + 1);
  setText(ui.lap, `${lap}/${LAPS}`);
  setText(ui.lapTime, formatTime(game.lapClock));
  setText(ui.bestLap, game.bestLap ? formatTime(game.bestLap) : "--");
  setText(ui.time, Math.max(0, game.time).toFixed(1));
  ui.clock.classList.toggle("low", game.status === "playing" && game.time < 5);
  const kmh = String(Math.round(Math.abs(game.speed) * 3.6));
  setText(ui.speed, kmh);
  setText(ui.speed2, kmh);
  ui.gauge.style.width = `${Math.min(100, (game.speed / 46) * 100).toFixed(0)}%`;
  drawMap();
}

// The minimap: the track is drawn once, the car and next gate every frame.
const mapBase = document.createElement("canvas");
const mapContext = ui.map.getContext("2d");
let mapScale = 1;
let mapOffset = [0, 0];
function toMap(x, z) {
  return [mapOffset[0] + x * mapScale, mapOffset[1] + z * mapScale];
}
function drawMapBase() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const size = ui.map.clientWidth || 120;
  ui.map.width = mapBase.width = size * ratio;
  ui.map.height = mapBase.height = size * ratio;
  let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of track.points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const pad = 14 * ratio;
  mapScale = (mapBase.width - pad * 2) / Math.max(maxX - minX, maxZ - minZ);
  mapOffset = [
    mapBase.width / 2 - ((minX + maxX) / 2) * mapScale,
    mapBase.height / 2 - ((minZ + maxZ) / 2) * mapScale,
  ];
  const g = mapBase.getContext("2d");
  g.clearRect(0, 0, mapBase.width, mapBase.height);
  g.lineJoin = "round";
  g.beginPath();
  track.points.forEach((p, i) =>
    g[i ? "lineTo" : "moveTo"](...toMap(p.x, p.z)),
  );
  g.closePath();
  g.strokeStyle = "rgba(255,255,255,0.22)";
  g.lineWidth = 7 * ratio;
  g.stroke();
  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.lineWidth = 2.2 * ratio;
  g.stroke();
  const [sx, sz] = toMap(track.points[0].x, track.points[0].z);
  g.fillStyle = "#ffc65c";
  g.fillRect(sx - 2 * ratio, sz - 5 * ratio, 4 * ratio, 10 * ratio);
}
function drawMap() {
  const g = mapContext;
  const ratio = mapBase.width / (ui.map.clientWidth || 120);
  g.clearRect(0, 0, ui.map.width, ui.map.height);
  g.drawImage(mapBase, 0, 0);
  if (gate.group.visible) {
    const [gx, gz] = toMap(gate.group.position.x, gate.group.position.z);
    g.fillStyle = "#42f2ff";
    g.beginPath();
    g.arc(gx, gz, 4 * ratio, 0, Math.PI * 2);
    g.fill();
  }
  // The car as a small arrow shape pointing where it drives.
  const [cx, cz] = toMap(car.group.position.x, car.group.position.z);
  const angle = Math.atan2(forward.z, forward.x);
  g.save();
  g.translate(cx, cz);
  g.rotate(angle);
  g.fillStyle = "#ff4f8b";
  g.strokeStyle = "#fff";
  g.lineWidth = 1.5 * ratio;
  g.beginPath();
  g.moveTo(7 * ratio, 0);
  g.lineTo(-5 * ratio, 5 * ratio);
  g.lineTo(-2 * ratio, 0);
  g.lineTo(-5 * ratio, -5 * ratio);
  g.closePath();
  g.fill();
  g.stroke();
  g.restore();
}

function syncOverlay() {
  const playing = game.status === "playing";
  ui.overlay.hidden = playing;
  ui.hud.hidden = !(playing || game.status === "paused");
  ui.speedo.hidden = ui.hud.hidden;
  ui.touch.hidden = !playing;
  const ended = game.status === "over" || game.status === "won";
  ui.stats.hidden = !ended;
  ui.keys.hidden = ui.touchKeys.hidden = ended;
  ui.badge.hidden = true;
  if (game.status === "ready") {
    ui.kicker.textContent = "Night falls on the circuit";
    ui.title.textContent = "Sunset Circuit";
    ui.hint.textContent = `Drive ${LAPS} laps before the clock runs out. Every gate adds ${GATE_BONUS} seconds.`;
    ui.play.textContent = "Play";
    ui.play.disabled = false;
    if (game.bestLap) {
      ui.badge.textContent = `Best lap ${formatTime(game.bestLap)}`;
      ui.badge.hidden = false;
    }
  } else if (game.status === "paused") {
    ui.kicker.textContent = "Pit stop";
    ui.title.textContent = "Paused";
    ui.hint.textContent = "The clock is stopped.";
    ui.play.textContent = "Continue";
  } else if (ended) {
    const won = game.status === "won";
    ui.kicker.textContent = won ? "Chequered flag" : "Out of time";
    ui.title.textContent = won ? "Finished!" : "Time up";
    ui.hint.textContent = won
      ? `${LAPS} laps with ${game.time.toFixed(1)} s to spare.`
      : `Gate ${game.gate} of ${TOTAL_GATES}. Carry more speed through the corners.`;
    setText(ui.finalScore, String(game.score));
    setText(ui.finalTime, formatTime(game.clock));
    setText(ui.finalBest, game.bestLap ? formatTime(game.bestLap) : "--");
    ui.badge.textContent = "New best lap";
    ui.badge.hidden = !game.newBest;
    ui.play.textContent = "Play again";
  }
}

async function loadBest() {
  try {
    const stored = Number(await storage?.get("bestLap")) || 0;
    game.bestLap = stored / 1000;
  } catch {
    game.bestLap = 0;
  }
}

// ── loop ───────────────────────────────────────────────────────────────────
let last = performance.now();
let accumulator = 0;
let pulse = 0;
let frameAverage = 1 / 60;
let qualityWait = 3; // seconds before the next resolution change
function adaptQuality(seconds) {
  frameAverage += (seconds - frameAverage) * 0.1;
  qualityWait -= seconds;
  if (qualityWait > 0 || game.status === "loading") return;
  // A very slow frame drops straight to the lowest resolution.
  const next =
    seconds > 0.2
      ? 0.6
      : frameAverage > 1 / 24
        ? Math.max(0.6, quality - 0.15)
        : frameAverage < 1 / 50
          ? Math.min(1, quality + 0.1)
          : quality;
  if (next !== quality) {
    quality = next;
    resize();
    frameAverage = 1 / 30;
  }
  qualityWait = 2;
}

function frame(now) {
  // Catch up at most 15 physics steps per frame, so a slow device runs the
  // race in real time instead of in slow motion.
  const seconds = (now - last) / 1000;
  const elapsed = Math.min(seconds, 0.25);
  last = now;
  adaptQuality(seconds);
  const dt = game.status === "paused" ? 0 : elapsed;
  if (world) {
    accumulator += dt;
    while (accumulator >= STEP) {
      step();
      accumulator -= STEP;
    }
    syncCar(car, vehicle);
  }
  smoke.update(dt);
  sparks.update(dt);
  pulse += dt;
  gate.curtain.material.opacity = 0.35 + Math.sin(pulse * 5) * 0.15;
  car.tailMaterial.color.setRGB(
    input.brake && game.status === "playing" ? 6 : 2,
    0.06,
    0.15,
  );
  updateCamera(elapsed);
  if (game.status !== "loading") syncHud();
  sound.update(
    game.speed,
    game.status === "playing" ? (keys.has("gas") || pads.gas ? 1 : 0) : 0,
    game.scrape
      ? 1
      : Math.min(1, Math.max(0, Math.abs(vehicle?.slip ?? 0) - 3) / 6),
    game.status === "playing",
  );
  // Nothing to show until the physics is ready; keep the thread free for it.
  if (game.status !== "loading") composer.render();
  requestAnimationFrame(frame);
}

window.addEventListener("resize", resize);
camPos.set(30, 8, 20);
requestAnimationFrame(frame);

async function main() {
  // Let the page finish loading first: the GPU work below is slow on weak
  // devices and would otherwise hold up the load event.
  await new Promise((resolve) => setTimeout(resolve, 0));
  resize();
  bakeEnvironment();
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = STEP;
  addTrackColliders(world, RAPIER, track);
  vehicle = new Vehicle(world, RAPIER);
  resetRun();
  // Compile every shader before the first frame instead of stalling on it.
  await renderer.compileAsync(scene, camera);
  // Open on the orbit shot of the car on the grid.
  camLook.copy(car.group.position);
  camPos.set(Math.cos(orbit) * 9, 2.6, Math.sin(orbit) * 9).add(camLook);
  camLook.y -= 2.8;
  await loadBest();
  game.status = "ready";
  syncOverlay();
}
main().catch((error) => {
  ui.title.textContent = "This game could not start";
  ui.hint.textContent = String(error);
});
