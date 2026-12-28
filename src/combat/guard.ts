/**
 * The shield: four arms woven into a lattice wherever you look. Holding it is safe and tiring.
 * Raising it at the last instant is neither: shots go home to whoever sent them.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, closestOnSegment, damp, smoothstep, UP } from '../core/math';
import { outwardOf, poseCurve, rootOf } from '../player/poses';

const RADIUS = 9.5;
const A = new Vector3();
const B = new Vector3();
const X = new Vector3();
const Y = new Vector3();
const Z = new Vector3();
const pts = Array.from({ length: 6 }, () => new Vector3());

export class Guard {
  held = false;
  up = false;
  /** Seconds since raised; small values are the perfect window. */
  t = 0;
  stamina = 100;
  broken = 0;
  private pause = 0;
  private chain = 0;
  private rest = 9;
  private raise = 0;
  /** Recoil of the lattice when struck. */
  private jolt = 0;
  sincePerfect = 9;

  constructor(private readonly ctx: Ctx) {}

  get max(): number {
    return this.ctx.stats.guardMax;
  }
  get facing(): Vector3 {
    return this.ctx.rig.dir;
  }

  reset(): void {
    this.drop();
    this.stamina = this.max;
    this.broken = 0;
  }
  drop(): void {
    this.held = this.up = false;
    this.raise = 0;
    for (const a of this.ctx.kraken.arms) if (a.task === 'guard') a.setTask('idle');
  }
  /** A strike lowers the shield for a moment. */
  suspend(t: number): void {
    this.pause = Math.max(this.pause, t);
  }

  step(dt: number, held: boolean): void {
    const { kraken, rupture, vitals } = this.ctx;
    this.pause -= dt;
    this.sincePerfect += dt;
    this.jolt = Math.max(0, this.jolt - dt * 5);
    this.broken = Math.max(0, this.broken - dt);
    this.held = held;
    const want = held && this.pause <= 0 && this.broken <= 0 && !vitals.dead && !rupture.charging && !rupture.bursting;
    if (want && !this.up) {
      // Tapping repeatedly must not buy a fresh perfect window every time.
      this.t = this.rest < 0.28 && this.sincePerfect > 0.5 ? 0.6 : 0;
      this.ctx.events.emit('guardUp', {});
    }
    if (!want && this.up) this.rest = 0;
    this.up = want;
    if (this.up) this.t += dt;
    else {
      this.rest += dt;
      this.stamina = Math.min(this.max, this.stamina + 26 * dt);
      if (this.rest > 0.6) this.chain = 0;
    }
    this.raise = damp(this.raise, this.up ? 1 : 0, this.up ? 22 : 9, dt);
    kraken.guard = this.up ? 1 : 0;
    for (const i of [0, 7, 1, 6]) {
      const a = kraken.arms[i];
      if (this.up && a.task === 'idle') a.setTask('guard');
      else if (!this.up && a.task === 'guard') a.setTask('idle');
    }
  }

  private get perfect(): boolean {
    return this.t < this.ctx.stats.perfect + (this.sincePerfect < 0.9 ? 0.25 : 0);
  }

  /** Does the shield face a threat travelling along `dir`? */
  covers(dir: Vector3): boolean {
    return this.up && -dir.dot(this.facing) > 0.12;
  }

  /** Test a projectile's step against the lattice. */
  tryBlock(from: Vector3, to: Vector3, vel: Vector3): 'block' | 'perfect' | null {
    if (!this.up) return null;
    const c = this.ctx.kraken.center(A);
    closestOnSegment(c, from, to, B);
    if (B.distanceToSquared(c) > RADIUS * RADIUS) return null;
    const v = vel.length();
    if (v < 4 || -vel.dot(this.facing) / v < 0.12) return null;
    return this.resolve(B.clone(), 9);
  }

  blockBite(head: Vector3, dir: Vector3, dist: number): 'block' | 'perfect' | null {
    if (!this.up || dist > 9 || !this.covers(dir)) return null;
    return this.resolve(head.clone(), 34);
  }

  private resolve(at: Vector3, cost: number): 'block' | 'perfect' {
    const { events, fx, kraken, vitals, strike, hitstop, rig, slowmo } = this.ctx;
    const perfect = this.perfect;
    this.jolt = 1;
    for (const i of [0, 7, 1, 6]) if (kraken.arms[i].task === 'guard') kraken.arms[i].flash = perfect ? 1.6 : 0.9;
    A.subVectors(at, kraken.center(X)).normalize();
    events.emit('guardBlock', { pos: at, perfect });
    if (perfect) {
      this.sincePerfect = 0;
      this.chain++;
      this.stamina = Math.min(this.max, this.stamina + 14);
      vitals.gain(6);
      strike.riposte = 1.3;
      fx.parryRing(at, 1.25);
      fx.sparks(at, A, 16, 30, true);
      hitstop(this.chain > 1 ? 0.03 : 0.075);
      if (this.chain === 1) slowmo(0.4, 0.22);
      rig.punch(A.negate(), 0.5);
      return 'perfect';
    }
    this.stamina -= cost;
    fx.sparks(at, A, 9, 17);
    fx.shake(0.12);
    kraken.body.vel.addScaledVector(A, -1.6);
    if (this.stamina <= 0) {
      this.stamina = 0;
      this.broken = 2.1;
      this.up = false;
      events.emit('guardBreak', { pos: at });
      fx.shake(0.5);
      fx.bubbleBurst(at, 1.6);
      for (const a of kraken.arms) a.kick(at, B.copy(A).multiplyScalar(-26), 26);
    }
    return 'block';
  }

  pose(): void {
    if (!this.up) return;
    const { kraken, rig } = this.ctx;
    const f = kraken.body;
    Z.copy(rig.dir);
    X.copy(rig.right);
    Y.crossVectors(X, Z);
    const c = kraken.center(A);
    const k = smoothstep(0, 1, this.raise);
    const push = 7.2 - this.jolt * 1.7;
    const place = (o: Vector3, x: number, y: number, z: number): Vector3 => o.copy(c).addScaledVector(X, x).addScaledVector(Y, y).addScaledVector(Z, z * k);
    for (const i of [0, 7, 1, 6]) {
      const a = kraken.arms[i];
      if (a.task !== 'guard') continue;
      const s = a.side > 0 ? 1 : -1;
      const outer = i === 1 || i === 6;
      const breathe = Math.sin(this.ctx.kraken.body.time * 2.2 + i) * 0.22;
      rootOf(a, f, pts[0]);
      outwardOf(a, f, B);
      if (outer) {
        // Low sweep crossing under, tips curling up the far side.
        place(pts[1], s * 6.8, -3.6, 2.6);
        place(pts[2], s * 4.4, -1.4 + breathe, push - 0.6);
        place(pts[3], -s * 1.6, 0.6, push + 0.8);
        place(pts[4], -s * 6.2, 2.6 + breathe, push - 0.6);
        place(pts[5], -s * 7.4, 6.2, push - 3.4);
      } else {
        place(pts[1], s * 5.6, -2.4, 3.2);
        place(pts[2], s * 5.9, 2.4 + breathe, push - 1);
        place(pts[3], s * 1.4, 5.4, push + 0.5);
        place(pts[4], -s * 4, 5.1 + breathe, push);
        place(pts[5], -s * 6.6, 1.4, push - 1.4);
      }
      poseCurve(a, pts, 900, 520);
    }
  }

  /** 0..1 for the HUD. */
  get fraction(): number {
    return clamp(this.stamina / this.max, 0, 1);
  }
  static readonly axis = UP;
}
