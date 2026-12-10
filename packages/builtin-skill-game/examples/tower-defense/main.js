// Crystal Keep: an isometric tower defense. A reference game for the skill.
//
// Structure to keep when you change the game:
//  - data.js holds the balance, world.js the three.js look, this file the rules
//  - fixed-timestep rules (sped up by running more steps), rendering every frame
//  - one input layer: tap or click a tile, the dock buttons, or keys
//  - pooled enemies, shots, particles and floating numbers; nothing per frame
//  - the HUD and panels are plain HTML; window.sourceweftGame exposes { status, score }

import * as THREE from "three";
import {
  COLS,
  ROWS,
  START_GOLD,
  START_LIVES,
  SELL_REFUND,
  BREAK_SECONDS,
  WAYPOINTS,
  KEEP_TILE,
  TREES,
  ROCKS,
  TOWERS,
  TOWER_TYPES,
  ENEMIES,
  WAVES,
  hpScale,
} from "./data.js";
import {
  renderer,
  scene,
  camera,
  canvas,
  tileX,
  tileZ,
  buildBoard,
  keep,
  keepCrystal,
  makeTower,
  setTowerLevel,
  makeEnemy,
  makeShot,
  burst,
  updateParticles,
  clearParticles,
  drawParticles,
  ring,
  updateRings,
  cursor,
  hover,
  rangeCircle,
  fitCamera,
  pickTile,
  toScreen,
  refreshShadows,
  tickShadows,
} from "./world.js";

const $ = (id) => document.getElementById(id);
const ui = {
  hud: $("hud"),
  dock: $("dock"),
  overlay: $("overlay"),
  title: $("title"),
  subtitle: $("subtitle"),
  lines: $("lines"),
  legend: $("legend"),
  keys: $("keys"),
  best: $("best"),
  play: $("play"),
  lives: $("lives"),
  gold: $("gold"),
  wave: $("wave"),
  score: $("score"),
  livesStat: $("lives-stat"),
  goldStat: $("gold-stat"),
  pause: $("pause"),
  info: $("info"),
  nextTitle: $("next-title"),
  next: $("next"),
  tip: $("tip"),
  panel: $("panel"),
  panelTitle: $("panel-title"),
  close: $("close"),
  buildOptions: $("build-options"),
  towerOptions: $("tower-options"),
  towerStats: $("tower-stats"),
  upgrade: $("upgrade"),
  sell: $("sell"),
  waveBtn: $("wave-btn"),
  speedBtn: $("speed-btn"),
  speed: $("speed"),
  floaters: $("floaters"),
  banner: $("banner"),
};
const storage = window.sourceweft?.storage;
const STEP = 1 / 60;

// ── state ───────────────────────────────────────────────────────────────────
const game = {
  status: "loading", // loading | ready | playing | paused | over | won
  score: 0,
  kills: 0,
  gold: START_GOLD,
  lives: START_LIVES,
  wave: 0, // waves called so far
  cleared: 0, // waves fully defeated
  speed: 1,
  time: 0,
  breakTimer: null, // seconds until the next wave starts on its own
  shake: 0,
  best: { wave: 0, score: 0 },
};
const towers = new Map(); // "col,row" -> tower
const enemies = []; // active enemies
const enemyPool = { grunt: [], runner: [], brute: [], boss: [] };
const shots = []; // every shot ever made; inactive ones are reused
const spawns = []; // pending { at, type, wave }
const waveLeft = []; // enemies of each wave still pending or alive
let selected = null; // { col, row } with the panel open
let hovered = null; // desktop mouse hover
let preview = null; // tower type whose range is previewed

window.sourceweftGame = {
  get status() {
    return game.status;
  },
  get score() {
    return Math.floor(game.score);
  },
  /** Centre of a tile in CSS pixels; the playtest taps real tiles with it. */
  tileCenter(col, row) {
    return toScreen(tileX(col), 0, tileZ(row), { x: 0, y: 0 });
  },
};

// ── the road ────────────────────────────────────────────────────────────────
const key = (col, row) => `${col},${row}`;
const path = WAYPOINTS.map(
  ([col, row]) => new THREE.Vector3(tileX(col), 0, tileZ(row)),
);
const pathLengths = path.slice(1).map((point, i) => point.distanceTo(path[i]));
const PATH_LENGTH = pathLengths.reduce((a, b) => a + b, 0);
const pathCells = new Set();
for (let i = 1; i < WAYPOINTS.length; i++) {
  const [c0, r0] = WAYPOINTS[i - 1];
  const [c1, r1] = WAYPOINTS[i];
  for (let t = 0; t <= 1; t += 0.05) {
    const col = Math.round(c0 + (c1 - c0) * t);
    const row = Math.round(r0 + (r1 - r0) * t);
    if (row >= 0 && row < ROWS) pathCells.add(key(col, row));
  }
}
const blocked = new Set(
  [...TREES, ...ROCKS, KEEP_TILE].map(([c, r]) => key(c, r)),
);

/** Position `distance` along the road into `out`; returns the segment heading. */
function samplePath(distance, out) {
  let d = Math.max(0, distance);
  for (let i = 0; i < pathLengths.length; i++) {
    if (d <= pathLengths[i] || i === pathLengths.length - 1) {
      const a = path[i];
      const b = path[i + 1];
      out.copy(a).lerp(b, Math.min(1, d / pathLengths[i]));
      return Math.atan2(b.x - a.x, b.z - a.z);
    }
    d -= pathLengths[i];
  }
  return 0;
}

