// Everything around the circuit: sunset sky, stars, mountains, grass, trees,
// floodlights and a grandstand. All of it is procedural and instanced, so the
// whole world costs a handful of draw calls.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { SAMPLES, WALL, random } from "./track.js";

// The sun sits low on the horizon, ahead of the start straight.
export const SUN = new THREE.Vector3(0.82, 0.075, -0.56).normalize();
export const FOG = 0x4a2a4f;

/** A gradient dome with a sun glow; also used to light the car's reflections. */
export function createSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x0e1236) },
      middle: { value: new THREE.Color(0x6a2a6e) },
      horizon: { value: new THREE.Color(0xff8a4c) },
      ground: { value: new THREE.Color(0x2a1830) },
      sun: { value: SUN },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 top, middle, horizon, ground, sun;
      varying vec3 vDirection;
      void main() {
        vec3 d = normalize(vDirection);
        float h = d.y;
        vec3 color = mix(horizon, middle, smoothstep(0.0, 0.18, h));
        color = mix(color, top, smoothstep(0.12, 0.6, h));
        color = mix(ground, color, smoothstep(-0.06, 0.0, h));
        float s = max(dot(d, sun), 0.0);
        color += vec3(1.0, 0.55, 0.25) * pow(s, 12.0) * 0.9;   // wide glow
        color += vec3(1.0, 0.8, 0.5) * smoothstep(0.9993, 0.9996, s) * 6.0; // disc
        gl_FragColor = vec4(color, 1.0);
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
}

export function createStars() {
  const rand = random(5);
  const positions = [];
  for (let k = 0; k < 500; k++) {
    const y = 0.25 + rand() * 0.75;
    const angle = rand() * Math.PI * 2;
    const r = Math.sqrt(1 - y * y);
    positions.push(
      Math.cos(angle) * r * 850,
      y * 850,
      Math.sin(angle) * r * 850,
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  return new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      size: 1.6,
      sizeAttenuation: false,
      color: 0xdcd6ff,
      transparent: true,
      opacity: 0.85,
      fog: false,
      depthWrite: false,
    }),
  );
}

/** Builds an InstancedMesh from a list of matrices (and optional colours). */
function instanced(geometry, material, matrices, colors, shadows = true) {
  const m = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((matrix, k) => {
    m.setMatrixAt(k, matrix);
    if (colors) m.setColorAt(k, colors[k]);
  });
  m.castShadow = shadows;
  m.receiveShadow = shadows;
  return m;
}

const dummy = new THREE.Object3D();
function matrix(x, y, z, sx = 1, sy = 1, sz = 1, yaw = 0) {
  dummy.position.set(x, y, z);
  dummy.scale.set(sx, sy, sz);
  dummy.rotation.set(0, yaw, 0);
  dummy.updateMatrix();
  return dummy.matrix.clone();
}

