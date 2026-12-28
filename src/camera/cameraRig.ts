/**
 * Third-person orbit camera. The pivot rides above the Kraken along the camera's own up axis, which
 * keeps the body in the lower third and the crosshair clear at any pitch. The water surface acts as
 * a soft wall with hysteresis, so the lens is always clearly above or clearly below it.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { angleDelta, clamp, damp, dampAngle, lerp, raySphere, saturate, smoothstep, UP } from '../core/math';
import type { Input } from '../core/input';
import type { Settings } from '../core/settings';
import type { SolidSphere } from '../world/props';
import type { Terrain } from '../world/terrain';
import { seaHeight } from '../world/waves';

export const NEUTRAL_PITCH = -0.17;

export interface CameraSubject {
  pos: Vector3;
  vel: Vector3;
  /** Metres below the local surface (negative when airborne). */
  depth: number;
  sprinting: boolean;
}

export class CameraRig {
  readonly camera = new PerspectiveCamera(60, 16 / 9, 0.35, 4600);
  yaw = 0;
  pitch = NEUTRAL_PITCH;
  /** View direction (unit) and horizontal axes derived from yaw. */
  readonly dir = new Vector3(0, 0, 1);
  readonly flat = new Vector3(0, 0, 1);
  readonly right = new Vector3(-1, 0, 0);

  /** Soft-locked world point, or null. */
  focus: Vector3 | null = null;
  /** Extra pull-back requested by combat (metres). */
  pullBack = 0;
  /** Transient FOV offset in degrees; decays on its own. */
  fovKick = 0;
  /** While above 0 the camera drifts toward `cinePoint` for a finishing shot. */
  cine = 0;
  readonly cinePoint = new Vector3();
  /** Fixed shot for title and end screens; replaces the orbit entirely while set. */
  shot: { eye: Vector3; look: Vector3; fov: number } | null = null;

  /** The lens's own up axis, and how far above the body its line of sight passes along that axis. */
  readonly lensUp = new Vector3(0, 1, 0);
  lensGap = 12;

  private readonly pivot = new Vector3();
  private under = true;
  private shift = 0;
  private distNow = 32;
  private trauma = 0;
  private zoom = 1;
  private wheelZoom = 1;
  private lookGrace = 0;
  private readonly punchPos = new Vector3();
  private readonly punchVel = new Vector3();
  private pull = 0;
  /** The speed the lens has grown used to. What it has not yet caught up with shows as weight. */
  private readonly habit = new Vector3();
  private readonly sway = new Vector3();
  private roll = 0;
  private fov = 60;
  private time = 0;
  private static readonly a = new Vector3();
  private static readonly b = new Vector3();
  private static readonly up = new Vector3();

  constructor(private readonly terrain: Terrain, private readonly solids: readonly SolidSphere[]) {}

  /** Trauma-based shake. `at` attenuates by distance. */
  shake(amount: number, at?: Vector3): void {
    const k = at ? clamp(1 - at.distanceTo(this.camera.position) / 150, 0, 1) : 1;
    this.trauma = Math.min(1, this.trauma + amount * k * k);
  }

  /** Short directional shove in the direction of a blow. */
  punch(dir: Vector3, amount: number): void {
    this.punchVel.addScaledVector(dir, amount * 26);
  }

  reset(subject: CameraSubject, yaw = 0): void {
    this.yaw = yaw;
    this.pitch = NEUTRAL_PITCH;
    this.pivot.copy(subject.pos);
    this.under = subject.depth > 12;
    this.trauma = 0;
    this.shift = 0;
    this.fovKick = 0;
    this.cine = 0;
    this.focus = null;
    this.punchPos.set(0, 0, 0);
    this.punchVel.set(0, 0, 0);
    this.habit.copy(subject.vel);
    this.sway.set(0, 0, 0);
    this.roll = 0;
  }

