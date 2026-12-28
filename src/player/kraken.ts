/** The player: body, arms, vital signs and visual state. Abilities live in their own controllers. */
import { Quaternion, Vector3 } from 'three';
import { clamp, damp, DEG, lerp, saturate, vrng, smoothstep } from '../core/math';
import type { EventBus } from '../core/events';
import type { Cover } from '../world/cover';
import type { World } from '../world/world';
import { KrakenBody, type MoveIntent, type MoveStats } from './body';
import { KrakenModel } from './krakenModel';
import { poseFree, poseGape, poseLimp, poseRest, poseRetract, poseThrow } from './poses';
import { Tentacle } from './tentacle';

/** What the head and the eyes are doing. See `Instinct`. */
export interface Bearing {
  readonly gaze: Vector3;
  turn: number;
  nod: number;
  flinch: number;
}

const SWIM = new Vector3(), BACK = new Quaternion();

export class Kraken {
  readonly body: KrakenBody;
  readonly arms: Tentacle[] = [];
  readonly model: KrakenModel;

  /** Visual state inputs, 0..1. */
  camo = 0;
  /** How far the skin has turned into its surroundings. */
  cloak = 0;
  /** How far the arms have settled on the sea bed. */
  rest = 0;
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
  /** A new heart taking its first beats, 1..0. */
  mend = 0;
  limp = false;
  private blink = 3;
  private lid = 1;
  private squint = 0;
  private pupil = 1;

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

  /** `whim` is the last word on an arm nobody is using. */
  stepArms(dt: number, floor: (x: number, z: number) => number, touch?: (t: Tentacle) => void, whim?: (t: Tentacle) => void): void {
    const b = this.body;
    const low = b.pos.y - floor(b.pos.x, b.pos.z);
    this.rest = damp(this.rest, smoothstep(17, 9.5, low) * (1 - smoothstep(2, 7.5, b.speed)) * (1 - 0.6 * b.hunt), 1.7, dt);
    for (const t of this.arms) {
      t.settle();
      if (this.limp) poseLimp(t, this.body);
      else if (t.task === 'idle') {
        poseFree(t, this.body);
        if (this.rest > 0.01) poseRest(t, this.body, this.rest, floor);
        whim?.(t);
        if (this.gape > 0.02) poseGape(t, this.body, this.gape);
      } else if (t.task === 'throw') poseThrow(t, this.body);
      else if (t.task === 'retract') poseRetract(t, this.body);
      t.step(dt, this.body.vel, floor, touch);
    }
  }

  /** Per-frame presentation. */
  present(dt: number, mind: Bearing, cover: Cover): void {
    const b = this.body, k = this.model.skin;
    k.uCamo.value = damp(k.uCamo.value, this.camo * (1 - this.cloak), 1.6, dt);
    k.uCloak.value = damp(k.uCloak.value, this.cloak, 9, dt);
    // Unseen, it can jump to the right colours at once; once worn, they drift from one ground to the next.
    const drift = k.uCloak.value < 0.02 ? 1 : 1 - Math.exp(-1.4 * dt);
    k.uGround.value.lerp(cover.mix, drift);
    k.uHide.value.lerp(cover.hide, drift);
    k.uMottle.value.lerp(cover.mottle, drift);
    k.uGrowth.value.lerp(cover.growth, drift);
    k.uMoss.value += (cover.moss - k.uMoss.value) * drift;
    k.uPale.value = damp(k.uPale.value, this.pale, 4, dt);
    k.uGlow.value = damp(k.uGlow.value, this.glow, 4, dt);
    k.uCharge.value = damp(k.uCharge.value, this.charge, 12, dt);
    k.uGuard.value = damp(k.uGuard.value, this.guard, 14, dt);
    this.hurt = Math.max(0, this.hurt - dt * 3.2);
    k.uHit.value = this.hurt;
    k.uBend.value.copy(b.bend).clampLength(0, 3.6);
    k.uFlap.value = clamp(b.speed / 26, 0, 1.4);
    k.uBreath.value = Math.sin(b.time * 1.35) + Math.sin(b.stroke) * clamp(b.speed / 20, 0, 1) * 1.4;
    // She pushes the water away on the side she is not going to, and hardest when she darts.
    const v = SWIM.copy(b.vel).applyQuaternion(BACK.copy(b.quat).invert());
    k.uJet.value.set(
      damp(k.uJet.value.x, clamp(-v.x / 22, -1, 1) * 0.6, 5, dt),
      damp(k.uJet.value.y, clamp(v.z / 26, -0.4, 1) * 0.6 - clamp(v.y / 22, -1, 1) * 0.35, 5, dt),
      damp(k.uJet.value.z, clamp(-0.07 * k.uBreath.value + 0.7 * b.squash, -0.2, 0.32), 14, dt),
    );
    // Three beats, each weaker than the last.
    this.mend = Math.max(0, this.mend - dt * 0.42);
    const roll = (1 - this.mend) * 3;
    k.uMend.value.set((roll - Math.floor(roll)) * 38, this.mend * 1.5);
    k.uHeat.value = this.heat;
    k.uGulp.value = -2.6 + smoothstep(0, 1, this.lump) * 8.6;
    this.model.setMaw(this.gape, this.heat * (1 - this.lump * 0.6));
    this.model.skin.uHead.value.set(mind.turn, mind.nod);
    this.model.update(b.pos, b.quat);
    const s = b.squash;
    this.model.body.scale.set(1 - s * 0.32, 1 + s * 0.5, 1 - s * 0.32);
    this.blink -= dt;
    if (this.blink < 0) this.blink = vrng.range(2.5, 6.5);
    // Pain makes the lids heavy, and hiding narrows them. A blink is quicker than either.
    const heavy = Math.max(0.42 * b.wary, 0.5 * this.cloak, 0.55 * mind.flinch), shut = this.limp ? 0.72 : this.blink < 0.11 ? 1 : 0;
    this.lid = damp(this.lid, 1 - shut, 26, dt);
    this.squint = damp(this.squint, heavy - 0.22 * b.hunt * (1 - heavy), 9, dt);
    // A slit in the light and at rest; wide and black for something it means to eat.
    this.pupil = damp(this.pupil, clamp(lerp(1, 1.75, Math.max(b.hunt * 0.8, b.stalk)) - 0.5 * mind.flinch, 0.5, 1.8), 5, dt);
    this.model.setEyes({
      glow: (this.limp ? 0.08 : 0.3 + 0.7 * this.lid) * (1 + this.charge * 1.4) * (1 - 0.5 * this.cloak),
      rage: saturate(Math.max(this.rage, 0.35 * b.hunt)), pupil: this.pupil, shut: clamp(1 - this.lid + this.squint * this.lid, -0.25, 1), gaze: mind.gaze,
    });
  }

  /** Centre of mass of head and mantle, for enemy aim. */
  center(out: Vector3): Vector3 {
    return out.copy(this.body.pos).addScaledVector(this.body.axis, 2.6);
  }
}
