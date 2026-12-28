/**
 * Swimming. Thrust-based with exponential drag: fast to respond, slow to forget. Buoyancy, gravity
 * and re-entry are continuous across the surface, so a breach is just a sprint that ran out of sea.
 */
import { Quaternion, Vector3 } from 'three';
import { basisFromUpForward, clamp, damp, dampAngle, lerp, smoothstep, UP, saturate } from '../core/math';
import type { EventBus } from '../core/events';
import { seaHeight } from '../world/waves';
import { ARENA_R } from '../world/terrain';
import type { World } from '../world/world';
import type { BodyFrame } from './poses';

export interface MoveIntent {
  /** Desired direction in world space, length 0..1. */
  wish: Vector3;
  sprint: boolean;
  dodge: boolean;
  /** Facing the body turns toward (camera or attack direction). */
  faceYaw: number;
  /** 0..1 multipliers from guard, charge, harpoons, held weight. */
  slow: number;
  turnRate: number;
  /** Gaze direction, and how far the body rears back from it to bring the arms forward (0..1). */
  aim: Vector3;
  stance: number;
  /** The lens's up axis and its height above the body along it: the mantle stays under that line. */
  lensUp: Vector3;
  lensGap: number;
}

export interface MoveStats {
  swim: number;
  sprint: number;
  dodgeCharges: number;
  dodgeRegen: number;
}

const FLOAT = 0.6;
const GRAVITY = 25;

export class KrakenBody implements BodyFrame {
  readonly pos = new Vector3(0, -16, 0);
  readonly vel = new Vector3();
  readonly quat = new Quaternion();
  readonly axis = new Vector3(0, 1, 0);
  readonly fwd = new Vector3(0, 0, 1);
  readonly right = new Vector3(-1, 0, 0);
  speed = 0;
  time = 0;
  surfaced = 0;
  stroke = 0;
  seaY = 0;

  yaw = 0;
  depth = 16;
  sprinting = false;
  airborne = false;
  /** Remaining time in the committed burst of a dodge. */
  dodgeT = 0;
  readonly dodgeDir = new Vector3(0, 0, 1);
  dodges = 2;
  private dodgeRefill = 0;
  iframes = 0;
  /** Set for one step when the body falls back through the surface. */
  slam = 0;
  leapt = false;
  /** Seconds since leaving the water, for breach detection. */
  airTime = 0;
  /** Squash and stretch along the mantle axis. */
  squash = 0;
  private squashV = 0;
  private readonly axisV = new Vector3();
  /** Smoothed inertia used to bend the mantle. */
  readonly bend = new Vector3();
  private readonly lastVel = new Vector3();
  private wakeT = 0;
  outOfBounds = 0;

  private static readonly a = new Vector3();
  private static readonly b = new Vector3();
  private static readonly q = new Quaternion();

  constructor(private readonly world: World, private readonly events: EventBus) {}

  spawn(x: number, y: number, z: number, yaw: number): void {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.axis.copy(UP);
    this.axisV.set(0, 0, 0);
    this.dodgeT = 0;
    this.dodges = 2;
    this.iframes = 0;
    this.airborne = false;
    this.leapt = false;
    this.refresh();
  }

  private refresh(): void {
    this.fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    basisFromUpForward(this.axis, this.fwd, this.quat);
    this.speed = this.vel.length();
    this.seaY = seaHeight(this.pos.x, this.pos.z);
    this.depth = this.seaY - this.pos.y;
    this.surfaced = smoothstep(8, 1.6, this.depth);
  }