const canBuild = (col, row) =>
  col >= 0 &&
  col < COLS &&
  row >= 0 &&
  row < ROWS &&
  !pathCells.has(key(col, row)) &&
  !blocked.has(key(col, row)) &&
  !towers.has(key(col, row));

buildBoard(pathCells);

// ── audio: synthesized blips ────────────────────────────────────────────────
let audio = null;
let noiseBuffer = null;
const lastPlayed = {};
function unlockAudio() {
  if (audio) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  audio = new Context();
  audio.resume?.();
  noiseBuffer = audio.createBuffer(1, audio.sampleRate * 0.5, audio.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
}
function tone(
  frequency,
  duration,
  type = "sine",
  volume = 0.05,
  slideTo = 0,
  delay = 0,
) {
  const start = audio.currentTime + delay;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  if (slideTo)
    oscillator.frequency.exponentialRampToValueAtTime(
      slideTo,
      start + duration,
    );
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(start);
  oscillator.stop(start + duration);
}
function noise(duration, volume, cutoff) {
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  source.buffer = noiseBuffer;
  filter.type = "lowpass";
  filter.frequency.value = cutoff;
  gain.gain.setValueAtTime(volume, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
  source.connect(filter).connect(gain).connect(audio.destination);
  source.start();
  source.stop(audio.currentTime + duration);
}
const sounds = {
  bolt: () => tone(1500, 0.05, "square", 0.012, 800),
  mortar: () => tone(150, 0.16, "sine", 0.09, 60),
  boom: () => (noise(0.4, 0.13, 700), tone(90, 0.3, "sine", 0.1, 40)),
  frost: () => tone(1900, 0.12, "triangle", 0.025, 2800),
  kill: () => tone(520, 0.09, "triangle", 0.04, 900),
  coin: () => (
    tone(1320, 0.05, "square", 0.015),
    tone(1760, 0.08, "square", 0.015, 0, 0.05)
  ),
  build: () => (
    tone(330, 0.1, "triangle", 0.07, 660),
    tone(660, 0.16, "triangle", 0.05, 990, 0.08)
  ),
  sell: () => tone(990, 0.12, "triangle", 0.05, 440),
  deny: () => tone(150, 0.12, "square", 0.035),
  click: () => tone(760, 0.04, "triangle", 0.03),
  leak: () => (tone(180, 0.35, "sawtooth", 0.06, 70), noise(0.2, 0.06, 1200)),
  wave: () => (
    tone(220, 0.4, "sawtooth", 0.04, 330),
    tone(330, 0.5, "sawtooth", 0.035, 440, 0.18)
  ),
  cleared: () =>
    [523, 659, 784].forEach((f, i) =>
      tone(f, 0.18, "triangle", 0.05, 0, i * 0.08),
    ),
  win: () =>
    [523, 659, 784, 1047, 1319].forEach((f, i) =>
      tone(f, 0.3, "triangle", 0.06, 0, i * 0.12),
    ),
  lose: () => (
    noise(0.8, 0.12, 500),
    [392, 311, 233, 175].forEach((f, i) =>
      tone(f, 0.35, "sawtooth", 0.05, 0, i * 0.2),
    )
  ),
};
/** Plays a sound at most every `gap` seconds, so rapid towers do not drone. */
function play(name, gap = 0.05) {
  if (!audio) return;
  if (audio.currentTime - (lastPlayed[name] ?? -1) < gap) return;
  lastPlayed[name] = audio.currentTime;
  sounds[name]();
}

// ── floating numbers and banner ─────────────────────────────────────────────
const floaters = Array.from({ length: 28 }, () => {
  const el = document.createElement("div");
  el.className = "floater";
  el.style.opacity = "0";
  ui.floaters.append(el);
  return { el, life: 0, x: 0, y: 0, z: 0 };
});
let nextFloater = 0;
function floatText(text, x, y, z, kind = "") {
  const f = floaters[nextFloater];
  nextFloater = (nextFloater + 1) % floaters.length;
  f.el.textContent = text;
  f.el.className = `floater ${kind}`;
  Object.assign(f, { life: 1, x, y, z });
}
const screen = { x: 0, y: 0 };
function updateFloaters(dt) {
  for (const f of floaters) {
    if (f.life <= 0) continue;
    f.life -= dt * 1.1;
    f.y += dt * 0.7;
    toScreen(f.x, f.y, f.z, screen);
    const pop = f.life > 0.85 ? 1 + (f.life - 0.85) * 3 : 1; // a quick pop on appear
    f.el.style.transform = `translate(${screen.x}px, ${screen.y}px) translate(-50%, -100%) scale(${pop})`;
    f.el.style.opacity = String(Math.min(1, f.life * 2.5));
  }
}
function banner(text, detail = "") {
  ui.banner.innerHTML = "";
  ui.banner.append(text);
  if (detail) {
    const small = document.createElement("small");
    small.textContent = detail;
    ui.banner.append(small);
  }
  ui.banner.classList.remove("show");
  void ui.banner.offsetWidth; // restart the CSS animation
  ui.banner.classList.add("show");
}
function flash(element) {
  element.classList.remove("flash");
  void element.offsetWidth;
  element.classList.add("flash");
}

// ── HUD and dock ────────────────────────────────────────────────────────────
const svgIcon = (type) =>
  `<svg aria-hidden="true"><use href="#i-${type}"></use></svg>`;
const buildButtons = TOWER_TYPES.map((type) => {
  const tower = TOWERS[type];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tower-btn";
  button.setAttribute("aria-label", `Build ${tower.name}`);
  button.innerHTML = `${svgIcon(type)}<b>${tower.name}</b><small>${tower.role}</small>
    <span class="price"><i class="coin"></i>${tower.levels[0].cost}</span>`;
  button.addEventListener(
    "click",
    () => selected && build(type, selected.col, selected.row),
  );
  button.addEventListener("pointerenter", () => (preview = type));
  button.addEventListener("pointerleave", () => (preview = null));
  ui.buildOptions.append(button);
  return { type, button };
});

function syncHud() {
  ui.lives.textContent = game.lives;
  ui.gold.textContent = game.gold;
  ui.wave.textContent = `${game.wave}/${WAVES.length}`;
  ui.score.textContent = Math.floor(game.score);
  ui.speed.textContent = `${game.speed}x`;
  ui.speedBtn.classList.toggle("fast", game.speed > 1);
  // Wave button: start, countdown, call early, or done.
  const next = game.wave + 1;
  ui.waveBtn.disabled = game.wave >= WAVES.length || game.status !== "playing";
  ui.waveBtn.textContent =
    game.wave >= WAVES.length
      ? "Final wave"
      : game.wave === 0
        ? "Start wave 1"
        : game.breakTimer !== null
          ? `Wave ${next} in ${Math.ceil(game.breakTimer)}s`
          : `Wave ${next} now`;
  syncPanel();
}

/** The dock shows the next wave, or the build/upgrade panel for the selected tile. */
function syncPanel() {
  ui.info.hidden = !!selected;
  ui.panel.hidden = !selected;
  if (!selected) {
    const groups = WAVES[game.wave];
    ui.nextTitle.textContent = groups
      ? `Next: wave ${game.wave + 1}`
      : "Last wave is out";
    const chips = groups
      ? groups
          .map(
            (g) =>
              `<span class="chip"><i style="background:${ENEMIES[g.type].color}"></i>${g.count} ${ENEMIES[g.type].name}</span>`,
          )
          .join("")
      : "";
    if (ui.next.innerHTML !== chips) ui.next.innerHTML = chips;
    ui.tip.textContent =
      towers.size === 0
        ? "Tap a grass tile to build a tower"
        : groups?.some((g) => g.type === "brute" || g.type === "boss")
          ? "Armored foes shrug off Bolt hits: use Mortars"
          : "Tap a tower to upgrade or sell it";
    return;
  }
  const tower = towers.get(key(selected.col, selected.row));
  ui.buildOptions.hidden = !!tower;
  ui.towerOptions.hidden = !tower;
  if (!tower) {
    ui.panelTitle.textContent = "Build a tower";
    for (const { type, button } of buildButtons)
      button.disabled = game.gold < TOWERS[type].levels[0].cost;
    return;
  }
  const def = TOWERS[tower.type];
  const stats = def.levels[tower.level - 1];
  ui.panelTitle.innerHTML = `<b>${def.name}</b>&nbsp; level ${tower.level}`;
  ui.towerStats.textContent =
    `Damage ${stats.damage}, range ${stats.range}` +
    (stats.slow ? `, slows ${stats.slow * 100}%` : "");
  const up = def.levels[tower.level];
  ui.upgrade.disabled = !up || game.gold < up.cost;
  ui.upgrade.innerHTML = up
    ? `Upgrade <span class="price"><i class="coin"></i>${up.cost}</span>`
    : "Max level";
  ui.sell.innerHTML = `Sell <span class="price">+${Math.floor(tower.spent * SELL_REFUND)}</span>`;
}

function syncOverlay() {
  ui.overlay.hidden = game.status === "playing";
  const bestText = game.best.wave
    ? `Best: wave ${game.best.wave} cleared, ${game.best.score} points`
    : "Best: no runs yet";
  ui.best.textContent = bestText;
  const start = game.status === "ready";
  ui.lines.hidden = ui.legend.hidden = ui.keys.hidden = !start;
  if (start) {
    ui.title.textContent = "Crystal Keep";
    ui.subtitle.textContent = `Defend the crystal for ${WAVES.length} waves`;
    ui.play.textContent = "Play";
  } else if (game.status === "paused") {
    ui.title.textContent = "Paused";
    ui.subtitle.textContent = `Wave ${game.wave} of ${WAVES.length}`;
    ui.play.textContent = "Continue";
  } else if (game.status === "over") {
    ui.title.textContent = "The keep fell";
    ui.subtitle.textContent = `${game.cleared} waves cleared, ${game.kills} foes defeated, ${Math.floor(game.score)} points`;
    ui.play.textContent = "Play again";
  } else if (game.status === "won") {
    ui.title.textContent = "Keep defended!";
    ui.subtitle.textContent = `All ${WAVES.length} waves, ${game.kills} foes, ${game.lives} lives left, ${Math.floor(game.score)} points`;
    ui.play.textContent = "Play again";
  }
}

// ── layout ──────────────────────────────────────────────────────────────────
const landscapeQuery = window.matchMedia("(orientation: landscape)");
function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const landscape = landscapeQuery.matches;
  const hud = ui.hud.getBoundingClientRect();
  const dock = ui.dock.getBoundingClientRect();
  const pad = 6;
  const free = landscape
    ? {
        left: pad,
        top: hud.bottom,
        width: dock.left - pad * 2,
        height: height - hud.bottom - pad,
      }
    : {
        left: pad,
        top: hud.bottom,
        width: width - pad * 2,
        height: dock.top - hud.bottom - pad,
      };
  fitCamera(width, height, free, landscape);
}
window.addEventListener("resize", resize);
resize();

// ── towers ──────────────────────────────────────────────────────────────────
function build(type, col, row) {
  const cost = TOWERS[type].levels[0].cost;
  if (game.status !== "playing" || !canBuild(col, row)) return;
  if (game.gold < cost) {
    play("deny");
    flash(ui.goldStat);
    return;
  }
  game.gold -= cost;
  const mesh = makeTower(type);
  mesh.position.set(tileX(col), 0, tileZ(row));
  const tower = {
    type,
    col,
    row,
    level: 1,
    spent: cost,
    cooldown: 0.3,
    aim: 0,
    pop: 0,
    recoil: 0,
    mesh,
  };
  setTowerLevel(mesh, 1);
  towers.set(key(col, row), tower);
  burst(mesh.position.x, 0.1, mesh.position.z, 0xd9c7a0, 14, {
    speed: 1.6,
    up: 1,
    life: 0.5,
  });
  ring(mesh.position.x, mesh.position.z, TOWERS[type].color, 0.8, 0.45);
  floatText(`-${cost}`, mesh.position.x, 0.9, mesh.position.z, "gold");
  play("build");
  refreshShadows(0.6); // while the tower pops up
  selected = { col, row }; // keep it selected so upgrade is one tap away
  syncHud();
}

function upgrade() {
  const tower = selected && towers.get(key(selected.col, selected.row));
  const next = tower && TOWERS[tower.type].levels[tower.level];
  if (!next || game.status !== "playing") return;
  if (game.gold < next.cost) {
    play("deny");
    flash(ui.goldStat);
    return;
  }
  game.gold -= next.cost;
  tower.spent += next.cost;
  tower.level += 1;
  tower.pop = 0;
  setTowerLevel(tower.mesh, tower.level);
  const { x, z } = tower.mesh.position;
  burst(x, 0.6, z, 0xffd166, 22, { speed: 1.4, up: 3, life: 0.7, gravity: 4 });
  ring(x, z, 0xffd166, 1, 0.5);
  floatText(`Level ${tower.level}`, x, 1.1, z, "gold");
  refreshShadows(0.6);
  play("build");
  syncHud();
}

function sell() {
  const tower = selected && towers.get(key(selected.col, selected.row));
  if (!tower || game.status !== "playing") return;
  const refund = Math.floor(tower.spent * SELL_REFUND);
  game.gold += refund;
  const { x, z } = tower.mesh.position;
  burst(x, 0.3, z, 0xc9c1b4, 18, { speed: 1.8, life: 0.6 });
  floatText(`+${refund}`, x, 0.8, z, "gold");
  scene.remove(tower.mesh);
  towers.delete(key(tower.col, tower.row));
  refreshShadows();
  play("sell");
  selected = null;
  syncHud();
}

const target = new THREE.Vector3();
const aimPoint = new THREE.Vector3();
function updateTower(tower, dt) {
  tower.cooldown -= dt;
  if (tower.cooldown > 0) return;
  const stats = TOWERS[tower.type].levels[tower.level - 1];
  const { x, z } = tower.mesh.position;
  // Target the enemy that has walked furthest, inside the range.
  let best = null;
  for (const enemy of enemies) {
    const p = enemy.mesh.position;
    if (
      (p.x - x) ** 2 + (p.z - z) ** 2 <= stats.range ** 2 &&
      (!best || enemy.dist > best.dist)
    )
      best = enemy;
  }
  if (!best) return;
  tower.cooldown = stats.rate;
  tower.aim = Math.atan2(best.mesh.position.x - x, best.mesh.position.z - z);
  tower.recoil = 1;
  fire(tower, best, stats);
}

// ── shots ───────────────────────────────────────────────────────────────────
function fire(tower, enemy, stats) {
  let shot = shots.find((s) => !s.active && s.type === tower.type);
  if (!shot) {
    shot = {
      type: tower.type,
      mesh: makeShot(tower.type),
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
    };
    shots.push(shot);
  }
  const origin = tower.mesh.position;
  shot.mesh.position.set(
    origin.x + Math.sin(tower.aim) * 0.3,
    0.75,
    origin.z + Math.cos(tower.aim) * 0.3,
  );
  Object.assign(shot, { active: true, enemy, stats, t: 0 });
  shot.to.copy(enemy.mesh.position);
  shot.mesh.visible = true;
  if (tower.type === "mortar") {
    // Lead the target: aim where it will be when the shell lands.
    shot.from.copy(shot.mesh.position);
    const distance = origin.distanceTo(enemy.mesh.position);
    shot.flight = 0.55 + distance * 0.12;
    samplePath(
      enemy.dist + enemy.speed * (1 - enemy.slow) * shot.flight,
      shot.to,
    );
    shot.height = 1.3 + distance * 0.2;
    play("mortar", 0.1);
  } else play(tower.type, tower.type === "bolt" ? 0.07 : 0.1);
}

function updateShot(shot, dt) {
  const mesh = shot.mesh;
  if (shot.type === "mortar") {
    shot.t += dt / shot.flight;
    const t = Math.min(1, shot.t);
    mesh.position.lerpVectors(shot.from, shot.to, t);
    mesh.position.y =
      shot.from.y * (1 - t) + Math.sin(Math.PI * t) * shot.height;
    mesh.rotation.x += dt * 8;
    if (t >= 1) explode(shot);
    return;
  }
  // Bolts and shards home in; if the target died they fly to where it was.
  const enemy = shot.enemy;
  if (enemy.alive)
    target.copy(enemy.mesh.position).setY(enemy.mesh.userData.baseY);
  else target.copy(shot.to);
  shot.to.copy(target);
  const speed = shot.type === "bolt" ? 13 : 9;
  const distance = mesh.position.distanceTo(target);
  mesh.lookAt(target);
  if (distance <= speed * dt) {
    shot.active = mesh.visible = false;
    if (!enemy.alive) return;
    const color = shot.type === "bolt" ? 0x9ff4ff : 0xd8ecff;
    burst(target.x, target.y, target.z, color, shot.type === "bolt" ? 4 : 7, {
      speed: 1.2,
      up: 1,
      size: 0.06,
      life: 0.3,
    });
    if (shot.type === "frost") {
      enemy.slow = Math.max(enemy.slow, shot.stats.slow);
      enemy.slowTimer = shot.stats.slowTime;
    }
    hurt(enemy, shot.stats.damage, false);
  } else
    mesh.position.addScaledVector(
      aimPoint.subVectors(target, mesh.position).normalize(),
      speed * dt,
    );
}

function explode(shot) {
  shot.active = shot.mesh.visible = false;
  const { x, z } = shot.to;
  const radius = shot.stats.splash;
  burst(x, 0.15, z, 0xff8a2b, 16, {
    speed: 2.6,
    up: 2.2,
    size: 0.11,
    life: 0.55,
  });
  burst(x, 0.15, z, 0xffe08a, 8, { speed: 1.4, up: 3, size: 0.08, life: 0.4 });
  burst(x, 0.1, z, 0x5b4a44, 6, {
    speed: 1.8,
    up: 2,
    size: 0.07,
    life: 0.7,
    gravity: 9,
  });
  ring(x, z, 0xffb35c, radius, 0.35);
  game.shake = Math.max(game.shake, 0.12);
  play("boom", 0.08);
  let shown = false; // one damage number per blast keeps the board readable
  for (let i = enemies.length - 1; i >= 0; i--) {
    const p = enemies[i].mesh.position;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 > radius ** 2) continue;
    hurt(enemies[i], shot.stats.damage, !shown);
    shown = true;
  }
}

