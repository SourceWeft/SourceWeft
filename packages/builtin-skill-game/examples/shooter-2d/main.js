// Dusk Raider: a side-view pixel-art platform shooter. Run the rooftops at
// dusk, clear three waves of walkers and drones, then bring down the Warden.
//
// Structure (the arcade-2d template, grown up):
//  - fixed-timestep rules (1/60 s), one draw per animation frame
//  - the world is drawn into a small pixel buffer, then scaled up by a whole
//    number with smoothing off, so pixels stay crisp on any screen
//  - HUD, overlays and touch pads are drawn at full resolution on top
//  - one input layer: keyboard keys and touch pads set the same actions
//  - pause on blur and hidden tabs, audio on the first gesture, best score
//    in host storage
//  - window.sourceweftGame exposes { status, score } (and the touch pad
//    positions) for the playtest; P / Esc pause, M mutes
import { ART, COLORS, paintSky, rng } from "./art.js";
import { sfx, toggleMute, unlockAudio } from "./sound.js";

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const rootStyle = getComputedStyle(document.documentElement);
const fontFamily = (name) =>
  rootStyle.getPropertyValue(name).trim().replace(/^"|"$/g, "");
const HUD_FONT = fontFamily("--game-font");
const TITLE_FONT = fontFamily("--title-font");
const storage = window.sourceweft?.storage;

const STEP = 1 / 60;
const WORLD_H = 180; // the level is 180 pixels tall; taller screens see more sky
const GROUND = 152; // y of the rooftop surface
const LEVEL_W = 1840;
const GRAVITY = 640;
const MAX_LIVES = 3;
const END_DELAY = 0.9; // seconds before an end screen accepts "play again"

// Girders the hero can jump onto from below (one-way platforms).
const PLATFORMS = [
  { x: 112, y: 124, w: 48 },
  { x: 250, y: 114, w: 64 },
  { x: 380, y: 126, w: 32 },
  { x: 600, y: 122, w: 64 },
  { x: 720, y: 100, w: 48 },
  { x: 840, y: 124, w: 48 },
  { x: 1080, y: 120, w: 48 },
  { x: 1176, y: 98, w: 64 },
  { x: 1320, y: 122, w: 48 },
  { x: 1560, y: 118, w: 48 },
  { x: 1704, y: 118, w: 48 },
];

// A wave starts when the hero reaches `at`; the camera stops at `lock` until
// every enemy of the wave is down. Spawns: [seconds after start, kind, side].
const WAVES = [
  {
    at: 0,
    lock: 470,
    spawns: [
      [0.3, "walker", "R"],
      [1.5, "walker", "R"],
      [2.8, "flyer", "R"],
      [3.6, "walker", "L"],
      [5, "walker", "R"],
      [6.4, "flyer", "L"],
      [7.6, "walker", "R"],
      [9, "walker", "L"],
      [10.5, "flyer", "R"],
    ],
  },
  {
    at: 520,
    lock: 960,
    spawns: [
      [0.4, "gunner", "R"],
      [1.2, "walker", "L"],
      [2.2, "flyer", "R"],
      [3.4, "walker", "R"],
      [4.2, "flyer", "L"],
      [5.4, "gunner", "R"],
      [6.6, "walker", "L"],
      [7.4, "flyer", "R"],
      [8.6, "walker", "R"],
    ],
  },
  {
    at: 1010,
    lock: 1450,
    spawns: [
      [0.4, "gunner", "R"],
      [0.9, "flyer", "L"],
      [1.8, "walker", "R"],
      [2.6, "gunner", "L"],
      [3.6, "flyer", "R"],
      [4.4, "flyer", "L"],
      [5.4, "walker", "R"],
      [6, "walker", "L"],
      [7.2, "gunner", "R"],
      [8.4, "flyer", "R"],
      [9.2, "walker", "L"],
    ],
  },
  { at: 1500, lock: LEVEL_W, boss: true, spawns: [[1.2, "warden", "R"]] },
];

// Rooftop clutter positions, the same on every load.
const PROPS = [];
{
  const random = rng(21);
  for (let x = 30; x < LEVEL_W; x += 46 + Math.floor(random() * 70))
    PROPS.push({ x, art: ART.props[Math.floor(random() * ART.props.length)] });
}

// ── state ───────────────────────────────────────────────────────────────────
const game = {
  status: "loading", // loading | ready | playing | paused | dying | clearing | over | won
  score: 0,
  best: 0,
  newBest: false,
  lives: MAX_LIVES,
  time: 0, // seconds of simulation, drives animation
  endTimer: 0,
  hitstop: 0, // freezes the rules for a few frames on big hits
  trauma: 0, // screen shake, squared when drawn so it eases out
  hurtFlash: 0,
  camX: 0,
  camMin: 0,
  wave: -1,
  waveActive: false,
  waveClock: 0,
  queue: [],
  goTimer: 0,
  banner: null,
  player: null,
  enemies: [],
  shots: [],
  foeShots: [],
  pickups: [],
  particles: [],
  rings: [],
  popups: [],
  boss: null,
  bossShown: 0,
};
const PUBLIC_STATUS = { dying: "playing", clearing: "playing" };
window.sourceweftGame = {
  get status() {
    return PUBLIC_STATUS[game.status] || game.status;
  },
  get score() {
    return game.score;
  },
  // Touch pad centres in CSS pixels, so a playtest can press them.
  get pads() {
    return Object.fromEntries(
      pads.map((pad) => [pad.id, { x: pad.x, y: pad.y }]),
    );
  },
};

const newPlayer = () => ({
  x: 40,
  y: GROUND,
  vx: 0,
  vy: 0,
  dir: 1,
  w: 8,
  h: 15,
  onGround: true,
  coyote: 0,
  drop: 0,
  fireCooldown: 0,
  recoil: 0,
  muzzle: 0,
  invulnerable: 0,
  anim: 0,
  spin: 0,
});
game.player = newPlayer();

// ── layout: integer pixel scale that fits the screen ────────────────────────
const view = {
  w: 320,
  h: 180,
  scale: 4,
  x: 0,
  y: 0,
  top: 0,
  portrait: false,
  cssW: 0,
  cssH: 0,
};
const buffer = document.createElement("canvas");
const bctx = buffer.getContext("2d");
let sky = null;
let dpr = 1;
const pads = ["left", "right", "jump", "fire"].map((id) => ({
  id,
  x: 0,
  y: 0,
  r: 36,
}));

function resize() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  view.cssW = W;
  view.cssH = H;
  // Phones held upright keep the bottom of the screen for the touch pads.
  view.portrait = H > W * 1.15;
  const scale = Math.max(
    1,
    Math.floor(Math.min(W / 180, (view.portrait ? H * 0.55 : H) / 160)),
  );
  view.scale = scale;
  view.w = Math.ceil(W / scale);
  view.h = Math.min(view.portrait ? 250 : 240, Math.ceil(H / scale));
  view.top = WORLD_H - view.h;
  view.x = Math.floor((W - view.w * scale) / 2);
  view.y = view.portrait
    ? Math.max(0, Math.floor((H - view.h * scale - 330) / 2))
    : Math.floor((H - view.h * scale) / 2);
  buffer.width = view.w;
  buffer.height = view.h;
  sky = paintSky(view.w, view.h, GROUND - view.top);
  layoutPads(W, H);
}

