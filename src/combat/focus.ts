/** Optional target lock: the camera keeps a chosen enemy near the crosshair while you move freely. */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { Mosa } from '../enemies/mosasaur';
import type { Ship } from '../enemies/ship';

const RANGE = 170;
const A = new Vector3();

export class Focus {
  ship: Ship | null = null;
  mosa: Mosa | null = null;
  readonly point = new Vector3();

  constructor(private readonly ctx: Ctx) {}

  get active(): boolean {
    return !!(this.ship ?? this.mosa);
  }

  clear(): void {
    this.ship = this.mosa = null;
    this.ctx.rig.focus = null;
  }

  /** Lock whatever is closest to the crosshair, preferring near targets; press again to let go. */
  toggle(): void {
    if (this.active) {
      this.clear();
      return;
    }
    const { rig, fleet, mosas, kraken } = this.ctx;
    const o = rig.camera.position;
    let best = 1e9;
    const offer = (p: Vector3, take: () => void): void => {
      const far = p.distanceTo(kraken.body.pos);
      if (far > RANGE) return;
      const off = A.subVectors(p, o).normalize().angleTo(rig.dir);
      const cost = off * 60 + far * 0.25;
      if (cost < best) {
        best = cost;
        take();
      }
    };
    for (const s of fleet.ships) {
      if (s.alive) offer(s.pos, () => { this.ship = s; this.mosa = null; });
    }
    for (const m of mosas.list) {
      if (m.alive) offer(m.pos, () => { this.mosa = m; this.ship = null; });
    }
    this.update();
  }

  /** Call once per frame before the camera moves. */
  update(): void {
    const { rig, kraken, vitals } = this.ctx;
    const t = this.ship ?? this.mosa;
    if (!t) {
      rig.focus = null;
      return;
    }
    if (!t.alive || vitals.dead || t.pos.distanceTo(kraken.body.pos) > RANGE + 20) {
      this.clear();
      return;
    }
    this.point.copy(t.pos);
    if (this.ship) this.point.y += 1.5;
    // The camera looks past the Kraken's shoulder, so aim from the lens, not from the body.
    rig.focus = this.point;
  }
}