// ── enemies ─────────────────────────────────────────────────────────────────
const iceColor = new THREE.Color(0x9fd3ff);
function spawn(type, wave) {
  const def = ENEMIES[type];
  let mesh = enemyPool[type].pop();
  if (!mesh) mesh = makeEnemy(type, def.color);
  mesh.visible = true;
  const hp = Math.round(def.hp * hpScale(wave));
  const enemy = {
    type,
    def,
    mesh,
    wave,
    hp,
    maxHp: hp,
    dist: 0,
    speed: def.speed,
    slow: 0,
    slowTimer: 0,
    flash: 0,
    alive: true,
    phase: Math.random() * 6,
    baseColor: new THREE.Color(def.color),
  };
  mesh.userData.body.material.color.copy(enemy.baseColor);
  mesh.userData.bar.visible = false;
  enemy.heading = samplePath(0, mesh.position);
  enemies.push(enemy);
  burst(mesh.position.x, 0.4, mesh.position.z, 0xb26bff, 6, {
    speed: 1,
    up: 1.2,
    life: 0.4,
  });
}

function removeEnemy(enemy) {
  enemy.alive = false;
  enemy.mesh.visible = false;
  enemyPool[enemy.type].push(enemy.mesh);
  enemies.splice(enemies.indexOf(enemy), 1);
  waveLeft[enemy.wave] -= 1;
  if (waveLeft[enemy.wave] === 0) waveCleared(enemy.wave);
}

