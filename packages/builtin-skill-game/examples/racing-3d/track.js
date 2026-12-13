// The circuit: a closed spline sampled into evenly spaced points. Everything
// else (road, kerbs, barriers, colliders, progress tracking) is built from the
// samples, so editing CONTROL reshapes the whole track.
import * as THREE from "three";

export const ROAD_HALF = 7; // half the asphalt width, metres
export const WALL = 9.2; // centre line to the barrier face
export const SAMPLES = 480; // about 1.9 m apart
export const CHECKPOINTS = 8; // gates per lap; gate 0 is the start/finish line

// Hand-placed corners (x, z). The flat track keeps the physics predictable.
const CONTROL = [
  [0, 0],
  [120, 0],
  [185, -25],
  [205, -85],
  [175, -135],
  [115, -150],
  [60, -120],
  [10, -140],
  [-40, -175],
  [-105, -165],
  [-140, -110],
  [-125, -50],
  [-70, -15],
];

/** Small seeded random generator, so the scenery is the same every visit. */
export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createTrack() {
  const curve = new THREE.CatmullRomCurve3(
    CONTROL.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    "centripetal",
  );
  const points = curve.getSpacedPoints(SAMPLES).slice(0, SAMPLES);
  const length = curve.getLength();
  const spacing = length / SAMPLES;
  const wrap = (i) => ((i % SAMPLES) + SAMPLES) % SAMPLES;
  const tangents = points.map((_, i) =>
    points[wrap(i + 1)]
      .clone()
      .sub(points[wrap(i - 1)])
      .normalize(),
  );
  // `side` points to the driver's right; `bend` is the signed curvature
  // (1/radius, positive for a right-hand corner).
  const sides = tangents.map((t) => new THREE.Vector3(-t.z, 0, t.x));
  const bend = tangents.map((_, i) => {
    const a = tangents[wrap(i - 4)];
    const b = tangents[wrap(i + 4)];
    return (a.x * b.z - a.z * b.x) / (8 * spacing);
  });

  /** Index of the nearest sample; searches around `hint` when given. */
  function nearest(position, hint = -1, range = 16) {
    let best = 0;
    let bestDistance = Infinity;
    const from = hint < 0 ? 0 : hint - range;
    const to = hint < 0 ? SAMPLES - 1 : hint + range;
    for (let k = from; k <= to; k++) {
      const i = wrap(k);
      const dx = points[i].x - position.x;
      const dz = points[i].z - position.z;
      const d = dx * dx + dz * dz;
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    return best;
  }

  /** Point on the track: sample i, `offset` metres to the right, at height y. */
  function at(i, offset = 0, y = 0, target = new THREE.Vector3()) {
    i = wrap(i);
    return target.copy(points[i]).addScaledVector(sides[i], offset).setY(y);
  }

  /** Yaw that turns a model's +x axis along the track at sample i. */
  const yaw = (i) => Math.atan2(-tangents[wrap(i)].z, tangents[wrap(i)].x);

  return {
    points,
    tangents,
    sides,
    bend,
    length,
    spacing,
    wrap,
    nearest,
    at,
    yaw,
  };
}

// ── procedural textures ────────────────────────────────────────────────────
function canvasTexture(width, height, draw, repeat = true) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d"), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

function asphalt() {
  const rand = random(11);
  return canvasTexture(256, 512, (g, w, h) => {
    g.fillStyle = "#3d3b48";
    g.fillRect(0, 0, w, h);
    for (let k = 0; k < 9000; k++) {
      const v = 40 + rand() * 60;
      g.fillStyle = `rgb(${v | 0},${v | 0},${(v + 8) | 0})`;
      g.fillRect(rand() * w, rand() * h, 1.6, 1.6);
    }
    // Darker racing lines worn in by tyres.
    g.fillStyle = "rgba(10,8,16,0.22)";
    g.fillRect(56, 0, 34, h);
    g.fillRect(166, 0, 34, h);
    g.fillStyle = "#ece6da";
    g.fillRect(8, 0, 6, h);
    g.fillRect(w - 14, 0, 6, h);
    g.fillRect(w / 2 - 3, 0, 6, h / 2);
  });
}

const checker = (columns, rows) =>
  canvasTexture(
    columns * 16,
    rows * 16,
    (g) => {
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < columns; x++) {
          g.fillStyle = (x + y) % 2 ? "#111" : "#f4f1ea";
          g.fillRect(x * 16, y * 16, 16, 16);
        }
    },
    false,
  );

