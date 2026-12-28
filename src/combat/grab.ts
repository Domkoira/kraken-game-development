/**
 * Eight arms and everything they can take hold of. Several things may be held at once, each by its own arms and
 * each at its own weight; whatever is held follows your gaze. The buttons mean what a hand means: take, let go,
 * throw, squeeze. What comes of it depends on what is in the arms and what it is brought against.
 */
import { Vector3 } from 'three';
import { NEUTRAL_PITCH } from '../camera/cameraRig';
import type { Ctx } from '../core/context';
import { clamp, damp, rng, saturate, UP } from '../core/math';
import type { Launcher } from '../enemies/harpoons';
import { SPINE } from '../enemies/mosaModel';
import type { Mosa } from '../enemies/mosasaur';
import type { Mast, Ship } from '../enemies/ship';
import type { Shot } from '../enemies/shots';
import { outwardOf, poseCurve, rootOf } from '../player/poses';
import type { Tentacle } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import { Aim, type AimHit } from './aim';
import type { Catch, Hand, Hold } from './hold';
import { BeastHold } from './holdBeast';
import { MastHold, ShipHold } from './holdShip';
import { SmallHold } from './holdSmall';

export type { Catch } from './hold';

const REACH = 32;
/** A shot this close, in seconds, can be snatched; closer than the second and it is already on you. */
export const SNATCH = 0.5;
const LATE = 0.05;
/** Shots passing wider than this are nobody's to catch. */
const WIDE = 11;
/** Seconds in which two held things are driven together. */
const SLAM = 0.68;
/** Seconds an arm is spent on a grab at nothing. */
const LASH = 0.42;
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const T = new Vector3();
const pts = Array.from({ length: 4 }, () => new Vector3());

/** How something moves once it has left the arm. */
export interface Flight {
  /** Pull downward in air and in water; what floats is pulled up. */
  air: number;
  sea: number;
  /** What water takes from it: a share of its speed each second, and the distance in which it would lose most of the rest. */
  drag: number;
  glide: number;
}

/** Iron on its way to you. */
export interface Incoming {
  ref: Shot | Launcher;
  kind: 'shot' | 'rope';
  readonly pos: Vector3;
  /** Seconds until it passes. */
  t: number;
  /** Reach for it now and there is a chance. */
  ready: boolean;
}

const massOf = (h: Hold): number => ('mass' in h ? (h.mass as number) : 0);
const isBig = (h: Hold): boolean => h.what.kind === 'ship' || h.what.kind === 'mosa';
const isSolid = (h: Hold): boolean => isBig(h) || (h.what.kind === 'debris' && h.what.ref.mass > 1.2);

export class Grab {
  readonly aim: Aim;
  /** What a press of the button would take right now. */
  candidate: Catch | null = null;
  /** Everything in the arms or about to be, oldest first. */
  readonly all: Hold[] = [];
  /** The nearest shot that could be caught. */
  incoming: Incoming | null = null;
  /** The gaze, as held things follow it. */
  readonly reins = {
    carry: new Vector3(0, 0, 1),
    /** The same with the pitch exaggerated: a glance up is enough to raise a hull clear of the sea. */
    haul: new Vector3(0, 0, 1),
    /** How fast it is turning, radians per second. */
    turn: 0,
  };
  /** Seconds before another ship may be seized. */
  rest = 0;
  private readonly next: Incoming = { ref: null as unknown as Shot, kind: 'shot', pos: new Vector3(), t: 0, ready: false };
  private readonly refs = new Set<unknown>();
  private readonly round: Hold[] = [];
  /** What the bracket was on last. */
  private last: Catch | null = null;
  /** Seconds the crosshair has rested on a captain. */
  private stare = 0;
  /** What the crosshair covers, looking past whatever is in the arms. */
  private sight: AimHit;
  private lash: Tentacle | null = null;
  private lashT = 0;
  /** A press that found every arm busy, remembered for a moment. */
  private wanted = 0;
  private readonly nowhere = new Vector3();

