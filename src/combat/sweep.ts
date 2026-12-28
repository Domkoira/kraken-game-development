/**
 * An arm you steer. Keep the button down after a lash and that arm stays out with its tip on the crosshair. Lean it on
 * a hull and it shoves; whip it across a deck and it clears the deck. There is no attack in here at all: what anything
 * suffers depends only on how fast the arm was going when it got there, and how much the thing weighs.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { blowDamage } from '../core/impact';
import { clamp, closestOnSegment, damp, saturate, UP } from '../core/math';
import { stuffOf } from '../enemies/debris';
import { KRAKEN_MASS } from '../enemies/fleet';
import type { Ship } from '../enemies/ship';
import type { Ribbon } from '../fx/trails';
import { poseSweep } from '../player/poses';
import { NODES, type Tentacle } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import type { Contact } from './contact';

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const G = new Vector3();
const V = new Vector3();
const BOW = new Vector3();
/** Tonnes of arm behind a blow with the outer half of it. */
const HEFT = 9;
/** Seconds before the same thing can be struck again. */
const AGAIN = 0.36;

export class Sweep {
  arm: Tentacle | null = null;
  /** Seconds since this arm was taken over. */
  t = 0;
  /** Where the tip is wanted, and how fast that is moving. */
  private readonly goal = new Vector3();
  private readonly vel = new Vector3();
  private dist = 23;
  /** 0..1: how long it has been leaning on a hull. It puts more and more of itself behind that. */
  private lean = 0;
  private down = 0;
  private clock = 0;
  private ribbon: Ribbon | null = null;
  private readonly met = new Map<unknown, number>();
  /** The blow that is landing: on what, how hard so far, and until when it is still the same one. */
  private readonly blow = { ship: null as Ship | null, k: 0, until: 0 };

  constructor(private readonly ctx: Ctx, private readonly contact: Contact) {}

  get active(): boolean {
    return !!this.arm;
  }

  reset(): void {
    this.end();
    this.met.clear();
    this.blow.ship = null;
    this.down = 0;
  }

  private end(): void {
    if (this.arm?.task === 'sweep') this.arm.setTask('retract');
    this.arm = null;
    this.ribbon = null;
  }

  step(dt: number, held: boolean): void {
    const { ctx } = this;
    this.clock += dt;
    this.down = held ? this.down + dt : 0;
    if (!this.arm) {
      if (this.down < 0.3 || ctx.vitals.dead || ctx.rupture.charging) return;
      const a = ctx.strike.lend();
      if (!a) return;
      a.setTask('sweep');
      this.arm = a;
      this.t = this.lean = 0;
      a.tip(this.goal);
      this.vel.copy(ctx.kraken.body.vel);
      this.dist = this.goal.distanceTo(ctx.kraken.center(A));
      this.ribbon = ctx.trails.take(a, 0xbfeff5, 0.55);
    }
    const a = this.arm;
    if (!held || ctx.vitals.dead || ctx.rupture.charging || a.task !== 'sweep') {
      this.end();
      return;
    }
    this.t += dt;
    const { aim } = ctx.grab;
    // As far out as whatever the crosshair is on, and just into it. Swung hard it flies out straight, right across a deck.
    const flung = 5 * saturate((B.subVectors(this.vel, ctx.kraken.body.vel).length() - 25) / 70);
    this.dist = damp(this.dist, clamp((aim.hit.kind === 'none' ? 23 : aim.hit.dist + 1.5 + this.lean * 6) + flung, 9, 28) * ctx.stats.reach, 7 + flung, dt);
    ctx.kraken.center(G).addScaledVector(aim.dir, this.dist);
    if (flung > 0.4) this.graze(G, saturate(flung / 2.5));
    // Nine tonnes of arm on a very strong spring: it lags, arrives, and overshoots a little.
    const w = 12.5 * Math.sqrt(ctx.stats.haste);
    A.subVectors(G, this.goal).multiplyScalar(w * w).addScaledVector(B.subVectors(ctx.kraken.body.vel, this.vel), 1.35 * w);
    this.vel.addScaledVector(A.clampLength(0, 2600), dt);
    this.goal.addScaledVector(this.vel, dt);
  }

