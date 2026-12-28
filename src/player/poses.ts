/** Goal curves for every tentacle behaviour. Each function writes `t.g` and the spring profile. */
import { Quaternion, Vector3 } from 'three';
import { clamp, easeInCubic, easeOutCubic, lerp, saturate, smoothstep } from '../core/math';
import { NODES, type Tentacle } from './tentacle';

export interface BodyFrame {
  pos: Vector3;
  vel: Vector3;
  speed: number;
  quat: Quaternion;
  /** Unit vector from the arms toward the mantle tip. */
  axis: Vector3;
  /** Horizontal facing and its right-hand perpendicular. */
  fwd: Vector3;
  right: Vector3;
  time: number;
  /** 0 submerged .. 1 floating at the surface. */
  surfaced: number;
  /** Swim stroke phase in radians. */
  stroke: number;
  seaY: number;
}

const ROOT_Y = -1.9;
const ROOT_R = 1.75;
const N = NODES;

const A = new Vector3();
const O = new Vector3();
const S = new Vector3();
const R = new Vector3();
const T1 = new Vector3();
const T2 = new Vector3();
const Q = new Quaternion();

/** World position where arm `t` leaves the body. */
export function rootOf(t: Tentacle, f: BodyFrame, out: Vector3): Vector3 {
  return out.set(-Math.sin(t.angle) * ROOT_R, ROOT_Y, Math.cos(t.angle) * ROOT_R).applyQuaternion(f.quat).add(f.pos);
}

export function outwardOf(t: Tentacle, f: BodyFrame, out: Vector3): Vector3 {
  return out.set(-Math.sin(t.angle), 0, Math.cos(t.angle)).applyQuaternion(f.quat);
}

/** Idle drift, streaming swim and the raised, swaying menace of a surfaced Kraken, blended by speed. */
export function poseFree(t: Tentacle, f: BodyFrame): void {
  rootOf(t, f, R);
  outwardOf(t, f, O);
  A.copy(f.axis);
  S.crossVectors(A, O);
  const w = smoothstep(4, 20, f.speed);
  const raise = f.surfaced * (1 - w) * (t.index % 2 === 0 ? 1 : 0);
  const inv = 1 / Math.max(f.speed, 0.01);
  const tx = -f.vel.x * inv, ty = -f.vel.y * inv, tz = -f.vel.z * inv;
  const ph = f.time * 1.12 + t.index * 2.399;
  const open = 0.5 + 0.5 * Math.sin(f.stroke + (t.index & 1) * 0.35);
  const seg = t.length / (N - 1);
  let x = R.x, y = R.y, z = R.z;
  t.setGoal(0, x, y, z);
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    const u1 = Math.sin(ph - s * 4.7) * (0.14 + 0.52 * s);
    const u2 = Math.cos(ph * 0.77 - s * 3.9 + 1.3) * (0.08 + 0.4 * s);
    // Idle: flow out and down, tips curling back up.
    const io = 1.0 - 0.5 * s + u2, id = -(0.62 - 1.35 * s * s);
    let dx = O.x * io + A.x * id + S.x * u1;
    let dy = O.y * io + A.y * id + S.y * u1;
    let dz = O.z * io + A.z * id + S.z * u1;
    if (raise > 0.01) {
      const up = smoothstep(0.02, 0.26, s) * 1.25 - smoothstep(0.68, 1, s) * 1.75;
      const ou = 0.95 * (1 - smoothstep(0, 0.34, s)) + smoothstep(0.58, 0.9, s) * 1.0;
      const sw = Math.sin(ph * 0.8 - s * 2.4) * 0.45 * s;
      dx = lerp(dx, O.x * ou + S.x * sw, raise);
      dy = lerp(dy, up + O.y * ou * 0.3, raise);
      dz = lerp(dz, O.z * ou + S.z * sw, raise);
    }
    if (w > 0.01) {
      const spread = (0.34 + 0.62 * open) * Math.pow(1 - s, 1.25);
      const wob = Math.sin(f.stroke * 1.0 - s * 5.4 + t.index * 0.8) * (0.05 + 0.24 * s);
      const wob2 = Math.cos(f.stroke * 0.8 - s * 4.6 + t.index * 1.7) * 0.2 * s;
      dx = lerp(dx, tx * 1.2 + O.x * (spread + wob2) + S.x * wob, w);
      dy = lerp(dy, ty * 1.2 + O.y * (spread + wob2) + S.y * wob, w);
      dz = lerp(dz, tz * 1.2 + O.z * (spread + wob2) + S.z * wob, w);
    }
    const n = seg / (Math.hypot(dx, dy, dz) || 1);
    x += dx * n; y += dy * n; z += dz * n;
    // Lowered arms stay in the water; only raised ones break the surface at rest.
    if (raise < 0.5 && f.surfaced > 0.2 && y > f.seaY - 0.6) y = lerp(y, f.seaY - 0.6, f.surfaced * (1 - w));
    t.setGoal(i, x, y, z);
  }
  t.stiffness(lerp(95, 230, w), lerp(20, 34, w));
  t.damping = 0.78;
  t.carry = 0.9;
}