function hurt(enemy, amount, showNumber) {
  if (!enemy.alive) return;
  const damage = Math.max(Math.round(amount * 0.25), amount - enemy.def.armor);
  enemy.hp -= damage;
  enemy.flash = 1;
  const p = enemy.mesh.position;
  if (showNumber) floatText(String(damage), p.x, 0.8, p.z);
  if (enemy.hp > 0) return;
  game.gold += enemy.def.gold;
  game.score += enemy.def.points;
  game.kills += 1;
  const big = enemy.type === "boss";
  burst(p.x, 0.3, p.z, enemy.def.color, big ? 60 : 14, {
    speed: big ? 3.5 : 2,
    up: 2.5,
    size: big ? 0.16 : 0.1,
    life: 0.7,
  });
  burst(p.x, 0.3, p.z, 0xffffff, big ? 20 : 4, {
    speed: 1.5,
    up: 2,
    size: 0.06,
    life: 0.4,
  });
  if (big) {
    ring(p.x, p.z, 0xb26bff, 2.2, 0.7);
    game.shake = 0.5;
  }
  floatText(`+${enemy.def.gold}`, p.x, 0.7, p.z, "gold");
  play("kill", 0.04);
  play("coin", 0.08);
  removeEnemy(enemy);
}

function leak(enemy) {
  game.lives = Math.max(0, game.lives - enemy.def.lives);
  game.shake = Math.max(game.shake, 0.3);
  keep.userData.hit = 1;
  burst(keep.position.x, 0.9, keep.position.z, 0xff4f9a, 16, {
    speed: 2,
    up: 2,
    life: 0.6,
  });
  floatText(
    `-${enemy.def.lives}`,
    keep.position.x,
    1.5,
    keep.position.z,
    "big",
  );
  flash(ui.livesStat);
  play("leak", 0.1);
  removeEnemy(enemy);
  if (game.lives <= 0) end("over");
}

