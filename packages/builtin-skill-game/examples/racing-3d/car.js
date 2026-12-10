// The car: a procedural model and a Rapier ray-cast vehicle.
// Model and chassis share one frame: +x forward, +y up, +z to the right.
import * as THREE from "three";
import { glowTexture } from "./scenery.js";

// Tuned in a headless Rapier run: 0-100 km/h in about 3.5 s, top ~165 km/h.
const TUNING = {
  mass: 1000,
  engine: 8000, // newtons at the rear wheels from a standstill
  reverse: 3000,
  topSpeed: 46, // m/s, engine force fades to zero here
  brake: 40,
  rolling: 4, // engine braking when coasting (about 1.5 m/s²)
  handbrake: 15,
  maxSteer: 0.5, // radians at walking pace, less at speed
  grip: 2.2, // friction slip, front
  rearGrip: 2.0,
  driftGrip: 0.58, // rear grip multiplier with the handbrake on
  maxYawRate: 2.1, // rad/s; keeps a slide catchable
};

const WHEELS = [
  [1.32, -0.84], // front left
  [1.32, 0.84], // front right
  [-1.3, -0.84], // rear left
  [-1.3, 0.84], // rear right
];
export const WHEEL_RADIUS = 0.38;

export class Vehicle {
  constructor(world, RAPIER) {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setCanSleep(false)
        .setCcdEnabled(true) // no tunnelling through barriers at top speed
        .setLinearDamping(0.04)
        .setAngularDamping(0.8),
    );
    // A low centre of mass keeps the car on its wheels.
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(2.0, 0.35, 0.9)
        .setMassProperties(
          TUNING.mass,
          { x: 0, y: -0.35, z: 0 },
          { x: 500, y: 1700, z: 1500 },
          { w: 1, x: 0, y: 0, z: 0 },
        )
        .setFriction(0.1)
        .setRestitution(0.2),
      this.body,
    );
    this.controller = world.createVehicleController(this.body);
    WHEELS.forEach(([x, z], i) => {
      const c = this.controller;
      c.addWheel(
        { x, y: -0.1, z },
        { x: 0, y: -1, z: 0 },
        { x: 0, y: 0, z: -1 },
        0.3,
        WHEEL_RADIUS,
      );
      c.setWheelSuspensionStiffness(i, 30);
      c.setWheelSuspensionCompression(i, 2.3);
      c.setWheelSuspensionRelaxation(i, 2.8);
      c.setWheelMaxSuspensionForce(i, 1e5);
      c.setWheelMaxSuspensionTravel(i, 0.3);
      c.setWheelFrictionSlip(i, i < 2 ? TUNING.grip : TUNING.rearGrip);
    });
    this.steer = 0;
    this.slip = 0; // sideways speed, m/s (drift amount)
  }

  /** Puts the car at rest at `position`, facing `yaw`. */
  place(position, yaw) {
    const half = yaw / 2;
    this.body.setTranslation({ x: position.x, y: 0.75, z: position.z }, true);
    this.body.setRotation(
      { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) },
      true,
    );
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steer = 0;
  }

  /** Forward speed in m/s (negative when reversing). */
  get speed() {
    return this.controller.currentVehicleSpeed();
  }

  /** Applies one fixed step of input: { gas, brake, left, right, hand, stop } (0 or 1). */
  drive(input, dt) {
    const c = this.controller;
    const speed = this.speed;
    const steerTarget =
      ((input.left - input.right) * TUNING.maxSteer) /
      (1 + Math.abs(speed) / 30);
    // Steer smoothly; return to centre a little faster than turning in.
    const rate = steerTarget === 0 ? 5 : 3.2;
    this.steer += THREE.MathUtils.clamp(
      steerTarget - this.steer,
      -rate * dt,
      rate * dt,
    );

    // Engine force is negative because the chassis drives along +x.
    let force = 0;
    let brake = input.gas ? 0 : TUNING.rolling;
    if (input.gas)
      force =
        -TUNING.engine * Math.max(0, 1 - Math.max(speed, 0) / TUNING.topSpeed);
    if (input.brake) {
      if (speed > 1) brake = TUNING.brake;
      else force = TUNING.reverse * Math.max(0, 1 + speed / 12);
    }
    if (input.stop) brake = TUNING.brake * 0.5; // countdown and after the finish
    for (let i = 0; i < 4; i++) {
      const rear = i >= 2;
      c.setWheelSteering(i, rear ? 0 : this.steer);
      c.setWheelEngineForce(i, rear ? force : 0);
      c.setWheelBrake(i, rear && input.hand ? TUNING.handbrake : brake);
      if (rear)
        c.setWheelFrictionSlip(
          i,
          TUNING.rearGrip * (input.hand ? TUNING.driftGrip : 1),
        );
    }
    c.updateVehicle(dt);
  }

  /** After the physics step: cap the spin and measure the slide. */
  afterStep() {
    const w = this.body.angvel();
    if (Math.abs(w.y) > TUNING.maxYawRate)
      this.body.setAngvel(
        { x: w.x, y: Math.sign(w.y) * TUNING.maxYawRate, z: w.z },
        true,
      );
    const v = this.body.linvel();
    const q = this.body.rotation();
    // Sideways speed = velocity along the chassis z axis.
    const rightX = 2 * (q.x * q.z + q.w * q.y);
    const rightZ = 1 - 2 * (q.x * q.x + q.y * q.y);
    this.slip = v.x * rightX + v.z * rightZ;
  }
}