  /** Swung over a deck it comes down and rakes along the planks: that is where the men are. */
  private graze(g: Vector3, k: number): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.solid || s.gap(g) > 12) continue;
      for (const p of s.pieces) {
        p.local(g, C);
        const t = s.form.t(C.z), deck = s.deckAt(C.z), over = C.y - deck;
        if (t < 0.03 || t > 0.97 || Math.abs(C.x) > s.form.beam(t) + 1 || over < -2 || over > 8) continue;
        C.y -= (over - 0.8) * k;
        p.world(C, g);
        return;
      }
    }
  }

  pose(): void {
    if (!this.arm) return;
    BOW.subVectors(this.ctx.kraken.body.vel, this.vel).multiplyScalar(0.05).clampLength(0, 7);
    poseSweep(this.arm, this.ctx.kraken.body, this.goal, BOW);
  }

  private fresh(what: unknown): boolean {
    if ((this.met.get(what) ?? -1) > this.clock) return false;
    this.met.set(what, this.clock + AGAIN);
    if (this.met.size > 60) for (const [k, t] of this.met) if (t < this.clock) this.met.delete(k);
    return true;
  }

  /** After the arm simulation: everything it brushed against in this step. */
  collide(dt: number): void {
    const a = this.arm, { ctx, contact } = this;
    if (!a) return;
    const { crew, debris, harpoons, mosas, powder, shots, fx, stats, fleet } = ctx, { aim } = ctx.grab;
    for (let i = NODES - 1; i >= 8; i--) {
      const j = i * 3;
      A.set(a.o[j], a.o[j + 1], a.o[j + 2]);
      B.set(a.p[j], a.p[j + 1], a.p[j + 2]);
      V.subVectors(B, A).multiplyScalar(1 / dt);
      const v = V.length();
      if (i === NODES - 1 && v > 22) {
        a.node(15, C);
        this.ribbon?.push(C, B, dt);
        if (B.y < seaHeight(B.x, B.z)) fx.bubbles(B, 1, 0.7);
      }
      this.brush(i, dt);
      if (v < 13) continue;
      const dir = D.copy(V).multiplyScalar(1 / v);
      crew.sweep(A, B, 1.8, (p) => {
        if (!this.fresh(p)) return;
        crew.eject(p, C.copy(dir).multiplyScalar(clamp(v * 0.28, 7, 24)).addScaledVector(UP, clamp(v * 0.14, 4, 12)), A.clone().addScaledVector(dir, -1));
        ctx.events.emit('crewFlung', { pos: p.pos.clone(), count: 1 });
      });
      if (v < 24) continue;
      if (i & 1) harpoons.slash(A, B);
      if (i > 11) shots.swat(A, B, 1.9);
      powder.sweep(A, B, 1.4, (k) => {
        if (!this.fresh(k)) return;
        powder.light(k, 0.05);
        ctx.awareness.reveal(4);
      });
      for (const s of fleet.ships) {
        if (!s.solid || s.gap(B) > 26) continue;
        const m = s.mastTouch(A, B, a.radius[i] + 0.5);
        if (!m || !this.fresh(m)) continue;
        const down = s.hitMast(m, 27 * stats.strike * Math.min(1.3, v / 190), dir.clone(), B.clone());
        this.feel(B, dir, down ? 0.9 : 0.4);
        ctx.events.emit('strikeHit', { pos: B.clone(), heavy: down, kind: 'mast', damage: 0, ambush: false });
      }
      const beast = mosas.sweep(A, B, a.radius[i] + 0.4);
      if (beast && this.fresh(beast)) {
        const k = clamp(Math.pow(v / 190, 1.1), 0.12, 1.3), at = B.clone();
        mosas.hurt(beast, 22 * stats.strike * k, at, dir.clone(), 'strike', 25 * k);
        this.feel(at, dir, k);
        ctx.events.emit('strikeHit', { pos: at, heavy: false, kind: 'mosasaur', damage: 22 * k, ambush: false });
        ctx.vitals.gain(1.8 * k);
      }
    }
    // The surest contact with a hull this step, as the arm's own solver felt it.
    const h = contact.hit;
    this.lean = clamp(this.lean + (h.ship && h.arm === a ? dt * 1.6 : -dt * 3), 0, 1);
    if (h.ship && h.piece && h.arm === a) {
      // It wants to be further on and she is in the way. At first only the tip strains at her; leaned on for longer the
      // whole arm is behind it, and she is shoved the way you look. Her weight and the sea decide what comes of that.
      a.tip(A);
      C.subVectors(this.goal, A);
      const strain = C.length();
      C.multiplyScalar(Math.min(1, Math.max(0, strain - 0.8) / 5) / Math.max(strain, 1e-3));
      if (C.lengthSq() < this.lean * this.lean) C.lerp(aim.dir, this.lean);
      const { body } = h.piece, pace = body.pointVel(h.at, A).dot(aim.dir);
      const force = Math.min(stats.gripForce * 0.62, body.mass * 11) * clamp(1.15 - pace / 9, 0, 1);
      body.addForceAt(C.multiplyScalar(force), h.at);
      ctx.kraken.body.vel.addScaledVector(C, (-0.35 / KRAKEN_MASS) * dt);
      // Pressed against her the solver still moves it a little every step; only a moving arm can strike.
      const vn = Math.min(h.step / dt, this.vel.length() * 1.4) + h.piece.body.pointVel(h.at, C).dot(h.n);
      if (vn > 16) this.slap(vn);
    }
    for (const d of debris.items) if (!d.held && !d.dead) this.shove(d, dt);
  }

  /** Slow or fast, an arm leans on what it touches. Nothing to do yet but stir the silt. */
  private brush(i: number, _dt: number): void {
    if (i !== NODES - 1 || !this.arm) return;
    const f = this.ctx.world.terrain.height(B.x, B.z);
    if (B.y < f + 1.6 && V.lengthSq() > 90 && this.fresh('silt')) this.ctx.fx.silt(C.set(B.x, f + 0.4, B.z), 1.1);
  }

  private slap(vn: number): void {
    const { ctx, contact, blow } = this, { ship, at, n } = contact.hit;
    if (!ship) return;
    const hard = clamp(Math.pow(vn / 80, 1.2), 0.14, 1.75);
    // The inner coils touch first and softest. It is the hardest moment of a swing that counts, not the first.
    const same = blow.ship === ship && this.clock < blow.until, k = same ? hard - blow.k : hard;
    if (same && k < 0.18) return;
    blow.ship = ship;
    blow.k = hard;
    if (!same) blow.until = this.clock + AGAIN;
    const pos = at.clone(), dir = n.clone().negate();
    const dealt = ship.hit({ pos, dir, amount: 27 * ctx.stats.strike * k, impulse: 125 * clamp(Math.sqrt(ship.cls.mass / 60), 1, 3.4) * k, method: 'strike', heavy: hard > 0.9 });
    ctx.fx.woodBurst(pos, n.clone(), 0.5 + k * 0.7);
    this.feel(pos, dir, k);
    ctx.awareness.reveal(4);
    ctx.events.emit('strikeHit', { pos, heavy: hard > 0.9, kind: 'ship', damage: dealt, ambush: false });
    if (dealt > 0) ctx.vitals.gain(1.8 * k);
  }

  /** Flotsam goes the way the arm does, as fast as its weight lets it. */
  private shove(d: import('../enemies/debris').Loose, dt: number): void {
    const a = this.arm!;
    if (d.pos.distanceToSquared(this.goal) > 900) return;
    for (let i = NODES - 1; i >= 8; i--) {
      const j = i * 3;
      A.set(a.o[j], a.o[j + 1], a.o[j + 2]);
      B.set(a.p[j], a.p[j + 1], a.p[j + 2]);
      closestOnSegment(d.pos, A, B, C);
      const reach = d.radius + a.radius[i] + d.half * 0.35, gap = C.distanceTo(d.pos);
      if (gap > reach) continue;
      V.subVectors(B, A).multiplyScalar(1 / dt);
      D.subVectors(d.pos, C);
      if (D.lengthSq() < 0.01) D.copy(V);
      D.normalize();
      const vn = V.clone().sub(d.vel).dot(D);
      d.pos.addScaledVector(D, Math.min(0.5, reach - gap));
      if (vn <= 0) return;
      d.asleep = false;
      d.vel.addScaledVector(D, Math.min(60, vn) * (HEFT / (HEFT + d.mass)));
      if (vn < 14) return;
      d.thrown = 0;
      if (!this.fresh(d)) return;
      const power = saturate(blowDamage(d.mass, vn) / 60);
      this.feel(d.pos, D, 0.25 + power * 0.5);
      this.ctx.events.emit('knock', { pos: d.pos.clone(), stuff: stuffOf(d), power: 0.3 + 0.5 * power });
      return;
    }
  }

  private feel(at: Vector3, dir: Vector3, k: number): void {
    const { ctx } = this;
    if (this.arm) this.arm.flash = Math.max(this.arm.flash, 0.8 * Math.min(1, k));
    ctx.fx.shake(0.17 * k, at);
    ctx.rig.punch(dir, 0.4 * k);
    if (k > 0.45) ctx.hitstop(0.035 * k);
  }
}
