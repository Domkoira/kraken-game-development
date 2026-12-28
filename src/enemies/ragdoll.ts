/**
 * A limp body: thirteen weights joined by bones that keep their length, elbows and knees that bend one way,
 * and just enough muscle for a frightened man to flail. Solved by position, in the space of whatever ship it
 * is tumbling across, so it slides, piles against the lee rail and goes over the side with the deck.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { DeckPlan } from './deckPlan';
import { ARM, FORE, HEAD, PIVOT, SHIN, THIGH, TORSO, type Bearing, type Pose } from './figure';
import type { Piece } from './ship';

/** Head, shoulders, hips, elbows, hands, knees, feet. Left (+X) before right in every pair. */
const SH = 1, HP = 3, EL = 5, HA = 7, KN = 9, FT = 11, PTS = 13;

const REST: readonly (readonly [number, number, number, number])[] = [
  [HEAD, 0, 1.68, 0],
  [TORSO, 0.31, 1.38, 0], [TORSO, -0.31, 1.38, 0], [TORSO, 0.125, 0.8, 0], [TORSO, -0.125, 0.8, 0],
  [ARM, 0.31, 1.07, 0], [ARM + 1, -0.31, 1.07, 0], [FORE, 0.31, 0.81, 0], [FORE + 1, -0.31, 0.81, 0],
  [THIGH, 0.125, 0.41, 0], [THIGH + 1, -0.125, 0.41, 0], [SHIN, 0.125, 0.06, 0], [SHIN + 1, -0.125, 0.06, 0],
];
const MASS = [0.8, 2.2, 2.2, 2.3, 2.3, 0.5, 0.5, 0.35, 0.35, 0.9, 0.9, 0.6, 0.6];
const SIZE = [0.17, 0.13, 0.13, 0.15, 0.15, 0.08, 0.08, 0.06, 0.06, 0.1, 0.1, 0.075, 0.075];
const UPPER = 0.31, LOWER = 0.26, THIGH_L = 0.39, SHIN_L = 0.35;
const TORSO_MASS = MASS[1] * 2 + MASS[3] * 2;
const WHOLE = MASS.reduce((a, b) => a + b);

/** Joints: 0 keeps its length, 1 may not get closer, 2 may not get further. */
const joints: [a: number, b: number, kind: 0 | 1 | 2, len?: number][] = [
  [SH, SH + 1, 0], [HP, HP + 1, 0], [SH, HP, 0], [SH + 1, HP + 1, 0], [SH, HP + 1, 0], [SH + 1, HP, 0],
  [0, SH, 0], [0, SH + 1, 0], [0, HP, 1, 0.82], [0, HP + 1, 1, 0.82],
  [SH, EL, 0], [SH + 1, EL + 1, 0], [EL, HA, 0], [EL + 1, HA + 1, 0], [HA, SH, 1, 0.2], [HA + 1, SH + 1, 1, 0.2],
  [HP, KN, 0], [HP + 1, KN + 1, 0], [KN, FT, 0], [KN + 1, FT + 1, 0], [FT, HP, 1, 0.3], [FT + 1, HP + 1, 1, 0.3],
  [KN, KN + 1, 1, 0.17], [FT, FT + 1, 1, 0.14], [0, KN, 1, 0.42], [0, KN + 1, 1, 0.42],
];
const NJ = joints.length;
const JA = new Uint8Array(NJ), JB = new Uint8Array(NJ), JK = new Uint8Array(NJ), JL = new Float32Array(NJ), JW = new Float32Array(NJ);
joints.forEach(([a, b, kind, len], i) => {
  const p = REST[a], q = REST[b];
  JA[i] = a * 3;
  JB[i] = b * 3;
  JK[i] = kind;
  JL[i] = len ?? Math.hypot(p[1] - q[1], p[2] - q[2], p[3] - q[3]);
  JW[i] = MASS[b] / (MASS[a] + MASS[b]);
});

const ITER = 4;
const G = 15;
const FRICTION = 0.55;
const FASTEST = 30;
/** Fastest a hand or a foot goes compared with the rest of him, once he is among the planks. */
const LIMB = 16;
/** The joint each point hangs from. */
const PARENT = [SH, -1, -1, -1, -1, SH, SH + 1, EL, EL + 1, HP, HP + 1, KN, KN + 1];

/** The ship under a body, if any. */
export interface Ground {
  id: number;
  piece: Piece;
  plan: DeckPlan;
  /** Which masts still stand. */
  mast: (i: number) => boolean;
  /** Loose furniture: powder kegs. */
  extra: readonly { x: number; z: number; r: number; top: number }[];
}