  look(input: Input, s: Settings, dt: number): void {
    const k = 0.00225 * s.sensitivity;
    const inv = s.invertY ? -1 : 1;
    const dx = input.lookX * k + input.edgeX * 2.1 * dt * s.sensitivity;
    const dy = (input.lookY * k + input.edgeY * 1.4 * dt * s.sensitivity) * inv;
    input.lookX = input.lookY = 0;
    if (Math.abs(dx) + Math.abs(dy) > 0.004) this.lookGrace = 0.35;
    this.yaw -= dx;
    this.pitch = clamp(this.pitch - dy, -1.32, 1.22);
    if (input.wheel) {
      this.wheelZoom = clamp(this.wheelZoom + input.wheel * 0.09, 0.62, 1.7);
      input.wheel = 0;
    }
    this.lookGrace = Math.max(0, this.lookGrace - dt);
    this.axes();
  }

  private axes(): void {
    const cp = Math.cos(this.pitch);
    this.dir.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    this.flat.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
  }

  /** Turn so that the crosshair, not the pivot, comes to rest on the target. */
  private steer(target: Vector3, rate: number, dt: number): void {
    const { a } = CameraRig;
    a.subVectors(target, this.camera.position);
    const h = Math.hypot(a.x, a.z);
    this.yaw = dampAngle(this.yaw, Math.atan2(a.x, a.z), rate, dt);
    this.pitch = damp(this.pitch, clamp(Math.atan2(a.y, h), -1.1, 1.0), rate * 0.85, dt);
  }

  update(dt: number, subj: CameraSubject, s: Settings): void {
    this.time += dt;
    const { a, b, up } = CameraRig;
    if (this.cine > 0) {
      this.cine -= dt;
      this.steer(this.cinePoint, 2.4, dt);
    } else if (this.focus) {
      this.steer(this.focus, lerp(5.5, 1.2, saturate(this.lookGrace / 0.35)), dt);
    }
    this.axes();
    if (this.shot) {
      this.film(this.shot);
      return;
    }
    this.zoom = damp(this.zoom, this.wheelZoom * s.cameraDistance, 8, dt);
    this.pull = damp(this.pull, this.pullBack + smoothstep(16, 38, subj.vel.length()) * 5, 1.8, dt);

    // A body this heavy gets away from the lens when it surges and runs on past it when it stops.
    this.habit.lerp(subj.vel, 1 - Math.exp(-3.2 * dt));
    a.subVectors(subj.vel, this.habit);
    const swing = a.dot(this.right);
    this.sway.lerp(a.multiplyScalar(0.1).clampLength(0, 3.4), 1 - Math.exp(-10 * dt));
    this.roll = damp(this.roll, clamp(swing * 0.0021, -0.04, 0.04), 3.4, dt);

    if (this.under ? subj.depth < 10 : subj.depth > 13.5) this.under = !this.under;
    const base = (this.under ? 31 : 35) * this.zoom + this.pull;
    // High enough that the mantle never covers what the crosshair is on.
    const lift = (this.under ? 11.8 : 14.6) * lerp(1, this.zoom, 0.6) + this.pull * 0.2;

    // The pivot trails the body slightly, so acceleration is visible on screen.
    a.copy(subj.pos).addScaledVector(subj.vel, 0.035);
    const lag = 1 - Math.exp(-15 * dt);
    this.pivot.lerp(a, lag);

    up.crossVectors(this.right, this.dir);
    b.copy(this.pivot).sub(this.sway).addScaledVector(up, lift);

    let want = base;
    // Rocks between lens and pivot pull the camera in, as long as that leaves the Kraken in view.
    // Closer than that they dissolve instead (see `yields` in render/medium.ts).
    a.copy(this.dir).negate();
    for (const sp of this.solids) {
      if (sp.c.distanceToSquared(b) > (want + sp.r + 4) ** 2) continue;
      if (sp.c.distanceToSquared(b) < (sp.r + 1.4) ** 2) continue;
      const t = raySphere(b, a, sp.c, sp.r + 1.4);
      if (t > 0 && t < want) want = Math.max(t - 0.6, Math.min(want, 19));
    }
    // The floor and, when submerged, the surface shorten the boom before they push it.
    const camY = b.y - this.dir.y * want;
    const floor = this.terrain.height(b.x - this.dir.x * want, b.z - this.dir.z * want) + 2.4;
    if (camY < floor && this.dir.y > 0.05) want = clamp((b.y - floor) / this.dir.y, 11, want);
    want = this.overHills(b, subj.pos, want);
    if (this.under && this.dir.y < -0.12) {
      const ceil = seaHeight(b.x, b.z) - 2.2;
      if (camY > ceil) want = clamp((ceil - b.y) / -this.dir.y, 17, want);
    }
    this.distNow = damp(this.distNow, want, want < this.distNow ? 6.5 : 2.4, dt);

    const cam = this.camera;
    a.copy(b).addScaledVector(this.dir, -this.distNow);
    const sea = seaHeight(a.x, a.z);
    const gap = 1.7;
    let target = 0;
    if (this.under) target = Math.min(0, sea - gap - a.y);
    else target = Math.max(0, sea + gap - a.y);
    // Close the gap quickly when plunging through, ease otherwise.
    this.shift = damp(this.shift, target, 9, dt);
    a.y += this.shift;
    const fl = this.terrain.height(a.x, a.z) + 1.6;
    if (a.y < fl) a.y = fl;
    this.lensUp.copy(up);
    this.lensGap = b.subVectors(a, subj.pos).dot(up);

    this.trauma = Math.max(0, this.trauma - dt * 1.35);
    const sh = this.trauma * this.trauma * s.shake;
    const n = (f: number, p: number) => Math.sin(this.time * f + p) * 0.6 + Math.sin(this.time * f * 2.17 + p * 2.3) * 0.4;
    a.addScaledVector(this.right, n(41, 1) * sh * 1.15);
    a.addScaledVector(up, n(47, 4) * sh * 1.0);

    this.punchVel.addScaledVector(this.punchPos, -210 * dt).multiplyScalar(Math.exp(-17 * dt));
    this.punchPos.addScaledVector(this.punchVel, dt);
    a.addScaledVector(this.punchPos, 0.3 * s.shake);

    cam.position.copy(a);
    b.copy(a).add(this.dir);
    cam.up.copy(UP);
    cam.lookAt(b);
    cam.rotateZ(n(37, 9) * sh * 0.03 - this.roll * Math.min(1, s.shake));
    cam.rotateX(n(43, 2) * sh * 0.014);

    this.fovKick = damp(this.fovKick, 0, 3.2, dt);
    const speed = subj.vel.length();
    const fovT = 60 + smoothstep(18, 40, speed) * 8 + this.fovKick;
    this.fov = damp(this.fov, fovT, 7, dt);
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }

  /** The longest boom, up to `want`, from which no rise in the sea floor hides the body. */
  private overHills(pivot: Vector3, body: Vector3, want: number): number {
    const { dir, terrain } = this;
    const clear = (d: number): boolean => {
      const x = pivot.x - dir.x * d, z = pivot.z - dir.z * d;
      const y = Math.max(pivot.y - dir.y * d, terrain.height(x, z) + 1.6);
      for (let k = 0.1; k < 0.8; k += 0.1) {
        if (lerp(y, body.y, k) < terrain.height(lerp(x, body.x, k), lerp(z, body.z, k)) + 1.2) return false;
      }
      return true;
    };
    if (clear(want)) return want;
    let near = 12, far = want;
    for (let i = 0; i < 5; i++) {
      const mid = (near + far) / 2;
      if (clear(mid)) near = mid;
      else far = mid;
    }
    return near;
  }

  private film(s: { eye: Vector3; look: Vector3; fov: number }): void {
    const cam = this.camera;
    cam.position.copy(s.eye);
    cam.up.copy(UP);
    cam.lookAt(s.look);
    this.dir.subVectors(s.look, s.eye).normalize();
    this.yaw = Math.atan2(this.dir.x, this.dir.z);
    this.pitch = Math.asin(clamp(this.dir.y, -1, 1));
    this.axes();
    if (cam.fov !== s.fov) {
      cam.fov = this.fov = s.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }

  /** Angle of a world point relative to screen centre: x right, y up, in NDC-like units; z < 0 behind. */
  bearing(p: Vector3): { yaw: number; pitch: number } {
    const { a } = CameraRig;
    a.subVectors(p, this.camera.position);
    const h = Math.hypot(a.x, a.z);
    return { yaw: -angleDelta(this.yaw, Math.atan2(a.x, a.z)), pitch: Math.atan2(a.y, h) - this.pitch };
  }
}
