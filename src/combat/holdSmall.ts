/**
 * Things small enough to swing: men, barrels, boulders, guns, masts torn out by the roots, cannonballs, and a caught
 * harpoon. The arm carries a point of it on a spring as strong as the arms are, so a barrel snaps to wherever you look
 * and a fifty-tonne boulder has to be brought round. Everything in the way finds out how much it weighs.
 */
import { Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { AIR_G, launchSpeed, SINK_G, windup } from '../core/impact';
import { clamp, closestOnSegment, saturate, smoothstep, UP } from '../core/math';
import { stuffOf, type Loose } from '../enemies/debris';
import type { Ship } from '../enemies/ship';
import { KRAKEN_MASS } from '../enemies/fleet';
import { BALL_G, GLIDE } from '../enemies/shots';
import { outwardOf, poseCurve, rootOf } from '../player/poses';
import { NODES } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import type { Flight, Grab } from './grab';
import { Hold, type Catch, type Hand } from './hold';

type Small = Extract<Catch, { kind: 'crew' | 'debris' | 'powder' | 'shot' | 'rope' }>;

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const G = new Vector3();
const V = new Vector3();
const AX = new Vector3();
const E1 = new Vector3();
const E2 = new Vector3();
const TO = new Vector3();
const Q = new Quaternion();
const pts = Array.from({ length: 6 }, () => new Vector3());
const four = pts.slice(0, 4);

const MAN: Flight = { air: 12, sea: 0, drag: 2.2, glide: 1e9 };
const IRON: Flight = { air: BALL_G, sea: 3, drag: 0, glide: GLIDE };
const SHAFT: Flight = { air: 7, sea: 0, drag: 0.5, glide: 1e9 };
const LOOSE: Flight = { air: AIR_G, sea: 0, drag: 0, glide: 60 };

/** How many arms a loose thing needs. */
function armsFor(d: Loose): number {
  if (d.kind === 'rock') return d.mass < 6 ? 1 : d.mass < 30 ? 2 : 3;
  return d.mass < 2.4 ? 1 : 2;
}

export class SmallHold extends Hold {
  /** The point the arm is wrapped round, and how fast it is going. */
  readonly p = new Vector3();
  readonly v = new Vector3();
  /** The deck it was lifted from. */
  private from: Ship | null = null;
  private readonly goal = new Vector3();
  private readonly drift = new Vector3();
  private readonly fling = new Vector3();
  private readonly mouthward = new Vector3();
  private fresh = true;
  /** Where along a long thing the arm has it: -1 bottom end .. 1 top end, and where it would rather. */
  private k = 0;
  private kTo = 0;
  /** This is iron in flight, and has to be met rather than fetched. */
  readonly intercept: boolean;

  constructor(ctx: Ctx, grab: Grab, public what: Small) {
    super(ctx, grab);
    this.intercept = what.kind === 'shot' || what.kind === 'rope';
    if (what.kind === 'debris') this.want = this.first = armsFor(what.ref);
    if (this.intercept) this.patience = 0.55;
    this.locate();
  }

  /** Already in the arms: a mast that has just come out of its ship. */
  static inherit(ctx: Ctx, grab: Grab, d: Loose, hands: readonly Hand[], at: Vector3): SmallHold {
    const h = new SmallHold(ctx, grab, { kind: 'debris', ref: d });
    h.hands.push(...hands);
    h.begin('hold');
    d.held = true;
    h.p.copy(at);
    h.v.copy(d.vel);
    h.seat(at);
    h.at.copy(at);
    return h;
  }

  private get mass(): number {
    const w = this.what;
    if (w.kind === 'debris') return w.ref.mass;
    if (w.kind === 'shot') return w.ref.kind === 'mortar' ? 0.12 : 0.03;
    return w.kind === 'powder' ? 0.22 : 0.09;
  }
  private get radius(): number {
    const w = this.what;
    if (w.kind === 'debris') return w.ref.radius;
    if (w.kind === 'shot') return w.ref.kind === 'mortar' ? 0.95 : 0.5;
    return w.kind === 'crew' ? 0.45 : 0.3;
  }
  override get slow(): number {
    return this.held ? clamp(1 - this.mass / 210, 0.72, 1) : 1;
  }
  override get pull(): number {
    const w = this.what;
    return this.held && w.kind === 'debris' ? Math.min(6, w.ref.half * 0.55 + (w.ref.mass > 12 ? 1.5 : 0)) : 0;
  }
  override get throwable(): boolean {
    return this.what.kind !== 'powder';
  }

  valid(): boolean {
    const w = this.what, { shots, harpoons } = this.ctx;
    switch (w.kind) {
      case 'crew': return !w.ref.dead && (this.held ? w.ref.state === 'held' : w.ref.state !== 'held' && w.ref.state !== 'drown');
      case 'debris': return !w.ref.dead && w.ref.held === this.held;
      case 'powder': return !w.ref.gone;
      case 'shot': return !w.ref.dead && shots.live.includes(w.ref) && w.ref.held === this.held;
      case 'rope': return harpoons.all.includes(w.ref) && w.ref.state === (this.held ? 'caught' : 'fly');
    }
  }

  locate(): void {
    const w = this.what;
    if (this.held) this.at.copy(this.p);
    else if (w.kind === 'powder') this.ctx.powder.at(w.ref, this.at);
    else if (w.kind === 'rope') this.at.copy(w.ref.head);
    else if (w.kind === 'crew') this.at.copy(w.ref.pos).setY(w.ref.pos.y + 1.1);
    else {
      this.at.copy(w.ref.pos);
      if (w.kind === 'debris' && w.ref.half > 0 && this.hands.length) {
        // The near end will do.
        AX.copy(UP).applyQuaternion(w.ref.quat);
        const s = Math.sign(A.subVectors(this.ctx.kraken.body.pos, w.ref.pos).dot(AX)) || 1;
        this.at.addScaledVector(AX, s * 0.6 * w.ref.half);
      }
    }
  }

  reaches(h: Hand): boolean {
    const w = this.what;
    if (this.intercept) {
      // Did the last stretch of the arm cross its path?
      const prev = w.kind === 'rope' ? w.ref.prev : (w as Extract<Small, { kind: 'shot' }>).ref.prev;
      for (let i = NODES - 1; i > NODES - 5; i--) {
        h.arm.node(i, A);
        closestOnSegment(A, prev, this.at, B);
        if (B.distanceTo(A) < 2.5) return true;
      }
      return false;
    }
    if (h.t < 0.16) return false;
    h.arm.tip(A);
    if (w.kind === 'debris' && w.ref.half > 0) {
      AX.copy(UP).applyQuaternion(w.ref.quat).multiplyScalar(w.ref.half);
      closestOnSegment(A, B.copy(w.ref.pos).sub(AX), C.copy(w.ref.pos).add(AX), A);
      return h.arm.tip(B).distanceTo(A) < 2 + w.ref.radius;
    }
    return A.distanceTo(this.at) < 2.2 + this.radius * 0.7;
  }

  take(): boolean {
    const { ctx } = this;
    let w = this.what;
    if (w.kind === 'powder') {
      // The lashings snap and it is just a keg in the hand, still burning if it was.
      const from = w.ref.ship, d = ctx.powder.pluck(w.ref);
      if (!d) return false;
      this.from = from;
      this.what = w = { kind: 'debris', ref: d };
      ctx.fx.splinters.burst(d.pos, UP, 4, 8, 0.6);
    }
    if (w.kind === 'crew') {
      this.v.copy(w.ref.vel);
      ctx.crew.seize(w.ref);
    } else if (w.kind === 'debris') {
      const d = w.ref;
      if (d.asleep) {
        // Out of the bed it has lain in for years.
        ctx.fx.silt(d.pos, 0.8 + Math.sqrt(d.mass) * 0.5);
        ctx.fx.bubbles(d.pos, 6, d.radius * 1.4);
        ctx.events.emit('unearth', { pos: d.pos.clone(), stuff: stuffOf(d), mass: d.mass });
        ctx.fx.shake(Math.min(0.2, 0.03 + d.mass * 0.006), d.pos);
      }
      d.held = true;
      d.asleep = false;
      d.thrown = -1;
      d.struck.clear();
      if (this.from) ctx.debris.excuse(d, this.from, 1.4);
      this.v.copy(d.vel);
      this.seat((this.hands.find((h) => h.on) ?? this.hands[0]).arm.tip(A));
    } else if (w.kind === 'shot') {
      this.v.copy(w.ref.vel).multiplyScalar(0.32);
      this.p.copy(w.ref.pos);
      ctx.shots.seize(w.ref);
    } else if (w.kind === 'rope') {
      this.v.copy(w.ref.vel).multiplyScalar(0.25);
      this.p.copy(w.ref.head);
      ctx.harpoons.seize(w.ref);
    }
    if (this.intercept) this.caught();
    else if (w.kind !== 'debris' || !w.ref.half) this.p.copy(this.at);
    return true;
  }

  /** Work out which part of a long thing is in hand. */
  private seat(tip: Vector3): void {
    const w = this.what;
    if (w.kind !== 'debris') return;
    const d = w.ref;
    this.k = 0;
    if (!d.half) return;
    AX.copy(UP).applyQuaternion(d.quat);
    this.k = clamp(A.subVectors(tip, d.pos).dot(AX) / d.half, -0.85, 0.85);
    // Held by one end, whichever is nearer, it makes a club.
    this.kTo = (this.k >= 0 ? 1 : -1) * 0.62;
    this.p.copy(d.pos).addScaledVector(AX, this.k * d.half);
  }

  /** Out of the air. Worth a moment of stillness. */
  private caught(): void {
    const { fx, events, rig, vitals, hitstop, slowmo, kraken } = this.ctx;
    const at = this.p.clone();
    A.copy(this.v).normalize();
    for (const h of this.hands) h.arm.flash = 1.5;
    fx.parryRing(at, 0.85);
    fx.sparks(at, B.copy(A).negate(), 12, 20, true);
    if (at.y < seaHeight(at.x, at.z)) fx.bubbleBurst(at, 1.1);
    rig.punch(A, 0.55);
    fx.shake(0.16);
    hitstop(0.06);
    slowmo(0.5, 0.24);
    vitals.gain(5);
    kraken.body.vel.addScaledVector(A, 3.5);
    events.emit('catchShot', { pos: at, kind: this.what.kind === 'rope' ? 'harpoon' : 'shot' });
  }

  // ---------------------------------------------------------------- carrying

  carry(dt: number): void {
    const w = this.what;
    const ext = Math.min(8, this.grab.reins.turn * 2.4);
    this.grab.point(G, 11.5 + Math.min(2.6, Math.sqrt(this.mass) * 0.42) + ext, this.slot);
    if (this.mark) G.copy(this.mark.at);
    else if (this.p.y < 0) {
      // Up off the bed first: nobody drags a boulder who can lift it.
      const { terrain } = this.ctx.world, r = this.radius;
      const bed = terrain.height(this.p.x, this.p.z) + r;
      G.y = Math.max(G.y, terrain.height(G.x, G.z) + r + 0.6, this.p.y < bed + 1 ? bed + 3.5 : -1e3);
    }
    this.ward(G);
    this.spring(dt, G);
    this.place(dt);
    if (w.kind === 'rope') this.grip = w.ref.hold;
    else if (this.p.distanceTo(this.ctx.kraken.body.pos) > 37) this.grip -= dt * 1.8;
    else this.grip = Math.min(1, this.grip + dt);
  }

  /** Anything big enough to hide behind goes between you and the next shot, if it does not have far to go. */
  private ward(goal: Vector3): void {
    const n = this.grab.incoming;
    if (!n || this.mark || this.radius < 0.7) return;
    closestOnSegment(goal, n.pos, this.ctx.kraken.center(A), B);
    const off = B.distanceTo(goal);
    if (off < 9 && B.distanceTo(A) > 6) goal.lerp(B, 0.9 * (1 - smoothstep(5, 9, off)));
  }

  /** Pull the point in hand toward `goal` as hard as the arms allow. Its weight pulls back. */
  private spring(dt: number, goal: Vector3): void {
    const { kraken, stats } = this.ctx, b = kraken.body, m = this.mass;
    if (this.fresh) this.goal.copy(goal);
    this.fresh = false;
    this.drift.subVectors(goal, this.goal).multiplyScalar(1 / dt).clampLength(0, 70);
    this.goal.copy(goal);
    const wet = this.p.y < seaHeight(this.p.x, this.p.z);
    const w = (12 / Math.sqrt(1 + m / 10)) * (wet ? 0.85 : 1) * Math.sqrt(this.firm), z = 2 * (wet ? 0.72 : 0.56) * w;
    V.copy(b.vel).lerp(this.drift, 0.35);
    A.subVectors(goal, this.p).multiplyScalar(w * w).addScaledVector(V.sub(this.v), z);
    A.clampLength(0, Math.min(420, (900 * Math.max(1, this.on) * this.grab.might) / m));
    this.v.addScaledVector(A, dt);
    b.vel.addScaledVector(A, (-m / KRAKEN_MASS) * 0.5 * dt);
    const d = this.what.kind === 'debris' ? this.what.ref : null;
    this.v.y -= (wet ? (d?.sinks ? SINK_G : 0) : AIR_G) * dt;
    if (wet) this.v.multiplyScalar(1 / (1 + (this.v.length() / (d?.glide ?? 44)) * dt));
    // No arm swings a weight faster than it could throw it.
    const cap = launchSpeed(m, stats.throwPower) * 1.15;
    this.v.sub(b.vel).clampLength(0, cap).add(b.vel);
    this.p.addScaledVector(this.v, dt);
  }

  /** Put the thing itself where the arm has got to, and let it meet whatever is there. */
  private place(dt: number): void {
    const w = this.what, { ctx } = this;
    if (w.kind === 'crew') ctx.crew.carry(w.ref, this.p);
    else if (w.kind === 'shot') {
      w.ref.pos.copy(this.p);
      w.ref.prev.copy(this.p);
    } else if (w.kind === 'rope') {
      w.ref.prev.copy(w.ref.head);
      w.ref.head.copy(this.p);
    } else if (w.kind === 'debris') this.swing(w.ref, dt);
  }

  private swing(d: Loose, dt: number): void {
    const { debris } = this.ctx;
    debris.stow(d);
    // Nothing rots away in the hand.
    d.age = Math.min(d.age, d.life - 12);
    d.wet = d.pos.y < seaHeight(d.pos.x, d.pos.z);
    if (d.half > 0) {
      this.k += (this.kTo - this.k) * (1 - Math.exp(-3.5 * dt));
      AX.copy(UP).applyQuaternion(d.quat);
      const s = this.k > 0 ? -1 : 1;
      // The free end leads the way you look, trails behind a swing, and overtakes it.
      TO.copy(this.grab.reins.carry).addScaledVector(UP, 0.32);
      A.copy(this.v).sub(this.ctx.kraken.body.vel);
      TO.addScaledVector(A.addScaledVector(TO, -A.dot(TO) / TO.lengthSq()), -0.018).normalize();
      B.copy(AX).multiplyScalar(s);
      C.crossVectors(B, TO);
      if (C.lengthSq() < 1e-4 && B.dot(TO) < 0) C.copy(this.ctx.rig.right);
      const rate = 10 / Math.sqrt(1 + (d.mass * d.half * d.half) / 60) * Math.sqrt(this.firm);
      d.ang.addScaledVector(C, rate * rate * dt).multiplyScalar(Math.exp(-2 * 0.5 * rate * dt)).clampLength(0, 9);
      this.turn(d, dt);
      AX.copy(UP).applyQuaternion(d.quat);
      d.pos.copy(this.p).addScaledVector(AX, -this.k * d.half);
      d.vel.copy(d.ang).cross(A.copy(AX).multiplyScalar(-this.k * d.half)).add(this.v);
    } else {
      d.ang.multiplyScalar(Math.exp(-5 * dt));
      this.turn(d, dt);
      d.pos.copy(this.p);
      d.vel.copy(this.v);
    }
    B.copy(d.pos);
    C.copy(d.vel);
    const px = B.x, py = B.y, pz = B.z, vx = C.x, vy = C.y, vz = C.z;
    debris.ground(d);
    const gone = debris.clash(d, dt);
    // Whatever stopped it, the arm feels.
    this.p.x += d.pos.x - px; this.p.y += d.pos.y - py; this.p.z += d.pos.z - pz;
    const jx = d.vel.x - vx, jy = d.vel.y - vy, jz = d.vel.z - vz, jolt = Math.hypot(jx, jy, jz);
    if (jolt > 0.01) {
      this.v.x += jx * 0.85; this.v.y += jy * 0.85; this.v.z += jz * 0.85;
      if (jolt > 6) {
        d.ang.multiplyScalar(-0.22);
        for (const h of this.hands) h.arm.flash = Math.max(h.arm.flash, saturate(jolt / 30));
      }
    }
    if (gone) this.over = true;
  }

  private turn(d: Loose, dt: number): void {
    Q.set(d.ang.x * dt * 0.5, d.ang.y * dt * 0.5, d.ang.z * dt * 0.5, 1).normalize();
    d.quat.premultiply(Q).normalize();
  }

  // ---------------------------------------------------------------- throwing

  private get speed(): number {
    const w = this.what, power = this.ctx.stats.throwPower;
    if (w.kind === 'crew') return 46;
    if (w.kind === 'shot' || w.kind === 'rope') return 74 * Math.sqrt(power);
    return Math.min(w.kind === 'debris' && w.ref.kind === 'mast' ? 52 : 66, launchSpeed(this.mass, power));
  }

  heave(dt: number): void {
    const T = windup(this.mass) + (this.what.kind === 'debris' && this.what.ref.half > 4 ? 0.06 : 0), draw = T * 0.58;
    if (this.t < draw) {
      // Back past the shoulder first.
      this.grab.point(G, 11, this.slot * 1.4);
      const k = Math.min(9, 1 + Math.sqrt(this.mass) * 1.1);
      this.spring(dt, G.addScaledVector(this.grab.reins.carry, -k).addScaledVector(UP, k * 0.22));
      this.place(dt);
      return;
    }
    this.throwAt(this.fling);
    this.v.lerp(this.fling, Math.min(1, dt / Math.max(T - this.t + dt, dt)));
    this.p.addScaledVector(this.v, dt);
    this.place(dt);
    if (this.over || this.t < T) return;
    this.throwAt(this.fling);
    this.launch(this.fling);
  }

  /** The velocity that takes it from here to what is under the crosshair. */
  private throwAt(out: Vector3): void {
    const w = this.what, { ctx } = this, v0 = this.speed;
    let f = w.kind === 'crew' ? MAN : w.kind === 'rope' ? SHAFT : IRON;
    if (w.kind === 'debris') {
      f = LOOSE;
      // What floats is on its way up as soon as it is let go.
      f.sea = w.ref.sinks ? SINK_G : -16.6;
      f.glide = w.ref.glide;
    }
    // A running swing adds its own.
    A.subVectors(this.grab.aim.past(this.grab.inArms()).point, this.p).normalize();
    const v = v0 * (1 + clamp((this.v.dot(A) / v0) * 0.3, 0, 0.3));
    this.grab.throwLine(this.p, v, f, out);
    out.multiplyScalar(v).addScaledVector(ctx.kraken.body.vel, 0.4);
  }

  private launch(vel: Vector3): void {
    const w = this.what, { ctx } = this, m = this.mass;
    if (w.kind === 'crew') {
      ctx.crew.hurl(w.ref, vel);
      ctx.events.emit('crewThrown', { pos: this.p.clone() });
    } else if (w.kind === 'debris') {
      ctx.debris.launch(w.ref, vel);
      // Past the ship in the other arms, not into her.
      for (const h of this.grab.all) {
        if (h.what.kind !== 'ship') continue;
        ctx.debris.excuse(w.ref, h.what.ref, 1.2);
        for (const s of h.what.ref.masts) ctx.debris.excuse(w.ref, s, 1.2);
      }
    }
    else if (w.kind === 'shot') ctx.shots.hurl(w.ref, vel, 5.2 * ctx.stats.throwPower * Math.sqrt(ctx.stats.reflectPower));
    else if (w.kind === 'rope') ctx.harpoons.hurl(w.ref, vel);
    const heavy = saturate(Math.sqrt(m) / 6);
    A.copy(vel).normalize();
    for (const h of this.hands) h.arm.fling(A);
    ctx.kraken.body.vel.addScaledVector(A, -Math.min(9, 2.4 + (m * vel.length()) / KRAKEN_MASS));
    ctx.rig.punch(A, 0.7 + heavy * 0.9);
    ctx.fx.shake(0.14 + heavy * 0.24);
    if (this.p.y < seaHeight(this.p.x, this.p.z)) ctx.fx.bubbles(this.p, 6 + Math.round(heavy * 14), 1 + heavy * 2, vel);
    ctx.events.emit('grabRelease', { pos: this.p.clone(), thrown: true, kind: this.tag, mass: m });
    this.grab.finish(this);
  }

  drop(): void {
    const w = this.what, { ctx } = this;
    if (!this.held) return;
    if (w.kind === 'debris') ctx.debris.let(w.ref, this.v);
    else if (w.kind === 'crew') {
      if (!w.ref.dead) ctx.crew.drop(w.ref, A.copy(this.v).clampLength(0, 24));
    } else if (w.kind === 'shot') ctx.shots.hurl(w.ref, A.copy(this.v).clampLength(0, 40), 2);
    else if (w.kind === 'rope') ctx.harpoons.let(w.ref);
  }

  // ---------------------------------------------------------------- E

  savage(): boolean {
    const w = this.what, { ctx } = this;
    if (w.kind === 'crew' || (w.kind === 'shot' && ctx.maw.hungry)) {
      this.mouthward.copy(this.p);
      this.begin('feed');
      for (const h of this.hands) h.arm.setTask('feed');
      return true;
    }
    if (w.kind === 'rope') {
      ctx.harpoons.yank(w.ref);
      for (const h of this.hands) h.arm.fling(A.subVectors(ctx.kraken.body.pos, w.ref.base).normalize());
      this.grab.finish(this);
      return true;
    }
    if (w.kind !== 'debris') return false;
    const d = w.ref;
    if (d.kind === 'keg') {
      this.begin('heave');
      return true;
    }
    this.squeeze = 1;
    for (const h of this.hands) h.arm.flash = 1;
    if (stuffOf(d) === 'iron') {
      ctx.fx.sparks(d.pos, UP, 6, 9);
      ctx.events.emit('knock', { pos: d.pos.clone(), stuff: 'iron', power: 0.4 });
      return true;
    }
    d.vel.copy(this.v);
    d.held = false;
    ctx.debris.crush(d);
    ctx.events.emit('crush', { pos: this.p.clone() });
    ctx.fx.shake(0.12 + Math.min(0.2, d.mass * 0.01));
    this.grab.finish(this);
    return true;
  }

  override feed(dt: number): void {
    const { ctx } = this, w = this.what;
    const mouth = ctx.maw.mouth(B), u = smoothstep(0, 0.3, this.t);
    this.v.subVectors(A.lerpVectors(this.mouthward, mouth, u), this.p).multiplyScalar(1 / dt).clampLength(0, 80);
    this.p.copy(A);
    this.place(dt);
    ctx.maw.bite = 0.75;
    if (this.t < 0.36) return;
    if (w.kind === 'crew') {
      const heal = 14 * ctx.stats.devour;
      ctx.vitals.heal(heal);
      ctx.vitals.gain(6 * ctx.stats.devour);
      ctx.fx.blood(this.p, 1.8);
      ctx.fx.shake(0.12);
      ctx.kraken.body.squash = Math.min(0.3, ctx.kraken.body.squash + 0.14);
      w.ref.dead = true;
      ctx.events.emit('devour', { pos: this.p.clone(), heal });
    } else if (w.kind === 'shot') {
      w.ref.dead = true;
      ctx.maw.take(w.ref.kind === 'mortar' ? 1.6 : 1);
    }
    for (const h of this.hands) h.arm.setTask('retract');
    this.grab.finish(this);
  }

  // ---------------------------------------------------------------- poses

  pose(h: Hand, i: number): void {
    const f = this.ctx.kraken.body, a = h.arm;
    if (this.phase === 'reach' || !h.on) {
      this.poseReach(h, this.phase === 'reach' && this.intercept ? this.meet() : this.at, this.intercept ? 0.13 : 0.2, this.intercept ? 1600 : 950);
      return;
    }
    rootOf(a, f, pts[0]);
    outwardOf(a, f, A);
    a.track = 1;
    a.pinned = h.tip;
    if (this.phase === 'feed') {
      pts[1].copy(pts[0]).addScaledVector(A, 6).addScaledVector(f.axis, -2);
      pts[3].copy(this.p);
      pts[2].copy(pts[3]).addScaledVector(A, 3.2).addScaledVector(f.axis, -5);
      h.tip.copy(this.p);
      poseCurve(a, four, 700, 560);
      return;
    }
    const r = this.radius * (1 - this.squeeze * 0.12), w = this.what;
    // Two directions across the thing: E1 back toward the shoulder, E2 the way this arm goes round it.
    E1.subVectors(pts[0], this.p).normalize();
    const long = w.kind === 'debris' && w.ref.half > 0;
    if (long) {
      AX.copy(UP).applyQuaternion((w.ref as Loose).quat);
      E1.addScaledVector(AX, -E1.dot(AX));
      if (E1.lengthSq() < 0.02) E1.copy(this.ctx.rig.right);
      E1.normalize();
      E2.crossVectors(AX, E1);
      if (i % 2) E2.negate();
    } else {
      E2.crossVectors(E1, UP);
      if (E2.lengthSq() < 0.02) E2.copy(this.ctx.rig.right);
      E2.normalize();
      // Several arms take it from several sides.
      E2.applyQuaternion(Q.setFromAxisAngle(E1, (a.side > 0 ? 0 : Math.PI) + (i / Math.max(1, this.hands.length)) * Math.PI * 2 + 0.5));
    }
    pts[1].copy(pts[0]).addScaledVector(A, 5.4);
    if (r < 0.8) {
      // Small enough to sit in a curl of the tip.
      pts[2].copy(this.p).addScaledVector(E1, 3.6).addScaledVector(E2, 1.5);
      pts[2].y -= 1.4;
      pts[3].copy(this.p);
      h.tip.copy(this.p);
      poseCurve(a, four, 520, 420);
      return;
    }
    const step = long ? (i % 2 ? -1 : 1) * 0.55 + h.spot * 1.7 : 0;
    const wrap = (o: Vector3, e1: number, e2: number, k: number): Vector3 => {
      o.copy(this.p).addScaledVector(E1, e1).addScaledVector(E2, e2);
      return long ? o.addScaledVector(AX, step * k) : o;
    };
    wrap(pts[2], r + 2.4, r * 0.7 + 0.9, 0.2);
    wrap(pts[3], r * 0.1, r + 0.42, 0.6);
    wrap(pts[4], -(r + 0.3), r * 0.1, 1);
    wrap(pts[5], -r * 0.35, -(r + 0.12), 1.5);
    h.tip.copy(pts[5]);
    poseCurve(a, pts, 640, 640);
  }

  /** Where iron in flight will be by the time an arm can be there. */
  private meet(): Vector3 {
    const w = this.what, vel = w.kind === 'rope' ? w.ref.vel : (w as Extract<Small, { kind: 'shot' }>).ref.vel;
    const k = this.ctx.kraken.center(B);
    // As close to the arm as its path comes, but no deeper than a few metres from the body.
    let best = 0, bd = 1e9;
    for (let t = 0.02; t < 0.3; t += 0.02) {
      const d = Math.abs(C.copy(this.at).addScaledVector(vel, t).distanceTo(k) - 13) + t * 12;
      if (d < bd) {
        bd = d;
        best = t;
      }
    }
    return C.copy(this.at).addScaledVector(vel, best);
  }
}
