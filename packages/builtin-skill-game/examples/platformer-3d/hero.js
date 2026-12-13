// The hero: a small fox-like creature built from primitives, animated
// procedurally. Physics only moves `hero.root`; everything here is visual:
// bobbing, squash-and-stretch, leaning into turns, swinging feet, blinking.

import * as THREE from "three";

const ORANGE = new THREE.MeshStandardMaterial({
  color: 0xff7a2e,
  roughness: 0.5,
});
const CREAM = new THREE.MeshStandardMaterial({
  color: 0xfff1dc,
  roughness: 0.7,
});
const DARK = new THREE.MeshStandardMaterial({
  color: 0x2b1d3a,
  roughness: 0.35,
});
const SCARF = new THREE.MeshStandardMaterial({
  color: 0x3ad6c5,
  roughness: 0.6,
});
const GLOW = new THREE.MeshStandardMaterial({
  color: 0x5ff3ff,
  emissive: 0x5ff3ff,
  emissiveIntensity: 2.2,
});

function part(geometry, material, x, y, z, parent) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

export function createHero() {
  const root = new THREE.Group(); // feet on the ground, faces +z
  const rig = new THREE.Group(); // squash, lean and bob are applied here
  root.add(rig);

  const body = part(
    new THREE.SphereGeometry(0.42, 28, 20),
    ORANGE,
    0,
    0.55,
    0,
    rig,
  );
  body.scale.set(1, 1.08, 0.95);
  const belly = part(
    new THREE.SphereGeometry(0.3, 20, 16),
    CREAM,
    0,
    0.47,
    0.17,
    rig,
  );
  belly.scale.set(1, 1.1, 0.7);

  // Face: eyes with a highlight and a little nose.
  const eyes = [];
  for (const side of [-1, 1]) {
    const eye = part(
      new THREE.SphereGeometry(0.07, 14, 10),
      DARK,
      side * 0.15,
      0.68,
      0.36,
      rig,
    );
    eye.scale.set(0.85, 1.25, 0.6);
    const shine = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), CREAM);
    shine.position.set(0.02, 0.03, 0.05);
    eye.add(shine);
    eyes.push(eye);
  }
  part(new THREE.SphereGeometry(0.045, 10, 8), DARK, 0, 0.6, 0.42, rig);

  // Ears with dark tips.
  const ears = [];
  for (const side of [-1, 1]) {
    const ear = new THREE.Group();
    ear.position.set(side * 0.22, 0.92, -0.02);
    ear.rotation.z = -side * 0.35;
    part(
      new THREE.ConeGeometry(0.12, 0.3, 4),
      ORANGE,
      0,
      0.1,
      0,
      ear,
    ).rotation.y = Math.PI / 4;
    part(
      new THREE.ConeGeometry(0.06, 0.12, 4),
      DARK,
      0,
      0.2,
      0,
      ear,
    ).rotation.y = Math.PI / 4;
    rig.add(ear);
    ears.push(ear);
  }

  // Scarf: a ring around the neck and a tail end that flutters.
  const scarf = part(
    new THREE.TorusGeometry(0.31, 0.07, 10, 24),
    SCARF,
    0,
    0.36,
    0,
    rig,
  );
  scarf.rotation.x = Math.PI / 2;
  const scarfEnd = new THREE.Group();
  scarfEnd.position.set(0.14, 0.36, -0.28);
  part(new THREE.BoxGeometry(0.13, 0.05, 0.34), SCARF, 0, 0, -0.15, scarfEnd);
  rig.add(scarfEnd);

  // Bushy tail with a cream tip.
  const tail = new THREE.Group();
  tail.position.set(0, 0.32, -0.36);
  const tailFur = part(
    new THREE.SphereGeometry(0.17, 14, 10),
    ORANGE,
    0,
    0.1,
    -0.14,
    tail,
  );
  tailFur.scale.set(0.9, 0.9, 1.6);
  part(new THREE.SphereGeometry(0.1, 12, 8), CREAM, 0, 0.18, -0.38, tail);
  rig.add(tail);

  // A tiny glowing antenna light: the hero's signature accent.
  const antenna = new THREE.Group();
  antenna.position.set(0, 0.98, 0.05);
  part(
    new THREE.CylinderGeometry(0.012, 0.012, 0.2, 6),
    DARK,
    0,
    0.1,
    0,
    antenna,
  );
  const bulb = part(
    new THREE.SphereGeometry(0.055, 12, 8),
    GLOW,
    0,
    0.22,
    0,
    antenna,
  );
  bulb.castShadow = false;
  rig.add(antenna);

  // Feet swing in a walk cycle; they live outside the rig so they stay grounded.
  const feet = [-1, 1].map((side) => {
    const foot = part(
      new THREE.SphereGeometry(0.13, 14, 10),
      DARK,
      side * 0.18,
      0.08,
      0.02,
      root,
    );
    foot.scale.set(1, 0.65, 1.35);
    return foot;
  });

  const anim = {
    squash: 0, // >0 squashed, <0 stretched
    squashVelocity: 0,
    walk: 0,
    lean: 0,
    turnLean: 0,
    blink: 2,
    yaw: 0,
    time: 0,
  };

  return {
    root,
    /** Kick the squash spring: positive squashes (landing), negative stretches (jump). */
    impulse(amount) {
      anim.squashVelocity += amount;
    },
    /**
     * Advance the procedural animation by `dt` seconds.
     * `speed` is horizontal speed, `heading` the direction of travel,
     * `grounded` and `vy` come from the character controller.
     */
    animate(dt, { speed, heading, grounded, vy, moving }) {
      dt = Math.min(dt, 1 / 30); // the explicit spring below is unstable on long frames
      anim.time += dt;
      // Turn toward the travel direction along the shortest arc.
      let turn = 0;
      if (moving) {
        let delta = heading - anim.yaw;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        turn = delta;
        anim.yaw += delta * Math.min(1, dt * 14);
      }
      root.rotation.y = anim.yaw;

      // Squash-and-stretch as a damped spring.
      const stiffness = 260;
      const damping = 16;
      anim.squashVelocity +=
        (-stiffness * anim.squash - damping * anim.squashVelocity) * dt;
      anim.squash += anim.squashVelocity * dt;
      // Stretch a little while rising fast, squash a little while falling.
      const air = grounded
        ? 0
        : THREE.MathUtils.clamp(-vy * 0.012, -0.12, 0.08);
      const s = THREE.MathUtils.clamp(anim.squash + air, -0.35, 0.45);
      rig.scale.set(1 + s * 0.5, 1 - s, 1 + s * 0.5);

      // Walk cycle: bob, foot swing, ear flop.
      const run = THREE.MathUtils.clamp(speed / 6.5, 0, 1);
      if (grounded) anim.walk += dt * (4 + run * 10);
      const phase = anim.walk;
      const bob = grounded ? Math.abs(Math.sin(phase)) * 0.09 * run : 0;
      const breathe = Math.sin(anim.time * 2.4) * 0.012 * (1 - run);
      rig.position.y = bob + breathe;
      feet[0].position.z =
        0.02 + (grounded ? Math.sin(phase) * 0.2 * run : 0.08);
      feet[1].position.z =
        0.02 + (grounded ? -Math.sin(phase) * 0.2 * run : -0.06);
      feet[0].position.y =
        0.08 + (grounded ? Math.max(0, Math.cos(phase)) * 0.08 * run : 0.05);
      feet[1].position.y =
        0.08 + (grounded ? Math.max(0, -Math.cos(phase)) * 0.08 * run : 0.05);

      // Lean forward with speed and sideways into turns.
      anim.lean += (run * 0.22 - anim.lean) * Math.min(1, dt * 8);
      anim.turnLean +=
        (THREE.MathUtils.clamp(-turn * 0.6, -0.3, 0.3) - anim.turnLean) *
        Math.min(1, dt * 6);
      rig.rotation.set(anim.lean, 0, anim.turnLean);

      // Secondary motion: ears, tail, scarf and antenna lag behind.
      for (const [i, ear] of ears.entries())
        ear.rotation.x =
          -run * 0.5 + Math.sin(phase + i) * 0.08 * run + (grounded ? 0 : 0.4);
      tail.rotation.y =
        Math.sin(anim.time * (3 + run * 6)) * (0.25 + run * 0.25);
      tail.rotation.x = -0.3 + (grounded ? 0 : -vy * 0.03);
      scarfEnd.rotation.x =
        0.3 + run * 0.7 + Math.sin(anim.time * 18) * 0.12 * run;
      scarfEnd.rotation.y = Math.sin(anim.time * 9) * 0.25;
      antenna.rotation.x = -anim.lean * 1.4 + Math.sin(anim.time * 7) * 0.08;

      // Blink every few seconds.
      anim.blink -= dt;
      const closed = anim.blink < 0.12;
      for (const eye of eyes) eye.scale.y = closed ? 0.15 : 1.25;
      if (anim.blink < 0) anim.blink = 2 + Math.random() * 3;
    },
    /** Snap the facing direction (used on respawn). */
    face(yaw) {
      anim.yaw = yaw;
      anim.squash = 0;
      anim.squashVelocity = 0;
    },
  };
}
