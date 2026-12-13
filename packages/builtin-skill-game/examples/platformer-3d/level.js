// The floating-island level: sky, scenery and the playable pieces.
//
// Everything is procedural: islands are a grass cap, a soil band and a jagged
// rock cone; platforms are boxes with a glowing trim. Static islands, moving
// platforms, an elevator and crumbling tiles all get Rapier colliders here;
// main.js moves the kinematic ones and runs the rules.

import * as THREE from "three";

export const PALETTE = {
  skyTop: 0x5468d4,
  horizon: 0xf7b49c,
  skyBottom: 0x3b2a6a,
  grass: 0x86d67a,
  grassDark: 0x6cc46a,
  soil: 0xc9785f,
  rock: 0x7b5b93,
  gem: 0x5ff3ff,
  blossom: 0xff9fbf,
  sun: 0xffd2a6,
};

// ── level layout ─────────────────────────────────────────────────────────────
// Positions are the top surface of each piece. The course runs along -z.
export const SPAWN = new THREE.Vector3(0, 0, 0.6);
export const GEMS_NEEDED = 7;

const ISLANDS = [
  {
    x: 0,
    y: 0,
    z: 0,
    r: 4.2,
    trees: [
      [2.7, 1.8],
      [-2.7, 2.5],
      [3.0, -2.0],
    ],
  },
  { x: 0.5, y: 0.9, z: -8.6, r: 2.2, trees: [] },
  {
    x: 0,
    y: 1.6,
    z: -20,
    r: 3.4,
    trees: [
      [2.2, 0.9, "pine"],
      [-2.3, -1.0, "pine"],
    ],
  },
  {
    x: 0,
    y: 2.4,
    z: -38.6,
    r: 3.5,
    trees: [
      [1.6, 2.2],
      [2.4, -1.4, "pine"],
    ],
  },
  { x: -6.4, y: 6.4, z: -45, r: 2.1, trees: [] },
  {
    x: 0,
    y: 3.2,
    z: -56,
    r: 4.4,
    trees: [
      [-3.2, 1.0, "pine"],
      [3.3, 0.6],
      [-2.9, -2.4],
    ],
  },
];
// Moving platforms: `axis` and `amp` describe the path around the base point.
const MOVERS = [
  { x: 0, y: 1.2, z: -13.7, axis: [1, 0, 0], amp: 2.6, speed: 0.9, size: 2.6 },
  {
    x: -6.4,
    y: 4.2,
    z: -38.6,
    axis: [0, 1, 0],
    amp: 2.1,
    speed: 0.7,
    size: 2.4,
    lift: true,
  },
  { x: 0, y: 2.8, z: -47, axis: [0, 0, 1], amp: 2.5, speed: 0.8, size: 2.6 },
];
const CRUMBLES = [
  { x: 0, y: 2.0, z: -25.6 },
  { x: 1.2, y: 2.0, z: -29.0 },
  { x: -0.6, y: 2.0, z: -32.4 },
];
const GEMS = [
  [0, 0.9, -2.0],
  [0.5, 1.8, -8.6],
  [-2.6, 2.1, -13.7],
  [-1.8, 2.5, -19.2],
  [1.8, 2.5, -21.0],
  [1.2, 2.9, -29.0],
  [2.2, 3.3, -38.4],
  [-7.0, 7.3, -44.6],
  [-5.6, 7.3, -45.6],
  [0, 4.7, -47],
];
export const PORTAL = new THREE.Vector3(0, 3.2, -58.4);

// Deterministic randomness so the scenery is the same on every load.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = seeded(824);

const standard = (color, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
const MATERIALS = {
  grass: standard(PALETTE.grass),
  soil: standard(PALETTE.soil),
  rock: standard(PALETTE.rock, { flatShading: true }),
  trunk: standard(0x8a5a4a),
  blossom: standard(PALETTE.blossom, { flatShading: true }),
  pine: standard(0x3fae8f, { flatShading: true }),
  tuft: standard(PALETTE.grassDark, { flatShading: true }),
  crystal: standard(0xd77bff, {
    emissive: 0xb04dff,
    emissiveIntensity: 1.4,
    roughness: 0.25,
    flatShading: true,
  }),
  plate: standard(0xffe0b0, { roughness: 0.6 }),
  plateSide: standard(0x9b74c9),
  trim: new THREE.MeshStandardMaterial({
    color: 0x5ff3ff,
    emissive: 0x3fdcff,
    emissiveIntensity: 1.8,
  }),
  sand: standard(0xf0b77e),
  crack: standard(0x8c4f3d),
};

/** Push cone vertices in and out; shared seam vertices move together. */
function jitter(geometry, amount) {
  const position = geometry.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i);
    const h =
      Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453;
    const n = (h - Math.floor(h) - 0.5) * amount;
    position.setXYZ(i, v.x * (1 + n), v.y + n * 0.6, v.z * (1 + n));
  }
  geometry.computeVertexNormals();
  return geometry;
}

