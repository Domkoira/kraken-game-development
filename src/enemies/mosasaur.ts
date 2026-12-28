/**
 * The Mosasaurus: the one thing in this sea that hunts you back. It follows sight, noise and old scent, circles at
 * the edge of vision, charges, comes up from underneath, clamps on and shakes, slaps with its tail, and breaks off
 * to lick its wounds. Swimming, its head leads and the body follows. The moment it is stunned, seized or killed it
 * is forty tonnes of loose muscle: every vertebra has a place and a speed, arms pull on the ones they hold, and
 * whatever it is swung into finds out how much it weighs.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { AIR_G, blowDamage, reduced, squareness } from '../core/impact';
import { clamp, closestOnSegment, damp, dampAngle, lerp, rng, saturate, smoothstep, UP, vrng } from '../core/math';
import { ARENA_R } from '../world/terrain';
import { seaHeight } from '../world/waves';
import { bodyRadius, GAP, MosaModel, SPINE } from './mosaModel';

export type MosaState =
  | 'patrol' | 'search' | 'stalk' | 'dive' | 'windup' | 'charge' | 'tail' | 'latched' | 'retreat' | 'stunned' | 'held' | 'thrown' | 'dead';

/** One arm's hold on it: which vertebra, where the arm wants that to be, and how hard it may pull. */
export interface Pin {
  node: number;
  goal: Vector3;
  /** Velocity of the goal. */
  drift: Vector3;
  /** Strength of the arm, kN. */
  max: number;
  /** Share of that strength in use, 0..1. */
  load: number;
}

/** How near a vertebra may come to the next but one, in segments. A neck gives, ribs hardly do, and a tail is made for it. */
const BOW = Array.from({ length: SPINE }, (_, i) => (i < 4 ? 1.95 : i < 10 ? 1.975 : i < 12 ? 1.93 : 1.82));
/** Tonnes of a full-grown one at scale 1.55. */
const MASS = 40;
/** How long a carcass drifts before the deep takes it. */
const CARCASS = 46;
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const E = new Vector3();
const HEAD = new Vector3();
const HIT = new Vector3();
const LOC = new Vector3();
const N = new Vector3();
const REL = new Vector3();

export class Mosa {
  readonly pos = new Vector3();
  readonly dir = new Vector3(0, 0, 1);
  /** Spine nodes, where they were a step ago, and how fast they are going, head first. */
  readonly p = new Float32Array(SPINE * 3);
  readonly o = new Float32Array(SPINE * 3);
  readonly v = new Float32Array(SPINE * 3);
  readonly model: MosaModel;
  state: MosaState = 'patrol';
  t = 0;
  speed = 9;
  hp: number;
  readonly maxHp: number;
  poise: number;
  readonly maxPoise: number;
  readonly scale: number;
  /** Tonnes. */
  readonly mass: number;
  /** The arms that have hold of it. */
  readonly pins: Pin[] = [];
  /** How hard it is fighting the arms at this moment, 0..1. */
  thrash = 0;
  /** Seconds in which it is too shaken to fight. */
  dazed = 0;
  /** Dead, with the heart still in it. */
  heart = false;
  gone = false;
  hitFlash = 0;
  gape = 0;
  /** Coming up from below: the charge started out of sight. */
  below = false;
  private roll = 0;
  private wantRoll = 0;
  private phase = rng.range(0, 6);
  private orbit = rng.sign();
  private readonly wander = new Vector3();
  private readonly aim = new Vector3(0, 0, 1);
  /** Where it last knew you to be, and how long ago. */
  private readonly mark = new Vector3();
  private lost = 99;
  private roused = 0;
  private bitten = false;
  private stalkFor = 2;
  private volley = 0;
  private seen = false;
  private invuln = 0;
  private bleedT = 0;
  private burstT = 1;
  private biteT = 0;
  private dived = 9;
  private fled = false;
  private fleeing = false;
  private bank = 0;
  /** Where the teeth have hold of the Kraken, in its own frame. */
  private readonly clamp3 = new Vector3();
  private clock = 0;
  /** Seconds of a throw that a carcass still has in it. */
  private aloft = 0;
  private readonly struck = new Map<unknown, number>();
  /** The hardest it has met rock in this fall, and until when it is still the same fall. */
  private readonly fall = { hard: 0, until: 0 };
  private readonly smooth = new Float32Array(SPINE * 3);

  constructor(private readonly ctx: Ctx, readonly alpha: boolean, x: number, y: number, z: number) {
    this.scale = alpha ? 2.3 : 1.55;
    this.mass = MASS * Math.pow(this.scale / 1.55, 3);
    this.maxHp = this.hp = (alpha ? 1750 : 400) * ctx.tuning.hull;
    this.maxPoise = this.poise = alpha ? 300 : 125;
    this.model = new MosaModel(this.scale, alpha);
    ctx.world.scene.add(this.model.root);
    this.pos.set(x, y, z);
    this.dir.set(-x, 0, -z).normalize();
    for (let i = 0; i < SPINE; i++) {
      this.p[i * 3] = x - this.dir.x * i * GAP * this.scale;
      this.p[i * 3 + 1] = y;
      this.p[i * 3 + 2] = z - this.dir.z * i * GAP * this.scale;
    }
    this.o.set(this.p);
    this.roam();
  }

  get alive(): boolean {
    return this.state !== 'dead';
  }
  get helpless(): boolean {
    return this.state === 'stunned' || this.state === 'held' || this.state === 'thrown';
  }
  /** It has no idea where you are. */
  get unaware(): boolean {
    return this.alive && !this.slack && this.roused <= 0 && this.lost > 0.8;
  }
  /** Moving as a loose body rather than swimming. */
  get slack(): boolean {
    return this.helpless || this.state === 'dead';
  }
  /** What is left of its strength, 0.3 on its last breath to 1. */
  get vigour(): number {
    return this.alive ? 0.3 + 0.7 * saturate(this.hp / this.maxHp) : 0;
  }
  node(i: number, out: Vector3): Vector3 {
    return out.set(this.p[i * 3], this.p[i * 3 + 1], this.p[i * 3 + 2]);
  }
  nodeVel(i: number, out: Vector3): Vector3 {
    return out.set(this.v[i * 3], this.v[i * 3 + 1], this.v[i * 3 + 2]);
  }
  /** Where the teeth are. */
  jaws(out: Vector3): Vector3 {
    return out.copy(this.pos).addScaledVector(this.dir, 2.6 * this.scale);
  }
  /** Where the heart beats. */
  chest(out: Vector3): Vector3 {
    return this.node(4, out);
  }
  /** Distance from a point to the nearest vertebra. */
  gap(w: Vector3): number {
    let d = 1e9;
    for (let i = 0; i < SPINE; i += 2) d = Math.min(d, Math.hypot(this.p[i * 3] - w.x, this.p[i * 3 + 1] - w.y, this.p[i * 3 + 2] - w.z));
    return d;
  }