function layoutPads(W, H) {
  const r = Math.round(Math.max(30, Math.min(44, Math.min(W, H) * 0.085)));
  const [left, right, jump, fire] = pads;
  const place = (pad, x, y) =>
    Object.assign(pad, { x: Math.round(x), y: Math.round(y), r });
  if (view.portrait) {
    const cy = (view.y + view.h * view.scale + H) / 2;
    place(left, W * 0.14, cy);
    place(right, W * 0.37, cy);
    place(jump, W * 0.63, cy - r * 0.55);
    place(fire, W * 0.86, cy + r * 0.25);
  } else {
    const cy = H - r - 16;
    place(left, r + 20, cy);
    place(right, 3 * r + 34, cy);
    place(fire, W - r - 20, cy);
    place(jump, W - 3 * r - 34, cy - r * 0.6);
  }
}
window.addEventListener("resize", resize);
resize();

// ── input: keys and touch pads feed the same actions ────────────────────────
const KEYS = {
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  ArrowDown: "down",
  KeyS: "down",
  ArrowUp: "jump",
  KeyW: "jump",
  Space: "jump",
  KeyZ: "jump",
  KeyK: "jump",
  KeyX: "fire",
  KeyJ: "fire",
};
const keysDown = new Set();
const touches = new Map(); // pointerId -> pad id
const input = { jumpBuffer: 0, fireQueued: false };
let touchUi =
  matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0;

const held = (action) => {
  for (const code of keysDown) if (KEYS[code] === action) return true;
  for (const id of touches.values()) if (id === action) return true;
  return false;
};

function pressAction(action) {
  if (action === "jump") input.jumpBuffer = 0.12;
  if (action === "fire") input.fireQueued = true;
}

window.addEventListener("keydown", (event) => {
  const action = KEYS[event.code];
  if (action || event.code === "Enter") event.preventDefault();
  unlockAudio();
  if (event.code === "Escape" || event.code === "KeyP") return togglePause();
  if (event.code === "KeyM") return toggleMute();
  if (
    game.status !== "playing" &&
    game.status !== "dying" &&
    game.status !== "clearing"
  ) {
    if (action === "jump" || action === "fire" || event.code === "Enter")
      press();
    return;
  }
  if (!action) return;
  keysDown.add(event.code);
  if (!event.repeat) pressAction(action);
});
window.addEventListener("keyup", (event) => keysDown.delete(event.code));

const padAt = (x, y) =>
  pads.find((pad) => (x - pad.x) ** 2 + (y - pad.y) ** 2 <= (pad.r * 1.35) ** 2)
    ?.id;

canvas.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  unlockAudio();
  if (event.pointerType === "touch") touchUi = true;
  if (game.status !== "playing") return press();
  const id = touchUi ? padAt(event.clientX, event.clientY) : null;
  if (!id) return;
  touches.set(event.pointerId, id);
  pressAction(id);
});
canvas.addEventListener("pointermove", (event) => {
  // Sliding a thumb between the two direction pads switches direction.
  const id = touches.get(event.pointerId);
  if (id !== "left" && id !== "right") return;
  const next = padAt(event.clientX, event.clientY);
  if (next === "left" || next === "right") touches.set(event.pointerId, next);
});
const release = (event) => touches.delete(event.pointerId);
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

function pause() {
  keysDown.clear();
  touches.clear();
  if (game.status === "playing") game.status = "paused";
}
window.addEventListener("blur", pause);
document.addEventListener("visibilitychange", () => document.hidden && pause());

function togglePause() {
  if (game.status === "playing") pause();
  else if (game.status === "paused") game.status = "playing";
}

function press() {
  unlockAudio();
  if (game.status === "ready") startRun();
  else if (game.status === "paused") game.status = "playing";
  else if (
    (game.status === "over" || game.status === "won") &&
    game.endTimer > END_DELAY
  )
    startRun();
}

// ── saving the best score (the host provides storage only when it renders the page)
async function loadBest() {
  try {
    game.best = Number(await storage?.get("best")) || 0;
  } catch {
    game.best = 0;
  }
}
async function saveBest() {
  try {
    await storage?.set("best", game.best);
  } catch {
    /* keep playing; the score just is not remembered */
  }
}
loadBest();

// ── run lifecycle ───────────────────────────────────────────────────────────
function startRun() {
  Object.assign(game, {
    status: "playing",
    score: 0,
    newBest: false,
    lives: MAX_LIVES,
    time: 0,
    endTimer: 0,
    hitstop: 0,
    trauma: 0,
    hurtFlash: 0,
    camX: 0,
    camMin: 0,
    wave: -1,
    waveActive: false,
    waveClock: 0,
    queue: [],
    goTimer: 0,
    banner: null,
    player: newPlayer(),
    enemies: [],
    shots: [],
    foeShots: [],
    pickups: [],
    particles: [],
    rings: [],
    popups: [],
    boss: null,
  });
  input.jumpBuffer = 0;
  input.fireQueued = false;
  sfx.start();
}

function finishRun(result) {
  game.status = result;
  game.endTimer = 0;
  if (game.score > game.best) {
    game.best = game.score;
    game.newBest = true;
    saveBest();
  }
  if (result === "won") sfx.win();
  else sfx.lose();
}

// ── effects helpers ─────────────────────────────────────────────────────────
const FIRE = [
  "#ffffff",
  "#fff1a8",
  COLORS.gold,
  COLORS.ember,
  "#e0475a",
  "#6a2a5a",
];
const SMOKE = ["#8a6aa8", "#5a4478", "#3a2a55"];

function particle(x, y, vx, vy, life, colors, size = 1, gravity = 0) {
  if (game.particles.length > 500) game.particles.shift();
  game.particles.push({ x, y, vx, vy, life, max: life, colors, size, gravity });
}

function burst(x, y, colors, count, speed = 90, gravity = 120, size = 1) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const v = speed * (0.3 + Math.random() * 0.7);
    particle(
      x,
      y,
      Math.cos(angle) * v,
      Math.sin(angle) * v,
      0.25 + Math.random() * 0.35,
      colors,
      size,
      gravity,
    );
  }
}

function explode(x, y, size = 1) {
  game.rings.push({ x, y, r: 2, max: 9 * size, life: 0.28, total: 0.28 });
  burst(x, y, FIRE, 14 * size, 110 * size, 60, size > 1 ? 2 : 1);
  burst(x, y, SMOKE, 6 * size, 40 * size, -30, 2);
  for (let i = 0; i < 5 * size; i++)
    particle(
      x,
      y,
      (Math.random() - 0.5) * 160,
      -60 - Math.random() * 120,
      0.8,
      ["#2a1f3d"],
      1,
      420,
    );
}

const shake = (amount) => (game.trauma = Math.min(1, game.trauma + amount));

function addScore(points, x, y, label = `+${points}`, color = COLORS.gold) {
  game.score += points;
  game.popups.push({ x, y, text: label, color, life: 0.9 });
}

function showBanner(text, warning = false) {
  game.banner = { text, warning, t: 0 };
}

// ── spawning ────────────────────────────────────────────────────────────────
function spawn(kind, side) {
  const x = side === "R" ? game.camX + view.w + 16 : game.camX - 16;
  const dir = side === "R" ? -1 : 1;
  if (kind === "warden") {
    game.boss = {
      kind,
      x: game.camX + view.w + 34,
      y: GROUND,
      vx: 0,
      vy: 0,
      dir: -1,
      w: 36,
      h: 36,
      hp: 60,
      maxHp: 60,
      state: "enter",
      timer: 0,
      flash: 0,
      anim: 0,
      angry: false,
      next: 0,
    };
    game.bossShown = 60;
    return;
  }
  const base = {
    kind,
    x,
    dir,
    vx: 0,
    vy: 0,
    flash: 0,
    anim: Math.random() * 2,
    state: "move",
    timer: 0,
  };
  if (kind === "flyer") {
    const hover = GROUND - 86 - Math.random() * 40; // above a jumping hero
    game.enemies.push({
      ...base,
      y: hover,
      hover,
      hp: 2,
      w: 12,
      h: 8,
      timer: 1.6 + Math.random() * 1.5,
    });
  } else {
    game.enemies.push({
      ...base,
      y: GROUND,
      hp: kind === "gunner" ? 4 : 3,
      w: 10,
      h: 14,
      speed: kind === "gunner" ? 22 : 26 + Math.random() * 12,
      timer: 1 + Math.random() * 1.5,
    });
  }
}