  step(dt: number, m: MoveIntent, st: MoveStats): void {
    const { a, b, q } = KrakenBody;
    this.time += dt;
    this.slam = 0;
    this.seaY = seaHeight(this.pos.x, this.pos.z);
    const over = this.pos.y - (this.seaY - FLOAT);
    const wet = 1 - smoothstep(0.4, 2.4, over);

    // Dodge: a jet burst with brief invulnerability, two charges.
    if (this.dodges < st.dodgeCharges) {
      this.dodgeRefill += dt / st.dodgeRegen;
      if (this.dodgeRefill >= 1) {
        this.dodgeRefill = 0;
        this.dodges++;
      }
    } else this.dodges = st.dodgeCharges;
    this.iframes = Math.max(0, this.iframes - dt);
    if (m.dodge && this.dodges > 0 && this.dodgeT <= 0 && wet > 0.3) {
      this.dodges--;
      this.dodgeT = 0.24;
      this.iframes = Math.max(this.iframes, 0.34);
      this.dodgeDir.copy(m.wish);
      if (this.dodgeDir.lengthSq() < 0.05) this.dodgeDir.copy(this.fwd).negate();
      this.dodgeDir.normalize();
      this.vel.copy(this.dodgeDir).multiplyScalar(56 * Math.sqrt(st.swim));
      this.squashV += 7;
      this.events.emit('dodge', { pos: this.pos, dir: this.dodgeDir });
    }

    this.sprinting = m.sprint && m.wish.lengthSq() > 0.05;
    const top = (this.sprinting ? 31 * st.sprint : 17.5) * st.swim * m.slow;
    if (this.dodgeT > 0) {
      this.dodgeT -= dt;
      // Bleed from burst speed toward cruise over the window.
      const k = Math.exp(-3.6 * dt);
      this.vel.multiplyScalar(k);
      if (this.dodgeT <= 0 && !this.sprinting) this.vel.multiplyScalar(0.72);
    } else {
      a.copy(m.wish).multiplyScalar(top);
      const has = m.wish.lengthSq() > 0.02;
      // Reversals bite harder than cruising, coasting is long and heavy.
      const against = has ? clamp(-this.vel.dot(a) / (this.speed * top + 0.01), 0, 1) : 0;
      const rate = has ? lerp(3.7, 6.2, against) : 1.55;
      if (over > 0.1 && a.y > 0) a.y *= 1 - smoothstep(0.1, 1.5, over);
      b.subVectors(a, this.vel);
      const f = (1 - Math.exp(-rate * dt)) * lerp(0.1, 1, wet);
      this.vel.x += b.x * f;
      this.vel.z += b.z * f;
      this.vel.y += b.y * f * wet;
    }
    // Weight returns as the body leaves the water.
    if (over > 0) this.vel.y -= GRAVITY * smoothstep(0, 1.8, over) * dt;
    // Gentle buoyant settling onto the float line near the surface when idle.
    if (over < 0 && over > -5 && m.wish.y > -0.1 && Math.abs(this.vel.y) < 9) this.vel.y += (-over) * 1.6 * smoothstep(-5, -1, over) * dt;

    // The caldera's current turns back anything leaving.
    const r = Math.hypot(this.pos.x, this.pos.z);
    this.outOfBounds = smoothstep(ARENA_R - 6, ARENA_R + 26, r);
    if (r > ARENA_R - 6) {
      const push = (r - (ARENA_R - 6)) * 2.4;
      this.vel.x -= (this.pos.x / r) * push * dt * 3;
      this.vel.z -= (this.pos.z / r) * push * dt * 3;
    }

    const wasAir = this.airborne;
    this.pos.addScaledVector(this.vel, dt);
    this.seaY = seaHeight(this.pos.x, this.pos.z);
    this.depth = this.seaY - this.pos.y;
    this.airborne = this.depth < -2.2;
    if (this.airborne && !wasAir) {
      this.airTime = 0;
      this.vel.y = Math.min(this.vel.y, 25);
      this.leapt = this.vel.y > 11;
      this.events.emit('waterCross', { pos: this.pos, speed: this.vel.y, up: true });
      if (this.leapt) this.events.emit('breachLeap', { pos: this.pos });
    }
    if (this.airborne) this.airTime += dt;
    if (!this.airborne && wasAir) {
      const v = -this.vel.y;
      this.events.emit('waterCross', { pos: this.pos, speed: v, up: false });
      if (this.leapt && v > 9) this.slam = clamp((v - 5) / 17, 0.3, 1.25);
      this.vel.y *= 0.55;
      this.squashV -= 6;
      this.leapt = false;
    }

    this.collide();
    this.orient(dt, m, wet);
    this.speed = this.vel.length();
    this.surfaced = damp(this.surfaced, smoothstep(8, 1.6, this.depth) * (this.airborne ? 0.4 : 1), 5, dt);
    this.stroke += dt * (1.6 + this.speed * 0.26 + (this.dodgeT > 0 ? 10 : 0));

    a.subVectors(this.vel, this.lastVel).multiplyScalar(1 / Math.max(dt, 1e-3));
    this.lastVel.copy(this.vel);
    a.clampLength(0, 90).applyQuaternion(q.copy(this.quat).invert());
    a.y = 0;
    a.multiplyScalar(-0.05);
    this.bend.lerp(a, 1 - Math.exp(-6 * dt));
    this.squashV += (-this.squash * 150 - this.squashV * 13) * dt;
    this.squash += this.squashV * dt;
    this.wake(dt);
  }

