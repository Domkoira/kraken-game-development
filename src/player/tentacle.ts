/**
 * A single arm: a chain of nodes that chases a goal curve. Goals are authored procedurally each
 * step (see poses.ts); implicit springs, momentum and length constraints turn them into motion.
 * Collision uses these node positions directly, so what you see is what hits.
 */
import { Vector3 } from 'three';

export const NODES = 22;

export type ArmTask = 'idle' | 'strike' | 'reach' | 'hold' | 'guard' | 'charge' | 'burst' | 'feed' | 'limp';

export class Tentacle {
  /** Current, previous-step positions, velocities and goals, xyz interleaved. */
  readonly p = new Float32Array(NODES * 3);
  readonly o = new Float32Array(NODES * 3);
  readonly v = new Float32Array(NODES * 3);
  readonly g = new Float32Array(NODES * 3);
  /** Spring constant per node (1/s^2). */
  readonly k = new Float32Array(NODES);
  /** Segment rest lengths; muscle contracts and extends toward the goal's segment lengths. */
  readonly rest = new Float32Array(NODES);
  /** Radii after stretch compensation, for rendering and collision. */
  readonly radius = new Float32Array(NODES);

  task: ArmTask = 'idle';
  /** Seconds the current task has been running. */
  time = 0;
  /** Brief brightening when this arm hits or blocks. */
  flash = 0;
  /** How much of the body's velocity the chain inherits: 1 rides along, 0 drags fully. */
  carry = 0.86;
  damping = 0.8;

  constructor(
    readonly index: number,
    /** Ring angle around the body: 0 = forward, positive = right. */
    readonly angle: number,
    readonly length: number,
    readonly thickness: number,
  ) {
    this.rest.fill(length / (NODES - 1));
    this.k.fill(40);
  }

  /** -1 left .. +1 right, for choosing arms by side. */
  get side(): number {
    return Math.sin(this.angle);
  }
  get front(): number {
    return Math.cos(this.angle);
  }

  setTask(t: ArmTask): void {
    if (this.task !== t) this.time = 0;
    this.task = t;
  }

  node(i: number, out: Vector3): Vector3 {
    const j = i * 3;
    return out.set(this.p[j], this.p[j + 1], this.p[j + 2]);
  }
  tip(out: Vector3): Vector3 {
    return this.node(NODES - 1, out);
  }
  setGoal(i: number, x: number, y: number, z: number): void {
    const j = i * 3;
    this.g[j] = x;
    this.g[j + 1] = y;
    this.g[j + 2] = z;
  }

  /** Spring profile from root to tip. */
  stiffness(root: number, tip: number): void {
    for (let i = 0; i < NODES; i++) {
      const s = i / (NODES - 1);
      this.k[i] = root + (tip - root) * s;
    }
  }

  /** Drop the chain onto its goals (spawn, teleport). */
  snap(): void {
    this.p.set(this.g);
    this.o.set(this.g);
    this.v.fill(0);
  }

  translate(x: number, y: number, z: number): void {
    for (let i = 0; i < NODES * 3; i += 3) {
      this.p[i] += x; this.p[i + 1] += y; this.p[i + 2] += z;
      this.o[i] += x; this.o[i + 1] += y; this.o[i + 2] += z;
    }
  }

  kick(from: Vector3, impulse: Vector3, radius: number): void {
    for (let i = 3; i < NODES; i++) {
      const j = i * 3;
      const d = Math.hypot(this.p[j] - from.x, this.p[j + 1] - from.y, this.p[j + 2] - from.z);
      const w = 1 - d / radius;
      if (w <= 0) continue;
      this.v[j] += impulse.x * w;
      this.v[j + 1] += impulse.y * w;
      this.v[j + 2] += impulse.z * w;
    }
  }

