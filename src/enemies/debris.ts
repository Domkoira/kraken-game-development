/**
 * Loose objects: barrels, crates, powder kegs and fallen masts. All of them float, can be grabbed,
 * and can be thrown at something. Kegs are the pirates' answer to a Kraken hiding below.
 */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Object3D, Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, rng, vrng } from '../core/math';
import { inMedium } from '../render/medium';
import { seaHeight } from '../world/waves';
import type { Ship } from './ship';
import { barrelGeometry, crateGeometry } from './shipGeometry';

export type DebrisKind = 'barrel' | 'crate' | 'keg' | 'mast';

export interface Loose {
  kind: DebrisKind;
  pos: Vector3;
  prev: Vector3;
  vel: Vector3;
  quat: Quaternion;
  ang: Vector3;
  radius: number;
  scale: number;
  age: number;
  life: number;
  held: boolean;
  /** Seconds since the Kraken threw it, or -1. */
  thrown: number;
  /** Fuse remaining, or -1 when inert. */
  fuse: number;
  /** Size of a keg's charge. 1 is a full barrel of powder. */
  charge: number;
  owner: Ship | null;
  dead: boolean;
  object: Object3D | null;
  half: number;
  wet: boolean;
  /** Objects already struck by this throw. */
  struck: Set<unknown>;
}

const CAP = 64;
export const kegRadius = (charge: number): number => 11.5 * (0.45 + 0.55 * charge);

const M = new Matrix4();
const S = new Vector3();
const DQ = new Quaternion();
const A = new Vector3();
const B = new Vector3();
const Y = new Vector3(0, 1, 0);

export class Debris {
  readonly items: Loose[] = [];
  readonly group = new Group();
  private readonly meshes: Record<'barrel' | 'crate' | 'keg', InstancedMesh>;