  constructor(private readonly ctx: Ctx) {
    this.aim = new Aim(ctx);
    this.sight = this.aim.hit;
  }

  // ---------------------------------------------------------------- what is in hand

  /** The newest catch: the one the buttons act on. */
  get main(): Hold | null {
    return this.all.length ? this.all[this.all.length - 1] : null;
  }
  get phase(): 'none' | 'reach' | 'hold' | 'feed' | 'lash' {
    const m = this.main;
    if (!m) return this.lash ? 'lash' : 'none';
    return m.phase === 'heave' ? 'hold' : m.phase;
  }
  get what(): Catch | null {
    return this.main?.what ?? null;
  }
  get grip(): number {
    return this.main?.grip ?? 1;
  }
  get at(): Vector3 {
    return this.main?.at ?? this.nowhere;
  }
  get holding(): boolean {
    return this.all.some((h) => h.held);
  }
  get holdingShip(): boolean {
    return this.all.some((h) => h.held && h.what.kind === 'ship');
  }
  get busy(): boolean {
    return this.all.length > 0 || !!this.lash;
  }
  /** Can anything in hand be thrown bodily? */
  get canHurl(): boolean {
    return this.all.some((h) => h.held && h.throwable);
  }
  /** Any beast in the arms, living or dead. */
  get beast(): Mosa | null {
    for (const h of this.all) if (h.held && h.what.kind === 'mosa') return h.what.ref;
    return null;
  }
  /** Movement multiplier from the load. */
  get slow(): number {
    let k = 1;
    for (const h of this.all) k *= h.slow;
    return Math.max(0.42, k);
  }
  /** Camera pull-back so that what is held stays in frame. */
  get pull(): number {
    let p = 0;
    for (const h of this.all) p = Math.max(p, h.pull);
    return p;
  }
  /** Strength of the arms: 1 to begin with, 2.6 with every sucker grown. */
  get might(): number {
    return Math.sqrt(this.ctx.stats.gripForce / 950);
  }
  /** Is this in the arms, or about to be? */
  has(ref: unknown): boolean {
    return this.all.some((h) => h.what.ref === ref);
  }
  /** More than one thing in the arms that needs room. */
  get crowded(): boolean {
    let n = 0;
    for (const h of this.all) if (isBig(h)) n++;
    return n > 1;
  }

  // ---------------------------------------------------------------- targeting

  /** Per frame: decide what the button would take. */
  scan(dt: number): void {
    const { ctx } = this;
    this.aim.update(dt);
    this.watch();
    this.candidate = null;
    this.sight = this.all.length ? this.aim.past(this.inArms()) : this.aim.hit;
    if (ctx.vitals.dead || this.lash || this.all.some((h) => h.phase !== 'hold')) return;
    // With something already in the arms, only what the crosshair is squarely on is worth another.
    this.candidate = this.look(ctx.kraken.center(C), this.all.length > 0, dt);
  }

