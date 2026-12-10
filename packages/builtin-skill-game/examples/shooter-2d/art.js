// Every picture in Dusk Raider is painted here, once, at load, into small
// offscreen canvases. No image files: the page stays tiny and works offline.
//
// Sprites are text grids, one character per pixel looked up in a palette.
// A dark outline is added automatically and each sprite also gets a white
// silhouette for hit flashes, so the grids stay short and easy to edit.

// One palette for the whole game: a dusk sky, cool teal hero, rust enemies.
export const COLORS = {
  ink: "#120a1c", // outlines, deepest shadow
  night: "#0d0818", // letterbox and panels
  teal: "#45f0d0", // hero accent, UI highlight
  gold: "#ffd166", // score, pickups, player shots
  rose: "#ff4f8a", // enemy shots, danger
  ember: "#ff8a4c",
  lilac: "#b8a2e6",
};

const canvasOf = (width, height) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

// Seeded random numbers, so the skyline looks the same on every load.
export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Paint a text grid onto a canvas; "." and unknown characters stay clear. */
function paint(target, rows, palette, ox = 0, oy = 0) {
  const g = target.getContext("2d");
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = palette[row[x]];
      if (!color) continue;
      g.fillStyle = color;
      g.fillRect(ox + x, oy + y, 1, 1);
    }
  });
  return target;
}

/** Add a one-pixel outline around every opaque pixel (4-neighbourhood). */
function outline(canvas, color = COLORS.ink) {
  const g = canvas.getContext("2d");
  const { width, height } = canvas;
  const source = g.getImageData(0, 0, width, height);
  const result = g.createImageData(width, height);
  result.data.set(source.data);
  const [r, gr, b] = hexToRgb(color);
  const solid = (x, y) =>
    x >= 0 &&
    y >= 0 &&
    x < width &&
    y < height &&
    source.data[(y * width + x) * 4 + 3] > 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (solid(x, y)) continue;
      if (
        solid(x - 1, y) ||
        solid(x + 1, y) ||
        solid(x, y - 1) ||
        solid(x, y + 1)
      ) {
        const i = (y * width + x) * 4;
        result.data[i] = r;
        result.data[i + 1] = gr;
        result.data[i + 2] = b;
        result.data[i + 3] = 255;
      }
    }
  g.putImageData(result, 0, 0);
  return canvas;
}

/** The same shape in one flat colour: used for hit flashes. */
function silhouette(canvas, color = "#ffffff") {
  const copy = canvasOf(canvas.width, canvas.height);
  const g = copy.getContext("2d");
  g.drawImage(canvas, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, copy.width, copy.height);
  return copy;
}

const sprite = (canvas) => ({
  img: canvas,
  flash: silhouette(canvas),
  w: canvas.width,
  h: canvas.height,
});

// ── the hero ────────────────────────────────────────────────────────────────
// Built from parts: one torso, a gun arm (normal or recoiling) and a set of
// leg poses. Composing them gives every run, jump and shoot frame.
const HERO_COLORS = {
  h: "#3d5f8f", // helmet
  H: "#7fa7da", // helmet shine
  v: COLORS.teal, // visor
  s: "#f2c29b", // skin
  t: COLORS.gold, // scarf
  c: "#2f7f8f", // coat
  C: "#5cc2b8", // coat light
  e: "#26203a", // belt
  p: "#4b3f72", // trousers
  b: "#9a6248", // boots
  g: "#dfe3ee", // gun
  G: "#7c84a0", // gun grip
};
const HERO_TORSO = [
  "................",
  "......hhhh......",
  ".....hHHhhh.....",
  ".....hhhvvvv....",
  ".....hhhvvvv....",
  "......hsssss....",
  ".....ttttt......",
  "...tttcccCc.....",
  "..tt.cccCCc.....",
  ".....cccCCc.....",
  ".....ccccCc.....",
  ".....eeeeee.....",
];
const HERO_ARM = ["CCsggggg", "...GG..."];
const HERO_LEGS = {
  idle: [
    ".....pppppp.....",
    ".....pp..pp.....",
    ".....pp..pp.....",
    ".....pp..pp.....",
    ".....bb..bb.....",
    ".....bbb.bbb....",
  ],
  run0: [
    ".....pppppp.....",
    "....ppp..ppp....",
    "...pp......pp...",
    "..pp........pp..",
    "..bb........bbb.",
    ".bbb............",
  ],
  run1: [
    ".....pppppp.....",
    ".....pppppp.....",
    ".....pp.pppp....",
    ".....pp...bb....",
    ".....pp.........",
    ".....bbb........",
  ],
  run2: [
    ".....pppppp.....",
    "....pppp.pp.....",
    "...ppp....pp....",
    "..pp.......pp...",
    ".bbb.......bb...",
    "...........bbb..",
  ],
  run3: [
    ".....pppppp.....",
    ".....pppppp.....",
    "....pppp.pp.....",
    "....bb...pp.....",
    ".........pp.....",
    ".........bbb....",
  ],
  jump: [
    ".....pppppp.....",
    "....pppppppp....",
    "...pp.....bb....",
    "...bb...........",
    "..bbb...........",
    "................",
  ],
  fall: [
    ".....pppppp.....",
    ".....pp..pp.....",
    "....pp....pp....",
    "....bb....bb....",
    "...bbb....bbb...",
    "................",
  ],
};