function islandMesh(r, withGrass = true) {
  const group = new THREE.Group();
  if (withGrass) {
    const grass = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r * 0.97, 0.36, 40),
      MATERIALS.grass,
    );
    grass.position.y = -0.18;
    grass.receiveShadow = true;
    group.add(grass);
  }
  const soil = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 0.97, r * 0.86, 0.6, 40),
    MATERIALS.soil,
  );
  soil.position.y = withGrass ? -0.66 : -0.3;
  soil.receiveShadow = true;
  group.add(soil);
  const depth = r * (1.4 + random() * 0.6);
  const rock = new THREE.Mesh(
    jitter(new THREE.ConeGeometry(r * 0.86, depth, 9, 3), 0.28),
    MATERIALS.rock,
  );
  rock.rotation.x = Math.PI;
  rock.position.y = soil.position.y - 0.3 - depth / 2;
  rock.castShadow = true;
  group.add(rock);
  group.userData.rock = { depth, y: rock.position.y }; // for its collider
  return group;
}

function treeMesh(kind) {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12, 0.18, 1.2, 7),
    MATERIALS.trunk,
  );
  trunk.position.y = 0.6;
  tree.add(trunk);
  if (kind === "pine") {
    for (let i = 0; i < 3; i++) {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.9 - i * 0.22, 1.1, 7),
        MATERIALS.pine,
      );
      cone.position.y = 1.2 + i * 0.55;
      tree.add(cone);
    }
  } else {
    for (const [x, y, z, s] of [
      [0, 1.75, 0, 0.8],
      [0.45, 1.45, 0.1, 0.5],
      [-0.4, 1.5, -0.2, 0.55],
    ]) {
      const puff = new THREE.Mesh(
        new THREE.IcosahedronGeometry(s, 0),
        MATERIALS.blossom,
      );
      puff.position.set(x, y, z);
      puff.rotation.set(random() * 3, random() * 3, 0);
      tree.add(puff);
    }
  }
  tree.traverse((m) => (m.castShadow = m.receiveShadow = true));
  tree.rotation.y = random() * Math.PI * 2;
  tree.scale.setScalar(0.9 + random() * 0.3);
  return tree;
}

function crystalCluster() {
  const group = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const shard = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.22, 0),
      MATERIALS.crystal,
    );
    shard.scale.set(1, 2.4 + random() * 1.4, 1);
    shard.position.set((random() - 0.5) * 0.5, 0.35, (random() - 0.5) * 0.5);
    shard.rotation.set(
      (random() - 0.5) * 0.7,
      random() * 3,
      (random() - 0.5) * 0.7,
    );
    group.add(shard);
  }
  return group;
}

