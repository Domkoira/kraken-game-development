/** Minimal 6-DOF rigid body: accumulate forces at points, integrate semi-implicitly. */
import { Matrix4, Quaternion, Vector3 } from 'three';

const ONE = new Vector3(1, 1, 1);
const r = new Vector3();
const t = new Vector3();
const dq = new Quaternion();

export class RigidBody {
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  readonly quat = new Quaternion();
  /** Angular velocity in world space. */
  readonly ang = new Vector3();
  readonly mat = new Matrix4();
  readonly inv = new Matrix4();
  private readonly force = new Vector3();
  private readonly torque = new Vector3();
  /** Fastest it may turn, rad/s. The bigger a thing is, the slower its tumble looks right. */
  spin = 6;

  constructor(public mass: number, readonly inertia: Vector3) {}

  static boxInertia(m: number, x: number, y: number, z: number): Vector3 {
    return new Vector3((m / 12) * (y * y + z * z), (m / 12) * (x * x + z * z), (m / 12) * (x * x + y * y));
  }

  sync(): void {
    this.mat.compose(this.pos, this.quat, ONE);
    this.inv.copy(this.mat).invert();
  }

  addForce(f: Vector3): void {
    this.force.add(f);
  }
  addForceAt(f: Vector3, p: Vector3): void {
    this.force.add(f);
    r.subVectors(p, this.pos);
    this.torque.add(t.crossVectors(r, f));
  }
  addTorque(q: Vector3): void {
    this.torque.add(q);
  }

  /** Apply I^-1 in the body frame to a world-space vector, in place. */
  private invInertia(v: Vector3): Vector3 {
    dq.copy(this.quat).invert();
    v.applyQuaternion(dq);
    v.set(v.x / this.inertia.x, v.y / this.inertia.y, v.z / this.inertia.z);
    return v.applyQuaternion(this.quat);
  }

  addImpulseAt(j: Vector3, p: Vector3): void {
    this.vel.addScaledVector(j, 1 / this.mass);
    r.subVectors(p, this.pos);
    // No faster than it may ever turn, and at once: men are thrown off this deck before the next step.
    this.ang.add(this.invInertia(t.crossVectors(r, j))).clampLength(0, this.spin);
  }

  pointVel(p: Vector3, out: Vector3): Vector3 {
    r.subVectors(p, this.pos);
    return out.crossVectors(this.ang, r).add(this.vel);
  }

  integrate(dt: number): void {
    this.vel.addScaledVector(this.force, dt / this.mass);
    this.ang.addScaledVector(this.invInertia(t.copy(this.torque)), dt);
    this.force.set(0, 0, 0);
    this.torque.set(0, 0, 0);
    this.ang.clampLength(0, this.spin);
    this.pos.addScaledVector(this.vel, dt);
    dq.set(this.ang.x * dt * 0.5, this.ang.y * dt * 0.5, this.ang.z * dt * 0.5, 0).multiply(this.quat);
    this.quat.set(this.quat.x + dq.x, this.quat.y + dq.y, this.quat.z + dq.z, this.quat.w + dq.w).normalize();
    this.sync();
  }

  toWorld(l: Vector3, out: Vector3): Vector3 {
    return out.copy(l).applyMatrix4(this.mat);
  }
  toLocal(w: Vector3, out: Vector3): Vector3 {
    return out.copy(w).applyMatrix4(this.inv);
  }
}
