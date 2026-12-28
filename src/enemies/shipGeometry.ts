/** Procedural shipwright. Hulls are lofted from the same station curves the collision code uses. */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, PlaneGeometry,
  SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerp, RNG, smoothstep, TAU } from '../core/math';
import type { ShipClass } from './shipClasses';

/** Analytic hull form, local space: +Z bow, +Y up, origin amidships at the design waterline. */
export class HullForm {
  readonly half: number;
  readonly freeboard: number;
  readonly bulwark: number;
  constructor(readonly c: ShipClass) {
    this.half = c.length / 2;
    this.freeboard = c.height - c.draft;
    this.bulwark = 0.55 + c.beam * 0.05;
  }
  t(z: number): number {
    return clamp((z + this.half) / this.c.length, 0, 1);
  }
  z(t: number): number {
    return (t - 0.5) * this.c.length;
  }
  beam(t: number): number {
    const f = t < 0.5 ? lerp(0.78, 1, smoothstep(0, 0.5, t)) : Math.pow(Math.max(0, 1 - Math.pow((t - 0.5) / 0.5, 2.4)), 0.7);
    return (this.c.beam / 2) * Math.max(f, 0.015);
  }
  deck(t: number): number {
    const s = 2 * t - 1;
    const b = Math.max(0, (t - 0.7) / 0.3);
    return this.freeboard + this.c.height * (0.1 * s * s + 0.13 * b * b);
  }
  keel(t: number): number {
    const b = Math.max(0, (t - 0.74) / 0.26);
    return -this.c.draft * (1 - 0.96 * b * b) * (t < 0.12 ? lerp(0.72, 1, t / 0.12) : 1);
  }
}

export interface Mount {
  pos: Vector3;
  /** Outward side: -1 or +1 along local X. */
  side: number;
}

export interface MastParts {
  z: number;
  h: number;
  base: number;
  wood: BufferGeometry;
  sails: BufferGeometry;
  lines: BufferGeometry;
  flag: Vector3 | null;
}

export interface ShipParts {
  form: HullForm;
  bow: BufferGeometry;
  stern: BufferGeometry;
  glow: BufferGeometry;
  masts: MastParts[];
  guns: Mount[];
  harpoons: Vector3[];
  mortar: Vector3 | null;
  helm: Vector3;
  castleT: number;
  castleH: number;
  /** Barrels and crates built into the deck. */
  clutter: Clutter[];
}

export interface Clutter {
  x: number;
  z: number;
  r: number;
  h: number;
}

type Shade = (x: number, y: number, z: number) => Color;

const flatColor = (hex: number): Color => new Color(hex);

