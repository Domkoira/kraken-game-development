/** All ships afloat, sinking and sunk: spawning, collisions, area damage and shared rendering. */
import { DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { blowDamage, squareness } from '../core/impact';
import { clamp, saturate, UP } from '../core/math';
import { inMedium } from '../render/medium';
import { ARENA_R } from '../world/terrain';
import { Captain } from './captain';
import { Ship, type Piece } from './ship';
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
const D = new Vector3();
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
  /** Who has just crashed into what, and until when it does not count again. */
  private met = new WeakMap<Ship, Map<object, number>>();
  private paid = new WeakMap<Ship, Map<object, { v: number; until: number }>>();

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

  /** One sphere of the row that stands in for a piece of hull. */
  private bead(s: Ship, p: Piece, i: number, n: number, out: Vector3): Vector3 {
    const L = s.cls.length * 0.86, z = p.end ? p.end * ((i + 0.5) / n) * L * 0.5 : ((i + 0.5) / n - 0.5) * L;
    // Beads ride a little below the deck, where the timber is.
    return p.world(out.set(0, (s.form.freeboard - s.cls.draft) * 0.3, z), out);
  }
  private beads(s: Ship, p: Piece): number {
    return p.end ? 2 : s.cls.length > 26 ? 4 : 3;
  }

  private hullContacts(): void {
    for (let i = 0; i < this.ships.length; i++) {
      const a = this.ships[i];
      if (!a.solid) continue;
      if (a.thrown >= 0 || a.held > 0) {
        for (const p of a.pieces) this.stone(a, p);
        if (a.solid) this.beasts(a);
      }
      for (let j = i + 1; j < this.ships.length; j++) {
        const b = this.ships[j];
        if (!b.solid) continue;
        for (const pa of a.pieces) for (const pb of b.pieces) {
          const reach = (pa.end ? 0.32 : 0.56) * a.cls.length + (pb.end ? 0.32 : 0.56) * b.cls.length;
          if (pa.body.pos.distanceToSquared(pb.body.pos) < reach * reach) this.collide(a, pa, b, pb);
        }
        // Only what flies or is swung comes in high enough for that.
        for (const [s, o] of [[a, b], [b, a]]) {
          if ((s.thrown < 0 && !s.held) || !o.solid || s.pos.distanceToSquared(o.pos) > (s.cls.length + o.cls.length) ** 2) continue;
          for (const p of s.pieces) this.rigging(s, p, o);
        }
      }
    }
  }

  /** True when this pair has not met for a moment; a grinding contact is one crash, not ninety. */
  private fresh(a: Ship, other: Ship | object, seconds = 0.55): boolean {
    let m = this.met.get(a);
    if (!m) this.met.set(a, (m = new Map()));
    if ((m.get(other) ?? -1) > this.clock) return false;
    m.set(other, this.clock + seconds);
    return true;
  }

  /**
   * A crash is one blow, as hard as its hardest moment: what sticks out touches first, and the weight comes after.
   * Returns the pace that has been paid for already, or -1 when this contact adds nothing.
   */
  private crash(a: Ship, other: object, v: number): number {
    let m = this.paid.get(a);
    if (!m) this.paid.set(a, (m = new Map()));
    const q = m.get(other), was = q && q.until > this.clock ? q.v : 0;
    if (was && v < was + 5) return -1;
    m.set(other, { v, until: was ? q!.until : this.clock + 0.55 });
    return was;
  }

  /** A hull that comes in over the rail takes the masts with it. */
  private rigging(a: Ship, pa: Piece, b: Ship): void {
    if (!b.masts.some((m) => m.state === 'up')) return;
    const { ctx } = this, n = this.beads(a, pa);
    for (let i = 0; i < n; i++) {
      this.bead(a, pa, i, n, B);
      const m = b.mastTouch(B, B, a.cls.beam * 0.42);
      if (!m) continue;
      const p = b.pieceAt(m.parts.z).body;
      const speed = pa.body.pointVel(B, D).sub(p.pointVel(B, C)).length();
      if (speed < 7 || !this.fresh(a, m, 0.5)) continue;
      const at = B.clone(), dir = D.clone().multiplyScalar(1 / speed);
      b.hitMast(m, 10 + blowDamage(pa.body.mass, speed) * 1.6 * ctx.stats.throwPower, dir, at);
      ctx.fx.splinters.burst(at, dir, 12, 14, 1.6);
      // She pays for it with some of her way.
      pa.body.vel.addScaledVector(dir, -Math.min(6, speed * 0.16));
      ctx.events.emit('shipCollision', { pos: at, speed: speed * 0.6 });
    }
  }

  private collide(a: Ship, pa: Piece, b: Ship, pb: Piece): void {
    const { ctx } = this;
    // Each hull is a row of spheres; find the deepest overlap.
    let deep = 0;
    const na = this.beads(a, pa), nb = this.beads(b, pb);
    const ra = a.cls.beam * 0.62, rb = b.cls.beam * 0.62;
    for (let i = 0; i < na; i++) {
      this.bead(a, pa, i, na, B);
      for (let j = 0; j < nb; j++) {
        this.bead(b, pb, j, nb, C);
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
    const ba = pa.body, bb = pb.body, ma = ba.mass, mb = bb.mass;
    const contact = A.clone(), n = N.clone();
    ba.pointVel(contact, B);
    bb.pointVel(contact, C);
    const vn = B.sub(C).dot(n), rel = B.length();
    ba.pos.addScaledVector(n, (deep * mb) / (ma + mb) * 0.6);
    bb.pos.addScaledVector(n, (-deep * ma) / (ma + mb) * 0.6);
    ba.sync();
    bb.sync();
    if (vn >= 0) return;
    const j = (-1.18 * vn) / (1 / ma + 1 / mb);
    ba.addImpulseAt(C.copy(n).multiplyScalar(j), contact);
    bb.addImpulseAt(C.copy(n).multiplyScalar(-j), contact);
    const speed = -vn;
    if (speed < 4.5) return;
    const flying = a.thrown >= 0 || b.thrown >= 0;
    if (!flying && !a.held && !b.held) {
      if (!this.fresh(a, b)) return;
      a.hit({ pos: contact, dir: n, amount: speed * 0.7, impulse: 0, method: 'friendly', heavy: false });
      b.hit({ pos: contact, dir: C.copy(n).negate().clone(), amount: speed * 0.7, impulse: 0, method: 'friendly', heavy: false });
      ctx.fx.woodBurst(contact, UP, 0.9);
      ctx.events.emit('shipCollision', { pos: contact, speed });
      return;
    }
    // One of them is a missile or a club. Each suffers the other's weight: most of it square on, less at a glance.
    const method: KillMethod = flying ? 'throw' : 'slam';
    const k = 1.25 * ctx.stats.throwPower, power = saturate((speed / 34) * Math.pow(Math.min(ma, mb) / 40, 0.3));
    const v = rel * squareness(speed, rel), was = this.crash(a, b, v);
    if (was < 0) return;
    a.hit({ pos: contact, dir: n, amount: (blowDamage(mb, v) - blowDamage(mb, was)) * k, impulse: 0, method, heavy: speed > 9 });
    b.hit({ pos: contact, dir: n.clone().negate(), amount: (blowDamage(ma, v) - blowDamage(ma, was)) * k, impulse: 0, method, heavy: speed > 9 });
    ctx.fx.woodBurst(contact, UP, 1.2 + power * 2.2);
    if (speed > 9) {
      ctx.fx.shake(0.25 + power * 0.5, contact);
      ctx.hitstop(0.04 + power * 0.08);
      ctx.fx.splinters.burst(contact, UP, 14 + Math.round(power * 26), 15, 1.8, 1.3);
    }
    ctx.events.emit('shipCollision', { pos: contact, speed: speed * (1 + power * 0.6) });
  }

  /** Sea stacks, reefs, old wrecks and the sea floor. A hull in your arms or in flight breaks on them. */
  private stone(s: Ship, p: Piece): void {
    const { world, fx, events } = this.ctx;
    const n = this.beads(s, p), r = s.cls.beam * 0.5, b = p.body;
    for (let i = 0; i < n; i++) {
      this.bead(s, p, i, n, B);
      let pen = 0;
      const floor = world.terrain.height(B.x, B.z) + r;
      if (B.y < floor) {
        world.terrain.normal(B.x, B.z, N);
        pen = (floor - B.y) * N.y;
      }
      for (const q of world.props.solids) {
        const reach = q.r + r;
        if (Math.abs(q.c.x - B.x) > reach || Math.abs(q.c.y - B.y) > reach || Math.abs(q.c.z - B.z) > reach) continue;
        const d = q.c.distanceTo(B);
        if (reach - d <= pen) continue;
        pen = reach - d;
        N.subVectors(B, q.c).multiplyScalar(1 / Math.max(d, 0.01));
      }
      if (pen <= 0) continue;
      b.pos.addScaledVector(N, pen * 0.7);
      b.sync();
      A.copy(B).addScaledVector(N, -r * 0.8);
      const vn = b.pointVel(A, C).dot(N);
      if (vn >= 0) continue;
      // Against something that cannot move, only her own weight counts, and turning takes some of it up.
      b.addImpulseAt(C.copy(N).multiplyScalar(-vn * 1.12 * b.mass * 0.55), A);
      b.vel.multiplyScalar(0.94);
      const speed = -vn;
      if (speed < 5) continue;
      const was = this.crash(s, world, speed);
      if (was < 0) continue;
      const at = A.clone(), dir = N.clone(), k = saturate(speed / 30);
      fx.woodBurst(at, dir, 1.2 + k * 2);
      fx.splinters.burst(at, dir, 12 + Math.round(k * 24), 14, 1.7, 1.2);
      if (at.y < 2) fx.silt(at, 1 + k * 3);
      fx.shake(0.2 + k * 0.45, at);
      if (speed > 10) this.ctx.hitstop(0.05 + k * 0.05);
      events.emit('shipCollision', { pos: at, speed: speed * 1.3 });
      s.hit({ pos: at, dir, amount: (blowDamage(b.mass, speed) - blowDamage(b.mass, was)) * 1.7 * this.ctx.stats.throwPower, impulse: 0, method: s.held ? 'slam' : 'throw', heavy: speed > 9 });
      return;
    }
  }

  /** A flying hull does not stop for a Mosasaurus. */
  private beasts(s: Ship): void {
    const { mosas, stats, fx, events } = this.ctx;
    for (const p of s.pieces) {
      if (p.body.vel.lengthSq() < 81) continue;
      for (const m of mosas.list) {
        if (!m.alive || m.gap(p.body.pos) > s.cls.length * 0.6 + 6) continue;
        for (let i = 1; i < 12; i += 2) {
          m.node(i, A);
          if (!s.contains(p.local(A, B), 1.4, p)) continue;
          // Both may be in your arms, going the same way.
          const v = p.body.pointVel(A, C).sub(m.nodeVel(i, B)).length();
          if (v < 9) break;
          if (this.fresh(s, m)) {
            const dir = C.clone().normalize(), at = A.clone();
            mosas.hurt(m, blowDamage(p.body.mass, v) * 1.1 * stats.throwPower, at, dir, s.held ? 'slam' : 'throw', 120);
            p.body.vel.multiplyScalar(0.8);
            fx.shake(0.4, at);
            events.emit('shipCollision', { pos: at, speed: v });
          }
          break;
        }
      }
    }
  }

  /** The Kraken's body is solid. Swim into a hull fast enough and the hull loses. */
  private krakenContact(): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    if (ctx.vitals.dead) return;
    for (const s of this.ships) {
      if (!s.solid || s.gap(k.pos) > 16) continue;
      for (const p of s.pieces) {
        for (const h of [-1.6, 3.2, 8]) {
          A.copy(k.pos).addScaledVector(k.axis, h);
          p.local(A, B);
          const r = h > 5 ? 2.1 : 2.9;
          const pen = s.penetration(B, r, N, p);
          if (pen <= 0) continue;
          N.applyQuaternion(p.body.quat);
          const point = A.clone().addScaledVector(N, -r);
          k.pos.addScaledVector(N, pen * (s.held ? 0.35 : 0.8));
          p.body.pointVel(point, C);
          const vn = k.vel.dot(N) - C.dot(N);
          if (vn >= 0) continue;
          const ms = p.body.mass;
          const j = (-1.05 * vn) / (1 / KRAKEN_MASS + 1 / ms);
          k.vel.addScaledVector(N, j / KRAKEN_MASS);
          p.body.addImpulseAt(C.copy(N).multiplyScalar(-j * 0.85), point);
          if (s.held || !s.alive) continue;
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
            const power = speed * 1.45 * ctx.stats.ram * ctx.awareness.edge();
            if (ambush) s.startle(1.2 + 2.2 * ctx.awareness.guise);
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
  }

  /** Radial damage to every hull. Falls off from the nearest point of each hull, not its centre. */
  blast(pos: Vector3, radius: number, amount: number, method: KillMethod, byKraken: boolean, impulse = 1, except: Ship | null = null): number {
    let n = 0;
    for (const s of [...this.ships]) {
      if (!s.solid || s === except || s.gap(pos) > radius) continue;
      const p = s.pieceNear(pos);
      p.local(pos, A);
      const z = clamp(A.z, p.end > 0 ? 0 : -s.form.half, p.end < 0 ? 0 : s.form.half), t = s.form.t(z);
      A.set(clamp(A.x, -s.form.beam(t), s.form.beam(t)), clamp(A.y, s.form.keel(t), s.deckAt(z)), z);
      const at = p.world(A, new Vector3());
      const d = at.distanceTo(pos);
      if (d > radius) continue;
      n++;
      const k = Math.pow(1 - d / radius, 0.75);
      const dir = new Vector3().subVectors(d > 0.6 ? at : p.body.pos, pos);
      dir.y = Math.abs(dir.y) + 0.35 * dir.length() + 0.1;
      dir.normalize();
      // Great hulls are heaved more than they are spun.
      const heft = Math.min(1, Math.sqrt(60 / s.cls.mass));
      const lever = p.body.pos.clone().lerp(at, Math.pow(heft, 0.4));
      s.hit({ pos: at, dir, amount: amount * (0.25 + 0.75 * k), impulse: p.body.mass * 9 * k * impulse * (0.35 + 0.65 * heft), method, heavy: byKraken || k > 0.6, lever });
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