/** The model: body, cabin, wing, lights, underglow and four wheels. */
export function createCarModel() {
  const group = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({
    color: 0xff2e63,
    metalness: 0.55,
    roughness: 0.22,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x16141f,
    roughness: 0.6,
    metalness: 0.3,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x0b1026,
    metalness: 0.9,
    roughness: 0.05,
  });
  const add = (geometry, material, x, y, z, shadow = true) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    group.add(m);
    return m;
  };

  // Lower body, tapered towards the nose.
  const body = new THREE.BoxGeometry(4.2, 0.55, 1.95, 4, 1, 1);
  const p = body.attributes.position;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k);
    if (x > 1.2 && p.getY(k) > 0) p.setY(k, p.getY(k) - (x - 1.2) * 0.16);
    if (x > 1.6) p.setZ(k, p.getZ(k) * 0.93);
  }
  body.computeVertexNormals();
  add(body, paint, 0, -0.02, 0);
  add(new THREE.BoxGeometry(4.3, 0.2, 2.0), dark, 0, -0.3, 0);

  // Cabin with a sloped windscreen: shrink the top face.
  const cabin = new THREE.BoxGeometry(2.1, 0.55, 1.62);
  const c = cabin.attributes.position;
  for (let k = 0; k < c.count; k++)
    if (c.getY(k) > 0) {
      c.setX(k, c.getX(k) * 0.62 - 0.2);
      c.setZ(k, c.getZ(k) * 0.84);
    }
  cabin.computeVertexNormals();
  add(cabin, glass, -0.35, 0.5, 0);

  // Racing stripe and rear wing.
  const stripe = new THREE.MeshStandardMaterial({
    color: 0xf4f1ea,
    roughness: 0.4,
  });
  add(new THREE.BoxGeometry(3.2, 0.02, 0.34), stripe, -0.42, 0.262, 0, false);
  add(new THREE.BoxGeometry(0.5, 0.06, 2.0), paint, -1.95, 0.72, 0);
  for (const z of [-0.6, 0.6])
    add(new THREE.BoxGeometry(0.12, 0.45, 0.08), dark, -1.9, 0.48, z);

  // Lights: glowing faces, plus a real spot light for the road ahead.
  const headMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xfff4e0).multiplyScalar(5),
  });
  const tailMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xff1030).multiplyScalar(2),
  });
  for (const z of [-0.62, 0.62])
    add(
      new THREE.BoxGeometry(0.08, 0.13, 0.44),
      headMaterial,
      2.08,
      0.06,
      z,
      false,
    );
  add(
    new THREE.BoxGeometry(0.06, 0.1, 1.7),
    tailMaterial,
    -2.12,
    0.12,
    0,
    false,
  );

  const headlight = new THREE.SpotLight(0xffe8c8, 90, 75, 0.42, 0.55, 1.4);
  headlight.position.set(2.0, 0.3, 0);
  headlight.target.position.set(22, -1.2, 0);
  group.add(headlight, headlight.target);

  // Underglow: an additive cyan pool on the ground under the car.
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(6.4, 3.6).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: glowTexture(),
      color: 0x31e8ff,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  glow.position.y = -0.66;
  group.add(glow);

  // Wheels: a steering pivot holding a spinning tyre with a rim.
  const tyre = new THREE.CylinderGeometry(
    WHEEL_RADIUS,
    WHEEL_RADIUS,
    0.32,
    22,
  ).rotateX(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.24, 0.24, 0.34, 6).rotateX(
    Math.PI / 2,
  );
  const tyreMaterial = new THREE.MeshStandardMaterial({
    color: 0x141218,
    roughness: 0.9,
  });
  const rimMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8d8e8,
    metalness: 0.9,
    roughness: 0.25,
  });
  const wheels = WHEELS.map(([x, z]) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, -0.4, z);
    const spin = new THREE.Group();
    const t = new THREE.Mesh(tyre, tyreMaterial);
    t.castShadow = true;
    spin.add(t, new THREE.Mesh(rim, rimMaterial));
    pivot.add(spin);
    group.add(pivot);
    return { pivot, spin };
  });

  return { group, wheels, tailMaterial, headlight };
}

/** Copies the physics state onto the model. */
export function syncCar(model, vehicle) {
  const t = vehicle.body.translation();
  const q = vehicle.body.rotation();
  model.group.position.set(t.x, t.y, t.z);
  model.group.quaternion.set(q.x, q.y, q.z, q.w);
  const c = vehicle.controller;
  model.wheels.forEach(({ pivot, spin }, i) => {
    const length = c.wheelSuspensionLength(i) ?? 0.3;
    pivot.position.y = -0.1 - length;
    pivot.rotation.y = c.wheelSteering(i) ?? 0;
    spin.rotation.z = -(c.wheelRotation(i) ?? 0);
  });
}