  private look(body: Vector3, strict: boolean, dt: number): Catch | null {
    const { ctx } = this;
    const o = ctx.rig.camera.position, d = ctx.rig.dir, h = this.sight;
    let best: Catch | null = null, bs = 1e9;
    const offer = (c: Catch, s: number): void => {
      // A little loyalty stops the bracket flickering between neighbours.
      if (this.last && this.last.kind === c.kind && this.last.ref === c.ref) s -= 1.4;
      if (s < bs) {
        bs = s;
        best = c;
      }
    };
    /** How far off the crosshair a point is, as a tangent. */
    const off = (p: Vector3): number => {
      const along = B.subVectors(p, o).dot(d);
      return along < 1 ? 9 : B.addScaledVector(d, -along).length() / along;
    };
    const mine = (s: Ship | null): boolean => !!s && this.has(s);

    for (const m of ctx.mosas.list) {
      if (m.gone || this.has(m)) continue;
      m.node(4, A);
      if (!m.alive) {
        const q = off(A);
        if (A.distanceTo(body) < REACH && q < (strict ? 0.07 : 0.3)) offer({ kind: 'mosa', ref: m }, -6 + q * 20);
      } else if (m.state === 'stunned') {
        const q = off(A);
        if (A.distanceTo(body) < REACH + 5 && q < (strict ? 0.12 : 0.4)) offer({ kind: 'mosa', ref: m }, -12 + q * 20);
      } else {
        let q = 1;
        for (let i = 0; i < SPINE - 2; i += 2) if (m.node(i, A).distanceTo(body) < REACH) q = Math.min(q, off(A));
        if (q < (strict ? 0.06 : 0.16)) offer({ kind: 'mosa', ref: m }, 2 + q * 40);
      }
    }

    const p = ctx.crew.pick(o, d, REACH, body);
    if (p && !mine(p.p.ship)) {
      const deck = !!p.p.ship;
      // Swimming in front of a ship, he is meant if one looks straight at him.
      const sure = !deck && off(A.copy(p.p.pos).setY(p.p.pos.y + p.p.scale)) < 0.03 && (!h.ship || A.distanceTo(body) < h.dist + 2);
      if (deck ? p.score < (strict ? 7 : 8.2) : !strict || p.score < 6) offer({ kind: 'crew', ref: p.p }, p.score + (deck ? 1 : sure ? -2 : 0));
    }
    // Her captain is worth more than she is, to whoever keeps his eyes on him.
    const m = h.man;
    const eyed = !!m && !m.dead && !mine(m.ship) && A.copy(m.pos).setY(m.pos.y + m.scale).distanceTo(body) < REACH && off(A) < 0.026;
    this.stare = eyed ? this.stare + dt : 0;
    if (m && this.stare > 0.22) offer({ kind: 'crew', ref: m }, 4.4);
    const k = ctx.powder.pick(o, d, REACH, body);
    if (k && !ctx.fleet.ships.some((s) => mine(s) && s.kegs.includes(k.keg))) offer({ kind: 'powder', ref: k.keg }, k.score);

    for (const it of ctx.debris.items) {
      if (it.dead || it.held || it.scale < 0.5 || it.age > it.life - 2) continue;
      const q = it.pos.distanceTo(body);
      if (q > REACH + it.radius) continue;
      const along = B.subVectors(it.pos, o).dot(d);
      if (along < 2) continue;
      const wide = Math.max(0, B.addScaledVector(d, -along).length() - it.half * 0.7 - it.radius * 0.5) / along;
      if (wide < (strict ? 0.035 : 0.16)) offer({ kind: 'debris', ref: it }, wide * 60 + q * 0.12 + (it.fuse >= 0 ? -5 : it.kind === 'keg' ? 0 : 1.5));
    }

    if (h.kind === 'mast' && h.ship && h.mast && !mine(h.ship) && h.dist < REACH + 4 && !this.has(h.mast)) offer({ kind: 'mast', ref: h.mast, ship: h.ship }, 4.5);
    if (this.rest <= 0) {
      if (h.ship && h.ship.solid && h.dist < REACH + 4 && !(strict && h.soft)) {
        if (h.ship.righting <= 0 && !this.has(h.ship)) offer({ kind: 'ship', ref: h.ship }, h.ship.alive ? 6 : 9);
      } else if (!strict) {
        const s = ctx.fleet.nearest(body, 24);
        const q = s && s.righting <= 0 ? off(s.pos) : 1;
        if (s && q < 0.42) offer({ kind: 'ship', ref: s }, 7 + q * 14);
      }
    }
    this.last = best;
    return best;
  }