  step(dt: number, bodyVel: Vector3, floor: (x: number, z: number) => number): void {
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt * 4);
    const { p, o, v, g, k, rest } = this;
    const N = NODES;
    o.set(p);
    p[0] = g[0]; p[1] = g[1]; p[2] = g[2];
    const muscle = 1 - Math.exp(-14 * dt);
    const base = this.length / (N - 1);
    for (let i = 1; i < N; i++) {
      const j = i * 3;
      const s = i / (N - 1);
      const K = k[i];
      const D = 2 * Math.sqrt(K) * this.damping;
      const c = this.carry * (1 - s * 0.45);
      // Implicit Euler on spring + damping: unconditionally stable at any stiffness and step.
      const den = 1 / (1 + D * dt + K * dt * dt);
      v[j] = (v[j] + dt * (K * (g[j] - p[j]) + D * bodyVel.x * c)) * den;
      v[j + 1] = (v[j + 1] + dt * (K * (g[j + 1] - p[j + 1]) + D * bodyVel.y * c)) * den;
      v[j + 2] = (v[j + 2] + dt * (K * (g[j + 2] - p[j + 2]) + D * bodyVel.z * c)) * den;
      p[j] += v[j] * dt;
      p[j + 1] += v[j + 1] * dt;
      p[j + 2] += v[j + 2] * dt;
      const gl = Math.hypot(g[j] - g[j - 3], g[j + 1] - g[j - 2], g[j + 2] - g[j - 1]);
      rest[i] += (Math.min(gl, base * 1.9) - rest[i]) * muscle;
    }
    const inv = 1 / dt;
    for (let i = 1; i < N; i++) {
      const j = i * 3;
      const dx = p[j] - p[j - 3], dy = p[j + 1] - p[j - 2], dz = p[j + 2] - p[j - 1];
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
      const q = rest[i] / L;
      // Resist stretching firmly, compression softly, so the arm bunches like flesh.
      const m = q < 1 ? q : 1 + (q - 1) * 0.35;
      p[j] = p[j - 3] + dx * m;
      p[j + 1] = p[j - 2] + dy * m;
      p[j + 2] = p[j - 1] + dz * m;
      if (i > 3 && (i & 1) === 0) {
        const f = floor(p[j], p[j + 2]) + 0.35;
        if (p[j + 1] < f) p[j + 1] = f;
      }
    }
    // Muscle has no elbows: sharp joints are spread along the arm, gentle curves are left alone.
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < N - 1; i++) {
        const j = i * 3;
        const dx = (p[j - 3] + p[j + 3]) * 0.5 - p[j], dy = (p[j - 2] + p[j + 4]) * 0.5 - p[j + 1], dz = (p[j - 1] + p[j + 5]) * 0.5 - p[j + 2];
        const u = (Math.sqrt(dx * dx + dy * dy + dz * dz) / base - 0.16) * 2;
        if (u <= 0) continue;
        const m = 0.62 * Math.min(1, u);
        p[j] += dx * m;
        p[j + 1] += dy * m;
        p[j + 2] += dz * m;
      }
    }
    for (let i = 1; i < N; i++) {
      const j = i * 3;
      const cap = 190;
      v[j] = Math.max(-cap, Math.min(cap, (p[j] - o[j]) * inv));
      v[j + 1] = Math.max(-cap, Math.min(cap, (p[j + 1] - o[j + 1]) * inv));
      v[j + 2] = Math.max(-cap, Math.min(cap, (p[j + 2] - o[j + 2]) * inv));
    }
    for (let i = 0; i < N; i++) {
      const s = i / (N - 1);
      const stretch = i === 0 ? 1 : rest[i] / base;
      const thin = Math.min(1.25, Math.max(0.72, 1 / Math.sqrt(Math.max(stretch, 0.35))));
      const club = Math.exp(-Math.pow((s - 0.93) / 0.06, 2)) * 0.13;
      this.radius[i] = (this.thickness * (1 - Math.pow(s, 0.8) * 0.9) + club) * (i === 0 ? 1 : thin);
    }
  }
}