function updateWaves(dt) {
  const next = WAVES[game.wave + 1];
  if (!game.waveActive && next && game.player.x >= next.at) {
    game.wave++;
    game.waveActive = true;
    game.waveClock = 0;
    game.queue = next.spawns.slice();
    game.goTimer = 0;
    showBanner(next.boss ? "WARNING" : `WAVE ${game.wave + 1}`, next.boss);
    if (next.boss) sfx.warning();
    else sfx.wave();
  }
  if (!game.waveActive) return;
  game.waveClock += dt;
  while (game.queue.length && game.queue[0][0] <= game.waveClock) {
    const [, kind, side] = game.queue.shift();
    spawn(kind, side);
  }
  if (!game.queue.length && !game.enemies.length && !game.boss) {
    game.waveActive = false;
    game.goTimer = 5;
    addScore(500, game.player.x, game.player.y - 26, "CLEAR +500", COLORS.teal);
    showBanner("CLEAR");
    sfx.clear();
  }
}

// ── the hero ────────────────────────────────────────────────────────────────
const box = (e) => ({ x: e.x - e.w / 2, y: e.y - e.h, w: e.w, h: e.h });
const overlap = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function landOn(entity, previousY) {
  if (entity.y >= GROUND) return GROUND;
  if (entity.vy < 0 || entity.drop > 0) return null;
  for (const plat of PLATFORMS)
    if (
      previousY <= plat.y &&
      entity.y >= plat.y &&
      entity.x > plat.x - 3 &&
      entity.x < plat.x + plat.w + 3
    )
      return plat.y;
  return null;
}

function updatePlayer(dt) {
  const p = game.player;
  const axis = (held("right") ? 1 : 0) - (held("left") ? 1 : 0);
  p.vx += (axis * 92 - p.vx) * Math.min(1, dt * (p.onGround ? 16 : 9));
  if (axis) p.dir = axis;
  p.coyote = p.onGround ? 0.08 : p.coyote - dt;
  p.drop = Math.max(0, p.drop - dt);
  input.jumpBuffer = Math.max(0, input.jumpBuffer - dt);

  if (input.jumpBuffer > 0 && p.coyote > 0) {
    input.jumpBuffer = 0;
    p.coyote = 0;
    p.onGround = false;
    if (held("down") && p.y < GROUND) {
      p.drop = 0.2; // drop through the girder
    } else {
      p.vy = -236;
      sfx.jump();
      for (let i = 0; i < 6; i++)
        particle(
          p.x,
          p.y,
          (Math.random() - 0.5) * 60,
          -Math.random() * 20,
          0.3,
          SMOKE,
          1,
          0,
        );
    }
  }
  // Releasing jump early cuts the jump short.
  if (!held("jump") && p.vy < -60) p.vy += GRAVITY * dt * 1.4;
  p.vy = Math.min(p.vy + GRAVITY * dt, 420);

  const previousY = p.y;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  const floor = landOn(p, previousY);
  if (floor !== null) {
    if (!p.onGround && p.vy > 160) {
      sfx.land();
      for (let i = 0; i < 5; i++)
        particle(
          p.x,
          floor,
          (Math.random() - 0.5) * 80,
          -Math.random() * 25,
          0.3,
          SMOKE,
          1,
          0,
        );
    }
    p.y = floor;
    p.vy = 0;
    p.onGround = true;
  } else p.onGround = false;
  p.x = Math.max(
    game.camX + 6,
    Math.min(p.x, game.camX + view.w - 6, LEVEL_W - 6),
  );
  p.anim += Math.abs(p.vx) * dt * 0.11;

  // Fire: hold to auto-fire; a quick tap between shots is buffered.
  p.fireCooldown -= dt;
  p.recoil -= dt;
  p.muzzle -= dt;
  if ((held("fire") || input.fireQueued) && p.fireCooldown <= 0) {
    input.fireQueued = false;
    p.fireCooldown = 0.13;
    p.recoil = 0.07;
    p.muzzle = 0.05;
    game.shots.push({
      x: p.x + p.dir * 9,
      y: p.y - 10.5,
      vx: p.dir * 300,
      vy: (Math.random() - 0.5) * 10,
      life: 1.4,
    });
    // A spent casing flips out of the gun.
    particle(
      p.x,
      p.y - 11,
      -p.dir * (30 + Math.random() * 30),
      -70 - Math.random() * 40,
      0.5,
      [COLORS.gold, COLORS.ember],
      1,
      500,
    );
    sfx.shoot();
  }
  p.invulnerable -= dt;
}

function hurtPlayer(fromX) {
  const p = game.player;
  if (p.invulnerable > 0 || game.status !== "playing") return;
  game.lives -= 1;
  p.invulnerable = 1.7;
  p.vx = (p.x < fromX ? -1 : 1) * 140;
  p.vy = -150;
  p.onGround = false;
  game.hitstop = 0.12;
  game.hurtFlash = 0.4;
  shake(0.65);
  burst(p.x, p.y - 8, ["#ffffff", COLORS.rose, COLORS.gold], 18, 120);
  sfx.hurt();
  if (game.lives <= 0) {
    game.status = "dying";
    game.endTimer = 0;
    p.vy = -220;
    p.spin = p.x < fromX ? -1 : 1;
  }
}

// ── enemies ─────────────────────────────────────────────────────────────────
function updateEnemy(e, dt) {
  const p = game.player;
  e.flash -= dt;
  e.timer -= dt;
  if (e.kind === "flyer") {
    e.anim += dt * 9;
    if (e.state === "move") {
      // Drift above the hero, then dive at where the hero is now.
      e.vx += (Math.sign(p.x - e.x) * 46 - e.vx) * Math.min(1, dt * 2);
      e.y = e.hover + Math.sin(game.time * 3 + e.anim * 0.1) * 4;
      if (e.timer <= 0 && Math.abs(p.x - e.x) < 90) {
        e.state = "dive";
        const dx = p.x - e.x;
        const dy = p.y - 8 - e.y;
        const length = Math.hypot(dx, dy) || 1;
        e.vx = (dx / length) * 150;
        e.vy = (dy / length) * 150;
      }
    } else if (e.state === "dive") {
      e.y += e.vy * dt;
      if (e.y >= Math.min(p.y - 6, GROUND - 8)) e.state = "rise";
    } else {
      e.y -= 70 * dt;
      e.vx *= 0.98;
      if (e.y <= e.hover) {
        e.state = "move";
        e.timer = 2.2 + Math.random() * 1.6;
      }
    }
    e.x += e.vx * dt;
    e.dir = e.vx < 0 ? -1 : 1;
  } else {
    e.dir = p.x < e.x ? -1 : 1;
    if (e.state === "aim") {
      // Gunners stop and their eye flares before they shoot.
      if (e.timer <= 0) {
        game.foeShots.push({
          kind: "orb",
          x: e.x + e.dir * 10,
          y: e.y - 7,
          vx: e.dir * 85,
          vy: 0,
          life: 4,
        });
        sfx.enemyShot();
        e.state = "move";
        e.timer = 2.2 + Math.random() * 1.5;
      }
    } else {
      e.x += e.dir * e.speed * dt;
      e.anim += dt * e.speed * 0.18;
      const onScreen = e.x > game.camX + 8 && e.x < game.camX + view.w - 8;
      if (
        e.kind === "gunner" &&
        e.timer <= 0 &&
        onScreen &&
        Math.abs(p.x - e.x) > 30
      ) {
        e.state = "aim";
        e.timer = 0.55;
      }
    }
  }
  if (game.status === "playing" && overlap(box(e), box(p))) hurtPlayer(e.x);
}

