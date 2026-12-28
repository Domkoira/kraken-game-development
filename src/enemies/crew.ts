/**
 * Pirates. They man the guns, brace, panic, get knocked flat, slide down a heeling deck, go over the side,
 * swim for it, are rescued by other ships, and are, above all, edible. On their feet they are animated; the
 * moment something hits them they are a body with weight, until they can stand or swim again.
 */
import { Quaternion, Vector3, Color } from 'three';
import type { Ctx } from '../core/context';
import { angleDelta, clamp, closestOnSegment, damp, easeInOut, rng, saturate, smoothstep, TAU, UP, vrng } from '../core/math';
import { seaHeight } from '../world/waves';
import { Figures, Pose, stand, type Bearing } from './figure';
import { Ragdoll, type Ground } from './ragdoll';
import type { Piece, Ship } from './ship';

export interface Pirate {
  /** On his feet, knocked down, getting up, in flight, in the water, in your grip, going under. */
  state: 'deck' | 'down' | 'rise' | 'air' | 'swim' | 'held' | 'drown';
  ship: Ship | null;
  /** Ship-space foot position while aboard. */
  local: Vector3;
  goal: Vector3;
  /** Where his feet are, or would be: always 1.1 m below his middle. */
  pos: Vector3;
  vel: Vector3;
  yaw: number;
  phase: number;
  t: number;
  /** Countdown before jumping from a doomed ship, or -1. */
  jump: number;
  scale: number;
  coat: Color;
  marine: boolean;
  reload: number;
  panic: number;
  thrown: boolean;
  dead: boolean;
  moving: boolean;
  /** His body, while he is not in charge of it. */
  doll: Ragdoll | null;
  /** Seconds before he can think of standing. */
  daze: number;
  /** Seconds he has lain still. */
  rest: number;
  /** Knocked off a ship by force, and not yet in the sea. */
  cast: boolean;
  /** The pose he is moving out of, in the space of his ship or relative to `pos`, and how much of it is left. */
  from: Pose | null;
  mix: number;
  fade: number;
}

const CAP = 170;
/** Middle of the body above the soles. */
const MID = 1.1;
/** Seconds a man takes to get back on his feet. */
const RISE = 0.95;
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const O = new Vector3();
const Q = new Quaternion();
const Q2 = new Quaternion();
const P1 = new Pose();
const P2 = new Pose();
const XAXIS = new Vector3(1, 0, 0);
const how: Bearing = { lift: 0, stride: 0, phase: 0, flail: 0, crouch: 0, afloat: false, aiming: false };

let groundId = 1;

export class Crew {
  readonly all: Pirate[] = [];
  private readonly figures = new Figures(CAP);
  private readonly spare: Ragdoll[] = [];
  private readonly grounds = new WeakMap<Piece, Ground>();
  /** Speed of each ship at the end of the last step, to feel her being struck. */
  private readonly was = new WeakMap<Ship, { v: Vector3; w: Vector3 }>();
  private screamT = 0;

  constructor(private readonly ctx: Ctx) {
    ctx.world.scene.add(this.figures.mesh);
  }

  clear(): void {
    for (const p of this.all) this.limber(p);
    this.all.length = 0;
  }

  private make(coat: number): Pirate {
    return {
      state: 'deck', ship: null, local: new Vector3(), goal: new Vector3(), pos: new Vector3(), vel: new Vector3(),
      yaw: rng.range(0, TAU), phase: rng.range(0, TAU), t: 0, jump: -1, scale: rng.range(1.08, 1.26), coat: new Color(coat),
      marine: false, reload: rng.range(1.5, 5), panic: 0, thrown: false, dead: false, moving: false,
      doll: null, daze: 0, rest: 0, cast: false, from: null, mix: 0, fade: 1,
    };
  }

  /** Share of a crew that carries muskets. */
  private marines(s: Ship): number {
    return s.cls.boss ? 0.5 : s.cls.length > 40 ? 0.42 : s.cls.length > 26 ? 0.18 : 0;
  }

  /** Put a full crew aboard. */
  muster(s: Ship): void {
    const share = this.marines(s);
    for (let i = 0; i < s.cls.crew && this.all.length < CAP; i++) {
      const p = this.make(rng.pick(s.cls.pal.coat));
      p.ship = s;
      this.post(p, p.local);
      p.local.y = s.plan.floor(p.local.z);
      this.post(p, p.goal);
      p.marine = rng.next() < share;
      this.all.push(p);
    }
  }