function grass() {
  const rand = random(3);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d");
  g.fillStyle = "#24331f";
  g.fillRect(0, 0, 128, 128);
  for (let k = 0; k < 1400; k++) {
    const v = rand();
    g.fillStyle = v > 0.5 ? "#2e4226" : "#1b2818";
    g.fillRect(rand() * 128, rand() * 128, 2, 3);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(220, 220);
  texture.anisotropy = 8;
  return texture;
}

/** A soft round glow used for lamp light pools on the road. */
export function glowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const g = canvas.getContext("2d");
  const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.4, "rgba(255,255,255,0.45)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gradient;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

export function buildScenery(track, scene) {
  const rand = random(42);
  const centre = new THREE.Vector3();
  for (const p of track.points) centre.add(p);
  centre.divideScalar(SAMPLES);

  // Ground.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1800, 1800),
    new THREE.MeshLambertMaterial({ map: grass() }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // Two rings of flat-shaded mountains, dark against the sunset.
  for (const [count, radius, color, height] of [
    [26, 640, 0x2d1f4a, 150],
    [20, 470, 0x1c1532, 90],
  ]) {
    const matrices = [];
    for (let k = 0; k < count; k++) {
      const angle = (k / count) * Math.PI * 2 + rand() * 0.2;
      const r = radius + rand() * 60;
      const h = height * (0.5 + rand() * 0.7);
      matrices.push(
        matrix(
          centre.x + Math.cos(angle) * r,
          h / 2 - 4,
          centre.z + Math.sin(angle) * r,
          h * (0.9 + rand() * 0.6),
          h,
          h * (0.9 + rand() * 0.6),
          rand() * 3,
        ),
      );
    }
    scene.add(
      instanced(
        new THREE.ConeGeometry(0.9, 1, 5),
        new THREE.MeshBasicMaterial({ color, fog: false }),
        matrices,
        null,
        false,
      ),
    );
  }

  // Trees: two stacked cones, scattered outside the barriers.
  const stand = track.at(16, WALL + 13);
  const clearOfTrack = (x, z, margin) => {
    if ((stand.x - x) ** 2 + (stand.z - z) ** 2 < 34 * 34) return false;
    for (let i = 0; i < SAMPLES; i += 3) {
      const p = track.points[i];
      if ((p.x - x) ** 2 + (p.z - z) ** 2 < margin * margin) return false;
    }
    return true;
  };
  const foliage = mergeGeometries([
    new THREE.ConeGeometry(2.2, 4.4, 7).translate(0, 3.6, 0),
    new THREE.ConeGeometry(1.6, 3.4, 7).translate(0, 5.8, 0),
  ]);
  const trunk = new THREE.CylinderGeometry(0.22, 0.3, 1.6, 6).translate(
    0,
    0.8,
    0,
  );
  const treeMatrices = [];
  const treeColors = [];
  const greens = [0x1f4a3d, 0x2a5a38, 0x1a3c40, 0x35603a];
  for (let tries = 0; treeMatrices.length < 420 && tries < 6000; tries++) {
    const x = centre.x + (rand() - 0.5) * 520;
    const z = centre.z + (rand() - 0.5) * 420;
    if (!clearOfTrack(x, z, WALL + 5)) continue;
    const s = 0.8 + rand() * 0.9;
    treeMatrices.push(
      matrix(x, 0, z, s, s * (0.9 + rand() * 0.4), s, rand() * 6),
    );
    treeColors.push(new THREE.Color(greens[(rand() * greens.length) | 0]));
  }
  scene.add(
    instanced(
      foliage,
      new THREE.MeshLambertMaterial({ flatShading: true }),
      treeMatrices,
      treeColors,
    ),
    instanced(
      trunk,
      new THREE.MeshLambertMaterial({ color: 0x3b2a24 }),
      treeMatrices,
    ),
  );

  // Floodlights: pole, arm over the road, glowing head and a pool of light.
  const poles = [];
  const arms = [];
  const heads = [];
  const pools = [];
  for (let i = 4, k = 0; i < SAMPLES; i += 18, k++) {
    const side = k % 2 ? 1 : -1;
    const base = track.at(i, side * (WALL + 1.3));
    const head = track.at(i, side * (WALL - 1.6));
    const yaw = track.yaw(i);
    poles.push(matrix(base.x, 3.6, base.z));
    const mid = base.clone().lerp(head, 0.5);
    arms.push(matrix(mid.x, 7.1, mid.z, 1, 1, 1, yaw));
    heads.push(matrix(head.x, 6.95, head.z, 1, 1, 1, yaw));
    const pool = track.at(i, side * (WALL - 4.5));
    pools.push(matrix(pool.x, 0.05, pool.z, 1, 1, 1, yaw));
  }
  const steel = new THREE.MeshStandardMaterial({
    color: 0x3a3a52,
    metalness: 0.5,
    roughness: 0.5,
  });
  scene.add(
    instanced(new THREE.CylinderGeometry(0.11, 0.16, 7.2, 6), steel, poles),
    instanced(new THREE.BoxGeometry(0.14, 0.14, 2.9 + 0.2), steel, arms),
    instanced(
      new THREE.BoxGeometry(0.5, 0.16, 1.1),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffd9a0).multiplyScalar(4),
      }),
      heads,
      null,
      false,
    ),
    instanced(
      new THREE.PlaneGeometry(13, 13).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: glowTexture(),
        color: 0xffc98a,
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      pools,
      null,
      false,
    ),
  );

  buildGrandstand(track, scene, rand);
}

/** Stepped stand with a cheering crowd beside the start straight. */
function buildGrandstand(track, scene, rand) {
  const group = new THREE.Group();
  track.at(16, WALL + 9, 0, group.position);
  group.rotation.y = track.yaw(16); // local x along the straight, z away from the road
  const concrete = new THREE.MeshLambertMaterial({ color: 0x575570 });
  const crowd = [];
  const crowdColors = [];
  const shirts = [0xff4f8b, 0x42f2ff, 0xffc65c, 0xf4f1ea, 0x7d6bff, 0xff7a45];
  for (let row = 0; row < 6; row++) {
    const step = new THREE.Mesh(
      new THREE.BoxGeometry(44, 0.7 * (row + 1), 1.4),
      concrete,
    );
    step.position.set(0, 0.35 * (row + 1), row * 1.4);
    step.castShadow = step.receiveShadow = true;
    group.add(step);
    for (let seat = 0; seat < 40; seat++) {
      if (rand() < 0.2) continue;
      crowd.push(
        matrix(
          -20 + seat + rand() * 0.4,
          0.7 * (row + 1) + 0.35,
          row * 1.4,
          1,
          0.8 + rand() * 0.4,
          1,
          rand(),
        ),
      );
      crowdColors.push(new THREE.Color(shirts[(rand() * shirts.length) | 0]));
    }
  }
  group.add(
    instanced(
      new THREE.BoxGeometry(0.45, 0.7, 0.4),
      new THREE.MeshLambertMaterial(),
      crowd,
      crowdColors,
      false,
    ),
  );
  const roof = new THREE.Mesh(new THREE.BoxGeometry(46, 0.3, 10), concrete);
  roof.position.set(0, 7.8, 3.6);
  roof.castShadow = true;
  group.add(roof);
  const strip = new THREE.Mesh(
    new THREE.BoxGeometry(46, 0.18, 0.18),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xff4f8b).multiplyScalar(3),
    }),
  );
  strip.position.set(0, 7.6, -1.4);
  group.add(strip);
  for (const x of [-22, 0, 22]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 7.8, 0.4), concrete);
    post.position.set(x, 3.9, 8.2);
    group.add(post);
  }
  scene.add(group);
}
