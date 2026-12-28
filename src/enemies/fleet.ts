/** All ships afloat, sinking and sunk: spawning, collisions, area damage and shared rendering. */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { clamp, UP } from '../core/math';
import { inMedium } from '../render/medium';
import { ARENA_R } from '../world/terrain';
import { Captain } from './captain';
import { Ship } from './ship';
import { SHIPS, type ShipClassId } from './shipClasses';
import { cannonGeometry } from './shipGeometry';

const GUN_CAP = 150;
const WRECKS = 7;
/** Effective mass of the Kraken in collisions, tonnes. */
export const KRAKEN_MASS = 260;

const M = new Matrix4();
const L = new Matrix4();
const Q = new Quaternion();
const S = new Vector3();
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const N = new Vector3();

export class Fleet {
  readonly ships: Ship[] = [];
  readonly group = new Group();
  /** Captains hold course and hold fire (title screen). */
  calm = false;
  private readonly captains = new Map<Ship, Captain>();
  private readonly guns: InstancedMesh;
  private readonly volleys: number[] = [];
  private clock = 0;
  private ramT = 0;

  constructor(private readonly ctx: Ctx) {
    this.guns = new InstancedMesh(cannonGeometry(), inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.35 }), { key: 'plain', yields: 0.3 }), GUN_CAP);
    this.guns.instanceMatrix.setUsage(DynamicDrawUsage);
    this.guns.frustumCulled = false;
    this.guns.count = 0;
    ctx.world.scene.add(this.group, this.guns);
  }

  get alive(): number {
    let n = 0;
    for (const s of this.ships) if (s.alive) n++;
    return n;
  }
  get boss(): Ship | null {
    return this.ships.find((s) => s.cls.boss && s.alive) ?? null;
  }

  clear(): void {
    for (const s of this.ships) s.dispose();
    this.ships.length = 0;
    this.captains.clear();
    this.volleys.length = 0;
  }

  spawn(id: ShipClassId, x: number, z: number, yaw: number): Ship {
    const s = new Ship(SHIPS[id], this.ctx, this.ctx.tuning.hull);
    s.place(x, z, yaw);
    this.ships.push(s);
    this.captains.set(s, new Captain(s, this.ctx, this));
    this.group.add(s.pieces[0].group);
    this.ctx.powder.muster(s);
    this.ctx.crew.muster(s);
    this.ctx.harpoons.arm(s);
    return s;
  }

  /** Sail in through a gap between the sea stacks, away from the Kraken. */
  arrive(id: ShipClassId, bearing: number): Ship {
    const R = ARENA_R + 62;
    const stacks = this.ctx.world.props.stacks;
    let best = bearing, score = -1e9;
    for (let i = 0; i < 16; i++) {
      const a = bearing + (i - 7.5) * 0.085;
      const x = Math.sin(a) * R, z = Math.cos(a) * R;
      let clear = 60;
      for (const k of stacks) {
        // Distance from the stack to the radial line of approach.
        const along = clamp((k.x * x + k.z * z) / (R * R), 0, 1.2);
        clear = Math.min(clear, Math.hypot(k.x - x * along, k.z - z * along) - k.r);
      }
      for (const o of this.ships) if (o.alive) clear = Math.min(clear, Math.hypot(o.pos.x - x, o.pos.z - z) - o.radius);
      const v = clear - Math.abs(a - bearing) * 14;
      if (v > score) {
        score = v;
        best = a;
      }
    }
    return this.spawn(id, Math.sin(best) * R, Math.cos(best) * R, best + Math.PI);
  }

  /** Only so many ships may open fire at once; the rest hold a moment. Keeps volleys readable. */
  grant(): boolean {
    const now = this.clock;
    while (this.volleys.length && now - this.volleys[0] > 2.1) this.volleys.shift();
    if (this.volleys.length >= this.ctx.tuning.volleys) return false;
    this.volleys.push(now);
    return true;
  }

  step(dt: number): void {
    this.clock += dt;
    this.ramT = Math.max(0, this.ramT - dt);
    for (const s of this.ships) {
      this.captains.get(s)?.step(dt);
      s.step(dt);
    }
    this.hullContacts();
    this.krakenContact();
  }

  private hullContacts(): void {
    for (let i = 0; i < this.ships.length; i++) {
      const a = this.ships[i];
      if (!a.solid) continue;
      if (a.thrown >= 0) this.thrownIntoRocks(a);
      for (let j = i + 1; j < this.ships.length; j++) {
        const b = this.ships[j];
        if (!b.solid || a.pos.distanceTo(b.pos) > a.radius + b.radius) continue;
        this.collide(a, b);
      }
    }
  }

  private collide(a: Ship, b: Ship): void {
    const { ctx } = this;
    // Each hull is a row of spheres; find the deepest overlap.
    let deep = 0;
    const na = a.cls.length > 26 ? 4 : 3, nb = b.cls.length > 26 ? 4 : 3;
    const ra = a.cls.beam * 0.62, rb = b.cls.beam * 0.62;
    for (let i = 0; i < na; i++) {
      B.copy(a.pos).addScaledVector(a.fwd, ((i + 0.5) / na - 0.5) * a.cls.length * 0.86);
      for (let j = 0; j < nb; j++) {
        C.copy(b.pos).addScaledVector(b.fwd, ((j + 0.5) / nb - 0.5) * b.cls.length * 0.86);
        const d = B.distanceTo(C);
        const p = ra + rb - d;
        if (p > deep) {
          deep = p;
          N.subVectors(B, C).multiplyScalar(1 / Math.max(d, 0.01));
          A.lerpVectors(B, C, ra / (ra + rb));
        }
      }
    }
    if (deep <= 0) return;
    const ma = a.body.mass, mb = b.body.mass;
    const contact = A.clone(), n = N.clone();
    a.body.pointVel(contact, B);
    b.body.pointVel(contact, C);
    const vn = B.sub(C).dot(n);
    a.pos.addScaledVector(n, (deep * mb) / (ma + mb) * 0.6);
    b.pos.addScaledVector(n, (-deep * ma) / (ma + mb) * 0.6);
    a.body.sync();
    b.body.sync();
    if (vn >= 0) return;
    const j = (-1.18 * vn) / (1 / ma + 1 / mb);
    a.body.addImpulseAt(C.copy(n).multiplyScalar(j), contact);
    b.body.addImpulseAt(C.copy(n).multiplyScalar(-j), contact);
    const speed = -vn;
    const thrown = a.thrown >= 0 ? a : b.thrown >= 0 ? b : null;
    if (thrown && speed > 7) {
      const other = thrown === a ? b : a;
      const k = clamp(speed / 20, 0.55, 1.5) * ctx.stats.throwPower;
      const dir = C.copy(n).multiplyScalar(thrown === a ? -1 : 1).clone();
      thrown.thrown = -1;
      ctx.fx.explosion(contact, 1.6);
      ctx.fx.woodBurst(contact, dir, 2.4);
      ctx.fx.shake(0.6, contact);
      ctx.hitstop(0.11);
      other.hit({ pos: contact, dir, amount: (100 + thrown.cls.mass * 0.55) * k, impulse: 0, method: 'throw', heavy: true });
      thrown.hit({ pos: contact, dir: dir.clone().negate(), amount: 90 + thrown.maxHp * 0.6, impulse: 0, method: 'throw', heavy: true });
      ctx.events.emit('shipCollision', { pos: contact, speed: speed * 1.5 });
    } else if (speed > 4.5) {
      const heldHit = a.held || b.held ? 2.2 : 0.7;
      a.hit({ pos: contact, dir: n, amount: speed * heldHit, impulse: 0, method: a.held || b.held ? 'throw' : 'friendly', heavy: false });
      b.hit({ pos: contact, dir: C.copy(n).negate().clone(), amount: speed * heldHit, impulse: 0, method: a.held || b.held ? 'throw' : 'friendly', heavy: false });
      ctx.fx.woodBurst(contact, UP, 0.9);
      ctx.events.emit('shipCollision', { pos: contact, speed });
    }
  }

  private thrownIntoRocks(s: Ship): void {
    for (const r of this.ctx.world.props.solids) {
      const d = r.c.distanceTo(s.pos);
      const reach = r.r + s.cls.beam * 0.7;
      if (d > reach) continue;
      N.subVectors(s.pos, r.c).multiplyScalar(1 / Math.max(d, 0.01));
      const vn = s.vel.dot(N);
      if (vn > -5) continue;
      s.vel.addScaledVector(N, -vn * 1.3);
      s.thrown = -1;
      A.copy(s.pos).addScaledVector(N, -s.cls.beam * 0.5);
      this.ctx.fx.explosion(A, 1.3);
      this.ctx.fx.shake(0.5, A);
      s.hit({ pos: A.clone(), dir: N.clone(), amount: 60 - vn * 6, impulse: 0, method: 'throw', heavy: true });
      this.ctx.events.emit('shipCollision', { pos: A.clone(), speed: -vn });
      return;
    }
  }

  /** The Kraken's body is solid. Swim into a hull fast enough and the hull loses. */
  private krakenContact(): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    if (ctx.vitals.dead) return;
    for (const s of this.ships) {
      if (!s.alive || s.pos.distanceTo(k.pos) > s.radius + 16) continue;
      const p = s.pieces[0];
      for (const h of [-1.6, 3.2, 8]) {
        A.copy(k.pos).addScaledVector(k.axis, h);
        p.local(A, B);
        const r = h > 5 ? 2.1 : 2.9;
        const pen = s.penetration(B, r, N);
        if (pen <= 0) continue;
        N.applyQuaternion(s.body.quat);
        const point = A.clone().addScaledVector(N, -r);
        k.pos.addScaledVector(N, pen * (s.held ? 0.35 : 0.8));
        s.body.pointVel(point, C);
        const vn = k.vel.dot(N) - C.dot(N);
        if (vn >= 0) continue;
        const ms = s.body.mass;
        const j = (-1.05 * vn) / (1 / KRAKEN_MASS + 1 / ms);
        k.vel.addScaledVector(N, j / KRAKEN_MASS);
        s.body.addImpulseAt(C.copy(N).multiplyScalar(-j * 0.85), point);
        if (s.held) continue;
        const speed = -vn;
        const shipLed = -s.vel.dot(N) < -6 && s.vel.length() > 8.5;
        if (this.ramT > 0) continue;
        if (shipLed && k.speed < 14 && s.cls.boss) {
          this.ramT = 1.4;
          ctx.vitals.damage(20 * ctx.tuning.damage, point, 'ram');
          ctx.fx.shake(0.6, point);
          ctx.events.emit('shipCollision', { pos: point, speed: 12 });
        } else if (speed > 15 && k.speed > 15) {
          this.ramT = 0.7;
          const ambush = ctx.awareness.canAmbush;
          const power = speed * 1.45 * ctx.stats.ram * (ambush ? 1.6 : 1);
          s.hit({ pos: point, dir: N.clone().negate(), amount: power, impulse: 0, method: 'ram', heavy: true });
          ctx.fx.woodBurst(point, N.clone().negate(), 1.5);
          ctx.fx.shake(0.45, point);
          ctx.hitstop(0.06);
          ctx.awareness.reveal(3);
          ctx.events.emit('strikeHit', { pos: point, heavy: true, kind: 'ship', damage: power, ambush });
        }
      }
    }
  }

  /** Radial damage to every hull. Falls off from the nearest point of each hull, not its centre. */
  blast(pos: Vector3, radius: number, amount: number, method: KillMethod, byKraken: boolean, impulse = 1, except: Ship | null = null): number {
    let n = 0;
    for (const s of [...this.ships]) {
      if (!s.solid || s === except || s.pos.distanceTo(pos) > radius + s.radius) continue;
      const p = s.pieces[0];
      p.local(pos, A);
      const z = clamp(A.z, -s.form.half, s.form.half), t = s.form.t(z);
      A.set(clamp(A.x, -s.form.beam(t), s.form.beam(t)), clamp(A.y, s.form.keel(t), s.deckAt(z)), z);
      const at = p.world(A, new Vector3());
      const d = at.distanceTo(pos);
      if (d > radius) continue;
      n++;
      const k = Math.pow(1 - d / radius, 0.75);
      const dir = new Vector3().subVectors(d > 0.6 ? at : s.pos, pos);
      dir.y = Math.abs(dir.y) + 0.35 * dir.length() + 0.1;
      dir.normalize();
      // Great hulls are heaved more than they are spun.
      const heft = Math.min(1, Math.sqrt(60 / s.cls.mass));
      const lever = s.pos.clone().lerp(at, Math.pow(heft, 0.4));
      s.hit({ pos: at, dir, amount: amount * (0.25 + 0.75 * k), impulse: s.cls.mass * 9 * k * impulse * (0.35 + 0.65 * heft), method, heavy: byKraken || k > 0.6, lever });
      this.ctx.crew.blast(s, pos, dir, radius * 0.8, 1.1 * k + 0.2);
      this.ctx.powder.shock(s, pos, radius);
    }
    return n;
  }

  /** Closest living ship to a point, by hull distance. */
  nearest(p: Vector3, max: number): Ship | null {
    let best: Ship | null = null, bd = max;
    for (const s of this.ships) {
      if (!s.alive) continue;
      const d = s.pos.distanceTo(p) - s.cls.length * 0.3;
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  present(dt: number): void {
    let n = 0;
    for (const s of this.ships) {
      s.present(dt);
      const scale = s.cls.length > 40 ? 1.3 : s.cls.length > 26 ? 1.1 : 0.95;
      for (const g of s.guns) {
        if (!g.alive || n >= GUN_CAP) continue;
        const p = s.pieces.length > 1 ? s.pieces[g.mount.z > 0 ? 1 : 0] : s.pieces[0];
        Q.setFromAxisAngle(UP, g.side > 0 ? 0 : Math.PI);
        L.compose(A.set(g.mount.x - g.side * g.recoil * 0.9, g.mount.y, g.mount.z), Q, S.setScalar(scale));
        this.guns.setMatrixAt(n++, M.multiplyMatrices(p.group.matrix, L));
      }
    }
    this.guns.count = n;
    this.guns.instanceMatrix.needsUpdate = true;
    // Old wrecks sink into the silt to make room for new ones.
    const wrecks = this.ships.filter((s) => s.wreck);
    if (wrecks.length > WRECKS && !wrecks.some((s) => s.gone > 0)) wrecks[0].gone = 0.001;
    for (let i = this.ships.length - 1; i >= 0; i--) {
      const s = this.ships[i];
      if (s.gone > 6) {
        s.dispose();
        this.captains.delete(s);
        this.ships.splice(i, 1);
      }
    }
  }
}