  private go(s: MosaState): void {
    this.state = s;
    this.t = 0;
  }

  private roam(): void {
    const a = rng.range(0, Math.PI * 2), r = rng.range(50, 150);
    this.wander.set(Math.cos(a) * r, rng.range(-34, -14), Math.sin(a) * r);
  }

  // ---------------------------------------------------------------- the hunt

  /** Sight, and the noise of anything that moves fast. A creature that keeps still against the sea floor gives it neither. */
  private senses(dist: number): boolean {
    const { ctx } = this;
    if (ctx.vitals.dead) return false;
    if (this.roused > 0) return dist < 150;
    return dist < lerp(105, 19, ctx.awareness.cloak) + ctx.kraken.body.speed * 0.8;
  }

  step(dt: number): void {
    const { ctx } = this;
    this.t += dt;
    this.clock += dt;
    this.dived += dt;
    this.invuln = Math.max(0, this.invuln - dt);
    this.roused = Math.max(0, this.roused - dt);
    this.dazed = Math.max(0, this.dazed - dt);
    this.aloft = Math.max(0, this.aloft - dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt * 5);
    const k = ctx.kraken.body;
    // Vector to where it thinks you are.
    if (!this.slack) {
      if (this.senses(k.pos.distanceTo(this.pos))) {
        this.lost = 0;
        this.mark.copy(k.pos);
      } else this.lost += dt;
    }
    A.subVectors(this.mark, this.pos);
    const dist = A.length();
    let turn = 1.5, want = 9, jaw = 0.06;
    this.wantRoll = 0;
    // The Matriarch loses her temper; so does anything that has bled and come back.
    const rage = ctx.tuning.hunt * (this.alpha && this.hp < this.maxHp * 0.5 ? 1.35 : 1) * (this.fled ? 1.15 : 1);

    switch (this.state) {
      case 'patrol':
        B.subVectors(this.wander, this.pos);
        if (B.length() < 16) this.roam();
        this.steer(B.normalize(), 0.9, dt);
        want = 9.5;
        if (this.lost === 0 && this.t > 1.2) {
          this.go('stalk');
          this.stalkFor = rng.range(1.6, 2.6);
          if (!this.seen) ctx.events.emit('mosaRoar', { pos: this.pos.clone(), alpha: this.alpha });
          this.seen = true;
        }
        break;

      case 'search': {
        // Back to the last place it knew of, then round and round it.
        const flat = Math.max(1, Math.hypot(A.x, A.z));
        if (dist > 24) B.copy(A).normalize();
        else B.set((A.z / flat) * this.orbit, clamp(A.y / 20, -0.5, 0.5), (-A.x / flat) * this.orbit).normalize();
        this.steer(B, 1.6, dt);
        want = dist > 40 ? 22 : 12;
        if (this.lost === 0) {
          this.go('stalk');
          this.stalkFor = rng.range(0.5, 1.2);
          ctx.events.emit('mosaRoar', { pos: this.pos.clone(), alpha: this.alpha });
        } else if (this.t > 11) {
          this.go('patrol');
          this.roam();
        }
        break;
      }

      case 'stalk': {
        // Spiral in at the limit of vision, slightly below, keeping the flank toward you.
        const R = this.alpha ? 46 : 37;
        A.y += -3.5;
        const flat = Math.max(1, Math.hypot(A.x, A.z));
        const rad = clamp((flat - R) / 14, -1, 1);
        B.set((A.z / flat) * this.orbit + (A.x / flat) * rad, clamp(A.y / 22, -0.7, 0.7), (-A.x / flat) * this.orbit + (A.z / flat) * rad).normalize();
        this.steer(B, 1.9, dt);
        want = dist > 62 ? 29 : 20;
        if (ctx.vitals.dead) this.go('patrol');
        else if (this.lost > 1.6) this.go('search');
        else if (this.t > this.stalkFor / rage && dist < 66 && this.pack()) this.commit();
        else if (dist > 150) this.go('search');
        break;
      }

      case 'dive': {
        // Down out of sight, and under you.
        const floor = ctx.world.terrain.height(this.mark.x, this.mark.z);
        B.set(this.mark.x, Math.max(floor + 7, this.mark.y - 34), this.mark.z).sub(this.pos);
        const far = B.length(), flat = Math.hypot(B.x, B.z);
        this.steer(B.multiplyScalar(1 / Math.max(far, 0.1)), 2.6, dt);
        want = 34;
        if ((flat < 13 && this.t > 0.7) || this.t > 3.4) {
          this.below = this.pos.y < this.mark.y - 13;
          this.telegraph();
        }
        break;
      }

      case 'windup': {
        // Coil, turn to face, open wide. This is the moment to hit it.
        this.lead(0.55, B);
        B.sub(this.pos).normalize();
        this.aim.copy(B);
        this.steer(B, 5.5, dt);
        want = -5;
        jaw = smoothstep(0, 0.45, this.t);
        if (this.below && vrng.chance(dt * 30)) ctx.fx.bubbles(this.jaws(HEAD), 3, 2);
        const d = (this.below ? 0.85 : this.alpha ? 0.62 : 0.78) / Math.sqrt(rage);
        if (this.t > d) {
          this.go('charge');
          this.bitten = false;
          this.speed = 22;
        }
        break;
      }

      case 'charge': {
        this.lead(0.18, B);
        B.sub(this.pos).normalize();
        this.steer(B, this.alpha ? 1.05 : 0.85, dt);
        want = this.alpha ? 55 : 50;
        turn = 7;
        jaw = 1;
        this.jaws(HEAD);
        ctx.fx.bubbles(HEAD, 1, 1.2);
        if (!this.bitten && !ctx.vitals.dead) this.bite();
        this.ramShips();
        C.subVectors(k.pos, this.pos);
        const past = C.dot(this.dir) < -4;
        if (this.state === 'charge' && (this.t > 1.5 || (past && this.t > 0.35))) this.breakOff(rage, past && C.length() < 17 * this.scale);
        break;
      }

      case 'tail': {
        // A missed lunge ends in a slap: the whole hind body comes round like a boom.
        const u = saturate((this.t - 0.26) / 0.34);
        want = this.t < 0.26 ? 9 : 16;
        turn = 5;
        if (u > 0 && u < 1) {
          B.set(this.dir.z * this.orbit, 0, -this.dir.x * this.orbit).addScaledVector(this.dir, 0.15).normalize();
          this.steer(B, 6.5, dt);
          if (!this.bitten) this.slap();
        }
        if (this.t > 0.85) this.go('retreat');
        break;
      }

      case 'latched':
        this.worry(dt);
        jaw = 0.28 + 0.16 * Math.sin(this.t * 17);
        break;

      case 'retreat': {
        C.subVectors(this.pos, k.pos);
        B.copy(this.dir);
        if (this.t > 0.35) {
          // Peel off to one side and down.
          B.copy(C).setY(-9).normalize().multiplyScalar(0.6);
          B.x += this.dir.z * this.orbit * 0.7;
          B.z += -this.dir.x * this.orbit * 0.7;
          B.normalize();
        }
        this.steer(B, 1.8, dt);
        want = this.fleeing ? 36 : 26;
        if (this.fleeing) {
          this.hp = Math.min(this.maxHp * 0.36, this.hp + this.maxHp * 0.012 * dt);
          if (vrng.chance(dt * 9)) ctx.fx.blood(this.node(6, B), 0.5);
        }
        const rest = this.fleeing ? 7 : this.volley > 0 ? 0.75 : this.alpha ? 1.3 : 1.9;
        if (this.t > rest / (this.fleeing ? 1 : rage)) {
          this.fleeing = false;
          this.go('stalk');
          this.stalkFor = this.volley > 0 ? 0.35 : rng.range(1.2, 2.6);
          if (rng.chance(0.4)) this.orbit *= -1;
        }
        break;
      }

      case 'stunned':
        this.wantRoll = 2.5;
        jaw = 0.5;
        if (this.t > (this.alpha ? 2.7 : 3.6)) this.recover();
        break;

      case 'held':
        this.wantRoll = 0.5 + Math.sin(this.t * 5) * (0.25 + 0.8 * this.thrash);
        jaw = 0.3 + (0.25 + 0.45 * this.thrash) * (0.5 + 0.5 * Math.sin(this.t * 13));
        this.resist(dt);
        break;

      case 'thrown':
        this.wantRoll = this.t * 3;
        if (this.t > 1.7 || (this.t > 0.5 && this.nodeVel(4, B).length() < 8)) {
          this.go('stunned');
          this.t = this.alpha ? 1.2 : 1.7;
        }
        break;

      case 'dead':
        this.wantRoll = Math.PI;
        jaw = 0.65;
        if (this.t > CARCASS) this.gone = true;
        break;
    }

    if (this.slack) {
      this.drift(dt);
      if (this.state !== 'stunned') this.crash(dt);
    } else if (this.state !== 'latched') {
      this.speed = damp(this.speed, want, turn, dt);
      this.avoid(dt);
      this.pos.addScaledVector(this.dir, this.speed * dt);
      this.follow(dt);
    }
    this.gape = damp(this.gape, jaw, 13, dt);
    // The short way round: however often it turned over in the air, it does not have to turn back.
    this.roll = dampAngle(this.roll, this.wantRoll + (this.slack ? 0 : this.bank), this.state === 'dead' ? 1 : 4, dt);
    this.phase += dt * (3.2 + Math.abs(this.speed) * 0.4 + this.thrash * 12);
    if (this.hp < this.maxHp * 0.5 && this.alive) {
      this.bleedT += dt;
      if (this.bleedT > 0.3) {
        this.bleedT = 0;
        ctx.fx.blood(this.node(5, B), 0.3);
      }
    }
  }