function plateMesh(size, height, top, side) {
  const group = new THREE.Group();
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(size, height * 0.4, size),
    top,
  );
  slab.position.y = -height * 0.2;
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(size * 0.92, height * 0.6, size * 0.92),
    side,
  );
  base.position.y = -height * 0.7;
  for (const mesh of [slab, base]) {
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

// ── sky and far scenery (visual only) ────────────────────────────────────────
export function buildSky(scene) {
  const sunDirection = new THREE.Vector3(-0.8, 0.42, -0.42).normalize();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(300, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color(PALETTE.skyTop) },
        horizon: { value: new THREE.Color(PALETTE.horizon) },
        bottom: { value: new THREE.Color(PALETTE.skyBottom) },
        sunDirection: { value: sunDirection },
        sunColor: { value: new THREE.Color(0xfff0d8) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDirection;
        void main() {
          vDirection = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top, horizon, bottom, sunDirection, sunColor;
        varying vec3 vDirection;
        void main() {
          float h = vDirection.y;
          vec3 color = h > 0.0
            ? mix(horizon, top, pow(h, 0.55))
            : mix(horizon, bottom, pow(-h, 0.45));
          float sun = max(dot(normalize(vDirection), sunDirection), 0.0);
          color += sunColor * (pow(sun, 900.0) * 6.0 + pow(sun, 12.0) * 0.45);
          gl_FragColor = vec4(color, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -1;
  scene.add(sky);

  // A sea of clouds far below gives the void a floor to fall toward. Puffs
  // overlap, and overdraw is what software renderers pay for: keep them few.
  const CLOUDS = 72;
  const puff = new THREE.SphereGeometry(1, 10, 7);
  const clouds = new THREE.InstancedMesh(
    puff,
    // Same material type and flags as the grass tufts: one shader program for both.
    standard(0xffe6dc, { emissive: 0x6a4a7a, flatShading: true }),
    CLOUDS,
  );
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let i = 0; i < CLOUDS; i++) {
    const cluster = Math.floor(i / 4);
    const cx = Math.sin(cluster * 2.4) * (20 + (cluster % 7) * 12);
    const cz = 30 - (cluster / 18) * 150 + Math.cos(cluster * 1.7) * 10;
    p.set(
      cx + (random() - 0.5) * 10,
      -22 - random() * 3,
      cz + (random() - 0.5) * 8,
    );
    s.set(5 + random() * 4, 1.8 + random() * 1.4, 3.5 + random() * 3);
    clouds.setMatrixAt(i, m.compose(p, q, s));
  }
  scene.add(clouds);

  // Distant floating rocks for parallax and scale.
  for (let i = 0; i < 16; i++) {
    const r = 1.5 + random() * 3.5;
    const rock = islandMesh(r, random() > 0.35);
    const side = i % 2 ? 1 : -1;
    rock.position.set(
      side * (26 + random() * 50),
      -8 + random() * 26,
      20 - random() * 130,
    );
    rock.rotation.y = random() * 6;
    rock.traverse((mesh) => (mesh.castShadow = false));
    scene.add(rock);
  }
  return { sky, clouds, sunDirection };
}

// ── playable level ───────────────────────────────────────────────────────────
/**
 * Build meshes and colliders once. Returns `pieces` (every collider-backed
 * part, keyed by collider handle in `byCollider`), `gems` and the `portal`.
 */
export function buildLevel(scene, world, RAPIER) {
  const pieces = [];
  const byCollider = new Map();
  const register = (piece) => {
    pieces.push(piece);
    byCollider.set(piece.collider.handle, piece);
    return piece;
  };

  // Grass tufts for every island share one instanced mesh.
  const tufts = new THREE.InstancedMesh(
    new THREE.ConeGeometry(0.12, 0.22, 5),
    MATERIALS.tuft,
    220,
  );
  let tuftCount = 0;
  const m = new THREE.Matrix4();

  for (const island of ISLANDS) {
    const mesh = islandMesh(island.r);
    mesh.position.set(island.x, island.y, island.z);
    scene.add(mesh);
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cylinder(0.5, island.r).setTranslation(
        island.x,
        island.y - 0.5,
        island.z,
      ),
    );
    // The rock underneath is solid too, so the camera never ends up inside it.
    const rock = mesh.userData.rock;
    world.createCollider(
      RAPIER.ColliderDesc.cone(rock.depth / 2, island.r * 0.86)
        .setRotation({ x: 1, y: 0, z: 0, w: 0 }) // apex down
        .setTranslation(island.x, island.y + rock.y, island.z),
    );
    register({
      kind: "island",
      collider,
      spawn: new THREE.Vector3(island.x, island.y, island.z),
    });
    for (const [x, z, kind] of island.trees) {
      const tree = treeMesh(kind);
      tree.position.set(island.x + x, island.y, island.z + z);
      scene.add(tree);
      // Trunk and canopy: the hero bumps into them and the camera stays out of the leaves.
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(1.1, 0.32).setTranslation(
          island.x + x,
          island.y + 1.1,
          island.z + z,
        ),
      );
      world.createCollider(
        RAPIER.ColliderDesc.ball(0.9).setTranslation(
          island.x + x,
          island.y + 1.9,
          island.z + z,
        ),
      );
    }
    for (let i = 0; i < 26 && tuftCount < 220; i++) {
      const a = random() * Math.PI * 2;
      const d = Math.sqrt(random()) * island.r * 0.92;
      m.makeRotationY(random() * 3);
      m.setPosition(
        island.x + Math.cos(a) * d,
        island.y + 0.1,
        island.z + Math.sin(a) * d,
      );
      tufts.setMatrixAt(tuftCount++, m);
    }
    if (island.r > 3) {
      const crystals = crystalCluster();
      crystals.position.set(
        island.x - island.r * 0.55,
        island.y,
        island.z - island.r * 0.6,
      );
      scene.add(crystals);
    }
  }
  tufts.count = tuftCount;
  tufts.receiveShadow = true;
  scene.add(tufts);

  for (const mover of MOVERS) {
    const base = new THREE.Vector3(mover.x, mover.y - 0.25, mover.z);
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        base.x,
        base.y,
        base.z,
      ),
    );
    const half = mover.size / 2;
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(half, 0.25, half),
      body,
    );
    const mesh = plateMesh(
      mover.size,
      0.7,
      MATERIALS.plate,
      MATERIALS.plateSide,
    );
    // The glowing trim marks platforms that move.
    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(mover.size * 0.95, 0.06, mover.size * 0.95),
      MATERIALS.trim,
    );
    trim.position.y = -0.3;
    mesh.add(trim);
    for (const child of mesh.children) child.position.y += 0.25;
    scene.add(mesh);
    register({
      kind: "mover",
      collider,
      body,
      mesh,
      base,
      axis: new THREE.Vector3(...mover.axis),
      amp: mover.amp,
      speed: mover.speed,
      lift: !!mover.lift,
      prev: base.clone(),
      cur: base.clone(),
      delta: new THREE.Vector3(),
    });
  }

  for (const tile of CRUMBLES) {
    const base = new THREE.Vector3(tile.x, tile.y - 0.25, tile.z);
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        base.x,
        base.y,
        base.z,
      ),
    );
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(1.1, 0.25, 1.1),
      body,
    );
    const mesh = plateMesh(2.2, 0.8, MATERIALS.sand, MATERIALS.soil);
    for (const [x, z, w, d] of [
      [-0.3, 0.1, 1.4, 0.07],
      [0.4, -0.3, 0.07, 1.1],
      [-0.2, -0.6, 0.8, 0.07],
    ]) {
      const crack = new THREE.Mesh(
        new THREE.BoxGeometry(w, 0.02, d),
        MATERIALS.crack,
      );
      crack.position.set(x, 0.005, z);
      mesh.add(crack);
    }
    for (const child of mesh.children) child.position.y += 0.25;
    scene.add(mesh);
    register({
      kind: "crumble",
      collider,
      body,
      mesh,
      base,
      state: "solid", // solid | shaking | falling | returning
      timer: 0,
      fall: 0,
      cur: base.clone(),
      prev: base.clone(),
      delta: new THREE.Vector3(),
    });
  }

  // Gems: emissive octahedra; bloom makes them glow.
  const gemGeometry = new THREE.OctahedronGeometry(0.3, 0);
  gemGeometry.scale(1, 1.35, 1);
  const gemMaterial = new THREE.MeshStandardMaterial({
    color: PALETTE.gem,
    emissive: 0x27c9ff,
    emissiveIntensity: 1.9,
    roughness: 0.15,
    metalness: 0.2,
    flatShading: true,
  });
  const gems = GEMS.map(([x, y, z], index) => {
    const mesh = new THREE.Mesh(gemGeometry, gemMaterial);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    scene.add(mesh);
    return {
      mesh,
      home: new THREE.Vector3(x, y, z),
      taken: false,
      t: 0,
      index,
    };
  });

  return {
    pieces,
    byCollider,
    gems,
    portal: buildPortal(scene, world, RAPIER),
  };
}