function tint(g: BufferGeometry, c: Color | Shade): BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  const p = n.getAttribute('position');
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i += 3) {
    let col: Color;
    if (c instanceof Color) col = c;
    else {
      // One colour per triangle keeps painted bands crisp.
      col = c((p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3, (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3);
    }
    for (let k = 0; k < 3; k++) a.set([col.r, col.g, col.b], (i + k) * 3);
  }
  n.setAttribute('color', new BufferAttribute(a, 3));
  n.deleteAttribute('uv');
  return n;
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry => new BoxGeometry(w, h, d).translate(x, y, z);

function surface(rows: Vector3[][], flip = false): BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  const w = rows[0].length;
  for (const r of rows) for (const v of r) pos.push(v.x, v.y, v.z);
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < w - 1; j++) {
      const a = i * w + j, b = a + 1, c = a + w, d = c + 1;
      if (flip) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Colour a lofted surface per grid cell, so painted bands follow the loft exactly. */
function tintCells(g: BufferGeometry, cols: number, shade: (row: number, col: number) => Color): BufferGeometry {
  const n = g.toNonIndexed();
  const count = n.getAttribute('position').count;
  const a = new Float32Array(count * 3);
  for (let q = 0; q < count / 6; q++) {
    const c = shade(Math.floor(q / cols), q % cols);
    for (let k = 0; k < 6; k++) a.set([c.r, c.g, c.b], (q * 6 + k) * 3);
  }
  n.setAttribute('color', new BufferAttribute(a, 3));
  return n;
}

const cache = new Map<string, ShipParts>();

export function shipParts(c: ShipClass): ShipParts {
  let p = cache.get(c.id);
  if (!p) cache.set(c.id, (p = build(c)));
  return p;
}

function build(c: ShipClass): ShipParts {
  const f = new HullForm(c);
  const r = new RNG(c.length * 31);
  const pal = c.pal;
  const big = c.length > 40, small = c.length < 20;
  const cBottom = flatColor(pal.bottom), cHull = flatColor(pal.hull), cBand = flatColor(pal.band), cTrim = flatColor(pal.trim), cDeck = flatColor(pal.deck);
  const cDark = flatColor(0x140d0a);
  const out = new Color();
  const jag = (y: number) => Math.sin(y * 5.3) * 0.35 + Math.sin(y * 11.7 + 2) * 0.22;

  /** Half-breadth of the planking at height y. */
  const side = (t: number, y: number): number => {
    const ky = f.keel(t), ty = f.deck(t) + f.bulwark;
    const q = Math.pow(clamp((y - ky) / (ty - ky), 0, 1), 1 / 1.15);
    return f.beam(t) * Math.pow(Math.sin(Math.min(1, q * 1.32) * Math.PI * 0.5), 0.8) * (1 - 0.08 * smoothstep(0.75, 1, q));
  };
  // Strakes from keel to rail. Paint follows them: antifouling, boot-top, planking, painted bands, rail.
  const PLANK = [0.2, 0.34, 0.43, 0.52, 0.7, 0.8, 0.93, 1];
  const strakes = (t: number): number[] => {
    const ky = f.keel(t), top = f.deck(t) + f.bulwark, w0 = Math.max(ky + 0.02, -c.draft * 0.12), w1 = Math.max(w0 + 0.01, c.height * 0.035);
    const ys: number[] = [];
    for (let i = 0; i < 5; i++) ys.push(lerp(ky, w0, Math.pow(i / 5, 1.2)));
    ys.push(w0, w1);
    for (const p of [(0.2 * top + w1) / (2 * top), ...PLANK]) ys.push(Math.max(p * top, w1 + 0.01));
    return ys;
  };
  const paint = (row: number): Color => {
    if (row < 5) return out.copy(cBottom).multiplyScalar(0.9 + 0.05 * row);
    if (row === 5) return cDark;
    if (row === 14) return cTrim;
    if (row === 11 || (big && row === 8)) return cBand;
    return out.copy(cHull).multiplyScalar(row % 2 ? 0.9 : 1.06);
  };

  const half = (t0: number, t1: number): BufferGeometry[] => {
    const parts: BufferGeometry[] = [];
    const NT = 15;
    const rake = (t: number, y: number): number => {
      let z = f.z(t);
      // Raked stem, and a ragged edge where the hull will one day snap.
      if (t > 0.9) z += (y / c.height) * ((t - 0.9) / 0.1) * c.height * 0.34;
      if (Math.abs(t - 0.5) < 1e-6) z += jag(y) * 0.8;
      return z;
    };
    for (const s of [-1, 1]) {
      const rows: Vector3[][] = [], inner: Vector3[][] = [], cap: Vector3[][] = [];
      for (let i = 0; i <= NT; i++) {
        const t = lerp(t0, t1, i / NT);
        const ys = strakes(t);
        rows.push(ys.map((y) => new Vector3(s * side(t, y), y, rake(t, y))));
        const dy = f.deck(t), ty = dy + f.bulwark, xo = side(t, ty), xi = Math.max(0.01, xo - 0.2);
        inner.push([new Vector3(s * Math.max(0.01, side(t, dy) - 0.2), dy - 0.05, rake(t, dy)), new Vector3(s * xi, ty, rake(t, ty))]);
        cap.push([
          new Vector3(s * (xo + 0.09), ty - 0.1, rake(t, ty)), new Vector3(s * (xo + 0.09), ty + 0.07, rake(t, ty)),
          new Vector3(s * Math.max(0, xi - 0.08), ty + 0.07, rake(t, ty)), new Vector3(s * Math.max(0, xi - 0.08), ty - 0.1, rake(t, ty)),
        ]);
      }
      const n = rows[0].length - 1;
      parts.push(tintCells(surface(rows, s < 0), n, (_i, j) => paint(j)));
      parts.push(tint(surface(inner, s > 0), cHull.clone().multiplyScalar(0.72)));
      parts.push(tint(surface(cap, s < 0), cTrim));
    }
    // Deck planking.
    const rows: Vector3[][] = [];
    for (let i = 0; i <= NT; i++) {
      const t = lerp(t0, t1, i / NT);
      const hb = f.beam(t) * 0.95, y = f.deck(t);
      rows.push([-1, -0.5, 0, 0.5, 1].map((k) => new Vector3(k * hb, y + (1 - k * k) * 0.12, f.z(t))));
    }
    parts.push(tint(surface(rows, true), (x, _y, z) => out.copy(cDeck).multiplyScalar(0.86 + 0.2 * Math.abs(Math.sin(Math.floor(x * 2.1) * 12.9 + z * 0.05)))));
    // Bulkhead at the break, dark inside, revealed when the ship snaps.
    const hb = f.beam(0.5) * 0.93, ky = f.keel(0.5), dy = f.deck(0.5);
    const zc = t0 < 0.4 ? -0.25 : 0.25;
    for (let i = 0; i < 9; i++) {
      const x = lerp(-hb, hb, (i + 0.5) / 9);
      // Each timber stops where the planking closes in, or it would stick out of a sound hull.
      let lo = ky + 0.2;
      while (lo < dy && side(0.5, lo) < Math.abs(x) + hb / 9 + 0.3) lo += 0.05;
      const h = dy - lo;
      parts.push(tint(box((hb * 2) / 9 - 0.05, h * r.range(0.72, 0.98), 0.24, x, lo + h * 0.47, zc + r.range(-0.3, 0.3)), out.set(0x2b1c13).clone()));
    }
    return parts;
  };

  const stern = half(0, 0.5), bow = half(0.5, 1), glow: BufferGeometry[] = [];

  // Transom with lit gallery windows.
  {
    const zt = f.z(0);
    const rows = strakes(0).map((y) => {
      const x = side(0, y);
      return [new Vector3(-x, y, zt), new Vector3(0, y, zt - 0.2), new Vector3(x, y, zt)];
    });
    stern.push(tintCells(surface(rows, true), 2, (j) => paint(j)));
  }

  // Quarterdeck and forecastle.
  const castleT = small ? 0.2 : 0.27;
  const castleH = small ? 1.0 : big ? 2.7 : 1.9;
  const block = (t0: number, t1: number, h0: number, h1: number, inset: number, col: Color, into: BufferGeometry[]) => {
    const N = 7;
    for (const s of [-1, 1]) {
      const rows: Vector3[][] = [];
      for (let i = 0; i <= N; i++) {
        const t = lerp(t0, t1, i / N);
        const hb = f.beam(t) * 0.95, y = f.deck(t);
        rows.push([new Vector3(s * hb, y + h0, f.z(t)), new Vector3(s * (hb - inset), y + h1, f.z(t))]);
      }
      into.push(tint(surface(rows, s < 0), col));
    }
    const rows: Vector3[][] = [];
    for (let i = 0; i <= N; i++) {
      const t = lerp(t0, t1, i / N);
      const hb = f.beam(t) * 0.95 - inset, y = f.deck(t) + h1;
      rows.push([new Vector3(-hb, y, f.z(t)), new Vector3(0, y + 0.08, f.z(t)), new Vector3(hb, y, f.z(t))]);
    }
    into.push(tint(surface(rows, true), cDeck));
    for (const t of [t0, t1]) {
      const hb = f.beam(t) * 0.95;
      into.push(tint(box(hb * 2 - inset, h1 - h0, 0.25, 0, f.deck(t) + (h0 + h1) / 2, f.z(t)), col));
    }
    // Rail.
    const M = Math.max(3, Math.round((t1 - t0) * c.length / 1.5));
    for (const s of [-1, 1]) {
      for (let i = 0; i <= M; i++) {
        const t = lerp(t0, t1, i / M);
        const x = s * (f.beam(t) * 0.95 - inset);
        into.push(tint(box(0.16, 0.95, 0.16, x, f.deck(t) + h1 + 0.45, f.z(t)), cTrim));
        if (i < M) {
          const t2 = lerp(t0, t1, (i + 1) / M);
          const x2 = s * (f.beam(t2) * 0.95 - inset);
          const len = Math.hypot(x2 - x, f.z(t2) - f.z(t));
          const g = new BoxGeometry(0.2, 0.16, len);
          g.rotateY(Math.atan2(x2 - x, f.z(t2) - f.z(t)));
          g.translate((x + x2) / 2, (f.deck(t) + f.deck(t2)) / 2 + h1 + 0.95, (f.z(t) + f.z(t2)) / 2);
          into.push(tint(g, cTrim));
        }
      }
    }
  };
  block(0.005, castleT, 0, castleH, 0.12, cHull, stern);
  if (big) block(0.005, 0.15, castleH, castleH * 1.85, 0.35, cHull, stern);
  if (!small) block(0.82, 0.955, 0, castleH * 0.62, 0.1, cHull, bow);

  // Gallery windows and lanterns glow.
  const cGlow = flatColor(pal.glow);
  {
    const hb = f.beam(0), zt = f.z(0) - 0.24;
    const rowsN = big ? 2 : 1, cols = small ? 2 : big ? 6 : 4;
    for (let j = 0; j < rowsN; j++) {
      for (let i = 0; i < cols; i++) {
        const x = lerp(-hb * 0.68, hb * 0.68, i / (cols - 1));
        const y = f.deck(0) + (small ? 0.1 : 0.65) - j * 2.1;
        glow.push(tint(box((hb * 1.05) / cols, small ? 0.55 : 1.05, 0.16, x, y, zt), cGlow));
        stern.push(tint(box((hb * 1.05) / cols + 0.22, small ? 0.75 : 1.28, 0.1, x, y, zt + 0.06), cTrim));
      }
    }
    const top = f.deck(0) + castleH * (big ? 1.85 : 1) + 1.1;
    const lanterns = small ? [0] : big ? [-0.55, 0, 0.55] : [-0.5, 0.5];
    for (const k of lanterns) {
      const x = k * hb;
      stern.push(tint(new CylinderGeometry(0.07, 0.09, 1.5, 5).translate(x, top + 0.2, zt + 0.35), cTrim));
      stern.push(tint(new ConeGeometry(0.42, 0.4, 6).translate(x, top + 1.75, zt + 0.35), cTrim));
      glow.push(tint(new CylinderGeometry(0.3, 0.24, 0.72, 6).translate(x, top + 1.25, zt + 0.35), cGlow));
    }
    for (const s of [-1, 1]) {
      const t = 0.93;
      glow.push(tint(new CylinderGeometry(0.2, 0.17, 0.5, 6).translate(s * f.beam(t) * 0.9, f.deck(t) + f.bulwark + 0.55, f.z(t)), cGlow));
      bow.push(tint(new CylinderGeometry(0.05, 0.06, 0.6, 4).translate(s * f.beam(t) * 0.9, f.deck(t) + f.bulwark + 0.1, f.z(t)), cTrim));
    }
  }

  // Bowsprit and figurehead.
  {
    const L = c.length * 0.29;
    const g = new CylinderGeometry(c.beam * 0.022, c.beam * 0.045, L, 7);
    g.translate(0, L / 2, 0);
    g.rotateX(Math.PI / 2 - 0.36);
    g.translate(0, f.deck(1) + f.bulwark * 0.6, f.z(0.955));
    bow.push(tint(g, cTrim));
    const k = c.beam * 0.13;
    const body = new ConeGeometry(k * 0.75, k * 3.2, 7);
    body.rotateX(2.45);
    body.translate(0, f.deck(1) - k * 0.35, f.z(1) + c.height * 0.36);
    bow.push(tint(body, cBand));
    const head = new SphereGeometry(k * 0.62, 8, 6);
    head.translate(0, f.deck(1) + k * 0.95, f.z(1) + c.height * 0.36 + k * 1.1);
    bow.push(tint(head, cBand));
    for (const s of [-1, 1]) {
      const horn = new ConeGeometry(k * 0.17, k * 1.3, 5);
      horn.rotateZ(-s * 0.7);
      horn.translate(s * k * 0.65, f.deck(1) + k * 1.65, f.z(1) + c.height * 0.36 + k * 0.95);
      bow.push(tint(horn, cTrim));
    }
  }

  // Guns.
  const guns: Mount[] = [];
  const lower = c.gunDecks === 2 ? Math.ceil(c.guns / 2) : 0;
  const upper = c.guns - lower;
  const cPort = flatColor(0x0c0807);
  for (const s of [-1, 1]) {
    for (let i = 0; i < upper; i++) {
      const t = lerp(small ? 0.36 : 0.33, small ? 0.62 : 0.78, upper === 1 ? 0.5 : i / (upper - 1));
      guns.push({ side: s, pos: new Vector3(s * (side(t, f.deck(t) + 0.6) - 0.62), f.deck(t) + 0.62, f.z(t)) });
      const into = t < 0.5 ? stern : bow;
      into.push(tint(box(0.5, 0.8, 1.05, s * (side(t, f.deck(t) + 0.58) - 0.16), f.deck(t) + 0.58, f.z(t)), cPort));
      into.push(tint(box(0.75, 0.1, 1.15, s * (side(t, f.deck(t) + 1) + 0.38), f.deck(t) + 1.06, f.z(t)), cTrim));
    }
    for (let i = 0; i < lower; i++) {
      const t = lerp(0.2, 0.75, i / (lower - 1));
      const y = f.deck(t) - c.height * 0.27;
      guns.push({ side: s, pos: new Vector3(s * (side(t, y) - 1.0), y, f.z(t)) });
      const into = t < 0.5 ? stern : bow;
      into.push(tint(box(0.5, 1.15, 1.3, s * (side(t, y) - 0.17), y, f.z(t)), cPort));
      into.push(tint(box(1.0, 0.13, 1.4, s * (side(t, y) + 0.45), y + 0.72, f.z(t)), cTrim));
    }
  }

  // Deck furniture.
  const put = (g: BufferGeometry, z: number, col: Color) => (z < 0 ? stern : bow).push(tint(g, col));
  const cCrate = flatColor(0x8a6234), cIron = flatColor(0x33383c);
  const hz = f.z(0.47);
  put(box(c.beam * 0.28, 0.35, c.length * 0.09, 0, f.deck(0.47) + 0.25, hz), hz, cDark);
  if (!small) {
    const cz = f.z(0.6), cy = f.deck(0.6);
    put(new CylinderGeometry(0.62, 0.8, 1.15, 9).translate(0, cy + 0.6, cz), cz, cCrate);
    put(box(3.1, 0.13, 0.13, 0, cy + 1.05, cz), cz, cTrim);
    put(box(0.13, 0.13, 3.1, 0, cy + 1.05, cz), cz, cTrim);
  }
  const clutter: Clutter[] = [];
  for (let i = 0; i < (small ? 3 : 8); i++) {
    const t = r.range(0.32, 0.78);
    const x = r.sign() * f.beam(t) * r.range(0.3, 0.55), z = f.z(t), y = f.deck(t);
    if (r.chance(0.5)) {
      put(new CylinderGeometry(0.42, 0.42, 1, 9).translate(x, y + 0.55, z), z, cCrate);
      clutter.push({ x, z, r: 0.42, h: 1.05 });
    } else {
      const e = r.range(0.7, 1.05);
      clutter.push({ x, z, r: e * 0.58, h: e });
      put(new BoxGeometry(e, e, e).rotateY(r.range(0, 1)).translate(x, y + e / 2 + 0.05, z), z, cCrate);
    }
  }
  const helm = new Vector3(0, f.deck(castleT * 0.62) + castleH, f.z(castleT * 0.62));
  {
    const R = small ? 0.5 : 0.85;
    const w = new TorusGeometry(R, 0.08, 5, 12);
    w.translate(helm.x, helm.y + R + 0.35, helm.z + 0.5);
    stern.push(tint(w, cTrim));
    stern.push(tint(box(0.3, R + 0.5, 0.3, helm.x, helm.y + (R + 0.5) / 2, helm.z + 0.7), cTrim));
    for (let i = 0; i < 4; i++) {
      const g = new BoxGeometry(R * 2.5, 0.07, 0.07);
      g.rotateZ((i / 4) * Math.PI);
      g.translate(helm.x, helm.y + R + 0.35, helm.z + 0.5);
      stern.push(tint(g, cTrim));
    }
  }
  const harpoons: Vector3[] = [];
  for (const h of c.harpoons) {
    const t = h === 'bow' ? 0.885 : castleT * 0.35;
    const up = h === 'bow' ? castleH * 0.62 : castleH * (big ? 1.85 : 1);
    const v = new Vector3(0, f.deck(t) + up + 0.1, f.z(t));
    harpoons.push(v);
    (h === 'bow' ? bow : stern).push(tint(new CylinderGeometry(0.55, 0.8, 0.8, 8).translate(v.x, v.y + 0.35, v.z), cIron));
  }
  let mortar: Vector3 | null = null;
  if (c.mortar) {
    mortar = new Vector3(0, f.deck(0.38) + 0.4, f.z(0.38));
    stern.push(tint(new CylinderGeometry(1.05, 1.25, 1.9, 10).rotateX(0.35).translate(mortar.x, mortar.y + 0.9, mortar.z), cIron));
    stern.push(tint(new CylinderGeometry(1.9, 2.1, 0.5, 12).translate(mortar.x, mortar.y, mortar.z), cTrim));
  }

  const masts = c.masts.map((m, i) => mast(c, f, m.t, m.h, i, cTrim));
  const merge = (g: BufferGeometry[]) => mergeGeometries(g);
  return { form: f, bow: merge(bow), stern: merge(stern), glow: merge(glow), masts, guns, harpoons, mortar, helm, castleT, castleH, clutter };
}

function mast(c: ShipClass, f: HullForm, t: number, h: number, index: number, trim: Color): MastParts {
  const z = f.z(t), base = f.deck(t);
  const wood: BufferGeometry[] = [], sails: BufferGeometry[] = [];
  const lines: number[] = [];
  const cWood = new Color(0x6a4a2c).lerp(trim, 0.35);
  const rad = c.beam * 0.042;
  // Built around the mast foot so it can topple about it.
  wood.push(tint(new CylinderGeometry(rad * 0.45, rad, h, 8).translate(0, h / 2, 0), cWood));
  const a = new Color(c.pal.sail), b = new Color(c.pal.sail2);
  const canvas = (w0: number, w1: number, y0: number, y1: number, belly: number, stripes: number): BufferGeometry => {
    const nx = stripes > 1 ? stripes * 2 : 10, ny = 6;
    const rows: Vector3[][] = [];
    for (let j = 0; j <= ny; j++) {
      const v = j / ny;
      const w = lerp(w0, w1, v);
      const row: Vector3[] = [];
      for (let i = 0; i <= nx; i++) {
        const u = i / nx;
        const full = Math.sin(Math.PI * clamp(u, 0.02, 0.98)) * Math.sin(Math.PI * lerp(0.1, 0.96, 1 - v));
        const sag = (1 - v) * 0.55 * Math.sin(Math.PI * u) * 0.9;
        row.push(new Vector3((u - 0.5) * w, lerp(y0, y1, v) + sag, belly * full));
      }
      rows.push(row);
    }
    const col = new Color();
    return tintCells(surface(rows), nx, (_row, x) => {
      const k = Math.floor(x / 2);
      return col.copy(stripes > 1 && k % 2 ? b : a).multiplyScalar(0.94 + 0.06 * Math.sin(k * 5.1));
    });
  };
  const yard = (w: number, y: number, zz: number) => {
    const g = new CylinderGeometry(rad * 0.34, rad * 0.34, w, 6);
    g.rotateZ(Math.PI / 2);
    g.translate(0, y, zz);
    wood.push(tint(g, cWood));
  };
  if (c.id === 'sloop') {
    // Fore-and-aft rig: a gaff mainsail over the stern and a jib ahead. Unmistakable silhouette.
    const main: Vector3[][] = [];
    for (let j = 0; j <= 7; j++) {
      const v = j / 7;
      const w = lerp(7.6, 3.6, v);
      const row: Vector3[] = [];
      for (let i = 0; i <= 7; i++) {
        const u = i / 7;
        row.push(new Vector3(Math.sin(Math.PI * u) * Math.sin(Math.PI * lerp(0.15, 0.95, 1 - v)) * 1.25, lerp(2.2, h * 0.84, v) + u * v * 1.9, -0.25 - u * w));
      }
      main.push(row);
    }
    sails.push(tintCells(surface(main), 7, (row) => (row % 2 ? a : b)));
    const jib: Vector3[][] = [];
    for (let j = 0; j <= 6; j++) {
      const v = j / 6;
      const row: Vector3[] = [];
      for (let i = 0; i <= 5; i++) {
        const u = i / 5;
        const reach = lerp(8.6, 0.3, v);
        row.push(new Vector3(Math.sin(Math.PI * u) * (1 - v) * 0.9, lerp(1.7, h * 0.88, v) + u * (1 - v) * 0.9, 0.5 + u * reach));
      }
      jib.push(row);
    }
    sails.push(tint(surface(jib), a));
    const boom = new CylinderGeometry(rad * 0.4, rad * 0.4, 8, 6);
    boom.rotateX(Math.PI / 2);
    boom.translate(0, 2.05, -4);
    wood.push(tint(boom, cWood));
    const gaff = new CylinderGeometry(rad * 0.35, rad * 0.35, 4.4, 6);
    gaff.rotateX(Math.PI / 2 - 0.45);
    gaff.translate(0, h * 0.84 + 0.95, -2);
    wood.push(tint(gaff, cWood));
  } else {
    const tiers = c.length > 40 ? 3 : 2;
    const wide = c.beam * (index === 1 || c.masts.length === 2 ? 1.62 : 1.42);
    let y = h * 0.2;
    for (let k = 0; k < tiers; k++) {
      const sh = (h * 0.74) * [0.46, 0.34, 0.2][k] * (tiers === 2 ? 1.18 : 1);
      const w0 = wide * [1, 0.82, 0.62][k], w1 = wide * [0.88, 0.68, 0.48][k];
      sails.push(canvas(w0, w1, y, y + sh, c.beam * 0.2, c.id === 'brig' ? 7 : c.id === 'dread' && k === 0 ? 5 : 1).translate(0, 0, rad * 1.5));
      yard(w1 * 1.12, y + sh, rad * 1.2);
      if (k === 0) yard(w0 * 1.06, y - 0.1, rad * 1.2);
      y += sh + h * 0.022;
    }
    wood.push(tint(new CylinderGeometry(c.beam * 0.13, c.beam * 0.095, 0.95, 9, 1).translate(0, h * 0.7, 0), cWood));
  }
  const hb = f.beam(t);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const dz = (i - 1.5) * c.beam * 0.17 - c.beam * 0.12;
      lines.push(0, h * 0.72, 0, s * hb * 0.97, f.bulwark, dz);
      if (i < 3) {
        for (let k = 1; k < 7; k++) {
          const q = k / 7;
          const z0 = dz * q, z1 = (dz + c.beam * 0.17) * q;
          const yy = lerp(h * 0.72, f.bulwark, q);
          lines.push(s * hb * 0.97 * q, yy, z0, s * hb * 0.97 * q, yy, z1);
        }
      }
    }
  }
  const lg = new BufferGeometry();
  lg.setAttribute('position', new Float32BufferAttribute(lines, 3));
  const main = c.masts.length === 1 || (c.masts.length === 2 ? index === 1 : index === 1);
  return { z, h, base, wood: mergeGeometries(wood), sails: mergeGeometries(sails), lines: lg, flag: main ? new Vector3(0, h - 0.6, 0) : null };
}