export interface SwingShape {
  /** World point being struck. */
  target: Vector3;
  /** Rotation axis of the swing, perpendicular to the strike direction. */
  axis: Vector3;
  wound: number;
  through: number;
  wind: number;
  swing: number;
  /** Time at which the arm connected and began to recoil, or -1. */
  hitAt: number;
}

/**
 * Whip: the root leads and the tip follows, so a wave of motion cracks toward the target. The arm
 * stays gathered until it is nearly on line, then extends, which lands the blow where you aimed.
 */
export function poseStrike(t: Tentacle, f: BodyFrame, sw: SwingShape, time: number): void {
  rootOf(t, f, R);
  T1.subVectors(sw.target, R);
  const dist = Math.max(T1.length(), 0.1);
  T1.multiplyScalar(1 / dist);
  // Follow through past the contact point: flesh lags its goal, and the hull stops the arm anyway.
  const full = clamp((dist + 5.5) / t.length, 0.55, 1.75);
  const u = saturate((time - sw.wind) / sw.swing);
  const reach = lerp(0.62, full, smoothstep(0.3, 0.72, u));
  const seg = (t.length / (N - 1)) * reach;
  let x = R.x, y = R.y, z = R.z;
  t.setGoal(0, x, y, z);
  const lag = 0.055;
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    let ang: number;
    if (time < sw.wind) {
      ang = sw.wound * easeOutCubic(time / sw.wind) * (0.45 + 0.7 * s);
    } else if (sw.hitAt >= 0) {
      const r = saturate((time - sw.hitAt) / 0.22);
      ang = Math.sign(sw.wound) * (0.05 + 0.42 * easeOutCubic(r)) * s;
    } else {
      const q = saturate((time - sw.wind - lag * s) / sw.swing);
      ang = lerp(sw.wound * (0.45 + 0.7 * s), sw.through * (0.5 + 0.5 * s), q * q * (3 - 2 * q));
    }
    Q.setFromAxisAngle(sw.axis, ang);
    T2.copy(T1).applyQuaternion(Q);
    x += T2.x * seg; y += T2.y * seg; z += T2.z * seg;
    t.setGoal(i, x, y, z);
  }
  t.stiffness(1500, 760);
  t.damping = 0.72;
  t.carry = 1;
}

const SAMPLES = 46;
const cx = new Float32Array(SAMPLES);
const cy = new Float32Array(SAMPLES);
const cz = new Float32Array(SAMPLES);
const cl = new Float32Array(SAMPLES);

/** Lay the arm along a Catmull-Rom curve through `pts` (first point must be the root). */
export function poseCurve(t: Tentacle, pts: readonly Vector3[], kRoot: number, kTip: number): void {
  const m = pts.length - 1;
  for (let i = 0; i < SAMPLES; i++) {
    const u = (i / (SAMPLES - 1)) * m;
    const j = Math.min(Math.floor(u), m - 1);
    const h = u - j;
    const p1 = pts[j], p2 = pts[j + 1];
    const p0 = pts[Math.max(j - 1, 0)], p3 = pts[Math.min(j + 2, m)];
    const h2 = h * h, h3 = h2 * h;
    const a = -0.5 * h3 + h2 - 0.5 * h, b = 1.5 * h3 - 2.5 * h2 + 1, c = -1.5 * h3 + 2 * h2 + 0.5 * h, d = 0.5 * h3 - 0.5 * h2;
    cx[i] = p0.x * a + p1.x * b + p2.x * c + p3.x * d;
    cy[i] = p0.y * a + p1.y * b + p2.y * c + p3.y * d;
    cz[i] = p0.z * a + p1.z * b + p2.z * c + p3.z * d;
    cl[i] = i === 0 ? 0 : cl[i - 1] + Math.hypot(cx[i] - cx[i - 1], cy[i] - cy[i - 1], cz[i] - cz[i - 1]);
  }
  const L = cl[SAMPLES - 1];
  let k = 0;
  for (let i = 0; i < N; i++) {
    const want = (i / (N - 1)) * L;
    while (k < SAMPLES - 2 && cl[k + 1] < want) k++;
    const h = saturate((want - cl[k]) / Math.max(cl[k + 1] - cl[k], 1e-5));
    t.setGoal(i, lerp(cx[k], cx[k + 1], h), lerp(cy[k], cy[k + 1], h), lerp(cz[k], cz[k + 1], h));
  }
  t.stiffness(kRoot, kTip);
  t.damping = 0.85;
  t.carry = 1;
}

