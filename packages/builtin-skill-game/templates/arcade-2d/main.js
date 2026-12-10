// Starfall: catch stars, dodge rocks. A 2D canvas arcade starter.
//
// Structure to keep when you change the game:
//  - fixed-timestep update, rendering as fast as the screen allows
//  - one input layer (keyboard and pointer drag) feeding the same state
//  - pause on blur, audio created on the first gesture, high score in storage
//  - window.sourceweftGame exposes { status, score } for the playtest

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const FONT = getComputedStyle(document.documentElement)
  .getPropertyValue("--game-font")
  .trim()
  .replace(/^"|"$/g, "");

const STEP = 1 / 60;
const WORLD = { width: 0, height: 0 };
const storage = window.sourceweft?.storage;

// ── state ───────────────────────────────────────────────────────────────────
const game = {
  status: "ready", // ready | playing | paused | over
  score: 0,
  best: 0,
  lives: 3,
  time: 0,
  shake: 0,
  player: { x: 0, y: 0, vx: 0, width: 54 },
  things: [],
  sparks: [],
  spawnTimer: 0,
};
window.sourceweftGame = {
  get status() {
    return game.status === "paused" ? "playing" : game.status;
  },
  get score() {
    return Math.floor(game.score);
  },
};

const stars = Array.from({ length: 70 }, () => ({
  x: Math.random(),
  y: Math.random(),
  depth: 0.2 + Math.random() * 0.8,
}));

// ── layout ──────────────────────────────────────────────────────────────────
function resize() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  WORLD.width = canvas.clientWidth;
  WORLD.height = canvas.clientHeight;
  canvas.width = Math.round(WORLD.width * ratio);
  canvas.height = Math.round(WORLD.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  game.player.y = WORLD.height - Math.max(70, WORLD.height * 0.12);
  game.player.x = Math.min(
    Math.max(game.player.x || WORLD.width / 2, 30),
    WORLD.width - 30,
  );
}
window.addEventListener("resize", resize);
resize();

// ── input ───────────────────────────────────────────────────────────────────
const keys = new Set();
let dragX = null;
window.addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", " ", "Enter"].includes(event.key))
    event.preventDefault();
  keys.add(event.key.toLowerCase());
  if (event.key === " " || event.key === "Enter") press();
  if (event.key === "Escape" || event.key.toLowerCase() === "p") togglePause();
});
window.addEventListener("keyup", (event) =>
  keys.delete(event.key.toLowerCase()),
);
canvas.addEventListener("pointerdown", (event) => {
  dragX = event.clientX;
  press();
});
canvas.addEventListener("pointermove", (event) => {
  if (event.buttons || event.pointerType === "touch") dragX = event.clientX;
});
canvas.addEventListener("pointerup", () => (dragX = null));
canvas.addEventListener("pointercancel", () => (dragX = null));
window.addEventListener("blur", () => {
  if (game.status === "playing") game.status = "paused";
});

function press() {
  unlockAudio();
  if (game.status === "ready" || game.status === "over") startRun();
  else if (game.status === "paused") game.status = "playing";
}
function togglePause() {
  if (game.status === "playing") game.status = "paused";
  else if (game.status === "paused") game.status = "playing";
}

// ── audio (created on the first gesture, as browsers require) ───────────────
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

// ── rules ───────────────────────────────────────────────────────────────────
function startRun() {
  Object.assign(game, {
    status: "playing",
    score: 0,
    lives: 3,
    time: 0,
    shake: 0,
    things: [],
    sparks: [],
    spawnTimer: 0.6,
  });
}

function burst(x, y, color, count = 12) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 60 + Math.random() * 220;
    game.sparks.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0.5 + Math.random() * 0.3,
      color,
    });
  }
}

function spawn() {
  const hunter = Math.random() < 0.55;
  const star = !hunter && Math.random() < 0.55;
  const x = hunter
    ? Math.min(
        Math.max(game.player.x + (Math.random() - 0.5) * 90, 24),
        WORLD.width - 24,
      )
    : 24 + Math.random() * (WORLD.width - 48);
  game.things.push({
    kind: star ? "star" : "rock",
    x,
    y: -30,
    speed: 150 + Math.min(game.time * 6, 220) + Math.random() * 60,
    spin: Math.random() * 6,
    size: star ? 15 : 20 + Math.random() * 10,
  });
}

function update(dt) {
  if (game.status !== "playing") return;
  game.time += dt;
  game.score += dt * 5;

  const player = game.player;
  const axis =
    (keys.has("arrowright") || keys.has("d") ? 1 : 0) -
    (keys.has("arrowleft") || keys.has("a") ? 1 : 0);
  if (dragX !== null) {
    const target = dragX - canvas.getBoundingClientRect().left;
    player.vx = Math.max(-900, Math.min(900, (target - player.x) * 14));
  } else {
    player.vx += (axis * 520 - player.vx) * Math.min(1, dt * 12);
  }
  player.x = Math.min(
    Math.max(player.x + player.vx * dt, 28),
    WORLD.width - 28,
  );

  game.spawnTimer -= dt;
  if (game.spawnTimer <= 0) {
    spawn();
    game.spawnTimer = Math.max(0.28, 0.85 - game.time * 0.012);
  }

  for (const thing of game.things) {
    thing.y += thing.speed * dt;
    thing.spin += dt * 3;
    const near =
      Math.abs(thing.x - player.x) < player.width / 2 + thing.size * 0.6 &&
      Math.abs(thing.y - player.y) < 30 + thing.size * 0.6;
    if (!near) continue;
    thing.hit = true;
    if (thing.kind === "star") {
      game.score += 10;
      burst(thing.x, thing.y, "#ffd166");
      beep(880 + Math.random() * 200, 0.09, "triangle");
    } else {
      game.lives -= 1;
      game.shake = 0.35;
      burst(thing.x, thing.y, "#ef476f", 22);
      beep(110, 0.25, "sawtooth", 0.08);
      if (game.lives <= 0) {
        game.status = "over";
        game.best = Math.max(game.best, Math.floor(game.score));
        saveBest();
      }
    }
  }
  game.things = game.things.filter(
    (thing) => !thing.hit && thing.y < WORLD.height + 40,
  );
}

