/**
 * The Mosasaurus. Where ships are a siege, this is a duel: it circles at the edge of sight, commits
 * to a charge it cannot steer well, and is wide open if you punish the wind-up or step aside. Left
 * alone it will also happily ram a ship if you put one in the way.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { clamp, closestOnSegment, damp, rng, saturate, smoothstep, UP, vrng } from '../core/math';
import { ARENA_R } from '../world/terrain';
import { seaHeight } from '../world/waves';
import { bodyRadius, MosaModel, SPINE } from './mosaModel';

export type MosaState = 'patrol' | 'stalk' | 'windup' | 'charge' | 'retreat' | 'stunned' | 'held' | 'thrown' | 'dead';

const SEG_LEN = 1.24;
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const HEAD = new Vector3();

export class Mosa {
  readonly pos = new Vector3();
  readonly dir = new Vector3(0, 0, 1);
  /** Spine nodes and their previous positions, head first. */
  readonly p = new Float32Array(SPINE * 3);
  readonly o = new Float32Array(SPINE * 3);
  readonly model: MosaModel;
  state: MosaState = 'patrol';
  t = 0;
  speed = 9;
  hp: number;
  readonly maxHp: number;
  poise: number;
  readonly maxPoise: number;
  readonly scale: number;
  /** Where the arms hold it. */
  readonly grip = new Vector3();
  gone = false;
  hitFlash = 0;
  gape = 0;
  private roll = 0;
  private wantRoll = 0;
  private phase = rng.range(0, 6);
  private orbit = rng.sign();
  private readonly wander = new Vector3();
  private readonly aim = new Vector3(0, 0, 1);
  private bitten = false;
  private stalkFor = 2;
  private volley = 0;
  private seen = false;
  private invuln = 0;
  private bleedT = 0;
  private readonly smooth = new Float32Array(SPINE * 3);

  constructor(private readonly ctx: Ctx, readonly alpha: boolean, x: number, y: number, z: number) {
    this.scale = alpha ? 1.62 : 1;
    this.maxHp = this.hp = (alpha ? 1350 : 260) * ctx.tuning.hull;
    this.maxPoise = this.poise = alpha ? 230 : 92;
    this.model = new MosaModel(this.scale, alpha);
    ctx.world.scene.add(this.model.root);
    this.pos.set(x, y, z);
    this.dir.set(-x, 0, -z).normalize();
    for (let i = 0; i < SPINE; i++) {
      this.p[i * 3] = x - this.dir.x * i * SEG_LEN * this.scale;
      this.p[i * 3 + 1] = y;
      this.p[i * 3 + 2] = z - this.dir.z * i * SEG_LEN * this.scale;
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
  node(i: number, out: Vector3): Vector3 {
    return out.set(this.p[i * 3], this.p[i * 3 + 1], this.p[i * 3 + 2]);
  }
  /** Where the teeth are. */
  jaws(out: Vector3): Vector3 {
    return out.copy(this.pos).addScaledVector(this.dir, 2.6 * this.scale);
  }

  private go(s: MosaState): void {
    this.state = s;
    this.t = 0;
  }

  private roam(): void {
    const a = rng.range(0, Math.PI * 2), r = rng.range(50, 150);
    this.wander.set(Math.cos(a) * r, rng.range(-30, -14), Math.sin(a) * r);
  }

  step(dt: number): void {
    const { ctx } = this;
    this.t += dt;
    this.invuln = Math.max(0, this.invuln - dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt * 5);
    const k = ctx.kraken.body;
    A.subVectors(k.pos, this.pos);
    const dist = A.length();
    let limp = false, turn = 1.5, want = 9, jaw = 0.06;
    this.wantRoll = 0;
    const rage = ctx.tuning.hunt * (this.alpha && this.hp < this.maxHp * 0.5 ? 1.35 : 1);

    switch (this.state) {
      case 'patrol':
        A.subVectors(this.wander, this.pos);
        if (A.length() < 16) this.roam();
        this.steer(A.normalize(), 0.9, dt);
        want = 9.5;
        if (dist < 105 && !ctx.vitals.dead && this.t > 1.2) {
          this.go('stalk');
          this.stalkFor = rng.range(1.6, 2.6);
          if (!this.seen) ctx.events.emit('mosaRoar', { pos: this.pos.clone(), alpha: this.alpha });
          this.seen = true;
        }
        break;

      case 'stalk': {
        // Spiral in at the limit of vision, slightly below, keeping the flank toward you.
        const R = this.alpha ? 40 : 33;
        A.y += -3.5;
        const flat = Math.max(1, Math.hypot(A.x, A.z));
        const rad = clamp((flat - R) / 14, -1, 1);
        B.set((A.z / flat) * this.orbit + (A.x / flat) * rad, clamp(A.y / 22, -0.7, 0.7), (-A.x / flat) * this.orbit + (A.z / flat) * rad).normalize();
        this.steer(B, 1.9, dt);
        want = dist > 60 ? 27 : 19;
        if (ctx.vitals.dead) this.go('patrol');
        else if (this.t > this.stalkFor / rage && dist < 62 && this.pack()) {
          this.go('windup');
          ctx.events.emit('mosaTelegraph', { pos: this.pos.clone(), alpha: this.alpha });
        } else if (dist > 135) this.go('patrol');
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
        const d = (this.alpha ? 0.62 : 0.8) / Math.sqrt(rage);
        if (this.t > d) {
          this.go('charge');
          this.bitten = false;
          this.speed = 20;
        }
        break;
      }

      case 'charge': {
        this.lead(0.18, B);
        B.sub(this.pos).normalize();
        this.steer(B, this.alpha ? 1.05 : 0.8, dt);
        want = this.alpha ? 52 : 46;
        turn = 7;
        jaw = 1;
        this.jaws(HEAD);
        ctx.fx.bubbles(HEAD, 1, 1.2);
        if (!this.bitten && !ctx.vitals.dead) this.bite();
        this.ramShips();
        const past = A.dot(this.dir) < -4;
        if (this.state === 'charge' && (this.t > 1.5 || (past && this.t > 0.35))) {
          this.go('retreat');
          if (this.volley > 0) this.volley--;
          else this.volley = this.alpha ? rng.int(1, 2) : rng.chance(0.3 * rage) ? 1 : 0;
        }
        break;
      }

      case 'retreat': {
        B.copy(this.dir);
        if (this.t > 0.35) {
          // Peel off to one side and down.
          B.set(-A.x, -9, -A.z).normalize().multiplyScalar(0.6);
          B.x += this.dir.z * this.orbit * 0.7;
          B.z += -this.dir.x * this.orbit * 0.7;
          B.normalize();
        }
        this.steer(B, 1.7, dt);
        want = 25;
        const rest = this.volley > 0 ? 0.75 : this.alpha ? 1.3 : 1.9;
        if (this.t > rest / rage) {
          this.go('stalk');
          this.stalkFor = this.volley > 0 ? 0.35 : rng.range(1.2, 2.6);
          if (rng.chance(0.4)) this.orbit *= -1;
        }
        break;
      }

      case 'stunned':
        limp = true;
        this.wantRoll = 2.5;
        jaw = 0.5;
        if (this.t > (this.alpha ? 2.7 : 3.6)) {
          this.poise = this.maxPoise;
          this.go('retreat');
          this.recover();
        }
        break;

      case 'held':
        limp = true;
        this.wantRoll = 1.2 + Math.sin(this.t * 5) * 0.8;
        jaw = 0.5 + 0.5 * Math.sin(this.t * 13);
        break;

      case 'thrown':
        limp = true;
        this.wantRoll = this.t * 4;
        this.flying(dt);
        if (this.t > 1.5) {
          this.go('stunned');
          this.t = 1.4;
        }
        break;

      case 'dead':
        limp = true;
        this.wantRoll = Math.PI;
        jaw = 0.65;
        if (this.t > 16) this.gone = true;
        break;
    }

    if (limp) this.dangle(dt);
    else {
      this.speed = damp(this.speed, want, turn, dt);
      this.avoid(dt);
      this.pos.addScaledVector(this.dir, this.speed * dt);
      this.follow();
    }
    this.gape = damp(this.gape, jaw, 13, dt);
    this.roll = damp(this.roll, this.wantRoll, this.state === 'dead' ? 1 : 4, dt);
    this.phase += dt * (3.2 + Math.abs(this.speed) * 0.42 + (this.state === 'held' ? 14 : 0));
    if (this.hp < this.maxHp * 0.5 && this.state !== 'dead') {
      this.bleedT += dt;
      if (this.bleedT > 0.3) {
        this.bleedT = 0;
        ctx.fx.blood(this.node(5, B), 0.3);
      }
    }
  }

  /** Several hunters take turns. */
  private pack(): boolean {
    for (const m of this.ctx.mosas.list) if (m !== this && (m.state === 'windup' || m.state === 'charge')) return false;
    return !this.ctx.kraken.body.airborne;
  }

  private lead(t: number, out: Vector3): Vector3 {
    const k = this.ctx.kraken;
    k.center(out).addScaledVector(k.body.vel, t);
    out.y = Math.min(out.y, seaHeight(out.x, out.z) - 1.2);
    return out;
  }

  private steer(to: Vector3, rate: number, dt: number): void {
    // Rotate toward the goal at a limited rate so momentum reads in the turn.
    const ang = Math.acos(clamp(this.dir.dot(to), -1, 1));
    if (ang < 1e-3) return;
    const k = Math.min(1, (rate * dt) / ang);
    this.dir.lerp(to, k);
    if (this.dir.lengthSq() < 1e-4) this.dir.set(to.z, to.y, -to.x);
    this.dir.normalize();
  }

  private avoid(dt: number): void {
    const { world } = this.ctx;
    const y = this.pos.y;
    const floor = world.terrain.height(this.pos.x + this.dir.x * 9, this.pos.z + this.dir.z * 9) + 4.5 * this.scale;
    if (y < floor) this.dir.y += (floor - y) * 0.35 * dt * 4;
    const ceil = seaHeight(this.pos.x, this.pos.z) - 1.5 * this.scale;
    if (y > ceil - 2 && this.dir.y > 0) this.dir.y *= Math.exp(-9 * dt);
    if (y > ceil) this.pos.y = damp(y, ceil, 9, dt);
    for (const s of world.props.solids) {
      const r = s.r + 5 * this.scale;
      const d2 = this.pos.distanceToSquared(s.c);
      if (d2 > r * r) continue;
      D.subVectors(this.pos, s.c).normalize();
      this.dir.addScaledVector(D, dt * 7);
      const d = Math.sqrt(d2), hard = s.r + 2 * this.scale;
      if (d < hard) this.pos.addScaledVector(D, hard - d);
      if (this.state === 'charge' && d < s.r + 3 && this.t > 0.2) {
        // Dodged into a rock: your win.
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
  private follow(): void {
    const { p, o } = this;
    o.set(p);
    p[0] = this.pos.x; p[1] = this.pos.y; p[2] = this.pos.z;
    const L = SEG_LEN * this.scale;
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
  }

  /** Limp, held or dead: a rope of heavy vertebrae in water. */
  private dangle(dt: number): void {
    const { p, o } = this;
    const pin = this.state === 'held' ? 5 : -1;
    const surf = seaHeight(this.pos.x, this.pos.z);
    const drag = Math.exp(-(this.state === 'thrown' ? 0.5 : 2.4) * dt);
    const thrash = this.state === 'held' ? 26 : this.state === 'stunned' ? 3 : 0;
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3;
      const vx = (p[j] - o[j]) * drag, vy = (p[j + 1] - o[j + 1]) * drag, vz = (p[j + 2] - o[j + 2]) * drag;
      o[j] = p[j]; o[j + 1] = p[j + 1]; o[j + 2] = p[j + 2];
      const wet = p[j + 1] < surf - 0.5;
      const sink = this.state === 'dead' ? (this.t < 3.5 ? 0.4 : -1.6) : 0;
      const g = wet ? sink : -14;
      const w = Math.sin(this.phase * 1.6 - i * 0.7) * thrash;
      p[j] += vx + this.dir.z * w * dt * dt;
      p[j + 1] += vy + g * dt * dt;
      p[j + 2] += vz - this.dir.x * w * dt * dt;
    }
    if (pin >= 0) {
      p[pin * 3] = this.grip.x; p[pin * 3 + 1] = this.grip.y; p[pin * 3 + 2] = this.grip.z;
    }
    const L = SEG_LEN * this.scale;
    for (let it = 0; it < 3; it++) {
      for (let i = 1; i < SPINE; i++) {
        const j = i * 3;
        const dx = p[j] - p[j - 3], dy = p[j + 1] - p[j - 2], dz = p[j + 2] - p[j - 1];
        const d = Math.hypot(dx, dy, dz) || 1;
        const e = (d - L) / d;
        const wa = i - 1 === pin ? 0 : i === pin ? 1 : 0.5, wb = 1 - wa;
        p[j - 3] += dx * e * wa; p[j - 2] += dy * e * wa; p[j - 1] += dz * e * wa;
        p[j] -= dx * e * wb; p[j + 1] -= dy * e * wb; p[j + 2] -= dz * e * wb;
      }
    }
    const h = this.ctx.world.terrain;
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3, f = h.height(p[j], p[j + 2]) + 1;
      if (p[j + 1] < f) {
        p[j + 1] = f;
        o[j] = p[j]; o[j + 2] = p[j + 2];
      }
    }
    this.pos.set(p[0], p[1], p[2]);
    A.set(p[0] - p[3], p[1] - p[4], p[2] - p[5]);
    if (A.lengthSq() > 0.01) this.dir.copy(A.normalize());
  }

  private recover(): void {
    this.speed = 12;
    this.orbit = rng.sign();
  }

  private bite(): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    B.copy(k.pos).addScaledVector(k.axis, -2);
    C.copy(k.pos).addScaledVector(k.axis, 8.5);
    closestOnSegment(HEAD, B, C, D);
    const d = D.distanceTo(HEAD);
    const verdict = ctx.guard.blockBite(HEAD, this.dir, d);
    if (verdict) {
      this.bitten = true;
      if (verdict === 'perfect') {
        this.stun(true);
        k.vel.addScaledVector(this.dir, 7);
      } else {
        ctx.vitals.damage((this.alpha ? 26 : 17) * 0.2 * ctx.tuning.damage, HEAD, 'bite', true);
        k.vel.addScaledVector(this.dir, 15);
        this.go('retreat');
        this.poise -= 18;
      }
      ctx.events.emit('mosaBite', { pos: HEAD.clone(), hit: false });
      return;
    }
    if (d > 3.1 + 1.3 * this.scale) return;
    if (!ctx.vitals.damage((this.alpha ? 26 : 17) * ctx.tuning.damage, HEAD, 'bite')) return;
    this.bitten = true;
    ctx.events.emit('mosaBite', { pos: HEAD.clone(), hit: true });
    ctx.fx.blood(D, 2);
    ctx.fx.shake(0.55);
    ctx.hitstop(0.07);
    k.vel.addScaledVector(this.dir, 24);
    this.gape = 0;
    this.go('retreat');
  }

  private ramShips(): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.alive || s.pos.distanceTo(this.pos) > s.radius + 5) continue;
      B.copy(this.pos).addScaledVector(this.dir, -2);
      if (!s.sweep(B, HEAD, 0.7 * this.scale, C)) continue;
      s.hit({ pos: C.clone(), dir: this.dir.clone(), amount: this.alpha ? 120 : 62, impulse: 420 * this.scale, method: 'mosasaur', heavy: true });
      this.ctx.fx.woodBurst(C, this.dir, 1.8);
      this.ctx.fx.shake(0.4, C);
      this.stun(true);
      return;
    }
  }

  /** Thrown by the Kraken: a living projectile. */
  private flying(dt: number): void {
    B.copy(this.pos);
    C.set((this.p[0] - this.o[0]) / dt, (this.p[1] - this.o[1]) / dt, (this.p[2] - this.o[2]) / dt);
    const v = C.length();
    if (v < 10) return;
    for (const s of this.ctx.fleet.ships) {
      if (!s.alive || s.pos.distanceTo(this.pos) > s.radius + 8) continue;
      for (let i = 0; i < SPINE; i += 3) {
        this.node(i, A);
        if (!s.sweep(A, D.copy(A).addScaledVector(C, dt), 1.4 * this.scale, HEAD)) continue;
        const dir = C.clone().normalize();
        s.hit({ pos: HEAD.clone(), dir, amount: 135 * this.scale * this.ctx.stats.throwPower, impulse: 900, method: 'throw', heavy: true });
        this.ctx.fx.woodBurst(HEAD, dir, 2.2);
        this.ctx.fx.shake(0.55, HEAD);
        this.ctx.hitstop(0.09);
        this.ctx.mosas.hurt(this, 90, HEAD.clone(), dir, 'throw', 0);
        this.go(this.state === 'dead' ? 'dead' : 'stunned');
        return;
      }
    }
  }

  stun(counter: boolean): void {
    if (this.state === 'dead' || this.helpless) return;
    this.o.set(this.p);
    this.go('stunned');
    this.poise = 0;
    this.ctx.events.emit('mosaStun', { pos: this.pos.clone(), counter });
    this.ctx.fx.parryRing(this.jaws(B), 1.1);
  }

  hold(): void {
    this.go('held');
    this.node(5, this.grip);
  }
  release(vel: Vector3 | null): void {
    if (this.state !== 'held') return;
    if (vel) {
      const dt = 1 / 90;
      for (let i = 0; i < SPINE * 3; i += 3) {
        this.o[i] = this.p[i] - vel.x * dt;
        this.o[i + 1] = this.p[i + 1] - vel.y * dt;
        this.o[i + 2] = this.p[i + 2] - vel.z * dt;
      }
      this.go('thrown');
    } else {
      this.go('stunned');
      this.t = this.alpha ? 1.8 : 2.4;
    }
  }

  damage(amount: number, pos: Vector3, dir: Vector3, method: KillMethod, poise: number): void {
    if (this.state === 'dead') return;
    const { ctx } = this;
    const open = this.helpless;
    const dmg = amount * (open ? 1.5 : 1);
    this.hp -= dmg;
    this.hitFlash = 1;
    ctx.fx.blood(pos, clamp(dmg / 26, 0.5, 2.2));
    ctx.events.emit('mosaHurt', { pos: pos.clone() });
    for (let i = 0; i < SPINE; i++) {
      const j = i * 3;
      const w = saturate(1 - Math.hypot(this.p[j] - pos.x, this.p[j + 1] - pos.y, this.p[j + 2] - pos.z) / 7) * 0.5;
      if (open) {
        this.o[j] -= dir.x * w; this.o[j + 1] -= dir.y * w; this.o[j + 2] -= dir.z * w;
      }
    }
    if (this.hp <= 0) {
      this.o.set(this.p);
      this.go('dead');
      ctx.fx.blood(this.node(4, B), 4);
      ctx.events.emit('mosaKilled', { pos: this.pos.clone(), alpha: this.alpha, method });
      return;
    }
    if (open || this.invuln > 0) return;
    if (poise > 0 && (this.state === 'windup' || this.state === 'charge')) {
      // Caught mid-lunge. The Alpha takes two.
      this.poise -= poise * (this.alpha ? 2.2 : 9);
    } else this.poise -= poise;
    if (this.poise <= 0) this.stun(this.state === 'windup' || this.state === 'charge');
    else if (this.state === 'patrol') this.go('stalk');
  }

  present(dt: number): void {
    // Lateral undulation is added for display; collision keeps the clean spine.
    const { p, smooth } = this;
    const live = !this.helpless && this.state !== 'dead';
    const amp = live ? clamp(0.25 + Math.abs(this.speed) * 0.024, 0, 1.15) * this.scale : 0;
    const coil = this.state === 'windup' ? smoothstep(0, 0.5, this.t) * 1.6 * this.scale : 0;
    A.crossVectors(UP, this.dir).normalize();
    for (let i = 0; i < SPINE; i++) {
      const s = i / (SPINE - 1), j = i * 3;
      const w = Math.sin(this.phase - s * 5.2) * amp * (0.06 + s * s * 1.5) + Math.sin(s * 6.8) * coil * s;
      smooth[j] = p[j] + A.x * w;
      smooth[j + 1] = p[j + 1] + A.y * w;
      smooth[j + 2] = p[j + 2] + A.z * w;
    }
    const m = this.model;
    m.u.uHit.value = this.hitFlash;
    m.u.uRage.value = damp(m.u.uRage.value, this.state === 'windup' || this.state === 'charge' ? 1 : 0, 9, dt);
    m.u.uStun.value = damp(m.u.uStun.value, this.state === 'stunned' ? 1 : 0, 6, dt);
    m.update(smooth, this.state === 'windup' ? this.aim : this.dir, this.roll, this.gape, this.phase * 0.5);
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
      let d = 1e9;
      for (let i = 0; i < SPINE; i += 2) d = Math.min(d, m.node(i, A).distanceTo(pos));
      if (d > radius) continue;
      n++;
      const k = 0.35 + 0.65 * (1 - d / radius);
      m.damage(amount * k, m.node(3, new Vector3()), B.subVectors(m.pos, pos).normalize().clone(), method, 400);
      if (method === 'rupture' && m.alive) m.stun(false);
    }
    return n;
  }
}