/** Coil tight around the body, spinning faster as the charge builds. */
export function poseCharge(t: Tentacle, f: BodyFrame, charge: number, spin: number): void {
  const seg = N - 1;
  rootOf(t, f, R);
  t.setGoal(0, R.x, R.y, R.z);
  const tremble = Math.sin(f.time * 47 + t.index * 1.9) * 0.16 * charge;
  for (let i = 1; i < N; i++) {
    const s = i / seg;
    const a = t.angle + spin + s * (3.2 + charge * 1.5);
    const r = lerp(2.2, 5.6 - charge * 1.7, Math.sin(Math.min(1, s * 1.35) * Math.PI * 0.5)) + tremble * s;
    const h = lerp(ROOT_Y, 4.6 - charge * 1.1, smoothstep(0.02, 1, s)) + Math.sin(s * 9 + f.time * 6) * 0.3;
    T1.set(-Math.sin(a) * r, h, Math.cos(a) * r).applyQuaternion(f.quat).add(f.pos);
    t.setGoal(i, T1.x, T1.y, T1.z);
  }
  t.stiffness(520, 170);
  t.damping = 0.8;
  t.carry = 1;
}

/**
 * Maw open: the arms bloom around the mouth like a flower that eats, out, then forward, tips curling away.
 * Blended by `k` over whatever pose is already in the goal.
 */
export function poseGape(t: Tentacle, f: BodyFrame, k: number): void {
  rootOf(t, f, R);
  outwardOf(t, f, O);
  S.crossVectors(f.axis, O);
  const seg = t.length / (N - 1);
  let x = R.x, y = R.y, z = R.z;
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    const out = 1.25 - 0.8 * smoothstep(0.05, 0.42, s) + 1.5 * smoothstep(0.6, 0.95, s);
    const on = 0.1 + 0.95 * smoothstep(0, 0.35, s) - 1.7 * smoothstep(0.66, 1, s);
    const w = Math.sin(f.time * 6 + t.index * 1.7 - s * 6) * 0.16 * s;
    const dx = O.x * out - f.axis.x * on + S.x * w, dy = O.y * out - f.axis.y * on + S.y * w, dz = O.z * out - f.axis.z * on + S.z * w;
    const n = seg / (Math.hypot(dx, dy, dz) || 1), j = i * 3;
    x += dx * n;
    y += dy * n;
    z += dz * n;
    t.setGoal(i, lerp(t.g[j], x, k), lerp(t.g[j + 1], y, k), lerp(t.g[j + 2], z, k));
  }
  if (k > 0.25) t.stiffness(560, 230);
}

/** Rupture release: every arm cracks outward, then slams down through the surface. */
export function poseBurst(t: Tentacle, f: BodyFrame, time: number, reach: number): void {
  rootOf(t, f, R);
  const a = t.angle;
  T1.copy(f.fwd).multiplyScalar(Math.cos(a)).addScaledVector(f.right, Math.sin(a));
  const high = t.index % 2 === 0;
  const out = easeOutCubic(time / 0.2);
  const fall = easeInCubic((time - 0.2) / 0.4);
  const L = lerp(0.45, reach, out) * t.length;
  const seg = L / (N - 1);
  let x = R.x, y = R.y, z = R.z;
  t.setGoal(0, x, y, z);
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    const lift = high ? lerp(0.95, -0.42, fall) * (0.4 + s) : lerp(0.22, -0.1, fall);
    const e = lift + Math.sin(s * 5 - time * 22) * 0.16 * (1 - fall);
    const ce = Math.cos(e), se = Math.sin(e);
    x += T1.x * ce * seg; y += se * seg; z += T1.z * ce * seg;
    t.setGoal(i, x, y, z);
  }
  t.stiffness(1300, 620);
  t.damping = 0.8;
  t.carry = 0.8;
}

/** Lifeless drift. */
export function poseLimp(t: Tentacle, f: BodyFrame): void {
  rootOf(t, f, R);
  outwardOf(t, f, O);
  const seg = t.length / (N - 1);
  let x = R.x, y = R.y, z = R.z;
  t.setGoal(0, x, y, z);
  const ph = f.time * 0.6 + t.index * 2.4;
  for (let i = 1; i < N; i++) {
    const s = i / (N - 1);
    const dx = O.x * (0.7 - s * 0.3) + Math.sin(ph - s * 3) * 0.3 * s;
    const dy = 0.3 + s * 1.15;
    const dz = O.z * (0.7 - s * 0.3) + Math.cos(ph - s * 3) * 0.3 * s;
    const n = seg / Math.hypot(dx, dy, dz);
    x += dx * n; y += dy * n; z += dz * n;
    t.setGoal(i, x, y, z);
  }
  t.stiffness(60, 5);
  t.damping = 1.1;
  t.carry = 0.6;
}
