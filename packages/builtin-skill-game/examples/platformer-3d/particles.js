// A pooled particle system on one InstancedMesh: landing dust, run puffs,
// gem sparkles. Nothing is allocated after start; dead particles shrink to 0.

import * as THREE from "three";

export function createParticles(scene, capacity = 192) {
  const mesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 0),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    capacity,
  );
  mesh.frustumCulled = false;
  scene.add(mesh);
  const items = Array.from({ length: capacity }, () => ({
    life: 0,
    max: 1,
    size: 0.1,
    gravity: 0,
    drag: 0,
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
  }));
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < capacity; i++) {
    mesh.setMatrixAt(i, zero);
    mesh.setColorAt(i, color.set(0xffffff));
  }
  let cursor = 0;

  return {
    /**
     * Emit `count` particles at `origin`. Colours above 1 glow through bloom.
     * `spread` is horizontal speed, `up` vertical speed.
     */
    burst(
      origin,
      {
        count = 8,
        hex = 0xfff1dc,
        intensity = 1,
        size = 0.12,
        spread = 2,
        up = 1,
        life = 0.6,
        gravity = -2,
        drag = 3,
      },
    ) {
      for (let n = 0; n < count; n++) {
        const p = items[cursor];
        const i = cursor;
        cursor = (cursor + 1) % capacity;
        const angle = Math.random() * Math.PI * 2;
        const speed = spread * (0.5 + Math.random() * 0.5);
        p.position.copy(origin);
        p.velocity.set(
          Math.cos(angle) * speed,
          up * (0.5 + Math.random()),
          Math.sin(angle) * speed,
        );
        p.life = p.max = life * (0.7 + Math.random() * 0.6);
        p.size = size * (0.7 + Math.random() * 0.6);
        p.gravity = gravity;
        p.drag = drag;
        mesh.setColorAt(i, color.set(hex).multiplyScalar(intensity));
      }
      mesh.instanceColor.needsUpdate = true;
    },
    update(dt) {
      for (let i = 0; i < capacity; i++) {
        const p = items[i];
        if (p.life <= 0) continue;
        p.life -= dt;
        if (p.life <= 0) {
          mesh.setMatrixAt(i, zero);
          continue;
        }
        p.velocity.multiplyScalar(Math.max(0, 1 - p.drag * dt));
        p.velocity.y += p.gravity * dt;
        p.position.addScaledVector(p.velocity, dt);
        // Grow quickly, then shrink away: reads as a soft puff.
        const t = p.life / p.max;
        const s = p.size * Math.sin(Math.PI * Math.sqrt(t));
        matrix.makeScale(s, s, s).setPosition(p.position);
        mesh.setMatrixAt(i, matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}
