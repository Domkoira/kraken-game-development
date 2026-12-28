/** The shipwright's tools: lofted surfaces, painted solids, and limbs of bone or horn. */
import { BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, Vector3 } from 'three';
import { TAU } from '../core/math';

export type Shade = (x: number, y: number, z: number) => Color;

export function tint(g: BufferGeometry, c: Color | Shade): BufferGeometry {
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

export const box = (w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry => new BoxGeometry(w, h, d).translate(x, y, z);

export function surface(rows: Vector3[][], flip = false): BufferGeometry {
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
export function tintCells(g: BufferGeometry, cols: number, shade: (row: number, col: number) => Color): BufferGeometry {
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

/** Something round and tapering along a smooth path: ribs, horns, tusks, jawbones. `radius` runs from 0 to 1 along it. */
export function limb(path: Vector3[], radius: (s: number) => number, sides = 6, steps = path.length * 3): BufferGeometry {
  const curve = new CatmullRomCurve3(path);
  const { normals, binormals } = curve.computeFrenetFrames(steps);
  const rows: Vector3[][] = [];
  for (let i = 0; i <= steps; i++) {
    const at = curve.getPointAt(i / steps), r = Math.max(0.004, radius(i / steps));
    const row: Vector3[] = [];
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * TAU;
      row.push(at.clone().addScaledVector(normals[i], Math.cos(a) * r).addScaledVector(binormals[i], Math.sin(a) * r));
    }
    rows.push(row);
  }
  return surface(rows);
}
