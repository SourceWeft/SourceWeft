// Neon Lanes: a three-lane runner. A three.js starter.
//
// Structure to keep when you change the game:
//  - fixed-timestep rules; three.js renders every frame
//  - one input layer (keys, swipes, taps) feeding the same actions
//  - objects are recycled, never created per frame
//  - the HUD is plain HTML; window.sourceweftGame exposes { status, score }

import * as THREE from "three";

const canvas = document.getElementById("game");
const overlay = document.getElementById("overlay");
const elements = {
  score: document.getElementById("score"),
  best: document.getElementById("best"),
  coins: document.getElementById("coins"),
  title: document.getElementById("title"),
  hint: document.getElementById("hint"),
  play: document.getElementById("play"),
};
const storage = window.sourceweft?.storage;

const STEP = 1 / 60;
const LANES = [-2, 0, 2];
const SPAWN_Z = -60;
const ROW_GAP = 9;

const game = {
  status: "ready", // ready | playing | paused | over
  score: 0,
  best: 0,
  coins: 0,
  speed: 14,
  lane: 1,
  vy: 0,
  shake: 0,
  nextRow: 0,
  rows: 0,
};
window.sourceweftGame = {
  get status() {
    return game.status === "paused" ? "playing" : game.status;
  },
  get score() {
    return Math.floor(game.score);
  },
};

// ── scene ───────────────────────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070b1e);
scene.fog = new THREE.Fog(0x070b1e, 22, 62);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 120);

scene.add(new THREE.HemisphereLight(0x9fb3ff, 0x1a1030, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(4, 10, 6);
scene.add(sun);

function resize() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  // A narrow portrait screen needs a wider field of view to keep all lanes visible.
  camera.fov = camera.aspect < 0.8 ? 80 : 62;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// Road: tiles that scroll toward the player and wrap around.
const TILE = 12;
const TILES = 8;
const roadMaterial = new THREE.MeshStandardMaterial({
  color: 0x121a3d,
  roughness: 0.85,
});
const lineMaterial = new THREE.MeshBasicMaterial({ color: 0x00f5d4 });
const tiles = [];
for (let i = 0; i < TILES; i++) {
  const tile = new THREE.Group();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(7, 0.4, TILE),
    roadMaterial,
  );
  floor.position.y = -0.2;
  tile.add(floor);
  for (const x of [-3.5, -1, 1, 3.5]) {
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.05, TILE * 0.6),
      lineMaterial,
    );
    line.position.set(x, 0.02, 0);
    tile.add(line);
  }
  // Roadside posts give the eye something to measure speed against.
  for (const x of [-4.4, 4.4]) {
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 2.4, 0.25),
      new THREE.MeshStandardMaterial({
        color: 0x1b2a6b,
        emissive: x < 0 ? 0xff3d81 : 0x00f5d4,
        emissiveIntensity: 0.9,
      }),
    );
    post.position.set(x, 1.2, 0);
    tile.add(post);
  }
  tile.position.z = -i * TILE + TILE;
  scene.add(tile);
  tiles.push(tile);
}

// A far-away glowing sun for depth.
const glow = new THREE.Mesh(
  new THREE.CircleGeometry(14, 48),
  new THREE.MeshBasicMaterial({ color: 0xff3d81, fog: false }),
);
glow.position.set(0, 17, -110);
scene.add(glow);

// Player.
const player = new THREE.Group();
const body = new THREE.Mesh(
  new THREE.BoxGeometry(0.9, 0.9, 0.9),
  new THREE.MeshStandardMaterial({
    color: 0x00f5d4,
    emissive: 0x00a896,
    emissiveIntensity: 0.6,
  }),
);
body.position.y = 0.45;
player.add(body);
scene.add(player);

