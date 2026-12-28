/**
 * What an arm cannot pass through: hulls, boulders, sea stacks and old wrecks. Runs inside the arm simulation,
 * after its length is settled, so an arm that is pressed against something bends round it.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { Piece, Ship } from '../enemies/ship';
import type { Tentacle } from '../player/tentacle';

const A = new Vector3();
const B = new Vector3();
const N = new Vector3();
/** Longest an arm can be, with the body it hangs from. */
const SPAN = 38;
/** The stretch next to the body belongs to the body. */
const FROM = 4;

export class Contact {
  private readonly solids: { c: Vector3; r: number }[] = [];
  private readonly hulls: { s: Ship; p: Piece }[] = [];
  /** The hardest a steered arm met a hull this step: `step` is how far it was going into the planks, in metres. */
  readonly hit = { arm: null as Tentacle | null, ship: null as Ship | null, piece: null as Piece | null, step: 0, at: new Vector3(), n: new Vector3() };

  constructor(private readonly ctx: Ctx) {}

  /** Once per step: whatever is near enough to matter. */
  gather(): void {
    const { kraken, world, fleet } = this.ctx;
    const k = kraken.body.pos;
    this.solids.length = this.hulls.length = 0;
    this.hit.arm = this.hit.ship = this.hit.piece = null;
    this.hit.step = 0;
    for (const o of world.props.solids) if (o.c.distanceToSquared(k) < (o.r + SPAN) ** 2) this.solids.push(o);
    for (const s of fleet.ships) {
      if (!s.solid) continue;
      const r = s.cls.length * (s.pieces.length > 1 ? 0.32 : 0.56) + SPAN;
      for (const p of s.pieces) if (p.body.pos.distanceToSquared(k) < r * r) this.hulls.push({ s, p });
    }
  }

  readonly touch = (t: Tentacle): void => {
    // A blow goes through until it lands, or it would never land; a coiled or bursting arm has no time for this.
    if (t.task === 'charge' || t.task === 'burst' || t.task === 'limp' || (t.task === 'strike' && !t.landed)) return;
    const pushes = t.task === 'sweep';
    for (const o of this.solids) {
      for (let i = FROM; i < t.radius.length; i++) {
        t.node(i, A);
        const r = o.r + t.radius[i] * 0.8, d2 = A.distanceToSquared(o.c);
        if (d2 >= r * r) continue;
        const d = Math.sqrt(d2) || 1;
        N.subVectors(A, o.c).multiplyScalar(1 / d);
        t.shove(i, N.x, N.y, N.z, Math.min(r - d, 1.6));
      }
    }
    for (const { s, p } of this.hulls) {
      const reach = (s.cls.length * (p.end ? 0.32 : 0.56) + 2) ** 2;
      for (let i = FROM; i < t.radius.length; i++) {
        t.node(i, A);
        if (A.distanceToSquared(p.body.pos) > reach) continue;
        const depth = s.penetration(p.local(A, B), t.radius[i] * 0.8, N, p);
        if (depth <= 0) continue;
        N.applyQuaternion(p.body.quat);
        if (pushes) {
          const j = i * 3, into = -((t.p[j] - t.o[j]) * N.x + (t.p[j + 1] - t.o[j + 1]) * N.y + (t.p[j + 2] - t.o[j + 2]) * N.z), h = this.hit;
          if (into > h.step) {
            h.arm = t;
            h.ship = s;
            h.piece = p;
            h.step = into;
            h.at.copy(A);
            h.n.copy(N);
          }
        }
        // Deep inside, the nearest side is a poor guess at the way out: ease it back rather than snap it.
        t.shove(i, N.x, N.y, N.z, Math.min(depth, 1.1));
      }
    }
  };
}
