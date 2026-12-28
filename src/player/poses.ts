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
  /** Unit vectors back along the path swum, xyz for each segment of an arm. */
  trail: Float32Array;
  /** 0..1: thrown wide to stop. */
  brake: number;
  /** 0..1: roused by prey, nursing wounds, lying in wait. */
  hunt: number;
  wary: number;
  stalk: number;
}

/** The arms leave the body in a ring: how high, and how far from its middle. */
export const ROOT_Y = -1.9;
export const ROOT_R = 1.75;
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
  const { trail, brake, hunt, wary, stalk } = f;
  const ph = t.sway + t.index * 2.399;
  // Prey about: the arms that can reach forward do. In pain: all of them are kept close.
  const lead = hunt * (1 - w) * Math.max(0, t.front + 0.25) * 0.8, close = wary * (1 - 0.5 * w);
  const loose = 1 - 0.62 * stalk, twitch = stalk * (1 - w) * 0.14 * Math.sin(f.time * 8.3 + t.index * 2.1) * Math.max(0, Math.sin(f.time * 0.9 + t.index));
  const roll = t.flex * 5.4, wind = t.twist * w;
  const open = 0.5 + 0.5 * Math.sin(f.stroke + (t.index & 1) * 0.3);
  const seg = t.length / (N - 1);
  let x = R.x, y = R.y, z = R.z;
  t.setGoal(0, x, y, z);
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    const u1 = Math.sin(ph - s * 4.7) * (0.14 + 0.52 * s) * loose + twitch * smoothstep(0.7, 1, s);
    const u2 = Math.cos(ph * 0.77 - s * 3.9 + 1.3) * (0.08 + 0.4 * s) * loose;
    // Idle: flow out and down, tips curling back up.
    const io = (1.0 - 0.5 * s) * (1 - 0.3 * stalk) + u2 - close * (0.25 + 0.75 * smoothstep(0.35, 0.9, s));
    const id = -(0.62 - 1.35 * s * s) * (1 - 0.55 * lead) - close * 0.55 * (1 - s) - stalk * 0.25;
    const on = lead * (0.25 + 1.15 * s * (1 - 0.7 * s));
    let dx = O.x * io + A.x * id + S.x * u1 + f.fwd.x * on;
    let dy = O.y * io + A.y * id + S.y * u1 + lead * 0.35 * smoothstep(0.45, 1, s);
    let dz = O.z * io + A.z * id + S.z * u1 + f.fwd.z * on;
    if (raise > 0.01) {
      const up = smoothstep(0.02, 0.26, s) * 1.25 - smoothstep(0.68, 1, s) * 1.75;
      const ou = 0.95 * (1 - smoothstep(0, 0.34, s)) + smoothstep(0.58, 0.9, s) * 1.0;
      const sw = Math.sin(ph * 0.8 - s * 2.4) * 0.45 * s;
      dx = lerp(dx, O.x * ou + S.x * sw, raise);
      dy = lerp(dy, up + O.y * ou * 0.3, raise);
      dz = lerp(dz, O.z * ou + S.z * sw, raise);
    }
    if (w > 0.01) {
      // The ring of arms opens and claps shut with every stroke, and is flung wide to brake.
      const spread = ((0.26 + 0.8 * open) * Math.pow(1 - s, 1.25) + brake * 1.5 * Math.pow(1 - s, 0.6)) * (1 - 0.3 * close);
      const wob = Math.sin(f.stroke * 1.0 - s * 5.4 + t.index * 0.8) * (0.05 + 0.24 * s) + wind * (0.62 - 0.5 * s);
      const wob2 = Math.cos(f.stroke * 0.8 - s * 4.6 + t.index * 1.7) * 0.2 * s;
      const j = (i - 1) * 3, back = 1.2 - 0.75 * brake;
      dx = lerp(dx, trail[j] * back + O.x * (spread + wob2) + S.x * wob, w);
      dy = lerp(dy, trail[j + 1] * back + O.y * (spread + wob2) + S.y * wob, w);
      dz = lerp(dz, trail[j + 2] * back + O.z * (spread + wob2) + S.z * wob, w);
    }
    if (roll > 0.02) {
      // Roll it up toward the suckers, tip first.
      const a = roll * s * s, c = Math.cos(a), q = Math.sin(a);
      const cx = S.y * dz - S.z * dy, cy = S.z * dx - S.x * dz, cz = S.x * dy - S.y * dx;
      const along = (S.x * dx + S.y * dy + S.z * dz) * (1 - c);
      dx = dx * c + cx * q + S.x * along;
      dy = dy * c + cy * q + S.y * along;
      dz = dz * c + cz * q + S.z * along;
    }
    const n = seg / (Math.hypot(dx, dy, dz) || 1);
    x += dx * n; y += dy * n; z += dz * n;
    // Lowered arms stay in the water; only raised ones break the surface at rest.
    if (raise < 0.5 && f.surfaced > 0.2 && y > f.seaY - 0.6) y = lerp(y, f.seaY - 0.6, f.surfaced * (1 - w));
    t.setGoal(i, x, y, z);
  }
  const quick = 1 + 0.7 * hunt * (1 - w);
  t.stiffness(lerp(95, 230, w) * quick, lerp(20, 34, w) * quick);
  t.damping = 0.78;
  t.carry = 0.9;
}

