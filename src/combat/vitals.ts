/** Health, hearts and abyssal energy. The single gate all damage to the Kraken passes through. */
import type { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { DamageSource } from '../core/events';
import { clamp } from '../core/math';

export class Vitals {
  hp = 100;
  /** An octopus has three hearts. So do you. */
  hearts = 3;
  energy = 45;
  dead = false;
  /** Grace period after rebirth. */
  invuln = 0;
  sinceHurt = 99;
  /** Total taken this wave, for the flawless bonus. */
  taken = 0;
  /** Play-testing: damage is counted but never lands. */
  immortal = false;
  private lowPing = 0;

  constructor(private readonly ctx: Ctx) {}

  get max(): number {
    return this.ctx.stats.maxHp;
  }

  reset(hearts: number, hp: number, energy: number): void {
    this.hearts = hearts;
    this.hp = hp;
    this.energy = energy;
    this.dead = false;
    this.invuln = 1.5;
    this.sinceHurt = 99;
    this.taken = 0;
  }

  /** Returns false when the blow never connected (dodge frames, already dead). */
  damage(amount: number, from: Vector3, source: DamageSource, blocked = false): boolean {
    const { kraken, events, rupture, fx } = this.ctx;
    if (this.dead || this.invuln > 0 || (kraken.body.iframes > 0 && !blocked)) return false;
    if (amount <= 0) return true;
    if (rupture.charging) amount *= 0.7;
    this.taken += amount;
    const before = this.hp;
    if (!this.immortal) this.hp -= amount;
    // No single blow kills from a healthy state.
    if (this.hp <= 0 && before > this.max * 0.3) this.hp = 1;
    if (source !== 'musket') this.sinceHurt = 0;
    else this.sinceHurt = Math.min(this.sinceHurt, 2.5);
    kraken.hurt = Math.min(1, kraken.hurt + (blocked ? 0.1 : clamp(amount / 14, 0.12, 1)));
    if (!blocked && source !== 'musket') fx.shake(clamp(amount / 40, 0.12, 0.6));
    events.emit('playerHit', { amount, from: from.clone(), source, blocked });
    if (this.hp <= 0) this.die();
    return true;
  }

  private die(): void {
    const { kraken, events, grab, harpoons, rupture, guard, strike, maw } = this.ctx;
    this.hp = 0;
    this.dead = true;
    this.hearts--;
    kraken.limp = true;
    grab.release(false);
    harpoons.freeAll();
    rupture.cancel();
    guard.drop();
    strike.cancel();
    maw.reset();
    events.emit('playerDeath', { livesLeft: this.hearts });
  }

  /** One heart stops; the next one starts. */
  revive(): void {
    this.dead = false;
    this.hp = this.max;
    this.energy = Math.max(this.energy, 60);
    this.invuln = 3.2;
    this.sinceHurt = 99;
    this.ctx.kraken.limp = false;
    this.ctx.events.emit('playerRespawn', {});
  }

  heal(n: number): void {
    this.hp = Math.min(this.max, this.hp + n);
  }
  gain(n: number): void {
    this.energy = Math.min(100, this.energy + n * this.ctx.stats.energyGain);
  }
  /** Spend if affordable. */
  spend(n: number): boolean {
    if (this.energy < n) {
      if (this.lowPing <= 0) {
        this.lowPing = 0.6;
        this.ctx.events.emit('lowEnergy', {});
      }
      return false;
    }
    this.energy -= n;
    return true;
  }

  step(dt: number): void {
    this.invuln = Math.max(0, this.invuln - dt);
    this.lowPing = Math.max(0, this.lowPing - dt);
    if (this.dead) return;
    const { stats, kraken } = this.ctx;
    this.sinceHurt += dt;
    this.energy = Math.min(100, this.energy + 1.5 * stats.energyRegen * dt);
    if (this.sinceHurt > 6 && this.hp < this.max) {
      // The deep heals. Resting out of sight is a choice, not a waste of time.
      const deep = kraken.body.depth > 18 ? 2.4 : 1;
      this.hp = Math.min(this.max, this.hp + 1.5 * deep * stats.regen * dt);
    }
    kraken.pale = this.hp < this.max * 0.35 ? 1 - this.hp / (this.max * 0.35) : 0;
    kraken.glow = this.energy / 100;
  }
}