function heroFrame(legs, recoil) {
  const canvas = canvasOf(18, 19);
  const bob = legs === "run1" || legs === "run3" ? 1 : 0;
  paint(canvas, HERO_LEGS[legs], HERO_COLORS, 0, 12);
  paint(canvas, HERO_TORSO, HERO_COLORS, 0, bob);
  paint(canvas, HERO_ARM, HERO_COLORS, recoil ? 7 : 8, 7 + bob);
  return sprite(outline(canvas));
}

// ── enemies ─────────────────────────────────────────────────────────────────
// Walkers face left (towards a hero coming from the left); the game flips them.
const WALKER_BODY = [
  "................",
  "......rrrrr.....",
  ".....rRRRRRr....",
  "....ryyRRRRr....",
  "....ryyRRRRr....",
  ".....rrrrrr.....",
  "...dd.rrrr.dd...",
  "...ddrrRRrrdd...",
  "....drrRRrrd....",
  ".....rrrrrr.....",
];
const WALKER_LEGS = [
  [
    ".....dd..dd.....",
    "....dd....dd....",
    "....dd....dd....",
    "...mmm....mmm...",
  ],
  [
    ".....dd..dd.....",
    ".....dd..dd.....",
    ".....dd..dd.....",
    "....mmm..mmm....",
  ],
];
const WALKER_COLORS = {
  r: "#d9573b",
  R: "#f39a5a",
  y: "#ffe066",
  d: "#7a2e3a",
  m: "#5a4470",
};
// Gunners are walkers in crimson armour with a shoulder cannon.
const GUNNER_COLORS = {
  ...WALKER_COLORS,
  r: "#b8325a",
  R: "#ec6f86",
  y: "#8ff7ff",
};
const GUNNER_CANNON = ["kkkkkkd", "kgggggd"];

function walkerFrame(colors, legs, cannon) {
  const canvas = canvasOf(18, 16);
  paint(canvas, WALKER_BODY, colors, 1, 1);
  paint(canvas, WALKER_LEGS[legs], colors, 1, 11);
  if (cannon)
    paint(
      canvas,
      GUNNER_CANNON,
      { k: "#3a2a55", g: "#9aa3c0", d: colors.d },
      0,
      7,
    );
  return sprite(outline(canvas));
}

const FLYER_FRAMES = [
  [
    "..................",
    ".ww............ww.",
    "..www........www..",
    "...wwwPPPPPPwww...",
    "....wPPPPPPPPw....",
    ".....PeePPPPP.....",
    ".....PeePPPPP.....",
    "......PPPPPP......",
    "........ss........",
    "........s.........",
  ],
  [
    "..................",
    "..................",
    "..................",
    "......PPPPPP......",
    "....wPPPPPPPPw....",
    "..wwwPeePPPPPwww..",
    ".ww..PeePPPPP..ww.",
    "......PPPPPP......",
    "........ss........",
    "........s.........",
  ],
];
const FLYER_COLORS = {
  P: "#8e3fbf",
  w: "#d08bff",
  e: "#ffe066",
  s: COLORS.rose,
};