function updateBoss(b, dt) {
  const p = game.player;
  b.flash -= dt;
  b.timer -= dt;
  const right = game.camX + view.w - 22;
  const left = game.camX + 22;
  if (b.state !== "air") b.dir = p.x < b.x ? -1 : 1;
  if (b.state === "enter") {
    b.x -= 34 * dt;
    b.anim += dt * 4;
    b.dir = -1;
    if (b.x <= right - 20) {
      b.state = "walk";
      b.timer = 1;
    }
  } else if (b.state === "walk") {
    const target = Math.max(
      left,
      Math.min(right, p.x + (b.x > p.x ? 70 : -70)),
    );
    const speed = b.angry ? 46 : 30;
    if (Math.abs(target - b.x) > 2) {
      b.x += Math.sign(target - b.x) * speed * dt;
      b.anim += dt * (b.angry ? 6 : 4);
    }
    if (b.timer <= 0) {
      // Alternate cannon volleys and stomps.
      b.state = b.next % 3 === 2 ? "crouch" : "aim";
      b.timer = b.state === "aim" ? 0.6 : 0.4;
      b.next++;
    }
  } else if (b.state === "aim") {
    if (b.timer <= 0) {
      const count = b.angry ? 5 : 3;
      const muzzleX = b.x + b.dir * 28;
      const muzzleY = b.y - 20;
      const base = Math.atan2(p.y - 8 - muzzleY, p.x - muzzleX);
      for (let i = 0; i < count; i++) {
        const angle = base + (i - (count - 1) / 2) * 0.22;
        game.foeShots.push({
          kind: "orb",
          x: muzzleX,
          y: muzzleY,
          vx: Math.cos(angle) * 95,
          vy: Math.sin(angle) * 95,
          life: 4,
        });
      }
      burst(muzzleX, muzzleY, FIRE, 10, 70);
      shake(0.2);
      sfx.enemyShot();
      b.state = "walk";
      b.timer = b.angry ? 1.1 : 1.6;
    }
  } else if (b.state === "crouch") {
    if (b.timer <= 0) {
      b.state = "air";
      b.vy = -250;
      b.vx = Math.max(-110, Math.min(110, (p.x - b.x) / 0.8));
    }
  } else if (b.state === "air") {
    const previousY = b.y;
    b.vy += GRAVITY * dt;
    b.x = Math.max(left, Math.min(right, b.x + b.vx * dt));
    b.y += b.vy * dt;
    if (b.y >= GROUND && previousY <= GROUND + 1) {
      b.y = GROUND;
      b.state = "walk";
      b.timer = b.angry ? 1 : 1.4;
      // The stomp sends a shockwave both ways along the roof: jump it.
      shake(0.8);
      sfx.stomp();
      for (const dir of [-1, 1]) {
        game.foeShots.push({
          kind: "wave",
          x: b.x + dir * 20,
          y: GROUND - 3,
          vx: dir * 115,
          vy: 0,
          life: 2.6,
        });
        for (let i = 0; i < 8; i++)
          particle(
            b.x + dir * 18,
            GROUND,
            dir * Math.random() * 90,
            -Math.random() * 40,
            0.5,
            SMOKE,
            2,
            60,
          );
      }
    }
  }
  if (!b.angry && b.hp <= b.maxHp / 2) {
    b.angry = true;
    spawn("flyer", "L");
    spawn("flyer", "R");
    showBanner("ENRAGED", true);
  }
  if (game.status === "playing" && overlap(box(b), box(p))) hurtPlayer(b.x);
}

function damage(target, amount, shot) {
  target.hp -= amount;
  target.flash = 0.06;
  burst(shot.x, shot.y, ["#ffffff", COLORS.gold], 5, 70, 0);
  sfx.hit();
  if (target.hp > 0) {
    if (target !== game.boss) target.x += Math.sign(shot.vx) * 2;
    return;
  }
  if (target === game.boss) return defeatBoss();
  target.dead = true;
  const value = target.kind === "walker" ? 100 : 150;
  addScore(value, target.x, target.y - target.h);
  explode(target.x, target.y - target.h / 2);
  game.hitstop = Math.max(game.hitstop, 0.05);
  shake(0.3);
  sfx.explode();
  // Drops: gems for points, now and then a heart when a life is missing.
  if (game.lives < MAX_LIVES && Math.random() < 0.14)
    dropPickup("heart", target);
  else if (Math.random() < (target.kind === "flyer" ? 0.7 : 0.55))
    dropPickup("gem", target);
}

function dropPickup(kind, from) {
  game.pickups.push({
    kind,
    x: from.x,
    y: Math.min(from.y, GROUND - 2),
    vx: (Math.random() - 0.5) * 60,
    vy: -130,
    w: 7,
    h: 7,
    life: 9,
    drop: 0,
    spin: Math.random() * 6,
  });
}

function defeatBoss() {
  const b = game.boss;
  b.dead = true;
  game.status = "clearing";
  game.endTimer = 0;
  game.hitstop = 0.3;
  shake(1);
  addScore(2500, b.x, b.y - 44, "+2500", COLORS.gold);
  for (const e of game.enemies) explode(e.x, e.y - 6);
  game.enemies = [];
  game.foeShots = [];
  sfx.explode(true);
}