/** Working positions, contact normals and depths, shared by every body because they are solved one by one. */
const P = new Float64Array(PTS * 3);
const NX = new Float64Array(PTS), NY = new Float64Array(PTS), NZ = new Float64Array(PTS), DEEP = new Float64Array(PTS), MOST = new Float64Array(PTS);
const near: { x: number; z: number; r: number; top: number }[] = [];
const V = new Vector3();
const W = new Vector3();
const X = new Vector3();
const U = new Vector3();
const F = new Vector3();
const M = new Matrix4();
const Q = new Quaternion();
const D1 = new Vector3();
const D2 = new Vector3();
const XL = new Vector3();
const E1 = new Vector3();
const E2 = new Vector3();

/** A hand on something: where it is now, and where it is going to be. */
interface Grip {
  at: Vector3;
  to: Vector3;
}

export class Ragdoll {
  /** Positions and velocities in the world, xyz interleaved. */
  readonly x = new Float64Array(PTS * 3);
  readonly v = new Float64Array(PTS * 3);
  scale = 1;
  /** Which side of the rail each point is on: 1 aboard, -1 outboard. */
  private readonly side = new Int8Array(PTS);
  private ground = 0;

  /** 0 limp .. 1 fighting for balance. */
  will = 1;
  /** Pull toward head up, feet down. */
  poise = 0;
  /** What his limbs are trying to do. */
  readonly gait: Bearing = { lift: 2.2, stride: 0.8, phase: 0, flail: 0.95, crouch: 0, afloat: true, aiming: false, crawl: 0, point: false };
  /** Above 1 he floats. */
  buoyancy = 1.12;
  /** Held here, if anything is holding him. */
  pin: Vector3 | null = null;
  /** What each hand has hold of, left first, in the space the body is solved in: the ship's, or the world's without one. */
  private readonly grips: [Grip | null, Grip | null] = [null, null];

  /** Hardest knock against a ship this step, metres per second, and where. */
  knock = 0;
  readonly knockAt = new Vector3();
  /** Share of the body resting on something this step. */
  touching = 0;
  /** Speed relative to the deck, or to the world when there is none. */
  slip = 0;

  start(pose: Pose, scale: number): void {
    pose.solve();
    this.scale = scale;
    for (let i = 0; i < PTS; i++) {
      const [b, x, y, z] = REST[i];
      pose.point(b, x, y, z, scale, V);
      this.x[i * 3] = V.x;
      this.x[i * 3 + 1] = V.y;
      this.x[i * 3 + 2] = V.z;
    }
    this.v.fill(0);
    this.ground = 0;
    this.pin = null;
    this.grips[0] = this.grips[1] = null;
    this.will = 1;
    this.poise = 0;
    this.buoyancy = 1.12;
    this.touching = this.knock = this.slip = 0;
  }

  /** Take hold with hand `s`, reaching from where it is. Both places in solving space. */
  hold(s: 0 | 1, from: Vector3, to: Vector3): void {
    this.grips[s] = { at: from.clone(), to: to.clone() };
  }
  /** Open both hands. */
  letGo(): void {
    this.grips[0] = this.grips[1] = null;
  }
  get clinging(): boolean {
    return !!(this.grips[0] || this.grips[1]);
  }
  hand(s: 0 | 1, out: Vector3): Vector3 {
    const { x } = this, j = (HA + s) * 3;
    return out.set(x[j], x[j + 1], x[j + 2]);
  }

  /** Middle of the chest and hips. */
  centre(out: Vector3): Vector3 {
    const { x } = this;
    return out.set((x[3] + x[6] + x[9] + x[12]) / 4, (x[4] + x[7] + x[10] + x[13]) / 4, (x[5] + x[8] + x[11] + x[14]) / 4);
  }
  velocity(out: Vector3): Vector3 {
    const { v } = this;
    return out.set((v[3] + v[6] + v[9] + v[12]) / 4, (v[4] + v[7] + v[10] + v[13]) / 4, (v[5] + v[8] + v[11] + v[14]) / 4);
  }

  /** Set everything moving, turning about the middle. */
  launch(vel: Vector3, spin?: Vector3): void {
    const { x, v } = this;
    this.centre(W);
    for (let i = 0; i < PTS * 3; i += 3) {
      const rx = x[i] - W.x, ry = x[i + 1] - W.y, rz = x[i + 2] - W.z;
      v[i] = vel.x + (spin ? spin.y * rz - spin.z * ry : 0);
      v[i + 1] = vel.y + (spin ? spin.z * rx - spin.x * rz : 0);
      v[i + 2] = vel.z + (spin ? spin.x * ry - spin.y * rx : 0);
    }
  }

  push(dx: number, dy: number, dz: number): void {
    const { v } = this;
    for (let i = 0; i < PTS * 3; i += 3) {
      v[i] += dx;
      v[i + 1] += dy;
      v[i + 2] += dz;
    }
  }

