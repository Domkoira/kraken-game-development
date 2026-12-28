/**
 * Abyssal Rupture. Holding the charge drags the sea itself inward: a real vortex that tilts decks
 * and pulls ships toward you. Releasing it turns everything back outward at once.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { launchSpeed } from '../core/impact';
import { clamp, damp, easeOutCubic, saturate, smoothstep, vrng } from '../core/math';
import { poseBurst, poseCharge } from '../player/poses';
import { sea, seaHeight } from '../world/waves';

export const MIN_CHARGE = 0.3;
const TIME = 2.3;
const A = new Vector3();
const B = new Vector3();

export class Rupture {
  charging = false;
  /** 0..1 of a full charge. */
  level = 0;
  stage = 0;
  /** Seconds since release while the arms are flung out, or -1. */
  private burst = -1;
  private hold = 0;
  private spin = 0;
  private pullT = 0;
  private cd = 0;
  private power = 0;
  private vortex = 0;
  /** How far the refilling sea lifts the Kraken: 1 near the surface, 0 in the deep. */
  private ride = 0;

  constructor(private readonly ctx: Ctx) {}

  get bursting(): boolean {
    return this.burst >= 0;
  }
  get ready(): boolean {
    return this.cd <= 0 && this.ctx.vitals.energy >= MIN_CHARGE * 100;
  }
  /** Highest charge current energy can pay for. */
  get ceiling(): number {
    return saturate(this.ctx.vitals.energy / 100);
  }

  press(): void {
    const { vitals, grab, strike, guard, events } = this.ctx;
    if (this.charging || this.bursting || vitals.dead || this.cd > 0) return;
    if (vitals.energy < MIN_CHARGE * 100) {
      vitals.spend(1e9);
      return;
    }
    grab.release(false);
    strike.cancel();
    guard.drop();
    this.charging = true;
    this.level = 0;
    this.stage = 0;
    this.hold = 0;
    for (const a of this.ctx.kraken.arms) a.setTask('charge');
    events.emit('chargeStart', {});
  }

  cancel(): void {
    if (this.charging) this.ctx.events.emit('chargeCancel', {});
    this.charging = false;
    this.level = 0;
    for (const a of this.ctx.kraken.arms) if (a.task === 'charge') a.setTask('idle');
  }

  let(): void {
    if (!this.charging) return;
    if (this.level < MIN_CHARGE) {
      this.cancel();
      return;
    }
    this.release();
  }

  step(dt: number): void {
    const { ctx } = this;
    const { kraken, stats, fx, rig } = ctx;
    const b = kraken.body;
    this.cd -= dt;
    if (this.charging) {
      const cap = this.ceiling;
      const before = this.level;
      this.level = Math.min(cap, this.level + (dt / TIME) * stats.chargeSpeed);
      this.spin += dt * (1.4 + this.level * 9);
      const st = this.level >= 0.999 ? 3 : this.level >= 0.66 ? 2 : this.level >= MIN_CHARGE ? 1 : 0;
      if (st > this.stage) {
        this.stage = st;
        ctx.events.emit('chargeStage', { stage: st });
        fx.shake(0.12 * st);
        fx.shell(b.pos, 8 + st * 4, 0.35, 0x58ffe4);
      }
      if (this.level === before) this.hold += dt;
      if (this.hold > 3.5) {
        this.release();
        return;
      }
      if (vrng.chance(dt * (24 + this.level * 60))) fx.gather(kraken.center(A), 16 + this.level * 22, this.level);
      if (vrng.chance(dt * 9)) fx.shake(0.05 + this.level * 0.07);
      this.drag(dt);
    }
    kraken.charge = this.charging ? this.level : this.burst >= 0 && this.burst < 0.3 ? 1 : 0;
    // The whirlpool is part of the sea both ships and shaders see.
    const near = clamp(1 - (b.depth - 6) / 30, 0, 1);
    const want = this.charging ? (0.8 + this.level * 8) * near : 0;
    const bowl = this.vortex;
    this.vortex = damp(this.vortex, want, this.charging ? 2.6 : 7, dt);
    // The sea slamming shut carries the Kraken up with it instead of burying it.
    if (this.burst >= 0 && this.vortex < bowl) b.pos.y += (bowl - this.vortex) * this.ride;
    sea.vortexDepth = this.vortex;
    sea.vortexRadius = 17 + this.level * 14;
    if (this.charging) {
      sea.vortexX = b.pos.x;
      sea.vortexZ = b.pos.z;
      if (vrng.chance(dt * 30) && near > 0.2) {
        const a = vrng.range(0, 6.28) + this.spin, r = vrng.range(9, 30);
        ctx.world.foam.stamp(b.pos.x + Math.cos(a) * r, b.pos.z + Math.sin(a) * r, 3.2, 0.24 + this.level * 0.3);
      }
    }
    if (this.burst >= 0) {
      this.burst += dt;
      if (this.burst > 0.82) {
        this.burst = -1;
        for (const a of kraken.arms) if (a.task === 'burst') a.setTask('idle');
      }
    }
    rig.pullBack = this.charging ? 5 + this.level * 9 : this.bursting ? 15 : ctx.feast.staged ? -11 : ctx.grab.pull;
  }

  /** Water, wreckage, sailors and ships all slide toward the eye. */
  private drag(dt: number): void {
    const { ctx } = this;
    const { stats } = ctx;
    const c = ctx.kraken.body.pos;
    const R = 62 + stats.maelstrom * 22;
    const g = (3.6 + this.level * 8) * (1 + stats.maelstrom * 0.9);
    for (const s of ctx.fleet.ships) {
      if (!s.solid) continue;
      A.subVectors(c, s.pos);
      A.y = 0;
      const d = A.length();
      if (d > R || d < 9) continue;
      A.multiplyScalar(1 / d);
      const k = g * (1 - d / R) * dt * clamp(70 / s.cls.mass, 0.22, 1);
      for (const { body } of s.pieces) {
        body.vel.addScaledVector(A, k);
        // Tangential drift: caught in the whirl.
        body.vel.x += -A.z * k * 0.7;
        body.vel.z += A.x * k * 0.7;
      }
      if (stats.maelstrom && s.alive) {
        this.pullT += dt;
        if (this.pullT > 0.4) {
          this.pullT = 0;
          s.hit({ pos: B.copy(s.pos).addScaledVector(A, s.cls.beam * 0.5).clone(), dir: A.clone(), amount: 7 * (0.4 + this.level), impulse: 0, method: 'rupture', heavy: false });
          ctx.fx.woodBurst(B, A, 0.6);
        }
      }
    }
    for (const o of ctx.debris.items) {
      if (o.held || o.asleep) continue;
      A.subVectors(c, o.pos);
      const d = A.length();
      if (d > R || d < 5) continue;
      o.vel.addScaledVector(A, (g * 2.4 * (1 - d / R) * dt) / d / (1 + o.mass * 0.08));
    }
    for (const p of ctx.crew.all) {
      if (p.state !== 'swim') continue;
      A.subVectors(c, p.pos);
      A.y = 0;
      const d = A.length();
      if (d > R || d < 4) continue;
      const k = (g * 2 * (1 - d / R) * dt) / d;
      ctx.crew.drag(p, A.x * k, A.y * k, A.z * k);
    }
  }

  private release(): void {
    const { ctx } = this;
    const { kraken, vitals, stats, fx, events, fleet, mosas, shots, harpoons, crew, debris, rig, awareness } = ctx;
    const L = this.level;
    this.charging = false;
    this.burst = 0;
    this.power = L;
    this.cd = 1.1;
    vitals.energy = Math.max(0, vitals.energy - L * 100);
    kraken.body.iframes = Math.max(kraken.body.iframes, 0.65);
    for (const a of kraken.arms) {
      a.setTask('burst');
      a.flash = 1.6;
    }
    const at = kraken.center(new Vector3());
    // Centre the blast near the surface when shallow, so hulls above always catch it.
    const surf = seaHeight(at.x, at.z);
    if (surf - at.y < 16) at.y += (surf - at.y) * 0.5;
    const radius = (25 + 21 * L) * stats.ruptureRadius;
    const damage = (60 + 270 * Math.pow(L, 1.35)) * stats.rupturePower;
    events.emit('rupture', { pos: at, power: L, radius });
    fx.rupture(at, radius, 0.4 + L * 0.75);
    fx.shake(0.45 + L * 0.55);
    rig.fovKick += 7 + 11 * L;
    ctx.hitstop(0.05 + L * 0.08);
    if (L > 0.6) ctx.slowmo(0.32, 0.45 * L + 0.1);
    shots.repel(at, radius + 14);
    harpoons.freeAll();
    mosas.blast(at, radius, damage * 0.55, 'rupture');
    fleet.blast(at, radius, damage, 'rupture', true, 0.8 + L);
    for (const p of crew.all) {
      const d = p.pos.distanceTo(at);
      if (d > radius || p.state === 'held' || p.dead || p.ship) continue;
      A.subVectors(p.pos, at).normalize().multiplyScalar(18 + 16 * L);
      A.y = 12 + 12 * L;
      crew.eject(p, A);
    }
    for (const o of debris.items) {
      const d = o.pos.distanceTo(at);
      if (d > radius || o.held) continue;
      A.subVectors(o.pos, at).normalize();
      A.y += 0.35;
      debris.launch(o, A.multiplyScalar((1.15 - d / radius) * Math.min(60, launchSpeed(o.mass, 0.6 + L))));
    }
    awareness.reveal(4);
    this.ride = smoothstep(15, 4, kraken.body.depth);
    kraken.body.vel.y += kraken.body.depth > 0 ? (6 + 9 * this.ride) * L : 0;
    this.level = 0;
  }

  pose(): void {
    const { kraken } = this.ctx;
    if (this.charging) for (const a of kraken.arms) poseCharge(a, kraken.body, this.level, this.spin);
    else if (this.burst >= 0) for (const a of kraken.arms) if (a.task === 'burst') poseBurst(a, kraken.body, this.burst, 1.15 + this.power * 0.4);
  }

  /** Screen intensity, 0..1, decaying after release. */
  get flare(): number {
    return this.burst >= 0 ? 1 - easeOutCubic(this.burst / 0.5) : 0;
  }

  reset(): void {
    this.cancel();
    this.burst = -1;
    this.vortex = 0;
    this.cd = 0;
    sea.vortexDepth = 0;
    for (const a of this.ctx.kraken.arms) a.setTask('idle');
  }
}
