/**
 * Loose objects: barrels, crates, powder kegs, fallen masts, broken timbers and sections of hull, and what
 * lies on the sea floor: guns, anchors and boulders. Each has a real mass. Whatever is in flight, or in the
 * Kraken's grip and moving, hits what it meets with the speed and weight it actually has.
 */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Object3D, Quaternion, Vector3, type BufferGeometry, type Material } from 'three';
import type { Ctx } from '../core/context';
import { AIR_G, blowDamage, reduced, SINK_G, SINK_SPEED, squareness } from '../core/impact';
import { clamp, rng, saturate, UP, vrng } from '../core/math';
import { inMedium } from '../render/medium';
import { boulderMaterial, rockGeometry } from '../world/props';
import { ARENA_R, MAW } from '../world/terrain';
import { seaHeight } from '../world/waves';
import { anchorGeometry, chunkGeometry, gunBarrelGeometry, timberGeometry } from './looseGeometry';
import type { Ship } from './ship';
import { barrelGeometry, crateGeometry } from './shipGeometry';

export type DebrisKind = 'barrel' | 'crate' | 'keg' | 'mast' | 'timber' | 'chunk' | 'cannon' | 'anchor' | 'rock';
export type Stuff = 'wood' | 'stone' | 'iron';

interface Build {
  /** Tonnes at scale 1. */
  mass: number;
  radius: number;
  /** Half the length of its long axis, for things that have one. */
  half: number;
  /** Metres of water that take away most of its speed. */
  glide: number;
  sinks: boolean;
  /** Metres per second of knocks it survives. */
  tough: number;
  life: number;
  cap: number;
  stuff: Stuff;
}

const BUILD: Record<DebrisKind, Build> = {
  barrel: { mass: 0.25, radius: 1.1, half: 0, glide: 42, sinks: false, tough: 0, life: 46, cap: 64, stuff: 'wood' },
  crate: { mass: 0.35, radius: 1.1, half: 0, glide: 40, sinks: false, tough: 0, life: 46, cap: 64, stuff: 'wood' },
  keg: { mass: 0.22, radius: 1.1, half: 0, glide: 42, sinks: false, tough: 0, life: 46, cap: 64, stuff: 'wood' },
  timber: { mass: 1.6, radius: 0.6, half: 3.1, glide: 50, sinks: false, tough: 62, life: 110, cap: 64, stuff: 'wood' },
  mast: { mass: 5, radius: 1.3, half: 7, glide: 62, sinks: false, tough: 190, life: 46, cap: 24, stuff: 'wood' },
  chunk: { mass: 4.6, radius: 1.7, half: 1.7, glide: 46, sinks: true, tough: 84, life: Infinity, cap: 22, stuff: 'wood' },
  cannon: { mass: 2.9, radius: 0.62, half: 1.4, glide: 110, sinks: true, tough: Infinity, life: Infinity, cap: 36, stuff: 'iron' },
  anchor: { mass: 3.8, radius: 0.9, half: 2, glide: 90, sinks: true, tough: Infinity, life: Infinity, cap: 6, stuff: 'iron' },
  // A boulder's scale is its radius in metres.
  rock: { mass: 7.2, radius: 0.94, half: 0, glide: 92, sinks: true, tough: 120, life: Infinity, cap: 42, stuff: 'stone' },
};
/** What the sea floor holds at the start of every wave. */
const BED: [DebrisKind, number][] = [['rock', 28], ['cannon', 9], ['timber', 6], ['chunk', 8], ['anchor', 4]];
const ROCKS = 3;

export interface Loose {
  kind: DebrisKind;
  pos: Vector3;
  prev: Vector3;
  vel: Vector3;
  quat: Quaternion;
  /** Orientation a step ago. */
  turned: Quaternion;
  ang: Vector3;
  mass: number;
  radius: number;
  scale: number;
  half: number;
  glide: number;
  sinks: boolean;
  /** Knocks left in it. */
  tough: number;
  age: number;
  life: number;
  held: boolean;
  /** Seconds since the Kraken let it go, or -1 once it has come to rest. */
  thrown: number;
  /** Fuse remaining, or -1 when inert. */
  fuse: number;
  /** Size of a keg's charge. 1 is a full barrel of powder. */
  charge: number;
  owner: Ship | null;
  dead: boolean;
  object: Object3D | null;
  wet: boolean;
  /** Lying still on the sea floor. */
  asleep: boolean;
  shape: number;
  /** What it has already struck, and when it may strike that again. */
  struck: Map<unknown, number>;
}