// ── rules, one fixed step ───────────────────────────────────────────────────
function update(dt) {
  game.trauma = Math.max(0, game.trauma - dt * 1.6);
  game.hurtFlash = Math.max(0, game.hurtFlash - dt);
  if (game.banner && (game.banner.t += dt) > 2) game.banner = null;
  if (game.status === "ready") {
    game.time += dt;
    game.camX = (game.time * 28) % 1200; // the title scene scrolls by itself
    game.player.x = game.camX + view.w * 0.3;
    game.player.vx = 92;
    game.player.anim += 92 * dt * 0.11;
    return updateEffects(dt);
  }
  if (game.status === "paused" || game.status === "loading") return;
  if (game.hitstop > 0) {
    game.hitstop -= dt;
    return;
  }
  game.time += dt;
  updateEffects(dt);
  if (game.status === "over" || game.status === "won") {
    game.endTimer += dt;
    return;
  }
  const p = game.player;

  if (game.status === "dying") {
    // The hero tumbles off the screen, then the run ends.
    game.endTimer += dt;
    p.vy += GRAVITY * dt;
    p.y += p.vy * dt;
    p.x += p.spin * 30 * dt;
    if (game.endTimer > 1.5) finishRun("over");
  } else if (game.status === "clearing") {
    // The Warden comes apart in a chain of explosions.
    game.endTimer += dt;
    const b = game.boss;
    if (
      Math.floor(game.endTimer * 9) !== Math.floor((game.endTimer - dt) * 9)
    ) {
      explode(
        b.x + (Math.random() - 0.5) * 40,
        b.y - Math.random() * 40,
        1 + Math.floor(Math.random() * 2),
      );
      shake(0.25);
      sfx.explode(Math.random() < 0.3);
    }
    updatePlayer(dt);
    if (game.endTimer > 2.4) {
      explode(b.x, b.y - 20, 3);
      addScore(
        game.lives * 500,
        p.x,
        p.y - 26,
        `LIVES +${game.lives * 500}`,
        COLORS.teal,
      );
      game.boss = null;
      finishRun("won");
    }
  } else {
    updatePlayer(dt);
    updateWaves(dt);
  }

  // Camera: follow ahead of the hero, never scroll back, stop at a wave lock.
  const bound = game.waveActive ? WAVES[game.wave].lock : LEVEL_W;
  const target = p.x - view.w * 0.4 + p.dir * 14;
  game.camX += (target - game.camX) * Math.min(1, dt * 5);
  game.camX = Math.max(
    game.camMin,
    Math.min(game.camX, Math.max(game.camMin, bound - view.w)),
  );
  game.camMin = game.camX;
  game.goTimer = Math.max(0, game.goTimer - dt);

  for (const e of game.enemies) updateEnemy(e, dt);
  if (game.boss && !game.boss.dead) updateBoss(game.boss, dt);

  // Player shots against enemies and the Warden.
  for (const shot of game.shots) {
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;
    shot.life -= dt;
    if (shot.x < game.camX - 10 || shot.x > game.camX + view.w + 10)
      shot.life = 0;
    if (shot.life <= 0) continue;
    const point = { x: shot.x - 2, y: shot.y - 1, w: 4, h: 2 };
    const target =
      game.enemies.find((e) => !e.dead && overlap(point, box(e))) ||
      (game.boss &&
      !game.boss.dead &&
      game.boss.state !== "enter" &&
      overlap(point, box(game.boss))
        ? game.boss
        : null);
    if (target) {
      shot.life = 0;
      damage(target, 1, shot);
    }
  }
  game.shots = game.shots.filter((s) => s.life > 0);
  game.enemies = game.enemies.filter(
    (e) => !e.dead && e.x > game.camX - 60 && e.x < game.camX + view.w + 60,
  );

  // Enemy shots against the hero.
  for (const shot of game.foeShots) {
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;
    shot.life -= dt;
    const hit =
      shot.kind === "wave"
        ? { x: shot.x - 4, y: shot.y - 4, w: 8, h: 7 }
        : { x: shot.x - 2, y: shot.y - 2, w: 4, h: 4 };
    if (game.status === "playing" && overlap(hit, box(p))) {
      shot.life = 0;
      hurtPlayer(shot.x - shot.vx);
    }
  }
  game.foeShots = game.foeShots.filter((s) => s.life > 0 && s.y < GROUND + 4);

  // Pickups bounce, settle and blink out.
  for (const item of game.pickups) {
    const previousY = item.y;
    item.vy = Math.min(item.vy + GRAVITY * dt, 300);
    item.x += item.vx * dt;
    item.y += item.vy * dt;
    const floor = landOn(item, previousY);
    if (floor !== null) {
      item.y = floor;
      item.vy = item.vy > 60 ? -item.vy * 0.4 : 0;
      item.vx *= 0.7;
    }
    item.life -= dt;
    item.spin += dt * 5;
    if (
      game.status !== "dying" &&
      overlap({ x: item.x - 5, y: item.y - 9, w: 10, h: 10 }, box(p))
    ) {
      item.life = 0;
      if (item.kind === "heart" && game.lives < MAX_LIVES) {
        game.lives += 1;
        game.popups.push({
          x: item.x,
          y: item.y - 10,
          text: "1UP",
          color: COLORS.rose,
          life: 0.9,
        });
        sfx.heart();
      } else {
        addScore(50, item.x, item.y - 10);
        sfx.pickup();
      }
      burst(item.x, item.y - 4, ["#ffffff", COLORS.gold], 8, 60, 0);
    }
  }
  game.pickups = game.pickups.filter((item) => item.life > 0);
}

function updateEffects(dt) {
  for (const part of game.particles) {
    part.vy += part.gravity * dt;
    part.x += part.vx * dt;
    part.y += part.vy * dt;
    part.vx *= 1 - dt * 2;
    part.life -= dt;
  }
  game.particles = game.particles.filter((part) => part.life > 0);
  for (const ring of game.rings) {
    ring.life -= dt;
    ring.r += (ring.max - ring.r) * Math.min(1, dt * 18);
  }
  game.rings = game.rings.filter((ring) => ring.life > 0);
  for (const pop of game.popups) {
    pop.life -= dt;
    pop.y -= dt * 22;
  }
  game.popups = game.popups.filter((pop) => pop.life > 0);
  if (game.boss) {
    game.bossShown += (game.boss.hp - game.bossShown) * Math.min(1, dt * 4);
  }
}

// ── drawing the world into the pixel buffer ─────────────────────────────────
/** Draw a sprite whose column `pivot` sits at world x; flipped sprites mirror around it. */
function drawSprite(g, art, x, top, pivot, flip, flash = false) {
  const image = flash ? art.flash : art.img;
  if (!flip) return g.drawImage(image, Math.round(x - pivot), Math.round(top));
  g.save();
  g.translate(Math.round(x + pivot + 1), Math.round(top));
  g.scale(-1, 1);
  g.drawImage(image, 0, 0);
  g.restore();
}

function heroFrame(p) {
  let legs = "idle";
  if (!p.onGround) legs = p.vy < 0 ? "jump" : "fall";
  else if (Math.abs(p.vx) > 14) legs = `run${Math.floor(p.anim) % 4}`;
  return ART.hero[legs][p.recoil > 0 ? "recoil" : "aim"];
}

