/**
 * The mind of a ship. One captain drives every class; temperament comes from the class data.
 * Close, turn a flank toward the last place the Kraken was seen, light the fuses, repeat. When the
 * target dives, circle and roll kegs onto it.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { angleDelta, clamp, rng } from '../core/math';
import { ARENA_R } from '../world/terrain';
import { seaHeight } from '../world/waves';
import type { Fleet } from './fleet';
import type { Gun, Ship } from './ship';
import { BALL_G, BALL_SPEED, lob } from './shots';

const T = new Vector3();
const D = new Vector3();
const A = new Vector3();
const B = new Vector3();
const V = new Vector3();
/** Straight out from the gun being fired. Its own, because looking for friends in the line of fire uses all the others. */
const ABEAM = new Vector3();

export class Captain {
  private orbit = rng.sign();
  private orbitT = rng.range(8, 18);
  /** Reload state of the port and starboard batteries, as a whole. */
  private readonly ready = [rng.range(0.8, 2.6), rng.range(0.8, 2.6)];
  private kegT = rng.range(1, 3);
  private mortarT = 6;
  private ramT = 10;
  private ramming = 0;
  private readonly search = new Vector3();
  private searchT = 0;
  entering = true;
  private heldT = 0;

  constructor(readonly ship: Ship, private readonly ctx: Ctx, private readonly fleet: Fleet) {}

  step(dt: number): void {
    const s = this.ship;
    if (!s.alive) return;
    if (this.fleet.calm) {
      s.boost = 1;
      s.throttle = 0.34;
      return;
    }
    const { awareness: aw, vitals } = this.ctx;
    const r = Math.hypot(s.pos.x, s.pos.z);
    if (this.entering && r < ARENA_R - 34) this.entering = false;
    this.steer(dt, r);
    this.heldT = s.held ? this.heldT + dt : 0;
    for (const g of s.guns) if (g.lit >= 0) this.burn(g, dt);
    this.ready[0] -= dt;
    this.ready[1] -= dt;
    if (vitals.dead) return;
    if (aw.visible && !this.entering) this.broadside();
    this.kegs(dt);
    if (s.cls.mortar) this.mortar(dt);
  }

  private steer(dt: number, r: number): void {
    const s = this.ship, c = s.cls;
    const { awareness: aw, vitals, world } = this.ctx;
    const unseen = aw.lost > 5 || vitals.dead;
    if (unseen) {
      this.searchT -= dt;
      if (this.searchT <= 0 || Math.hypot(this.search.x - s.pos.x, this.search.z - s.pos.z) < 18) {
        this.searchT = rng.range(6, 11);
        const a = rng.range(0, Math.PI * 2), q = rng.range(24, 95);
        this.search.set(aw.lastSeen.x + Math.cos(a) * q, 0, aw.lastSeen.z + Math.sin(a) * q);
        const m = Math.hypot(this.search.x, this.search.z);
        if (m > ARENA_R - 45) this.search.multiplyScalar((ARENA_R - 45) / m);
      }
      T.copy(this.search);
    } else T.copy(aw.lastSeen);

    let tx = T.x - s.pos.x, tz = T.z - s.pos.z;
    const d = Math.max(1, Math.hypot(tx, tz));
    tx /= d;
    tz /= d;
    s.throttle = 1;
    // All sail set until there is something in range to shoot at.
    s.boost = this.entering ? 3.1 : d > c.range * 1.05 && !unseen ? 2.3 : 1;
    if (this.entering || unseen || d > Math.max(c.standoff * 1.7, c.range * 0.92)) {
      D.set(tx, 0, tz);
      if (unseen && !this.entering) s.throttle = 0.75;
    } else {
      this.orbitT -= dt;
      if (this.orbitT < 0) {
        this.orbitT = rng.range(9, 20);
        // Prefer whichever way round needs less turning.
        this.orbit = Math.sign(tz * s.fwd.x - tx * s.fwd.z) || 1;
        if (rng.chance(0.25)) this.orbit *= -1;
      }
      // Closing obliquely keeps the guns bearing all the way in.
      const radial = clamp((d - c.standoff) / (c.standoff * 0.5), -1.1, 0.8);
      D.set(tz * this.orbit + tx * radial, 0, -tx * this.orbit + tz * radial);
      s.throttle = 0.82;
    }

    // The flagship, wounded, stops being careful.
    if (c.boss && s.hp < s.maxHp * 0.5 && !unseen) {
      this.ramT -= dt;
      if (this.ramT < 0 && d > 34 && d < 120) {
        this.ramT = rng.range(15, 21);
        this.ramming = 4.6;
        this.ctx.events.emit('volleyWarn', { pos: s.pos.clone(), big: true });
      }
    }
    if (this.ramming > 0) {
      this.ramming -= dt;
      D.set(tx, 0, tz);
      s.boost = 2.7;
      s.throttle = 1;
    }

    // Keep clear of other hulls, sea stacks and the edge of the map.
    for (const o of this.fleet.ships) {
      if (o === s || !o.alive) continue;
      A.subVectors(s.pos, o.pos);
      A.y = 0;
      const q = A.length(), safe = (c.length + o.cls.length) * 0.55 + 13;
      if (q < safe && q > 0.1) D.addScaledVector(A, ((safe - q) / safe) * (2.6 / q));
    }
    if (!this.entering) {
      for (const k of world.props.stacks) {
        A.set(s.pos.x - k.x, 0, s.pos.z - k.z);
        const q = A.length(), safe = k.r + s.radius + 16;
        if (q < safe && q > 0.1) D.addScaledVector(A, ((safe - q) / safe) * (3 / q));
      }
      if (r > ARENA_R - 40) D.addScaledVector(A.set(-s.pos.x / r, 0, -s.pos.z / r), (r - (ARENA_R - 40)) / 22);
    }
    const yaw = Math.atan2(s.fwd.x, s.fwd.z);
    const err = angleDelta(yaw, Math.atan2(D.x, D.z));
    s.rudder = clamp(err * 1.7, -1, 1) * (this.entering ? 1.4 : 1);
    if (Math.abs(err) > 1.5 && !this.entering) s.throttle *= 0.62;
    if (s.astray > 0) {
      // The wheel spins as it likes.
      s.rudder = 0.75 * this.orbit;
      s.throttle *= 0.6;
      s.boost = 1;
    }
  }

