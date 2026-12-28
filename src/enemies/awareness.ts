/**
 * What the pirates know about you. The deep hides the Kraken; surfacing, striking and holding a
 * ship give it away. Captains act on `lastSeen`, not on the truth, which is what makes diving a
 * real tactic and an ambush worth setting up.
 *
 * Lying still against the sea bed, a rock or a wreck, the skin takes on what is behind it. That hides the Kraken
 * from anything that hunts by eye, and it lasts for some seconds after leaving: long enough to come up under a keel.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { damp, saturate, smoothstep } from '../core/math';
import { Cover } from '../world/cover';

/** Seconds a perfect disguise takes to wear off once she is on the move. */
const WEARS_OFF = 6;

export class Awareness {
  visible = false;
  /** Smoothed visibility for the HUD eye. */
  level = 0;
  /** Where the fleet believes the Kraken is, and how it was moving. */
  readonly lastSeen = new Vector3();
  readonly lastVel = new Vector3();
  /** Seconds since the fleet lost sight of you. */
  lost = 99;
  /** Seconds spent continuously unseen; an ambush needs a moment of real hiding. */
  hidden = 0;
  private revealT = 0;
  /** What there is here to blend into. */
  readonly cover: Cover;
  /** How well the skin matches what is behind it, 0..1. */
  cloak = 0;
  /** What is left of the disguise, 0..1: the cloak itself, and for a while after leaving it. */
  guise = 0;
  private lookT = 0;
  private veiled = false;

  constructor(private readonly ctx: Ctx) {
    this.cover = new Cover(ctx.world.terrain, ctx.world.props);
  }

  reset(p: Vector3): void {
    this.visible = false;
    this.level = 0;
    this.lost = 99;
    this.hidden = 5;
    this.revealT = 0;
    this.cloak = this.guise = 0;
    this.veiled = false;
    this.lastSeen.copy(p);
    this.lastVel.set(0, 0, 0);
  }

  /** Something gave your position away. */
  reveal(seconds: number): void {
    this.revealT = Math.max(this.revealT, seconds);
    this.guise = Math.min(this.guise, 0.25);
  }

  /** Vanish at once (ink veil). */
  vanish(): void {
    this.revealT = 0;
    this.visible = false;
    this.lost = 3;
    this.hidden = 2;
  }

  /** Shallower than this and every lookout can see you. Crews learn to look deeper as word spreads. */
  get sight(): number {
    return (this.ctx.tuning.sight - this.ctx.stats.stealth * 3) * (1 - 0.7 * this.guise);
  }

  get canAmbush(): boolean {
    return this.hidden > 1.1;
  }

  /** What the first blow out of hiding is worth, against ships or against one beast. 1 if they know she is there. */
  edge(beast?: { readonly unaware: boolean }): number {
    return (beast ? beast.unaware : this.canAmbush) ? this.ctx.stats.ambush * (1 + 0.4 * this.guise) : 1;
  }

  private blend(dt: number): void {
    const { ctx, cover } = this;
    const b = ctx.kraken.body;
    this.lookT -= dt;
    if (this.lookT <= 0) {
      this.lookT = 0.12;
      cover.look(b.pos);
    }
    const busy = ctx.vitals.dead || ctx.strike.active || ctx.sweep.active || ctx.rupture.charging || ctx.rupture.bursting || ctx.guard.up || ctx.feast.active || ctx.grab.all.length > 0 || ctx.harpoons.attached > 0;
    const match = busy ? 0 : cover.near * (1 - smoothstep(3.5, 11, b.speed)) * smoothstep(3, 9, b.depth);
    // Skin takes its time to find the pattern, and loses it in a moment.
    const rate = match > this.cloak ? 0.62 + ctx.stats.stealth * 0.3 : 2.6;
    this.cloak += Math.max(-rate * dt, Math.min(rate * dt, match - this.cloak));
    this.guise = Math.max(this.cloak, this.guise - dt / WEARS_OFF);
    if (this.veiled ? this.cloak < 0.3 : this.cloak > 0.62) {
      this.veiled = !this.veiled;
      ctx.events.emit('veil', { pos: b.pos.clone(), on: this.veiled, ground: cover.kind });
    }
  }

  step(dt: number): void {
    const { kraken, vitals, grab, harpoons, stats } = this.ctx;
    const b = kraken.body;
    this.revealT = Math.max(0, this.revealT - dt);
    this.blend(dt);
    const exposed = !vitals.dead && (b.depth < this.sight || this.revealT > 0 || grab.holdingShip || harpoons.attached > 0);
    // Extra camouflage delays recognition when rising slowly.
    const patience = 0.16 + stats.stealth * 0.45 + saturate(this.guise) * 0.8;
    this.level = damp(this.level, exposed ? 1 : 0, exposed ? 1 / patience : 3, dt);
    this.visible = exposed && this.level > 0.6;
    if (this.visible) {
      this.lastSeen.copy(b.pos);
      this.lastVel.copy(b.vel);
      this.lost = 0;
      this.hidden = 0;
    } else {
      this.lost += dt;
      this.hidden += dt;
      // Lookouts extrapolate your last heading for a moment, then guess.
      if (this.lost < 1.6) this.lastSeen.addScaledVector(this.lastVel, dt * 0.6);
    }
  }
}