const step = new THREE.Vector3();
function updateEnemy(enemy, dt) {
  enemy.slowTimer -= dt;
  if (enemy.slowTimer <= 0) enemy.slow = 0;
  enemy.dist += enemy.speed * (1 - enemy.slow) * dt;
  if (enemy.dist >= PATH_LENGTH) return leak(enemy);
  enemy.heading = samplePath(enemy.dist, step);
  enemy.mesh.position.x = step.x;
  enemy.mesh.position.z = step.z;
}

// ── waves ───────────────────────────────────────────────────────────────────
function callWave() {
  if (game.status !== "playing" || game.wave >= WAVES.length) return;
  // Calling a wave early pays a small bonus.
  const bonus =
    game.breakTimer !== null
      ? Math.ceil(game.breakTimer) * 2
      : game.wave > 0
        ? 10
        : 0;
  if (bonus) {
    game.gold += bonus;
    floatText(`+${bonus} early`, keep.position.x, 1.6, keep.position.z, "gold");
  }
  game.breakTimer = null;
  game.wave += 1;
  const wave = game.wave;
  let count = 0;
  for (const group of WAVES[wave - 1]) {
    for (let i = 0; i < group.count; i++)
      spawns.push({
        at: game.time + (group.delay || 0) + i * group.gap,
        type: group.type,
        wave,
      });
    count += group.count;
  }
  waveLeft[wave] = count;
  const boss = WAVES[wave - 1].some((g) => g.type === "boss");
  banner(`Wave ${wave}`, boss ? "The Warlord comes" : `${count} foes`);
  play("wave");
  syncHud();
}