  constructor(private readonly ctx: Ctx) {
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }), { key: 'plain' });
    const make = (g: ReturnType<typeof crateGeometry>): InstancedMesh => {
      const m = new InstancedMesh(g, mat, CAP);
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      m.castShadow = true;
      this.group.add(m);
      return m;
    };
    this.meshes = { barrel: make(barrelGeometry(false)), crate: make(crateGeometry()), keg: make(barrelGeometry(true)) };
    ctx.world.scene.add(this.group);
  }

  clear(): void {
    for (const d of this.items) d.object?.removeFromParent();
    this.items.length = 0;
  }

  private make(kind: DebrisKind, pos: Vector3, vel: Vector3, scale: number): Loose {
    const d: Loose = {
      kind, pos: pos.clone(), prev: pos.clone(), vel: vel.clone(), quat: new Quaternion().setFromAxisAngle(vrng.dir(A), vrng.range(0, 6)),
      ang: vrng.dir(new Vector3()).multiplyScalar(vrng.range(1, 5)), radius: 1.1 * scale, scale, age: 0, life: 46, held: false, thrown: -1,
      fuse: -1, charge: 1, owner: null, dead: false, object: null, half: 0, wet: pos.y < seaHeight(pos.x, pos.z), struck: new Set(),
    };
    this.items.push(d);
    return d;
  }

  toss(kind: 'barrel' | 'crate' | 'keg', pos: Vector3, vel: Vector3, scale = 1): Loose | null {
    let n = 0;
    for (const d of this.items) if (d.kind === kind) n++;
    if (n >= CAP) return null;
    const d = this.make(kind, pos, vel, kind === 'crate' ? scale * vrng.range(0.85, 1.25) : scale);
    if (scale < 0.5) d.life = 6;
    return d;
  }

  /** A lit keg rolled over the side. */
  dropKeg(from: Ship, pos: Vector3, vel: Vector3, fuse: number, charge = 1): void {
    const d = this.toss('keg', pos, vel, 0.55 + 0.6 * charge);
    if (!d) return;
    d.fuse = fuse;
    d.charge = charge;
    d.owner = from;
    this.ctx.events.emit('kegDrop', { pos: d.pos });
  }

  adoptMast(obj: Object3D, length: number, vel: Vector3): void {
    this.ctx.world.scene.attach(obj);
    obj.matrixAutoUpdate = false;
    const pos = A.set(0, length * 0.42, 0).applyQuaternion(obj.quaternion).add(obj.position);
    const d = this.make('mast', pos, B.copy(vel).multiplyScalar(0.5), 1);
    d.quat.copy(obj.quaternion);
    d.ang.multiplyScalar(0.15);
    d.object = obj;
    d.half = length * 0.42;
    d.radius = 1.6;
    d.life = 34;
  }

  /** Give a held item back to physics with a velocity. */
  launch(d: Loose, vel: Vector3): void {
    d.held = false;
    d.vel.copy(vel);
    d.thrown = 0;
    d.struck.clear();
    vrng.dir(d.ang).multiplyScalar(d.kind === 'mast' ? 2.5 : 9);
    d.age = Math.min(d.age, d.life - 12);
  }

  explode(d: Loose): void {
    if (d.dead) return;
    d.dead = true;
    const { fx, events, fleet, mosas, vitals, kraken } = this.ctx;
    const thrown = d.thrown >= 0;
    const under = d.pos.y < seaHeight(d.pos.x, d.pos.z) - 1;
    const R = kegRadius(d.charge);
    fx.explosion(d.pos, 0.55 + 1.2 * d.charge);
    fx.shake(0.15 + 0.25 * d.charge, d.pos);
    events.emit('explosion', { pos: d.pos.clone(), size: 0.6 + 1.1 * d.charge, under });
    // Friendly to nobody.
    if (!thrown) {
      const dist = kraken.center(A).distanceTo(d.pos);
      if (dist < R + 2) vitals.damage(24 * d.charge * clamp(1.25 - dist / (R + 2), 0.25, 1) * this.ctx.tuning.damage, d.pos, 'keg');
    }
    fleet.blast(d.pos, R, (thrown ? 110 : 26) * d.charge, thrown ? 'keg' : 'friendly', thrown);
    mosas.blast(d.pos, R + 2, (thrown ? 90 : 45) * d.charge, 'keg');
    this.rattle(d.pos, R);
  }

  /** An explosion among the flotsam: everything jumps, and other kegs catch. */
  rattle(pos: Vector3, R: number): void {
    for (const o of this.items) {
      if (o.dead || o.held) continue;
      const q = o.pos.distanceTo(pos);
      if (q > R) continue;
      if (o.kind === 'keg' && o.fuse !== 0) o.fuse = Math.min(o.fuse < 0 ? 9 : o.fuse, 0.12 + q * 0.02);
      A.subVectors(o.pos, pos).normalize();
      o.vel.addScaledVector(A, (1 - q / R) * 26);
    }
  }

  step(dt: number): void {
    const { fx, fleet, mosas, world, kraken } = this.ctx;
    for (const d of this.items) {
      if (d.dead) continue;
      d.prev.copy(d.pos);
      d.age += dt;
      if (d.fuse >= 0) {
        d.fuse -= dt * (d.held ? 0.35 : 1);
        if (d.fuse <= 0) {
          d.fuse = 0;
          this.explode(d);
          continue;
        }
      }
      if (d.held) continue;
      const surf = seaHeight(d.pos.x, d.pos.z);
      const depth = surf - d.pos.y;
      const sinking = d.age > d.life - 6 || (d.kind === 'keg' && d.fuse >= 0);
      if (depth > -d.radius * 0.5) {
        if (!d.wet) {
          d.wet = true;
          if (d.vel.y < -5) fx.splash(d.pos, clamp(-d.vel.y * 0.07 * (1 + d.half * 0.06), 0.5, 2.6));
        }
        const thrownFast = d.thrown >= 0 && d.vel.lengthSq() > 200;
        d.vel.multiplyScalar(Math.exp(-(thrownFast ? 0.9 : 1.9) * dt));
        d.ang.multiplyScalar(Math.exp(-1.6 * dt));
        const lift = d.kind === 'keg' && d.fuse >= 0 && d.thrown < 0 ? -13 : sinking ? -2.6 : clamp(depth / d.radius, -0.5, 1.4) * 14 - 3;
        d.vel.y += lift * dt;
      } else {
        d.wet = false;
        d.vel.y -= (d.thrown >= 0 ? 12 : 16) * dt;
      }
      d.pos.addScaledVector(d.vel, dt);
      DQ.set(d.ang.x * dt * 0.5, d.ang.y * dt * 0.5, d.ang.z * dt * 0.5, 1).normalize();
      d.quat.premultiply(DQ).normalize();
      if (d.kind === 'mast') {
        // A fallen spar settles flat on the water.
        A.copy(Y).applyQuaternion(d.quat);
        d.ang.x += -A.z * A.y * 1.4 * dt;
        d.ang.z += A.x * A.y * 1.4 * dt;
      }
      const floor = world.terrain.height(d.pos.x, d.pos.z) + d.radius * 0.8;
      if (d.pos.y < floor) {
        d.pos.y = floor;
        d.vel.multiplyScalar(0.8);
        d.vel.y = Math.abs(d.vel.y) * 0.25;
        if (d.kind !== 'keg') d.age = Math.max(d.age, d.life - 1.5);
      }
      if (d.thrown >= 0) {
        d.thrown += dt;
        const speed = d.vel.length();
        if (speed < 9) d.thrown = -1;
        else {
          if (d.fuse >= 0 || d.kind === 'keg') fx.fuse(d.pos);
          this.impact(d, speed, fleet, mosas);
        }
      } else if (d.fuse >= 0) {
        if (vrng.chance(dt * 22)) fx.fuse(d.pos);
      } else if (kraken.body.speed > 6) {
        // The Kraken shoulders flotsam aside.
        A.subVectors(d.pos, kraken.body.pos);
        const q = A.length();
        if (q < 6.5 && q > 0.1) d.vel.addScaledVector(A, ((6.5 - q) / q) * 9 * dt);
      }
      if (d.age > d.life) d.dead = true;
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (!this.items[i].dead) continue;
      this.items[i].object?.removeFromParent();
      this.items.splice(i, 1);
    }
  }

  private impact(d: Loose, speed: number, fleet: Ctx['fleet'], mosas: Ctx['mosas']): void {
    const base = d.kind === 'mast' ? 58 : d.kind === 'crate' ? 26 : 22;
    if (this.ctx.powder.touch(d.prev, d.pos, d.radius + 0.3)) {
      if (d.kind === 'keg') this.explode(d);
      else this.shatter(d);
      return;
    }
    for (const s of fleet.ships) {
      if (!s.solid || d.struck.has(s) || s.pos.distanceTo(d.pos) > s.radius + d.half + 4) continue;
      if (!s.sweep(d.prev, d.pos, d.radius + 0.5, A)) continue;
      d.struck.add(s);
      if (d.kind === 'keg') {
        this.explode(d);
        return;
      }
      B.copy(d.vel).normalize();
      s.hit({ pos: A.clone(), dir: B.clone(), amount: base * clamp(speed / 48, 0.4, 1.3) * this.ctx.stats.throwPower, impulse: d.kind === 'mast' ? 420 : 150, method: 'throw', heavy: true });
      this.ctx.fx.woodBurst(A, B, 1.3);
      this.ctx.hitstop(0.045);
      this.shatter(d);
      return;
    }
    const m = mosas.sweep(d.prev, d.pos, d.radius + 1.2);
    if (m && !d.struck.has(m)) {
      d.struck.add(m);
      if (d.kind === 'keg') this.explode(d);
      else {
        mosas.hurt(m, base * 1.3, d.pos, B.copy(d.vel).normalize(), 'throw', 45);
        this.shatter(d);
      }
    }
  }

  private shatter(d: Loose): void {
    if (d.kind === 'mast') {
      d.vel.multiplyScalar(-0.2);
      d.thrown = -1;
      return;
    }
    d.dead = true;
    this.ctx.fx.splinters.burst(d.pos, B.copy(d.vel).normalize().negate(), 9, 12, 1);
  }

  /** Crush an item in the grip. */
  crush(d: Loose): void {
    if (d.kind === 'keg') {
      this.explode(d);
      return;
    }
    this.ctx.fx.splinters.burst(d.pos, Y, 12, 11, 1.1);
    d.dead = true;
  }

  /** Drifting flotsam scattered around the arena at the start of a wave. */
  scatter(n: number, r0: number, r1: number): void {
    for (let i = 0; i < n; i++) {
      const a = rng.range(0, Math.PI * 2), r = rng.range(r0, r1);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const d = this.toss(rng.chance(0.55) ? 'barrel' : 'crate', A.set(x, seaHeight(x, z), z), B.set(0, 0, 0));
      if (d) d.life = 150;
    }
  }

  present(): void {
    const n = { barrel: 0, crate: 0, keg: 0 };
    for (const d of this.items) {
      const k = Math.min(1, (d.life - d.age) / 1.5);
      if (d.kind === 'mast') {
        const o = d.object!;
        A.set(0, -d.half, 0).applyQuaternion(d.quat).add(d.pos);
        o.matrix.compose(A, d.quat, S.setScalar(Math.max(k, 0.01)));
        o.matrixWorldNeedsUpdate = true;
        continue;
      }
      const m = this.meshes[d.kind];
      m.setMatrixAt(n[d.kind]++, M.compose(d.pos, d.quat, S.setScalar(d.scale * Math.max(k, 0.01))));
    }
    for (const k of ['barrel', 'crate', 'keg'] as const) {
      this.meshes[k].count = n[k];
      this.meshes[k].instanceMatrix.needsUpdate = true;
    }
  }
}