function chevrons() {
  return canvasTexture(
    256,
    96,
    (g, w, h) => {
      g.fillStyle = "#ffcc33";
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#16121f";
      for (let k = 0; k < 3; k++) {
        const x = 34 + k * 74;
        g.beginPath();
        g.moveTo(x, 12);
        g.lineTo(x + 34, h / 2);
        g.lineTo(x, h - 12);
        g.lineTo(x + 20, h - 12);
        g.lineTo(x + 54, h / 2);
        g.lineTo(x + 20, 12);
        g.fill();
      }
    },
    false,
  );
}

// ── geometry helpers ───────────────────────────────────────────────────────
/**
 * A flat strip between two lateral offsets (or a vertical one when `top` is
 * set), emitted as quads so segments can be skipped. `color(i)` adds vertex
 * colours; uv.y runs along the track in units of `vScale` metres.
 */
function strip(track, a, b, y, { top, include, color, vScale = 8 } = {}) {
  const positions = [];
  const uvs = [];
  const colors = [];
  const p = new THREE.Vector3();
  for (let i = 0; i < SAMPLES; i++) {
    if (include && !include(i)) continue;
    const corners = [];
    for (const [k, offset, height, u] of [
      [i, a, y, 0],
      [i, b, top ?? y, 1],
      [i + 1, a, y, 0],
      [i + 1, b, top ?? y, 1],
    ]) {
      track.at(k, top === undefined ? offset : a, height, p);
      corners.push([p.x, p.y, p.z, u, (k * track.spacing) / vScale]);
    }
    for (const c of [0, 1, 2, 1, 3, 2]) {
      const [x, py, z, u, v] = corners[c];
      positions.push(x, py, z);
      uvs.push(u, v);
      if (color) colors.push(...color(i));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  if (color)
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function mesh(geometry, material, { cast = false, receive = true } = {}) {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

/** Road, shoulders, kerbs, barriers with neon tops, chevron boards, start line. */
export function buildTrackMeshes(track, scene) {
  const road = asphalt();
  // Sides are emitted as (a, b) with a < b so every strip faces up.
  scene.add(
    mesh(
      strip(track, -WALL, WALL, 0.012),
      new THREE.MeshLambertMaterial({ color: 0x3b3340 }),
    ),
    mesh(
      strip(track, -ROAD_HALF, ROAD_HALF, 0.025),
      new THREE.MeshStandardMaterial({
        map: road,
        roughness: 0.78,
        metalness: 0.05,
      }),
    ),
  );

  // Red and white kerbs only where the track bends.
  const red = new THREE.Color(0xe8324f);
  const white = new THREE.Color(0xf2eee6);
  const kerbMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.6,
  });
  const kerb = {
    include: (i) => Math.abs(track.bend[i]) > 1 / 75,
    color: (i) => ((i >> 1) % 2 ? red : white).toArray(),
  };
  scene.add(
    mesh(strip(track, ROAD_HALF, ROAD_HALF + 1.3, 0.04, kerb), kerbMaterial),
    mesh(strip(track, -ROAD_HALF - 1.3, -ROAD_HALF, 0.04, kerb), kerbMaterial),
  );

  // Barriers: a low dark wall with a glowing tube on top (pink left, cyan right).
  const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0x2c2c44,
    roughness: 0.7,
    side: THREE.DoubleSide,
  });
  const neon = (hex) =>
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(2.2),
    });
  for (const [side, glow] of [
    [-1, 0xff3d8b],
    [1, 0x31e8ff],
  ]) {
    scene.add(
      mesh(strip(track, side * WALL, 0, 0, { top: 1 }), wallMaterial, {
        cast: true,
      }),
      mesh(
        strip(track, side * WALL - 0.14, side * WALL + 0.14, 1.02),
        neon(glow),
        { receive: false },
      ),
    );
  }

  // Chevron boards on the outside of tight corners, pointing into the turn.
  const board = new THREE.PlaneGeometry(2.8, 1.05);
  const arrows = chevrons();
  const boardMaterial = new THREE.MeshStandardMaterial({
    map: arrows,
    emissiveMap: arrows,
    emissive: 0xffffff,
    emissiveIntensity: 0.55,
    side: THREE.DoubleSide,
    roughness: 0.5,
  });
  const normal = new THREE.Vector3();
  const localX = new THREE.Vector3();
  for (let i = 0; i < SAMPLES; i += 5) {
    const curvature = track.bend[i];
    if (Math.abs(curvature) < 1 / 45) continue;
    const outer = curvature > 0 ? -1 : 1;
    const sign = mesh(board, boardMaterial, { receive: false });
    track.at(i, outer * (WALL + 0.05), 1.65, sign.position);
    normal.copy(track.sides[i]).multiplyScalar(-outer);
    sign.rotation.y = Math.atan2(normal.x, normal.z);
    localX.set(Math.cos(sign.rotation.y), 0, -Math.sin(sign.rotation.y));
    const pointsRight = localX.dot(track.sides[i]) > 0;
    if (pointsRight !== curvature > 0) sign.scale.x = -1;
    scene.add(sign);
  }

  // Chequered start/finish line across sample 0.
  const line = mesh(
    new THREE.PlaneGeometry(1.6, ROAD_HALF * 2),
    new THREE.MeshStandardMaterial({ map: checker(2, 16), roughness: 0.7 }),
  );
  line.rotation.set(-Math.PI / 2, track.yaw(0), 0, "YXZ");
  track.at(0, 0, 0.045, line.position);
  scene.add(line);
}