  /** Straight at you, or out of the dark underneath. */
  private commit(): void {
    const { world, kraken } = this.ctx;
    const room = kraken.body.pos.y - world.terrain.height(kraken.body.pos.x, kraken.body.pos.z);
    this.below = false;
    if (room > 24 && this.dived > 9 && rng.chance(this.alpha ? 0.42 : 0.34)) {
      this.dived = 0;
      this.go('dive');
    } else this.telegraph();
  }

  private telegraph(): void {
    this.go('windup');
    this.ctx.events.emit('mosaTelegraph', { pos: this.pos.clone(), alpha: this.alpha });
  }

  private breakOff(rage: number, close: boolean): void {
    if (this.volley > 0) this.volley--;
    else this.volley = this.alpha ? rng.int(1, 2) : rng.chance(0.3 * rage) ? 1 : 0;
    this.below = false;
    if (close && !this.bitten && rng.chance(0.6)) {
      // Whichever way the tail will come round to meet you.
      C.subVectors(this.ctx.kraken.body.pos, this.pos);
      this.orbit = Math.sign(this.dir.x * C.z - this.dir.z * C.x) || 1;
      this.bitten = false;
      this.go('tail');
    } else this.go('retreat');
  }

  /** Several hunters take turns. */
  private pack(): boolean {
    for (const m of this.ctx.mosas.list) if (m !== this && (m.state === 'windup' || m.state === 'charge' || m.state === 'dive' || m.state === 'latched')) return false;
    return !this.ctx.kraken.body.airborne;
  }

  private lead(t: number, out: Vector3): Vector3 {
    const k = this.ctx.kraken;
    k.center(out).addScaledVector(k.body.vel, t);
    out.y = Math.min(out.y, seaHeight(out.x, out.z) - 1.2);
    return out;
  }

  private steer(to: Vector3, rate: number, dt: number): void {
    // Rotate toward the goal at a limited rate so momentum reads in the turn, and lean into it.
    const ang = Math.acos(clamp(this.dir.dot(to), -1, 1));
    const side = this.dir.x * to.z - this.dir.z * to.x;
    this.bank = damp(this.bank, clamp(side * rate * 0.42, -0.85, 0.85), 3, dt);
    if (ang < 1e-3) return;
    const k = Math.min(1, (rate * dt) / ang);
    this.dir.lerp(to, k);
    if (this.dir.lengthSq() < 1e-4) this.dir.set(to.z, to.y, -to.x);
    this.dir.normalize();
  }