export const kegRadius = (charge: number): number => 11.5 * (0.45 + 0.55 * charge);
/** Boulders weigh with the cube of their size; so does everything else, roughly. */
export const looseMass = (kind: DebrisKind, scale: number): number => BUILD[kind].mass * scale * scale * scale;
export const stuffOf = (d: Loose): Stuff => BUILD[d.kind].stuff;

const M = new Matrix4();
const S = new Vector3();
const DQ = new Quaternion();
const A = new Vector3();
const B = new Vector3();
const P0 = new Vector3();
const P1 = new Vector3();
const VEL = new Vector3();
const REL = new Vector3();
const HIT = new Vector3();
const LOC = new Vector3();
const N = new Vector3();
const AX0 = new Vector3();
const AX1 = new Vector3();
/** Below this a keg in the hand only bumps against things. */
const GENTLE = 17;
const POINT = [0];
const SHORT = [-0.85, 0, 0.85];
const LONG = [-0.95, -0.5, 0, 0.5, 0.95];

export class Debris {
  readonly items: Loose[] = [];
  readonly group = new Group();
  private readonly meshes: Record<string, InstancedMesh> = {};
  private readonly count: Record<string, number> = {};
  private clock = 0;

  constructor(private readonly ctx: Ctx) {
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }), { key: 'plain' });
    const make = (name: string, g: BufferGeometry, m: Material, cap: number, shadow: boolean): void => {
      const im = new InstancedMesh(g, m, cap);
      im.instanceMatrix.setUsage(DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      im.castShadow = shadow;
      this.group.add(im);
      this.meshes[name] = im;
      this.count[name] = 0;
    };
    make('barrel', barrelGeometry(false), mat, BUILD.barrel.cap, true);
    make('crate', crateGeometry(), mat, BUILD.crate.cap, true);
    make('keg', barrelGeometry(true), mat, BUILD.keg.cap, true);
    make('timber', timberGeometry(), mat, BUILD.timber.cap, true);
    make('chunk', chunkGeometry(), mat, BUILD.chunk.cap, true);
    make('cannon', gunBarrelGeometry(), mat, BUILD.cannon.cap, true);
    make('anchor', anchorGeometry(), mat, BUILD.anchor.cap, true);
    const stone = boulderMaterial();
    for (let i = 0; i < ROCKS; i++) make(`rock${i}`, rockGeometry([3.1, 6.4, 14.2][i], 5, [0.5, 0.62, 0.42][i]), stone, BUILD.rock.cap, true);
    ctx.world.scene.add(this.group);
  }

  clear(): void {
    for (const d of this.items) d.object?.removeFromParent();
    this.items.length = 0;
  }

  private make(kind: DebrisKind, pos: Vector3, vel: Vector3, scale: number): Loose {
    const b = BUILD[kind];
    const d: Loose = {
      kind, pos: pos.clone(), prev: pos.clone(), vel: vel.clone(), quat: new Quaternion().setFromAxisAngle(vrng.dir(A), vrng.range(0, 6)),
      turned: new Quaternion(), ang: vrng.dir(new Vector3()).multiplyScalar(vrng.range(1, 5) / (1 + b.mass * 0.4)),
      mass: looseMass(kind, scale), radius: b.radius * scale, half: b.half * scale, glide: b.glide, sinks: b.sinks, tough: b.tough * Math.min(1.6, scale), scale,
      age: 0, life: b.life, held: false, thrown: -1, fuse: -1, charge: 1, owner: null, dead: false, object: null, wet: pos.y < seaHeight(pos.x, pos.z),
      asleep: false, shape: vrng.int(0, ROCKS - 1), struck: new Map(),
    };
    d.turned.copy(d.quat);
    this.items.push(d);
    return d;
  }

  /** Make room for one more of a kind, at the cost of the oldest nobody is using. */
  private room(kind: DebrisKind): boolean {
    let n = 0, old: Loose | null = null;
    for (const d of this.items) {
      if (d.kind !== kind || d.dead) continue;
      n++;
      if (!d.held && d.thrown < 0 && d.fuse < 0 && (!old || d.age > old.age)) old = d;
    }
    if (n < BUILD[kind].cap) return true;
    if (!old || kind === 'keg') return false;
    old.dead = true;
    old.object?.removeFromParent();
    this.items.splice(this.items.indexOf(old), 1);
    return true;
  }

  toss(kind: Exclude<DebrisKind, 'mast'>, pos: Vector3, vel: Vector3, scale = 1): Loose | null {
    if (!this.room(kind)) return null;
    const d = this.make(kind, pos, vel, kind === 'crate' ? scale * vrng.range(0.85, 1.25) : scale);
    if (kind !== 'rock' && scale < 0.5) d.life = 6;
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

  adoptMast(obj: Object3D, length: number, vel: Vector3): Loose {
    this.room('mast');
    this.ctx.world.scene.attach(obj);
    obj.matrixAutoUpdate = false;
    const pos = A.set(0, length * 0.42, 0).applyQuaternion(obj.quaternion).add(obj.position);
    const d = this.make('mast', pos, B.copy(vel), 1);
    d.quat.copy(obj.quaternion);
    d.turned.copy(d.quat);
    d.ang.multiplyScalar(0.15);
    d.object = obj;
    d.half = length * 0.42;
    d.mass = length * 0.24;
    return d;
  }

  /** Give a held item back to physics with a velocity. */
  launch(d: Loose, vel: Vector3, spin = 1): void {
    d.held = false;
    d.asleep = false;
    d.vel.copy(vel);
    d.thrown = 0;
    d.struck.clear();
    if (d.half > 0) {
      // Long things go end over end.
      d.ang.crossVectors(UP, vel).normalize().multiplyScalar((d.half > 5 ? 2.6 : 5) * spin).addScaledVector(vrng.dir(A), 0.4);
    } else vrng.dir(d.ang).multiplyScalar((d.mass > 4 ? 2.4 : 9) * spin);
    d.age = Math.min(d.age, d.life - 12);
  }

  /** Opened its grip and let it go, at whatever speed it had. */
  let(d: Loose, vel: Vector3): void {
    d.held = false;
    d.asleep = false;
    d.vel.copy(vel).clampLength(0, 45);
    d.thrown = 0;
    d.struck.clear();
  }

  // ---------------------------------------------------------------- powder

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
  rattle(pos: Vector3, R: number, force = 1): void {
    for (const o of this.items) {
      if (o.dead || o.held) continue;
      const q = o.pos.distanceTo(pos);
      if (q > R) continue;
      if (force >= 1 && o.kind === 'keg' && o.fuse !== 0) o.fuse = Math.min(o.fuse < 0 ? 9 : o.fuse, 0.12 + q * 0.02);
      A.subVectors(o.pos, pos).normalize();
      o.asleep = false;
      o.vel.addScaledVector(A, ((1 - q / R) * 26 * force) / (1 + o.mass * 0.16));
    }
  }

  // ---------------------------------------------------------------- simulation

  step(dt: number): void {
    const { fx, world } = this.ctx;
    this.clock += dt;
    for (let i = 0; i < this.items.length; i++) {
      const d = this.items[i];
      if (d.dead) continue;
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
      // Something enormous going by takes the water with it, and whatever is in the water.
      if (d.wet && d.thrown < 0 && world.flow(d.pos, A).lengthSq() > 9) {
        const q = A.length(), k = (q * q * 0.2) / (1 + d.mass * 0.4);
        if (d.asleep && k > SINK_G * 0.12) d.asleep = false;
        if (!d.asleep) {
          d.vel.addScaledVector(A.sub(d.vel), 1 - Math.exp((-k / q) * dt));
          d.ang.addScaledVector(vrng.dir(B), (k * dt * 0.9) / (1 + d.radius));
        }
      }
      if (d.asleep) continue;
      this.stow(d);
      this.move(d, dt);
      const speed = d.vel.length();
      if (d.thrown >= 0) {
        d.thrown += dt;
        if (d.fuse >= 0 || d.kind === 'keg') fx.fuse(d.pos);
        if (speed > 6) {
          if (this.clash(d, dt)) continue;
          this.wake(d, speed, dt);
        } else if (d.thrown > 0.5) d.thrown = -1;
      } else if (d.fuse >= 0) {
        if (vrng.chance(dt * 22)) fx.fuse(d.pos);
      }
      if (d.age > d.life) d.dead = true;
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (!this.items[i].dead) continue;
      this.items[i].object?.removeFromParent();
      this.items.splice(i, 1);
    }
  }

  /** Remember where it was, so its path this step can be tested. */
  stow(d: Loose): void {
    d.prev.copy(d.pos);
    d.turned.copy(d.quat);
  }

  private move(d: Loose, dt: number): void {
    const { fx } = this.ctx;
    const surf = seaHeight(d.pos.x, d.pos.z), depth = surf - d.pos.y;
    const lit = d.kind === 'keg' && d.fuse >= 0;
    if (depth > -d.radius * 0.5) {
      const speed = d.vel.length();
      if (!d.wet) {
        d.wet = true;
        if (d.vel.y < -5) {
          fx.splash(d.pos, clamp(0.4 - d.vel.y * 0.045 * (1 + Math.sqrt(d.mass) * 0.42), 0.5, 5.5));
          if (d.mass > 1) this.ctx.events.emit('waterCross', { pos: d.pos.clone(), speed: Math.min(26, -d.vel.y * (0.5 + Math.sqrt(d.mass) * 0.1)), up: false });
        }
      }
      // Water takes speed in proportion to its square; whatever drifts, it holds on to.
      d.vel.multiplyScalar(1 / (1 + (speed / d.glide) * dt));
      if (d.thrown < 0 || speed < 12) d.vel.multiplyScalar(Math.exp(-(d.sinks ? 0.35 : 1.7) * dt));
      d.ang.multiplyScalar(Math.exp(-(d.mass > 4 ? 0.9 : 1.6) * dt));
      const sinking = d.age > d.life - 6;
      if (d.sinks) {
        d.vel.y -= SINK_G * dt;
        if (d.vel.y < -SINK_SPEED) d.vel.y += (-SINK_SPEED - d.vel.y) * (1 - Math.exp(-1.6 * dt));
      } else d.vel.y += (lit && d.thrown < 0 ? -13 : sinking ? -2.6 : clamp(depth / d.radius, -0.5, 1.4) * 14 - 3) * dt;
    } else {
      d.wet = false;
      d.vel.y -= AIR_G * dt;
    }
    d.pos.addScaledVector(d.vel, dt);
    DQ.set(d.ang.x * dt * 0.5, d.ang.y * dt * 0.5, d.ang.z * dt * 0.5, 1).normalize();
    d.quat.premultiply(DQ).normalize();
    if (d.half > 0 && !d.sinks && d.wet) this.lay(d, 1.4 * dt);
    if (this.ground(d) && d.sinks && d.vel.lengthSq() < 0.8) {
      d.asleep = true;
      d.vel.set(0, 0, 0);
      d.ang.set(0, 0, 0);
      d.thrown = -1;
    }
    if (!d.sinks && d.kind !== 'keg' && d.pos.y < this.ctx.world.terrain.height(d.pos.x, d.pos.z) + d.radius) d.age = Math.max(d.age, d.life - 1.5);
  }

  /** Long things settle flat. */
  private lay(d: Loose, k: number): void {
    A.copy(UP).applyQuaternion(d.quat);
    // Balanced exactly on end, it needs a push.
    if (Math.abs(A.y) > 0.995) d.ang.x += k * 0.3;
    d.ang.x += -A.z * A.y * k;
    d.ang.z += A.x * A.y * k;
  }

  /**
   * Stone does not give way: the sea floor, boulders, sea stacks, old wrecks. Moves the object out and turns
   * its speed. Returns true if it is touching the bottom.
   */
  ground(d: Loose): boolean {
    const { world } = this.ctx;
    const speed = d.vel.length();
    let floor = false;
    AX1.copy(UP).applyQuaternion(d.quat);
    for (const k of d.half > 0 ? SHORT : POINT) {
      P1.copy(d.pos).addScaledVector(AX1, k * d.half);
      const f = world.terrain.height(P1.x, P1.z) + d.radius * 0.7;
      if (P1.y < f) {
        world.terrain.normal(P1.x, P1.z, N);
        this.rebound(d, N, (f - P1.y) * N.y, true);
        floor = true;
      }
      if (speed < 3) continue;
      for (const r of world.props.solids) {
        const reach = r.r + d.radius * 0.8;
        if (Math.abs(r.c.y - P1.y) > reach || Math.abs(r.c.x - P1.x) > reach || Math.abs(r.c.z - P1.z) > reach) continue;
        const q = r.c.distanceTo(P1);
        if (q >= reach || q < 0.01) continue;
        this.rebound(d, N.subVectors(P1, r.c).multiplyScalar(1 / q), reach - q, false);
      }
    }
    if (floor && d.half > 0) this.lay(d, 0.05);
    return floor;
  }

  private rebound(d: Loose, n: Vector3, depth: number, floor: boolean): void {
    d.pos.addScaledVector(n, depth);
    const vn = d.vel.dot(n);
    if (vn >= 0) return;
    d.vel.addScaledVector(n, -vn * 1.22).multiplyScalar(0.86);
    d.ang.multiplyScalar(0.7);
    const hard = -vn;
    if (hard < 3.5) return;
    const { fx, events } = this.ctx;
    if (d.kind === 'keg' && d.thrown >= 0 && hard > 14) {
      this.explode(d);
      return;
    }
    const power = saturate((hard / 40) * (0.35 + Math.sqrt(d.mass) * 0.16));
    if (floor) fx.silt(d.pos, 0.5 + power * 2);
    else if (stuffOf(d) !== 'wood') fx.sparks(d.pos, n, 4 + Math.round(power * 10), 14);
    if (hard > 7) events.emit('knock', { pos: d.pos.clone(), stuff: stuffOf(d), power });
    if (hard > 14 && d.mass > 6) fx.shake(0.12 + power * 0.3, d.pos);
    if (hard > 9) this.wear(d, hard * (floor ? 0.35 : 1));
  }

  /** Trailing water: bubbles below, a shed curtain of drops above. */
  private wake(d: Loose, speed: number, dt: number): void {
    const { fx } = this.ctx;
    if (!vrng.chance(dt * (18 + speed * 0.9))) return;
    if (d.wet) fx.bubbles(d.pos, d.mass > 4 ? 3 : 1, d.radius, d.vel);
    else fx.drip(d.pos, d.vel, d.mass > 4 ? 2 : 1, d.radius);
  }

  private spent(d: Loose, what: unknown): boolean {
    const t = d.struck.get(what);
    return t !== undefined && t > this.clock;
  }

  /** Two things that start out touching do not count as a collision. */
  excuse(d: Loose, what: unknown, seconds: number): void {
    d.struck.set(what, this.clock + seconds);
  }

  // ---------------------------------------------------------------- impact

  /**
   * Everything a moving object meets on its way: powder, rigging, hulls, beasts, men and other flotsam. The same
   * code serves a boulder in flight and a mast swung like a club. Returns true if nothing is left of it.
   */
  clash(d: Loose, dt: number): boolean {
    const { ctx } = this;
    const { fleet, mosas, crew, powder, stats } = ctx;
    const again = this.clock + (d.held ? 0.42 : 60);
    const inv = 1 / dt;
    for (const k of d.half > 5 ? LONG : d.half > 0 ? SHORT : POINT) {
      AX0.copy(UP).applyQuaternion(d.turned);
      AX1.copy(UP).applyQuaternion(d.quat);
      P0.copy(d.prev).addScaledVector(AX0, k * d.half);
      P1.copy(d.pos).addScaledVector(AX1, k * d.half);
      VEL.subVectors(P1, P0).multiplyScalar(inv);
      const speed = VEL.length();
      if (speed < 6 || speed > 150) continue;

      if (speed > 9 && powder.touch(P0, P1, d.radius + 0.3)) {
        if (d.kind === 'keg') this.explode(d);
        else this.wear(d, speed);
        if (d.dead) return true;
      }
      if (speed > 9) {
        crew.sweep(P0, P1, d.radius + 1, (p) => {
          if (this.spent(d, p)) return;
          d.struck.set(p, again);
          crew.eject(p, B.copy(VEL).multiplyScalar(0.45).clampLength(0, 22).addScaledVector(UP, rng.range(5, 10)), A.copy(P0));
          ctx.fx.blood(p.pos, 0.6);
          ctx.events.emit('crewFlung', { pos: p.pos.clone(), count: 1 });
        });
      }

      for (const s of fleet.ships) {
        const gap = s.solid ? s.gap(P1) : 99;
        if (gap > 26) continue;
        const m = speed > 10 ? s.mastTouch(P0, P1, d.radius + 0.3) : null;
        if (m && !this.spent(d, m)) {
          d.struck.set(m, again);
          const at = P1.clone(), dir = VEL.clone().normalize(), v = blowDamage(d.mass, speed) * stats.throwPower;
          s.hitMast(m, 12 + v * 1.4, dir, at);
          if (s.alive) s.hit({ pos: s.pieceAt(m.parts.z).world(LOC.set(0, m.parts.base, m.parts.z), new Vector3()), dir, amount: v * 0.35, impulse: 0, method: d.held ? 'club' : 'missile', heavy: false });
          this.feel(d, at, dir, speed, 0.6);
          if (this.wear(d, speed * 0.5)) return true;
        }
        if (this.spent(d, s) || gap > d.radius + 4) continue;
        if (!s.sweep(P0, P1, d.radius * 0.85, HIT)) continue;
        if (this.strike(d, s, k, speed, again)) return true;
      }

      const m = mosas.sweep(P0, P1, d.radius + 0.7);
      if (m && !this.spent(d, m)) {
        d.struck.set(m, again);
        if (d.kind === 'keg') {
          if (d.held && speed < GENTLE) continue;
          this.explode(d);
          return true;
        }
        const at = P1.clone(), dir = VEL.clone().normalize();
        REL.copy(VEL).addScaledVector(m.dir, m.helpless ? 0 : -m.speed);
        const v = REL.length();
        mosas.hurt(m, blowDamage(d.mass, v) * 1.25 * stats.throwPower, at, dir, d.held ? 'club' : 'missile', 34 + Math.sqrt(d.mass) * 9);
        this.feel(d, at, dir, v, 0.9);
        d.vel.multiplyScalar(d.mass > 6 ? 0.55 : 0.2);
        if (this.wear(d, v)) return true;
      }

      if (speed > 9) this.jostle(d, again);
      if (d.dead) return true;
    }
    return false;
  }

  /** Into a hull. */
  private strike(d: Loose, s: Ship, k: number, speed: number, again: number): boolean {
    const { ctx } = this;
    const piece = s.pieceNear(HIT), body = piece.body;
    body.pointVel(HIT, REL).negate().add(VEL);
    const rel = REL.length();
    if (d.kind === 'keg') {
      // Carried, it can be brushed along a hull. Swung at one, it cannot.
      if (d.held && rel < GENTLE) return false;
      this.explode(d);
      return true;
    }
    if (rel < 5) return false;
    d.struck.set(s, again);
    piece.local(HIT, LOC);
    if (s.penetration(LOC, d.radius, N, piece) > 0) N.applyQuaternion(body.quat);
    else N.copy(REL).multiplyScalar(-1 / rel);
    const closing = Math.max(0, -REL.dot(N));
    const v = rel * squareness(closing, rel);
    const at = HIT.clone(), dir = REL.clone().multiplyScalar(1 / rel);
    // The end of a swung spar carries less of its weight than its middle.
    const mass = d.mass * (1 - 0.4 * Math.abs(k));
    const ambush = ctx.awareness.edge();
    if (ambush > 1) s.startle(1.2 + 2.2 * ctx.awareness.guise);
    const amount = blowDamage(mass, v) * ctx.stats.throwPower * ambush;
    const was = s.alive;
    const impulse = reduced(mass, body.mass) * 1.2 * v + Math.min(v, 50) * 1.6;
    const dealt = s.hit({ pos: at, dir, amount, impulse, method: d.held ? 'club' : 'missile', heavy: amount > 32, lever: d.mass > 6 ? body.pos.clone().lerp(at, 0.6) : undefined });
    ctx.fx.woodBurst(at, dir.clone().negate(), 0.9 + Math.min(2, amount / 65));
    ctx.awareness.reveal(4);
    ctx.vitals.gain(Math.min(5, 1 + amount / 40));
    ctx.events.emit('strikeHit', { pos: at, heavy: amount > 32, kind: 'ship', damage: dealt, ambush: ambush > 1 });
    this.feel(d, at, dir, speed, 0.7 + Math.min(1, amount / 90));
    // Enough weight goes clean through a small hull. The rest is thrown back.
    if (d.mass > 6 && ((was && !s.alive) || amount > s.maxHp * 0.5)) d.vel.multiplyScalar(0.5);
    else d.vel.addScaledVector(N, closing * 1.2).multiplyScalar(0.42);
    return this.wear(d, v);
  }

  /** Flotsam in the way is knocked flying, and may hit something in its turn. */
  private jostle(d: Loose, again: number): void {
    for (const o of this.items) {
      if (o === d || o.dead || o.held || this.spent(d, o)) continue;
      const r = d.radius + o.radius + 0.2;
      if (Math.abs(o.pos.x - P1.x) > r + o.half || Math.abs(o.pos.y - P1.y) > r + o.half || Math.abs(o.pos.z - P1.z) > r + o.half) continue;
      if (o.half > 0) {
        A.copy(UP).applyQuaternion(o.quat);
        A.multiplyScalar(clamp(B.subVectors(P1, o.pos).dot(A), -o.half, o.half)).add(o.pos);
      } else A.copy(o.pos);
      if (A.distanceTo(P1) > r) continue;
      d.struck.set(o, again);
      o.struck.set(d, this.clock + 0.5);
      if ((d.kind === 'keg' && (!d.held || VEL.length() > GENTLE)) || (o.kind === 'keg' && VEL.lengthSq() > 200)) {
        this.explode(d.kind === 'keg' ? d : o);
        if (d.dead) return;
        continue;
      }
      const v = REL.subVectors(VEL, o.vel).length(), j = 1.5 * reduced(d.mass, o.mass);
      N.subVectors(o.pos, P1).normalize().lerp(A.copy(REL).normalize(), 0.65).normalize();
      o.asleep = false;
      o.vel.addScaledVector(N, (j / o.mass) * v);
      o.thrown = v > 14 ? 0 : o.thrown;
      if (!d.held) d.vel.addScaledVector(N, (-j / d.mass) * v);
      this.ctx.events.emit('knock', { pos: o.pos.clone(), stuff: stuffOf(o), power: saturate(v / 60) });
    }
  }

  /** Impact feedback in proportion to what hit and how fast. */
  private feel(d: Loose, at: Vector3, dir: Vector3, speed: number, k: number): void {
    const { ctx } = this;
    const near = saturate(1.25 - at.distanceTo(ctx.rig.camera.position) / 110);
    ctx.hitstop(Math.min(0.1, 0.025 + 0.035 * k) * near);
    ctx.fx.shake(Math.min(0.62, 0.16 + 0.2 * k), at);
    if (d.held) ctx.rig.punch(dir, 0.35 + 0.4 * k);
    ctx.events.emit('knock', { pos: at.clone(), stuff: stuffOf(d), power: saturate((speed / 45) * (0.3 + Math.sqrt(d.mass) * 0.17)) });
  }

  /** Nothing takes knocks for ever. Returns true when it comes apart. */
  wear(d: Loose, speed: number): boolean {
    if (d.dead) return true;
    d.tough -= speed;
    if (d.tough > 0) return false;
    this.shatter(d);
    return true;
  }

  private shatter(d: Loose): void {
    const { fx, events } = this.ctx;
    d.dead = true;
    A.copy(d.vel);
    if (A.lengthSq() > 1) A.normalize().negate();
    else A.copy(UP);
    const at = d.pos.clone(), away = A.clone();
    if (d.kind === 'rock') {
      fx.rubble(at, away, d.scale);
      if (d.scale > 1.35) {
        const n = d.scale > 1.75 ? 3 : 2;
        for (let i = 0; i < n; i++) {
          const c = this.toss('rock', at.clone().add(vrng.dir(B).multiplyScalar(d.scale * 0.5)), B.multiplyScalar(6).addScaledVector(d.vel, 0.4), d.scale * rng.range(0.52, 0.66));
          if (c) c.struck.set(d, Infinity);
        }
      }
    } else if (d.kind === 'mast') {
      fx.woodBurst(at, away, 2.2);
      const ax = new Vector3().copy(UP).applyQuaternion(d.quat);
      for (const k of [-0.55, 0, 0.55]) {
        const t = this.toss('timber', at.clone().addScaledVector(ax, k * d.half), vrng.dir(B).multiplyScalar(5).addScaledVector(d.vel, 0.4), rng.range(0.9, 1.15));
        t?.quat.copy(d.quat);
      }
    } else {
      fx.splinters.burst(at, away, d.kind === 'chunk' ? 20 : 11, 12, d.kind === 'barrel' || d.kind === 'crate' ? 1 : 1.5);
      if (d.kind === 'chunk') this.toss('timber', at, B.copy(d.vel).multiplyScalar(0.4), 0.7);
    }
    events.emit('knock', { pos: at, stuff: stuffOf(d), power: 0.75 });
  }

  /** Crush an item in the grip. Iron does not care. */
  crush(d: Loose): boolean {
    if (d.kind === 'keg') {
      this.explode(d);
      return true;
    }
    if (stuffOf(d) === 'iron') return false;
    this.ctx.fx.splinters.burst(d.pos, UP, d.kind === 'rock' ? 0 : 12, 11, 1.1);
    this.shatter(d);
    return true;
  }

  /** A shot meets something solid held up in its way. */
  shield(a: Vector3, b: Vector3, out: Vector3): Loose | null {
    for (const d of this.items) {
      if (d.dead || !(d.held || d.kind === 'keg')) continue;
      AX1.copy(UP).applyQuaternion(d.quat);
      B.lerpVectors(a, b, 0.5).sub(d.pos);
      const k = d.half ? clamp(B.dot(AX1), -d.half, d.half) : 0;
      out.copy(d.pos).addScaledVector(AX1, k);
      A.subVectors(b, a);
      const len = A.length() || 1;
      A.multiplyScalar(1 / len);
      const t = clamp(B.subVectors(out, a).dot(A), 0, len);
      B.copy(a).addScaledVector(A, t);
      if (B.distanceTo(out) < d.radius + 0.55) {
        out.copy(B);
        return d;
      }
    }
    return null;
  }

  /** Iron stopped by something held up in its way. Stone and metal shrug it off; wood pays for it. */
  stop(d: Loose, at: Vector3, vel: Vector3, damage: number): void {
    if (d.kind === 'keg') {
      this.explode(d);
      return;
    }
    const { fx, events } = this.ctx, v = Math.max(1, vel.length()), stuff = stuffOf(d);
    const back = vel.clone().multiplyScalar(-1 / v);
    d.vel.addScaledVector(vel, 0.04 / d.mass);
    if (stuff === 'stone') fx.rubble(at, back, 0.8);
    else if (stuff === 'iron') fx.sparks(at, back, 12, 18, true);
    else fx.woodBurst(at, back, 0.7);
    events.emit('knock', { pos: at.clone(), stuff, power: 0.35 + 0.4 * saturate(v / 60) });
    if (stuff === 'wood' && (d.tough -= damage * 2.4) <= 0) this.shatter(d);
  }

  // ---------------------------------------------------------------- what the sea holds

  /** Drifting flotsam scattered around the arena at the start of a wave. */
  scatter(n: number, r0: number, r1: number): void {
    for (let i = 0; i < n; i++) {
      const a = rng.range(0, Math.PI * 2), r = rng.range(r0, r1);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const u = rng.next();
      const d = this.toss(u < 0.48 ? 'barrel' : u < 0.84 ? 'crate' : 'timber', A.set(x, seaHeight(x, z), z), B.set(0, 0, 0));
      if (d) d.life = 150;
    }
  }

  /** Top the sea floor up with things worth picking up: round the old wrecks, along the ridges, round the Maw. */
  furnish(): void {
    const { props, terrain } = this.ctx.world;
    const k = this.ctx.kraken.body.pos;
    for (const [kind, want] of BED) {
      let n = 0;
      for (const d of this.items) if (d.kind === kind && !d.dead) n++;
      for (; n < want; n++) {
        let best: Vector3 | null = null, high = -1e9;
        for (let tries = 0; tries < 9; tries++) {
          const site = kind !== 'rock' && rng.chance(0.62) ? rng.pick(props.wrecks.sites) : null;
          const a = rng.range(0, Math.PI * 2);
          const maw = !site && n % 4 === 0;
          const r = site ? site.r + rng.range(1, 15) : maw ? rng.range(44, 74) : Math.sqrt(rng.next()) * (ARENA_R - 22);
          const x = (site ? site.x : maw ? MAW.x : 0) + Math.cos(a) * r, z = (site ? site.z : maw ? MAW.z : 0) + Math.sin(a) * r;
          if (Math.hypot(x, z) > ARENA_R - 6 || Math.hypot(x - k.x, z - k.z) < 14) continue;
          const y = terrain.height(x, z);
          if (y < high || props.solids.some((o) => Math.hypot(o.c.x - x, o.c.y - y, o.c.z - z) < o.r + 2.4)) continue;
          high = y;
          best = (best ?? new Vector3()).set(x, y, z);
          if (tries > 2) break;
        }
        if (best) this.bed(kind, best);
      }
    }
  }

  /** Lay something down on the sea floor, as if it had been there for years. */
  bed(kind: DebrisKind, at: Vector3, scale?: number): Loose | null {
    if (kind === 'mast') return null;
    const size = scale ?? (kind === 'rock' ? rng.pick([1.05, 1.2, 1.35, 1.5, 1.65, 1.9]) * rng.range(0.94, 1.06) : rng.range(0.9, 1.12));
    const { terrain } = this.ctx.world;
    const d = this.toss(kind, A.set(at.x, terrain.height(at.x, at.z), at.z), B.set(0, 0, 0), size);
    if (!d) return null;
    d.pos.y += d.radius * (kind === 'rock' ? 0.42 : kind === 'chunk' ? 0.3 : 0.55);
    d.life = Infinity;
    // Timber that has lain down here for years is waterlogged, and stays down.
    d.sinks = true;
    d.ang.set(0, 0, 0);
    // Along the slope, any way round.
    terrain.normal(at.x, at.z, N);
    const a = rng.range(0, Math.PI * 2);
    A.set(Math.cos(a), 0, Math.sin(a));
    A.addScaledVector(N, -A.dot(N)).normalize();
    if (kind === 'rock') d.quat.setFromAxisAngle(vrng.dir(B), vrng.range(0, 6));
    else if (kind === 'chunk') d.quat.setFromUnitVectors(UP, A).multiply(DQ.setFromAxisAngle(UP, vrng.range(-0.5, 0.5)));
    else d.quat.setFromUnitVectors(UP, A.addScaledVector(N, rng.range(0, 0.3)).normalize());
    this.stow(d);
    d.asleep = true;
    d.wet = true;
    return d;
  }

  present(): void {
    const { count, meshes } = this;
    for (const k in count) count[k] = 0;
    for (const d of this.items) {
      const k = Math.min(1, (d.life - d.age) / 1.5);
      if (d.kind === 'mast') {
        const o = d.object!;
        A.set(0, -d.half, 0).applyQuaternion(d.quat).add(d.pos);
        o.matrix.compose(A, d.quat, S.setScalar(Math.max(k, 0.01)));
        o.matrixWorldNeedsUpdate = true;
        continue;
      }
      const name = d.kind === 'rock' ? `rock${d.shape}` : d.kind;
      meshes[name].setMatrixAt(count[name]++, M.compose(d.pos, d.quat, S.setScalar(d.scale * Math.max(k, 0.01))));
    }
    for (const k in meshes) {
      meshes[k].count = count[k];
      if (count[k]) meshes[k].instanceMatrix.needsUpdate = true;
    }
  }
}