// Obstacles and coins come from fixed pools.
const obstacleGeometry = new THREE.BoxGeometry(1.5, 1.1, 1.1);
const obstacleMaterial = new THREE.MeshStandardMaterial({
  color: 0xff3d81,
  emissive: 0x9a1d4d,
  emissiveIntensity: 0.7,
});
const coinGeometry = new THREE.CylinderGeometry(0.38, 0.38, 0.1, 20);
coinGeometry.rotateX(Math.PI / 2);
const coinMaterial = new THREE.MeshStandardMaterial({
  color: 0xffd166,
  emissive: 0xb58900,
  emissiveIntensity: 0.8,
});
const obstacles = Array.from({ length: 14 }, () => {
  const mesh = new THREE.Mesh(obstacleGeometry, obstacleMaterial);
  mesh.visible = false;
  scene.add(mesh);
  return mesh;
});
const coins = Array.from({ length: 24 }, () => {
  const mesh = new THREE.Mesh(coinGeometry, coinMaterial);
  mesh.visible = false;
  scene.add(mesh);
  return mesh;
});
const free = (pool) => pool.find((mesh) => !mesh.visible);

// ── input ───────────────────────────────────────────────────────────────────
function changeLane(delta) {
  if (game.status !== "playing") return;
  game.lane = Math.min(2, Math.max(0, game.lane + delta));
  beep(420 + game.lane * 60, 0.05, "square", 0.03);
}
function jump() {
  if (game.status !== "playing" || player.position.y > 0.01) return;
  game.vy = 9.5;
  beep(560, 0.1, "triangle", 0.05);
}
function press() {
  unlockAudio();
  if (game.status === "ready" || game.status === "over") startRun();
  else if (game.status === "paused") game.status = "playing";
  syncOverlay();
}
window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (["arrowleft", "arrowright", "arrowup", " "].includes(key))
    event.preventDefault();
  if (key === "arrowleft" || key === "a") changeLane(-1);
  else if (key === "arrowright" || key === "d") changeLane(1);
  else if (key === "arrowup" || key === "w" || key === " ") {
    if (game.status === "playing") jump();
    else press();
  } else if (key === "enter") press();
  else if (key === "escape" || key === "p") {
    if (game.status === "playing") game.status = "paused";
    else if (game.status === "paused") game.status = "playing";
    syncOverlay();
  }
});
let swipe = null;
canvas.addEventListener("pointerdown", (event) => {
  swipe = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener("pointermove", (event) => {
  if (!swipe) return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
    changeLane(Math.sign(dx));
    swipe = { x: event.clientX, y: event.clientY };
  } else if (dy < -50) {
    jump();
    swipe = null;
  }
});
canvas.addEventListener("pointerup", () => (swipe = null));
canvas.addEventListener("pointercancel", () => (swipe = null));
elements.play.addEventListener("click", press);
window.addEventListener("blur", () => {
  if (game.status === "playing") {
    game.status = "paused";
    syncOverlay();
  }
});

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

// ── best score ──────────────────────────────────────────────────────────────
async function loadBest() {
  try {
    game.best = Number(await storage?.get("best")) || 0;
  } catch {
    game.best = 0;
  }
  syncHud();
}
loadBest();

// ── HUD ─────────────────────────────────────────────────────────────────────
function syncHud() {
  elements.score.textContent = `Score ${Math.floor(game.score)}`;
  elements.best.textContent = `Best ${game.best}`;
  elements.coins.textContent = `Coins ${game.coins}`;
}
function syncOverlay() {
  overlay.hidden = game.status === "playing";
  if (game.status === "paused") {
    elements.title.textContent = "Paused";
    elements.hint.textContent = "Tap Play or press Space to continue";
    elements.play.textContent = "Continue";
  } else if (game.status === "over") {
    elements.title.textContent = `Crashed · ${Math.floor(game.score)}`;
    elements.hint.textContent = `Best ${game.best} · coins ${game.coins}`;
    elements.play.textContent = "Play again";
  }
}

// ── rules ───────────────────────────────────────────────────────────────────
function startRun() {
  Object.assign(game, {
    status: "playing",
    score: 0,
    coins: 0,
    speed: 14,
    lane: 1,
    vy: 0,
    shake: 0,
    nextRow: 20,
    rows: 0,
  });
  player.position.set(0, 0, 0);
  for (const mesh of [...obstacles, ...coins]) mesh.visible = false;
  syncHud();
}

function spawnRow() {
  game.rows += 1;
  // The first obstacle sits in the middle lane so a player who never moves
  // meets it: a short, fair tutorial, and a reachable game over for the playtest.
  const blocked = game.rows === 1 ? 1 : Math.floor(Math.random() * 3);
  const obstacle = free(obstacles);
  if (obstacle) {
    obstacle.position.set(LANES[blocked], 0.55, SPAWN_Z);
    obstacle.visible = true;
  }
  const coinLane = (blocked + 1 + Math.floor(Math.random() * 2)) % 3;
  for (let i = 0; i < 3; i++) {
    const coin = free(coins);
    if (!coin) break;
    coin.position.set(LANES[coinLane], 0.9, SPAWN_Z - i * 1.6);
    coin.visible = true;
  }
}

function update(dt) {
  if (game.status !== "playing") return;
  game.speed = Math.min(34, game.speed + dt * 0.35);
  game.score += dt * game.speed;
  const distance = game.speed * dt;

  game.nextRow -= distance;
  if (game.nextRow <= 0) {
    spawnRow();
    game.nextRow = ROW_GAP + Math.random() * 4;
  }

  // Lane change eases toward the target; jump follows gravity.
  const targetX = LANES[game.lane];
  player.position.x += (targetX - player.position.x) * Math.min(1, dt * 14);
  game.vy -= 26 * dt;
  player.position.y = Math.max(0, player.position.y + game.vy * dt);
  if (player.position.y === 0 && game.vy < 0) game.vy = 0;

  for (const obstacle of obstacles) {
    if (!obstacle.visible) continue;
    obstacle.position.z += distance;
    if (obstacle.position.z > 4) obstacle.visible = false;
    else if (
      Math.abs(obstacle.position.z) < 0.9 &&
      Math.abs(obstacle.position.x - player.position.x) < 1.05 &&
      player.position.y < 0.9
    )
      crash();
  }
  for (const coin of coins) {
    if (!coin.visible) continue;
    coin.position.z += distance;
    coin.rotation.y += dt * 4;
    if (coin.position.z > 4) coin.visible = false;
    else if (
      Math.abs(coin.position.z) < 0.8 &&
      Math.abs(coin.position.x - player.position.x) < 0.9 &&
      Math.abs(coin.position.y - 0.45 - player.position.y) < 1.1
    ) {
      coin.visible = false;
      game.coins += 1;
      game.score += 25;
      beep(900 + game.coins * 14, 0.08, "triangle");
    }
  }
  for (const tile of tiles) {
    tile.position.z += distance;
    if (tile.position.z > TILE * 1.5) tile.position.z -= TILE * TILES;
  }
  syncHud();
}

function crash() {
  game.status = "over";
  game.shake = 0.5;
  game.best = Math.max(game.best, Math.floor(game.score));
  beep(90, 0.35, "sawtooth", 0.09);
  storage?.set("best", game.best).catch(() => {});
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
  accumulator += elapsed;
  while (accumulator >= STEP) {
    update(STEP);
    accumulator -= STEP;
  }
  clock += elapsed;
  game.shake = Math.max(0, game.shake - elapsed);

  // Camera follows the player's lane a little and bobs while running.
  const bob = game.status === "playing" ? Math.sin(clock * 12) * 0.03 : 0;
  camera.position.set(
    player.position.x * 0.55 + (Math.random() - 0.5) * game.shake * 0.5,
    3.4 + bob + player.position.y * 0.4,
    6,
  );
  camera.lookAt(player.position.x * 0.3, 0.8, -8);
  body.rotation.y += elapsed * 2;
  if (game.status !== "playing")
    for (const coin of coins) coin.rotation.y += elapsed;

  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
