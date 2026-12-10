// Crystal Keep: the three.js world. Everything visual lives here; the rules
// in main.js only move these objects around.
//
//  - one low-poly palette, flat shading, a warm key light whose shadow map
//    is redrawn only when the static scene changes; movers get blob shadows
//  - an orthographic isometric camera fitted to the free screen area
//  - shared geometries and materials; enemies, shots and particles are pooled

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { COLS, ROWS, KEEP_TILE, TREES, ROCKS } from "./data.js";

export const canvas = document.getElementById("game");

/** Grid (col, row) to world x/z: the board is centred on the origin. */
export const tileX = (col) => col - (COLS - 1) / 2;
export const tileZ = (row) => row - (ROWS - 1) / 2;

// ── renderer, scene, lights ────────────────────────────────────────────────
/** The renderer, or null when WebGL is unavailable (main.js shows a message). */
export const renderer = (() => {
  try {
    const result = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true, // the CSS gradient behind the canvas is the sky
    });
    result.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    result.shadowMap.enabled = true;
    result.shadowMap.type = THREE.PCFShadowMap;
    // Only the static scene casts shadows, so redraw the shadow map on demand.
    result.shadowMap.autoUpdate = false;
    result.toneMapping = THREE.ACESFilmicToneMapping;
    result.toneMappingExposure = 1.05;
    return result;
  } catch {
    return null;
  }
})();

export const scene = new THREE.Scene();

let shadowTime = 0.5;
/** Redraw shadows for `seconds` (towers built, popping or removed). */
export function refreshShadows(seconds = 0.1) {
  shadowTime = Math.max(shadowTime, seconds);
}
export function tickShadows(dt) {
  if (shadowTime <= 0 || !renderer) return;
  shadowTime -= dt;
  renderer.shadowMap.needsUpdate = true;
}
export const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 80);

scene.add(new THREE.HemisphereLight(0xffeedd, 0x3b3f6b, 1.25));
const sun = new THREE.DirectionalLight(0xffd7a8, 2.3);
sun.position.set(-6, 12, 7);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, {
  left: -9,
  right: 9,
  top: 9,
  bottom: -9,
  near: 1,
  far: 40,
});
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.02;
scene.add(sun);
const rim = new THREE.DirectionalLight(0x8fb4ff, 0.7);
rim.position.set(6, 5, -8);
scene.add(rim);

// Flat-shaded Lambert materials: the low-poly look, and cheap enough per pixel
// for phones (and for software rendering in the playtest).
const mat = (color, extra = {}) =>
  new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra });
const glow = (color, intensity = 1.2) =>
  mat(color, { emissive: color, emissiveIntensity: intensity });