  private collide(): void {
    const { a } = KrakenBody;
    const floor = this.world.terrain.height(this.pos.x, this.pos.z) + 5;
    if (this.pos.y < floor) {
      this.world.terrain.normal(this.pos.x, this.pos.z, a);
      this.pos.y = floor;
      const vn = this.vel.dot(a);
      if (vn < 0) this.vel.addScaledVector(a, -vn);
    }
    for (const s of this.world.props.solids) {
      a.subVectors(this.pos, s.c);
      const R = s.r + 3.1;
      const d2 = a.lengthSq();
      if (d2 > R * R || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      a.multiplyScalar(1 / d);
      this.pos.addScaledVector(a, R - d);
      const vn = this.vel.dot(a);
      if (vn < 0) this.vel.addScaledVector(a, -vn);
    }
  }

  private orient(dt: number, m: MoveIntent, wet: number): void {
    const { a } = KrakenBody;
    this.yaw = dampAngle(this.yaw, m.faceYaw, m.turnRate, dt);
    this.fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    // The mantle leans into motion: brooding at rest, a torpedo at full speed. When attacking it rears
    // back from the gaze, which brings the arms to bear and keeps the body off the target on screen.
    const sp = this.vel.length();
    const w = smoothstep(3, 30, sp) * (1 - 0.75 * m.stance);
    a.copy(UP).multiplyScalar((1 - w * 0.78) * (1 - 0.4 * m.stance)).addScaledVector(m.aim, -(0.3 + 0.75 * m.stance) * (1 - w));
    if (sp > 0.5) a.addScaledVector(this.vel, (w * 1.15) / sp);
    if (this.surfaced > 0.5) a.y += 0.35 * (1 - w) * wet;
    a.normalize();
    // Never rear up across the line of sight: whatever leans above it is laid back along the view instead.
    const rise = a.dot(m.lensUp), most = clamp((m.lensGap - 3.4) / 12.5, 0, 1);
    if (rise > most) {
      a.addScaledVector(m.lensUp, -rise);
      if (a.lengthSq() < 0.01) a.copy(m.aim).negate();
      a.normalize().multiplyScalar(Math.sqrt(1 - most * most)).addScaledVector(m.lensUp, most);
    }
    // Bringing the mouth to bear is a snap, not a lean.
    const snap = saturate((m.stance - 1) * 2.5);
    this.axisV.addScaledVector(a.sub(this.axis), (62 + 260 * snap) * dt).multiplyScalar(Math.exp(-(10.5 + 14 * snap) * dt));
    this.axis.addScaledVector(this.axisV, dt).normalize();
    basisFromUpForward(this.axis, this.fwd, this.quat);
  }

  private wake(dt: number): void {
    const fx = this.world.foam;
    if (this.depth < 9 && this.depth > -1.5 && this.speed > 5) {
      const k = (1 - this.depth / 9) * clamp(this.speed / 26, 0, 1.2);
      fx.stamp(this.pos.x, this.pos.z, 3 + k * 3.4, k * dt * 7);
    }
    const b = this.world.ocean.bulge;
    const near = smoothstep(17, 2, this.depth) * (this.airborne ? 0 : 1);
    b.set(this.pos.x, this.pos.z, damp(b.z, near * clamp(this.speed / 26, 0, 1.15) * 2.5, 6, dt), 8.5);
    this.wakeT += dt;
  }
}
