/**
 * Harpoon ballistae. A long, readable threat: the sight line paints you, locks a beat before
 * firing, and the bolt that lands ties you to the ship. The rope works both ways. Swim hard, cut
 * it, or sink whoever is holding the other end.
 */
import { BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { basisFromForwardUp, clamp, closestApproach, closestOnSegment, damp, interceptTime, rng, saturate, segDistance, UP } from '../core/math';
import { inMedium } from '../render/medium';
import { seaHeight } from '../world/waves';
import { KRAKEN_MASS } from './fleet';
import type { Ship } from './ship';
import { harpoonGeometry, launcherGeometry } from './shipGeometry';

const SPEED = 96;
export const WARN_TIME = 1.2;
/** The aim freezes this long before firing: the window to dodge. */
const LOCK = 0.3;
const CAP = 10;
const NODES = 16;

export interface Launcher {
  id: number;
  ship: Ship;
  mount: Vector3;
  bow: boolean;
  /** Ready, taking aim, in flight, in your flesh, caught by an arm, on its way back to its owners, being hauled in. */
  state: 'idle' | 'warn' | 'fly' | 'stuck' | 'caught' | 'back' | 'reel';
  t: number;
  cd: number;
  /** Direction the ballista points, world space. */
  aim: Vector3;
  base: Vector3;
  head: Vector3;
  prev: Vector3;
  vel: Vector3;
  /** Where the barb sits, relative to the Kraken's body frame. */
  bite: Vector3;
  rest: number;
  /** 1 = freshly stuck, 0 = torn free. */
  hold: number;
  strain: number;
}

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const Q = new Quaternion();
const M = new Matrix4();
const ONE = new Vector3(1, 1, 1);
const near = [0];
let nextId = 1;

export class Harpoons {
  readonly all: Launcher[] = [];
  private readonly launchers: InstancedMesh;
  private readonly bolts: InstancedMesh;
  private readonly rope: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly rp: BufferAttribute;
  private readonly rc: BufferAttribute;

  constructor(private readonly ctx: Ctx) {
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), { key: 'plain' });
    this.launchers = new InstancedMesh(launcherGeometry(), mat, CAP);
    this.bolts = new InstancedMesh(harpoonGeometry(), mat, CAP);
    const g = new BufferGeometry();
    const n = CAP * NODES * 2;
    this.rp = new BufferAttribute(new Float32Array(n * 3), 3);
    this.rc = new BufferAttribute(new Float32Array(n * 4), 4);
    this.rp.setUsage(DynamicDrawUsage);
    this.rc.setUsage(DynamicDrawUsage);
    g.setAttribute('position', this.rp);
    g.setAttribute('color', this.rc);
    const idx: number[] = [];
    for (let r = 0; r < CAP; r++) for (let i = 0; i < NODES - 1; i++) {
      const o = (r * NODES + i) * 2;
      idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
    }
    g.setIndex(idx);
    this.rope = new Mesh(g, inMedium(new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide }), { key: 'cord', lit: false }));
    this.rope.renderOrder = 19;
    for (const m of [this.launchers, this.bolts, this.rope]) {
      m.frustumCulled = false;
      ctx.world.scene.add(m);
    }
    this.launchers.count = this.bolts.count = 0;
  }

  clear(): void {
    this.all.length = 0;
  }

  /** Fit a new ship with its ballistae. */
  arm(ship: Ship): void {
    ship.cls.harpoons.forEach((h, i) => {
      if (this.all.length >= CAP) return;
      this.all.push({
        id: nextId++, ship, mount: ship.parts.harpoons[i].clone().add(A.set(0, 1.15, 0)), bow: h === 'bow', state: 'idle', t: 0, cd: rng.range(4, 7) + i * 3,
        aim: new Vector3(0, 0, 1), base: new Vector3(), head: new Vector3(), prev: new Vector3(), vel: new Vector3(), bite: new Vector3(),
        rest: 0, hold: 0, strain: 0,
      });
    });
  }

  get attached(): number {
    let n = 0;
    for (const h of this.all) if (h.state === 'stuck') n++;
    return n;
  }
  /** Movement multiplier while tethered. */
  get slow(): number {
    return this.attached ? 0.56 + 0.12 * this.ctx.stats.gripLevel * 0.5 : 1;
  }

  private ready(h: Launcher): boolean {
    const { awareness: aw, kraken, vitals } = this.ctx;
    const s = h.ship;
    if (!aw.visible || vitals.dead || s.up.y < 0.72 || s.hands <= 0 || s.held || s.startled > 0 || kraken.body.depth > 15) return false;
    A.subVectors(kraken.body.pos, h.base);
    const d = A.length();
    if (d < 16 || d > s.cls.range) return false;
    const f = A.dot(s.fwd) / d;
    if (h.bow ? f < -0.35 : f > 0.35) return false;
    let busy = 0;
    for (const o of this.all) if (o !== h && (o.state === 'warn' || o.state === 'stuck' || o.state === 'fly')) busy++;
    return busy < 2;
  }

  /** Predicted point the gunner wants to hit. */
  private lead(h: Launcher, out: Vector3): Vector3 {
    const k = this.ctx.kraken;
    k.center(B);
    C.subVectors(B, h.base);
    const t = interceptTime(C, k.body.vel, SPEED * 0.92);
    out.copy(B).addScaledVector(k.body.vel, Math.min(t, 1.1) * 0.85);
    out.y = Math.max(out.y, seaHeight(out.x, out.z) - 9);
    return out;
  }

  step(dt: number): void {
    const { ctx } = this;
    for (let i = this.all.length - 1; i >= 0; i--) {
      const h = this.all[i];
      const s = h.ship;
      const p = s.pieces.length > 1 ? s.pieces[h.bow ? 1 : 0] : s.pieces[0];
      p.world(h.mount, h.base);
      h.t += dt;
      if (!s.alive) {
        if (h.state === 'stuck' || h.state === 'fly') this.snap(h, true);
        this.all.splice(i, 1);
        continue;
      }
      switch (h.state) {
        case 'idle':
          h.cd -= dt;
          if (ctx.awareness.visible) this.track(h, 2.2, dt);
          if (h.cd <= 0) {
            if (this.ready(h)) {
              h.state = 'warn';
              h.t = 0;
              ctx.events.emit('harpoonWarn', { pos: h.base.clone(), id: h.id });
            } else h.cd = 0.4;
          }
          break;
        case 'warn':
          if (h.t < WARN_TIME - LOCK) this.track(h, 9, dt);
          if (s.held || s.up.y < 0.6) {
            h.state = 'idle';
            h.cd = 3;
          } else if (h.t >= WARN_TIME) this.fire(h);
          break;
        case 'fly':
          this.fly(h, dt);
          break;
        case 'stuck':
          this.tether(h, dt);
          break;
        case 'caught':
          this.haul(h, dt);
          break;
        case 'back':
          this.home(h, dt);
          break;
        case 'reel':
          h.head.lerp(h.base, 1 - Math.exp(-3.2 * dt));
          if (h.t > 1.4) {
            h.state = 'idle';
            h.cd = rng.range(6.5, 10) * ctx.tuning.reload;
          }
          break;
      }
    }
  }

  private track(h: Launcher, rate: number, dt: number): void {
    this.lead(h, A).sub(h.base).normalize();
    h.aim.lerp(A, 1 - Math.exp(-rate * dt)).normalize();
  }

  private fire(h: Launcher): void {
    const { fx, events } = this.ctx;
    h.state = 'fly';
    h.t = 0;
    h.head.copy(h.base).addScaledVector(h.aim, 2.5);
    h.prev.copy(h.head);
    h.vel.copy(h.aim).multiplyScalar(SPEED);
    fx.muzzle(h.head, h.aim, false);
    h.ship.body.addImpulseAt(A.copy(h.aim).multiplyScalar(-h.ship.cls.mass * 0.5), h.base);
    events.emit('harpoonFire', { pos: h.head.clone() });
  }

  private fly(h: Launcher, dt: number): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    h.prev.copy(h.head);
    const wet = h.head.y < seaHeight(h.head.x, h.head.z);
    if (h.t < 0.55) {
      // Slight correction in flight, never enough to follow a dodge.
      ctx.kraken.center(A).sub(h.head).normalize();
      const sp = h.vel.length();
      h.vel.addScaledVector(A, sp * 0.5 * dt).setLength(sp);
    }
    if (wet) h.vel.multiplyScalar(Math.exp(-0.55 * dt));
    else h.vel.y -= 5 * dt;
    h.head.addScaledVector(h.vel, dt);
    if (wet) ctx.fx.bubbles(h.head, 1, 0.4);
    else if (h.prev.y > seaHeight(h.prev.x, h.prev.z) && h.head.y < seaHeight(h.head.x, h.head.z)) ctx.fx.splash(h.head, 0.7);
    h.aim.copy(h.vel).normalize();
    if (!ctx.vitals.dead) {
      const verdict = ctx.guard.tryBlock(h.prev, h.head, h.vel);
      if (verdict) {
        if (verdict === 'perfect') this.parry(h);
        else ctx.vitals.damage(3 * ctx.tuning.damage, h.prev, 'harpoon', true);
        ctx.fx.sparks(h.head, A.copy(h.vel).normalize().negate(), 14, 20, verdict === 'perfect');
        this.snap(h, false);
        return;
      }
      A.copy(k.pos).addScaledVector(k.axis, -1.8);
      B.copy(k.pos).addScaledVector(k.axis, 8.2);
      closestOnSegment(h.head, A, B, C);
      closestOnSegment(C, h.prev, h.head, D);
      if (C.distanceTo(D) < 3.3) {
        if (ctx.vitals.damage(12 * ctx.tuning.damage, h.prev, 'harpoon')) {
          ctx.fx.blood(D, 1.3);
          ctx.fx.shake(0.4);
          ctx.hitstop(0.06);
          h.state = 'stuck';
          h.t = 0;
          h.hold = 1;
          h.head.copy(D);
          h.bite.copy(D).sub(k.pos).applyQuaternion(Q.copy(k.quat).invert());
          h.rest = h.base.distanceTo(D) + 1;
          k.vel.multiplyScalar(0.25);
          ctx.events.emit('harpoonAttach', { pos: D.clone() });
          return;
        }
      }
    }
    // Harpoons do not care whose hull is in the way.
    for (const s of ctx.fleet.ships) {
      if (s === h.ship || !s.alive || s.pos.distanceTo(h.head) > s.radius + 4) continue;
      if (!s.sweep(h.prev, h.head, 0.3, A)) continue;
      s.hit({ pos: A.clone(), dir: B.copy(h.vel).normalize().clone(), amount: 22, impulse: 60, method: 'friendly', heavy: false });
      ctx.fx.woodBurst(A, B, 0.8);
      this.snap(h, false);
      return;
    }
    if (h.t > 1.6 || h.head.y < ctx.world.terrain.height(h.head.x, h.head.z)) this.snap(h, false);
  }

  /** Caught and pulled: the ship lurches toward you, half-swamped. */
  private parry(h: Launcher): void {
    const s = h.ship, { ctx } = this;
    A.subVectors(ctx.kraken.body.pos, s.pos);
    A.y = 0;
    A.normalize();
    s.body.addImpulseAt(A.multiplyScalar(s.cls.mass * 13), B.copy(h.base).setY(h.base.y + 3));
    s.hit({ pos: h.base.clone(), dir: UP.clone(), amount: 28, impulse: 0, method: 'reflect', heavy: true });
    ctx.crew.blast(s, h.base, A.normalize(), 11, 1);
    ctx.events.emit('shipCreak', { pos: h.base.clone(), power: 1 });
  }

  private tether(h: Launcher, dt: number): void {
    const { ctx } = this;
    const k = ctx.kraken.body, s = h.ship;
    h.head.copy(h.bite).applyQuaternion(k.quat).add(k.pos);
    A.subVectors(h.head, h.base);
    const d = A.length();
    A.multiplyScalar(1 / Math.max(d, 0.1));
    if (s.hands > 0) h.rest = Math.max(12, h.rest - 3.6 * dt);
    const stretch = d - h.rest;
    h.strain = damp(h.strain, saturate(stretch / 6), 10, dt);
    if (stretch > 0) {
      const f = Math.min(stretch * 95, 1500);
      k.vel.addScaledVector(A, (-f / KRAKEN_MASS) * dt);
      s.body.addForceAt(B.copy(A).multiplyScalar(f * 0.85), h.base);
      s.sinceHit = 0;
    }
    // Pulling away tears the barb loose; sprinting tears faster.
    const away = Math.max(0, k.vel.dot(A));
    h.hold -= (0.07 + (stretch > 0 ? clamp(away / 14, 0, 1.6) * 0.42 : 0)) * dt * (1 + ctx.stats.gripLevel * 0.25);
    if (ctx.kraken.limp || h.hold <= 0 || h.t > 11) this.free(h, false);
  }

  // ---------------------------------------------------------------- caught

  /** Seconds until this harpoon comes nearest to the Kraken, or -1 if it will miss by more than `miss` metres. */
  approach(h: Launcher, miss: number): number {
    if (h.state !== 'fly') return -1;
    const { kraken } = this.ctx;
    const t = closestApproach(h.head, h.vel, kraken.center(A), kraken.body.vel, near);
    return t < 0 || near[0] > miss ? -1 : t;
  }

  /** An arm has it by the shaft. The rope still runs to the ship. */
  seize(h: Launcher): void {
    h.state = 'caught';
    h.t = 0;
    h.hold = 1;
    h.strain = 0;
    h.vel.set(0, 0, 0);
    h.rest = h.base.distanceTo(h.head) + 1.5;
  }

  /** A caught rope is a leash with a ship on the end of it. Her crew will hack through it when they can. */
  private haul(h: Launcher, dt: number): void {
    const { ctx } = this, s = h.ship, k = ctx.kraken.body;
    A.subVectors(h.head, h.base);
    const d = A.length();
    A.multiplyScalar(1 / Math.max(d, 0.1));
    const stretch = d - h.rest;
    h.strain = damp(h.strain, saturate(stretch / 5), 12, dt);
    if (stretch > 0) {
      const f = Math.min(stretch * 190, ctx.stats.gripForce * 1.5);
      s.body.addForceAt(B.copy(A).multiplyScalar(f), h.base);
      k.vel.addScaledVector(A, (-f / KRAKEN_MASS) * 0.7 * dt);
      s.sinceHit = 0;
    } else h.rest = Math.max(d, h.rest - 9 * dt);
    h.hold -= (dt / 9) * (0.25 + 0.75 * s.morale) * ctx.stats.gripDrain * (1 + h.strain);
    if (h.hold <= 0) this.free(h, false);
  }

  /** One great heave on the line: she is dragged over by her own gun, and the mounting goes over the side. */
  yank(h: Launcher): void {
    const { ctx } = this, s = h.ship;
    A.subVectors(h.head, h.base);
    A.y *= 0.35;
    A.normalize();
    s.body.addImpulseAt(B.copy(A).multiplyScalar(s.cls.mass * 9 * Math.min(1.6, Math.sqrt(170 / s.cls.mass))), C.copy(h.base).setY(h.base.y + 2));
    const at = h.base.clone(), dir = A.clone();
    s.hit({ pos: at, dir, amount: 34 + ctx.stats.gripLevel * 8, impulse: 0, method: 'crush', heavy: true });
    ctx.crew.blast(s, at, dir, 11, 1);
    ctx.fx.woodBurst(at, UP, 1.4);
    ctx.debris.toss('timber', at, dir.clone().multiplyScalar(16).setY(11), 0.75);
    ctx.fx.shake(0.35, at);
    ctx.events.emit('shipCreak', { pos: at.clone(), power: 1 });
    ctx.events.emit('harpoonBreak', { pos: at.clone(), counter: true });
    const i = this.all.indexOf(h);
    if (i >= 0) this.all.splice(i, 1);
    h.state = 'reel';
  }

  /** Opened the grip on it: the rope takes it home. */
  let(h: Launcher): void {
    if (h.state === 'caught') this.free(h, false);
  }

  /** Thrown back at whoever sent it. */
  hurl(h: Launcher, vel: Vector3): void {
    h.state = 'back';
    h.t = 0;
    h.vel.copy(vel);
    h.prev.copy(h.head);
  }

  private home(h: Launcher, dt: number): void {
    const { ctx } = this;
    h.prev.copy(h.head);
    const wet = h.head.y < seaHeight(h.head.x, h.head.z);
    if (wet) h.vel.multiplyScalar(Math.exp(-0.5 * dt));
    else h.vel.y -= 7 * dt;
    h.head.addScaledVector(h.vel, dt);
    h.aim.copy(h.vel).normalize();
    if (wet) ctx.fx.bubbles(h.head, 1, 0.4);
    const beast = ctx.mosas.sweep(h.prev, h.head, 0.5);
    if (beast) {
      ctx.mosas.hurt(beast, 60 * ctx.stats.throwPower, h.head.clone(), h.aim.clone(), 'reflect', 60);
      this.snap(h, false);
      return;
    }
    for (const s of ctx.fleet.ships) {
      if (!s.solid || s.gap(h.head) > 5 || !s.sweep(h.prev, h.head, 0.4, A)) continue;
      const at = A.clone(), dir = h.aim.clone();
      s.hit({ pos: at, dir, amount: 52 * ctx.stats.throwPower * ctx.stats.reflectPower, impulse: 260, method: 'reflect', heavy: true });
      ctx.fx.woodBurst(at, dir.clone().negate(), 1.5);
      ctx.fx.shake(0.3, at);
      ctx.hitstop(0.05);
      ctx.events.emit('strikeHit', { pos: at, heavy: true, kind: 'ship', damage: 52, ambush: false });
      this.snap(h, false);
      return;
    }
    if (h.t > 2.2 || h.head.y < ctx.world.terrain.height(h.head.x, h.head.z)) this.snap(h, false);
  }

  /** Struggle inputs: dodge and repeated E. */
  struggle(amount: number): void {
    for (const h of this.all) {
      if (h.state !== 'stuck') continue;
      h.hold -= amount;
      this.ctx.fx.blood(h.head, 0.4);
      if (h.hold <= 0) this.free(h, false);
    }
  }

  /** Where a blow in this direction would meet a rope that holds you. False if none runs that way. */
  cutPoint(from: Vector3, dir: Vector3, out: Vector3): boolean {
    let best = 0.74, found = false;
    for (const h of this.all) {
      if (h.state !== 'stuck') continue;
      A.lerpVectors(h.head, h.base, clamp(15 / Math.max(h.head.distanceTo(h.base), 1), 0.3, 0.75));
      const k = B.subVectors(A, from).normalize().dot(dir);
      if (k < best) continue;
      best = k;
      out.copy(A);
      found = true;
    }
    return found;
  }

  /** A tentacle swept through a rope. */
  slash(a: Vector3, b: Vector3): void {
    for (const h of this.all) {
      if (h.state !== 'stuck' && h.state !== 'fly') continue;
      if (segDistance(a, b, h.base, h.head) > 2.6) continue;
      // Near the body the arm always overlaps the rope; only cuts further out count.
      if (closestOnSegment(b, h.head, h.base, C) * h.head.distanceTo(h.base) < 6) continue;
      this.free(h, true);
    }
  }

  freeAll(): void {
    for (const h of this.all) if (h.state === 'stuck' || h.state === 'fly' || h.state === 'caught') this.free(h, true);
  }

  private free(h: Launcher, counter: boolean): void {
    this.ctx.events.emit('harpoonBreak', { pos: h.head.clone(), counter });
    this.ctx.fx.sparks(h.head, UP, 8, 12);
    this.snap(h, counter);
  }

  private snap(h: Launcher, counter: boolean): void {
    h.state = 'reel';
    h.t = 0;
    if (counter) h.t = -1.5;
  }

  /** Nearest incoming threat for the HUD: the launcher currently aiming, or a bolt in the air. */
  threats(): readonly Launcher[] {
    return this.all;
  }

  present(): void {
    const { camera } = this.ctx.rig;
    const rp = this.rp.array as Float32Array, rc = this.rc.array as Float32Array;
    rc.fill(0);
    let n = 0;
    for (const h of this.all) {
      if (n >= CAP) break;
      basisFromForwardUp(h.state === 'idle' || h.state === 'warn' || h.state === 'reel' ? h.aim : A.subVectors(h.head, h.base).normalize(), h.ship.up, Q);
      this.launchers.setMatrixAt(n, M.compose(h.base, Q, ONE));
      const loaded = h.state === 'idle' || h.state === 'warn';
      if (loaded) A.copy(h.base).addScaledVector(h.aim, 0.6);
      else A.copy(h.head);
      if (h.state === 'stuck') basisFromForwardUp(B.subVectors(h.head, h.base).normalize(), UP, Q);
      this.bolts.setMatrixAt(n, M.compose(A, Q, ONE));
      let width = 0, r = 0, g = 0, b = 0, a = 0, sag = 0;
      B.copy(h.base);
      if (h.state === 'warn') {
        // The sight line: thin, then hard and bright as it locks.
        const lock = h.t > WARN_TIME - LOCK;
        const k = saturate(h.t / 0.25);
        width = lock ? 0.34 : 0.12 + 0.1 * Math.sin(h.t * 34);
        r = lock ? 6 : 2.6; g = lock ? 0.9 : 0.25; b = 0.15; a = (lock ? 0.9 : 0.5) * k;
        this.ctx.kraken.center(C);
        A.copy(h.base).addScaledVector(h.aim, h.base.distanceTo(C));
      } else if (!loaded) {
        width = 0.13;
        r = 0.36; g = 0.28; b = 0.17; a = h.state === 'reel' ? saturate(1 - h.t / 1.2) : 1;
        const taut = h.state === 'stuck' || h.state === 'caught';
        sag = taut ? (1 - h.strain) * 3.2 : h.state === 'reel' ? 4 : 1.6;
        if (h.strain > 0.5 && taut) { r += 0.5; g += 0.2; }
        // On its way home it leaves the rope behind.
        if (h.state === 'back') a = 0;
        A.copy(h.head);
      }
      if (a > 0) {
        D.subVectors(A, B).normalize();
        for (let i = 0; i < NODES; i++) {
          const u = i / (NODES - 1);
          C.lerpVectors(B, A, u);
          C.y -= Math.sin(Math.PI * u) * sag;
          const o = (n * NODES + i) * 2;
          const v = Q2.copy(C).sub(camera.position).cross(D).normalize().multiplyScalar(width * (1 + Q2w(C, camera.position)));
          rp.set([C.x + v.x, C.y + v.y, C.z + v.z, C.x - v.x, C.y - v.y, C.z - v.z], o * 3);
          for (const e of [0, 4]) rc.set([r, g, b, a], o * 4 + e);
        }
      }
      n++;
    }
    this.launchers.count = this.bolts.count = n;
    this.launchers.instanceMatrix.needsUpdate = this.bolts.instanceMatrix.needsUpdate = true;
    this.rp.needsUpdate = this.rc.needsUpdate = true;
  }
}

const Q2 = new Vector3();
/** Widen thin lines with distance so they never drop below a pixel. */
const Q2w = (p: Vector3, eye: Vector3): number => p.distanceTo(eye) * 0.012;