/** A mesh that casts and receives shadows. */
function solid(geometry, material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ── board ──────────────────────────────────────────────────────────────────
/** Builds the plateau, grass and road tiles, scenery and the keep. */
export function buildBoard(pathCells) {
  const width = COLS + 0.7;
  const depth = ROWS + 0.7;
  // Layered plateau: soil over stone, like a diorama.
  const soil = solid(
    new THREE.BoxGeometry(width, 0.5, depth),
    mat(0x7a5236),
    0,
    -0.4,
    0,
  );
  const stone = solid(
    new THREE.BoxGeometry(width - 0.25, 0.9, depth - 0.25),
    mat(0x4b4a66),
    0,
    -1.05,
    0,
  );
  scene.add(soil, stone);

  const grass = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.94, 0.2, 0.94),
    mat(0xffffff),
    COLS * ROWS,
  );
  const road = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.14, 1),
    mat(0xffffff),
    COLS * ROWS,
  );
  grass.receiveShadow = road.receiveShadow = true;
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  let grassCount = 0;
  let roadCount = 0;
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++) {
      const n = Math.sin(col * 12.9 + row * 78.2) * 43758.5;
      const noise = n - Math.floor(n); // stable per-tile variation
      if (pathCells.has(`${col},${row}`)) {
        matrix.makeTranslation(tileX(col), -0.13, tileZ(row));
        road.setMatrixAt(roadCount, matrix);
        road.setColorAt(
          roadCount++,
          color.setHSL(0.085, 0.5, 0.56 + noise * 0.06),
        );
      } else {
        matrix.makeTranslation(tileX(col), -0.1, tileZ(row));
        grass.setMatrixAt(grassCount, matrix);
        const checker = (col + row) % 2 ? 0.03 : 0;
        grass.setColorAt(
          grassCount++,
          color.setHSL(
            0.26 + noise * 0.05,
            0.55,
            0.36 + checker + noise * 0.04,
          ),
        );
      }
    }
  grass.count = grassCount;
  road.count = roadCount;
  scene.add(grass, road);

  // The road runs on off the top edge, into the gate the enemies come from.
  const lip = solid(
    new THREE.BoxGeometry(1, 0.14, 0.4),
    mat(0xc9a77a),
    tileX(1),
    -0.13,
    tileZ(0) - 0.62,
  );
  scene.add(lip, makeGate(tileX(1), tileZ(0) - 0.55));

  for (const [col, row] of TREES)
    scene.add(makeTree(tileX(col), tileZ(row), (col * 7 + row) % 3));
  for (const [col, row] of ROCKS) scene.add(makeRock(tileX(col), tileZ(row)));
  // Small flowers scattered on free grass for life.
  const flowers = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(0.05, 0),
    mat(0xffffff),
    40,
  );
  let flowerCount = 0;
  for (let i = 0; i < 40; i++) {
    const col = (i * 5 + 3) % COLS;
    const row = (i * 7 + 1) % ROWS;
    if (pathCells.has(`${col},${row}`)) continue;
    matrix.makeTranslation(
      tileX(col) + ((i * 37) % 7) / 10 - 0.3,
      0.03,
      tileZ(row) + ((i * 53) % 7) / 10 - 0.3,
    );
    flowers.setMatrixAt(flowerCount, matrix);
    flowers.setColorAt(
      flowerCount++,
      color.set([0xfff3b0, 0xff9ecf, 0xffffff][i % 3]),
    );
  }
  flowers.count = flowerCount;
  scene.add(flowers);
}

function makeGate(x, z) {
  const gate = new THREE.Group();
  const stoneMat = mat(0x6d6a86);
  gate.add(
    solid(new THREE.BoxGeometry(0.22, 0.9, 0.3), stoneMat, -0.55, 0.38, 0),
  );
  gate.add(
    solid(new THREE.BoxGeometry(0.22, 0.9, 0.3), stoneMat, 0.55, 0.38, 0),
  );
  gate.add(solid(new THREE.BoxGeometry(1.4, 0.2, 0.36), stoneMat, 0, 0.9, 0));
  const portal = new THREE.Mesh(
    new THREE.PlaneGeometry(0.88, 0.8),
    new THREE.MeshBasicMaterial({ color: 0x2a0d3d }),
  );
  portal.position.set(0, 0.4, -0.02);
  gate.add(portal);
  gate.position.set(x, -0.06, z);
  return gate;
}

function makeTree(x, z, variant) {
  const tree = new THREE.Group();
  tree.add(
    solid(
      new THREE.CylinderGeometry(0.06, 0.09, 0.35, 5),
      mat(0x6b4226),
      0,
      0.17,
      0,
    ),
  );
  const leaf = mat([0x2f8f5b, 0x3b9e4f, 0x2a7d63][variant]);
  tree.add(solid(new THREE.ConeGeometry(0.36, 0.6, 6), leaf, 0, 0.55, 0));
  tree.add(solid(new THREE.ConeGeometry(0.27, 0.5, 6), leaf, 0, 0.85, 0));
  tree.position.set(x, 0, z);
  tree.rotation.y = variant;
  return tree;
}

function makeRock(x, z) {
  const rock = solid(
    new THREE.DodecahedronGeometry(0.32, 0),
    mat(0x8b8aa3),
    x,
    0.12,
    z,
  );
  rock.scale.set(1.1, 0.7, 0.9);
  rock.rotation.set(0.3, 0.8, 0.1);
  return rock;
}