  /** Port or starboard battery, fired in a ripple from bow to stern. */
  private broadside(): void {
    const s = this.ship, c = s.cls, { ctx } = this;
    if (s.up.y < 0.7 || s.hands <= 0 || s.startled > 0) return;
    A.subVectors(ctx.kraken.center(B), s.pos);
    const d = Math.hypot(A.x, A.z);
    if (d > c.range) return;
    A.y = 0;
    A.normalize();
    for (const side of [-1, 1]) {
      const i = side < 0 ? 0 : 1;
      if (this.ready[i] > 0) continue;
      const bear = -(A.x * s.right.x + A.z * s.right.z) * side;
      if (bear < (s.held ? 0.25 : 0.72)) continue;
      if (!s.held && !this.fleet.grant()) {
        this.ready[i] = 0.3;
        continue;
      }
      const batt = s.guns.filter((g) => g.alive && g.side === side && g.lit < 0).sort((p, q) => q.mount.z - p.mount.z);
      if (!batt.length) {
        this.ready[i] = 4;
        continue;
      }
      batt.forEach((g, k) => (g.lit = 0.5 + k * rng.range(0.07, 0.13)));
      this.ready[i] = (c.reload * ctx.tuning.reload * rng.range(0.88, 1.18)) / (0.4 + 0.6 * s.morale) * (s.master ? 1 : s.astray > 0 ? 1.7 : 1.25) * (c.boss && s.hp < s.maxHp * 0.35 ? 0.72 : 1);
      ctx.events.emit('volleyWarn', { pos: s.pos.clone(), big: c.length > 40 });
    }
  }

  private burn(g: Gun, dt: number): void {
    const s = this.ship, { ctx } = this;
    g.lit -= dt;
    if (g.lit < 0.42 && g.lit > 0) ctx.fx.slowMatch(s.gunMuzzle(g, A));
    if (g.lit > 0) return;
    g.lit = -1;
    const muzzle = s.gunMuzzle(g, new Vector3());
    if (muzzle.y < seaHeight(muzzle.x, muzzle.z) || s.up.y < 0.55) return;
    this.solve(muzzle, D);
    // Guns only traverse so far.
    ABEAM.copy(s.right).multiplyScalar(-g.side);
    const t = D.dot(ABEAM);
    if (t < 0.45) D.addScaledVector(ABEAM, 0.55 - t).normalize();
    if (this.blocked(muzzle, D) && rng.chance(0.65)) return;
    const big = s.cls.length > 40;
    V.copy(D).multiplyScalar(BALL_SPEED).addScaledVector(s.vel, 0.7);
    ctx.shots.ball(muzzle, V, s.cls.shot, s);
    g.recoil = 1;
    ctx.fx.muzzle(muzzle, D, big);
    s.body.addImpulseAt(ABEAM.multiplyScalar(-s.cls.mass * 0.05), muzzle);
    ctx.events.emit('cannonFire', { pos: muzzle, dir: D.clone(), big });
  }