  /** The shot that will reach you first, of those coming from somewhere you are looking. */
  private watch(): void {
    const { shots, harpoons, kraken, rig, vitals } = this.ctx;
    this.incoming = null;
    if (vitals.dead) return;
    const n = this.next, body = kraken.center(C);
    let best = 1.15;
    const weigh = (ref: Shot | Launcher, kind: 'shot' | 'rope', pos: Vector3, t: number): void => {
      if (t < 0 || t > best || A.subVectors(pos, body).normalize().dot(rig.dir) < -0.2) return;
      best = t;
      n.ref = ref;
      n.kind = kind;
      n.pos.copy(pos);
      this.incoming = n;
    };
    for (const s of shots.live) if (!this.has(s)) weigh(s, 'shot', s.pos, shots.approach(s, WIDE));
    for (const h of harpoons.all) if (!this.has(h)) weigh(h, 'rope', h.head, harpoons.approach(h, WIDE));
    n.t = best;
    n.ready = best > LATE && best <= SNATCH;
  }

  // ---------------------------------------------------------------- verbs

  /** Right mouse button: take, or let go. */
  press(): void {
    const { ctx } = this;
    if (ctx.vitals.dead || ctx.rupture.charging || this.lash) return;
    if (this.incoming?.ready && this.snatch(this.incoming)) return;
    const m = this.main;
    if (m && m.phase !== 'hold') return;
    if (this.candidate) {
      if (!this.seize(this.candidate)) this.wanted = 0.25;
      return;
    }
    if (m) this.letGo(m);
    else this.whiff(this.aim.dir);
  }

  /** An arm closes on nothing. */
  private whiff(toward: Vector3): void {
    const [a] = this.pick(1, toward);
    if (!a) return;
    this.lash = a;
    this.lashT = 0;
    a.setTask('reach');
    this.ctx.events.emit('grabWhiff', { pos: this.ctx.kraken.body.pos });
  }

  /** Reach into the path of a shot. */
  private snatch(n: Incoming): boolean {
    const { ctx } = this;
    const c: Catch = n.kind === 'shot' ? { kind: 'shot', ref: n.ref as Shot } : { kind: 'rope', ref: n.ref as Launcher };
    let arm: Tentacle | null = null, bd = 1e9;
    for (const a of ctx.kraken.arms) {
      if ((!a.free && a.task !== 'guard') || a.sore > 0) continue;
      const d = a.tip(A).distanceTo(n.pos) + (this.all.length && (a.index === 0 || a.index === 7) ? 4 : 0);
      if (d < bd) {
        bd = d;
        arm = a;
      }
    }
    if (!arm) return false;
    ctx.guard.suspend(0.4);
    this.add(new SmallHold(ctx, this, c), [arm]);
    return true;
  }

  private make(c: Catch): Hold {
    const { ctx } = this, h = this.sight;
    switch (c.kind) {
      case 'ship': return new ShipHold(ctx, this, c.ref, h.ship === c.ref ? h.point : null);
      case 'mast': return new MastHold(ctx, this, c.ref, c.ship, h.mast === c.ref ? h.point : null);
      case 'mosa': return new BeastHold(ctx, this, c.ref, h.mosa === c.ref ? h.point : null);
      default: return new SmallHold(ctx, this, c);
    }
  }

  private seize(c: Catch): boolean {
    const { ctx } = this;
    const h = this.make(c);
    const arms = this.pick(h.first, new Vector3().subVectors(h.at, ctx.kraken.body.pos));
    if (!arms.length) return false;
    h.least = Math.min(h.least, arms.length);
    if (!this.all.length) this.reins.carry.copy(ctx.rig.dir);
    this.add(h, arms);
    this.candidate = null;
    return true;
  }

  private add(h: Hold, arms: readonly Tentacle[]): void {
    this.send(h, arms);
    this.all.push(h);
    this.lanes();
    this.ctx.events.emit('grabReach', { pos: this.ctx.kraken.body.pos });
  }