/**
 * Settled on the sea bed: every arm runs down to the ground, out along it and round into a slow curl, like the
 * roots of something. `k` is how far it has given in to that, on top of whatever pose is there already.
 */
export function poseRest(t: Tentacle, f: BodyFrame, k: number, floor: (x: number, z: number) => number): void {
  rootOf(t, f, R);
  const seg = t.length / (N - 1);
  // Outward on the level, whichever way the body leans.
  outwardOf(t, f, O);
  const flat = Math.hypot(O.x, O.z) || 1, ox = O.x / flat, oz = O.z / flat;
  const side = t.index & 1 ? 1 : -1, bias = Math.sin(t.index * 2.7) * 0.22;
  let x = R.x, y = R.y, z = R.z;
  for (let i = 1; i < N; i++) {
    const s = (i - 0.5) / (N - 1);
    const creep = Math.sin(f.time * 0.31 + t.index * 2.1 - s * 3.6) * 0.16 * s;
    const a = bias + creep + side * (3.9 * s * s * s * s + (4.6 * t.flex + 1.6 * f.wary) * s * s);
    const c = Math.cos(a), q = Math.sin(a);
    const dx = ox * c + oz * q, dz = oz * c - ox * q;
    const dy = clamp((floor(x + dx * seg, z + dz * seg) + t.radius[i] * 0.9 + 0.25 - y) / seg, -1.9, 1.1);
    const n = seg / Math.hypot(dx, dy, dz);
    x += dx * n; y += dy * n; z += dz * n;
    const j = i * 3;
    t.setGoal(i, lerp(t.g[j], x, k), lerp(t.g[j + 1], y, k), lerp(t.g[j + 2], z, k));
  }
  t.stiffness(lerp(95, 70, k), lerp(20, 15, k));
  t.damping = lerp(0.78, 1, k);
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

const P = Array.from({ length: 4 }, () => new Vector3());

const COIL = Array.from({ length: 7 }, () => new Vector3());

const was = new Float32Array(N * 3);

/** Go and feel something: the curve through `pts`, blended by `k` over whatever the arm was going to do. */
export function poseFeel(t: Tentacle, f: BodyFrame, pts: Vector3[], k: number): void {
  was.set(t.g);
  rootOf(t, f, pts[0]);
  poseCurve(t, pts, lerp(95, 170, k), lerp(26, 90, k));
  for (let i = 0; i < t.g.length; i++) t.g[i] = lerp(was[i], t.g[i], k);
  t.carry = 0.95;
}

/** Shy from something. `from` points at it: the arm comes up in between, and rolls over the head. */
export function poseFlinch(t: Tentacle, f: BodyFrame, from: Vector3, k: number): void {
  was.set(t.g);
  rootOf(t, f, P[0]);
  outwardOf(t, f, O);
  P[1].copy(P[0]).addScaledVector(O, 3.2).addScaledVector(from, 2.6);
  P[2].copy(f.pos).addScaledVector(from, 7.4).addScaledVector(O, 2.4).addScaledVector(f.axis, 1.6);
  P[3].copy(f.pos).addScaledVector(from, 5.2).addScaledVector(O, -0.6).addScaledVector(f.axis, 5.6);
  poseCurve(t, P, 520, 300);
  for (let i = 0; i < t.g.length; i++) t.g[i] = lerp(was[i], t.g[i], k);
}

/** A turn and a half round something long, `r` thick, that runs along `ax` through `at`. The tip ends at `tip`. */
export function poseCoil(t: Tentacle, f: BodyFrame, at: Vector3, ax: Vector3, r: number, hand: 1 | -1, tip: Vector3, stiff = 760): void {
  rootOf(t, f, COIL[0]);
  outwardOf(t, f, O);
  // Start the turn on the side the arm comes from.
  T1.subVectors(COIL[0], at);
  T1.addScaledVector(ax, -T1.dot(ax));
  if (T1.lengthSq() < 0.05) T1.crossVectors(ax, A.set(0, 1, 0));
  T1.normalize();
  T2.crossVectors(ax, T1).multiplyScalar(hand);
  COIL[1].copy(COIL[0]).addScaledVector(O, 4.6);
  COIL[2].copy(at).addScaledVector(T1, r + 1.7).addScaledVector(T2, r * 0.8);
  for (let j = 0; j < 4; j++) {
    const th = 1.25 + j * 1.35;
    COIL[3 + j].copy(at).addScaledVector(T1, Math.cos(th) * r).addScaledVector(T2, Math.sin(th) * r).addScaledVector(ax, j * 0.55);
  }
  poseCurve(t, COIL, stiff, stiff);
  tip.copy(COIL[6]);
}

/** Follow-through: the arm unrolls after whatever it has just let go of, tip last. */
export function poseThrow(t: Tentacle, f: BodyFrame): void {
  rootOf(t, f, P[0]);
  outwardOf(t, f, O);
  const u = easeOutCubic(t.time / 0.16), d = t.flung;
  P[1].copy(P[0]).addScaledVector(O, 4.5).addScaledVector(d, 4);
  P[2].copy(P[0]).addScaledVector(O, 2).addScaledVector(d, 10 + 10 * u);
  P[3].copy(P[0]).addScaledVector(d, 14 + 13 * u);
  poseCurve(t, P, 900, 520);
  t.damping = 0.74;
}

/** Coming home: the ordinary pose, but taken up briskly, and more loosely as it arrives. */
export function poseRetract(t: Tentacle, f: BodyFrame): void {
  poseFree(t, f);
  const u = smoothstep(0, 0.42, t.time);
  t.stiffness(lerp(320, 95, u), lerp(150, 24, u));
}

/** An arm that goes where it is pointed. `bow` is how far its middle lags behind the way it is moving. */
export function poseSweep(t: Tentacle, f: BodyFrame, target: Vector3, bow: Vector3): void {
  rootOf(t, f, P[0]);
  outwardOf(t, f, O);
  T1.subVectors(target, P[0]).normalize();
  P[1].copy(P[0]).addScaledVector(O, 4.2).addScaledVector(T1, 3.4);
  P[2].lerpVectors(P[0], target, 0.6).add(bow).addScaledVector(O, 1.2);
  P[3].copy(target);
  poseCurve(t, P, 820, 330);
  t.damping = 0.74;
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
