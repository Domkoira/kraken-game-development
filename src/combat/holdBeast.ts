/**
 * Wrestling a Mosasaurus. Every arm gets its own turn round its own vertebra and pulls with its own strength; the
 * animal in between is a chain of heavy bones that does what it can about it. One arm slows it. Two hold it for a
 * moment. Five lay it out across your gaze, and then it is a forty-tonne whip.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { AIR_G, launchSpeed } from '../core/impact';
import { damp, rng, saturate, UP } from '../core/math';
import type { Mosa, Pin } from '../enemies/mosasaur';
import { bodyRadius, GAP, SPINE } from '../enemies/mosaModel';
import { poseCoil } from '../player/poses';
import { NODES } from '../player/tentacle';
import type { Flight, Grab } from './grab';
import { Hold, type Hand } from './hold';

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const G = new Vector3();
/** The vertebra that is carried in the middle. */
const MID = 6;
/** Where arms go once the first is on: the neck, then the loins, then wherever there is room. */
const PLACES = [2, 7, 11, 5, 9, 13];
const FLIGHT: Flight = { air: AIR_G, sea: 0, drag: 0.04, glide: 170 };

export class BeastHold extends Hold {
  readonly what: { kind: 'mosa'; ref: Mosa };
  private readonly pins = new Map<Hand, Pin>();
  /** The way it lies: from tail to head. */
  private readonly lay = new Vector3();
  private readonly fling = new Vector3();
  private readonly aimed: number;
  private biteCd = 0;
  private roarT = 0.4;
  /** What its struggling has done to the coils since one last gave way, 0..1. */
  private strain = 0;

  constructor(ctx: Ctx, grab: Grab, beast: Mosa, at: Vector3 | null) {
    super(ctx, grab);
    this.what = { kind: 'mosa', ref: beast };
    let node = 4;
    if (at && beast.alive && beast.state !== 'stunned') {
      let bd = 1e9;
      for (let i = 1; i < SPINE - 3; i++) {
        const d = beast.node(i, A).distanceTo(at);
        if (d < bd) {
          bd = d;
          node = i;
        }
      }
    }
    this.aimed = node;
    this.want = beast.alpha ? 6 : 5;
    this.first = 2;
    this.join = 0.34;
    this.patience = 0.7;
    this.locate();
  }

  override get slow(): number {
    return this.held ? (this.what.ref.alpha ? 0.68 : 0.8) : 1;
  }
  override get pull(): number {
    return this.held ? 4 + this.what.ref.scale * 2 : 0;
  }
  override get throwable(): boolean {
    return this.on >= 2 || !this.what.ref.alive;
  }
  override get girth(): number {
    return 5 + 3 * this.what.ref.scale;
  }

  valid(): boolean {
    const m = this.what.ref;
    return !m.gone && (!this.held || !m.alive || m.state === 'held');
  }

  locate(): void {
    this.what.ref.node(this.held ? MID - 1 : this.aimed, this.at);
  }

  override assign(h: Hand): void {
    const used = this.hands.filter((o) => o !== h).map((o) => o.spot);
    if (!used.length) h.spot = this.aimed;
    else h.spot = PLACES.find((n) => used.every((u) => Math.abs(u - n) > 1)) ?? PLACES.find((n) => !used.includes(n)) ?? MID;
  }

  reaches(h: Hand): boolean {
    if (h.t < 0.14) return false;
    const m = this.what.ref, r = bodyRadius(h.spot) * m.scale + 1.7;
    m.node(h.spot, A);
    m.node(Math.min(SPINE - 1, h.spot + 1), B);
    for (let i = NODES - 1; i > NODES - 7; i--) {
      h.arm.node(i, C);
      if (C.distanceTo(A) < r || C.distanceTo(B) < r) return true;
    }
    return false;
  }

  take(): boolean {
    const { ctx } = this, m = this.what.ref;
    const fierce = m.alive && m.state !== 'stunned';
    m.seize();
    this.lay.copy(m.dir);
    ctx.fx.shake(fierce ? 0.4 : 0.22);
    ctx.fx.bubbleBurst(this.at, 1.4);
    if (fierce) {
      // Caught in full rush, it takes you along.
      ctx.kraken.body.vel.addScaledVector(m.dir, Math.min(16, m.speed * 0.34));
      ctx.hitstop(0.06);
      ctx.slowmo(0.5, 0.25);
      ctx.events.emit('mosaRoar', { pos: m.pos.clone(), alpha: m.alpha });
    }
    for (const h of this.hands) if (h.on) this.grasped(h);
    return true;
  }