function buildPortal(scene, world, RAPIER) {
  const group = new THREE.Group();
  group.position.copy(PORTAL);
  const stone = standard(0x9a86b8, { flatShading: true });
  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.36, 3.2, 6),
      stone,
    );
    pillar.position.set(side * 1.75, 1.6, 0);
    pillar.castShadow = true;
    group.add(pillar);
    world.createCollider(
      RAPIER.ColliderDesc.cylinder(1.6, 0.34).setTranslation(
        PORTAL.x + side * 1.75,
        PORTAL.y + 1.6,
        PORTAL.z,
      ),
    );
  }
  const ringMaterial = new THREE.MeshStandardMaterial({
    color: 0x8a7aa8,
    emissive: 0x000000,
    roughness: 0.4,
  });
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(1.5, 0.16, 12, 48),
    ringMaterial,
  );
  ring.position.y = 1.85;
  ring.castShadow = true;
  group.add(ring);

  // The swirl: a disc whose shader spins two colours; dim while locked.
  const swirl = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { time: { value: 0 }, open: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float time, open;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv - 0.5;
        float r = length(p) * 2.0;
        float a = atan(p.y, p.x);
        float bands = sin(a * 3.0 + r * 9.0 - time * 3.0) * 0.5 + 0.5;
        vec3 cyan = vec3(0.3, 1.6, 2.0);
        vec3 pink = vec3(2.0, 0.5, 1.4);
        vec3 color = mix(cyan, pink, bands) * mix(0.18, 1.0, open);
        color += vec3(1.2) * smoothstep(0.35, 0.0, r) * open;
        float alpha = smoothstep(1.0, 0.75, r) * mix(0.35, 0.9, open);
        gl_FragColor = vec4(color, alpha);
      }`,
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1.42, 48), swirl);
  disc.position.y = 1.85;
  group.add(disc);
  scene.add(group);
  return {
    group,
    ring,
    ringMaterial,
    swirl,
    position: PORTAL.clone().add(new THREE.Vector3(0, 1, 0)),
  };
}