// ── the keep: a floating crystal the player defends ────────────────────────
export const keep = new THREE.Group();
{
  const stoneMat = mat(0xd8cfc0);
  keep.add(
    solid(new THREE.CylinderGeometry(0.46, 0.5, 0.22, 8), stoneMat, 0, 0.11, 0),
  );
  keep.add(
    solid(new THREE.CylinderGeometry(0.3, 0.38, 0.2, 8), stoneMat, 0, 0.32, 0),
  );
  const crystal = solid(
    new THREE.OctahedronGeometry(0.36, 0),
    glow(0xff4f9a, 0.7),
  );
  crystal.scale.set(1, 1.75, 1);
  crystal.position.y = 1.0;
  crystal.name = "crystal";
  keep.add(crystal);
  // A soft halo on the ground instead of a point light (cheaper per pixel).
  const halo = new THREE.Mesh(
    new THREE.CircleGeometry(0.9, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xff4f9a,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    }),
  );
  halo.position.y = 0.02;
  keep.add(halo);
  keep.position.set(tileX(KEEP_TILE[0]), 0, tileZ(KEEP_TILE[1]));
  scene.add(keep);
}
export const keepCrystal = keep.getObjectByName("crystal");

// ── towers ─────────────────────────────────────────────────────────────────
const towerParts = {
  base: new THREE.CylinderGeometry(0.36, 0.42, 0.34, 6),
  baseMat: mat(0xc9c1b4),
  trim: new THREE.CylinderGeometry(0.39, 0.39, 0.06, 6),
  pip: new THREE.BoxGeometry(0.07, 0.07, 0.07),
  pipMat: glow(0xffd166, 0.8),
};

/** A tower mesh; `head` turns to aim, `gem` glows brighter per level. */
export function makeTower(type) {
  const tower = new THREE.Group();
  const accent = { bolt: 0x2fd3ff, mortar: 0xff8a2b, frost: 0x9fc4ff }[type];
  tower.add(solid(towerParts.base, towerParts.baseMat, 0, 0.17, 0));
  tower.add(solid(towerParts.trim, mat(accent), 0, 0.3, 0));
  const head = new THREE.Group();
  head.position.y = 0.34;
  tower.add(head);
  let gem;
  if (type === "bolt") {
    head.add(
      solid(
        new THREE.CylinderGeometry(0.2, 0.24, 0.2, 6),
        mat(0x3d4a6b),
        0,
        0.1,
        0,
      ),
    );
    head.add(
      solid(
        new THREE.BoxGeometry(0.07, 0.07, 0.42),
        mat(0x2b3450),
        -0.08,
        0.12,
        0.2,
      ),
    );
    head.add(
      solid(
        new THREE.BoxGeometry(0.07, 0.07, 0.42),
        mat(0x2b3450),
        0.08,
        0.12,
        0.2,
      ),
    );
    gem = solid(
      new THREE.OctahedronGeometry(0.11, 0),
      glow(accent, 1.1),
      0,
      0.33,
      0,
    );
  } else if (type === "mortar") {
    head.add(
      solid(
        new THREE.CylinderGeometry(0.26, 0.28, 0.16, 8),
        mat(0x5a4b46),
        0,
        0.08,
        0,
      ),
    );
    const barrel = solid(
      new THREE.CylinderGeometry(0.13, 0.16, 0.42, 8),
      mat(0x3b3434),
      0,
      0.26,
      0.06,
    );
    barrel.rotation.x = 0.7;
    head.add(barrel);
    gem = solid(
      new THREE.TorusGeometry(0.14, 0.035, 5, 10),
      glow(accent, 1),
      0,
      0.38,
      0.17,
    );
    gem.rotation.x = 0.7 + Math.PI / 2;
  } else {
    head.add(
      solid(
        new THREE.CylinderGeometry(0.1, 0.22, 0.5, 6),
        mat(0xe6eeff),
        0,
        0.25,
        0,
      ),
    );
    gem = solid(
      new THREE.OctahedronGeometry(0.15, 0),
      glow(accent, 1.2),
      0,
      0.72,
      0,
    );
    gem.scale.y = 1.5;
  }
  head.add(gem);
  const pips = [];
  for (let i = 0; i < 3; i++) {
    const pip = new THREE.Mesh(towerParts.pip, towerParts.pipMat);
    const angle = Math.PI / 2 + (i - 1) * 0.45;
    pip.position.set(Math.cos(angle) * 0.4, 0.22, Math.sin(angle) * 0.4);
    pip.visible = false;
    tower.add(pip);
    pips.push(pip);
  }
  tower.userData = { head, gem, pips };
  scene.add(tower);
  return tower;
}

