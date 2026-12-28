/** What the crosshair means: one shared answer for strikes, grabs and throws. */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { angleDelta, clamp, closestOnSegment, raySphere, smoothstep } from '../core/math';
import type { Pirate } from '../enemies/crew';
import type { Mosa } from '../enemies/mosasaur';
import { SPINE } from '../enemies/mosaModel';
import type { Keg } from '../enemies/powder';
import type { Mast, Ship } from '../enemies/ship';
import { seaHeight } from '../world/waves';

export interface AimHit {
  kind: 'none' | 'ship' | 'mosa' | 'mast' | 'keg';
  point: Vector3;
  ship: Ship | null;
  mosa: Mosa | null;
  mast: Mast | null;
  /** Powder on deck. `ship` is the one carrying it. */
  keg: Keg | null;
  /** The master of `ship`, at her wheel. Still a hit on the ship. */
  man: Pirate | null;
  /** Distance from the Kraken's body. */
  dist: number;
  /** Found by assistance rather than directly under the crosshair. */
  soft: boolean;
}

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const NONE: ReadonlySet<unknown> = new Set();
const nothing = (): AimHit => ({ kind: 'none', point: new Vector3(), ship: null, mosa: null, mast: null, keg: null, man: null, dist: 99, soft: false });

export class Aim {
  /** Unit vector from the body toward whatever the crosshair covers. */
  readonly dir = new Vector3(0, 0, 1);
  /** World point under the crosshair. */
  readonly point = new Vector3();
  readonly hit: AimHit = nothing();
  /** The answer `past` gives. */
  private readonly far: AimHit = nothing();
  /** Recent aim motion in rad/s: positive x is rightward, positive y upward. */
  flickX = 0;
  flickY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private readonly body = new Vector3();

  constructor(private readonly ctx: Ctx) {}

  /** Once per frame, after the camera has turned. */
  update(dt: number): void {
    const { rig, kraken } = this.ctx;
    const k = 1 - Math.exp(-16 * dt);
    let dy = rig.yaw - this.lastYaw;
    if (dy > Math.PI) dy -= Math.PI * 2;
    if (dy < -Math.PI) dy += Math.PI * 2;
    this.flickX += (-dy / dt - this.flickX) * k;
    this.flickY += ((rig.pitch - this.lastPitch) / dt - this.flickY) * k;
    this.lastYaw = rig.yaw;
    this.lastPitch = rig.pitch;

    const h = this.trace(this.hit, NONE);
    this.point.copy(h.point);
    this.dir.subVectors(this.point, kraken.center(this.body));
    this.dir.multiplyScalar(1 / Math.max(h.dist, 0.01));
  }

  /** The same question, looking past whatever is in your arms. The point is always filled in. */
  past(held: ReadonlySet<unknown>): AimHit {
    return this.trace(this.far, held);
  }