  private avoid(dt: number): void {
    const { world, fleet } = this.ctx;
    const y = this.pos.y;
    const floor = world.terrain.height(this.pos.x + this.dir.x * 9, this.pos.z + this.dir.z * 9) + 3.6 * this.scale;
    if (y < floor) this.dir.y += (floor - y) * 0.35 * dt * 4;
    const ceil = seaHeight(this.pos.x, this.pos.z) - 1.5 * this.scale;
    if (y > ceil - 2 && this.dir.y > 0) this.dir.y *= Math.exp(-9 * dt);
    if (y > ceil) this.pos.y = damp(y, ceil, 9, dt);
    // Under keels, not through them.
    if (this.state !== 'charge') {
      for (const s of fleet.ships) {
        if (!s.solid || y < s.pos.y - s.cls.draft - 5 * this.scale || s.gap(this.pos) > 6) continue;
        this.dir.y -= dt * 3.2;
      }
    }
    for (const s of world.props.solids) {
      const r = s.r + 5 * this.scale;
      const d2 = this.pos.distanceToSquared(s.c);
      if (d2 > r * r) continue;
      D.subVectors(this.pos, s.c).normalize();
      this.dir.addScaledVector(D, dt * 7);
      const d = Math.sqrt(d2), hard = s.r + 2 * this.scale;
      if (d < hard) this.pos.addScaledVector(D, hard - d);
      if (this.state === 'charge' && d < s.r + 2.2 * this.scale && this.t > 0.2) {
        // Dodged into a rock: your win.
        this.ctx.events.emit('knock', { pos: this.pos.clone(), stuff: 'stone', power: 1 });
        this.damage(46, this.pos.clone(), this.dir.clone(), 'slam', 0);
        this.stun(true);
        this.ctx.fx.shake(0.4, this.pos);
        this.ctx.fx.bubbleBurst(this.pos, 2);
        return;
      }
    }
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > ARENA_R + 4) this.dir.addScaledVector(D.set(-this.pos.x / r, 0, -this.pos.z / r), dt * 3);
    this.dir.normalize();
  }

  /** Swimming: the head leads and every node trails the one before it. */
  private follow(dt: number): void {
    const { p, o, v } = this;
    o.set(p);
    p[0] = this.pos.x; p[1] = this.pos.y; p[2] = this.pos.z;
    const L = GAP * this.scale;
    let px = this.dir.x, py = this.dir.y, pz = this.dir.z;
    for (let i = 1; i < SPINE; i++) {
      const j = i * 3;
      let dx = p[j] - p[j - 3], dy = p[j + 1] - p[j - 2], dz = p[j + 2] - p[j - 1];
      const n = 1 / (Math.hypot(dx, dy, dz) || 1);
      // Vertebrae resist sharp bends.
      dx = dx * n - px * 0.22; dy = dy * n - py * 0.22; dz = dz * n - pz * 0.22;
      const m = L / (Math.hypot(dx, dy, dz) || 1);
      p[j] = p[j - 3] + dx * m; p[j + 1] = p[j - 2] + dy * m; p[j + 2] = p[j - 1] + dz * m;
      px = -dx * m / L; py = -dy * m / L; pz = -dz * m / L;
    }
    const inv = 1 / dt;
    for (let i = 0; i < SPINE * 3; i++) v[i] = clamp((p[i] - o[i]) * inv, -90, 90);
  }

  // ---------------------------------------------------------------- a loose body

  /**
   * Stunned, seized, flying or dead: a chain of heavy vertebrae. Arms pull on the ones they hold with limited
   * strength, muscle pulls back, water drags, and the rest of the animal has to come along.
   */
  private drift(dt: number): void {
    const { p, o, v, pins } = this;
    const { world, kraken } = this.ctx;
    const surf = seaHeight(this.pos.x, this.pos.z);
    const flying = this.state === 'thrown' || this.aloft > 0;
    const m = this.mass / SPINE;
    const wave = this.alive ? this.thrash * this.vigour * 52 : 0;
    A.subVectors(this.pos, kraken.body.pos).normalize();
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3;
      const wet = p[j + 1] < surf - 0.4;
      const speed = Math.hypot(v[j], v[j + 1], v[j + 2]);
      // Something this long keeps its way on through water, but not for ever.
      const drag = wet ? 1 / (1 + (speed / (flying ? 170 : 88) + (flying ? 0.04 : pins.length ? 0.5 : 1.5)) * dt) : 1;
      v[j] *= drag; v[j + 1] *= drag; v[j + 2] *= drag;
      if (!wet) v[j + 1] -= AIR_G * dt;
      else if (this.state === 'dead') v[j + 1] += this.settle(p[j + 1], surf, v[j + 1]) * dt;
      if (wave > 0) {
        // The writhing runs down the body; all of it drives away from you.
        const w = Math.sin(this.phase * 1.35 - i * 0.62) * wave, s = i / SPINE;
        v[j] += (this.dir.z * w * (0.4 + s) + A.x * wave * 0.2) * dt;
        v[j + 1] += Math.cos(this.phase * 0.9 - i * 0.5) * wave * 0.4 * dt;
        v[j + 2] += (-this.dir.x * w * (0.4 + s) + A.z * wave * 0.2) * dt;
      }
    }
    for (const q of pins) {
      const j = q.node * 3;
      const K = 480 * m, D2 = 2 * 0.85 * Math.sqrt(480) * m;
      let fx = (q.goal.x - p[j]) * K + (q.drift.x - v[j]) * D2, fy = (q.goal.y - p[j + 1]) * K + (q.drift.y - v[j + 1]) * D2, fz = (q.goal.z - p[j + 2]) * K + (q.drift.z - v[j + 2]) * D2;
      const f = Math.hypot(fx, fy, fz), cut = f > q.max ? q.max / f : 1;
      fx *= cut; fy *= cut; fz *= cut;
      if (q.max > 0) q.load = damp(q.load, Math.min(1, f / q.max), 9, dt);
      // An arm wraps three vertebrae, not one.
      for (let e = -1; e <= 1; e++) {
        const i = q.node + e;
        if (i < 0 || i >= SPINE) continue;
        const w = ((e ? 0.27 : 0.46) / m) * dt, h = i * 3;
        v[h] += fx * w; v[h + 1] += fy * w; v[h + 2] += fz * w;
      }
      kraken.body.vel.x -= (fx / 260) * 0.4 * dt;
      kraken.body.vel.y -= (fy / 260) * 0.4 * dt;
      kraken.body.vel.z -= (fz / 260) * 0.4 * dt;
    }
    o.set(p);
    for (let i = 0; i < SPINE * 3; i++) p[i] += v[i] * dt;
    const L = GAP * this.scale;
    for (let it = 0; it < 5; it++) {
      for (let i = 1; i < SPINE; i++) {
        const j = i * 3;
        const dx = p[j] - p[j - 3], dy = p[j + 1] - p[j - 2], dz = p[j + 2] - p[j - 1];
        const d = Math.hypot(dx, dy, dz) || 1, e = ((d - L) / d) * 0.5;
        p[j - 3] += dx * e; p[j - 2] += dy * e; p[j - 1] += dz * e;
        p[j] -= dx * e; p[j + 1] -= dy * e; p[j + 2] -= dz * e;
      }
      // A spine is not a rope: neighbours but one never come closer than a firm curve allows.
      for (let i = 2; i < SPINE; i++) {
        const j = i * 3;
        const dx = p[j] - p[j - 6], dy = p[j + 1] - p[j - 5], dz = p[j + 2] - p[j - 4];
        const d = Math.hypot(dx, dy, dz) || 1, least = L * BOW[i];
        if (d >= least) continue;
        const e = ((d - least) / d) * 0.38;
        p[j - 6] += dx * e; p[j - 5] += dy * e; p[j - 4] += dz * e;
        p[j] -= dx * e; p[j + 1] -= dy * e; p[j + 2] -= dz * e;
      }
    }
    const inv = 1 / dt;
    for (let i = 0; i < SPINE * 3; i++) v[i] = clamp((p[i] - o[i]) * inv, -90, 90);
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3, r = bodyRadius(i) * this.scale * 0.8;
      const f = world.terrain.height(p[j], p[j + 2]) + r;
      if (p[j + 1] < f) {
        world.terrain.normal(p[j], p[j + 2], N);
        this.stone(i, (f - p[j + 1]) * N.y, true);
      }
      for (const s of world.props.solids) {
        const reach = s.r + r;
        if (Math.abs(s.c.y - p[j + 1]) > reach || Math.abs(s.c.x - p[j]) > reach || Math.abs(s.c.z - p[j + 2]) > reach) continue;
        N.set(p[j] - s.c.x, p[j + 1] - s.c.y, p[j + 2] - s.c.z);
        const d = N.length() || 1;
        if (d >= reach) continue;
        N.multiplyScalar(1 / d);
        this.stone(i, reach - d, false);
      }
    }
    this.pos.set(p[0], p[1], p[2]);
    A.set(p[0] - p[3], p[1] - p[4], p[2] - p[5]);
    if (A.lengthSq() > 0.01) this.dir.copy(A.normalize());
    this.speed = damp(this.speed, 0, 2, dt);
  }

  /** A carcass hangs in the water for a while, belly up, before it goes down. */
  private settle(y: number, surf: number, vy: number): number {
    if (this.t > CARCASS * 0.72) return -1.5;
    return clamp((surf - 10 - y) * 0.16, -1.4, 1.4) - vy * 0.5;
  }

  /** Into rock or sea floor, `depth` deep along N. */
  private stone(i: number, depth: number, floor: boolean): void {
    const { p, v } = this, j = i * 3;
    p[j] += N.x * depth; p[j + 1] += N.y * depth; p[j + 2] += N.z * depth;
    const vn = v[j] * N.x + v[j + 1] * N.y + v[j + 2] * N.z;
    if (vn >= 0) return;
    v[j] -= N.x * vn * 1.15; v[j + 1] -= N.y * vn * 1.15; v[j + 2] -= N.z * vn * 1.15;
    v[j] *= 0.9; v[j + 2] *= 0.9;
    const hard = -vn, { fx, events } = this.ctx, same = this.clock < this.fall.until, was = same ? this.fall.hard : 0;
    // A tail or a flipper touches first; the weight comes after it. The hardest moment is the blow.
    if (hard < 9 || (same && hard < was + 5)) return;
    this.fall.hard = hard;
    if (!same) this.fall.until = this.clock + 0.5;
    const at = new Vector3(p[j], p[j + 1], p[j + 2]).addScaledVector(N, -bodyRadius(i) * this.scale * 0.8), power = saturate(hard / 34);
    if (floor) fx.silt(at, 1 + power * 3);
    else fx.rubble(at, N.clone(), 0.8 + power);
    fx.bubbleBurst(at, 1 + power);
    fx.shake(0.2 + power * 0.4, at);
    this.ctx.hitstop(0.03 + power * 0.05);
    events.emit('knock', { pos: at.clone(), stuff: 'stone', power: 0.5 + power * 0.5 });
    // Its own weight does the harm. The sea floor is softer than a reef.
    this.batter((blowDamage(this.mass * 0.5, hard) - blowDamage(this.mass * 0.5, was)) * (floor ? 0.7 : 1.15), at, N.clone(), 'slam');
  }

  private spent(what: unknown): boolean {
    return (this.struck.get(what) ?? -1) > this.clock;
  }

  /** Hurt by what it was thrown against. */
  private batter(amount: number, at: Vector3, dir: Vector3, method: KillMethod): void {
    this.dazed = Math.max(this.dazed, 1.1 + Math.min(1.2, amount / 90));
    this.thrash = 0;
    if (this.alive) this.damage(amount / 1.5, at, dir, method, 0);
  }

  /**
   * Swung or thrown, alive or dead, it hits like the forty tonnes it is: hulls, rigging, men, powder, other beasts.
   */
  private crash(dt: number): void {
    const { ctx } = this;
    const { fleet, stats, fx, crew, powder, mosas, debris } = ctx;
    const held = this.state === 'held' || this.pins.length > 0, inv = 1 / dt;
    const method: KillMethod = held ? 'club' : 'throw';
    for (let i = 0; i < SPINE - 1; i += 2) {
      A.set(this.o[i * 3], this.o[i * 3 + 1], this.o[i * 3 + 2]);
      this.node(i, B);
      E.subVectors(B, A).multiplyScalar(inv);
      const v = E.length();
      if (v < 9 || v > 120) continue;
      const r = bodyRadius(i) * this.scale;
      const dir = E.clone().multiplyScalar(1 / v);
      if (v > 11) {
        crew.sweep(A, B, r + 0.9, (q) => {
          if (this.spent(q)) return;
          this.struck.set(q, this.clock + 3);
          crew.eject(q, C.copy(dir).multiplyScalar(v * 0.45).addScaledVector(UP, rng.range(5, 10)), D.copy(A));
          ctx.events.emit('crewFlung', { pos: q.pos.clone(), count: 1 });
        });
        powder.touch(A, B, r, null);
        for (const d of debris.items) {
          if (d.dead || d.held || this.spent(d) || d.pos.distanceTo(B) > r + d.radius) continue;
          this.struck.set(d, this.clock + 1);
          d.asleep = false;
          d.vel.addScaledVector(dir, (v * 1.2) / (1 + d.mass * 0.06)).addScaledVector(UP, 3);
        }
      }
      for (const s of fleet.ships) {
        if (!s.solid || s.gap(B) > r + 14) continue;
        const mast = v > 11 ? s.mastTouch(A, B, r * 0.8) : null;
        if (mast && !this.spent(mast)) {
          this.struck.set(mast, this.clock + 0.6);
          s.hitMast(mast, 20 + v * 2.2, dir, B.clone());
        }
        if (this.spent(s) || s.gap(B) > r + 3 || !s.sweep(A, B, r * 0.8, HIT)) continue;
        const piece = s.pieceNear(HIT), body = piece.body;
        body.pointVel(HIT, REL).negate().add(E);
        const rel = REL.length();
        if (rel < 7) continue;
        piece.local(HIT, LOC);
        if (s.penetration(LOC, r, N, piece) > 0) N.applyQuaternion(body.quat);
        else N.copy(REL).multiplyScalar(-1 / rel);
        const hard = rel * squareness(Math.max(0, -REL.dot(N)), rel);
        this.struck.set(s, this.clock + 0.6);
        // The chest carries the weight; the tail only carries the speed.
        const heft = this.mass * (0.62 - 0.36 * (i / SPINE)), at = HIT.clone(), power = saturate(hard / 36);
        const amount = blowDamage(heft, hard) * 1.3 * stats.throwPower;
        s.hit({ pos: at, dir: REL.clone().multiplyScalar(1 / rel), amount, impulse: reduced(heft, body.mass) * 1.15 * hard, method, heavy: true, lever: body.pos.clone().lerp(at, 0.55) });
        fx.woodBurst(at, N.clone(), 1.4 + power * 1.5);
        fx.shake(0.3 + power * 0.35, at);
        ctx.hitstop(0.05 + power * 0.05);
        ctx.events.emit('strikeHit', { pos: at, heavy: true, kind: 'ship', damage: amount, ambush: false });
        ctx.awareness.reveal(4);
        this.batter(24 + hard * 1.7, at, N.clone(), held ? 'slam' : 'throw');
        const keep = s.alive ? 0.35 : 0.65;
        for (let q = 0; q < SPINE * 3; q++) this.v[q] *= keep;
        return;
      }
      for (const m of mosas.list) {
        if (m === this || !m.alive || this.spent(m) || m.gap(B) > r + 3 * m.scale) continue;
        this.struck.set(m, this.clock + 0.8);
        const at = B.clone(), hard = v;
        mosas.hurt(m, blowDamage(this.mass * 0.5, hard) * 1.2 * stats.throwPower, at, dir, method, 160);
        this.batter(20 + hard, at, dir.clone().negate(), 'slam');
        fx.shake(0.45, at);
        ctx.hitstop(0.07);
        for (let q = 0; q < SPINE * 3; q++) this.v[q] *= 0.5;
        return;
      }
    }
  }

  // ---------------------------------------------------------------- in your arms

  /** Fighting the arms: a lull, then a burst with everything it has. An arm on the neck keeps the teeth out of it. */
  private resist(dt: number): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    this.burstT -= dt;
    if (this.burstT <= 0) this.burstT = rng.range(1.5, 2.3);
    const fight = this.dazed <= 0 && this.burstT < 0.85 ? 1 : 0.12;
    this.thrash = damp(this.thrash, this.dazed > 0 ? 0 : fight, 8, dt);
    this.biteT -= dt;
    const collared = this.pins.some((q) => q.node <= 3);
    if (collared || this.dazed > 0) return;
    // The head is free, and it knows where you are.
    ctx.kraken.center(C);
    this.jaws(HEAD);
    D.subVectors(C, HEAD);
    const d = D.length();
    D.multiplyScalar(1 / Math.max(d, 0.1));
    const pull = 58 * this.vigour * (0.35 + 0.65 * this.thrash) * dt;
    for (let i = 0; i < 4; i++) {
      this.v[i * 3] += D.x * pull; this.v[i * 3 + 1] += D.y * pull; this.v[i * 3 + 2] += D.z * pull;
    }
    if (d < 4.2 + this.scale && this.biteT <= 0) {
      this.biteT = 1.25;
      const hit = ctx.vitals.damage((this.alpha ? 15 : 10) * ctx.tuning.damage, HEAD, 'bite');
      ctx.events.emit('mosaBite', { pos: HEAD.clone(), hit });
      if (hit) {
        ctx.fx.blood(HEAD, 1.4);
        ctx.fx.shake(0.35);
        k.vel.addScaledVector(D, 8);
      }
    }
  }

  /** The first arm is on it. */
  seize(): void {
    if (this.state === 'dead' || this.state === 'held') return;
    const was = this.state;
    this.go('held');
    this.struck.clear();
    // Taken by surprise it needs a moment to understand what has hold of it.
    const shock = was === 'stunned' ? 1.9 : this.lost > 0.8 && this.roused <= 0 ? 1.2 + 0.8 * this.ctx.awareness.guise : 0;
    this.burstT = was === 'stunned' ? 2.8 : 0.6 + shock;
    this.dazed = Math.max(this.dazed, shock);
    this.poise = this.maxPoise;
    this.fleeing = false;
  }

  /** Let go of, or thrown. Loose is loose: it keeps whatever speed the swing gave it. */
  letGo(vel: Vector3 | null): void {
    this.pins.length = 0;
    this.thrash = 0;
    if (vel) {
      this.struck.clear();
      this.aloft = 1.5;
      for (let i = 0; i < SPINE; i++) {
        const j = i * 3;
        this.v[j] = vel.x + (this.v[j] - vel.x) * 0.18;
        this.v[j + 1] = vel.y + (this.v[j + 1] - vel.y) * 0.18;
        this.v[j + 2] = vel.z + (this.v[j + 2] - vel.z) * 0.18;
      }
    }
    if (this.state !== 'held') return;
    if (vel) this.go('thrown');
    else {
      this.go('stunned');
      this.t = this.alpha ? 1.9 : 2.5;
    }
  }

  /** Torn free: it comes out of your arms swimming. */
  escape(): void {
    this.pins.length = 0;
    this.thrash = 0;
    if (this.state !== 'held') return;
    const k = this.ctx.kraken.body;
    this.go('retreat');
    this.poise = this.maxPoise * 0.7;
    this.invuln = 0.8;
    this.dir.subVectors(this.pos, k.pos).normalize();
    this.speed = 24;
    k.vel.addScaledVector(this.dir, -7);
    this.volley = Math.max(this.volley, 1);
  }

  private recover(): void {
    this.poise = this.maxPoise;
    this.speed = 12;
    this.orbit = rng.sign();
    this.go('retreat');
    this.runs();
  }

  /** Badly hurt, once: it leaves a trail of blood and comes back angrier. */
  private runs(): void {
    if (this.fled || this.hp > this.maxHp * 0.3) return;
    this.fled = this.fleeing = true;
    this.go('retreat');
  }

  // ---------------------------------------------------------------- teeth and tail

  private bite(): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    B.copy(k.pos).addScaledVector(k.axis, -2);
    C.copy(k.pos).addScaledVector(k.axis, 8.5);
    closestOnSegment(HEAD, B, C, D);
    const d = D.distanceTo(HEAD);
    const power = (this.alpha ? 34 : 23) * (this.below ? 1.15 : 1) * ctx.tuning.damage;
    const verdict = ctx.guard.blockBite(HEAD, this.dir, d - this.scale);
    if (verdict) {
      this.bitten = true;
      if (verdict === 'perfect') {
        this.stun(true);
        k.vel.addScaledVector(this.dir, 7);
      } else {
        ctx.vitals.damage(power * 0.2, HEAD, 'bite', true);
        k.vel.addScaledVector(this.dir, 15);
        this.go('retreat');
        this.poise -= 18;
      }
      ctx.events.emit('mosaBite', { pos: HEAD.clone(), hit: false });
      return;
    }
    if (d > 2.6 + 1.25 * this.scale) return;
    if (!ctx.vitals.damage(power, HEAD, 'bite')) return;
    this.bitten = true;
    ctx.events.emit('mosaBite', { pos: HEAD.clone(), hit: true });
    ctx.fx.blood(D, 2.2);
    ctx.fx.shake(0.55);
    ctx.hitstop(0.07);
    k.vel.addScaledVector(this.dir, 24);
    this.gape = 0;
    // Once it has a mouthful it does not always let go.
    if (!ctx.vitals.dead && rng.chance(this.alpha ? 0.5 : 0.4)) {
      this.go('latched');
      this.clamp3.copy(D).sub(k.pos);
    } else this.go('retreat');
  }

  /** Clamped on and shaking its head like a dog with a rat. */
  private worry(dt: number): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    if (ctx.vitals.dead) {
      this.go('retreat');
      return;
    }
    const w = Math.sin(this.t * 15);
    B.set(this.dir.z, 0, -this.dir.x);
    k.vel.addScaledVector(B, w * 46 * dt);
    this.dir.addScaledVector(B, Math.cos(this.t * 15) * 1.9 * dt).normalize();
    this.pos.copy(k.pos).add(this.clamp3).addScaledVector(this.dir, -2.4 * this.scale).addScaledVector(B, w * 0.9);
    this.speed = 10;
    this.follow(dt);
    this.bank = w * 0.5;
    this.biteT -= dt;
    if (this.biteT <= 0) {
      this.biteT = 0.42;
      ctx.vitals.damage((this.alpha ? 5 : 3.4) * ctx.tuning.damage, this.jaws(HEAD), 'bite');
      ctx.fx.blood(this.jaws(HEAD), 1);
      ctx.fx.shake(0.2);
    }
    if (this.t > (this.alpha ? 2.1 : 1.7) || k.dodgeT > 0) this.shakeOff(false);
  }

  /** Beaten, bucked or bored: the jaws open. */
  shakeOff(hurt: boolean): void {
    if (this.state !== 'latched') return;
    const k = this.ctx.kraken.body;
    this.ctx.fx.bubbleBurst(this.jaws(HEAD), 1.4);
    this.dir.subVectors(this.pos, k.pos).normalize();
    this.speed = 20;
    if (hurt) this.stun(true);
    else this.go('retreat');
  }

  private slap(): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    B.copy(k.pos).addScaledVector(k.axis, -2);
    C.copy(k.pos).addScaledVector(k.axis, 8);
    for (let i = 8; i < SPINE; i += 2) {
      this.node(i, HEAD);
      closestOnSegment(HEAD, B, C, D);
      const d = D.distanceTo(HEAD);
      if (d > 3 + 1.1 * this.scale) continue;
      this.bitten = true;
      this.nodeVel(i, E);
      const dir = E.lengthSq() > 4 ? E.clone().normalize() : D.clone().sub(HEAD).normalize();
      const verdict = ctx.guard.blockBite(HEAD, dir, d);
      if (!verdict && !ctx.vitals.damage((this.alpha ? 20 : 13) * ctx.tuning.damage, HEAD, 'bite')) return;
      k.vel.addScaledVector(dir, verdict ? 12 : 26);
      ctx.fx.bubbleBurst(HEAD, 2);
      ctx.fx.shake(verdict ? 0.25 : 0.5);
      if (!verdict) ctx.hitstop(0.06);
      ctx.events.emit('mosaTail', { pos: HEAD.clone(), hit: !verdict });
      return;
    }
  }

  private ramShips(): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.alive || s.gap(this.pos) > 6 * this.scale) continue;
      B.copy(this.pos).addScaledVector(this.dir, -2);
      if (!s.sweep(B, HEAD, 0.7 * this.scale, C)) continue;
      s.hit({ pos: C.clone(), dir: this.dir.clone(), amount: this.alpha ? 140 : 82, impulse: 420 * this.scale, method: 'mosasaur', heavy: true });
      this.ctx.fx.woodBurst(C, this.dir, 1.8);
      this.ctx.fx.shake(0.4, C);
      this.stun(true);
      return;
    }
  }

  // ---------------------------------------------------------------- harm

  stun(counter: boolean): void {
    if (this.slack) return;
    this.go('stunned');
    this.poise = 0;
    this.below = false;
    this.ctx.events.emit('mosaStun', { pos: this.pos.clone(), counter });
    this.ctx.fx.parryRing(this.jaws(B), 1.1);
  }

  damage(amount: number, pos: Vector3, dir: Vector3, method: KillMethod, poise: number): void {
    if (this.state === 'dead') return;
    const { ctx } = this;
    const open = this.helpless;
    const dmg = amount * (open ? 1.5 : 1);
    this.hp -= dmg;
    this.hitFlash = 1;
    this.roused = 6;
    ctx.fx.blood(pos, clamp(dmg / 26, 0.5, 2.2));
    ctx.events.emit('mosaHurt', { pos: pos.clone() });
    if (open) {
      for (let i = 0; i < SPINE; i++) {
        const j = i * 3, w = saturate(1 - Math.hypot(this.p[j] - pos.x, this.p[j + 1] - pos.y, this.p[j + 2] - pos.z) / 9) * Math.min(26, 6 + dmg * 0.3);
        this.v[j] += dir.x * w; this.v[j + 1] += dir.y * w; this.v[j + 2] += dir.z * w;
      }
    }
    if (this.hp <= 0) {
      this.go('dead');
      this.heart = true;
      this.thrash = 0;
      ctx.fx.blood(this.node(4, B), 4);
      ctx.events.emit('mosaKilled', { pos: this.pos.clone(), alpha: this.alpha, method });
      return;
    }
    if (this.state === 'latched' && dmg > 12) {
      this.shakeOff(true);
      return;
    }
    if (open || this.invuln > 0) return;
    if (poise > 0 && (this.state === 'windup' || this.state === 'charge')) {
      // Caught mid-lunge. The Matriarch takes two.
      this.poise -= poise * (this.alpha ? 2.6 : 11);
    } else this.poise -= poise;
    if (this.poise <= 0) this.stun(this.state === 'windup' || this.state === 'charge');
    else if (this.state === 'patrol' || this.state === 'search') this.go('stalk');
    else if (this.state === 'stalk') this.runs();
  }

  present(dt: number): void {
    // Lateral undulation is added for display; collision keeps the clean spine.
    const { p, smooth } = this;
    const live = !this.slack;
    const amp = live ? clamp(0.25 + Math.abs(this.speed) * 0.024, 0, 1.15) * this.scale : 0;
    const coil = this.state === 'windup' ? smoothstep(0, 0.5, this.t) * 1.6 * this.scale : this.state === 'tail' ? (this.t < 0.26 ? this.t / 0.26 : Math.max(0, 1 - (this.t - 0.26) / 0.2)) * -this.orbit * 2.4 * this.scale : 0;
    A.crossVectors(UP, this.dir).normalize();
    for (let i = 0; i < SPINE; i++) {
      const s = i / (SPINE - 1), j = i * 3;
      const w = Math.sin(this.phase - s * 5.2) * amp * (0.06 + s * s * 1.5) + (this.state === 'tail' ? s * s : Math.sin(s * 6.8) * s) * coil;
      smooth[j] = p[j] + A.x * w;
      smooth[j + 1] = p[j + 1] + A.y * w;
      smooth[j + 2] = p[j + 2] + A.z * w;
    }
    const m = this.model;
    m.u.uHit.value = this.hitFlash;
    m.u.uRage.value = damp(m.u.uRage.value, this.state === 'windup' || this.state === 'charge' || this.state === 'latched' ? 1 : this.thrash * 0.7, 9, dt);
    m.u.uStun.value = damp(m.u.uStun.value, this.state === 'stunned' ? 1 : 0, 6, dt);
    m.update(smooth, this.state === 'windup' ? this.aim : this.dir, this.roll, this.gape, this.phase * 0.5, dt);
    if (this.state === 'dead' && this.t < 6 && vrng.chance(dt * 8)) this.ctx.fx.blood(this.node(vrng.int(2, 9), B), 0.8);
  }
}