export function setTowerLevel(tower, level) {
  const { gem, pips } = tower.userData;
  pips.forEach((pip, i) => (pip.visible = i < level));
  gem.material.emissiveIntensity = 0.8 + level * 0.5;
  tower.userData.size = 1 + level * 0.08;
}

// ── enemies ────────────────────────────────────────────────────────────────
function eyes(x, y, z, r, color) {
  const left = new THREE.SphereGeometry(r, 6, 4).translate(-x, y, z);
  const right = new THREE.SphereGeometry(r, 6, 4).translate(x, y, z);
  return {
    geometry: mergeGeometries([left, right]),
    material: new THREE.MeshBasicMaterial({ color }),
  };
}
const enemyLooks = {
  grunt: {
    body: new THREE.IcosahedronGeometry(0.29, 0),
    extra: eyes(0.1, 0.08, 0.24, 0.055, 0x1c1530),
    y: 0.26,
    squash: 0.85,
  },
  runner: {
    body: new THREE.ConeGeometry(0.2, 0.42, 5).rotateX(Math.PI / 2),
    extra: eyes(0.07, 0.06, 0.1, 0.04, 0x1c1530),
    y: 0.2,
    squash: 1,
  },
  brute: {
    body: new THREE.BoxGeometry(0.5, 0.42, 0.46),
    // A steel crest and shoulder plates mark the armored foe.
    extra: {
      geometry: mergeGeometries([
        new THREE.BoxGeometry(0.08, 0.12, 0.5).translate(0, 0.26, 0),
        new THREE.BoxGeometry(0.14, 0.14, 0.3).translate(-0.29, 0.12, 0),
        new THREE.BoxGeometry(0.14, 0.14, 0.3).translate(0.29, 0.12, 0),
        new THREE.BoxGeometry(0.3, 0.05, 0.04).translate(0, 0.07, 0.24),
      ]),
      material: mat(0x4a5578),
    },
    y: 0.25,
    squash: 1,
  },
  boss: {
    body: new THREE.DodecahedronGeometry(0.5, 0),
    extra: {
      geometry: mergeGeometries([
        new THREE.ConeGeometry(0.1, 0.4, 5)
          .rotateZ(0.5)
          .translate(-0.3, 0.45, 0),
        new THREE.ConeGeometry(0.1, 0.4, 5)
          .rotateZ(-0.5)
          .translate(0.3, 0.45, 0),
      ]),
      material: mat(0xf3e6c8),
    },
    y: 0.5,
    squash: 0.95,
  },
};
// Moving things get a soft blob shadow instead of a shadow-map pass per frame.
const blobGeometry = new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2);
const blobMaterial = new THREE.MeshBasicMaterial({
  color: 0x1a1030,
  transparent: true,
  opacity: 0.32,
  depthWrite: false,
});
const barGeometry = new THREE.PlaneGeometry(1, 0.09);
const barFillGeometry = new THREE.PlaneGeometry(1, 0.09).translate(0.5, 0, 0);
const barBackMaterial = new THREE.MeshBasicMaterial({
  color: 0x1a1426,
  depthTest: false,
  transparent: true,
  opacity: 0.8,
});

/** An enemy mesh with its own material (for hit flashes) and a health bar. */
export function makeEnemy(type, color) {
  const look = enemyLooks[type];
  const root = new THREE.Group();
  const body = new THREE.Mesh(
    look.body,
    mat(color, { emissive: 0xffffff, emissiveIntensity: 0 }),
  );
  body.position.y = look.y;
  body.scale.y = look.squash;
  body.add(new THREE.Mesh(look.extra.geometry, look.extra.material));
  const blob = new THREE.Mesh(blobGeometry, blobMaterial);
  blob.position.y = 0.015;
  blob.scale.setScalar(look.y * 1.15);
  root.add(body, blob);
  const width = type === "boss" ? 0.9 : 0.5;
  const bar = new THREE.Group();
  const back = new THREE.Mesh(barGeometry, barBackMaterial);
  back.scale.set(width + 0.06, 1.6, 1);
  // Both bar parts are transparent so renderOrder alone decides which is on top.
  const fill = new THREE.Mesh(
    barFillGeometry,
    new THREE.MeshBasicMaterial({
      color: 0x6dff8a,
      depthTest: false,
      transparent: true,
    }),
  );
  fill.position.x = -width / 2;
  fill.userData.width = width;
  back.renderOrder = 10;
  fill.renderOrder = 11;
  bar.add(back, fill);
  bar.position.y = look.y * 2 + 0.28;
  root.add(bar);
  root.userData = { body, bar, fill, baseY: look.y, squash: look.squash };
  scene.add(root);
  return root;
}

