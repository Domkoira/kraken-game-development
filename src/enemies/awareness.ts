/**
 * What the pirates know about you. The deep hides the Kraken; surfacing, striking and holding a
 * ship give it away. Captains act on `lastSeen`, not on the truth, which is what makes diving a
 * real tactic and an ambush worth setting up.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { damp } from '../core/math';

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

  constructor(private readonly ctx: Ctx) {}

  reset(p: Vector3): void {
    this.visible = false;
    this.level = 0;
    this.lost = 99;
    this.hidden = 5;
    this.revealT = 0;
    this.lastSeen.copy(p);
    this.lastVel.set(0, 0, 0);
  }

  /** Something gave your position away. */
  reveal(seconds: number): void {
    this.revealT = Math.max(this.revealT, seconds);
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
    return this.ctx.tuning.sight - this.ctx.stats.stealth * 3;
  }

  get canAmbush(): boolean {
    return this.hidden > 1.1;
  }

  step(dt: number): void {
    const { kraken, vitals, grab, harpoons, stats } = this.ctx;
    const b = kraken.body;
    this.revealT = Math.max(0, this.revealT - dt);
    const exposed = !vitals.dead && (b.depth < this.sight || this.revealT > 0 || grab.holdingShip || harpoons.attached > 0);
    // Extra camouflage delays recognition when rising slowly.
    const patience = 0.16 + stats.stealth * 0.45;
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