  /** A blast: whatever is nearest is thrown hardest, which is what makes a man cartwheel. */
  blow(from: Vector3, vel: Vector3): void {
    const { x, v } = this;
    const base = this.centre(W).distanceTo(from) + 0.8;
    // However many blows land at once, a man only flies so fast.
    this.velocity(W);
    const s = W.add(vel).length(), top = s > FASTEST ? FASTEST / s : 1;
    for (let i = 0; i < PTS * 3; i += 3) {
      const d = Math.hypot(x[i] - from.x, x[i + 1] - from.y, x[i + 2] - from.z) + 0.8;
      const k = Math.min(1.3, Math.max(0.75, base / d));
      v[i] = (v[i] + vel.x * k) * top;
      v[i + 1] = (v[i + 1] + vel.y * k) * top;
      v[i + 2] = (v[i + 2] + vel.z * k) * top;
    }
  }

  /** Move the whole body without giving it speed. */
  shift(dx: number, dy: number, dz: number): void {
    const { x } = this;
    for (let i = 0; i < PTS * 3; i += 3) {
      x[i] += dx;
      x[i + 1] += dy;
      x[i + 2] += dz;
    }
  }

  /** Stop at the surface of a ball that is moving at `cv`. */
  keepOut(c: Vector3, r: number, cv: Vector3 | null): void {
    const { x, v } = this;
    for (let i = 0; i < PTS; i++) {
      const j = i * 3, R = r + SIZE[i] * this.scale;
      const dx = x[j] - c.x, dy = x[j + 1] - c.y, dz = x[j + 2] - c.z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2) || 1e-3, nx = dx / d, ny = dy / d, nz = dz / d, m = Math.min(R - d, 0.6);
      x[j] += nx * m;
      x[j + 1] += ny * m;
      x[j + 2] += nz * m;
      const into = (v[j] - (cv ? cv.x : 0)) * nx + (v[j + 1] - (cv ? cv.y : 0)) * ny + (v[j + 2] - (cv ? cv.z : 0)) * nz;
      if (into >= 0) continue;
      const b = -into * 1.25;
      v[j] += nx * b;
      v[j + 1] += ny * b;
      v[j + 2] += nz * b;
    }
  }

  // ---------------------------------------------------------------- one step

  /** `surf` is the height of the sea here. */
  step(dt: number, g: Ground | null, surf: number): void {
    const { x, v, scale } = this;
    this.forces(dt, surf);
    for (let i = 0; i < PTS * 3; i++) P[i] = x[i] + v[i] * dt;
    DEEP.fill(0);
    near.length = 0;
    /** How fast he is going across the ship, before anything stops him. */
    let brisk = 0;
    let e: ArrayLike<number> | null = null;
    if (g) {
      if (this.ground !== g.id) {
        this.ground = g.id;
        this.side.fill(0);
      }
      const { mat, inv } = g.piece.body, c = g.piece.com;
      g.piece.body.pointVel(this.centre(V), W);
      this.velocity(X).sub(W);
      brisk = X.length();
      for (let i = 0; i < PTS; i++) MOST[i] = (0.03 + Math.hypot(v[i * 3] - W.x, v[i * 3 + 1] - W.y, v[i * 3 + 2] - W.z) * dt * 1.2) * 0.6;
      e = mat.elements;
      const n = inv.elements;
      for (let i = 0; i < PTS * 3; i += 3) {
        const a = P[i], b = P[i + 1], d = P[i + 2];
        P[i] = n[0] * a + n[4] * b + n[8] * d + n[12] + c.x;
        P[i + 1] = n[1] * a + n[5] * b + n[9] * d + n[13] + c.y;
        P[i + 2] = n[2] * a + n[6] * b + n[10] * d + n[14] + c.z;
      }
      this.straddle(g.plan);
      const mx = P[3], mz = P[5], reach = 1.7 * scale;
      for (const p of g.plan.posts) if (Math.abs(p.x - mx) < reach + p.r && Math.abs(p.z - mz) < reach + p.r && (p.mast < 0 || g.mast(p.mast))) near.push(p);
      for (const p of g.extra) if (Math.abs(p.x - mx) < reach + p.r && Math.abs(p.z - mz) < reach + p.r) near.push(p);
    } else this.ground = 0;

    let px = 0, py = 0, pz = 0;
    const pin = this.pin;
    if (pin) {
      px = pin.x;
      py = pin.y;
      pz = pin.z;
    }
    const { grips } = this;
    for (const h of grips) if (h) {
      const d = V.subVectors(h.to, h.at).length();
      h.at.addScaledVector(V, Math.min(1, (9 * dt) / Math.max(d, 1e-3)));
    }
    const hanging = this.clinging;
    for (let k = 0; k < (hanging ? ITER + 3 : ITER); k++) {
      this.bones(scale);
      if (hanging) for (let s = 0; s < 2; s++) {
        const h = grips[s];
        if (!h) continue;
        // The hand does not move, so the arm and the shoulder have to come to it.
        const j = (HA + s) * 3, e = (EL + s) * 3, b = (SH + s) * 3;
        const dx = h.at.x - P[j], dy = h.at.y - P[j + 1], dz = h.at.z - P[j + 2];
        P[j] += dx; P[j + 1] += dy; P[j + 2] += dz;
        P[e] += dx * 0.7; P[e + 1] += dy * 0.7; P[e + 2] += dz * 0.7;
        P[b] += dx * 0.35; P[b + 1] += dy * 0.35; P[b + 2] += dz * 0.35;
      }
      if (pin) {
        const dx = px - (P[3] + P[6] + P[9] + P[12]) / 4, dy = py - (P[4] + P[7] + P[10] + P[13]) / 4, dz = pz - (P[5] + P[8] + P[11] + P[14]) / 4;
        for (let i = 3; i < 15; i += 3) {
          P[i] += dx;
          P[i + 1] += dy;
          P[i + 2] += dz;
        }
      }
      if (g) for (let i = 0; i < PTS; i++) if (!((i === HA && grips[0]) || (i === HA + 1 && grips[1]))) this.collide(i, SIZE[i] * scale, g.plan);
    }
    if (hanging) {
      // Arms are not rope: what the shoulder cannot reach, the hand lets slip.
      this.bones(scale);
      for (let s = 0; s < 2; s++) if (grips[s]) {
        trim(SH + s, EL + s, UPPER * scale);
        trim(EL + s, HA + s, LOWER * scale);
      }
    }

    // Back to the world, and from places to speeds.
    const inv = 1 / dt;
    let touch = 0;
    this.knock = 0;
    if (g && e) {
      const c = g.piece.com, B = g.piece.body;
      let slip = 0;
      for (let i = 0; i < PTS; i++) {
        const j = i * 3;
        const a = P[j] - c.x, b = P[j + 1] - c.y, d = P[j + 2] - c.z;
        const wx = e[0] * a + e[4] * b + e[8] * d + e[12], wy = e[1] * a + e[5] * b + e[9] * d + e[13], wz = e[2] * a + e[6] * b + e[10] * d + e[14];
        // How fast the planks here are moving.
        const rx = wx - B.pos.x, ry = wy - B.pos.y, rz = wz - B.pos.z;
        const sx = B.vel.x + B.ang.y * rz - B.ang.z * ry, sy = B.vel.y + B.ang.z * rx - B.ang.x * rz, sz = B.vel.z + B.ang.x * ry - B.ang.y * rx;
        let vx = (wx - x[j]) * inv - sx, vy = (wy - x[j + 1]) * inv - sy, vz = (wz - x[j + 2]) * inv - sz;
        if (DEEP[i] > 0) {
          touch += MASS[i];
          const nx = e[0] * NX[i] + e[4] * NY[i] + e[8] * NZ[i], ny = e[1] * NX[i] + e[5] * NY[i] + e[9] * NZ[i], nz = e[2] * NX[i] + e[6] * NY[i] + e[10] * NZ[i];
          const into = (v[j] - sx) * nx + (v[j + 1] - sy) * ny + (v[j + 2] - sz) * nz;
          if (-into > this.knock) {
            this.knock = -into;
            this.knockAt.set(wx, wy, wz);
          }
          let vn = vx * nx + vy * ny + vz * nz;
          vx -= vn * nx;
          vy -= vn * ny;
          vz -= vn * nz;
          // Being dug out of the planks is not a jump; a hard landing is a small one.
          vn = Math.min(vn, into < -2.5 ? -into * 0.22 : 0.4);
          const vt = Math.sqrt(vx * vx + vy * vy + vz * vz);
          const grip = FRICTION * DEEP[i] * inv;
          const keep = vt > grip ? 1 - grip / vt : 0;
          vx = vx * keep + vn * nx;
          vy = vy * keep + vn * ny;
          vz = vz * keep + vn * nz;
        }
        slip += Math.sqrt(vx * vx + vy * vy + vz * vz) * MASS[i];
        v[j] = vx + sx;
        v[j + 1] = vy + sy;
        v[j + 2] = vz + sz;
        x[j] = wx;
        x[j + 1] = wy;
        x[j + 2] = wz;
      }
      this.slip = slip / WHOLE;
      if (!pin) this.temper(g.piece.body, brisk + 0.8);
    } else {
      let slip = 0;
      for (let j = 0; j < PTS * 3; j++) {
        v[j] = (P[j] - x[j]) * inv;
        x[j] = P[j];
        slip += v[j] * v[j];
      }
      this.slip = Math.sqrt(slip / PTS);
    }
    this.touching = touch / WHOLE;
  }

  /**
   * Digging a body out of the planks moves it, and moving it a little in a very short time looks like speed. Take back
   * whatever that adds: he crosses the ship no faster than `most`, and no limb outruns the rest of him by much.
   */
  private temper(ship: { pointVel(p: Vector3, out: Vector3): Vector3 }, most: number): void {
    const { v } = this;
    this.velocity(V);
    ship.pointVel(this.centre(U), W);
    X.subVectors(V, W);
    const s = X.length();
    if (s > most) {
      X.multiplyScalar(most / s - 1);
      this.push(X.x, X.y, X.z);
      V.add(X);
    }
    for (let i = 0; i < PTS * 3; i += 3) {
      const x = v[i] - V.x, y = v[i + 1] - V.y, z = v[i + 2] - V.z, q = Math.sqrt(x * x + y * y + z * z);
      if (q <= LIMB) continue;
      const k = LIMB / q;
      v[i] = V.x + x * k;
      v[i + 1] = V.y + y * k;
      v[i + 2] = V.z + z * k;
    }
  }

  private forces(dt: number, surf: number): void {
    const { x, v, scale, gait } = this;
    // Chest and hips give the directions "left", "up" and "forward" that muscles work in.
    axes(x);
    if (this.will > 0.01) {
      const K = 130 * this.will * dt, C = 13 * this.will * dt;
      const vx = (v[3] + v[6] + v[9] + v[12]) / 4, vy = (v[4] + v[7] + v[10] + v[13]) / 4, vz = (v[5] + v[8] + v[11] + v[14]) / 4;
      R.x = R.y = R.z = 0;
      const drive = (i: number, tx: number, ty: number, tz: number): void => pull(x, v, i, tx, ty, tz, K, C, vx, vy, vz);
      for (let s = 0; s < 2; s++) {
        const o = s ? -1 : 1, ph = gait.phase + s * Math.PI, sin = Math.sin(ph), cos = Math.cos(ph);
        const swing = sin * (gait.stride * 0.15 + gait.flail);
        const a = gait.lift - swing, b = a + 0.16 + gait.stride * 0.7 + gait.flail * (0.7 + 0.5 * Math.cos(ph * 1.3));
        const w = o * Math.sin(0.44 + gait.flail * 0.35);
        let j = (SH + s) * 3, L = UPPER * scale;
        let cx = x[j] + (-U.x * Math.cos(a) + F.x * Math.sin(a) + X.x * w) * L * 0.9;
        let cy = x[j + 1] + (-U.y * Math.cos(a) + F.y * Math.sin(a) + X.y * w) * L * 0.9;
        let cz = x[j + 2] + (-U.z * Math.cos(a) + F.z * Math.sin(a) + X.z * w) * L * 0.9;
        drive(EL + s, cx, cy, cz);
        L = LOWER * scale;
        drive(HA + s, cx + (-U.x * Math.cos(b) + F.x * Math.sin(b)) * L, cy + (-U.y * Math.cos(b) + F.y * Math.sin(b)) * L, cz + (-U.z * Math.cos(b) + F.z * Math.sin(b)) * L);
        const h = sin * gait.stride * 0.8 + gait.crouch * 1.2 + 0.35, n = h - (0.55 + 0.35 * cos + Math.max(0, cos) * gait.stride + gait.crouch * 1.4);
        j = (HP + s) * 3;
        L = THIGH_L * scale;
        cx = x[j] + (-U.x * Math.cos(h) + F.x * Math.sin(h)) * L;
        cy = x[j + 1] + (-U.y * Math.cos(h) + F.y * Math.sin(h)) * L;
        cz = x[j + 2] + (-U.z * Math.cos(h) + F.z * Math.sin(h)) * L;
        drive(KN + s, cx, cy, cz);
        L = SHIN_L * scale;
        drive(FT + s, cx + (-U.x * Math.cos(n) + F.x * Math.sin(n)) * L, cy + (-U.y * Math.cos(n) + F.y * Math.sin(n)) * L, cz + (-U.z * Math.cos(n) + F.z * Math.sin(n)) * L);
      }
      // What the limbs push against is the trunk, so nobody flies by waving his arms.
      for (let j = 3; j < 15; j += 3) {
        v[j] -= R.x / TORSO_MASS;
        v[j + 1] -= R.y / TORSO_MASS;
        v[j + 2] -= R.z / TORSO_MASS;
      }
    }
    if (this.poise > 0.01) {
      const L = 0.58 * scale, k = 60 * this.poise * dt, c = 9 * this.poise * dt;
      const dx = -U.x * L * k - ((v[3] + v[6] - v[9] - v[12]) / 2) * c, dy = (1 - U.y) * L * k - ((v[4] + v[7] - v[10] - v[13]) / 2) * c, dz = -U.z * L * k - ((v[5] + v[8] - v[11] - v[14]) / 2) * c;
      for (let j = 3; j < 15; j += 3) {
        const s = j < 9 ? 0.5 : -0.5;
        v[j] += dx * s;
        v[j + 1] += dy * s;
        v[j + 2] += dz * s;
      }
    }
    const low = surf + 0.2;
    for (let j = 0; j < PTS * 3; j += 3) {
      v[j + 1] -= G * dt;
      if (x[j + 1] > low) continue;
      const sub = Math.min(1, (low - x[j + 1]) / 0.4);
      v[j + 1] += G * this.buoyancy * sub * dt;
      const s = Math.sqrt(v[j] * v[j] + v[j + 1] * v[j + 1] + v[j + 2] * v[j + 2]);
      const k = 1 / (1 + (1.5 + 0.3 * s) * sub * dt);
      v[j] *= k;
      v[j + 1] *= k;
      v[j + 2] *= k;
    }
  }

  /** One pass over everything that holds a man together. */
  private bones(scale: number): void {
    for (let c = 0; c < NJ; c++) {
      const a = JA[c], b = JB[c];
      const dx = P[b] - P[a], dy = P[b + 1] - P[a + 1], dz = P[b + 2] - P[a + 2];
      const d2 = dx * dx + dy * dy + dz * dz, L = JL[c] * scale, kind = JK[c];
      if (kind === 1 ? d2 >= L * L : kind === 2 && d2 <= L * L) continue;
      const d = Math.sqrt(d2) || 1e-4, m = (d - L) / d, w = JW[c] * m, u = m - w;
      P[a] += dx * w;
      P[a + 1] += dy * w;
      P[a + 2] += dz * w;
      P[b] -= dx * u;
      P[b + 1] -= dy * u;
      P[b + 2] -= dz * u;
    }
    axes(P);
    const cx = (P[3] + P[6] + P[9] + P[12]) / 4, cy = (P[4] + P[7] + P[10] + P[13]) / 4, cz = (P[5] + P[8] + P[11] + P[14]) / 4;
    const girth = 0.24 * scale;
    for (let s = 0; s < 2; s++) {
      const o = s ? -1 : 1;
      // Hips: no kicking backward past the spine, no crossing the legs, no knees behind the ears.
      bound(HP + s, KN + s, F, 1, -0.1 * scale, THIGH_L * scale, U, -1);
      bound(HP + s, KN + s, U, -1, -0.16 * scale, THIGH_L * scale, F, 1);
      bound(HP + s, KN + s, X, o, -0.07 * scale, THIGH_L * scale, U, -1);
      hinge(HP + s, KN + s);
      // Knees fold back, elbows fold forward.
      D2.crossVectors(XL, D1);
      bound(KN + s, FT + s, D2, 1, 0, SHIN_L * scale, D1, 1);
      bound(SH + s, EL + s, X, o, -0.1 * scale, UPPER * scale, U, -1);
      hinge(SH + s, EL + s);
      D2.crossVectors(D1, XL);
      bound(EL + s, HA + s, D2, 1, 0, LOWER * scale, D1, 1);
      // Arms stay outside the ribs.
      for (let i = EL + s; i <= HA + s; i += 2) {
        const j = i * 3, dx = P[j] - cx, dy = P[j + 1] - cy, dz = P[j + 2] - cz, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= girth * girth) continue;
        const d = Math.sqrt(d2) || 1e-4, m = (girth - d) / d;
        P[j] += dx * m;
        P[j + 1] += dy * m;
        P[j + 2] += dz * m;
      }
    }
  }

  /** A man may hang over a rail, but it never runs through him: limbs caught on the wrong side go with the body. */
  private straddle(d: DeckPlan): void {
    const { side } = this;
    let in_ = 0, out = 0;
    for (let i = 0; i < PTS; i++) {
      if (side[i] > 0) in_++;
      else if (side[i] < 0) out++;
    }
    if (!in_ || !out) return;
    const low = (i: number): boolean => {
      d.at(P[i * 3 + 2]);
      return P[i * 3 + 1] < d.f + d.rail * 0.62;
    };
    const cx = (P[3] + P[6] + P[9] + P[12]) / 4;
    d.at((P[5] + P[8] + P[11] + P[14]) / 4);
    const s = Math.abs(cx) < d.wall ? 1 : -1;
    for (let i = 1; i < 5; i++) if (side[i] !== s && low(i)) side[i] = s;
    for (let i = 0; i < PTS; i++) {
      const p = PARENT[i];
      if (p >= 0 && side[i] !== side[p] && low(i) && low(p)) side[i] = side[p];
    }
  }

  /** Decide for him which way he falls off a rail: 1 aboard, -1 into the sea. */
  settle(side: 1 | -1): void {
    this.side.fill(side);
  }

  /** Keep one point out of the ship. Positions are in ship space here, so every wall is square to an axis. */
  private collide(i: number, r: number, d: DeckPlan): void {
    const j = i * 3;
    let x = P[j], y = P[j + 1], z = P[j + 2];
    if (Math.abs(z) > d.half + r) {
      this.side[i] = -1;
      return;
    }
    d.at(z);
    const ax = Math.abs(x), sx = x < 0 ? -1 : 1, top = d.f + d.rail * 0.62;
    if (y >= top) {
      this.side[i] = ax < d.wall ? 1 : -1;
      // Draped over the rail.
      if (y < top + r && Math.abs(ax - d.wall) < r * 0.9) y += contact(i, 0, 1, 0, top + r - y);
    } else {
      if (this.side[i] === 0) this.side[i] = ax < d.wall && y > d.f - 0.9 ? 1 : -1;
      if (this.side[i] > 0) {
        const w = Math.max(0, d.wall - r), end = d.half - r, up = d.f + r - y;
        if (ax > w) x -= sx * contact(i, -sx, 0, 0, ax - w);
        if (z < -end) z += contact(i, 0, 0, 1, -end - z);
        if (up > 0) {
          // Below the floor. Either he has landed on it or slid into the foot of a raised deck.
          const s = d.step;
          const fore = s && s.fore ? s.z1 + r - z : 1e3, aft = s && s.aft ? z - (s.z0 - r) : 1e3;
          if (Math.min(fore, aft) >= up - 0.12) y += contact(i, 0, 1, 0, up);
          else if (fore < aft) z += contact(i, 0, 0, 1, fore);
          else z -= contact(i, 0, 0, -1, aft);
        }
      } else if (ax < d.b + r && y > d.k - r) {
        const ex = d.side(y) + r - ax, ez = d.half + r - Math.abs(z);
        if (ex > 0) {
          const sz = z < 0 ? -1 : 1;
          if (ez < ex) z += sz * contact(i, 0, 0, sz, ez);
          else x += sx * contact(i, sx, 0, 0, ex);
        }
      }
    }
    if (this.side[i] > 0) {
      const h = d.hatch;
      if (y < h.top + r && z > h.z0 - r && z < h.z1 + r && Math.abs(x) < h.x + r) {
        const up = h.top + r - y, out = h.x + r - Math.abs(x), a = z - (h.z0 - r), b = h.z1 + r - z;
        if (up <= out && up <= a && up <= b) y += contact(i, 0, 1, 0, up);
        else if (out <= a && out <= b) x += sx * contact(i, sx, 0, 0, out);
        else if (a < b) z -= contact(i, 0, 0, -1, a);
        else z += contact(i, 0, 0, 1, b);
      }
      for (const p of near) {
        if (y > p.top + r) continue;
        const dx = x - p.x, dz = z - p.z, R = p.r + r, q = dx * dx + dz * dz;
        if (q >= R * R) continue;
        const l = Math.sqrt(q) || 1e-3, out = R - l, up = p.top + r - y;
        if (up < out) y += contact(i, 0, 1, 0, up);
        else {
          const m = contact(i, dx / l, 0, dz / l, out);
          x += (dx / l) * m;
          z += (dz / l) * m;
        }
      }
    }
    P[j] = x;
    P[j + 1] = y;
    P[j + 2] = z;
  }

  // ---------------------------------------------------------------- for drawing

  /** Joint angles for the figure, read off the weights. */
  toPose(out: Pose): Pose {
    const { x } = this;
    axes(x);
    out.hip.set((x[9] + x[12]) / 2, (x[10] + x[13]) / 2, (x[11] + x[14]) / 2);
    frame(out, TORSO, X, U, F);
    // Skull: from the base of the neck to the crown.
    const n = (PIVOT[HEAD][1] - 1.38) * this.scale;
    D1.set(x[0] - (x[3] + x[6]) / 2 - U.x * n, x[1] - (x[4] + x[7]) / 2 - U.y * n, x[2] - (x[5] + x[8]) / 2 - U.z * n).normalize();
    E1.copy(X).addScaledVector(D1, -X.dot(D1)).normalize();
    frame(out, HEAD, E1, D1, E2.crossVectors(E1, D1));
    for (let s = 0; s < 2; s++) {
      limb(out, x, SH + s, EL + s, HA + s, ARM + s, FORE + s);
      limb(out, x, HP + s, KN + s, FT + s, THIGH + s, SHIN + s);
    }
    return out;
  }

  /** Worst bone, as a fraction of its proper length away from it. For tests. */
  strain(): number {
    let worst = 0;
    const { x } = this;
    for (let c = 0; c < NJ; c++) {
      if (JK[c]) continue;
      const a = JA[c], b = JB[c], L = JL[c] * this.scale;
      worst = Math.max(worst, Math.abs(Math.hypot(x[a] - x[b], x[a + 1] - x[b + 1], x[a + 2] - x[b + 2]) - L) / L);
    }
    return worst;
  }
}