  private send(h: Hold, arms: readonly Tentacle[]): void {
    for (const arm of arms) {
      arm.setTask('reach');
      const hand: Hand = { arm, on: false, t: 0, from: arm.tip(new Vector3()), spot: 0, tip: new Vector3() };
      h.assign(hand);
      h.hands.push(hand);
    }
  }

  /** Choose arms on the target's side, sparing the two striking arms when possible. */
  private pick(n: number, toward: Vector3, spare = false): Tentacle[] {
    const { kraken } = this.ctx, f = kraken.body;
    const front = (a: Tentacle): boolean => a.index === 0 || a.index === 7;
    const l = toward.length() || 1;
    return kraken.arms
      .filter((a) => a.free && a.sore <= 0 && !(spare && front(a)))
      .map((a) => ({ a, s: outwardOf(a, f, D).dot(toward) / l - (front(a) ? 0.9 : 0) }))
      .sort((p, q) => q.s - p.s)
      .slice(0, n)
      .map((x) => x.a);
  }

  /** Several small things ride side by side; next to something big they ride outside it. */
  private lanes(): void {
    const small = this.all.filter((h) => !isBig(h)), big = small.length < this.all.length;
    const side = (h: Hold): number => h.hands[0]?.arm.side ?? 0;
    // Two big things are kept apart, one to each side, until you decide otherwise.
    const { kraken, rig } = this.ctx;
    const over = (h: Hold): number => A.subVectors(h.at, kraken.body.pos).dot(rig.right);
    const bulk = this.all.filter(isBig).sort((a, b) => over(a) - over(b));
    bulk.forEach((h, i) => (h.lane = bulk.length < 2 ? 0 : (i / (bulk.length - 1)) * 2 - 1));
    if (small.length === 1) small[0].lane = big ? (side(small[0]) >= 0 ? 1.7 : -1.7) : 0;
    else {
      small.sort((a, b) => a.slot + side(a) * 0.5 - b.slot - side(b) * 0.5);
      small.forEach((h, i) => (h.lane = ((i / (small.length - 1)) * 2 - 1) * (big ? 1.8 : 1.15)));
    }
  }

  /** Left mouse button while holding. Returns true if something was thrown. */
  throwHeld(): boolean {
    for (let i = this.all.length - 1; i >= 0; i--) {
      const h = this.all[i];
      if (h.phase === 'heave') return true;
      if (h.phase !== 'hold' || !h.throwable) continue;
      h.begin('heave');
      h.mark = null;
      for (const x of h.hands) x.arm.mode = 'swinging';
      this.ctx.events.emit('heave', { pos: h.at.clone(), mass: massOf(h) });
      return true;
    }
    return false;
  }

  /** The mast of the ship in your arms that you are looking at. Her hull is no hiding place: arms go round it. */
  ownMast(at?: Vector3): Mast | null {
    const s = this.main?.what;
    if (s?.kind !== 'ship') return null;
    const { rig, kraken } = this.ctx, o = rig.camera.position;
    // Only a deliberate look at the mast will do; otherwise it is the hull you mean.
    let best: Mast | null = null, bd = this.anvil(this.main) ? 0.012 : 0.026;
    for (const m of s.ref.masts) {
      if (m.state !== 'up' || this.has(m)) continue;
      const p = s.ref.pieceAt(m.parts.z);
      for (let k = 0.32; k < 0.95; k += 0.1) {
        p.world(A.set(0, m.parts.base + m.parts.h * k, m.parts.z), A);
        const along = B.subVectors(A, o).dot(rig.dir);
        const off = along < 4 ? 9 : (B.addScaledVector(rig.dir, -along).length() - 1.2) / along;
        if (off >= bd || A.distanceTo(kraken.body.pos) > REACH + 6) continue;
        bd = off;
        best = m;
        at?.copy(A);
      }
    }
    return best;
  }