function waveCleared(wave) {
  if (game.status !== "playing") return;
  game.cleared += 1;
  game.score += 50 * wave;
  const bonus = 20 + wave * 5;
  game.gold += bonus;
  if (game.cleared >= WAVES.length) return end("won");
  banner(`Wave ${wave} cleared`, `+${bonus} gold`);
  play("cleared");
  if (game.cleared === game.wave) game.breakTimer = BREAK_SECONDS;
  syncHud();
}

// ── run lifecycle ───────────────────────────────────────────────────────────
async function loadBest() {
  try {
    const saved = await storage?.get("best");
    if (saved && saved.schemaVersion === 1)
      game.best = { wave: saved.wave | 0, score: saved.score | 0 };
  } catch {
    // Storage is optional: missing or refused, the game plays the same.
  }
  syncOverlay();
}

function startRun() {
  for (const tower of towers.values()) scene.remove(tower.mesh);
  towers.clear();
  while (enemies.length) {
    const enemy = enemies.pop();
    enemy.alive = false;
    enemy.mesh.visible = false;
    enemyPool[enemy.type].push(enemy.mesh);
  }
  for (const shot of shots) shot.active = shot.mesh.visible = false;
  spawns.length = 0;
  waveLeft.length = 0;
  clearParticles();
  keepCrystal.visible = true;
  refreshShadows();
  Object.assign(game, {
    status: "playing",
    score: 0,
    kills: 0,
    gold: START_GOLD,
    lives: START_LIVES,
    wave: 0,
    cleared: 0,
    speed: 1,
    time: 0,
    breakTimer: null,
    shake: 0,
  });
  selected = null;
  syncHud();
  syncOverlay();
}

function end(result) {
  game.status = result;
  game.breakTimer = null;
  selected = null;
  const { x, z } = keep.position;
  if (result === "over") {
    // The crystal shatters.
    keepCrystal.visible = false;
    refreshShadows();
    burst(x, 0.9, z, 0xff4f9a, 70, {
      speed: 3.2,
      up: 4,
      size: 0.14,
      life: 1.2,
    });
    burst(x, 0.9, z, 0xffffff, 20, { speed: 2, up: 3, size: 0.08, life: 0.8 });
    ring(x, z, 0xff4f9a, 3, 0.8);
    game.shake = 0.7;
    play("lose");
  } else {
    for (let i = 0; i < 4; i++)
      ring(
        x,
        z,
        [0xffd166, 0xff4f9a, 0x5ee7ff, 0xffffff][i],
        1.5 + i,
        0.6 + i * 0.25,
      );
    burst(x, 1.2, z, 0xffd166, 50, {
      speed: 2.5,
      up: 5,
      life: 1.4,
      gravity: 5,
    });
    burst(x, 1.2, z, 0x5ee7ff, 40, {
      speed: 2.5,
      up: 5,
      life: 1.4,
      gravity: 5,
    });
    play("win");
  }
  const best = game.best;
  if (
    game.cleared > best.wave ||
    (game.cleared === best.wave && game.score > best.score)
  ) {
    game.best = { wave: game.cleared, score: Math.floor(game.score) };
    storage?.set("best", { schemaVersion: 1, ...game.best }).catch(() => {});
  }
  syncHud();
  // Let the shatter or the fireworks play before the end card.
  setTimeout(() => game.status === result && syncOverlay(), 1100);
}

