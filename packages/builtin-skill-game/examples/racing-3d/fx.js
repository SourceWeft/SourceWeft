// Pooled effects: soft particles (tyre smoke, sparks) and skid marks.
// Nothing is allocated per frame; every pool is a fixed-size ring.
import * as THREE from "three";

/** A pool of camera-facing soft dots with per-particle size, colour and fade. */
export class Particles {
  constructor(scene, { count, blending, gravity = 0, drag = 1 }) {
    this.count = count;
    this.gravity = gravity;
    this.drag = drag;
    this.next = 0;
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count).fill(1);
    this.velocity = new Float32Array(count * 3);
    this.grow = new Float32Array(count);
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.size = new THREE.BufferAttribute(new Float32Array(count), 1);
    this.alpha = new THREE.BufferAttribute(new Float32Array(count), 1);
    this.tint = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    for (const a of [this.position, this.size, this.alpha, this.tint])
      a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", this.position);
    geometry.setAttribute("size", this.size);
    geometry.setAttribute("alpha", this.alpha);
    geometry.setAttribute("tint", this.tint);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending,
      uniforms: { scale: { value: 400 } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute float alpha;
        attribute vec3 tint;
        uniform float scale;
        varying float vAlpha;
        varying vec3 vTint;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * scale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
          vAlpha = alpha;
          vTint = tint;
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying vec3 vTint;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vTint, a);
        }`,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, size, life, color, grow = 0) {
    const k = this.next;
    this.next = (k + 1) % this.count;
    this.position.setXYZ(k, x, y, z);
    this.velocity.set([vx, vy, vz], k * 3);
    this.size.setX(k, size);
    this.tint.setXYZ(k, color.r, color.g, color.b);
    this.life[k] = life;
    this.maxLife[k] = life;
    this.grow[k] = grow;
  }

  update(dt) {
    const p = this.position.array;
    const v = this.velocity;
    const damping = Math.exp(-this.drag * dt);
    for (let k = 0; k < this.count; k++) {
      if (this.life[k] <= 0) {
        this.alpha.array[k] = 0;
        continue;
      }
      this.life[k] -= dt;
      const t = Math.max(this.life[k], 0) / this.maxLife[k];
      v[k * 3 + 1] -= this.gravity * dt;
      for (let a = 0; a < 3; a++) {
        v[k * 3 + a] *= damping;
        p[k * 3 + a] += v[k * 3 + a] * dt;
      }
      if (p[k * 3 + 1] < 0.05) {
        p[k * 3 + 1] = 0.05;
        v[k * 3 + 1] *= -0.4;
      }
      this.size.array[k] += this.grow[k] * dt;
      this.alpha.array[k] = t * Math.min(1, (1 - t) * 8 + 0.2);
    }
    for (const a of [this.position, this.size, this.alpha, this.tint])
      a.needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
  }
}

/** Dark tyre streaks laid on the road while the car slides. */
export class SkidMarks {
  constructor(scene, count = 700) {
    this.mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.9, 0.3).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x060508,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
      count,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.max = count;
    this.next = 0;
    this.dummy = new THREE.Object3D();
    scene.add(this.mesh);
  }

  /** A streak at (x, z) pointing along `yaw`, `length` metres long. */
  add(x, z, yaw, length) {
    const d = this.dummy;
    d.position.set(x, 0.055, z);
    d.rotation.set(0, yaw, 0);
    d.scale.set(length / 0.9, 1, 1);
    d.updateMatrix();
    this.mesh.setMatrixAt(this.next, d.matrix);
    this.next = (this.next + 1) % this.max;
    this.mesh.count = Math.min(this.mesh.count + 1, this.max);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    this.mesh.count = 0;
    this.next = 0;
  }
}
