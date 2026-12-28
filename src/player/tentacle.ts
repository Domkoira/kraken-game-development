/**
 * A single arm: a chain of nodes that chases a goal curve. Goals are authored procedurally each
 * step (see poses.ts); implicit springs, momentum and length constraints turn them into motion.
 * Collision uses these node positions directly, so what you see is what hits.
 */
import { Vector3 } from 'three';

export const NODES = 22;

/** Who is in charge of an arm. */
export type ArmTask =
  | 'idle' | 'strike' | 'sweep' | 'reach' | 'hold' | 'guard' | 'charge' | 'burst' | 'feed' | 'throw' | 'retract' | 'limp';

/** What an arm is doing, as anyone watching would say it. */
export type ArmMode =
  | 'idle' | 'exploring' | 'reaching' | 'grabbing' | 'holding' | 'pulling' | 'dragging' | 'wrapping' | 'swinging'
  | 'whipping' | 'throwing' | 'blocking' | 'retracting' | 'charging' | 'feeding' | 'limp';

const MODE: Record<ArmTask, ArmMode> = {
  idle: 'idle', strike: 'whipping', sweep: 'swinging', reach: 'reaching', hold: 'holding', guard: 'blocking', charge: 'charging',
  burst: 'whipping', feed: 'feeding', throw: 'throwing', retract: 'retracting', limp: 'limp',
};

/** Follow-through after letting something go, then the time an arm takes to draw itself back in. */
const FOLLOW = 0.26;
const RETRACT = 0.42;

export class Tentacle {
  /** Current, previous-step positions, velocities and goals, xyz interleaved. */
  readonly p = new Float32Array(NODES * 3);
  readonly o = new Float32Array(NODES * 3);
  readonly v = new Float32Array(NODES * 3);
  readonly g = new Float32Array(NODES * 3);
  /** Goals of the step before, so an arm can keep up with a goal that is itself moving. */
  private readonly gp = new Float32Array(NODES * 3);
  /** Spring constant per node (1/s^2). */
  readonly k = new Float32Array(NODES);
  /** Segment rest lengths; muscle contracts and extends toward the goal's segment lengths. */
  readonly rest = new Float32Array(NODES);
  /** Radii after stretch compensation, for rendering and collision. */
  readonly radius = new Float32Array(NODES);

  task: ArmTask = 'idle';
  mode: ArmMode = 'idle';
  /** Seconds the current task has been running. */
  time = 0;
  /** Brief brightening when this arm hits or blocks. */
  flash = 0;
  /** How much of the body's velocity the chain inherits: 1 rides along, 0 drags fully. */
  carry = 0.86;
  damping = 0.8;
  /** Share of a moving goal's velocity the arm anticipates: 0 trails behind it, 1 stays right on it. */
  track = 0;
  /** What the end of the arm is wrapped round. The last few nodes stay on it exactly. */
  pinned: Vector3 | null = null;
  /** Direction something was just thrown, for the follow-through. */
  readonly flung = new Vector3(0, 0, 1);
  /** Seconds this arm has been told to keep its suckers to itself, after being hurt or shaken off. */
  sore = 0;
  /** A blow has gone home, and what it hit is solid to this arm again. */
  landed = false;
  /** Its own slow clock, which runs faster when the animal is roused. */
  sway = 0;
  /** -1..1: which way round its neighbours it winds. */
  twist = 0;
  /** 0..1: rolled up toward its suckers. */
  flex = 0;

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

  /** Nothing better to do: may be sent anywhere. */
  get free(): boolean {
    return this.task === 'idle' || this.task === 'guard' || this.task === 'retract' || (this.task === 'throw' && this.time > 0.1);
  }

  setTask(t: ArmTask): void {
    if (this.task !== t) {
      this.time = 0;
      this.gp.fill(NaN);
      this.track = 0;
      this.pinned = null;
      this.landed = false;
    }
    this.task = t;
    this.mode = MODE[t];
  }

  /** Let go with a flourish: the arm carries on the way the throw went before it comes home. */
  fling(dir: Vector3): void {
    this.setTask('throw');
    this.flung.copy(dir);
  }

  /** Tasks that end by themselves. */
  settle(): void {
    if (this.task === 'throw' && this.time > FOLLOW) this.setTask('retract');
    else if (this.task === 'retract' && this.time > RETRACT) this.setTask('idle');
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
    this.gp.set(this.g);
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

  /** Move node `i` out of something solid by `depth` along a unit normal. Speed is worked out from where it ends up. */
  shove(i: number, nx: number, ny: number, nz: number, depth: number): void {
    const j = i * 3;
    this.p[j] += nx * depth;
    this.p[j + 1] += ny * depth;
    this.p[j + 2] += nz * depth;
  }

  step(dt: number, bodyVel: Vector3, floor: (x: number, z: number) => number, touch?: (t: Tentacle) => void): void {
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt * 4);
    this.sore = Math.max(0, this.sore - dt);
    const { p, o, v, g, gp, k, rest, track } = this;
    const N = NODES;
    o.set(p);
    p[0] = g[0]; p[1] = g[1]; p[2] = g[2];
    const muscle = 1 - Math.exp(-14 * dt);
    const base = this.length / (N - 1);
    const follow = track > 0 && gp[0] === gp[0] ? track : 0, rate = 1 / dt;
    for (let i = 1; i < N; i++) {
      const j = i * 3;
      const s = i / (N - 1);
      const K = k[i];
      const D = 2 * Math.sqrt(K) * this.damping;
      const c = this.carry * (1 - s * 0.45);
      let wx = bodyVel.x * c, wy = bodyVel.y * c, wz = bodyVel.z * c;
      if (follow > 0) {
        // Damp toward the goal's own motion rather than the body's.
        let gx = (g[j] - gp[j]) * rate, gy = (g[j + 1] - gp[j + 1]) * rate, gz = (g[j + 2] - gp[j + 2]) * rate;
        const q = Math.sqrt(gx * gx + gy * gy + gz * gz), m = q > 90 ? 90 / q : 1;
        gx *= m; gy *= m; gz *= m;
        wx += (gx - wx) * follow; wy += (gy - wy) * follow; wz += (gz - wz) * follow;
      }
      // Implicit Euler on spring + damping: unconditionally stable at any stiffness and step.
      const den = 1 / (1 + D * dt + K * dt * dt);
      v[j] = (v[j] + dt * (K * (g[j] - p[j]) + D * wx)) * den;
      v[j + 1] = (v[j + 1] + dt * (K * (g[j + 1] - p[j + 1]) + D * wy)) * den;
      v[j + 2] = (v[j + 2] + dt * (K * (g[j + 2] - p[j + 2]) + D * wz)) * den;
      p[j] += v[j] * dt;
      p[j + 1] += v[j + 1] * dt;
      p[j + 2] += v[j + 2] * dt;
      const gl = Math.hypot(g[j] - g[j - 3], g[j + 1] - g[j - 2], g[j + 2] - g[j - 1]);
      rest[i] += (Math.min(gl, base * 1.9) - rest[i]) * muscle;
    }
    gp.set(g);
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
    touch?.(this);
    if (this.pinned) {
      // Suckers do not slide: whatever error is left at the tip is spread back along the last third.
      const e = (N - 1) * 3, from = N - 8;
      const dx = this.pinned.x - p[e], dy = this.pinned.y - p[e + 1], dz = this.pinned.z - p[e + 2];
      for (let i = from; i < N; i++) {
        const u = (i - from + 1) / (N - from), w = u * u * (3 - 2 * u), j = i * 3;
        p[j] += dx * w;
        p[j + 1] += dy * w;
        p[j + 2] += dz * w;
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
