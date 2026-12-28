/** Things that lie about a sea floor fought over for a hundred years. Long axes run along Y. */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, TorusGeometry, SphereGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RNG } from '../core/math';

const paint = (src: BufferGeometry, hex: number, vary = 0, seed = 1): BufferGeometry => {
  const g = src.index ? src.toNonIndexed() : src;
  const n = g.getAttribute('position').count, a = new Float32Array(n * 3), c = new Color(hex), r = new RNG(seed);
  for (let i = 0; i < n; i += 3) {
    const k = 1 + r.range(-vary, vary);
    for (let j = 0; j < 3; j++) a.set([c.r * k, c.g * k, c.b * k], (i + j) * 3);
  }
  g.setAttribute('color', new BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
};

/** Torn to points along the grain at both ends. */
function splitEnds(g: BufferGeometry, depth: number, seed: number): BufferGeometry {
  const p = g.getAttribute('position'), r = new RNG(seed);
  let top = -1e9;
  for (let i = 0; i < p.count; i++) top = Math.max(top, p.getY(i));
  const seen = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (Math.abs(Math.abs(y) - top) > 1e-3) continue;
    const k = `${p.getX(i).toFixed(2)},${y.toFixed(1)},${p.getZ(i).toFixed(2)}`;
    let d = seen.get(k);
    if (d === undefined) seen.set(k, (d = r.range(-0.2, 1) * depth));
    p.setY(i, y - Math.sign(y) * d);
  }
  g.computeVertexNormals();
  return g;
}

/** A length of ship's frame, 6.6 m, with a scarf joint and a few treenails still in it. */
export function timberGeometry(): BufferGeometry {
  const beam = splitEnds(new BoxGeometry(0.86, 6.6, 0.74, 3, 6, 3), 1.1, 5);
  const p = beam.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + Math.sin(p.getY(i) * 0.42) * 0.22);
  beam.computeVertexNormals();
  const parts = [paint(beam, 0x7d5a38, 0.12, 3)];
  parts.push(paint(splitEnds(new BoxGeometry(0.5, 2.6, 0.22, 2, 1, 1), 0.5, 8).translate(0.24, 1.1, 0.46), 0x5f4128, 0.1, 6));
  for (const y of [-1.9, -0.7, 1.4]) parts.push(paint(new CylinderGeometry(0.07, 0.07, 1.15, 5).rotateX(Math.PI / 2).translate(0.1, y, 0), 0x2d2a27));
  return mergeGeometries(parts);
}

/** A few square metres of somebody's hull: planks still fastened to three ribs. */
export function chunkGeometry(): BufferGeometry {
  const r = new RNG(77), parts: BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const u = i / 6 - 0.5, len = r.range(3.1, 4.9);
    const plank = splitEnds(new BoxGeometry(0.62, len, 0.17, 2, 3, 1), 0.7, 20 + i);
    plank.rotateY(-u * 0.95);
    plank.translate(u * 4.1, r.range(-0.4, 0.4), -u * u * 2.3);
    parts.push(paint(plank, i % 3 === 1 ? 0x4a3322 : 0x5c402a, 0.1, 40 + i));
  }
  for (const y of [-1.3, 0.1, 1.45]) {
    const rib = new TorusGeometry(2.55, 0.21, 5, 9, 1.75);
    rib.rotateX(Math.PI / 2);
    rib.rotateY(Math.PI * 0.5 + 0.875 + Math.PI);
    rib.translate(0, y, 2.35);
    parts.push(paint(rib, 0x38261a, 0.08, 60 + y * 10));
  }
  return mergeGeometries(parts);
}

/** Bower anchor, 4.6 m from ring to crown. */
export function anchorGeometry(): BufferGeometry {
  const rust = 0x4a3a30, parts: BufferGeometry[] = [];
  parts.push(paint(new CylinderGeometry(0.15, 0.24, 4.2, 7).translate(0, 0.1, 0), rust, 0.14, 2));
  parts.push(paint(new TorusGeometry(0.42, 0.085, 5, 12).translate(0, 2.55, 0), rust, 0.14, 3));
  parts.push(paint(new BoxGeometry(0.42, 0.4, 3.6).translate(0, 1.75, 0), 0x4b3a2b, 0.1, 4));
  const arms = new TorusGeometry(1.65, 0.22, 6, 12, 2.3);
  arms.rotateZ(-Math.PI / 2 - 1.15);
  arms.translate(0, -0.35, 0);
  parts.push(paint(arms, rust, 0.14, 5));
  for (const s of [-1, 1]) {
    const fluke = new ConeGeometry(0.52, 1.25, 4);
    fluke.scale(1, 1, 0.45);
    fluke.rotateZ(-s * 0.55);
    fluke.translate(s * 1.62, -0.68, 0);
    parts.push(paint(fluke, rust, 0.14, 7 + s));
  }
  return mergeGeometries(parts);
}

/** A heavy gun off its carriage, 3 m, muzzle up. */
export function gunBarrelGeometry(): BufferGeometry {
  const iron = 0x2b3334, parts: BufferGeometry[] = [];
  parts.push(paint(new CylinderGeometry(0.29, 0.45, 2.7, 11), iron, 0.1, 1));
  for (const [y, r] of [[1.34, 0.37], [0.35, 0.4], [-0.6, 0.46], [-1.3, 0.51]]) parts.push(paint(new CylinderGeometry(r, r, 0.16, 11).translate(0, y, 0), 0x222829, 0.08, 2));
  parts.push(paint(new CylinderGeometry(0.17, 0.17, 0.05, 9).translate(0, 1.43, 0), 0x050606));
  parts.push(paint(new SphereGeometry(0.21, 7, 5).translate(0, -1.55, 0), iron, 0.1, 3));
  parts.push(paint(new CylinderGeometry(0.13, 0.13, 1.35, 7).rotateZ(Math.PI / 2).translate(0, -0.05, 0), iron, 0.1, 4));
  return mergeGeometries(parts);
}
