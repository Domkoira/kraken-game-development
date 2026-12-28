/**
 * Swimming. Something of this size does not go where it is pointed: it throws water behind it stroke by
 * stroke, leans on the sea to come round, and runs on when it stops trying. Buoyancy, gravity and
 * re-entry are continuous across the surface, so a breach is just a sprint that ran out of sea.
 */
import { Quaternion, Vector3 } from 'three';
import { angleDelta, basisFromUpForward, clamp, damp, lerp, smoothstep, UP, saturate } from '../core/math';
import type { EventBus } from '../core/events';
import { seaHeight } from '../world/waves';
import { ARENA_R } from '../world/terrain';
import type { World } from '../world/world';
import type { BodyFrame } from './poses';
import { NODES } from './tentacle';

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

/** What it can do to its own mass, m/s²: getting under way, hauling up, and coming round. */
const PUSH = 46;
const BRAKE = 60;
/** Sideways. This is what sets the turning circle, v²/GRIP: a body length at a cruise, three at a sprint. */
const GRIP = 42;
/** How closely thrust follows what is still missing, 1/s. */
const EAGER = 3.3;
/** How quickly the muscles take hold, 1/s. */
const TAKE = 15;
/** Water's grip on something coasting: a part that goes with speed, a part with its square. */
const DRAG = 0.8;
const DRAG2 = 0.03;
/** Share of its speed it keeps through the hardest turn that is still a turn and not a halt. */
const KEEP = 0.62;
/** Metres of swum path to each stretch of a trailing arm. */
const STRETCH = 1.17;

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
  outOfBounds = 0;
  /** What the muscles are doing to it at the moment, m/s². */
  private readonly acc = new Vector3();
  private yawV = 0;
  /** 0..1: arms thrown wide to stop. */
  brake = 0;
  /** Its temper, 0..1, as the arms show it: roused by prey, nursing wounds, lying in wait. */
  hunt = 0;
  wary = 0;
  stalk = 0;
  /** Unit vectors back along the path it has swum, one for each stretch of an arm, nearest first. */
  readonly trail = new Float32Array(NODES * 3);
  private willing = false;
  /** Going nowhere on the level: whatever it comes to rest on, the arms hold on to. */
  private settling = false;
  private bumpT = 0;

  private static readonly a = new Vector3();
  private static readonly b = new Vector3();
  private static readonly u = new Vector3();
  private static readonly n = new Vector3();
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
    this.acc.set(0, 0, 0);
    this.yawV = this.brake = this.bumpT = 0;
    this.lastVel.set(0, 0, 0);
    this.refresh();
    for (let i = 0; i < NODES; i++) this.trail.set([-this.fwd.x, 0, -this.fwd.z], i * 3);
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

    const has = m.wish.lengthSq() > 0.02;
    this.sprinting = m.sprint && m.wish.lengthSq() > 0.05;
    // The first pull comes at once, whatever the arms were doing.
    if (has && !this.willing && this.speed < 6) this.stroke = Math.PI * (2 * Math.floor(this.stroke / (2 * Math.PI)) + 0.62);
    this.willing = has;
    this.settling = Math.hypot(m.wish.x, m.wish.z) < 0.15 && m.wish.y < 0.1;
    // Pull and glide: speed comes in surges, and between them it leaks away.
    const pull = Math.max(0, -Math.cos(this.stroke));
    const pulse = lerp(1, 0.93 + 0.22 * pull, smoothstep(4, 12, this.speed));
    const top = (this.sprinting ? 31 * st.sprint : 17.5) * st.swim * m.slow * pulse;
    let braking = 0;
    if (this.dodgeT > 0) {
      this.dodgeT -= dt;
      // Bleed from burst speed toward cruise over the window.
      const k = Math.exp(-3.6 * dt);
      this.vel.multiplyScalar(k);
      if (this.dodgeT <= 0 && !this.sprinting) this.vel.multiplyScalar(0.72);
      this.acc.set(0, 0, 0);
    } else {
      const sp = this.vel.length();
      if (has) {
        a.copy(m.wish).multiplyScalar(top);
        if (over > 0.1 && a.y > 0) a.y *= 1 - smoothstep(0.1, 1.5, over);
        const push = PUSH * (this.sprinting ? 1.22 : 1) * st.swim * lerp(0.45, 1, m.slow) * (0.74 + 0.82 * pull);
        // From rest it simply goes.
        b.subVectors(a, this.vel).multiplyScalar(EAGER).clampLength(0, push);
        if (sp > 3) {
          // Under way it is steered: speed along its course, and the course brought round, each at its own price.
          const { u, n } = KrakenBody;
          u.copy(this.vel).multiplyScalar(1 / sp);
          const want = a.length(), c = want > 0.01 ? a.dot(u) / want : 0;
          const gain = want * (c > 0 ? lerp(KEEP, 1, c) : lerp(KEEP, -1, -c)) - sp;
          const along = gain > 0 ? Math.min(gain * EAGER, push) : Math.max(gain * lerp(1.5, EAGER, saturate(-c * 2)), -BRAKE);
          braking = saturate(-c * 1.6) * smoothstep(6, 16, sp);
          n.copy(a).addScaledVector(u, -a.dot(u));
          const across = n.length();
          if (across > 0.01) n.multiplyScalar(Math.min(across * 5.5, GRIP * Math.sqrt(st.swim)) / across);
          b.lerp(n.addScaledVector(u, along), smoothstep(3, 9, sp));
        }
      } else b.copy(this.vel).multiplyScalar(-(DRAG + DRAG2 * sp));
      this.acc.lerp(b, 1 - Math.exp(-TAKE * dt));
      const hold = dt * lerp(0.1, 1, wet);
      this.vel.x += this.acc.x * hold;
      this.vel.z += this.acc.z * hold;
      this.vel.y += this.acc.y * hold * wet;
    }
    this.brake = damp(this.brake, braking * wet, 7, dt);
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

    this.collide(dt);
    this.orient(dt, m, wet);
    this.speed = this.vel.length();
    this.surfaced = damp(this.surfaced, smoothstep(8, 1.6, this.depth) * (this.airborne ? 0.4 : 1), 5, dt);
    const beat = this.stroke;
    this.stroke += dt * ((has ? 2.9 : 1.2) + this.speed * 0.2 + (this.dodgeT > 0 ? 10 : 0));
    // Where the pull is hardest.
    if (has && wet > 0.5 && Math.floor(beat / (2 * Math.PI) - 0.45) !== Math.floor(this.stroke / (2 * Math.PI) - 0.45)) {
      const power = saturate((this.speed - 3) / 26);
      this.squashV += 0.7 + 1.5 * power;
      if (power > 0.05) this.events.emit('stroke', { pos: this.pos, dir: b.copy(this.vel).normalize(), power });
    }
    this.string(dt);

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

  /** The arms stream back along the way it came, not straight behind it. */
  private string(dt: number): void {
    const { trail, vel } = this, sp = this.speed;
    if (sp < 0.5) return;
    const x = -vel.x / sp, y = -vel.y / sp, z = -vel.z / sp;
    const flow = Math.min(1, (sp * dt) / STRETCH), slack = 1 - Math.exp(-(0.8 + 6 * (1 - smoothstep(3, 10, sp))) * dt);
    for (let j = trail.length - 3; j >= 0; j -= 3) {
      let tx = trail[j], ty = trail[j + 1], tz = trail[j + 2];
      tx += ((j ? trail[j - 3] : x) - tx) * flow;
      ty += ((j ? trail[j - 2] : y) - ty) * flow;
      tz += ((j ? trail[j - 1] : z) - tz) * flow;
      tx += (x - tx) * slack;
      ty += (y - ty) * slack;
      tz += (z - tz) * slack;
      const l = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (l < 0.05) (tx = x), (ty = y), (tz = z);
      const n = l < 0.05 ? 1 : 1 / l;
      trail[j] = tx * n;
      trail[j + 1] = ty * n;
      trail[j + 2] = tz * n;
    }
  }

  /** Nothing this heavy stops quietly. */
  private bump(n: Vector3, speed: number, stone: boolean): void {
    if (speed < 7 || this.bumpT > 0) return;
    this.bumpT = 0.45;
    this.squashV -= Math.min(speed, 30) * 0.22;
    this.events.emit('bodyImpact', { pos: this.pos.clone().addScaledVector(n, stone ? -3 : -4.5), dir: n.clone(), speed, stone });
  }

  private collide(dt: number): void {
    const { a } = KrakenBody;
    this.bumpT = Math.max(0, this.bumpT - dt);
    const floor = this.world.terrain.height(this.pos.x, this.pos.z) + 5;
    if (this.pos.y < floor) {
      this.world.terrain.normal(this.pos.x, this.pos.z, a);
      this.pos.y = floor;
      const vn = this.vel.dot(a);
      if (vn < 0) {
        this.vel.addScaledVector(a, -vn * 1.12);
        this.bump(a, -vn, false);
      }
      if (this.settling) this.vel.multiplyScalar(Math.exp(-(this.speed > 9 ? 3 : 14) * dt));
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
      if (vn < 0) {
        this.vel.addScaledVector(a, -vn * 1.12);
        this.bump(a, -vn, true);
      }
    }
  }

  private orient(dt: number, m: MoveIntent, wet: number): void {
    const { a } = KrakenBody;
    // It takes a moment to start turning and a moment to stop.
    const w0 = m.turnRate * 1.55, k0 = w0 * w0 * dt;
    this.yawV = (this.yawV + angleDelta(this.yaw, m.faceYaw) * k0) / (1 + 2 * w0 * dt + k0 * dt);
    this.yaw += this.yawV * dt;
    this.fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    // The mantle leans into motion: brooding at rest, a torpedo at full speed. When attacking it rears
    // back from the gaze, which brings the arms to bear and keeps the body off the target on screen.
    const sp = this.vel.length();
    const w = smoothstep(3, 30, sp) * (1 - 0.75 * m.stance);
    a.copy(UP).multiplyScalar((1 - w * 0.78) * (1 - 0.4 * m.stance)).addScaledVector(m.aim, -(0.3 + 0.75 * m.stance) * (1 - w));
    if (sp > 0.5) {
      a.addScaledVector(this.vel, (w * 1.15) / sp);
      // Into the bend, as anything does that turns by leaning on what it swims in.
      const along = this.acc.dot(this.vel) / (sp * sp);
      a.addScaledVector(this.acc, 0.0125 * w).addScaledVector(this.vel, -along * 0.0125 * w);
    }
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
      // Two lines of broken water open out astern.
      const { trail } = this;
      if (this.speed > 12) {
        let x = this.pos.x, z = this.pos.z;
        for (let j = 0; j < trail.length; j += 3) {
          x += trail[j] * STRETCH;
          z += trail[j + 2] * STRETCH;
          if (j % 21 !== 18) continue;
          const out = 2.2 + (j / 3) * 0.42;
          fx.stamp(x - trail[j + 2] * out, z + trail[j] * out, 1.5 + k, k * dt * 4.5);
          fx.stamp(x + trail[j + 2] * out, z - trail[j] * out, 1.5 + k, k * dt * 4.5);
        }
      }
    }
    // The sea rides up over it.
    const b = this.world.ocean.bulge;
    const near = smoothstep(19, 2, this.depth) * (this.airborne ? 0 : 1);
    b.set(this.pos.x, this.pos.z, damp(b.z, near * clamp(this.speed / 26, 0, 1.3) * 2.6, 5, dt), 9);
  }
}