function drawWorld() {
  const g = bctx;
  g.imageSmoothingEnabled = false;
  const amount = game.trauma * game.trauma * 5;
  const cam = Math.round(game.camX + (Math.random() * 2 - 1) * amount);
  const top = view.top + Math.round((Math.random() * 2 - 1) * amount);
  const horizon = GROUND - top;
  const t = game.time;

  // Backdrop layers, slowest first.
  g.drawImage(sky, 0, 0);
  const layer = (image, factor, bottom) => {
    const width = image.width;
    for (let x = -Math.floor((cam * factor) % width); x < view.w; x += width)
      g.drawImage(image, x, Math.round(bottom - image.height));
  };
  g.drawImage(
    ART.sun,
    Math.round(view.w * 0.66 - ART.sun.width / 2 - cam * 0.02),
    horizon - 86,
  );
  layer(ART.clouds, 0.05, horizon - 58);
  layer(ART.mountains, 0.1, horizon - 12);
  g.fillStyle = "rgba(255, 120, 110, 0.10)";
  g.fillRect(0, horizon - 40, view.w, 40);
  layer(ART.skylineFar, 0.25, horizon);
  layer(ART.skylineNear, 0.5, horizon);

  g.save();
  g.translate(-cam, -top);

  // Rooftop props, with a blinking light on top of each.
  for (const prop of PROPS) {
    if (prop.x + prop.art.width < cam || prop.x > cam + view.w) continue;
    g.drawImage(prop.art, prop.x, GROUND - prop.art.height + 1);
    if (Math.floor(t * 1.5 + prop.x) % 3 === 0) {
      g.fillStyle = COLORS.rose;
      g.fillRect(
        prop.x + Math.floor(prop.art.width / 2),
        GROUND - prop.art.height,
        1,
        1,
      );
    }
  }

  // Girders on posts, then the roof itself.
  for (const plat of PLATFORMS) {
    if (plat.x + plat.w < cam || plat.x > cam + view.w) continue;
    for (const px of [plat.x + 5, plat.x + plat.w - 7]) {
      g.fillStyle = "#2a1f3d";
      g.fillRect(px, plat.y + 6, 2, GROUND - plat.y - 6);
      g.fillStyle = "#4b3a6a";
      g.fillRect(px, plat.y + 6, 1, GROUND - plat.y - 6);
    }
    for (let x = plat.x; x < plat.x + plat.w; x += 16)
      g.drawImage(ART.girder, x, plat.y);
  }
  for (let x = Math.floor(cam / 16) * 16; x < cam + view.w; x += 16)
    g.drawImage(ART.ground, x, GROUND);
  g.fillStyle = "#1d1430";
  g.fillRect(cam, GROUND + 16, view.w, WORLD_H + 40);

  // Pickups spin by squashing their width; they blink before vanishing.
  for (const item of game.pickups) {
    if (item.life < 2 && Math.floor(item.life * 10) % 2) continue;
    const art = item.kind === "heart" ? ART.heart : ART.gem;
    // Gems spin; hearts just bob.
    const width =
      item.kind === "heart"
        ? art.w
        : Math.max(1, Math.round(art.w * Math.abs(Math.cos(item.spin))));
    const bobY = item.vy === 0 ? Math.round(Math.sin(t * 4 + item.x) * 1.5) : 0;
    g.drawImage(
      art.img,
      Math.round(item.x - width / 2),
      Math.round(item.y - art.h - 1 + bobY),
      width,
      art.h,
    );
  }

  // Enemies.
  for (const e of game.enemies) {
    if (e.kind === "flyer") {
      const art = ART.flyer[Math.floor(e.anim) % 2];
      drawSprite(g, art, e.x, e.y - 9, 10, e.dir > 0, e.flash > 0);
      if (e.state === "dive") {
        g.fillStyle = "rgba(255, 79, 138, 0.5)";
        g.fillRect(
          Math.round(e.x - e.vx * 0.04) - 1,
          Math.round(e.y - e.vy * 0.04) - 1,
          2,
          2,
        );
      }
    } else {
      const art = ART[e.kind][e.state === "aim" ? 0 : Math.floor(e.anim) % 2];
      drawSprite(g, art, e.x, e.y - 15, 9, e.dir > 0, e.flash > 0);
      if (e.state === "aim" && Math.floor(t * 16) % 2) {
        g.fillStyle = "#ffffff";
        g.fillRect(Math.round(e.x + e.dir * 10), Math.round(e.y - 8), 2, 2);
      }
    }
  }

  // The Warden.
  const b = game.boss;
  if (b) {
    const pose =
      b.state === "crouch" || b.state === "aim"
        ? 2
        : b.state === "air"
          ? 1
          : Math.floor(b.anim) % 2;
    // Under steady fire a full white flash would hide the Warden, so its
    // hit flash is a quick half-strength overlay instead.
    drawSprite(
      g,
      ART.warden[pose],
      b.x,
      b.y - 45,
      29,
      b.dir > 0,
      b.dead && Math.floor(t * 20) % 2 === 0,
    );
    if (b.flash > 0.03 && !b.dead) {
      g.globalAlpha = 0.6;
      drawSprite(g, ART.warden[pose], b.x, b.y - 45, 29, b.dir > 0, true);
      g.globalAlpha = 1;
    }
    if (b.state === "aim" && !b.dead) {
      const glow = 2 + Math.floor((0.6 - b.timer) * 8);
      g.fillStyle = Math.floor(t * 20) % 2 ? COLORS.rose : "#ffffff";
      g.fillRect(
        Math.round(b.x + b.dir * 28) - glow / 2,
        Math.round(b.y - 20) - glow / 2,
        glow,
        glow,
      );
    }
  }

  // The hero, blinking white while invulnerable.
  const p = game.player;
  if (game.status !== "over") {
    const blink = p.invulnerable > 0 && Math.floor(t * 18) % 2 === 0;
    drawSprite(
      g,
      heroFrame(p),
      p.x,
      p.y - 18,
      8,
      p.dir < 0,
      blink || game.status === "dying",
    );
    if (p.muzzle > 0) {
      const mx = Math.round(p.x + p.dir * 10);
      const my = Math.round(p.y - 11);
      g.fillStyle = "rgba(255, 241, 168, 0.45)";
      g.fillRect(mx - 3 + p.dir, my - 3, 6, 7);
      g.fillStyle = "#ffffff";
      g.fillRect(mx - 1 + p.dir, my - 1, 4, 3);
      g.fillRect(mx + p.dir * 3, my, 2, 1);
    }
  }

  // Shots: a bright core with a short trail.
  for (const s of game.shots) {
    const x = Math.round(s.x);
    const y = Math.round(s.y);
    g.fillStyle = COLORS.ember;
    g.fillRect(s.vx > 0 ? x - 6 : x + 2, y, 4, 1);
    g.fillStyle = COLORS.gold;
    g.fillRect(x - 2, y - 1, 4, 2);
    g.fillStyle = "#ffffff";
    g.fillRect(x - 1, y - 1, 2, 1);
  }
  for (const s of game.foeShots) {
    const x = Math.round(s.x);
    const y = Math.round(s.y);
    if (s.kind === "wave") {
      // A crest of pixel columns, tallest at the leading edge.
      const lead = Math.sign(s.vx);
      const flicker = Math.floor(t * 24) % 2;
      for (let i = 0; i < 9; i++) {
        const h = [7, 6, 5, 4, 3, 3, 2, 2, 1][i] + (i < 3 ? flicker : 0);
        const cx = x + lead * (4 - i);
        g.fillStyle =
          i < 2 ? "#ffd0e0" : i < 5 ? COLORS.rose : "rgba(255, 79, 138, 0.45)";
        g.fillRect(cx, y + 3 - h, 1, h);
      }
    } else {
      g.fillStyle = "rgba(255, 79, 138, 0.35)";
      g.fillRect(x - 3, y - 3, 6, 6);
      g.fillStyle = COLORS.rose;
      g.fillRect(x - 2, y - 2, 4, 4);
      g.fillStyle = "#ffe0ec";
      g.fillRect(x - 1, y - 1, 2, 2);
    }
  }

  // Particles change colour as they age; explosion rings expand and fade.
  for (const part of game.particles) {
    const age = 1 - part.life / part.max;
    g.fillStyle =
      part.colors[
        Math.min(part.colors.length - 1, Math.floor(age * part.colors.length))
      ];
    g.fillRect(Math.round(part.x), Math.round(part.y), part.size, part.size);
  }
  for (const ring of game.rings) {
    g.globalAlpha = ring.life / ring.total;
    g.strokeStyle = "#fff1a8";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(Math.round(ring.x), Math.round(ring.y), ring.r, 0, Math.PI * 2);
    g.stroke();
  }
  g.globalAlpha = 1;
  g.restore();
}

// ── drawing the HUD, overlays and pads at full resolution ───────────────────
function text(
  value,
  x,
  y,
  size,
  color,
  { font = HUD_FONT, weight = 800, align = "center", shadow = true } = {},
) {
  ctx.font = `${weight} ${size}px "${font}", monospace`;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  if (shadow) {
    ctx.fillStyle = COLORS.ink;
    ctx.fillText(value, x, y + Math.max(2, size / 10));
  }
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}

/** Largest font size (up to `size`) at which `value` fits in `width`. */
function fit(value, width, size, font = HUD_FONT, weight = 800) {
  ctx.font = `${weight} ${size}px "${font}", monospace`;
  const measured = ctx.measureText(value).width;
  return measured > width ? Math.floor((size * width) / measured) : size;
}