function setPaused(paused) {
  if (paused && game.status === "playing") game.status = "paused";
  else if (!paused && game.status === "paused") game.status = "playing";
  else return;
  syncOverlay();
  syncHud();
}

// ── input ───────────────────────────────────────────────────────────────────
function press() {
  unlockAudio();
  if (["ready", "over", "won"].includes(game.status)) startRun();
  else if (game.status === "paused") setPaused(false);
}

function select(tile) {
  if (game.status !== "playing") return;
  const same =
    tile && selected && tile.col === selected.col && tile.row === selected.row;
  if (
    !tile ||
    same ||
    (!canBuild(tile.col, tile.row) && !towers.has(key(tile.col, tile.row)))
  ) {
    if (tile && !same) play("deny");
    selected = null;
  } else {
    selected = tile;
    cursor.userData.pulse = 0;
    play("click");
  }
  syncPanel();
}

/** Keys 1-3 build on the selected tile, or the tile under the mouse. */
function buildByKey(type) {
  const tile = selected || hovered;
  if (!tile) return;
  if (towers.has(key(tile.col, tile.row))) {
    selected = tile;
    syncPanel();
  } else build(type, tile.col, tile.row);
}

let down = null;
canvas.addEventListener("pointerdown", (event) => {
  unlockAudio();
  down = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener("pointerup", (event) => {
  if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) < 14)
    select(pickTile(event.clientX, event.clientY));
  down = null;
});
canvas.addEventListener("pointermove", (event) => {
  hovered =
    event.pointerType === "mouse"
      ? pickTile(event.clientX, event.clientY)
      : null;
});
canvas.addEventListener("pointerleave", () => (hovered = null));

ui.play.addEventListener("click", press);
ui.pause.addEventListener("click", () => (unlockAudio(), setPaused(true)));
ui.close.addEventListener("click", () => select(null));
ui.upgrade.addEventListener("click", upgrade);
ui.sell.addEventListener("click", sell);
ui.waveBtn.addEventListener("click", () => (unlockAudio(), callWave()));
ui.speedBtn.addEventListener("click", () => (unlockAudio(), toggleSpeed()));
function toggleSpeed() {
  game.speed = game.speed >= 3 ? 1 : game.speed + 1;
  play("click");
  syncHud();
}

window.addEventListener("keydown", (event) => {
  const k = event.key.toLowerCase();
  if ([" ", "arrowup", "arrowdown"].includes(k)) event.preventDefault();
  if (event.repeat) return;
  unlockAudio();
  if (game.status !== "playing") {
    if (
      k === " " ||
      k === "enter" ||
      (game.status === "paused" && (k === "p" || k === "escape"))
    )
      press();
    return;
  }
  const type = TOWER_TYPES.find((t) => TOWERS[t].key === k);
  if (type) buildByKey(type);
  else if (k === " ") callWave();
  else if (k === "f") toggleSpeed();
  else if (k === "u") {
    if (!selected && hovered && towers.has(key(hovered.col, hovered.row)))
      selected = hovered;
    upgrade();
  } else if (k === "s" || k === "delete" || k === "backspace") sell();
  else if (k === "escape") selected ? select(null) : setPaused(true);
  else if (k === "p") setPaused(true);
});
// Never run the simulation in a hidden or unfocused page.
window.addEventListener("blur", () => setPaused(true));
document.addEventListener(
  "visibilitychange",
  () => document.hidden && setPaused(true),
);

// ── rules ───────────────────────────────────────────────────────────────────
function update(dt) {
  if (game.status !== "playing") return;
  game.time += dt;
  for (let i = spawns.length - 1; i >= 0; i--)
    if (spawns[i].at <= game.time) {
      spawn(spawns[i].type, spawns[i].wave);
      spawns.splice(i, 1);
    }
  if (game.breakTimer !== null) {
    const before = Math.ceil(game.breakTimer);
    game.breakTimer -= dt;
    if (game.breakTimer <= 0) callWave();
    else if (Math.ceil(game.breakTimer) !== before) syncHud();
  }
  for (let i = enemies.length - 1; i >= 0; i--) {
    updateEnemy(enemies[i], dt);
    if (game.status !== "playing") return;
  }
  for (const tower of towers.values()) updateTower(tower, dt);
  for (const shot of shots) if (shot.active) updateShot(shot, dt);
  updateParticles(dt);
  updateRings(dt);
}