/** Barrel and carriage, muzzle along +X. */
export function cannonGeometry(): BufferGeometry {
  const iron = new Color(0x24282b), wood = new Color(0x6b3a22);
  const barrel = new CylinderGeometry(0.21, 0.32, 2.1, 9);
  barrel.rotateZ(-Math.PI / 2);
  barrel.translate(0.45, 0.12, 0);
  const lip = new CylinderGeometry(0.29, 0.29, 0.2, 9);
  lip.rotateZ(-Math.PI / 2);
  lip.translate(1.46, 0.12, 0);
  const knob = new SphereGeometry(0.17, 7, 5).translate(-0.72, 0.12, 0);
  const parts = [tint(barrel, iron), tint(lip, iron), tint(knob, iron), tint(box(1.35, 0.34, 0.72, -0.05, -0.2, 0), wood)];
  for (const x of [-0.45, 0.4]) for (const z of [-0.42, 0.42]) {
    parts.push(tint(new CylinderGeometry(0.2, 0.2, 0.14, 8).rotateX(Math.PI / 2).translate(x, -0.42, z), wood));
  }
  return mergeGeometries(parts);
}

/** Deck ballista, bolt along +Z. */
export function launcherGeometry(): BufferGeometry {
  const iron = new Color(0x3a4146), wood = new Color(0x6b4a2c), bone = new Color(0xe0d6bc);
  const parts = [tint(box(0.42, 0.4, 3.4, 0, 0, 0.2), wood), tint(box(0.6, 0.55, 0.7, 0, -0.1, -1.4), iron)];
  for (const s of [-1, 1]) {
    const arm = new BoxGeometry(2.1, 0.2, 0.3);
    arm.translate(s * 1.05, 0, 0);
    arm.rotateY(s * 0.42);
    arm.translate(0, 0.1, 1.5);
    parts.push(tint(arm, bone));
  }
  return mergeGeometries(parts);
}