  private trace(h: AimHit, skip: ReadonlySet<unknown>): AimHit {
    const { rig, kraken, fleet, mosas } = this.ctx;
    const o = rig.camera.position, d = rig.dir;
    const body = kraken.center(this.body);
    const near = Math.max(4, A.subVectors(body, o).dot(d));
    h.kind = 'none';
    h.ship = h.mosa = h.mast = h.keg = h.man = null;
    h.soft = false;
    let best = 1e9;
    for (const s of fleet.ships) {
      if (!s.solid || skip.has(s)) continue;
      const tops = s.cls.masts.length ? raySphere(o, d, A.copy(s.pos).addScaledVector(s.up, s.cls.masts[0].h * 0.6), s.cls.masts[0].h * 0.75) : -1;
      let any = tops >= 0;
      for (const p of s.pieces) {
        const r = s.cls.length * (p.end ? 0.32 : 0.56), enter = raySphere(o, d, p.body.pos, r + 3);
        if (enter < 0 && tops < 0) continue;
        any = true;
        const t0 = Math.max(near - 3, Math.min(enter < 0 ? 1e9 : enter, tops < 0 ? 1e9 : tops)), t1 = p.body.pos.distanceTo(o) + r + 4;
        for (let t = t0; t < t1 && t < best; t += 1) {
          A.copy(o).addScaledVector(d, t);
          if (!s.contains(p.local(A, B), 0.7, p)) continue;
          best = t;
          h.kind = 'ship';
          h.ship = s;
          h.mast = h.keg = h.man = null;
          h.point.copy(A);
          break;
        }
      }
      if (!any) continue;
      for (const m of s.masts) {
        if (m.state !== 'up') continue;
        const p = s.pieceAt(m.parts.z);
        p.world(A.set(0, m.parts.base + 2, m.parts.z), A);
        p.world(B.set(0, m.parts.base + m.parts.h * 0.92, m.parts.z), B);
        // Closest approach of the view ray to the spar.
        const far = A.distanceTo(o) + 20;
        D.copy(o).addScaledVector(d, far);
        const q = new Vector3(), r = new Vector3();
        let guess = closestOnSegment(A, o, D, q);
        for (let i = 0; i < 3; i++) {
          closestOnSegment(q, A, B, r);
          guess = closestOnSegment(r, o, D, q);
        }
        const t = guess * far;
        if (t < near - 3 || t >= best || q.distanceTo(r) > 1.7) continue;
        best = t;
        h.kind = 'mast';
        h.ship = s;
        h.mast = m;
        h.keg = h.man = null;
        h.point.copy(r);
      }
      // Powder peeks over the rail, so the rail does not get to hide it.
      for (const k of s.kegs) {
        this.ctx.powder.at(k, A);
        const t = B.subVectors(A, o).dot(d);
        if (t < near - 3 || t > best + 5 || B.addScaledVector(d, -t).length() > k.r + 0.5 + t * 0.02) continue;
        best = t;
        h.kind = 'keg';
        h.ship = s;
        h.mast = h.man = null;
        h.keg = k;
        h.point.copy(A);
      }
      // Her captain is worth picking out from the rest, and does not duck behind the rail either.
      const m = s.master;
      if (m && m.ship === s) {
        A.copy(m.pos).setY(m.pos.y + m.scale);
        const t = B.subVectors(A, o).dot(d);
        if (t > near - 3 && t < best + 5 && B.addScaledVector(d, -t).length() < 0.8 * m.scale + t * 0.018) {
          best = t;
          h.kind = 'ship';
          h.ship = s;
          h.mast = h.keg = null;
          h.man = m;
          h.point.copy(A);
        }
      }
    }
    // Mosasaurs are fast and partly hidden, so the crosshair is generous with them.
    for (const m of mosas.list) {
      if (!m.alive || skip.has(m)) continue;
      let bo = 0.2, bt = 0;
      for (let i = 0; i < SPINE - 3; i++) {
        m.node(i, A);
        const t = B.subVectors(A, o).dot(d);
        if (t < near - 6) continue;
        const off = B.addScaledVector(d, -t).length() / t;
        if (off < bo) {
          bo = off;
          bt = t;
          D.copy(A);
        }
      }
      if (bo >= 0.2 || (bt > best + 4 && bo > 0.05)) continue;
      if (D.distanceTo(body) > 46) continue;
      best = bt;
      h.kind = 'mosa';
      h.mosa = m;
      h.ship = null;
      h.mast = h.keg = h.man = null;
      h.point.copy(D);
    }
    if (h.kind === 'none') this.assist(h, body, skip);
    if (h.kind === 'none') {
      let t = near + 46;
      // From above, the sea itself is a target.
      if (rig.dir.y < -0.02 && !this.ctx.world.camUnder) {
        const surf = (o.y - seaHeight(o.x + d.x * near, o.z + d.z * near)) / -d.y;
        if (surf > near && surf < 150) t = surf;
      }
      h.point.copy(o).addScaledVector(d, Math.min(t, near + 90));
    }
    h.dist = h.point.distanceTo(body);
    return h;
  }

  /**
   * Near miss? Bend toward the closest hull. Heading is judged strictly and height loosely, because
   * a crosshair above a creature this size rarely agrees with where its arms are about to land.
   */
  private assist(h: AimHit, body: Vector3, skip: ReadonlySet<unknown>): void {
    const { rig, fleet } = this.ctx;
    const yaw = Math.atan2(rig.dir.x, rig.dir.z);
    let best = 1;
    for (const s of fleet.ships) {
      if (!s.alive || skip.has(s)) continue;
      const range = s.pos.distanceTo(body);
      if (range > s.radius + 46) continue;
      const p = s.pieces[0], f = s.form;
      p.local(A.copy(body).addScaledVector(rig.dir, range), B);
      B.z = clamp(B.z, -f.half * 0.88, f.half * 0.82);
      const t = f.t(B.z), hb = f.beam(t) * 0.85;
      B.x = clamp(B.x, -hb, hb);
      B.y = clamp(B.y, f.keel(t) * 0.7, f.deck(t));
      p.world(B, C);
      D.subVectors(C, body);
      const flat = Math.hypot(D.x, D.z), dist = D.length();
      const off = Math.abs(angleDelta(yaw, Math.atan2(D.x, D.z))) * smoothstep(2, 13, flat);
      const tilt = Math.abs(Math.atan2(D.y, flat) - rig.pitch);
      if (off > 0.42 || tilt > 1) continue;
      const score = off / 0.55 + tilt / 1.8 + Math.max(0, dist - 24) / 70;
      if (score >= best) continue;
      best = score;
      h.kind = 'ship';
      h.ship = s;
      h.soft = true;
      h.point.copy(C);
    }
  }
}
