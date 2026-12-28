/** The player: body, arms, vital signs and visual state. Abilities live in their own controllers. */
import { Vector3 } from 'three';
import { clamp, damp, DEG, saturate, vrng, smoothstep } from '../core/math';
import type { EventBus } from '../core/events';
import type { World } from '../world/world';
import { KrakenBody, type MoveIntent, type MoveStats } from './body';
import { KrakenModel } from './krakenModel';
import { poseFree, poseLimp, poseGape } from './poses';
import { Tentacle } from './tentacle';

export class Kraken {
  readonly body: KrakenBody;
  readonly arms: Tentacle[] = [];
  readonly model: KrakenModel;

  /** Visual state inputs, 0..1. */
  camo = 0;
  charge = 0;
  guard = 0;
  glow = 0;
  hurt = 0;
  pale = 0;
  rage = 0;
  /** The mouth: how wide it gapes, how hot the iron in the belly is, and how far down the last of it has got. */
  gape = 0;
  heat = 0;
  lump = 0;
  limp = false;
  private blink = 3;
  private lid = 1;

  constructor(world: World, events: EventBus) {
    this.body = new KrakenBody(world, events);
    // Eight arms, offset by half a step so two always face forward, one each side of centre.
    for (let i = 0; i < 8; i++) {
      const angle = (i + 0.5) * 45 * DEG;
      const a = angle > Math.PI ? angle - Math.PI * 2 : angle;
      const front = Math.cos(a);
      this.arms.push(new Tentacle(i, a, 24.5 + front * 2.2, 1.12));
    }
    this.model = new KrakenModel(this.arms);
    this.snap();
  }

  snap(): void {
    for (const t of this.arms) {
      t.setTask('idle');
      poseFree(t, this.body);
      t.snap();
    }
  }

  /** Integrate the body, then pose and simulate every arm that no ability has claimed. */
  stepBody(dt: number, m: MoveIntent, st: MoveStats): void {
    this.body.step(dt, m, st);
  }

  stepArms(dt: number, floor: (x: number, z: number) => number): void {
    for (const t of this.arms) {
      if (this.limp) poseLimp(t, this.body);
      else if (t.task === 'idle') {
        poseFree(t, this.body);
        if (this.gape > 0.02) poseGape(t, this.body, this.gape);
      }
      t.step(dt, this.body.vel, floor);
    }
  }

  /** Per-frame presentation. */
  present(dt: number, lookX: number, lookY: number): void {
    const b = this.body, k = this.model.skin;
    k.uCamo.value = damp(k.uCamo.value, this.camo, 1.6, dt);
    k.uPale.value = damp(k.uPale.value, this.pale, 4, dt);
    k.uGlow.value = damp(k.uGlow.value, this.glow, 4, dt);
    k.uCharge.value = damp(k.uCharge.value, this.charge, 12, dt);
    k.uGuard.value = damp(k.uGuard.value, this.guard, 14, dt);
    this.hurt = Math.max(0, this.hurt - dt * 3.2);
    k.uHit.value = this.hurt;
    k.uBend.value.copy(b.bend).clampLength(0, 3.6);
    k.uFlap.value = clamp(b.speed / 26, 0, 1.4);
    k.uBreath.value = Math.sin(b.time * 1.35) + Math.sin(b.stroke) * clamp(b.speed / 20, 0, 1) * 1.4;
    k.uHeat.value = this.heat;
    k.uGulp.value = -2.6 + smoothstep(0, 1, this.lump) * 8.6;
    this.model.setMaw(this.gape, this.heat * (1 - this.lump * 0.6));
    this.model.update(b.pos, b.quat);
    const s = b.squash;
    this.model.body.scale.set(1 - s * 0.32, 1 + s * 0.5, 1 - s * 0.32);
    this.blink -= dt;
    if (this.blink < 0) this.blink = vrng.range(2.5, 6.5);
    const open = this.limp ? 0.08 : this.blink < 0.11 ? 0.1 : 1;
    this.lid = damp(this.lid, open, 26, dt);
    this.model.setEyes(this.lid * (1 + this.charge * 1.4), saturate(this.rage), clamp(lookX, -0.25, 0.25), clamp(lookY, -0.2, 0.2));
  }

  /** Centre of mass of head and mantle, for enemy aim. */
  center(out: Vector3): Vector3 {
    return out.copy(this.body.pos).addScaledVector(this.body.axis, 2.6);
  }
}