// ── projectiles ────────────────────────────────────────────────────────────
const shotLooks = {
  bolt: [
    new THREE.CapsuleGeometry(0.035, 0.22, 2, 5).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x9ff4ff }),
  ],
  mortar: [new THREE.IcosahedronGeometry(0.1, 0), glow(0xff8a2b, 0.9)],
  frost: [
    new THREE.OctahedronGeometry(0.08, 0),
    new THREE.MeshBasicMaterial({ color: 0xd8ecff }),
  ],
};
export function makeShot(type) {
  const mesh = new THREE.Mesh(...shotLooks[type]);
  scene.add(mesh);
  return mesh;
}

// ── particles: one instanced mesh, coloured per instance ───────────────────
const MAX_PARTICLES = 420;
const particleMesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.MeshBasicMaterial({ color: 0xffffff }),
  MAX_PARTICLES,
);
particleMesh.frustumCulled = false;
scene.add(particleMesh);
const particles = Array.from({ length: MAX_PARTICLES }, () => ({
  life: 0,
  max: 1,
  size: 0.1,
  gravity: 0,
  pos: new THREE.Vector3(),
  vel: new THREE.Vector3(),
}));
let nextParticle = 0;
const tmpColor = new THREE.Color();
const tmpMatrix = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const spin = new THREE.Euler();

/** Bursts `count` particles from (x, y, z). */
export function burst(
  x,
  y,
  z,
  color,
  count,
  { speed = 2, up = 1.5, size = 0.09, life = 0.6, gravity = 6 } = {},
) {
  for (let i = 0; i < count; i++) {
    const index = nextParticle;
    const p = particles[index];
    nextParticle = (nextParticle + 1) % MAX_PARTICLES;
    const angle = Math.random() * Math.PI * 2;
    const s = speed * (0.4 + Math.random() * 0.6);
    p.pos.set(x, y, z);
    p.vel.set(
      Math.cos(angle) * s,
      up * (0.5 + Math.random()),
      Math.sin(angle) * s,
    );
    p.life = p.max = life * (0.6 + Math.random() * 0.6);
    p.size = size * (0.6 + Math.random() * 0.8);
    p.gravity = gravity;
    particleMesh.setColorAt(
      index,
      tmpColor.set(color).offsetHSL(0, 0, (Math.random() - 0.5) * 0.15),
    );
  }
  particleMesh.instanceColor.needsUpdate = true;
}
// Prime instanceColor so it exists before the first burst.
particleMesh.setColorAt(0, tmpColor.set(0xffffff));

/** Moves particles (each fixed step). */
export function updateParticles(dt) {
  for (const p of particles) {
    if (p.life <= 0) continue;
    p.life -= dt;
    p.vel.y -= p.gravity * dt;
    p.pos.addScaledVector(p.vel, dt);
    if (p.pos.y < 0.02) {
      p.pos.y = 0.02;
      p.vel.multiplyScalar(0.5);
      p.vel.y = Math.abs(p.vel.y) * 0.3;
    }
  }
}
/** Writes the instance matrices (once per rendered frame). */
export function drawParticles(time) {
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const p = particles[i];
    const s = p.life > 0 ? p.size * Math.min(1, (p.life / p.max) * 1.6) : 0;
    tmpQuat.setFromEuler(spin.set(time * 3 + i, time * 2 + i, 0));
    tmpMatrix.compose(p.pos, tmpQuat, tmpScale.set(s, s, s));
    particleMesh.setMatrixAt(i, tmpMatrix);
  }
  particleMesh.instanceMatrix.needsUpdate = true;
}
export function clearParticles() {
  for (const p of particles) p.life = 0;
}