function triangle(x, y, size, direction, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (direction === "up") {
    ctx.moveTo(x, y - size);
    ctx.lineTo(x + size, y + size * 0.7);
    ctx.lineTo(x - size, y + size * 0.7);
  } else {
    const d = direction === "left" ? -1 : 1;
    ctx.moveTo(x + d * size, y);
    ctx.lineTo(x - d * size * 0.7, y - size);
    ctx.lineTo(x - d * size * 0.7, y + size);
  }
  ctx.closePath();
  ctx.fill();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

const viewRect = () => ({
  x: Math.max(0, view.x),
  y: view.y,
  w: Math.min(view.cssW, view.w * view.scale),
  h: view.h * view.scale,
});

function drawHud() {
  const r = viewRect();
  const pad = Math.round(Math.max(12, r.w * 0.015));
  const big = Math.round(Math.max(20, Math.min(30, r.w / 22)));
  const small = Math.round(big * 0.55);
  text(
    String(game.score).padStart(6, "0"),
    r.x + pad,
    r.y + pad + big,
    big,
    "#ffffff",
    { align: "left" },
  );
  text(
    `BEST ${String(Math.max(game.best, game.score)).padStart(6, "0")}`,
    r.x + pad,
    r.y + pad + big + small + 6,
    small,
    COLORS.lilac,
    { align: "left", weight: 700 },
  );

  // Lives: pixel hearts scaled up with smoothing off.
  const k = Math.max(2, Math.round(big / 7));
  const heartW = ART.heart.w * k;
  ctx.imageSmoothingEnabled = false;
  for (let i = 0; i < MAX_LIVES; i++) {
    const art = i < game.lives ? ART.heart : ART.heartEmpty;
    const beat =
      i === game.lives - 1 && game.lives === 1
        ? 1 + Math.max(0, Math.sin(game.time * 8)) * 0.15
        : 1;
    const w = heartW * beat;
    const x =
      r.x + r.w - pad - (MAX_LIVES - i) * (heartW + 4) + (heartW - w) / 2;
    ctx.drawImage(
      art.img,
      x,
      r.y + pad + (heartW - w) / 2,
      w,
      ART.heart.h * k * beat,
    );
  }

  // Wave indicator, top centre.
  if (game.wave >= 0) {
    const label = WAVES[game.wave].boss ? "BOSS" : `WAVE ${game.wave + 1}/3`;
    const size = Math.round(small * 1.05);
    ctx.font = `800 ${size}px "${HUD_FONT}", monospace`;
    const w = ctx.measureText(label).width + size * 1.4;
    const cx = r.x + r.w / 2;
    ctx.fillStyle = "rgba(18, 10, 28, 0.72)";
    roundRect(cx - w / 2, r.y + pad, w, size * 1.8, size * 0.9);
    ctx.fill();
    text(
      label,
      cx,
      r.y + pad + size * 1.3,
      size,
      WAVES[game.wave].boss ? COLORS.rose : COLORS.teal,
      { shadow: false },
    );
  }

  // Boss health bar, eased so damage reads as a chunk falling away.
  const b = game.boss;
  if (b && b.state !== "enter") {
    // At the bottom edge, clear of the score and the touch pads.
    const w = Math.min(r.w * 0.5, 420);
    const h = Math.max(8, Math.round(big * 0.4));
    const x = r.x + (r.w - w) / 2;
    const y = r.y + r.h - pad - h - 4;
    text("WARDEN", x, y - 6, small, COLORS.rose, { align: "left" });
    ctx.fillStyle = COLORS.ink;
    ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
    ctx.fillStyle = "#3a2a55";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, (w * Math.max(0, game.bossShown)) / b.maxHp, h);
    ctx.fillStyle = b.angry ? COLORS.rose : COLORS.ember;
    ctx.fillRect(x, y, (w * Math.max(0, b.hp)) / b.maxHp, h);
  }

  // "GO" with a pulsing arrow once a wave is clear.
  if (
    game.goTimer > 0 &&
    !game.waveActive &&
    game.status === "playing" &&
    Math.floor(game.time * 3) % 2 === 0
  ) {
    const x = r.x + r.w - pad - big * 1.2;
    const y = r.y + r.h * 0.42;
    text("GO", x - big * 0.9, y + big * 0.35, big, COLORS.gold, {
      align: "right",
      font: TITLE_FONT,
      weight: 400,
    });
    triangle(x, y, big * 0.6, "right", COLORS.gold);
  }

  // Score popups follow the world position they came from.
  for (const pop of game.popups) {
    ctx.globalAlpha = Math.min(1, pop.life * 3);
    const x = view.x + (pop.x - game.camX) * view.scale;
    const y = view.y + (pop.y - view.top) * view.scale;
    text(pop.text, x, y, Math.max(14, Math.round(view.scale * 4)), pop.color, {
      weight: 800,
    });
  }
  ctx.globalAlpha = 1;

  // Wave banner: slides in with an overshoot, holds, then slides out.
  if (game.banner) {
    const { text: label, warning, t } = game.banner;
    const ease = (k) => 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;
    const enter = Math.min(1, t / 0.35);
    const leave = Math.max(0, (t - 1.6) / 0.4);
    const offset = (1 - ease(enter)) * -r.w + leave * leave * r.w;
    const cy = r.y + r.h * 0.34;
    const size = fit(
      label,
      r.w * 0.8,
      Math.round(Math.min(r.h / 6, r.w / 8)),
      TITLE_FONT,
      400,
    );
    if (warning) {
      const band = size * 1.15;
      ctx.fillStyle = "rgba(18, 10, 28, 0.75)";
      ctx.fillRect(r.x, cy - band * 0.72, r.w, band);
      ctx.fillStyle = COLORS.rose;
      for (
        let x = -band + ((t * 120) % (band * 0.8));
        x < r.w;
        x += band * 0.8
      ) {
        for (const edge of [cy - band * 0.72, cy + band * 0.28 - 5]) {
          ctx.beginPath();
          ctx.moveTo(r.x + x, edge + 5);
          ctx.lineTo(r.x + x + band * 0.3, edge);
          ctx.lineTo(r.x + x + band * 0.5, edge);
          ctx.lineTo(r.x + x + band * 0.2, edge + 5);
          ctx.fill();
        }
      }
    }
    if (!warning || Math.floor(t * 6) % 2 === 0 || t > 1.2)
      text(
        label,
        r.x + r.w / 2 + offset,
        cy,
        size,
        warning ? COLORS.rose : label === "CLEAR" ? COLORS.teal : COLORS.gold,
        { font: TITLE_FONT, weight: 400 },
      );
  }
}