  /** E: whatever is most brutal for the thing in hand. */
  interact(): boolean {
    const m = this.main;
    if (!m || m.phase !== 'hold') return false;
    const mast = this.ownMast(T);
    if (mast && m.what.kind === 'ship') {
      // Her own mast, while the rest of the arms hold her still.
      const h = new MastHold(this.ctx, this, mast, m.what.ref, T);
      h.eager = true;
      const arms = this.pick(1, new Vector3().subVectors(h.at, this.ctx.kraken.body.pos));
      if (arms.length) {
        this.add(h, arms);
        return true;
      }
    }
    const other = this.anvil(m);
    if (other) {
      // Both arms' loads are brought together. The lighter does most of the travelling.
      m.mark = other;
      m.markT = SLAM;
      if (isBig(m) && isBig(other)) {
        other.mark = m;
        other.markT = SLAM;
      }
      for (const h of [m, other]) if (h.mark) for (const x of h.hands) x.arm.mode = 'swinging';
      this.ctx.events.emit('heave', { pos: m.at.clone(), mass: massOf(m) });
      return true;
    }
    return m.savage();
  }

  /** With two things in the arms, one of them big: the one to drive the newest into. */
  anvil(m: Hold | null): Hold | null {
    if (!m || m.mark || !isSolid(m)) return null;
    for (const o of this.all) if (o !== m && o.phase === 'hold' && isSolid(o) && (isBig(o) || isBig(m))) return o;
    return null;
  }

  /** Open the arms round one thing. */
  private letGo(h: Hold): void {
    if (h.held) {
      h.drop();
      this.ctx.events.emit('grabRelease', { pos: h.at.clone(), thrown: false, kind: h.tag, mass: 0 });
    } else h.loose();
    this.finish(h);
  }

  /** Open all of them, at once. */
  release(_thrown = false): void {
    for (const h of [...this.all]) this.letGo(h);
    this.endLash();
  }

  private endLash(): void {
    if (this.lash?.task === 'reach') this.lash.setTask('retract');
    this.lash = null;
  }

  /** One catch is done with: its arms go home. */
  finish(h: Hold): void {
    const i = this.all.indexOf(h);
    if (i < 0) return;
    this.all.splice(i, 1);
    for (const o of this.all) if (o.mark === h) o.mark = null;
    for (const x of h.hands) {
      h.parted(x);
      if (x.arm.task === 'reach' || x.arm.task === 'hold' || x.arm.task === 'feed') x.arm.setTask('retract');
    }
    h.hands.length = 0;
    this.lanes();
  }

  /** The same arms, now round something else. */
  swap(old: Hold, h: Hold): void {
    const i = this.all.indexOf(old);
    if (i < 0) return;
    this.all[i] = h;
    old.hands.length = 0;
    this.lanes();
    h.slot = h.lane;
  }

  // ---------------------------------------------------------------- where things go

  /** The place a held thing hangs: `dist` metres out along the gaze and `slot` places of `step` metres to the right. */
  point(out: Vector3, dist: number, slot: number, step = 2.8): Vector3 {
    const { kraken, rig } = this.ctx;
    return kraken.center(out).addScaledVector(this.reins.carry, dist).addScaledVector(UP, 2.2).addScaledVector(rig.right, slot * step);
  }

  /** Everything the crosshair should look past. */
  inArms(): ReadonlySet<unknown> {
    this.refs.clear();
    for (const h of this.all) this.refs.add(h.what.ref);
    return this.refs;
  }

