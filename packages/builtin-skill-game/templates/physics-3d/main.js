// Block Topple: throw balls at a tower. A three.js + Rapier physics starter.
//
// Structure to keep when you change the game:
//  - Rapier (WebAssembly) is initialised once; the page declares runtime.compute
//  - physics advances in fixed steps, meshes copy the bodies' transforms
//  - one input layer (pointer, tap, keys) feeding the same action
//  - window.sourceweftGame exposes { status, score } for the playtest

import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";

const canvas = document.getElementById("game");
const overlay = document.getElementById("overlay");
const elements = {
  score: document.getElementById("score"),
  best: document.getElementById("best"),
  shots: document.getElementById("shots"),
  title: document.getElementById("title"),
  hint: document.getElementById("hint"),
  play: document.getElementById("play"),
};
const storage = window.sourceweft?.storage;

const STEP = 1 / 60;
const SHOTS = 5;
const PLATFORM_TOP = 0.5;
const COLUMNS = 6;
const ROWS = 5;

const game = {
  status: "loading", // loading | ready | playing | paused | over | won
  score: 0,
  best: 0,
  shots: SHOTS,
  settle: 0,
  waited: 0,
};
window.sourceweftGame = {
  get status() {
    if (game.status === "paused") return "playing";
    return game.status === "won" ? "over" : game.status;
  },
  get won() {
    return game.status === "won";
  },
  get score() {
    return game.score;
  },
};

// ── three.js scene ──────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1630);
scene.fog = new THREE.Fog(0x0e1630, 30, 70);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 150);
const LOOK_AT = new THREE.Vector3(0, 2.6, 0);

scene.add(new THREE.HemisphereLight(0xbdd0ff, 0x2a2140, 1.0));
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.position.set(-8, 14, 9);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, {
  left: -12,
  right: 12,
  top: 12,
  bottom: -12,
  far: 50,
});
scene.add(sun);

function resize() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  // Keep the whole tower in view on a tall phone screen.
  camera.fov = camera.aspect < 0.8 ? 74 : 50;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();
camera.position.set(0, 4.4, 15);
camera.lookAt(LOOK_AT);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(120, 120),
  new THREE.MeshStandardMaterial({ color: 0x1c2750, roughness: 1 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const platform = new THREE.Mesh(
  new THREE.BoxGeometry(9, PLATFORM_TOP, 4),
  new THREE.MeshStandardMaterial({ color: 0x3a4a8f, roughness: 0.7 }),
);
platform.position.y = PLATFORM_TOP / 2;
platform.receiveShadow = true;
platform.castShadow = true;
scene.add(platform);

const palette = [0xff6b6b, 0xffc857, 0x4ecdc4, 0x6c8cff, 0xc77dff];
const blockGeometry = new THREE.BoxGeometry(1, 1, 1);
const ballGeometry = new THREE.SphereGeometry(0.5, 24, 16);
const ballMaterial = new THREE.MeshStandardMaterial({
  color: 0xf5f7ff,
  metalness: 0.3,
  roughness: 0.3,
});

// ── physics ─────────────────────────────────────────────────────────────────
let world = null;
let items = []; // { mesh, body, kind }

function addBody(mesh, body) {
  scene.add(mesh);
  items.push({ mesh, body });
}

function buildWorld() {
  for (const item of items) scene.remove(item.mesh);
  items = [];
  world?.free();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });

  // Static ground and platform.
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(60, 0.5, 60).setTranslation(0, -0.5, 0),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(4.5, PLATFORM_TOP / 2, 2).setTranslation(
      0,
      PLATFORM_TOP / 2,
      0,
    ),
  );

  // The tower: a wall of blocks, offset every other row like bricks.
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const x = (column - (COLUMNS - 1) / 2) * 1.02 + (row % 2 ? 0.5 : 0);
      if (Math.abs(x) > 3.6) continue;
      const y = PLATFORM_TOP + 0.5 + row * 1.001;
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, 0),
      );
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5)
          .setFriction(0.7)
          .setRestitution(0.05),
        body,
      );
      const mesh = new THREE.Mesh(
        blockGeometry,
        new THREE.MeshStandardMaterial({
          color: palette[(row + column) % palette.length],
          roughness: 0.5,
        }),
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      addBody(mesh, body);
      items.at(-1).kind = "block";
    }
  }
}

function sync() {
  for (const { mesh, body } of items) {
    const p = body.translation();
    const q = body.rotation();
    mesh.position.set(p.x, p.y, p.z);
    mesh.quaternion.set(q.x, q.y, q.z, q.w);
  }
}

// ── input ───────────────────────────────────────────────────────────────────
const raycaster = new THREE.Raycaster();
const towerPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const target = new THREE.Vector3();