export class MosaPack {
  readonly list: Mosa[] = [];

  constructor(private readonly ctx: Ctx) {}

  spawn(alpha: boolean, bearing: number): Mosa {
    const r = ARENA_R - 25;
    const x = Math.sin(bearing) * r, z = Math.cos(bearing) * r;
    const y = Math.max(this.ctx.world.terrain.height(x, z) + 9, -24);
    const m = new Mosa(this.ctx, alpha, x, Math.min(y, -8), z);
    this.list.push(m);
    return m;
  }

  get alive(): number {
    let n = 0;
    for (const m of this.list) if (m.alive) n++;
    return n;
  }
  get boss(): Mosa | null {
    return this.list.find((m) => m.alpha && m.alive) ?? null;
  }
  /** The one with its teeth in you, if any. */
  get biting(): Mosa | null {
    return this.list.find((m) => m.state === 'latched') ?? null;
  }

  clear(): void {
    for (const m of this.list) m.model.dispose();
    this.list.length = 0;
  }

  step(dt: number): void {
    for (const m of this.list) m.step(dt);
  }

  present(dt: number): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const m = this.list[i];
      m.present(dt);
      if (m.gone) {
        m.model.dispose();
        this.list.splice(i, 1);
      }
    }
  }

  /** First living Mosasaurus touched by a swept sphere. */
  sweep(a: Vector3, b: Vector3, r: number): Mosa | null {
    for (const m of this.list) {
      if (!m.alive || m.pos.distanceToSquared(a) > (26 * m.scale + 10) ** 2) continue;
      if (closestOnSegment(m.jaws(D), a, b, B) >= 0 && B.distanceTo(D) < r + 1.5 * m.scale) return m;
      for (let i = 0; i < SPINE - 2; i++) {
        m.node(i, C);
        closestOnSegment(C, a, b, B);
        if (B.distanceTo(C) < r + bodyRadius(i) * m.scale) return m;
      }
    }
    return null;
  }

  hurt(m: Mosa, amount: number, pos: Vector3, dir: Vector3, method: KillMethod, poise: number): void {
    m.damage(amount, pos, dir, method, poise);
  }

  blast(pos: Vector3, radius: number, amount: number, method: KillMethod): number {
    let n = 0;
    for (const m of this.list) {
      if (!m.alive) continue;
      const d = m.gap(pos);
      if (d > radius) continue;
      n++;
      const k = 0.35 + 0.65 * (1 - d / radius);
      m.damage(amount * k, m.node(3, new Vector3()), new Vector3().subVectors(m.pos, pos).normalize(), method, 400);
      if (method === 'rupture' && m.alive) m.stun(false);
    }
    return n;
  }
}
