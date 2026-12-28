/**
 * Ships and their masts. A hull light enough for the arms hangs from them like the forty tonnes it is: it swings,
 * lags behind a turn and drags your body after it. A heavier one is hauled over by the near rail instead. A mast is
 * worked back and forth until its step gives way, and after that it is a club.
 */
import { Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { AIR_G } from '../core/impact';
import { angleDelta, clamp, closestOnSegment, lerp, rng, saturate, smoothstep, UP } from '../core/math';
import { KRAKEN_MASS } from '../enemies/fleet';
import { SHIP_G, type Mast, type Piece, type Ship } from '../enemies/ship';
import { lob } from '../enemies/shots';
import { outwardOf, poseCurve, rootOf } from '../player/poses';
import { NODES } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import type { Grab } from './grab';
import { Hold, type Hand } from './hold';
import { SmallHold } from './holdSmall';

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const F = new Vector3();
const G = new Vector3();
const P = new Vector3();
const V = new Vector3();
const Q = new Quaternion();
const pts = Array.from({ length: 7 }, () => new Vector3());
/** Order in which arms take their places along a hull, from the middle out. */
const RANK = [-0.5, 0.5, -1.5, 1.5, -2.5, 2.5, -3.5, 3.5];

/** Can the arms carry this much, clear of the water, and throw it? */
export const liftable = (mass: number, gripForce: number): boolean => mass * AIR_G * 1.3 < gripForce * 1.9;

export class ShipHold extends Hold {
  readonly what: { kind: 'ship'; ref: Ship };
  /** The part of her in the arms: all of her, or one half. */
  piece: Piece;
  private station = 0;
  private side = 1;
  /** Her heading, relative to the gaze, when she was taken. */
  private yaw = 0;
  private strainT = 0;
  private biteCd = 0;
  private fresh = true;
  private readonly goal = new Vector3();
  private readonly fling = new Vector3();

  constructor(ctx: Ctx, grab: Grab, ship: Ship, at: Vector3 | null) {
    super(ctx, grab);
    this.what = { kind: 'ship', ref: ship };
    const from = ctx.kraken.body.pos;
    this.piece = ship.pieceNear(at ?? from);
    const L = ship.cls.length;
    this.want = (L < 20 ? 3 : L < 40 ? 4 : 6) - (this.piece.end && L > 20 ? 1 : 0);
    this.first = L < 20 ? 3 : 4;
    this.least = 2;
    this.patience = 0.85;
    this.piece.local(at ?? from, A);
    const [lo, hi] = this.zone(0.55, 0.5);
    this.station = clamp(A.z, lo, hi);
    this.piece.local(from, A);
    this.side = Math.sign(A.x) || 1;
    this.locate();
  }

  /** The stretch of hull arms may use, in ship space. */
  private zone(aft: number, fore: number): [number, number] {
    const h = this.what.ref.form.half, e = this.piece.end;
    return [e > 0 ? h * 0.12 : -h * aft, e < 0 ? -h * 0.12 : h * fore];
  }

  get mass(): number {
    return this.piece.body.mass;
  }
  get light(): boolean {
    return liftable(this.mass, this.ctx.stats.gripForce);
  }
  override get throwable(): boolean {
    return this.light;
  }
  override get slow(): number {
    return this.held ? clamp(1 - this.mass / (620 + this.ctx.stats.gripForce * 0.25), 0.42, 0.9) : 1;
  }
  override get pull(): number {
    return this.held ? 6 + this.what.ref.cls.length * (this.piece.end ? 0.1 : 0.16) + (this.grab.crowded ? 6 : 0) : 0;
  }
  override get girth(): number {
    const { length, beam } = this.what.ref.cls, a = this.heading() - this.ctx.rig.yaw;
    return 3 + Math.abs(Math.sin(a)) * length * (this.piece.end ? 0.28 : 0.5) + Math.abs(Math.cos(a)) * beam * 0.5;
  }

  valid(): boolean {
    const s = this.what.ref;
    return s.solid && (!s.alive || s.righting <= 0);
  }

  locate(): void {
    const s = this.what.ref;
    if (!s.pieces.includes(this.piece)) {
      // She has come apart. Whichever half was nearer the arms stays in them.
      this.piece = s.pieceNear(this.at.lengthSq() ? this.at : this.ctx.kraken.body.pos);
      const [lo, hi] = this.zone(0.6, 0.6);
      this.station = clamp(this.station, lo, hi);
      this.want = Math.min(this.want, 4);
      this.fresh = true;
    }
    this.at.copy(this.piece.body.pos);
  }

  override assign(h: Hand): void {
    const used = new Set(this.hands.map((o) => o.spot));
    h.spot = RANK.find((r) => !used.has(r)) ?? 0;
  }

  /** Where along the hull this arm goes round. */
  private stationOf(h: Hand): number {
    const s = this.what.ref, [lo, hi] = this.zone(0.86, 0.8);
    return clamp(this.station + (h.spot * Math.min(s.cls.length * (this.piece.end ? 0.3 : 0.5), 15)) / Math.max(3, this.want), lo, hi);
  }

  reaches(h: Hand): boolean {
    if (h.t < 0.22) return false;
    const s = this.what.ref;
    for (let i = 9; i < NODES; i += 2) {
      h.arm.node(i, A);
      if (s.contains(this.piece.local(A, B), 2.2, this.piece)) return true;
    }
    return false;
  }

  take(): boolean {
    const { ctx } = this, s = this.what.ref;
    s.sinceHit = 0;
    ctx.awareness.reveal(3);
    ctx.fx.shake(0.22);
    ctx.rig.punch(A.subVectors(ctx.kraken.body.pos, this.at).normalize(), 0.4);
    this.yaw = angleDelta(ctx.rig.yaw, this.heading());
    this.grasped(this.hands.find((h) => h.on) ?? this.hands[0]);
    return true;
  }

  override grasped(h: Hand): void {
    const { ctx } = this, s = this.what.ref;
    s.held = this.on;
    h.arm.node(16, A);
    if (A.y > seaHeight(A.x, A.z)) ctx.fx.woodBurst(A, UP, 0.8);
    else ctx.fx.bubbles(A, 8, 1.6);
    // Tonnes of arm come down on her all at once.
    B.subVectors(ctx.kraken.body.pos, this.at).setY(0).normalize().multiplyScalar(2.2).setY(-2.6);
    this.piece.body.addImpulseAt(B.multiplyScalar(Math.min(this.mass, 160) * 0.5), A);
    ctx.events.emit('shipCreak', { pos: A.clone(), power: 0.45 });
  }

  private heading(): number {
    const e = this.piece.body.mat.elements;
    return Math.atan2(e[8], e[10]);
  }

  // ---------------------------------------------------------------- carrying

  carry(dt: number): void {
    const { ctx } = this;
    const { stats, kraken } = ctx, s = this.what.ref, c = s.cls;
    this.biteCd -= dt;
    s.held = Math.max(1, this.on);
    const haul = this.grab.reins.haul, up = Math.max(0, haul.y);
    const dist = 9.5 + c.beam * 0.55 + c.height * 0.3 + up * (7 + c.height * 0.5);
    const aside = this.slot * this.girth;
    kraken.center(G).addScaledVector(haul, dist).addScaledVector(ctx.rig.right, aside);
    // Held level she stays where ships belong. A downward gaze, or a dive, is what takes her under.
    const k = kraken.body, deep = seaHeight(k.pos.x, k.pos.z) - k.pos.y;
    const level = smoothstep(-0.48, -0.24, haul.y) * (1 - smoothstep(1.5, 6, -k.vel.y)) * (1 - smoothstep(dist * 0.9, dist * 1.5, deep));
    if (level > 0) G.y = Math.max(G.y, lerp(G.y, seaHeight(G.x, G.z) - 0.4, level));
    const max = stats.gripForce * this.firm * saturate(this.t * 3 + 0.3);
    if (this.mark) this.drive(dt, this.mark.at, max);
    else if (this.light) this.hang(dt, G, max * 1.9);
    else this.haul(G, max);
    kraken.body.vel.addScaledVector(F, (-0.42 / KRAKEN_MASS) * dt);
    this.tether(Math.hypot(dist, aside) + 5, max, dt);
    if (s.alive) this.wrestle(dt);
    if (this.at.distanceTo(kraken.body.pos) > 44 + c.beam) this.grip = 0;
  }

  /** Slung from the arms: pulled at a point above her weight, which hangs, sways and turns after you. */
  private hang(dt: number, goal: Vector3, max: number): void {
    const { kraken, rig } = this.ctx, s = this.what.ref, p = this.piece, b = p.body, m = b.mass;
    if (this.fresh) this.goal.copy(goal);
    this.fresh = false;
    V.subVectors(goal, this.goal).multiplyScalar(1 / dt).clampLength(0, 40);
    this.goal.copy(goal);
    const lift = s.form.freeboard * 0.8;
    // Drawn down, she lists toward whatever has hold of her, and goes over.
    const rail = (0.12 + 0.5 * (1 - smoothstep(-0.5, -0.2, this.grab.reins.haul.y))) * p.wetness;
    p.world(P.set(this.side * s.form.beam(s.form.t(this.station)) * rail, p.com.y + lift, p.com.z + clamp(this.station - p.com.z, -4, 4) * 0.35), P);
    b.pointVel(P, C);
    const w = 3.1 * Math.pow(40 / m, 0.22) * (this.mark ? 1.7 : 1);
    A.copy(goal).addScaledVector(UP, lift).sub(P).clampLength(0, 15);
    B.copy(kraken.body.vel).lerp(V, 0.35).sub(C);
    F.copy(A).multiplyScalar(w * w).addScaledVector(B, 1.25 * w).multiplyScalar(m);
    // Whatever share of her weight the sea no longer carries, the arms do.
    F.y += m * (lerp(AIR_G, SHIP_G, p.wetness) - SHIP_G * p.borne);
    // Strength goes into the lift first, so that a hoisted hull really leaves the water.
    const fy = clamp(F.y, -max * 0.6, max);
    F.setY(0).clampLength(0, Math.max(max * 0.5, Math.sqrt(max * max - fy * fy))).setY(fy);
    b.addForceAt(F, P);
    // The coils keep her heading, more or less. Beside another she is turned end on, so that both fit.
    if (this.grab.crowded) this.yaw += angleDelta(this.yaw, Math.abs(this.yaw) > Math.PI / 2 ? Math.PI : 0) * (1 - Math.exp(-2.2 * dt));
    const wy = 1.8 * Math.pow(40 / m, 0.2), I = b.inertia.y;
    const turn = angleDelta(this.heading(), rig.yaw + this.yaw) * wy * wy - 1.5 * wy * b.ang.y;
    b.addTorque(A.copy(UP).multiplyScalar(I * clamp(turn, -4, 4)));
    b.ang.multiplyScalar(Math.exp(-0.9 * dt));
  }

  /** Drawn back a little, then swung bodily into something else that you are holding. */
  private drive(dt: number, at: Vector3, max: number): void {
    const b = this.piece.body, m = b.mass, k = this.driven;
    A.subVectors(at, b.pos);
    const d = Math.max(A.length(), 0.1);
    A.multiplyScalar(1 / d);
    const v = (this.light ? 27 : 13) * Math.pow(40 / m, 0.25) * Math.sqrt(this.grab.might);
    if (k < 0.16) B.copy(A).multiplyScalar(-9);
    else B.copy(A).multiplyScalar(v);
    F.subVectors(B, b.vel).multiplyScalar(m * (k < 0.16 ? 9 : 12));
    F.y += m * (lerp(AIR_G, SHIP_G, this.piece.wetness) - SHIP_G * this.piece.borne);
    F.clampLength(0, max * 4);
    b.addForce(F);
    this.fresh = true;
  }

  /** Too much to lift. Hauling on the near rail rolls a big hull toward you, or drags her under by it. */
  private haul(goal: Vector3, max: number): void {
    const s = this.what.ref, p = this.piece, b = p.body, m = b.mass;
    F.subVectors(goal, b.pos).multiplyScalar(3).clampLength(0, 26);
    F.sub(b.vel).multiplyScalar(m * 4.6);
    F.y += m * SHIP_G * (1 - p.borne);
    F.clampLength(0, max);
    const z = this.station, t = s.form.t(z);
    b.addForceAt(F, p.world(B.set(this.side * s.form.beam(t) * 0.86, s.form.deck(t) * 0.85, z), B));
  }

  /**
   * Arms are not elastic. Past their length the ship is hauled with everything the grip can bear,
   * and whatever it cannot move holds the Kraken back instead.
   */
  private tether(length: number, max: number, dt: number): void {
    const k = this.ctx.kraken.body, b = this.piece.body;
    A.subVectors(b.pos, k.pos);
    const d = A.length(), over = d - length;
    if (over <= 0) return;
    A.multiplyScalar(1 / d);
    const pull = Math.min(over / 5, 1);
    b.addForce(B.copy(A).multiplyScalar(-max * 1.5 * pull));
    const away = -k.vel.dot(A) + b.vel.dot(A);
    if (away > 0) k.vel.addScaledVector(A, away * (1 - Math.exp(-14 * pull * dt)));
    k.vel.addScaledVector(A, over * 1.6 * dt);
  }

  /** Constriction, and a crew hacking at your arms. */
  private wrestle(dt: number): void {
    const { ctx } = this, { stats } = ctx, s = this.what.ref;
    s.hp -= Math.min((3.2 + 2.2 * stats.gripLevel) * dt, Math.max(0, s.hp - 1));
    s.sinceHit = 0;
    // A sound ship has the hands and the planks to cut itself free. Batter it first and it stays held.
    const fight = 0.2 + 0.8 * Math.pow(s.hp / s.maxHp, 1.4);
    this.grip -= ((s.cls.resist / 100) * fight * (0.35 + 0.65 * s.morale) * stats.gripDrain * ctx.tuning.resist * dt) / Math.sqrt(this.firm);
    this.strainT += dt * (1 + (1 - this.grip) * 2);
    if (this.strainT < 1.3) return;
    this.strainT = 0;
    ctx.events.emit('shipCreak', { pos: this.at.clone(), power: 0.4 });
    if (s.hands > 0) ctx.fx.blood(rng.pick(this.hands).arm.node(17, A), 0.25);
  }

  // ---------------------------------------------------------------- throwing

  /** What she is thrown at: the ship under the crosshair, or one roughly ahead, or simply away. */
  private throwAt(out: Vector3): number {
    const { ctx } = this, m = this.mass, from = this.piece.body.pos;
    // Bigger is slower, but nothing these arms can lift leaves them gently.
    const v = Math.min(46, 41 * Math.pow(40 / m, 0.36) * Math.sqrt(this.grab.might * ctx.stats.throwPower));
    const other = this.grab.quarry();
    let least = 0.34;
    if (other) {
      // Into her upperworks: a hull that comes in along the water loses most of its way before it gets there.
      const far = other.pos.distanceTo(from);
      A.copy(other.pos).addScaledVector(other.vel, Math.min(3, far / (v * 0.85))).sub(from);
      A.y += 1.5 + other.form.freeboard + this.what.ref.cls.beam * 0.18;
      least = clamp(0.12 + far * 0.005, 0.2, 0.34);
    } else A.copy(ctx.rig.flat).multiplyScalar(60).addScaledVector(UP, Math.max(0, ctx.rig.dir.y) * 40);
    lob(A, v, AIR_G * 0.97, out);
    out.y = Math.max(out.y, least);
    out.normalize();
    return v;
  }

  heave(dt: number): void {
    const { ctx } = this, b = this.piece.body, T = 0.4, draw = 0.27;
    const v = this.throwAt(this.fling);
    if (this.t < draw) {
      // Down and back first, with everything she weighs.
      ctx.kraken.center(G).addScaledVector(this.grab.reins.haul, 10 + this.what.ref.cls.beam * 0.4).addScaledVector(this.fling, -5);
      G.y -= 1.5;
      this.hang(dt, G, ctx.stats.gripForce * 2.6 * this.firm);
      return;
    }
    const k = Math.min(1, dt / Math.max(T - this.t + dt, dt));
    A.copy(this.fling).multiplyScalar(v);
    b.vel.lerp(A, k);
    if (this.t >= T) this.launch(v);
  }

  private launch(v: number): void {
    const { ctx } = this, s = this.what.ref, b = this.piece.body, dir = this.fling;
    b.vel.copy(dir).multiplyScalar(v);
    C.crossVectors(UP, dir).normalize();
    b.ang.copy(C).multiplyScalar(1.3).addScaledVector(dir, rng.range(-0.8, 0.8));
    b.pos.y += 0.6;
    b.sync();
    s.thrown = 0;
    s.lastMethod = 'throw';
    ctx.crew.blast(s, b.pos, dir, s.cls.length, 0.9);
    ctx.kraken.body.vel.addScaledVector(dir, -9);
    ctx.fx.shake(0.45);
    ctx.rig.punch(dir, 1.6);
    ctx.hitstop(0.07);
    ctx.slowmo(0.45, 0.35);
    // The sea she was sitting in comes up with her.
    const surf = seaHeight(b.pos.x, b.pos.z);
    if (Math.abs(b.pos.y - surf) < s.cls.height * 1.5) {
      A.set(b.pos.x, surf, b.pos.z);
      ctx.fx.splash(A, 1.6 + s.cls.length * 0.05);
    }
    for (const h of this.hands) h.arm.fling(dir);
    s.held = 0;
    ctx.events.emit('shipCreak', { pos: b.pos.clone(), power: 1 });
    ctx.events.emit('grabRelease', { pos: b.pos.clone(), thrown: true, kind: 'ship', mass: this.mass });
    this.grab.rest = 0.7;
    this.grab.finish(this);
  }

  drop(): void {
    this.loose();
    this.grab.rest = Math.max(this.grab.rest, 0.45);
  }
  override loose(): void {
    this.what.ref.held = 0;
  }
  override slip(): void {
    const { kraken } = this.ctx;
    this.drop();
    this.grab.rest = 1.4;
    A.subVectors(this.at, kraken.body.pos).setY(0).normalize();
    this.piece.body.vel.addScaledVector(A, 5);
  }

  // ---------------------------------------------------------------- E

  /** Ribs crack where the arms bite. */
  savage(): boolean {
    if (this.biteCd > 0) return true;
    const { ctx } = this, s = this.what.ref;
    this.biteCd = 0.5;
    this.squeeze = 1;
    ctx.events.emit('crush', { pos: this.at.clone() });
    ctx.fx.shake(0.3);
    ctx.hitstop(0.05);
    this.grip -= 0.07;
    const was = s.alive, n = Math.max(1, this.on);
    this.hands.forEach((h, i) => {
      h.arm.flash = 1;
      if (!h.on || (was && !s.alive) || !s.pieces.includes(this.piece)) return;
      const z = this.stationOf(h), x = (i % 2 ? 1 : -1) * s.form.beam(s.form.t(z));
      const pos = this.piece.world(A.set(x, s.form.freeboard * 0.2, z), new Vector3());
      const dir = new Vector3().subVectors(this.piece.body.pos, pos).normalize();
      s.hit({ pos, dir, amount: (30 * ctx.stats.crush) / n / Math.max(0.45, 1 - s.cls.armor), impulse: 0, method: 'crush', heavy: i === 0 });
      ctx.fx.woodBurst(pos, dir.negate(), 0.9);
    });
    // What is left of a dead ship comes apart in the coils.
    if (!was && s.pieces.length === 1) s.split();
    ctx.vitals.gain(3);
    this.locate();
    return true;
  }

  // ---------------------------------------------------------------- arms

  /** Lay an arm around the hull's own cross-section: over the deck or under the keel. */
  pose(h: Hand, i: number): void {
    const { kraken } = this.ctx, a = h.arm, s = this.what.ref, p = this.piece, form = s.form;
    const z = this.stationOf(h), t = form.t(z), hb = form.beam(t), deck = s.deckAt(z), keel = form.keel(t);
    const sd = this.side, pad = 0.55 - this.squeeze * 0.5, big = s.cls.beam > 10;
    const over = a.index % 2 === 0;
    rootOf(a, kraken.body, pts[0]);
    outwardOf(a, kraken.body, A);
    const sway = Math.sin(this.t * 3 + i * 2) * 0.25;
    if (over) {
      pts[2].set(sd * (hb + 1.1 + pad), deck + 0.6, z);
      pts[3].set(sd * hb * 0.35, deck + 1.5 + pad + (big ? 0.4 : 0), z + sway);
      pts[4].set(-sd * hb * (big ? 0.25 : 0.75), deck + 1.2 + pad, z + 0.5);
      pts[5].set(-sd * (hb + 0.7 + pad) * (big ? 0.55 : 1), big ? deck + 0.9 : deck * 0.35, z + 1.1);
      pts[6].set(-sd * hb * (big ? 0.4 : 0.8), big ? deck + 0.8 : keel * 0.5, z + 2.1 + sway);
    } else {
      pts[2].set(sd * (hb + 1 + pad), keel * 0.35, z);
      pts[3].set(sd * hb * 0.45, keel - 0.7 - pad, z + sway);
      pts[4].set(-sd * hb * 0.6, keel - 0.4 - pad, z - 0.5);
      pts[5].set(-sd * (hb + 0.9 + pad) * (big ? 0.8 : 1), big ? keel * 0.8 : keel * 0.1, z - 1);
      pts[6].set(-sd * (hb + 0.5 + pad), big ? keel * 0.3 : deck * 0.9, z - 1.9 + sway);
    }
    for (let j = 2; j < 7; j++) p.world(pts[j], pts[j]);
    pts[1].lerpVectors(pts[0], pts[2], 0.45).addScaledVector(A, 2.4).addScaledVector(UP, over ? 2 : -1.6);
    const k = h.on ? 900 : 640;
    poseCurve(a, pts, k, k * 0.75);
    a.track = h.on ? 1 : 0.6;
    a.pinned = h.on ? h.tip.copy(pts[6]) : null;
    a.mode = !h.on ? 'reaching' : this.squeeze > 0.2 || this.t < 0.5 ? 'wrapping' : this.light && this.grab.reins.haul.y > 0.1 ? 'holding' : 'dragging';
  }
}

/** A mast that is still standing, with an arm or two round it. */
export class MastHold extends Hold {
  readonly what: { kind: 'mast'; ref: Mast; ship: Ship };
  /** Height of the grip above the foot of the mast. */
  private readonly h: number;
  private strain = 0;
  private creakT = 0;
  private readonly foot = new Vector3();
  private readonly top = new Vector3();
  /** Told to tear it out rather than work it loose. */
  eager = false;

  constructor(ctx: Ctx, grab: Grab, mast: Mast, ship: Ship, at: Vector3 | null) {
    super(ctx, grab);
    this.what = { kind: 'mast', ref: mast, ship };
    const { h, base } = mast.parts;
    const l = at ? ship.pieceAt(mast.parts.z).local(at, A).y - base : h * 0.5;
    this.h = clamp(l, h * 0.34, h * 0.68);
    this.want = 2;
    this.first = h > 17 ? 2 : 1;
    this.join = 0.35;
    this.locate();
  }

  private get piece(): Piece {
    return this.what.ship.pieceAt(this.what.ref.parts.z);
  }
  override get slow(): number {
    return this.held ? 0.7 : 1;
  }
  override get pull(): number {
    return this.held ? 5 : 0;
  }

  valid(): boolean {
    return this.what.ref.state === 'up' && this.what.ship.solid;
  }

  locate(): void {
    const { parts } = this.what.ref, p = this.piece;
    p.world(this.foot.set(0, parts.base, parts.z), this.foot);
    p.world(this.top.set(0, parts.base + parts.h, parts.z), this.top);
    this.at.lerpVectors(this.foot, this.top, this.h / parts.h);
  }

  reaches(h: Hand): boolean {
    if (h.t < 0.16) return false;
    for (let i = NODES - 1; i > 13; i -= 2) {
      h.arm.node(i, A);
      closestOnSegment(A, this.foot, this.top, B);
      if (A.distanceTo(B) < 1.9) return true;
    }
    return false;
  }

  take(): boolean {
    const { ctx } = this;
    ctx.awareness.reveal(3);
    ctx.fx.shake(0.14);
    ctx.events.emit('shipCreak', { pos: this.at.clone(), power: 0.6 });
    this.what.ship.sinceHit = 0;
    return true;
  }

  carry(dt: number): void {
    const { ctx } = this;
    const { kraken, stats } = ctx, { ref, ship } = this.what, p = this.piece;
    this.grab.point(G, 13, this.slot);
    F.subVectors(G, this.at);
    const far = F.length();
    // Hauled toward you, whichever way you look; harder the further it has to come.
    const max = stats.gripForce * 0.6 * this.firm * saturate(this.t * 4 + 0.2);
    F.multiplyScalar(Math.min(max, far * 75) / Math.max(far, 0.1));
    p.body.addForceAt(F, this.at);
    kraken.body.vel.addScaledVector(F, (-0.42 / KRAKEN_MASS) * dt);
    const load = F.length() / Math.max(max, 1);
    this.strain += (dt * (0.35 + 0.65 * load) * (this.eager ? 2.4 : 1) * Math.sqrt(this.grab.might * this.firm)) / (0.62 + ref.parts.h * 0.014);
    // It bends before it breaks.
    A.copy(F).applyQuaternion(Q.copy(p.body.quat).invert()).setY(0);
    if (A.lengthSq() > 1) {
      A.normalize();
      const s = this.strain;
      ref.group.quaternion.slerp(Q.setFromAxisAngle(B.set(A.z, 0, -A.x), 0.2 * s * s + Math.sin(this.t * 38) * 0.008 * s), 1 - Math.exp(-14 * dt));
    }
    ship.sinceHit = 0;
    this.creakT -= dt;
    if (this.creakT <= 0) {
      this.creakT = 0.22;
      p.world(A.set(0, ref.parts.base + 0.6, ref.parts.z), A);
      ctx.fx.splinters.burst(A, UP, 4, 7, 0.9);
      ctx.events.emit('shipCreak', { pos: A.clone(), power: 0.45 + 0.4 * this.strain });
    }
    if (this.at.distanceTo(kraken.body.pos) > 38) this.grip = 0;
    else if (this.strain >= 1) this.wrench();
  }

  /** Out it comes, rigging, sails and all. */
  private wrench(): void {
    const { ctx } = this, { ref, ship } = this.what;
    this.piece.body.pointVel(this.at, V);
    V.multiplyScalar(0.5).addScaledVector(A.subVectors(ctx.kraken.body.pos, this.at).normalize(), 6).addScaledVector(UP, 7);
    const d = ship.uproot(ref, V);
    if (!d) {
      this.over = true;
      return;
    }
    ctx.fx.shake(0.4, this.foot);
    ctx.hitstop(0.06);
    ctx.rig.punch(A, 0.8);
    ctx.vitals.gain(4);
    for (const h of this.hands) h.arm.flash = 1;
    ctx.events.emit('uproot', { pos: this.at.clone(), size: saturate(ref.parts.h / 34) });
    this.grab.swap(this, SmallHold.inherit(ctx, this.grab, d, this.hands, this.at));
  }

  heave(): void {
    this.wrench();
  }
  savage(): boolean {
    this.wrench();
    return true;
  }
  drop(): void {
    this.loose();
  }
  override loose(): void {
    if (this.what.ref.state === 'up') this.what.ref.group.quaternion.identity();
  }

  pose(h: Hand, i: number): void {
    const { kraken } = this.ctx, a = h.arm;
    // Arms sit one above the other.
    P.lerpVectors(this.foot, this.top, clamp(this.h / this.what.ref.parts.h + (i % 2 ? -0.13 : 0.05), 0.2, 0.86));
    if (!h.on) {
      this.poseReach(h, P, 0.22, 900);
      return;
    }
    rootOf(a, kraken.body, pts[0]);
    outwardOf(a, kraken.body, A);
    V.subVectors(this.top, this.foot).normalize();
    C.subVectors(pts[0], P);
    C.addScaledVector(V, -C.dot(V)).normalize();
    B.crossVectors(V, C);
    if (i % 2) B.negate();
    const r = 0.95;
    pts[1].copy(pts[0]).addScaledVector(A, 5);
    pts[2].copy(P).addScaledVector(C, r + 2.6).addScaledVector(B, r + 0.8);
    pts[3].copy(P).addScaledVector(B, r).addScaledVector(V, 0.3);
    pts[4].copy(P).addScaledVector(C, -r).addScaledVector(V, 0.8);
    pts[5].copy(P).addScaledVector(B, -r).addScaledVector(V, 1.4);
    pts[6].copy(P).addScaledVector(C, r).addScaledVector(V, 2.1);
    poseCurve(a, pts, 760, 760);
    a.track = 1;
    a.pinned = h.tip.copy(pts[6]);
    a.mode = 'pulling';
  }
}
