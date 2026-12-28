/**
 * The mouth as a weapon. Opened in time it swallows the iron fired at you, a volley's worth if you are
 * greedy. What it holds glows through the mantle until it is spat back, white hot, at whatever the crosshair
 * covers. Then the throat has to cool.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, closestOnSegment, damp, UP } from '../core/math';
import type { Ship } from '../enemies/ship';

/** Seconds the mouth stays open, and how long it waits for the rest of a volley after each gulp. */
const OPEN = 1.7;
const MORE = 0.75;
/** Anything this close to the beak is swallowed. */
const GULP = 2.7;
const MISS = 2.5;
const BEAT = 0.14;
export const SPIT_SPEED = 92;
const SPIT_DAMAGE = 62;
const RANGE = 130;

const M = new Vector3();
const T = new Vector3();
const A = new Vector3();
const B = new Vector3();

export class Maw {
  state: 'shut' | 'open' | 'spit' = 'shut';
  /** What each mouthful is worth: 1 for a cannonball, more for a shell or a keg. */
  readonly belly: number[] = [];
  /** Seconds until the throat has cooled. */
  cooldown = 0;
  /** Ship a salvo would seek right now, and the spot on it, in ship space. */
  quarry: Ship | null = null;
  readonly spot = new Vector3();
  private full = 1;
  private t = 0;
  private heat = 0;
  /** Where the last mouthful is, from the beak (0) to the belly (1). */
  private lump = 0;
  /** Opened for something an arm is bringing it, 0..1. */
  bite = 0;

  constructor(private readonly ctx: Ctx) {}

  get capacity(): number {
    return this.ctx.stats.mawCap;
  }
  get loaded(): boolean {
    return this.belly.length > 0;
  }
  /** Mouth open or spitting: it wants to face the crosshair. */
  get busy(): boolean {
    return this.state !== 'shut';
  }
  get ready(): boolean {
    return this.state === 'shut' && this.cooldown <= 0 && !this.loaded;
  }
  /** Whether a volley fired from this far away could be swallowed: the cue on screen asks. */
  tempted(distance: number): boolean {
    const { kraken, grab, rupture, vitals } = this.ctx;
    return this.ready && distance < 95 && kraken.body.depth < 12 && !grab.holding && !rupture.charging && !vitals.dead;
  }
  /** 0..1: how far the throat has cooled. */
  get cooled(): number {
    return 1 - clamp(this.cooldown / this.full, 0, 1);
  }
  /** Room for iron handed to it. */
  get hungry(): boolean {
    return this.state !== 'spit' && this.cooldown <= 0 && this.belly.length < this.capacity;
  }
  /** Share of the time left before the mouth closes. */
  get left(): number {
    return this.state === 'open' ? clamp(this.t / OPEN, 0, 1) : 0;
  }

  reset(): void {
    this.state = 'shut';
    this.belly.length = 0;
    this.cooldown = this.heat = this.lump = this.bite = 0;
    this.quarry = null;
    for (const s of this.ctx.shots.live) s.drawn = false;
  }

  /** World position of the beak. */
  mouth(out: Vector3): Vector3 {
    const f = this.ctx.kraken.body;
    return out.copy(f.pos).addScaledVector(f.axis, -4.2).addScaledVector(f.fwd, 0.5);
  }

  press(): void {
    const { vitals, rupture, grab, events, awareness } = this.ctx;
    if (vitals.dead || rupture.charging || rupture.bursting || grab.phase === 'feed' || this.state === 'spit') return;
    if (this.loaded) {
      this.close();
      this.state = 'spit';
      this.t = 0.13;
      awareness.reveal(4);
      return;
    }
    if (this.state === 'open') return;
    if (this.cooldown > 0) {
      events.emit('mawBusy', {});
      return;
    }
    this.state = 'open';
    this.t = OPEN;
    events.emit('mawOpen', { pos: this.mouth(new Vector3()) });
  }