  /**
   * Direction in which something must leave `from` to meet what the crosshair covers, looking past whatever is in
   * the arms. An animal that has thrown things all its life knows how they fly, through water and through air: the
   * throw is tried out ahead of time, and corrected until it lands.
   */
  throwLine(from: Vector3, speed: number, f: Flight, out: Vector3): Vector3 {
    const h = this.aim.past(this.inArms()), { body } = this.ctx.kraken;
    T.copy(h.point);
    if (h.kind === 'ship' && h.ship) {
      // Into her side, not at the line of the rail.
      const s = h.ship, p = s.pieceNear(T);
      p.local(T, B);
      B.y = Math.min(B.y, s.form.deck(s.form.t(B.z)) * 0.5);
      B.x *= 0.6;
      p.world(B, T);
    }
    if (h.ship) A.copy(h.ship.vel);
    else if (h.mosa) A.copy(h.mosa.dir).multiplyScalar(h.mosa.speed);
    else A.set(0, 0, 0);
    let time = T.distanceTo(from) / speed, up = 0;
    const surf0 = seaHeight(from.x, from.z), surf1 = seaHeight(T.x, T.z);
    for (let n = 0; n < 5; n++) {
      D.copy(T).addScaledVector(A, Math.min(2.5, time));
      const far = Math.hypot(D.x - from.x, D.z - from.z);
      out.subVectors(D, from);
      if (far < 4) return out.normalize();
      out.y += up;
      out.normalize();
      // One rehearsal: how high is it when it gets there?
      B.copy(from);
      C.copy(out).multiplyScalar(speed).addScaledVector(body.vel, 0.4);
      const dt = 1 / 60;
      let went = 0, t = 0;
      while (went < far && t < 2.6) {
        if (B.y < surf0 + (surf1 - surf0) * (went / far)) {
          C.multiplyScalar(Math.exp(-f.drag * dt) / (1 + (C.length() / f.glide) * dt));
          C.y -= f.sea * dt;
        } else C.y -= f.air * dt;
        B.addScaledVector(C, dt);
        went = Math.hypot(B.x - from.x, B.z - from.z);
        t += dt;
      }
      time = t;
      up = clamp(up + D.y - B.y + Math.max(0, far - went) * 0.35, -far, far);
    }
    return out;
  }