// ── shock rings (explosions, builds, frost pulses) ─────────────────────────
const ringGeometry = new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2);
const rings = Array.from({ length: 10 }, () => {
  const mesh = new THREE.Mesh(
    ringGeometry,
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.visible = false;
  mesh.userData = { life: 0, max: 1, radius: 1 };
  scene.add(mesh);
  return mesh;
});
export function ring(x, z, color, radius, life = 0.4) {
  const mesh = rings.find((r) => !r.visible) || rings[0];
  mesh.visible = true;
  mesh.position.set(x, 0.05, z);
  mesh.material.color.set(color);
  Object.assign(mesh.userData, { life, max: life, radius });
}
export function updateRings(dt) {
  for (const mesh of rings) {
    if (!mesh.visible) continue;
    const data = mesh.userData;
    data.life -= dt;
    if (data.life <= 0) {
      mesh.visible = false;
      continue;
    }
    const t = 1 - data.life / data.max;
    const s = data.radius * (0.2 + 0.8 * (1 - (1 - t) ** 3));
    mesh.scale.set(s, 1, s);
    mesh.material.opacity = 0.8 * (1 - t);
  }
}

// ── selection cursor and range circle ──────────────────────────────────────
export const cursor = new THREE.Mesh(
  new THREE.RingGeometry(0.6, 0.7, 4, 1, Math.PI / 4).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  }),
);
cursor.visible = false;
scene.add(cursor);
export const hover = new THREE.Mesh(
  cursor.geometry,
  new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  }),
);
hover.visible = false;
scene.add(hover);
export const rangeCircle = new THREE.Group();
{
  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
    }),
  );
  const edge = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    }),
  );
  rangeCircle.add(fill, edge);
  rangeCircle.position.y = 0.03;
  rangeCircle.visible = false;
  scene.add(rangeCircle);
}

// ── camera fitting and picking ─────────────────────────────────────────────
// The board's bounding box: plateau, the gate beyond the top edge, tall props.
const corners = [];
for (const x of [-(COLS + 0.7) / 2, (COLS + 0.7) / 2])
  for (const z of [-ROWS / 2 - 0.9, (ROWS + 0.7) / 2])
    for (const y of [-1.5, 1.1]) corners.push(new THREE.Vector3(x, y, z));
const point = new THREE.Vector3();

/**
 * Points the isometric camera and fits the board into the free part of the
 * screen (`free` = CSS pixel rectangle not covered by the HUD and the dock).
 * Portrait looks down the board's long side; landscape turns it sideways.
 */
export function fitCamera(width, height, free, landscape) {
  renderer?.setSize(width, height, false);
  // Portrait is limited by width, so look down more steeply to use the height.
  const yaw = landscape ? -Math.PI / 2 + 0.26 : 0.16;
  const elevation = landscape ? 0.86 : 1.1;
  camera.position.set(
    Math.sin(yaw) * Math.cos(elevation) * 30,
    Math.sin(elevation) * 30,
    Math.cos(yaw) * Math.cos(elevation) * 30,
  );
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const corner of corners) {
    point.copy(corner).applyMatrix4(camera.matrixWorldInverse);
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const scale = Math.max(
    (maxX - minX) / free.width,
    (maxY - minY) / free.height,
  ); // world units per pixel
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const anchorX = free.left + free.width / 2;
  const anchorY = free.top + free.height / 2;
  camera.left = centerX - anchorX * scale;
  camera.right = camera.left + width * scale;
  camera.top = centerY + anchorY * scale;
  camera.bottom = camera.top - height * scale;
  camera.updateProjectionMatrix();
}

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

/** Screen point (CSS px) to grid tile, or null when off the board. */
export function pickTile(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  ndc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  if (!raycaster.ray.intersectPlane(ground, point)) return null;
  const col = Math.round(point.x + (COLS - 1) / 2);
  const row = Math.round(point.z + (ROWS - 1) / 2);
  return col >= 0 && col < COLS && row >= 0 && row < ROWS ? { col, row } : null;
}

/** World point to CSS pixels, for floating numbers. */
export function toScreen(x, y, z, out) {
  point.set(x, y, z).project(camera);
  out.x = ((point.x + 1) / 2) * canvas.clientWidth;
  out.y = ((1 - point.y) / 2) * canvas.clientHeight;
  return out;
}