/** Static colliders: the ground and one box per barrier segment. */
export function addTrackColliders(world, RAPIER, track) {
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(1000, 1, 1000)
      .setTranslation(0, -1, 0)
      .setFriction(1),
  );
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (const side of [-1, 1]) {
    for (let i = 0; i < SAMPLES; i++) {
      track.at(i, side * (WALL + 1), 0, a);
      track.at(i + 1, side * (WALL + 1), 0, b);
      const length = a.distanceTo(b);
      q.setFromAxisAngle(up, Math.atan2(-(b.z - a.z), b.x - a.x));
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(length / 2 + 0.5, 1.2, 1)
          .setTranslation((a.x + b.x) / 2, 1.2, (a.z + b.z) / 2)
          .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
          .setFriction(0.35) // scraping a barrier costs speed
          .setRestitution(0.25),
      );
    }
  }
}

/** The start gantry with five start lights; returns the light materials. */
export function buildGantry(track, scene) {
  const group = new THREE.Group();
  track.at(0, 0, 0, group.position);
  group.rotation.y = track.yaw(0); // local x along the track, local z to the right
  const metal = new THREE.MeshStandardMaterial({
    color: 0x34344c,
    metalness: 0.6,
    roughness: 0.4,
  });
  const span = WALL + 0.6;
  for (const z of [-span, span]) {
    const pillar = mesh(new THREE.BoxGeometry(0.8, 7.4, 0.8), metal, {
      cast: true,
    });
    pillar.position.set(0, 3.7, z);
    group.add(pillar);
  }
  const beam = mesh(new THREE.BoxGeometry(1, 1.4, span * 2 + 0.8), metal, {
    cast: true,
  });
  beam.position.y = 6.9;
  group.add(beam);
  const flag = checker(22, 2);
  const banner = mesh(
    new THREE.PlaneGeometry(span * 2, 0.9),
    new THREE.MeshStandardMaterial({
      map: flag,
      emissiveMap: flag,
      emissive: 0xffffff,
      emissiveIntensity: 0.3,
    }),
  );
  banner.rotation.y = -Math.PI / 2;
  banner.position.set(-0.51, 6.9, 0);
  group.add(banner);

  const lights = [];
  const bulb = new THREE.SphereGeometry(0.32, 16, 12);
  for (let k = 0; k < 5; k++) {
    const material = new THREE.MeshStandardMaterial({
      color: 0x111111,
      emissive: 0x000000,
      emissiveIntensity: 4,
    });
    const light = new THREE.Mesh(bulb, material);
    light.position.set(-0.7, 6.0, (k - 2) * 1.2);
    group.add(light);
    lights.push(material);
  }
  scene.add(group);
  return lights;
}

/** The glowing gate the player drives through next. */
export function buildGate(scene) {
  const group = new THREE.Group();
  const post = new THREE.BoxGeometry(0.35, 5, 0.35);
  const glow = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (const z of [-ROAD_HALF - 0.6, ROAD_HALF + 0.6]) {
    const m = new THREE.Mesh(post, glow);
    m.position.set(0, 2.5, z);
    group.add(m);
  }
  const top = new THREE.Mesh(
    new THREE.BoxGeometry(0.35, 0.35, ROAD_HALF * 2 + 1.55),
    glow,
  );
  top.position.y = 5;
  group.add(top);
  // A soft curtain of light that fades towards the road.
  const curtainGeometry = new THREE.PlaneGeometry(ROAD_HALF * 2 + 1.2, 4.8);
  const colors = [];
  const pos = curtainGeometry.attributes.position;
  for (let k = 0; k < pos.count; k++) {
    const v = pos.getY(k) > 0 ? 0.55 : 0.0;
    colors.push(v, v, v);
  }
  curtainGeometry.setAttribute(
    "color",
    new THREE.Float32BufferAttribute(colors, 3),
  );
  const curtain = new THREE.Mesh(
    curtainGeometry,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    }),
  );
  curtain.rotation.y = Math.PI / 2;
  curtain.position.y = 2.6;
  group.add(curtain);
  scene.add(group);
  return { group, glow, curtain };
}