  private close(): void {
    this.state = 'shut';
    for (const s of this.ctx.shots.live) s.drawn = false;
  }

  private rest(seconds: number): void {
    this.cooldown = this.full = seconds;
  }

  step(dt: number): void {
    const { kraken, rupture, vitals, events } = this.ctx;
    if (this.state === 'open') {
      if (rupture.charging || vitals.dead) this.close();
      else this.inhale(dt);
      if (this.state === 'open' && (this.t <= 0 || this.belly.length >= this.capacity)) {
        this.close();
        if (!this.loaded) {
          this.rest(MISS);
          events.emit('mawMiss', {});
        }
      }
    } else if (this.state === 'spit') {
      this.t -= dt;
      if (this.t <= 0) {
        this.fire(this.belly.pop()!);
        this.t += BEAT;
        if (!this.loaded) {
          this.state = 'shut';
          this.rest(this.ctx.stats.mawCooldown);
        }
      }
    } else if (!this.loaded) this.cooldown = Math.max(0, this.cooldown - dt);

    const n = this.belly.length;
    this.lump = this.state === 'spit' ? Math.max(0, this.lump - dt * 9) : Math.min(1, this.lump + dt / 0.45);
    this.heat = damp(this.heat, n ? Math.min(1, 0.5 + n * 0.2) : 0, n ? 12 : 4, dt);
    this.bite = Math.max(0, this.bite - dt * 5);
    kraken.gape = damp(kraken.gape, this.state === 'open' ? 1 : this.state === 'spit' ? 0.85 : Math.min(1, this.bite), this.busy || this.bite > 0 ? 17 : 7, dt);
    kraken.heat = this.heat;
    kraken.lump = this.lump;
  }

  // ---------------------------------------------------------------- in

  private inhale(dt: number): void {
    const { shots, debris, fx, guard, rig, stats } = this.ctx;
    this.t -= dt;
    guard.suspend(0.12);
    const m = this.mouth(M), reach = stats.mawReach;
    fx.inhale(m, rig.dir, reach);
    for (const s of shots.live) {
      if (s.reflected || s.dead || this.belly.length >= this.capacity) continue;
      s.drawn = this.draw(s.pos, s.vel, m, reach, dt, s.kind === 'mortar');
      if (!s.drawn) continue;
      closestOnSegment(m, s.prev, s.pos, B);
      if (B.distanceTo(m) > GULP) continue;
      s.dead = true;
      this.swallow(s.kind === 'mortar' ? 1.6 : 1);
    }
    // Powder sinking toward you goes down just as well.
    for (const d of debris.items) {
      if (d.kind !== 'keg' || d.held || d.dead || d.thrown >= 0 || d.fuse < 0 || this.belly.length >= this.capacity) continue;
      if (!this.draw(d.pos, d.vel, m, reach, dt, true) || d.pos.distanceTo(m) > GULP + d.radius) continue;
      d.dead = true;
      this.swallow(1.8);
    }
  }

  /** Suction. Returns false for anything outside the cone in front of the mouth. */
  private draw(pos: Vector3, vel: Vector3, m: Vector3, reach: number, dt: number, anywhere: boolean): boolean {
    A.subVectors(m, pos);
    const d = A.length();
    if (d > reach) return false;
    A.multiplyScalar(1 / Math.max(d, 0.01));
    if (d > 6.5 && -A.dot(this.ctx.rig.dir) < (anywhere ? -0.35 : 0.2)) return false;
    vel.lerp(A.multiplyScalar(clamp(vel.length(), 34, 66)), 1 - Math.exp(-(9 + 70 / (d + 2)) * dt));
    return true;
  }

  /** Something rich has gone down: watch it travel. */
  relish(): void {
    this.lump = 0;
    this.heat = 1.6;
  }

  /** Iron fed to it by hand. */
  take(worth: number): void {
    this.mouth(M);
    this.swallow(worth);
  }