// ── the Warden (mini-boss) ──────────────────────────────────────────────────
// Too big for a text grid; painted with rectangles, then outlined.
function wardenFrame(pose) {
  const canvas = canvasOf(58, 46);
  const g = canvas.getContext("2d");
  const rect = (x, y, w, h, color) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  const rust = "#c9503a";
  const light = "#f39a5a";
  const dark = "#6e2738";
  const steel = "#5a4470";
  const pale = "#9aa3c0";
  const crouch = pose === 2 ? 4 : 0;
  const bob = pose === 1 ? 1 : 0;
  const top = 4 + crouch + bob;
  // Legs: thick pistons with knee joints and wide feet.
  const legs =
    pose === 0
      ? [
          [16, 6],
          [34, -2],
        ]
      : pose === 1
        ? [
            [18, 0],
            [34, 0],
          ]
        : [
            [14, 0],
            [38, 0],
          ];
  for (const [x, stride] of legs) {
    const kneeY = 30 + crouch / 2;
    rect(x - stride / 2, kneeY, 6, 44 - kneeY - 2, steel);
    rect(x - stride / 2 + 1, kneeY, 1, 44 - kneeY - 2, pale);
    rect(x - stride / 2 - 1, kneeY - 2, 8, 4, dark);
    rect(x + stride - 3, 41, 11, 4, dark);
    rect(x + stride - 2, 41, 9, 1, steel);
  }
  // Hull.
  rect(8, top + 8, 40, 22, rust);
  rect(10, top + 9, 36, 3, light);
  rect(8, top + 26, 40, 4, dark);
  for (let x = 12; x < 46; x += 6) rect(x, top + 22, 3, 2, dark); // vents
  for (let x = 11; x < 47; x += 8) rect(x, top + 14, 1, 1, light); // rivets
  // Cockpit with the glowing eye.
  rect(18, top, 20, 9, dark);
  rect(20, top + 2, 16, 5, "#2a1630");
  rect(21, top + 3, 7, 3, "#ffe066");
  rect(22, top + 3, 3, 1, "#ffffff");
  // Exhaust stacks at the back.
  rect(46, top - 4, 4, 14, steel);
  rect(46, top - 5, 4, 1, pale);
  rect(51, top, 3, 10, steel);
  // Arm cannon at the front (left).
  rect(2, top + 15, 16, 7, steel);
  rect(3, top + 16, 14, 1, pale);
  rect(0, top + 14, 4, 9, dark);
  rect(1, top + 16, 2, 5, "#2a1630");
  return sprite(outline(canvas));
}

// ── pickups ─────────────────────────────────────────────────────────────────
const GEM = [
  "...a...",
  "..aAa..",
  ".aAwAa.",
  "aAAwAAa",
  ".aAAAa.",
  "..aAa..",
  "...a...",
];
const HEART = [
  ".hh.hh.",
  "hHhhhhh",
  "hhhhhhh",
  ".hhhhh.",
  "..hhh..",
  "...h...",
];

function smallSprite(rows, palette, width, height) {
  const canvas = canvasOf(width, height);
  paint(canvas, rows, palette, 1, 1);
  return sprite(outline(canvas));
}

// ── level pieces ────────────────────────────────────────────────────────────
function groundTile() {
  const canvas = canvasOf(16, 16);
  const g = canvas.getContext("2d");
  const rect = (x, y, w, h, color) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  rect(0, 0, 16, 16, "#3a2a55");
  rect(0, 0, 16, 1, "#f0a070"); // sunset light on the roof edge
  rect(0, 1, 16, 2, "#6b4f86");
  rect(0, 3, 16, 1, "#271c3d");
  rect(15, 3, 1, 13, "#271c3d");
  for (const [x, y] of [
    [2, 6],
    [12, 6],
    [2, 13],
    [12, 13],
  ])
    rect(x, y, 1, 1, "#8a6aa8");
  for (let y = 9; y < 16; y++)
    for (let x = 0; x < 15; x++)
      if ((x + y) % 4 === 0) rect(x, y, 1, 1, "#30234a");
  return canvas;
}

function girderTile() {
  const canvas = canvasOf(16, 7);
  const g = canvas.getContext("2d");
  const rect = (x, y, w, h, color) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  rect(0, 0, 16, 7, "#a8553f");
  rect(0, 0, 16, 1, "#ffd08a");
  rect(0, 1, 16, 1, "#f2a65a");
  rect(0, 6, 16, 1, "#5e2a36");
  for (let i = 0; i < 4; i++) {
    rect(1 + i * 2, 2 + i, 2, 1, "#5e2a36"); // the X brace
    rect(13 - i * 2, 2 + i, 2, 1, "#5e2a36");
  }
  return canvas;
}