// ── presentation (every frame, real time) ───────────────────────────────────
let clock = 0;
let shadowClock = 0;
let shownGold = -1;
function animate(dt) {
  clock += dt;
  // Keep the panel's affordability in step with gold earned from kills.
  if (shownGold !== game.gold) {
    shownGold = game.gold;
    ui.gold.textContent = game.gold;
    ui.score.textContent = Math.floor(game.score);
    syncPanel();
  }
  for (const enemy of enemies) {
    const { body, bar, fill, baseY, squash } = enemy.mesh.userData;
    // Waddle: hop and squash in step with speed; face along the road.
    const hop = Math.abs(Math.sin(clock * 9 * enemy.speed + enemy.phase));
    body.position.y = baseY + hop * 0.07;
    body.scale.set(1 + (1 - hop) * 0.06, squash * (0.94 + hop * 0.08), 1);
    const turn = enemy.heading - body.rotation.y;
    body.rotation.y +=
      Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, dt * 12);
    enemy.flash = Math.max(0, enemy.flash - dt * 6);
    body.material.emissiveIntensity = enemy.flash * 0.8;
    body.material.color.copy(enemy.baseColor);
    if (enemy.slow > 0) body.material.color.lerp(iceColor, 0.6);
    const ratio = enemy.hp / enemy.maxHp;
    bar.visible = ratio < 1;
    bar.quaternion.copy(camera.quaternion);
    fill.scale.x = Math.max(0.001, ratio) * fill.userData.width;
    fill.material.color.setHSL(ratio * 0.33, 0.9, 0.55);
  }
  for (const tower of towers.values()) {
    const { head, gem, size } = tower.mesh.userData;
    tower.pop = Math.min(1, tower.pop + dt * 3);
    // Ease out with overshoot when a tower is built or upgraded.
    const t = tower.pop;
    const back = 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;
    tower.mesh.scale.setScalar(size * back);
    let delta = tower.aim - head.rotation.y;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    head.rotation.y += delta * Math.min(1, dt * 14);
    tower.recoil = Math.max(0, tower.recoil - dt * 6);
    head.position.y = 0.34 - tower.recoil * 0.05;
    gem.rotation.y += dt * (tower.type === "frost" ? 1.5 : 0.8);
    if (tower.type === "frost")
      gem.position.y = 0.72 + Math.sin(clock * 2 + tower.col) * 0.04;
  }
  // The keep's crystal floats and flares when hit.
  keep.userData.hit = Math.max(0, (keep.userData.hit || 0) - dt * 2);
  keepCrystal.rotation.y += dt * 0.8;
  keepCrystal.position.y = 1.0 + Math.sin(clock * 1.6) * 0.06;
  // It dims as lives run out.
  const health = game.lives / START_LIVES;
  keepCrystal.material.emissiveIntensity =
    0.25 + 0.5 * health + keep.userData.hit * 1.5 + Math.sin(clock * 3) * 0.08;
  // Towers turn to aim; refresh their shadows a few times a second.
  shadowClock += dt;
  if (shadowClock > 0.25 && towers.size) {
    shadowClock = 0;
    refreshShadows(0.01);
  }
  // Selection cursor, hover outline and range circle.
  cursor.visible = !!selected && game.status === "playing";
  if (cursor.visible) {
    cursor.position.set(tileX(selected.col), 0.03, tileZ(selected.row));
    cursor.userData.pulse = (cursor.userData.pulse || 0) + dt;
    cursor.scale.setScalar(1 + Math.sin(cursor.userData.pulse * 6) * 0.04);
  }
  hover.visible = !!hovered && game.status === "playing";
  if (hover.visible)
    hover.position.set(tileX(hovered.col), 0.02, tileZ(hovered.row));
  const tower = selected && towers.get(key(selected.col, selected.row));
  const rangeType = tower?.type || (selected && preview);
  rangeCircle.visible = !!rangeType && game.status === "playing";
  if (rangeCircle.visible) {
    const range = TOWERS[rangeType].levels[(tower?.level || 1) - 1].range;
    rangeCircle.position.x = tileX(selected.col);
    rangeCircle.position.z = tileZ(selected.row);
    rangeCircle.scale.setScalar(range);
    for (const part of rangeCircle.children)
      part.material.color.set(TOWERS[rangeType].color);
  }
  updateFloaters(dt);
}

// ── loop ────────────────────────────────────────────────────────────────────
let last = performance.now();
let accumulator = 0;
const shakeOffset = new THREE.Vector3();
function frame(now) {
  // Clamp long frames (a background tab, a slow device) so the rules catch up
  // in bounded fixed steps instead of one huge jump.
  const elapsed = Math.min((now - last) / 1000, 0.25);
  last = now;
  // Speed-up runs more fixed steps; the rules never see a bigger dt.
  accumulator += elapsed * (game.status === "playing" ? game.speed : 1);
  while (accumulator >= STEP) {
    update(STEP);
    accumulator -= STEP;
  }
  if (game.status !== "playing") {
    // End screens still animate the shatter or the fireworks.
    updateParticles(elapsed);
    updateRings(elapsed);
  }
  drawParticles(clock);
  animate(elapsed);
  game.shake = Math.max(0, game.shake - elapsed);
  shakeOffset.set(
    (Math.random() - 0.5) * game.shake * 0.4,
    0,
    (Math.random() - 0.5) * game.shake * 0.4,
  );
  tickShadows(elapsed);
  camera.position.add(shakeOffset);
  renderer.render(scene, camera);
  camera.position.sub(shakeOffset);
  requestAnimationFrame(frame);
}

if (renderer) {
  game.status = "ready";
  syncHud();
  syncOverlay();
  loadBest();
  requestAnimationFrame(frame);
} else {
  game.status = "ready";
  ui.title.textContent = "Crystal Keep";
  ui.subtitle.textContent =
    "This game needs WebGL, which this browser could not start.";
  ui.lines.hidden = ui.legend.hidden = ui.keys.hidden = ui.play.hidden = true;
}