/** Barbed iron, tip along +Z. */
export function harpoonGeometry(): BufferGeometry {
  const iron = new Color(0x8f9aa0), wood = new Color(0x7a5836);
  const shaft = new CylinderGeometry(0.1, 0.1, 3.6, 6).rotateX(Math.PI / 2);
  const tip = new ConeGeometry(0.26, 1.1, 6).rotateX(Math.PI / 2).translate(0, 0, 2.3);
  const parts = [tint(shaft, wood), tint(tip, iron)];
  for (let i = 0; i < 3; i++) {
    const g = new ConeGeometry(0.11, 0.75, 4);
    g.rotateX(-Math.PI / 2 + 0.55);
    g.translate(0, 0.24, 1.75);
    g.rotateZ((i / 3) * TAU);
    parts.push(tint(g, iron));
  }
  return mergeGeometries(parts);
}

export function barrelGeometry(powder: boolean): BufferGeometry {
  const w = new Color(powder ? 0xb0281c : 0x8a6234), i = new Color(0x2b2f33);
  const g = new CylinderGeometry(0.72, 0.72, 1.9, 12, 5);
  const p = g.getAttribute('position');
  for (let k = 0; k < p.count; k++) {
    const b = 1 + 0.2 * (1 - Math.pow(p.getY(k) / 0.95, 2));
    p.setX(k, p.getX(k) * b);
    p.setZ(k, p.getZ(k) * b);
  }
  g.computeVertexNormals();
  const parts = [tint(g, w)];
  for (const y of [-0.55, 0.55]) parts.push(tint(new CylinderGeometry(0.87, 0.87, 0.15, 12, 1, true).translate(0, y, 0), i));
  if (powder) {
    // A painted band and a stub of fuse. Red and yellow: hands off.
    parts.push(tint(new CylinderGeometry(0.885, 0.885, 0.44, 12, 1, true), new Color(0xf0b830)));
    parts.push(tint(new CylinderGeometry(0.07, 0.07, 0.6, 5).translate(0, 1.2, 0), new Color(0xe8d9a0)));
  }
  return mergeGeometries(parts);
}

export const crateGeometry = (): BufferGeometry => {
  const w = new Color(0x9a7040), d = new Color(0x6a4a28);
  const parts = [tint(new BoxGeometry(1.7, 1.7, 1.7), w)];
  for (const [x, y, z] of [[1, 1, 0], [1, -1, 0], [-1, 1, 0], [-1, -1, 0]]) parts.push(tint(box(0.22, 0.22, 1.86, x * 0.82, y * 0.82, z), d));
  for (const [x, y, z] of [[1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1]]) parts.push(tint(box(0.22, 1.86, 0.22, x * 0.82, y, z * 0.82), d));
  return mergeGeometries(parts);
};

/** Flag plane attached at its hoist edge; waves in the vertex shader. */
export const flagGeometry = (): BufferGeometry => {
  const g = new PlaneGeometry(1, 0.625, 12, 4);
  g.translate(0.5, 0, 0);
  g.rotateY(Math.PI / 2);
  return g;
};