// Rooftop clutter behind the action: AC units, vents, masts, a water tank.
function props() {
  const make = (width, height, draw) => {
    const canvas = canvasOf(width, height);
    const g = canvas.getContext("2d");
    draw((x, y, w, h, color) => {
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    });
    return outline(canvas, "#1a1028");
  };
  const body = "#2d2140";
  const lit = "#5b4478";
  return [
    make(22, 15, (r) => {
      r(1, 3, 20, 11, body);
      r(1, 3, 20, 1, lit);
      r(4, 6, 8, 6, "#1d1430");
      r(5, 7, 6, 4, lit);
      r(14, 6, 5, 1, lit);
      r(14, 8, 5, 1, lit);
      r(14, 10, 5, 1, lit);
    }),
    make(10, 20, (r) => {
      r(3, 1, 4, 18, body);
      r(1, 1, 8, 3, body);
      r(1, 1, 8, 1, lit);
      r(3, 4, 1, 15, lit);
    }),
    make(9, 42, (r) => {
      r(4, 2, 1, 39, body);
      r(2, 10, 5, 1, lit);
      r(1, 18, 7, 1, lit);
      r(3, 30, 3, 11, body);
    }),
    make(26, 34, (r) => {
      r(3, 2, 20, 18, body);
      r(3, 2, 20, 2, lit);
      r(5, 6, 1, 12, lit);
      r(1, 1, 24, 2, "#3f2e5a");
      r(5, 20, 2, 13, body);
      r(19, 20, 2, 13, body);
      r(7, 26, 12, 1, body);
    }),
  ];
}

