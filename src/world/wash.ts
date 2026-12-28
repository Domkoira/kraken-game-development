/**
 * Water shoved about by something enormous. A handful of moving bodies, felt by everything loose near
 * them: wreckage, swimmers, the hulls overhead. It is a sketch of a flow, not a solution of one: thrust
 * aside at the shoulders, dragged along astern, forgotten a body length away.
 */
import { Vector3 } from 'three';
import { closestOnSegment } from '../core/math';

const AT = new Vector3();
const D = new Vector3();
const TAIL = new Vector3();

/** Slower than this and the sea closes round a body without noticing. */
const STILL = 4;

export class Wash {
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  girth = 3;

  set(pos: Vector3, vel: Vector3, girth: number): void {
    this.pos.copy(pos);
    this.vel.copy(vel);
    this.girth = girth;
  }

  /** Add what this body does to the water at `p`, m/s. */
  add(p: Vector3, out: Vector3): void {
    const v = this.vel.length();
    if (v < STILL) return;
    const reach = this.girth * 2.4 + v * 0.22;
    if (this.pos.distanceToSquared(p) > (reach + v * 0.5) ** 2) return;
    // Nearest point on the body and on the water it has just come through.
    TAIL.copy(this.pos).addScaledVector(this.vel, -0.5);
    const t = closestOnSegment(p, this.pos, TAIL, AT);
    const r = D.subVectors(p, AT).length();
    if (r > reach) return;
    const k = (1 - r / reach) ** 2;
    out.addScaledVector(this.vel, k * 0.62);
    if (r > 0.05) out.addScaledVector(D, (k * v * 0.5 * (1 - 0.8 * t)) / r);
  }
}
