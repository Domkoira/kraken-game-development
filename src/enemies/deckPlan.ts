/**
 * What a body can stand on, slide along or be stopped by aboard a ship: decks, castle steps, rails, planking
 * and furniture, all in ship space. Curves are tabulated once per class, because tumbling men ask often.
 */
import type { Vector3 } from 'three';
import { clamp } from '../core/math';
import type { ShipClass } from './shipClasses';
import type { ShipParts } from './shipGeometry';

const N = 80;

/** A raised deck, with a wall where it drops to the deck next to it. */
interface Step {
  z0: number;
  z1: number;
  h: number;
  fore: boolean;
  aft: boolean;
}

/** Something round on deck. `mast` is the index of the mast it is, or -1. */
export interface Post {
  x: number;
  z: number;
  r: number;
  top: number;
  mast: number;
}

const plans = new Map<ShipParts, DeckPlan>();
export function deckPlan(c: ShipClass, p: ShipParts): DeckPlan {
  let d = plans.get(p);
  if (!d) plans.set(p, (d = new DeckPlan(c, p)));
  return d;
}

export class DeckPlan {
  readonly half: number;
  readonly bulwark: number;
  readonly posts: Post[] = [];
  readonly hatch: { x: number; z0: number; z1: number; top: number };
  private readonly beams = new Float32Array(N + 2);
  private readonly decks = new Float32Array(N + 2);
  private readonly keels = new Float32Array(N + 2);
  private readonly steps: Step[] = [];
  private readonly inv: number;

  /** Results of `at`: half-breadth, height of the floor, height of the keel, the raised deck underfoot. */
  b = 0;
  f = 0;
  k = 0;
  step: Step | null = null;
  /** Inner face of the rail, and how high it stands above the floor. */
  wall = 0;
  rail = 0;

  constructor(c: ShipClass, p: ShipParts) {
    const { form } = p;
    this.half = form.half;
    this.bulwark = form.bulwark;
    this.inv = N / c.length;
    for (let i = 0; i <= N + 1; i++) {
      const t = Math.min(1, i / N);
      this.beams[i] = form.beam(t);
      this.decks[i] = form.deck(t);
      this.keels[i] = form.keel(t);
    }
    const H = p.castleH;
    if (c.length > 40) this.steps.push({ z0: -1e3, z1: form.z(0.15), h: H * 1.85, fore: true, aft: false });
    this.steps.push({ z0: -1e3, z1: form.z(p.castleT), h: H, fore: true, aft: false });
    if (c.length > 20) this.steps.push({ z0: form.z(0.82), z1: form.z(0.955), h: H * 0.62, fore: true, aft: true });

    const z = form.z(0.47);
    this.hatch = { x: c.beam * 0.14, z0: z - c.length * 0.045, z1: z + c.length * 0.045, top: form.deck(0.47) + 0.43 };
    const post = (x: number, z1: number, r: number, h: number, mast = -1): void => {
      this.at(z1);
      this.posts.push({ x, z: z1, r, top: mast < 0 ? this.f + h : Infinity, mast });
    };
    p.masts.forEach((m, i) => post(0, m.z, clamp(c.length * 0.0095, 0.24, 0.5), 0, i));
    if (c.length > 20) post(0, form.z(0.6), 0.85, 1.15);
    if (p.mortar) post(0, p.mortar.z, 1.7, 1.3);
    for (const h of p.harpoons) post(0, h.z, 0.75, 0.9);
    post(p.helm.x, p.helm.z + 0.6, 0.45, 1.5);
    for (const g of p.guns) if (g.pos.y > form.deck(form.t(g.pos.z))) post(g.pos.x - g.side * 0.35, g.pos.z, 0.55, 0.95);
    for (const q of p.clutter) post(q.x, q.z, q.r, q.h);
  }

  /** Look up a station. Everything it finds stays in the public fields until the next call. */
  at(z: number): void {
    const u = clamp((z + this.half) * this.inv, 0, N), i = u | 0, k = u - i;
    const b = this.beams[i] + (this.beams[i + 1] - this.beams[i]) * k;
    let s: Step | null = null;
    for (const q of this.steps) {
      if (z < q.z0 || z > q.z1) continue;
      s = q;
      break;
    }
    this.b = b;
    this.k = this.keels[i] + (this.keels[i + 1] - this.keels[i]) * k;
    this.f = this.decks[i] + (this.decks[i + 1] - this.decks[i]) * k + (s ? s.h : 0);
    this.step = s;
    this.wall = Math.max(0.05, s ? b * 0.95 - 0.12 : b - 0.08);
    this.rail = s ? 0.95 : this.bulwark;
  }

  floor(z: number): number {
    this.at(z);
    return this.f;
  }

  /** Half-breadth of the planking at a height, for the station last looked up. */
  side(y: number): number {
    const top = this.f - (this.step ? this.step.h : 0) + this.bulwark;
    const q = clamp((y - this.k) / Math.max(top - this.k, 0.1), 0, 1);
    return this.b * Math.pow(Math.sin(Math.min(1, q * 1.32) * Math.PI * 0.5), 0.8);
  }

  /** Move a spot on deck out of the furniture and inside the rail. */
  clear(l: Vector3, r: number, extra?: readonly { x: number; z: number; r: number }[]): void {
    for (let pass = 0; pass < 2; pass++) {
      for (const p of this.posts) shove(l, p, r);
      if (extra) for (const p of extra) shove(l, p, r);
    }
    this.at(l.z);
    const w = Math.max(0.1, this.wall - r * 0.8);
    l.x = clamp(l.x, -w, w);
  }
}

function shove(l: Vector3, p: { x: number; z: number; r: number }, r: number): void {
  const dx = l.x - p.x, dz = l.z - p.z, R = p.r + r, d2 = dx * dx + dz * dz;
  if (d2 >= R * R) return;
  const d = Math.sqrt(d2);
  if (d < 1e-3) {
    l.x = p.x + R * (p.x > 0 ? -1 : 1);
    return;
  }
  l.x = p.x + (dx / d) * R;
  l.z = p.z + (dz / d) * R;
}