/** Bring the far end of a bone back within its length, and leave the near end alone. */
function trim(a: number, b: number, L: number): void {
  a *= 3;
  b *= 3;
  const dx = P[b] - P[a], dy = P[b + 1] - P[a + 1], dz = P[b + 2] - P[a + 2], k = (L * 1.06) / (Math.hypot(dx, dy, dz) || 1);
  if (k >= 1) return;
  P[b] = P[a] + dx * k;
  P[b + 1] = P[a + 1] + dy * k;
  P[b + 2] = P[a + 2] + dz * k;
}

/**
 * Note a contact, keeping the direction that did most of the work, and say how far to move the point. Nothing
 * is dug out faster than it could have got in, or a man caught inside a capstan would leave it like a shell.
 */
function contact(i: number, nx: number, ny: number, nz: number, depth: number): number {
  const m = Math.min(depth, MOST[i]);
  if (m >= DEEP[i] * 0.5) {
    NX[i] = nx;
    NY[i] = ny;
    NZ[i] = nz;
  }
  DEEP[i] += m;
  return m;
}

/** What the trunk has to bear for the limbs' sake. */
const R = { x: 0, y: 0, z: 0 };
function pull(x: Float64Array, v: Float64Array, i: number, tx: number, ty: number, tz: number, K: number, C: number, vx: number, vy: number, vz: number): void {
  const j = i * 3, m = MASS[i];
  const ax = (tx - x[j]) * K - (v[j] - vx) * C, ay = (ty - x[j + 1]) * K - (v[j + 1] - vy) * C, az = (tz - x[j + 2]) * K - (v[j + 2] - vz) * C;
  v[j] += ax;
  v[j + 1] += ay;
  v[j + 2] += az;
  R.x += ax * m;
  R.y += ay * m;
  R.z += az * m;
}