// ── backdrop ────────────────────────────────────────────────────────────────
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** A dithered dusk gradient (banded like real pixel art), plus a few stars. */
export function paintSky(width, height, horizon) {
  const canvas = canvasOf(width, height);
  const g = canvas.getContext("2d");
  const image = g.createImageData(width, height);
  const stops = [
    [0, "#120826"],
    [0.4, "#2a0f46"],
    [0.66, "#5c1d5e"],
    [0.84, "#b23a62"],
    [1, "#ff8a5c"],
  ].map(([at, hex]) => [at, hexToRgb(hex)]);
  const bands = 14;
  const colorAt = (t) => {
    let i = 0;
    while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
    const [a, ca] = stops[i];
    const [b, cb] = stops[i + 1];
    const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
    return ca.map((v, j) => Math.round(v + (cb[j] - v) * k));
  };
  const palette = Array.from({ length: bands + 1 }, (_, i) =>
    colorAt(i / bands),
  );
  for (let y = 0; y < height; y++) {
    const t = Math.min(1, Math.max(0, y / horizon)) * bands;
    const band = Math.floor(t);
    const fraction = t - band;
    for (let x = 0; x < width; x++) {
      const step = fraction * 16 > BAYER[y % 4][x % 4] ? 1 : 0;
      const [r, gr, b] = palette[Math.min(bands, band + step)];
      const i = (y * width + x) * 4;
      image.data[i] = r;
      image.data[i + 1] = gr;
      image.data[i + 2] = b;
      image.data[i + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  const random = rng(7);
  for (let i = 0; i < width / 5; i++) {
    const y = Math.floor(random() * horizon * 0.5);
    g.fillStyle = random() < 0.2 ? "#ffffff" : "#9d86d6";
    g.fillRect(Math.floor(random() * width), y, 1, 1);
  }
  return canvas;
}

/** A synthwave sun: warm gradient with gaps that widen towards the bottom. */
function sun(size = 44) {
  const canvas = canvasOf(size, size);
  const g = canvas.getContext("2d");
  const r = size / 2;
  const top = hexToRgb("#fff1a8");
  const bottom = hexToRgb("#ff5f7a");
  for (let y = 0; y < size; y++) {
    const k = y / size;
    const lower = y - r;
    if (lower > 0 && lower % 6 < 1 + lower / 7) continue;
    const c = top.map((v, j) => Math.round(v + (bottom[j] - v) * k));
    g.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
    for (let x = 0; x < size; x++)
      if ((x - r + 0.5) ** 2 + (y - r + 0.5) ** 2 <= r * r)
        g.fillRect(x, y, 1, 1);
  }
  return canvas;
}

/** A tileable mountain ridge: sums of whole-period sines, drawn in columns. */
function mountains(width = 480, height = 64) {
  const canvas = canvasOf(width, height);
  const g = canvas.getContext("2d");
  const tau = (Math.PI * 2) / width;
  for (let x = 0; x < width; x++) {
    const h = Math.round(
      34 +
        Math.sin(x * tau * 2) * 12 +
        Math.sin(x * tau * 5 + 1) * 7 +
        Math.sin(x * tau * 13 + 2) * 2.5,
    );
    g.fillStyle = "#3d1a52";
    g.fillRect(x, height - h, 1, h);
    g.fillStyle = "#8a3a6e"; // rim light from the sun
    g.fillRect(x, height - h, 1, 1);
  }
  return canvas;
}

/** Wispy cloud streaks across the sun. */
function clouds(width = 520, height = 30) {
  const canvas = canvasOf(width, height);
  const g = canvas.getContext("2d");
  const random = rng(11);
  for (let i = 0; i < 9; i++) {
    const y = Math.floor(random() * (height - 3));
    const x = Math.floor(random() * width);
    const w = 30 + Math.floor(random() * 70);
    g.fillStyle = random() < 0.5 ? "#6a2a6a" : "#8a3a72";
    for (let dx = 0; dx < w; dx++) g.fillRect((x + dx) % width, y, 1, 2);
    g.fillStyle = "#c05a7a";
    for (let dx = 6; dx < w - 10; dx++) g.fillRect((x + dx) % width, y, 1, 1);
  }
  return canvas;
}

/** A tileable band of buildings with lit windows and rooftop details. */
function skyline(seed, width, height, body, rim, windows, minH, maxH) {
  const canvas = canvasOf(width, height);
  const g = canvas.getContext("2d");
  const random = rng(seed);
  const rect = (x, y, w, h, color) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  let x = 0;
  while (x < width - 6) {
    const w = Math.min(width - x, 14 + Math.floor(random() * 22));
    const h = minH + Math.floor(random() * (maxH - minH));
    const top = height - h;
    rect(x, top, w, h, body);
    rect(x, top, w, 1, rim);
    rect(x, top, 1, h, rim);
    if (random() < 0.35) rect(x + Math.floor(w / 2), top - 7, 1, 7, body); // antenna
    if (random() < 0.25) rect(x + 2, top - 3, 5, 3, body); // roof box
    for (let wy = top + 4; wy < height - 3; wy += 5)
      for (let wx = x + 3; wx < x + w - 3; wx += 4)
        if (random() < 0.3)
          rect(wx, wy, 2, 2, windows[Math.floor(random() * windows.length)]);
    x += w + Math.floor(random() * 4);
  }
  return canvas;
}

// ── everything, painted once ────────────────────────────────────────────────
const legPoses = Object.keys(HERO_LEGS);
export const ART = {
  hero: Object.fromEntries(
    legPoses.map((legs) => [
      legs,
      { aim: heroFrame(legs, false), recoil: heroFrame(legs, true) },
    ]),
  ),
  walker: [walkerFrame(WALKER_COLORS, 0), walkerFrame(WALKER_COLORS, 1)],
  gunner: [
    walkerFrame(GUNNER_COLORS, 0, true),
    walkerFrame(GUNNER_COLORS, 1, true),
  ],
  flyer: FLYER_FRAMES.map((rows) => {
    const canvas = canvasOf(20, 12);
    paint(canvas, rows, FLYER_COLORS, 1, 1);
    return sprite(outline(canvas));
  }),
  warden: [wardenFrame(0), wardenFrame(1), wardenFrame(2)],
  gem: smallSprite(GEM, { a: "#e0952e", A: COLORS.gold, w: "#fff7d6" }, 9, 9),
  heart: smallSprite(HEART, { h: "#ff4f6a", H: "#ffc2cc" }, 9, 8),
  heartEmpty: smallSprite(HEART, { h: "#3a2a55", H: "#4b3a6a" }, 9, 8),
  ground: groundTile(),
  girder: girderTile(),
  props: props(),
  sun: sun(),
  mountains: mountains(),
  clouds: clouds(),
  skylineFar: skyline(
    3,
    420,
    80,
    "#2a1240",
    "#4a2a64",
    ["#7a3a6a", "#a8506a"],
    22,
    64,
  ),
  skylineNear: skyline(
    5,
    380,
    64,
    "#190c2a",
    "#3a1f4f",
    ["#ffb35c", "#ffd98a", "#ff7a59"],
    14,
    44,
  ),
};