  override grasped(h: Hand): void {
    if (this.pins.has(h)) return;
    const m = this.what.ref;
    const pin: Pin = { node: h.spot, goal: m.node(h.spot, new Vector3()), drift: new Vector3(), max: 0, load: 0 };
    this.pins.set(h, pin);
    m.pins.push(pin);
    this.ctx.fx.bubbles(pin.goal, 7, 1.8);
  }

  override parted(h: Hand): void {
    const pin = this.pins.get(h);
    if (!pin) return;
    this.pins.delete(h);
    const { pins } = this.what.ref, i = pins.indexOf(pin);
    if (i >= 0) pins.splice(i, 1);
  }

  // ---------------------------------------------------------------- carrying

  /** Hand every arm the place its vertebra ought to be in. */
  private lead(dt: number, centre: Vector3): void {
    const m = this.what.ref, power = 900 * this.grab.might;
    for (const [h, pin] of this.pins) {
      A.copy(centre).addScaledVector(this.lay, (MID - pin.node) * GAP * m.scale);
      B.subVectors(A, pin.goal).multiplyScalar(1 / dt).clampLength(0, 62);
      // The first moment is a grab, not a teleport.
      if (h.t < 0.3) B.copy(this.ctx.kraken.body.vel);
      pin.drift.lerp(B, 1 - Math.exp(-30 * dt));
      pin.goal.copy(A);
      pin.max = power * saturate(0.25 + h.t * 3);
    }
  }

  carry(dt: number): void {
    const { ctx } = this;
    const { stats, tuning, rig } = ctx, m = this.what.ref;
    this.biteCd -= dt;
    // Laid out across the way you look, head on whichever side it already was.
    const side = Math.sign(this.lay.dot(rig.right)) || 1;
    // With something else as big in the arms it has to make room, and hangs along your gaze instead.
    if (this.grab.crowded) A.copy(this.grab.reins.carry).addScaledVector(rig.right, side * 0.25);
    else A.copy(rig.right).multiplyScalar(side).addScaledVector(this.grab.reins.carry, 0.22);
    this.lay.lerp(A.normalize(), 1 - Math.exp(-2.4 * dt)).normalize();
    this.grab.point(G, 13.5 + 3 * m.scale + Math.min(6, this.grab.reins.turn * 1.7), this.slot, this.girth);
    if (this.mark) {
      // Back, then round into it.
      A.subVectors(this.mark.at, this.at).normalize();
      if (this.driven < 0.16) G.copy(this.at).addScaledVector(A, -2);
      else G.copy(this.mark.at).addScaledVector(A, 4);
    }
    this.lead(dt, G);
    if (!m.alive) {
      this.grip = 1;
      return;
    }
    const n = Math.max(1, this.on);
    const shaken = m.dazed > 0 ? 0.15 : 1;
    this.grip -= (dt * 0.67 * m.vigour * tuning.hunt * stats.gripDrain * shaken * (m.alpha ? 1.5 : 1) * (0.35 + 1.1 * m.thrash)) / Math.pow(n, 1.35);
    if (this.at.distanceTo(ctx.kraken.body.pos) > 40) this.grip = 0;
    this.roarT -= dt * (0.4 + m.thrash);
    if (this.roarT <= 0) {
      this.roarT = 1.5;
      ctx.events.emit('mosaStruggle', { pos: m.jaws(A).clone(), alpha: m.alpha, power: m.thrash });
      ctx.fx.bubbleBurst(this.at, 0.8);
    }
    if (m.thrash > 0.5) {
      ctx.fx.shake(0.05 * m.vigour * m.scale * dt * 60 * 0.12);
      this.strain += (dt * m.vigour * tuning.hunt * (m.alpha ? 1.5 : 1)) / (this.grab.might * Math.pow(n, 0.6));
      if (this.strain > 1 && n > 1) this.wrench(m);
    }
  }

  /**
   * One coil is wrenched off. When it is the one on the neck the teeth are loose, and there is a moment, before
   * another arm gets round it, to throw the animal, hurt it, or be bitten.
   */
  private wrench(m: Mosa): void {
    const { ctx } = this;
    this.strain = 0;
    let off: Hand | null = null;
    for (const h of this.hands) if (h.on && (!off || (h.spot <= 3 && rng.chance(0.7)) || (off.spot > 3 && rng.chance(0.4)))) off = h;
    if (!off) return;
    const at = m.node(off.spot, new Vector3());
    this.parted(off);
    this.hands.splice(this.hands.indexOf(off), 1);
    off.arm.setTask('retract');
    off.arm.sore = 0.9;
    off.arm.flash = 1;
    off.arm.kick(at, A.subVectors(ctx.kraken.body.pos, at).normalize().multiplyScalar(24), 14);
    this.join = off.spot <= 3 ? rng.range(1.5, 2.1) : rng.range(0.7, 1.1);
    this.roarT = 1.5;
    ctx.fx.shake(0.24);
    ctx.fx.bubbleBurst(at, 1.6);
    ctx.events.emit('armTorn', { pos: at, neck: off.spot <= 3 });
  }