/** Left, up and forward of the trunk, into X, U and F. */
function axes(p: ArrayLike<number>): void {
  X.set(p[3] - p[6] + p[9] - p[12], p[4] - p[7] + p[10] - p[13], p[5] - p[8] + p[11] - p[14]).normalize();
  U.set(p[3] + p[6] - p[9] - p[12], p[4] + p[7] - p[10] - p[13], p[5] + p[8] - p[11] - p[14]);
  U.addScaledVector(X, -U.dot(X)).normalize();
  F.crossVectors(X, U);
}

/**
 * The bone from i to j, of length L, may not point further back than `min` along s*d. One that does is turned
 * to the limit, not squashed against it; `alt` says which way to turn when it points straight back.
 */
function bound(i: number, j: number, d: Vector3, s: number, min: number, L: number, alt: Vector3, t: number): void {
  const a = i * 3, b = j * 3, ex = d.x * s, ey = d.y * s, ez = d.z * s;
  const bx = P[b] - P[a], by = P[b + 1] - P[a + 1], bz = P[b + 2] - P[a + 2];
  const c = bx * ex + by * ey + bz * ez;
  if (c >= min) return;
  let px = bx - c * ex, py = by - c * ey, pz = bz - c * ez;
  let l = Math.sqrt(px * px + py * py + pz * pz);
  if (l < 0.15 * L) {
    px += alt.x * t * 0.3 * L;
    py += alt.y * t * 0.3 * L;
    pz += alt.z * t * 0.3 * L;
    l = Math.sqrt(px * px + py * py + pz * pz) || 1e-4;
  }
  const k = Math.sqrt(L * L - min * min) / l;
  const dx = px * k + ex * min - bx, dy = py * k + ey * min - by, dz = pz * k + ez * min - bz;
  const w = MASS[i] / (MASS[i] + MASS[j]), u = 1 - w;
  P[a] -= dx * u;
  P[a + 1] -= dy * u;
  P[a + 2] -= dz * u;
  P[b] += dx * w;
  P[b + 1] += dy * w;
  P[b + 2] += dz * w;
}