  /** Lead the target and lob, with honest human error. */
  private solve(from: Vector3, out: Vector3): void {
    const { ctx } = this;
    const c = this.ship.cls;
    const aim = ctx.kraken.center(B);
    const v = ctx.kraken.body.vel;
    let t = aim.distanceTo(from) / BALL_SPEED;
    for (let i = 0; i < 2; i++) {
      A.copy(aim).addScaledVector(v, t * 0.88);
      t = A.distanceTo(from) / (BALL_SPEED * 0.97);
    }
    const surf = seaHeight(A.x, A.z);
    A.y = Math.max(A.y, surf - 0.8);
    A.sub(from).addScaledVector(this.ship.vel, -t * 0.7);
    lob(A, BALL_SPEED, BALL_G, out);
    const e = c.spread * ctx.tuning.spread * (this.ship.held ? 0.6 : 1);
    out.x += (rng.next() + rng.next() - 1) * e;
    out.y += (rng.next() + rng.next() - 1) * e * 0.55;
    out.z += (rng.next() + rng.next() - 1) * e;
    out.normalize();
  }

  private blocked(from: Vector3, dir: Vector3): boolean {
    const reach = this.ctx.kraken.body.pos.distanceTo(from);
    for (const o of this.fleet.ships) {
      if (o === this.ship || !o.alive) continue;
      A.subVectors(o.pos, from);
      const along = A.dot(dir);
      if (along < 0 || along > reach) continue;
      if (A.addScaledVector(dir, -along).length() < o.cls.length * 0.4) return true;
    }
    return false;
  }

  /** Anything lurking directly below gets a barrel of powder. */
  private kegs(dt: number): void {
    const s = this.ship, { ctx } = this;
    if (!s.cls.kegs || s.up.y < 0.7 || s.hands <= 0 || (s.cls.kegs < 1 && !ctx.tuning.pots)) return;
    this.kegT -= dt;
    if (this.kegT > 0) return;
    const k = ctx.kraken.body;
    const near = Math.hypot(k.pos.x - s.pos.x, k.pos.z - s.pos.z) < s.cls.length * 0.5 + 12;
    const known = ctx.awareness.lost < 7;
    if (!near || !known || k.depth < 7) {
      this.kegT = 0.4;
      return;
    }
    const n = s.cls.boss ? 3 : s.cls.length > 40 ? 2 : 1;
    this.kegT = (s.cls.boss ? 3.4 : s.cls.kegs < 1 ? 5.2 : 4.2) * ctx.tuning.reload * rng.range(0.85, 1.25);
    for (let i = 0; i < n; i++) {
      // Rolled off whichever rail is closest to you.
      s.pieces[0].local(k.pos, A);
      const side = Math.sign(A.x) || 1;
      const z = clamp(A.z + rng.range(-5, 5), -s.form.half * 0.7, s.form.half * 0.6);
      B.set(side * (s.form.beam(s.form.t(z)) + 1.2), s.form.deck(s.form.t(z)) + 1, z);
      const at = s.pieces[0].world(B, new Vector3());
      V.set((k.pos.x + k.vel.x * 1.2 - at.x) * 0.32, 3.5, (k.pos.z + k.vel.z * 1.2 - at.z) * 0.32).clampLength(0, 9);
      ctx.debris.dropKeg(s, at, V, clamp(0.9 + k.depth / 7.4, 1.6, 5.2) + i * 0.25, s.cls.kegs);
    }
  }

  private mortar(dt: number): void {
    const s = this.ship, { ctx } = this;
    this.mortarT -= dt;
    if (this.mortarT > 0 || !ctx.awareness.visible || s.held || s.startled > 0 || !s.parts.mortar || s.up.y < 0.75) return;
    const enraged = s.hp < s.maxHp * 0.66;
    this.mortarT = (enraged ? 5.6 : 8) * ctx.tuning.reload;
    const from = s.pieces[0].world(A.copy(s.parts.mortar).setY(s.parts.mortar.y + 2), new Vector3());
    const k = ctx.kraken.body;
    const n = enraged ? 4 : 2;
    for (let i = 0; i < n; i++) {
      const flight = 2.5 + i * 0.34;
      B.copy(k.pos).addScaledVector(k.vel, flight * (i === 0 ? 0.75 : rng.range(0, 1.1)));
      if (i) B.add(A.set(rng.range(-15, 15), 0, rng.range(-15, 15)));
      B.y = seaHeight(B.x, B.z);
      ctx.shots.mortar(from, B, flight, 20, s);
    }
    ctx.fx.muzzle(from, A.set(0, 1, 0), true);
    ctx.fx.explosion(from, 0.7);
    ctx.events.emit('mortarFire', { pos: from });
  }
}