  /** The ship something heavy would be thrown at: under the crosshair, or roughly ahead. */
  quarry(): Ship | null {
    const held = this.inArms(), h = this.aim.past(held);
    if (h.ship) return h.ship;
    const { fleet, kraken, rig } = this.ctx;
    let best: Ship | null = null, bd = 0.8;
    for (const o of fleet.ships) {
      if (held.has(o) || !o.alive) continue;
      A.subVectors(o.pos, kraken.body.pos);
      const d = Math.hypot(A.x, A.z);
      if (d > 92) continue;
      const f = (A.x * rig.flat.x + A.z * rig.flat.z) / d;
      if (f > bd) {
        bd = f;
        best = o;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- simulation

  step(dt: number): void {
    const { ctx, reins } = this;
    this.rest -= dt;
    this.wanted -= dt;
    if (this.lash && (this.lashT += dt) > LASH) this.endLash();
    const k = 1 - Math.exp(-6.5 * dt);
    A.copy(reins.carry);
    reins.carry.lerp(ctx.rig.dir, k).normalize();
    reins.turn = damp(reins.turn, A.angleTo(reins.carry) / dt, 12, dt);
    const p = clamp((ctx.rig.pitch - NEUTRAL_PITCH) * 1.4 - 0.08, -1.35, 1.25);
    A.copy(ctx.rig.flat).multiplyScalar(Math.cos(p)).setY(Math.sin(p));
    reins.haul.lerp(A, k).normalize();
    if (this.wanted > 0 && this.candidate && this.seize(this.candidate)) this.wanted = 0;
    if (!this.all.length) return;
    this.round.length = 0;
    this.round.push(...this.all);
    for (const h of this.round) if (this.all.includes(h)) this.run(h, dt);
  }

  private run(h: Hold, dt: number): void {
    const { ctx } = this;
    h.t += dt;
    h.squeeze = Math.max(0, h.squeeze - dt * 3.4);
    h.slot += (h.lane - h.slot) * (1 - Math.exp(-4.5 * dt));
    if (h.mark && (h.markT -= dt) <= 0) h.mark = null;
    for (const x of h.hands) x.t += dt;
    // Let go of anything that no longer exists.
    if (!h.valid()) {
      h.loose();
      this.finish(h);
      return;
    }
    h.locate();
    if (h.phase === 'reach') {
      this.latch(h);
      return;
    }
    this.recruit(h, dt);
    if (!h.on) {
      this.letGo(h);
      return;
    }
    if (h.phase === 'hold') h.carry(dt);
    else if (h.phase === 'heave') h.heave(dt);
    else h.feed(dt);
    if (!this.all.includes(h)) return;
    if (h.over) {
      h.loose();
      this.finish(h);
    } else if (h.grip <= 0) {
      ctx.events.emit('gripLost', { pos: h.at.clone() });
      h.slip();
      this.finish(h);
    }
  }

  private latch(h: Hold): void {
    const { ctx } = this;
    for (const x of h.hands) if (!x.on && h.reaches(x)) x.on = true;
    if (h.on >= h.least) {
      if (h.take()) {
        h.begin('hold');
        for (const x of h.hands) if (x.on) x.arm.setTask('hold');
        h.locate();
        ctx.events.emit('grabLatch', { pos: h.at.clone(), kind: h.tag });
        return;
      }
    } else if (h.t < h.patience) return;
    const near = h.at.clone();
    h.loose();
    this.finish(h);
    ctx.events.emit('grabWhiff', { pos: near });
  }

  /** Arms still on their way, and others coming to help. */
  private recruit(h: Hold, dt: number): void {
    for (let i = h.hands.length - 1; i >= 0; i--) {
      const x = h.hands[i];
      if (x.arm.task !== 'hold' && x.arm.task !== 'reach' && x.arm.task !== 'feed') {
        // Something else wanted this arm more.
        if (x.on) h.parted(x);
        h.hands.splice(i, 1);
        continue;
      }
      if (x.on) continue;
      if (h.reaches(x)) {
        x.on = true;
        x.t = 0;
        x.arm.setTask('hold');
        x.arm.flash = 0.7;
        h.grasped(x);
        this.ctx.events.emit('grip', { pos: x.arm.tip(new Vector3()), kind: h.tag });
      } else if (x.t > 0.95) {
        h.hands.splice(i, 1);
        x.arm.setTask('retract');
        h.join = 0.4;
      }
    }
    if (!h.on || h.phase !== 'hold' || h.hands.length >= h.want) return;
    h.join -= dt;
    if (h.join > 0) return;
    h.join = rng.range(0.24, 0.42);
    const arms = this.pick(1, new Vector3().subVectors(h.at, this.ctx.kraken.body.pos), true);
    if (arms.length) this.send(h, arms);
  }

  // ---------------------------------------------------------------- poses

  pose(): void {
    if (this.lash) this.poseLash(this.lash);
    for (const h of this.all) for (let i = 0; i < h.hands.length; i++) h.pose(h.hands[i], i);
  }

  private poseLash(a: Tentacle): void {
    const { kraken } = this.ctx, f = kraken.body;
    const u = Math.sin(saturate(this.lashT / LASH) * Math.PI);
    rootOf(a, f, pts[0]);
    outwardOf(a, f, A);
    pts[1].copy(pts[0]).addScaledVector(A, 4).addScaledVector(this.aim.dir, 3);
    pts[3].copy(kraken.center(B)).addScaledVector(this.aim.dir, 8 + 17 * u);
    pts[2].lerpVectors(pts[1], pts[3], 0.55).addScaledVector(UP, 1.5);
    poseCurve(a, pts, 600, 420);
  }

  /** Drop everything (new run). */
  reset(): void {
    this.release();
    this.rest = this.wanted = 0;
    this.candidate = this.last = null;
    this.incoming = null;
    this.reins.carry.copy(this.ctx.rig.dir);
    this.reins.haul.copy(this.ctx.rig.dir);
    this.reins.turn = 0;
  }
}