/** Direction of a limb into D1, and where the trunk's left ends up when the limb swings there the short way, into XL. */
function swing(dx: number, dy: number, dz: number): void {
  D1.set(dx, dy, dz).normalize();
  const c = -(U.x * D1.x + U.y * D1.y + U.z * D1.z);
  if (c < -0.985) {
    XL.copy(X).addScaledVector(D1, -X.dot(D1)).normalize();
    return;
  }
  // axis = (-U) x D1
  E1.crossVectors(D1, U);
  E2.crossVectors(E1, X);
  XL.copy(X).add(E2).addScaledVector(E2.crossVectors(E1, E2), 1 / (1 + c));
  XL.addScaledVector(D1, -XL.dot(D1)).normalize();
}

function hinge(i: number, j: number): void {
  const a = i * 3, b = j * 3;
  swing(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
}

function limb(out: Pose, x: Float64Array, i: number, j: number, k: number, upper: number, lower: number): void {
  const a = i * 3, b = j * 3, c = k * 3;
  swing(x[b] - x[a], x[b + 1] - x[a + 1], x[b + 2] - x[a + 2]);
  D1.negate();
  frame(out, upper, XL, D1, E1.crossVectors(XL, D1));
  D2.set(x[b] - x[c], x[b + 1] - x[c + 1], x[b + 2] - x[c + 2]).normalize();
  E2.copy(XL).addScaledVector(D2, -XL.dot(D2));
  if (E2.lengthSq() < 0.02) E2.copy(E1).addScaledVector(D2, -E1.dot(D2));
  E2.normalize();
  frame(out, lower, E2, D2, E1.crossVectors(E2, D2));
}

function frame(out: Pose, bone: number, x: Vector3, y: Vector3, z: Vector3): void {
  Q.setFromRotationMatrix(M.makeBasis(x, y, z));
  out.q[bone * 4] = Q.x;
  out.q[bone * 4 + 1] = Q.y;
  out.q[bone * 4 + 2] = Q.z;
  out.q[bone * 4 + 3] = Q.w;
}