function throwAt(clientX, clientY) {
  if (game.status !== "playing" || game.shots <= 0) return;
  const rect = canvas.getBoundingClientRect();
  raycaster.setFromCamera(
    new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    ),
    camera,
  );
  if (!raycaster.ray.intersectPlane(towerPlane, target)) return;
  const origin = new THREE.Vector3(camera.position.x * 0.5, 1.4, 9);
  const speed = 26;
  const direction = target.clone().sub(origin);
  // Aim a little high so the ball arrives where the pointer is.
  const flight = direction.length() / speed;
  direction.y += 0.5 * 9.81 * flight * flight;
  direction.normalize().multiplyScalar(speed);

  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(origin.x, origin.y, origin.z)
      .setLinvel(direction.x, direction.y, direction.z)
      .setCcdEnabled(true),
  );
  world.createCollider(
    RAPIER.ColliderDesc.ball(0.5)
      .setDensity(3)
      .setRestitution(0.2)
      .setFriction(0.5),
    body,
  );
  const mesh = new THREE.Mesh(ballGeometry, ballMaterial);
  mesh.castShadow = true;
  addBody(mesh, body);
  items.at(-1).kind = "ball";
  game.shots -= 1;
  game.settle = 0;
  beep(220, 0.12, "triangle", 0.06);
  syncHud();
}

canvas.addEventListener("pointerdown", (event) =>
  throwAt(event.clientX, event.clientY),
);
window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (key === " " || key === "enter") {
    event.preventDefault();
    if (game.status === "playing")
      throwAt(canvas.clientWidth / 2, canvas.clientHeight * 0.4);
    else press();
  } else if (key === "escape" || key === "p") {
    if (game.status === "playing") game.status = "paused";
    else if (game.status === "paused") game.status = "playing";
    syncOverlay();
  }
});
elements.play.addEventListener("click", press);
window.addEventListener("blur", () => {
  if (game.status === "playing") {
    game.status = "paused";
    syncOverlay();
  }
});

function press() {
  unlockAudio();
  if (
    game.status === "ready" ||
    game.status === "over" ||
    game.status === "won"
  )
    startRound();
  else if (game.status === "paused") game.status = "playing";
  syncOverlay();
}

// ── audio ───────────────────────────────────────────────────────────────────
let audio = null;
function unlockAudio() {
  if (audio) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (Context) audio = new Context();
  audio?.resume?.();
}
function beep(frequency, duration = 0.08, type = "sine", volume = 0.05) {
  if (!audio) return;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(volume, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + duration);
}

// ── HUD and overlay ─────────────────────────────────────────────────────────
function syncHud() {
  elements.score.textContent = `Score ${game.score}`;
  elements.best.textContent = `Best ${game.best}`;
  elements.shots.textContent = `Shots ${game.shots}`;
}
function syncOverlay() {
  overlay.hidden = game.status === "playing";
  if (game.status === "paused") {
    elements.title.textContent = "Paused";
    elements.hint.textContent = "Tap Continue or press Space";
    elements.play.textContent = "Continue";
  } else if (game.status === "won" || game.status === "over") {
    elements.title.textContent =
      game.status === "won" ? "Tower down!" : `Score ${game.score}`;
    elements.hint.textContent = `Best ${game.best}`;
    elements.play.textContent = "Play again";
  } else if (game.status === "ready") {
    elements.play.textContent = "Play";
    elements.play.disabled = false;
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
function startRound() {
  buildWorld();
  Object.assign(game, {
    status: "playing",
    score: 0,
    shots: SHOTS,
    settle: 0,
    waited: 0,
  });
  sync();
  syncHud();
}

function countFallen() {
  // A block counts once it has left the platform. A cube resting on the platform
  // has its centre at PLATFORM_TOP + 0.5 or higher; on the ground it is at 0.5.
  return items.filter(
    ({ kind, body }) =>
      kind === "block" && body.translation().y < PLATFORM_TOP + 0.4,
  ).length;
}

function update() {
  if (game.status !== "playing") return;
  world.step();
  const fallen = countFallen();
  const total = items.filter((item) => item.kind === "block").length;
  const score = fallen * 100;
  if (score > game.score) beep(300 + fallen * 25, 0.07, "square", 0.03);
  game.score = score;

  // The round ends when the tower is down, or when the last ball has stopped.
  if (fallen === total) finish("won", game.shots * 150);
  else if (game.shots === 0) {
    const moving = items.some(({ body }) => {
      const v = body.linvel();
      return v.x * v.x + v.y * v.y + v.z * v.z > 0.05;
    });
    game.settle = moving ? 0 : game.settle + STEP;
    game.waited += STEP;
    // Stopped for a moment, or still rolling after a long wait.
    if (game.settle > 1.2 || game.waited > 8) finish("over", 0);
  }
  syncHud();
}

function finish(status, bonus) {
  game.score += bonus;
  game.status = status;
  game.best = Math.max(game.best, game.score);
  storage?.set("best", game.best).catch(() => {});
  beep(status === "won" ? 660 : 180, 0.4, "triangle", 0.07);
  syncHud();
  syncOverlay();
}

// ── loop ────────────────────────────────────────────────────────────────────
let last = performance.now();
let accumulator = 0;
let clock = 0;
function frame(now) {
  const elapsed = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (world) {
    accumulator += elapsed;
    while (accumulator >= STEP) {
      update();
      accumulator -= STEP;
    }
    sync();
  }
  clock += elapsed;
  camera.position.x = Math.sin(clock * 0.25) * 0.8;
  camera.lookAt(LOOK_AT);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

async function main() {
  await RAPIER.init();
  buildWorld();
  sync();
  await loadBest();
  game.status = "ready";
  syncOverlay();
}
requestAnimationFrame(frame);
main().catch((error) => {
  elements.title.textContent = "This game could not start";
  elements.hint.textContent = String(error);
});