function updateEffects(dt) {
  game.shake = Math.max(0, game.shake - dt);
  for (const spark of game.sparks) {
    spark.x += spark.vx * dt;
    spark.y += spark.vy * dt;
    spark.vy += 300 * dt;
    spark.life -= dt;
  }
  game.sparks = game.sparks.filter((spark) => spark.life > 0);
  for (const star of stars) {
    star.y += dt * 0.02 * star.depth * (game.status === "playing" ? 3 : 1);
    if (star.y > 1) star.y -= 1;
  }
}

// ── drawing ─────────────────────────────────────────────────────────────────
function text(
  value,
  x,
  y,
  size,
  color = "#fff",
  weight = 700,
  align = "center",
) {
  ctx.font = `${weight} ${size}px "${FONT}", sans-serif`;
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}

function drawShip(x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#06d6a0";
  ctx.beginPath();
  ctx.moveTo(0, -30);
  ctx.lineTo(28, 22);
  ctx.lineTo(0, 10);
  ctx.lineTo(-28, 22);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#118ab2";
  ctx.beginPath();
  ctx.arc(0, -4, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// Hearts are drawn as shapes: a glyph the embedded font lacks would not render.
function drawLives(right, y) {
  ctx.fillStyle = "#ef476f";
  for (let i = 0; i < game.lives; i++) {
    const x = right - 12 - i * 30;
    ctx.beginPath();
    ctx.moveTo(x, y + 8);
    ctx.bezierCurveTo(x - 18, y - 4, x - 8, y - 14, x, y - 5);
    ctx.bezierCurveTo(x + 8, y - 14, x + 18, y - 4, x, y + 8);
    ctx.fill();
  }
}

function draw() {
  const { width, height } = WORLD;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#0b1026");
  gradient.addColorStop(1, "#1d2a5c");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  if (game.shake > 0)
    ctx.translate(
      (Math.random() - 0.5) * 14 * game.shake,
      (Math.random() - 0.5) * 14 * game.shake,
    );

  for (const star of stars) {
    ctx.globalAlpha = 0.25 + star.depth * 0.6;
    ctx.fillStyle = "#cfe0ff";
    ctx.fillRect(
      star.x * width,
      star.y * height,
      star.depth * 2.4,
      star.depth * 2.4,
    );
  }
  ctx.globalAlpha = 1;

  for (const thing of game.things) {
    ctx.save();
    ctx.translate(thing.x, thing.y);
    ctx.rotate(thing.spin);
    if (thing.kind === "star") {
      ctx.fillStyle = "#ffd166";
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const radius = i % 2 ? thing.size * 0.45 : thing.size;
        const angle = (i / 10) * Math.PI * 2;
        ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = "#8d6e63";
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const radius = thing.size * (0.8 + ((i * 37) % 5) * 0.07);
        const angle = (i / 7) * Math.PI * 2;
        ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  for (const spark of game.sparks) {
    ctx.globalAlpha = Math.max(0, spark.life * 1.6);
    ctx.fillStyle = spark.color;
    ctx.fillRect(spark.x - 2, spark.y - 2, 4, 4);
  }
  ctx.globalAlpha = 1;

  if (game.status !== "over") drawShip(game.player.x, game.player.y);
  ctx.restore();

  // HUD
  text(`Score ${Math.floor(game.score)}`, 18, 36, 24, "#fff", 700, "left");
  text(`Best ${game.best}`, 18, 62, 16, "#9fb3ff", 500, "left");
  drawLives(width - 18, 28);

  // Lines are short on purpose: text must fit a 390px-wide phone.
  const panel = (title, ...lines) => {
    ctx.fillStyle = "rgba(6, 10, 30, 0.72)";
    ctx.fillRect(0, 0, width, height);
    text(title, width / 2, height / 2 - 20, Math.min(54, width / 8));
    lines.forEach((line, index) =>
      text(
        line,
        width / 2,
        height / 2 + 28 + index * 28,
        Math.min(20, width / 18),
        "#9fb3ff",
        500,
      ),
    );
  };
  if (game.status === "ready")
    panel(
      "Starfall",
      "Catch stars, dodge rocks",
      "Tap or press Space to start",
    );
  if (game.status === "paused")
    panel("Paused", "Tap or press Space to continue");
  if (game.status === "over")
    panel(
      `Game over · ${Math.floor(game.score)}`,
      "Tap or press Space to play again",
    );
}

// ── loop: fixed steps for the rules, one draw per frame ─────────────────────
let last = performance.now();
let accumulator = 0;
function frame(now) {
  accumulator += Math.min((now - last) / 1000, 0.1);
  last = now;
  while (accumulator >= STEP) {
    update(STEP);
    updateEffects(STEP);
    accumulator -= STEP;
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