  /** Men from the lower decks take the places of the lost, one at a time, while the ship is upright. */
  private relieve(dt: number): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.alive || s.reserve <= 0 || s.held || s.righting > 0 || s.tilt > 0.35 || s.hands + s.fallen >= s.cls.crew * 0.6 || this.all.length >= CAP) continue;
      s.relief -= dt;
      if (s.relief > 0) continue;
      s.relief = rng.range(0.7, 1.3) * (s.cls.length > 40 ? 0.8 : 1.5);
      s.reserve--;
      s.hands++;
      const p = this.make(rng.pick(s.cls.pal.coat));
      p.ship = s;
      const z = s.form.z(rng.pick([0.3, 0.5, 0.68]));
      // Up through a hatch.
      p.local.set(rng.range(-0.8, 0.8), s.plan.floor(z) - 1.9, z);
      s.pieces[0].world(p.local, p.pos);
      this.post(p, p.goal);
      p.panic = 0.5;
      p.marine = rng.next() < this.marines(s);
      this.all.push(p);
    }
  }

  /** Somewhere sensible to stand: by a gun, at the helm, or on open deck. */
  private post(p: Pirate, out: Vector3): void {
    const s = p.ship!;
    const t = rng.range(0.07, 0.86);
    out.set(rng.range(-0.62, 0.62) * s.form.beam(t), 0, s.form.z(t));
    if (rng.chance(0.45)) {
      const g = rng.pick(s.guns);
      const x = g.mount.x - g.side * rng.range(1.0, 1.8);
      if (g.mount.y > s.form.freeboard * 0.75) out.set(x, 0, g.mount.z + rng.range(-0.9, 0.9));
    } else if (rng.chance(0.12)) out.copy(s.parts.helm);
    s.plan.clear(out, 0.34, s.kegs);
    out.y = 0;
  }

  // ---------------------------------------------------------------- losing one's footing

  /** What a body aboard this piece can touch. */
  private ground(s: Ship, piece: Piece): Ground {
    let g = this.grounds.get(piece);
    if (!g) this.grounds.set(piece, (g = { id: groundId++, piece, plan: s.plan, mast: (i) => s.masts[i].state === 'up', extra: s.kegs }));
    return g;
  }

  /** The ship, if any, whose timbers this point is close enough to touch. */
  private under(at: Vector3, out: { ship: Ship | null }): Ground | null {
    for (const s of this.ctx.fleet.ships) {
      if (s.sunk || s.gone > 0) continue;
      const r = s.radius + 5;
      if (s.pos.distanceToSquared(at) > r * r) continue;
      for (let i = 0; i < s.pieces.length; i++) {
        const piece = s.pieces[i], l = piece.local(at, C);
        if (s.pieces.length > 1 && (i ? l.z < -0.6 : l.z > 0.6)) continue;
        if (Math.abs(l.z) > s.form.half + 2) continue;
        s.plan.at(l.z);
        if (Math.abs(l.x) > s.plan.b + 2 || l.y > s.plan.f + 4 || l.y < s.plan.k - 2) continue;
        out.ship = s;
        return this.ground(s, piece);
      }
    }
    out.ship = null;
    return null;
  }

  /** Give a man over to physics, exactly as he stands. */
  private unhand(p: Pirate): Ragdoll {
    if (p.doll) return p.doll;
    const d = this.spare.pop() ?? new Ragdoll();
    d.start(this.pose(p, P1), p.scale);
    p.doll = d;
    p.mix = 0;
    if (p.ship) p.ship.pieceAt(p.local.z).body.pointVel(p.pos, A);
    else A.copy(p.vel);
    d.launch(A);
    return d;
  }

  private limber(p: Pirate): void {
    if (p.doll) this.spare.push(p.doll);
    p.doll = null;
  }

  /** Read his place off his body. */
  private track(p: Pirate): void {
    const d = p.doll!;
    d.centre(p.pos).y -= MID;
    d.velocity(p.vel);
    if (!(Math.abs(p.pos.x) + Math.abs(p.pos.y) + Math.abs(p.pos.z) < 1e5)) p.dead = true;
  }

  /** Off his feet, still aboard. */
  private topple(p: Pirate, dx: number, dy: number, dz: number, daze: number): void {
    const s = p.ship;
    if (!s) return;
    const d = this.unhand(p);
    if (p.state === 'deck') s.hands = Math.max(0, s.hands - 1);
    if (p.state !== 'down') {
      p.state = 'down';
      p.t = p.rest = 0;
      p.daze = daze;
    } else p.daze = Math.max(p.daze, daze);
    p.panic = 1;
    d.will = 0.5;
    d.push(dx, dy, dz);
    // The feet stay where they were; the rest of him does not.
    for (let i = 27; i < 39; i += 3) {
      d.v[i] -= dx * 0.8;
      d.v[i + 2] -= dz * 0.8;
    }
  }

  /** Into the air. `from` is where the blow landed, if it was a blow; otherwise he just goes. */
  private fling(p: Pirate, vel: Vector3, from: Vector3 | null, spin = 5): void {
    const d = this.unhand(p), s = p.ship;
    if (s) {
      if (p.state === 'deck') s.hands = Math.max(0, s.hands - 1);
      p.cast = true;
      p.ship = null;
    }
    p.state = 'air';
    p.t = p.rest = 0;
    p.jump = -1;
    p.thrown = false;
    d.pin = null;
    d.will = 1;
    d.poise = 0;
    d.buoyancy = 1.12;
    if (from) d.blow(from, vel);
    else {
      d.velocity(A).multiplyScalar(0.7).add(vel);
      d.launch(A, vrng.dir(B).multiplyScalar(spin));
    }
    this.track(p);
  }

  /**
   * Throw everyone near a blow into the air, and take the legs from under those a little further off.
   * Without a direction they fly every way at once, outward from the blast.
   */
  blast(s: Ship, pos: Vector3, dir: Vector3 | null, radius: number, power: number): number {
    let n = 0;
    const at = O.copy(pos);
    for (const p of this.all) {
      if (p.ship !== s) continue;
      p.panic = Math.max(p.panic, 1);
      s.pieceAt(p.local.z).world(D.copy(p.local).setY(p.local.y + MID), D);
      if (p.doll) p.doll.centre(D);
      const d = D.distanceTo(at);
      if (d > radius) {
        const near = 1 - (d - radius) / (radius * 0.8 + 1.5);
        if (near > 0 && rng.chance(near * power * 0.8)) {
          D.sub(at).setY(0).normalize().multiplyScalar(rng.range(1.5, 4) * power);
          this.topple(p, D.x, rng.range(0.5, 2) * power, D.z, rng.range(0.7, 1.8));
        }
        continue;
      }
      const k = (1.15 - d / radius) * power;
      if (dir) D.copy(dir);
      else D.sub(at).setY(0).normalize();
      D.multiplyScalar(rng.range(7, 13) * k);
      D.y += rng.range(7, 13) * Math.sqrt(k);
      this.fling(p, D, at);
      n++;
    }
    if (n) this.ctx.events.emit('crewFlung', { pos: at.clone(), count: n });
    return n;
  }

  /** Pirates near a segment (a passing tentacle). */
  sweep(a: Vector3, b: Vector3, r: number, visit: (p: Pirate) => void): void {
    for (const p of this.all) {
      if (p.dead || p.state === 'held' || p.state === 'air' || p.state === 'drown') continue;
      if (Math.abs(p.pos.x - a.x) > 14 || Math.abs(p.pos.z - a.z) > 14) continue;
      A.copy(p.pos).y += 1;
      closestOnSegment(A, a, b, B);
      if (A.distanceToSquared(B) < r * r) visit(p);
    }
  }

  eject(p: Pirate, vel: Vector3, from: Vector3 | null = null): void {
    this.fling(p, D.copy(vel), from, vrng.range(3, 9));
  }

  /** The ship is lost: everyone over the side. */
  abandon(s: Ship): void {
    for (const p of this.all) {
      if (p.ship !== s) continue;
      p.jump = rng.range(0.05, 1.9);
      p.daze = Math.min(p.daze, p.jump);
    }
  }

  // ---------------------------------------------------------------- in your grip

  /** Caught by a tentacle, off the deck or out of the sea. */
  seize(p: Pirate): void {
    const d = this.unhand(p);
    if (p.ship && p.state === 'deck') p.ship.hands = Math.max(0, p.ship.hands - 1);
    p.ship = null;
    p.state = 'held';
    p.t = 0;
    p.jump = -1;
    p.cast = false;
    d.poise = 0;
    d.pin = new Vector3().copy(p.pos).setY(p.pos.y + MID);
  }
  carry(p: Pirate, at: Vector3): void {
    p.doll?.pin?.copy(at);
    p.pos.copy(at).setY(at.y - MID);
  }
  drop(p: Pirate, vel: Vector3): void {
    if (p.doll) p.doll.launch(vel);
    this.fling(p, D.set(0, 0, 0), null, 2);
  }
  hurl(p: Pirate, vel: Vector3): void {
    this.drop(p, D.set(0, 0, 0));
    p.doll!.launch(vel, rng.dir(B).multiplyScalar(9));
    p.thrown = true;
  }

  /** The sea takes hold of a swimmer. */
  drag(p: Pirate, dx: number, dy: number, dz: number): void {
    if (p.doll) p.doll.push(dx, dy, dz);
    else p.vel.set(p.vel.x + dx, p.vel.y + dy, p.vel.z + dz);
  }

  /** Best swimmer or deckhand to snatch along a ray. */
  pick(origin: Vector3, dir: Vector3, reach: number, from: Vector3): { p: Pirate; score: number } | null {
    let best: Pirate | null = null, bs = 1e9;
    for (const p of this.all) {
      if (p.dead || p.state === 'held' || p.state === 'drown') continue;
      const aboard = !!p.ship;
      if (aboard && p.jump < 0 && p.ship!.held === 0 && p.pos.distanceTo(from) > reach * 0.85) continue;
      const d = p.pos.distanceTo(from);
      if (d > reach) continue;
      A.subVectors(p.pos, origin);
      const along = A.dot(dir);
      if (along < 1) continue;
      const off = A.addScaledVector(dir, -along).length() / along;
      if (off > 0.19) continue;
      const score = off * 60 + d * 0.12 + (aboard ? 4 : 0);
      if (score < bs) {
        bs = score;
        best = p;
      }
    }
    return best ? { p: best, score: bs } : null;
  }

  count(s: Ship): number {
    let n = 0;
    for (const p of this.all) if (p.ship === s && p.state === 'deck') n++;
    return n;
  }

  get swimmers(): number {
    let n = 0;
    for (const p of this.all) if (p.state === 'swim') n++;
    return n;
  }

  // ---------------------------------------------------------------- simulation

  step(dt: number): void {
    this.screamT -= dt;
    for (const s of this.ctx.fleet.ships) s.fallen = 0;
    for (const p of this.all) if (p.ship && p.state !== 'deck') p.ship.fallen++;
    this.relieve(dt);
    this.jolts();
    for (const p of this.all) {
      p.t += dt;
      p.panic = Math.max(0, p.panic - dt * 0.35);
      p.mix = Math.max(0, p.mix - dt * p.fade);
      if (p.state === 'deck') this.aboard(p, dt);
      else if (p.state === 'down') this.sprawled(p, dt);
      else if (p.state === 'rise') this.rising(p);
      else if (p.state === 'air') this.airborne(p, dt);
      else if (p.state === 'swim') this.swim(p, dt);
      else if (p.state === 'drown') this.sink(p, dt);
      else this.struggle(p, dt);
    }
    this.pile();
    for (let i = this.all.length - 1; i >= 0; i--) {
      const p = this.all[i];
      if (!p.dead) continue;
      this.limber(p);
      this.all.splice(i, 1);
    }
  }

  private scream(at: Vector3): void {
    this.screamT = rng.range(0.5, 1.5);
    this.ctx.events.emit('crewScream', { pos: at.clone() });
  }

  /** A hull that is suddenly somewhere else leaves her crew behind. */
  private jolts(): void {
    for (const s of this.ctx.fleet.ships) {
      const { vel, ang } = s.body;
      let w = this.was.get(s);
      if (!w) this.was.set(s, (w = { v: vel.clone(), w: ang.clone() }));
      A.subVectors(vel, w.v);
      const k = A.length() + B.subVectors(ang, w.w).length() * s.cls.beam * 0.5;
      w.v.copy(vel);
      w.w.copy(ang);
      if (k < 1.1 || s.pieces.length > 1) continue;
      const odds = Math.min(0.9, (k - 0.9) / 4);
      A.clampLength(0, 5);
      const dx = -A.x, dz = -A.z;
      for (const p of this.all) if (p.ship === s && p.state === 'deck' && rng.chance(odds)) this.topple(p, dx * 0.5, 0.6, dz * 0.5, rng.range(0.5, 1.5));
    }
  }

  private aboard(p: Pirate, dt: number): void {
    const s = p.ship!;
    const { ctx } = this;
    if (p.jump >= 0) {
      p.jump -= dt;
      if (p.jump < 0) {
        const side = Math.sign(p.local.x) || rng.sign();
        A.copy(s.right).multiplyScalar(-side * rng.range(5, 9));
        A.y += rng.range(4, 8);
        this.fling(p, D.copy(A), null, 1);
        p.cast = false;
        p.doll!.poise = 0.8;
        if (this.screamT <= 0) this.scream(p.pos);
        return;
      }
    }
    const tilt = s.tilt;
    if (tilt > 0.44 && rng.chance((tilt - 0.38) * 6 * dt)) {
      // The deck is a slope now, and he is on his way down it.
      const g = Math.sign(s.right.y) * -(1 + tilt * 2);
      this.topple(p, s.right.x * g, 0.3, s.right.z * g, rng.range(0.6, 1.2));
      if (this.screamT <= 0) this.scream(p.pos);
      return;
    }
    const piece = s.pieceAt(p.local.z);
    const dx = p.goal.x - p.local.x, dz = p.goal.z - p.local.z;
    const d = Math.hypot(dx, dz);
    const sp = 1.7 + p.panic * 3.6 + (s.held ? 1.6 : 0);
    p.moving = d > 0.25;
    if (p.moving) {
      const k = Math.min(1, (sp * dt) / d);
      A.copy(p.local);
      p.local.x += dx * k;
      p.local.z += dz * k;
      s.plan.clear(p.local, 0.3, s.kegs);
      p.yaw += angleDelta(p.yaw, Math.atan2(dx, dz)) * (1 - Math.exp(-9 * dt));
      p.phase += dt * sp * 4.2;
      // Something is in the way and he is walking on the spot: think again.
      if (Math.hypot(p.local.x - A.x, p.local.z - A.z) < sp * dt * 0.25 && rng.chance(dt * 5)) this.post(p, p.goal);
    } else if (rng.chance(dt * (0.32 + p.panic))) this.post(p, p.goal);
    else if (ctx.awareness.visible && !p.panic) {
      // Look toward the monster.
      piece.local(ctx.kraken.body.pos, A);
      p.yaw += angleDelta(p.yaw, Math.atan2(A.x - p.local.x, A.z - p.local.z)) * (1 - Math.exp(-3 * dt));
    }
    p.local.y = damp(p.local.y, s.plan.floor(p.local.z) + 0.02, 14, dt);
    piece.world(p.local, p.pos);
    if (p.marine) this.shoot(p, s, dt);
  }

  /** Marines: weak, constant harassment that makes loitering beside a warship costly. */
  private shoot(p: Pirate, s: Ship, dt: number): void {
    const { ctx } = this;
    p.reload -= dt;
    if (p.reload > 0 || !s.alive || s.tilt > 0.6) return;
    const k = ctx.kraken.body;
    if (!ctx.awareness.visible || k.depth > 2.6 || ctx.vitals.dead) return;
    const target = ctx.kraken.center(A);
    const d = target.distanceTo(p.pos);
    if (d > 46) return;
    p.reload = rng.range(3.4, 6.2) * ctx.tuning.reload;
    B.copy(p.pos);
    B.y += 1.6;
    C.subVectors(target, B).normalize();
    ctx.fx.musket(B, C, d);
    ctx.events.emit('musket', { pos: B.clone() });
    if (ctx.guard.covers(C)) return;
    if (rng.chance(0.42)) ctx.vitals.damage(1.4 * ctx.tuning.damage, B.clone(), 'musket');
  }

  /** Flat on the deck: sliding, coming round, or on his way over the side. */
  private sprawled(p: Pirate, dt: number): void {
    const s = p.ship!, d = p.doll!;
    p.daze -= dt;
    p.phase += dt * (p.daze > 0 ? 3 : 8);
    d.gait.phase = p.phase;
    d.will = damp(d.will, p.daze > 0 ? 0.04 : 0.35, 4, dt);
    d.poise = 0;
    d.centre(A);
    const piece = s.pieceAt(p.local.z);
    const surf = seaHeight(A.x, A.z);
    d.step(dt, this.ground(s, piece), surf);
    this.track(p);
    d.centre(A);
    piece.local(A, p.local);
    s.plan.at(p.local.z);
    if (A.y < surf - 0.4) {
      this.immerse(p);
      return;
    }
    const { wall, half, f } = s.plan;
    if (s.sunk || Math.abs(p.local.x) > wall + 0.25 || Math.abs(p.local.z) > half + 0.25 || p.local.y > f + 3.2 || p.local.y < f - 1.2) {
      p.ship = null;
      p.state = 'air';
      p.t = p.rest = 0;
      p.cast = true;
      d.will = 1;
      if (this.screamT <= 0) this.scream(p.pos);
      return;
    }
    this.bowl(p, s);
    p.rest = d.slip < 1.3 ? p.rest + dt : 0;
    if (p.jump >= 0) p.jump = Math.max(0, p.jump - dt);
    if (p.daze <= 0 && p.rest > 0.25 && s.tilt < 0.38 && s.thrown < 0) this.rouse(p, s, piece);
  }

  /** Hands and knees first. */
  private rouse(p: Pirate, s: Ship, piece: Piece): void {
    this.pose(p, P1);
    // Which way he ends up facing depends on how he was lying.
    const q = P1.q;
    A.set(2 * (q[0] * q[1] - q[3] * q[2]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]), 2 * (q[1] * q[2] + q[3] * q[0]));
    B.set(2 * (q[0] * q[2] + q[3] * q[1]), 2 * (q[1] * q[2] - q[3] * q[0]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
    Q.copy(piece.body.quat).invert();
    A.applyQuaternion(Q);
    B.applyQuaternion(Q);
    if (Math.abs(A.y) > 0.75) A.copy(B);
    else if (B.y > 0.2) A.negate();
    p.yaw = Math.atan2(A.x, A.z);
    s.plan.clear(p.local, 0.3, s.kegs);
    p.local.y = s.plan.floor(p.local.z) + 0.02;
    this.blend(p, 0.6, piece);
    this.limber(p);
    p.state = 'rise';
    p.t = 0;
    piece.world(p.local, p.pos);
  }

  private rising(p: Pirate): void {
    const s = p.ship!;
    if (s.tilt > 0.55) {
      this.topple(p, 0, 0.3, 0, 0.6);
      return;
    }
    s.pieceAt(p.local.z).world(p.local, p.pos);
    if (p.t < RISE) return;
    p.state = 'deck';
    p.t = 0;
    s.hands++;
    this.post(p, p.goal);
  }

  /** Remember how he looks now, and leave it gradually. */
  private blend(p: Pirate, seconds: number, piece: Piece | null): void {
    const f = (p.from ??= new Pose());
    f.copy(this.pose(p, P1));
    if (piece) {
      Q.copy(piece.body.quat).invert();
      f.carry(Q, piece.local(A.set(0, 0, 0), B));
    } else f.hip.sub(p.pos);
    p.mix = 1;
    p.fade = 1 / seconds;
  }

  /** A fast body takes the legs from under anyone it meets. */
  private bowl(p: Pirate, s: Ship): void {
    const d = p.doll!;
    if (d.slip < 5) return;
    d.centre(A);
    for (const o of this.all) {
      if (o.ship !== s || o.state !== 'deck' || o === p) continue;
      if (Math.abs(o.pos.x - A.x) > 1.1 || Math.abs(o.pos.z - A.z) > 1.1 || Math.abs(o.pos.y + 0.9 - A.y) > 1.3) continue;
      s.body.pointVel(A, B);
      d.velocity(C).sub(B).multiplyScalar(0.6);
      this.topple(o, C.x, 1.5 + Math.max(0, C.y) * 0.5, C.z, rng.range(0.8, 1.8));
      d.push(-C.x * 0.4, 0, -C.z * 0.4);
      return;
    }
  }

  private readonly found: { ship: Ship | null } = { ship: null };

  private airborne(p: Pirate, dt: number): void {
    const d = p.doll!, { ctx } = this;
    p.phase += dt * 15;
    d.gait.phase = p.phase;
    d.gait.lift = 2.2;
    d.centre(A);
    const surf = seaHeight(A.x, A.z);
    const g = this.under(A, this.found), s = this.found.ship;
    d.step(dt, g, surf);
    this.solid(d);
    this.track(p);
    d.centre(A);
    if (A.y < surf - 0.3) {
      this.immerse(p);
      return;
    }
    if (!s || !g) return;
    if (p.thrown && d.knock > 7) {
      p.thrown = false;
      d.will = 0;
      p.daze = 3;
      ctx.fx.blood(d.knockAt, 0.8);
      if (s.alive) s.hit({ pos: d.knockAt.clone(), dir: d.velocity(C).normalize().clone(), amount: 9, impulse: 18, method: 'throw', heavy: false });
      return;
    }
    this.bowl(p, s);
    if (d.touching < 0.1 || p.t < 0.16 || d.poise > 0) return;
    // Landed. Inside the rail he is a passenger; anywhere else he is still falling.
    g.piece.local(A, p.local);
    s.plan.at(p.local.z);
    p.rest = d.slip < 1.6 ? p.rest + dt : 0;
    const inside = Math.abs(p.local.x) < s.plan.wall;
    if (p.rest > 0.45) {
      // Hung over the rail like washing, for a moment.
      p.rest = 0;
      const o = (p.local.x < 0 ? -1 : 1) * (inside ? -1 : 1);
      d.settle(inside ? 1 : -1);
      d.push(-s.right.x * o * 2, 1.6, -s.right.z * o * 2);
      return;
    }
    if (!inside || p.local.y > s.plan.f + 1.3 || p.local.y < s.plan.f - 0.3) return;
    p.state = 'down';
    p.ship = s;
    p.t = p.rest = 0;
    p.cast = false;
    p.jump = s.alive ? -1 : rng.range(0.3, 1.5);
    p.daze = Math.max(p.daze, clamp(0.6 + d.knock * 0.12, 0.6, 2.6) + rng.range(0, 0.7));
  }

  /** Rocks and krakens do not give way. */
  private solid(d: Ragdoll): void {
    const { kraken, world } = this.ctx;
    d.centre(A);
    kraken.center(B);
    if (A.distanceToSquared(B) < 64) d.keepOut(B, 4.6, kraken.body.vel);
    if (A.y < 14) for (const r of world.props.solids) {
      if (Math.abs(r.c.x - A.x) > r.r + 2 || Math.abs(r.c.z - A.z) > r.r + 2 || Math.abs(r.c.y - A.y) > r.r + 2) continue;
      d.keepOut(r.c, r.r, null);
    }
  }

  /** Into the sea, body and all. */
  private immerse(p: Pirate): void {
    const d = p.doll!;
    if (p.t > 0.12 || p.state === 'air') this.ctx.fx.splash(p.pos, clamp(0.25 + p.vel.length() * 0.015, 0.3, 0.8));
    if (p.cast) this.ctx.events.emit('crewOverboard', { pos: p.pos.clone(), count: 1 });
    p.ship = null;
    p.state = 'swim';
    p.t = 0;
    p.jump = -1;
    p.thrown = p.cast = false;
    p.panic = 1;
    d.will = 0.8;
    d.poise = 0.6;
  }

  private swim(p: Pirate, dt: number): void {
    const { ctx } = this;
    p.phase += dt * (5 + p.panic * 7);
    const surf = seaHeight(p.pos.x, p.pos.z);
    if (p.doll) {
      // Plunge, tumble, come up spluttering.
      const d = p.doll;
      d.gait.phase = p.phase;
      d.centre(A);
      d.step(dt, this.under(A, this.found), surf);
      this.solid(d);
      this.track(p);
      if (vrng.chance(dt * 14) && p.pos.y < surf - 1.6) ctx.fx.bubbles(p.pos, 2, 0.8);
      if (p.t < 1.2 || d.slip > 4) return;
      d.velocity(A);
      const q = this.pose(p, P1).q;
      p.yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
      this.blend(p, 0.7, null);
      this.limber(p);
      p.vel.copy(A);
    }
    p.vel.y += ((surf - 1.35 - p.pos.y) * 9 - p.vel.y * 3.2) * dt;
    let best: Ship | null = null, bd = 70;
    for (const s of ctx.fleet.ships) {
      if (!s.alive || s.held || s.hands + s.fallen >= s.cls.crew) continue;
      const d = s.pos.distanceTo(p.pos);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    A.set(0, 0, 0);
    if (best) {
      A.subVectors(best.pos, p.pos);
      A.y = 0;
      A.normalize();
      best.pieces[0].local(p.pos, B);
      const side = Math.abs(B.x) - best.form.beam(best.form.t(B.z));
      if (side < 1.6 && Math.abs(B.z) < best.form.half && p.t > 2.5 && best.tilt < 0.4) {
        // Hauled aboard.
        p.state = 'deck';
        p.ship = best;
        p.t = 0;
        p.local.set(clamp(B.x, -1, 1) * best.form.beam(best.form.t(B.z)) * 0.5, best.plan.floor(B.z), B.z);
        best.plan.clear(p.local, 0.3, best.kegs);
        this.post(p, p.goal);
        best.hands++;
        return;
      }
    }
    const k = ctx.kraken.body.pos;
    B.subVectors(p.pos, k);
    B.y = 0;
    const kd = B.length();
    if (kd < 26) A.multiplyScalar(0.4).addScaledVector(B.normalize(), 1.2);
    const sp = 1.3 + p.panic * 0.9;
    p.vel.x = damp(p.vel.x, A.x * sp, 2, dt);
    p.vel.z = damp(p.vel.z, A.z * sp, 2, dt);
    p.pos.addScaledVector(p.vel, dt);
    if (A.lengthSq() > 0.01) p.yaw += angleDelta(p.yaw, Math.atan2(A.x, A.z)) * (1 - Math.exp(-4 * dt));
    if (vrng.chance(dt * 2.2)) ctx.world.foam.stamp(p.pos.x, p.pos.z, 1.5, 0.32);
    if (kd < 45 && this.screamT <= 0) this.scream(p.pos);
    if (p.t > 48) {
      const d = this.unhand(p);
      p.state = 'drown';
      p.t = 0;
      d.will = d.poise = 0;
      d.buoyancy = 0.7;
    }
  }

  /** Given up. */
  private sink(p: Pirate, dt: number): void {
    const d = p.doll!;
    d.step(dt, null, 1e3);
    this.track(p);
    d.centre(A);
    const floor = this.ctx.world.terrain.height(A.x, A.z);
    if (vrng.chance(dt * 1.5)) this.ctx.fx.bubbles(A, 1, 0.3);
    if (A.y < floor + 0.4 || p.t > 24 || (p.t > 7 && A.distanceTo(this.ctx.kraken.body.pos) > 60)) p.dead = true;
  }

  private struggle(p: Pirate, dt: number): void {
    const d = p.doll!;
    p.phase += dt * 14;
    d.gait.phase = p.phase;
    d.gait.lift = 1.7;
    d.will = 0.8;
    d.step(dt, null, seaHeight(p.pos.x, p.pos.z));
    if (this.screamT <= 0) this.scream(p.pos);
  }

  /** Men in a heap lie on one another, not in one another. */
  private pile(): void {
    const { all } = this;
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      if (p.state !== 'down') continue;
      p.doll!.centre(A);
      for (let j = i + 1; j < all.length; j++) {
        const o = all[j];
        if (o.state !== 'down' || o.ship !== p.ship) continue;
        o.doll!.centre(B).sub(A);
        const d = B.length(), gap = 0.6 - d;
        if (gap <= 0) continue;
        if (d < 1e-3) B.set(0, 1, 0);
        else B.multiplyScalar(1 / d);
        // Upward first: there is always room above.
        B.y += 0.4;
        const k = gap * 0.12;
        p.doll!.shift(-B.x * k, -B.y * k * 0.2, -B.z * k);
        o.doll!.shift(B.x * k, B.y * k, B.z * k);
        p.doll!.centre(A);
      }
    }
  }

  // ---------------------------------------------------------------- drawing

  /** How he looks at this moment, in the world. */
  private pose(p: Pirate, out: Pose): Pose {
    if (p.doll) return p.doll.toPose(out);
    how.phase = p.phase;
    how.crouch = 0;
    how.aiming = how.afloat = false;
    let piece: Piece | null = null;
    if (p.ship) {
      piece = p.ship.pieceAt(p.local.z);
      Q.copy(piece.body.quat).multiply(Q2.setFromAxisAngle(UP, p.yaw));
      const scared = p.panic > 0.5;
      how.stride = p.state === 'deck' && p.moving ? 0.75 : 0;
      how.aiming = p.marine && p.reload < 0.9 && !scared && p.state === 'deck';
      how.lift = how.aiming ? 1.45 : scared && p.state === 'deck' ? 2.5 : 0.12;
      how.flail = scared && p.state === 'deck' ? 0.35 : 0.03;
      if (p.state === 'rise') {
        how.crouch = 0.95 * (1 - easeInOut(saturate((p.t - 0.35) / (RISE - 0.35))));
        how.lift = 0.12 + how.crouch * 0.6;
      }
    } else {
      Q.setFromAxisAngle(UP, p.yaw).multiply(Q2.setFromAxisAngle(XAXIS, 0.22 + Math.sin(p.phase * 0.5) * 0.12));
      how.lift = 2.3;
      how.flail = 0.75;
      how.stride = 0.5;
      how.afloat = true;
    }
    stand(out, p.pos, Q, p.scale, how);
    if (p.mix > 0 && p.from) {
      const f = P2.copy(p.from);
      if (piece) f.carry(piece.body.quat, piece.world(A.set(0, 0, 0), B));
      else f.hip.add(p.pos);
      out.mix(f, smoothstep(0, 1, p.mix));
    }
    return out;
  }

  present(): void {
    const { figures } = this;
    figures.begin();
    for (const p of this.all) figures.put(A.copy(p.pos).setY(p.pos.y + 1), p.scale, p.coat, this.pose(p, P1));
    figures.end();
  }
}
