// Crystal Keep: the rules as data. Tweak balance here, not in the game code.

export const COLS = 8;
export const ROWS = 12;
export const START_GOLD = 130;
export const START_LIVES = 20;
export const SELL_REFUND = 0.7;
export const BREAK_SECONDS = 12; // countdown to the next wave after a wave is cleared

// The road, as grid waypoints (column, row). It enters above row 0 and ends
// at the keep on the last tile; enemies walk the straight lines between them.
export const WAYPOINTS = [
  [1, -1.05],
  [1, 2],
  [6, 2],
  [6, 5],
  [1, 5],
  [1, 8],
  [6, 8],
  [6, 10.55],
];
export const KEEP_TILE = [6, 11];

// Scenery that blocks building: a little puzzle in where towers can go.
export const TREES = [
  [7, 0],
  [0, 10],
  [7, 6],
  [3, 0],
  [0, 3],
];
export const ROCKS = [
  [4, 7],
  [0, 11],
];

// Three towers, three levels each. `cost` is the price of that level.
export const TOWERS = {
  bolt: {
    key: "1",
    name: "Bolt",
    role: "Rapid",
    color: "#5ee7ff",
    levels: [
      { cost: 50, damage: 8, rate: 0.32, range: 2.3 },
      { cost: 55, damage: 14, rate: 0.27, range: 2.5 },
      { cost: 90, damage: 21, rate: 0.22, range: 2.7 },
    ],
  },
  mortar: {
    key: "2",
    name: "Mortar",
    role: "Splash",
    color: "#ff9a3c",
    levels: [
      { cost: 80, damage: 30, rate: 1.7, range: 2.9, splash: 1.05 },
      { cost: 85, damage: 52, rate: 1.55, range: 3.1, splash: 1.2 },
      { cost: 130, damage: 90, rate: 1.4, range: 3.3, splash: 1.35 },
    ],
  },
  frost: {
    key: "3",
    name: "Frost",
    role: "Slow",
    color: "#a9c8ff",
    levels: [
      { cost: 60, damage: 4, rate: 0.8, range: 2.1, slow: 0.4, slowTime: 1.6 },
      { cost: 60, damage: 7, rate: 0.7, range: 2.3, slow: 0.5, slowTime: 1.9 },
      {
        cost: 100,
        damage: 12,
        rate: 0.6,
        range: 2.5,
        slow: 0.6,
        slowTime: 2.2,
      },
    ],
  },
};
export const TOWER_TYPES = ["bolt", "mortar", "frost"];

// Armor is subtracted from every hit (at least a quarter of the hit lands),
// so fast small hits are weak against brutes and the splash mortar shines.
export const ENEMIES = {
  grunt: {
    name: "Grunt",
    hp: 42,
    speed: 1.15,
    armor: 0,
    gold: 5,
    points: 10,
    lives: 1,
    color: "#ff6b4a",
  },
  runner: {
    name: "Runner",
    hp: 24,
    speed: 2.1,
    armor: 0,
    gold: 4,
    points: 10,
    lives: 1,
    color: "#ffd23f",
  },
  brute: {
    name: "Brute",
    hp: 125,
    speed: 0.72,
    armor: 7,
    gold: 11,
    points: 25,
    lives: 2,
    color: "#8fa3c8",
  },
  boss: {
    name: "Warlord",
    hp: 2600,
    speed: 0.48,
    armor: 5,
    gold: 120,
    points: 300,
    lives: 10,
    color: "#b26bff",
  },
};

// Each wave is a list of groups: `count` enemies, `gap` seconds apart,
// starting `delay` seconds after the wave is called.
export const WAVES = [
  [{ type: "grunt", count: 8, gap: 1.0 }],
  [
    { type: "grunt", count: 10, gap: 0.8 },
    { type: "runner", count: 4, gap: 0.6, delay: 5 },
  ],
  [
    { type: "runner", count: 12, gap: 0.45 },
    { type: "grunt", count: 6, gap: 0.9, delay: 3 },
  ],
  [
    { type: "brute", count: 4, gap: 1.6 },
    { type: "grunt", count: 10, gap: 0.7, delay: 2 },
  ],
  [
    { type: "runner", count: 16, gap: 0.35 },
    { type: "brute", count: 5, gap: 1.4, delay: 4 },
  ],
  [
    { type: "brute", count: 8, gap: 1.1 },
    { type: "grunt", count: 12, gap: 0.6, delay: 1 },
  ],
  [
    { type: "runner", count: 22, gap: 0.3 },
    { type: "brute", count: 8, gap: 1.0, delay: 3 },
  ],
  [
    { type: "grunt", count: 10, gap: 0.6 },
    { type: "brute", count: 6, gap: 1.2, delay: 2 },
    { type: "boss", count: 1, gap: 1, delay: 9 },
  ],
];

// Enemies get tougher each wave.
export const hpScale = (wave) => 1 + 0.36 * (wave - 1);