function drawPads() {
  for (const pad of pads) {
    const pressed = [...touches.values()].includes(pad.id);
    ctx.globalAlpha = pressed ? 0.95 : 0.7;
    ctx.fillStyle = pressed
      ? "rgba(69, 240, 208, 0.25)"
      : "rgba(18, 10, 28, 0.55)";
    ctx.beginPath();
    ctx.arc(pad.x, pad.y, pad.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = pressed ? COLORS.teal : "rgba(184, 162, 230, 0.7)";
    ctx.stroke();
    const s = pad.r * 0.38;
    if (pad.id === "left" || pad.id === "right")
      triangle(pad.x, pad.y, s, pad.id, "#ffffff");
    else if (pad.id === "jump")
      triangle(pad.x, pad.y + s * 0.1, s, "up", COLORS.teal);
    else {
      // Fire: a burst of four rays around a dot.
      ctx.fillStyle = COLORS.gold;
      ctx.beginPath();
      ctx.arc(pad.x, pad.y, s * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = Math.max(3, s * 0.22);
      ctx.strokeStyle = COLORS.gold;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const inner = i % 2 ? s * 0.75 : s * 0.7;
        const outer = i % 2 ? s * 0.95 : s * 1.25;
        ctx.moveTo(pad.x + Math.cos(a) * inner, pad.y + Math.sin(a) * inner);
        ctx.lineTo(pad.x + Math.cos(a) * outer, pad.y + Math.sin(a) * outer);
      }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

/** A keyboard key cap: a label, or an arrow drawn as a shape. */
function keyCap(label, x, y, size) {
  ctx.font = `800 ${size}px "${HUD_FONT}", monospace`;
  const w = Math.max(
    size * 1.6,
    (label.length > 1 && !label.startsWith("arrow")
      ? ctx.measureText(label).width
      : 0) + size,
  );
  const h = size * 1.6;
  ctx.fillStyle = "#120a1c";
  roundRect(x, y - h / 2 + 3, w, h, 6);
  ctx.fill();
  ctx.fillStyle = "#3a2a55";
  roundRect(x, y - h / 2, w, h, 6);
  ctx.fill();
  ctx.strokeStyle = "#6b4f86";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (label.startsWith("arrow"))
    triangle(x + w / 2, y, size * 0.36, label.slice(5), "#ffffff");
  else
    text(label, x + w / 2, y + size * 0.36, size, "#ffffff", { shadow: false });
  return w;
}

function controlRow(name, keys, cx, y, size) {
  text(name, cx - size * 0.8, y + size * 0.36, size, COLORS.lilac, {
    align: "right",
    shadow: false,
  });
  let x = cx;
  for (const key of keys) x += keyCap(key, x, y, size) + size * 0.4;
}

function drawOverlay() {
  const r = viewRect();
  const status = game.status;
  if (!["ready", "paused", "over", "won"].includes(status)) return;
  const shade = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
  shade.addColorStop(0, "rgba(13, 8, 24, 0.82)");
  shade.addColorStop(0.6, "rgba(13, 8, 24, 0.55)");
  shade.addColorStop(1, "rgba(13, 8, 24, 0.8)");
  ctx.fillStyle = shade;
  ctx.fillRect(r.x, r.y, r.w, r.h);

  const u = Math.max(14, Math.min(24, r.w / 28, r.h / 16));
  const cx = r.x + r.w / 2;
  const title = (label, color, y) => {
    const size = fit(label, r.w * 0.86, Math.round(u * 3.2), TITLE_FONT, 400);
    // Chunky retro title: a dark drop, a coloured drop, then the face.
    text(label, cx, y + size * 0.12, size, COLORS.ink, {
      font: TITLE_FONT,
      weight: 400,
      shadow: false,
    });
    text(
      label,
      cx,
      y + size * 0.06,
      size,
      color === COLORS.gold ? "#e0475a" : "#5a1f4a",
      { font: TITLE_FONT, weight: 400, shadow: false },
    );
    text(label, cx, y, size, color, {
      font: TITLE_FONT,
      weight: 400,
      shadow: false,
    });
  };
  // Prompts pulse rather than blink, so they never disappear entirely.
  const pulse = (draw) => {
    ctx.globalAlpha = 0.55 + 0.45 * Math.sin(performance.now() / 260) ** 2;
    draw();
    ctx.globalAlpha = 1;
  };
  const tapWord = touchUi ? "Tap" : "Press Enter";

  if (status === "ready") {
    title("DUSK RAIDER", COLORS.gold, r.y + r.h * 0.27);
    text(
      "Clear 3 waves. Topple the Warden.",
      cx,
      r.y + r.h * 0.27 + u * 1.7,
      fit("Clear 3 waves. Topple the Warden.", r.w * 0.9, Math.round(u * 0.85)),
      "#ffffff",
      { weight: 700 },
    );
    const size = Math.round(u * 0.8);
    const y = r.y + r.h * 0.52;
    // A dark card keeps the controls readable over the busy skyline.
    const card = (w, h) => {
      ctx.fillStyle = "rgba(13, 8, 24, 0.7)";
      roundRect(cx - w / 2, y - u * 1.2, w, h, 12);
      ctx.fill();
      ctx.strokeStyle = "rgba(184, 162, 230, 0.25)";
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    if (touchUi) {
      card(Math.min(r.w - 24, size * 19), u * 3.6);
      text("Left pads: run", cx, y, size, "#ffffff", { weight: 700 });
      text("Right pads: jump and fire", cx, y + u * 1.4, size, "#ffffff", {
        weight: 700,
      });
    } else {
      card(size * 17, u * 6.2);
      const col = cx - size * 1.5;
      controlRow("MOVE", ["A", "D", "arrowleft", "arrowright"], col, y, size);
      controlRow("JUMP", ["SPACE", "Z"], col, y + u * 1.9, size);
      controlRow("FIRE", ["X", "J"], col, y + u * 3.8, size);
    }
    pulse(() =>
      text(
        `${tapWord} to start`,
        cx,
        r.y + r.h * (touchUi ? 0.78 : 0.9),
        Math.round(u * 0.95),
        COLORS.teal,
      ),
    );
  } else if (status === "paused") {
    title("PAUSED", COLORS.teal, r.y + r.h * 0.42);
    text(
      `${touchUi ? "Tap" : "Press P"} to resume`,
      cx,
      r.y + r.h * 0.42 + u * 2,
      Math.round(u * 0.9),
      "#ffffff",
    );
  } else {
    const won = status === "won";
    title(
      won ? "WARDEN DOWN" : "MISSION FAILED",
      won ? COLORS.gold : COLORS.rose,
      r.y + r.h * 0.33,
    );
    text(
      won
        ? "The rooftops are quiet again."
        : "The rooftops belong to the machines.",
      cx,
      r.y + r.h * 0.33 + u * 1.7,
      fit(
        "The rooftops belong to the machines.",
        r.w * 0.9,
        Math.round(u * 0.8),
      ),
      "#ffffff",
      { weight: 700 },
    );
    text(
      `SCORE ${String(game.score).padStart(6, "0")}`,
      cx,
      r.y + r.h * 0.33 + u * 3.6,
      Math.round(u * 1.2),
      "#ffffff",
    );
    const bestLine = game.newBest
      ? "NEW BEST!"
      : `BEST ${String(game.best).padStart(6, "0")}`;
    const best = () =>
      text(
        bestLine,
        cx,
        r.y + r.h * 0.33 + u * 5,
        Math.round(u * 0.9),
        game.newBest ? COLORS.gold : COLORS.lilac,
      );
    if (game.newBest) pulse(best);
    else best();
    if (game.endTimer > END_DELAY)
      pulse(() =>
        text(
          `${tapWord} to play again`,
          cx,
          r.y + r.h * 0.86,
          Math.round(u * 0.95),
          COLORS.teal,
        ),
      );
  }
}

function draw() {
  const W = view.cssW;
  const H = view.cssH;
  drawWorld();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = COLORS.night;
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(
    buffer,
    view.x,
    view.y,
    view.w * view.scale,
    view.h * view.scale,
  );

  // Upright phones: a console-style panel under the playfield holds the pads.
  if (view.portrait) {
    const top = view.y + view.h * view.scale;
    const panel = ctx.createLinearGradient(0, top, 0, H);
    panel.addColorStop(0, "#1d1430");
    panel.addColorStop(1, COLORS.night);
    ctx.fillStyle = panel;
    ctx.fillRect(0, top, W, H - top);
    ctx.fillStyle = "#f0a070";
    ctx.fillRect(0, top, W, 2);
  }

  // A red vignette when the hero is hit.
  if (game.hurtFlash > 0) {
    const r = viewRect();
    const glow = ctx.createRadialGradient(
      r.x + r.w / 2,
      r.y + r.h / 2,
      r.h * 0.3,
      r.x + r.w / 2,
      r.y + r.h / 2,
      r.w * 0.7,
    );
    glow.addColorStop(0, "rgba(255, 40, 90, 0)");
    glow.addColorStop(1, `rgba(255, 40, 90, ${game.hurtFlash})`);
    ctx.fillStyle = glow;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }

  if (game.status !== "ready") drawHud();
  drawOverlay();
  if (touchUi) drawPads();
}

// ── loop: fixed steps for the rules, one draw per frame ─────────────────────
game.status = "ready"; // every sprite is painted; the title screen can show
let last = performance.now();
let accumulator = 0;
function frame(now) {
  accumulator += Math.min((now - last) / 1000, 0.1);
  last = now;
  while (accumulator >= STEP) {
    update(STEP);
    accumulator -= STEP;
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