  // ---------------------------------------------------------------- throwing

  private get speed(): number {
    const m = this.what.ref;
    return launchSpeed(m.mass, this.ctx.stats.throwPower * this.grab.might * (0.55 + 0.45 * this.firm));
  }

  heave(dt: number): void {
    const m = this.what.ref, T = 0.36, draw = 0.24;
    this.grab.throwLine(this.at, this.speed, FLIGHT, this.fling);
    if (this.t < draw) {
      this.grab.point(G, 13 + 2 * m.scale, this.slot, this.girth).addScaledVector(this.fling, -8);
      G.y += 1.5;
      this.lead(dt, G);
      return;
    }
    // Now everything the arms have, all along it, the head end first.
    for (const p of this.pins.values()) p.max = 0;
    const v = this.speed, k = Math.min(1, dt / Math.max(T - this.t + dt, dt));
    A.copy(this.fling).multiplyScalar(v).addScaledVector(this.ctx.kraken.body.vel, 0.4);
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3, w = k * (1 - 0.3 * (i / SPINE));
      m.v[j] += (A.x - m.v[j]) * w;
      m.v[j + 1] += (A.y - m.v[j + 1]) * w;
      m.v[j + 2] += (A.z - m.v[j + 2]) * w;
    }
    if (this.t >= T) this.launch(A.clone());
  }

  private launch(vel: Vector3): void {
    const { ctx } = this, m = this.what.ref;
    m.letGo(vel);
    const dir = this.fling;
    for (const h of this.hands) h.arm.fling(dir);
    ctx.kraken.body.vel.addScaledVector(dir, -9);
    ctx.rig.punch(dir, 1.5);
    ctx.fx.shake(0.4);
    ctx.fx.bubbleBurst(this.at, 2.2);
    ctx.hitstop(0.05);
    ctx.slowmo(0.55, 0.25);
    ctx.events.emit('grabRelease', { pos: this.at.clone(), thrown: true, kind: 'mosasaur', mass: m.mass });
    this.pins.clear();
    this.grab.finish(this);
  }

  drop(): void {
    this.pins.clear();
    this.what.ref.letGo(null);
  }
  override loose(): void {
    this.pins.clear();
    this.what.ref.pins.length = 0;
  }
  /** It has torn itself out of the coils, and those arms want nothing to do with it for a while. */
  override slip(): void {
    const { ctx } = this;
    this.pins.clear();
    for (const h of this.hands) {
      h.arm.sore = 1.2;
      h.arm.kick(this.at, A.subVectors(ctx.kraken.body.pos, this.at).normalize().multiplyScalar(26), 26);
    }
    this.what.ref.escape();
    ctx.fx.shake(0.4);
    ctx.fx.bubbleBurst(this.at, 2);
  }

  // ---------------------------------------------------------------- E

  savage(): boolean {
    const { ctx } = this, m = this.what.ref;
    if (!m.alive) return false;
    if (this.biteCd > 0) return true;
    this.biteCd = 0.5;
    this.squeeze = 1;
    this.grip -= 0.1;
    for (const h of this.hands) h.arm.flash = 1;
    ctx.fx.shake(0.3);
    ctx.hitstop(0.05);
    ctx.events.emit('crush', { pos: this.at.clone() });
    ctx.vitals.gain(3);
    ctx.mosas.hurt(m, (26 + 11 * this.on) * ctx.stats.crush, this.at.clone(), UP.clone(), 'crush', 0);
    return true;
  }

  // ---------------------------------------------------------------- arms

  pose(h: Hand, i: number): void {
    const { kraken } = this.ctx, a = h.arm, m = this.what.ref;
    m.node(h.spot, B);
    if (!h.on) {
      this.poseReach(h, B, 0.2, 1100);
      return;
    }
    m.node(Math.min(SPINE - 1, h.spot + 1), C).sub(B).normalize();
    poseCoil(a, kraken.body, B, C, bodyRadius(h.spot) * m.scale + 0.42 - this.squeeze * 0.35, i % 2 ? 1 : -1, h.tip);
    a.track = 1;
    a.pinned = h.tip;
    a.mode = this.t < 0.5 ? 'wrapping' : 'holding';
    a.flash = Math.max(a.flash, damp(0, (this.pins.get(h)?.load ?? 0) * m.thrash * 0.35, 9, 1 / 60));
  }
}
