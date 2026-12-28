import { Matrix4, Quaternion, Vector3 } from 'three';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const saturate = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = saturate((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Frame-rate independent exponential approach. `rate` is roughly 1/time-constant. */
export const damp = (a: number, b: number, rate: number, dt: number): number =>
  a + (b - a) * (1 - Math.exp(-rate * dt));

/** Signed shortest difference b - a, wrapped to [-PI, PI]. */
export const angleDelta = (a: number, b: number): number => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};
export const dampAngle = (a: number, b: number, rate: number, dt: number): number =>
  a + angleDelta(a, b) * (1 - Math.exp(-rate * dt));

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - saturate(t), 3);
export const easeInCubic = (t: number): number => Math.pow(saturate(t), 3);
export const easeInOut = (t: number): number => {
  t = saturate(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
/** Small, fast, seedable PRNG (mulberry32). */
export class RNG {
  private s: number;
  constructor(seed = 1) {
    this.s = seed >>> 0;
  }
  seed(seed: number): void {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  int(a: number, b: number): number {
    return Math.floor(this.range(a, b + 1));
  }
  sign(): number {
    return this.next() < 0.5 ? -1 : 1;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length) % arr.length];
  }
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  /** Uniform random direction written into `out`. */
  dir(out: Vector3): Vector3 {
    const z = this.range(-1, 1);
    const a = this.range(0, TAU);
    const r = Math.sqrt(1 - z * z);
    return out.set(r * Math.cos(a), z, r * Math.sin(a));
  }
}

/** Gameplay randomness. Seedable so automated play-tests are reproducible. */
export const rng = new RNG((Date.now() ^ 0x9e3779b9) >>> 0);
/** Cosmetic randomness. Kept separate so visuals never perturb the simulation stream. */
export const vrng = new RNG(1337);

export const UP = new Vector3(0, 1, 0);

/** Closest point on segment ab to p; returns the parameter t in [0,1]. */
export function closestOnSegment(p: Vector3, a: Vector3, b: Vector3, out: Vector3): number {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t = len2 < 1e-9 ? 0 : saturate(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2);
  out.set(a.x + abx * t, a.y + aby * t, a.z + abz * t);
  return t;
}

const _x = new Vector3();
const _y = new Vector3();
const _z = new Vector3();
const _m = new Matrix4();

/** Quaternion whose local +Y is `up` and whose local +Z is as close as possible to `fwd`. */
export function basisFromUpForward(up: Vector3, fwd: Vector3, out: Quaternion): Quaternion {
  _y.copy(up).normalize();
  _z.copy(fwd).addScaledVector(_y, -fwd.dot(_y));
  if (_z.lengthSq() < 1e-6) {
    _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
    if (_z.lengthSq() < 1e-6) _z.set(1, 0, 0).addScaledVector(_y, -_y.x);
  }
  _z.normalize();
  _x.crossVectors(_y, _z);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

/** Quaternion whose local +Z is `fwd` and whose local +Y is as close as possible to `up`. */
export function basisFromForwardUp(fwd: Vector3, up: Vector3, out: Quaternion): Quaternion {
  _z.copy(fwd).normalize();
  _y.copy(up).addScaledVector(_z, -up.dot(_z));
  if (_y.lengthSq() < 1e-6) _y.set(0, 0, 1).addScaledVector(_z, -_z.z);
  _y.normalize();
  _x.crossVectors(_y, _z);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

/** Ray vs sphere. Returns distance along the ray or -1. `dir` must be normalised. */
export function raySphere(o: Vector3, dir: Vector3, c: Vector3, r: number): number {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const q = ox * ox + oy * oy + oz * oz - r * r;
  const h = b * b - q;
  if (h < 0) return -1;
  const s = Math.sqrt(h);
  const t0 = -b - s;
  if (t0 >= 0) return t0;
  const t1 = -b + s;
  return t1 >= 0 ? 0 : -1;
}

/**
 * Time for a projectile of speed `s` launched from the origin to meet a target at relative
 * position `d` moving with velocity `v`. Returns a sensible positive time even with no solution.
 */
export function interceptTime(d: Vector3, v: Vector3, s: number): number {
  const a = v.lengthSq() - s * s;
  const b = 2 * d.dot(v);
  const c = d.lengthSq();
  const fallback = Math.sqrt(c) / s;
  if (Math.abs(a) < 1e-4) return Math.abs(b) < 1e-4 ? fallback : Math.max(-c / b, 0);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return fallback;
  const q = Math.sqrt(disc);
  const t1 = (-b - q) / (2 * a);
  const t2 = (-b + q) / (2 * a);
  const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
  return lo > 0 ? lo : hi > 0 ? hi : fallback;
}