  private swallow(worth: number): void {
    const { kraken, vitals, fx, events, hitstop, slowmo } = this.ctx;
    this.belly.push(worth);
    this.t = Math.max(this.t, MORE);
    this.lump = 0;
    this.heat = Math.max(this.heat, 0.5);
    kraken.body.squash = -0.45;
    vitals.gain(5);
    fx.bubbles(M, 14, 1.6);
    fx.embers(M, 8, 5);
    fx.shake(0.14);
    hitstop(0.035);
    if (this.belly.length === 1) slowmo(0.55, 0.2);
    events.emit('gulp', { pos: M.clone(), count: this.belly.length });
  }

  // ---------------------------------------------------------------- out

  /** Once per frame: what a salvo would seek. The ship under the crosshair, or the one closest to it. */
  scan(): void {
    this.quarry = null;
    if (!this.loaded) return;
    const { grab, rig, fleet } = this.ctx;
    const h = grab.aim.hit;
    if (h.ship?.solid && !h.soft) {
      this.quarry = h.ship;
      // Into her side, not at the line of the rail.
      const { form } = h.ship, { spot } = this;
      h.ship.pieces[0].local(h.point, spot);
      spot.y = Math.min(spot.y, form.deck(form.t(spot.z)) * 0.5);
      spot.x *= 0.6;
      return;
    }
    if (h.kind === 'mosa') return;
    const o = this.mouth(M);
    let best = 1;
    for (const s of fleet.ships) {
      if (!s.alive) continue;
      A.copy(s.pos).addScaledVector(s.up, s.form.freeboard * 0.35).sub(o);
      const d = A.length();
      if (d > RANGE) continue;
      // A long hull is a wide target, and height is judged loosely: the lens sits well above the mouth.
      const yaw = Math.abs(Math.atan2(A.x * rig.right.x + A.z * rig.right.z, A.x * rig.flat.x + A.z * rig.flat.z));
      const wide = Math.max(0, yaw - (s.cls.length * 0.3) / d);
      const score = wide / 0.4 + (d / RANGE) * 0.5;
      if (wide > 0.36 || score > best) continue;
      best = score;
      this.quarry = s;
      this.spot.set(0, s.form.freeboard * 0.35, 0);
    }
  }

  private fire(worth: number): void {
    const { ctx } = this;
    const { kraken, grab, rig, fx, events, shots, stats } = ctx;
    const m = this.mouth(M), q = this.quarry?.solid ? this.quarry : null;
    if (q) {
      q.pieces[0].world(T.copy(this.spot), T);
      T.addScaledVector(q.vel, T.distanceTo(m) / SPIT_SPEED);
    } else {
      const beast = grab.aim.hit.mosa;
      T.copy(grab.aim.point);
      if (beast) T.addScaledVector(beast.dir, (beast.speed * T.distanceTo(m)) / SPIT_SPEED);
    }
    A.subVectors(T, m).normalize();
    // Never back through its own head.
    if (A.dot(rig.dir) < 0.2) A.copy(rig.dir);
    const out = m.clone().addScaledVector(A, 2.2);
    shots.spit(out, B.copy(A).multiplyScalar(SPIT_SPEED), SPIT_DAMAGE * worth * stats.mawPower, worth, q, this.spot);
    kraken.body.vel.addScaledVector(A, -9);
    kraken.body.squash = 0.4;
    fx.muzzle(B.copy(out).addScaledVector(A, 3.5), A, false);
    fx.bubbles(out, 22, 2, B.copy(A).multiplyScalar(16));
    fx.shell(out, 7, 0.28, 0xffb066);
    fx.shake(0.32);
    rig.punch(A, -1.1);
    rig.fovKick += 3;
    ctx.hitstop(0.03);
    for (const a of kraken.arms) if (a.task === 'idle') a.kick(m, B.copy(A).multiplyScalar(-34).addScaledVector(UP, 6), 26);
    events.emit('spit', { pos: out, dir: A.clone(), left: this.belly.length });
  }
}
