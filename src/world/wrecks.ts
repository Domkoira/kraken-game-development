/** Ships the Kraken took long before this story starts: the fleet's own hulls, broken and rotted through. */
import {
  BufferAttribute, BufferGeometry, DoubleSide, Euler, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial,
  Quaternion, Vector3, type Group,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { UP } from '../core/math';
import { shipParts } from '../enemies/shipGeometry';
import { SHIPS, type ShipClassId } from '../enemies/shipClasses';
import { inMedium, NOISE_GLSL } from '../render/medium';
import type { SeaStack, SolidSphere } from './props';
import type { Terrain } from './terrain';

interface Grave {
  id: ShipClassId;
  part: 'whole' | 'stern' | 'bow';
  x: number;
  z: number;
  yaw: number;
  /** Heel and trim, radians. */
  roll: number;
  pitch: number;
  /** Metres swallowed by the sand. */
  sink: number;
  /** Masts still standing, by index, with the share of their height that is left. */
  masts?: [number, number][];
  rigged?: boolean;
}

const GRAVES: Grave[] = [
  // A man-o'-war torn in half on the eastern flat.
  { id: 'warship', part: 'stern', x: 121, z: -22, yaw: 0.55, roll: 0.3, pitch: 0.1, sink: 1.6, masts: [[0, 0.5]] },
  { id: 'warship', part: 'bow', x: 137, z: -4, yaw: 1.3, roll: -0.62, pitch: -0.12, sink: 2.2, masts: [[2, 0.34]] },
  // A brigantine on her side in the north-west shallows.
  { id: 'brig', part: 'whole', x: -99, z: 123, yaw: 2.2, roll: 1.02, pitch: 0.06, sink: 0.6, masts: [[0, 0.42], [1, 0.8]] },
  // A whaler that went down by the head beside the Maw.
  { id: 'whaler', part: 'whole', x: 81, z: -87, yaw: -0.8, roll: 0.22, pitch: 0.62, sink: 5.4, masts: [[0, 0.7]] },
  { id: 'sloop', part: 'whole', x: -168, z: -6, yaw: 0.4, roll: -0.5, pitch: -0.05, sink: 0.7, masts: [[0, 0.55]] },
  { id: 'brig', part: 'stern', x: 3, z: -159, yaw: 1.9, roll: -0.28, pitch: 0.2, sink: 0.9, masts: [[0, 0.6]] },
  // Aground on the rim, masts and stern gallery still above the waves.
  { id: 'warship', part: 'whole', x: -3, z: -276, yaw: 1.25, roll: 0.42, pitch: 0.17, sink: 1.2, masts: [[0, 1], [1, 0.74], [2, 0.93]], rigged: true },
  { id: 'brig', part: 'whole', x: 47, z: 272, yaw: -1.9, roll: -0.36, pitch: -0.2, sink: 0.4, masts: [[0, 1], [1, 0.86]], rigged: true },
];

const HULL = 0, SPAR = 1, CLOTH = 2;

export class Wrecks {
  /** Where things grow: coral gathers round old timber. */
  readonly sites: { x: number; z: number; r: number }[] = [];

  constructor(terrain: Terrain, group: Group, solids: SolidSphere[], stacks: SeaStack[]) {
    const mat = wreckMaterial();
    const rope = inMedium(new LineBasicMaterial({ color: 0x2a2a20 }), { key: 'rope', lit: false });
    const m = new Matrix4(), q = new Quaternion(), e = new Euler(), p = new Vector3(), n = new Vector3(), one = new Vector3(1, 1, 1);
    for (const g of GRAVES) {
      const cls = SHIPS[g.id], parts = shipParts(cls);
      terrain.normal(g.x, g.z, n).lerp(UP, 0.35).normalize();
      q.setFromUnitVectors(UP, n).multiply(new Quaternion().setFromEuler(e.set(g.pitch, g.yaw, g.roll, 'YXZ')));
      m.compose(p.set(g.x, terrain.height(g.x, g.z) + cls.draft - g.sink, g.z), q, one);
      const bits: BufferGeometry[] = [];
      if (g.part !== 'bow') bits.push(tag(parts.stern, HULL));
      if (g.part !== 'stern') bits.push(tag(parts.bow, HULL));
      for (const [i, left] of g.masts ?? []) {
        const mp = parts.masts[i];
        const up = new Matrix4().makeTranslation(0, mp.base, mp.z);
        bits.push(tag(snap(mp.wood, cls.masts[i].h * left, i), SPAR, up));
        if (g.rigged) {
          bits.push(tag(snap(mp.sails, cls.masts[i].h * left, i), CLOTH, up));
          if (left > 0.72) {
            const lines = new LineSegments(mp.lines, rope);
            lines.matrixAutoUpdate = false;
            lines.matrix.multiplyMatrices(m, up);
            group.add(lines);
          }
        }
      }
      const geo = mergeGeometries(bits);
      geo.applyMatrix4(m);
      const mesh = new Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = !!g.rigged;
      group.add(mesh);

      const ts = g.part === 'whole' ? [0.1, 0.36, 0.62, 0.86] : g.part === 'stern' ? [0.1, 0.36] : [0.64, 0.86];
      for (const t of ts) {
        const c = new Vector3(0, (cls.height * 0.5 - cls.draft) * 0.8, parts.form.z(t)).applyMatrix4(m);
        solids.push({ c, r: Math.max(parts.form.beam(t) * 0.95, cls.beam * 0.3), wood: true });
      }
      this.sites.push({ x: g.x, z: g.z, r: cls.length * 0.4 });
      if (g.rigged) {
        for (const t of [0.22, 0.78]) {
          const c = new Vector3(0, 0, parts.form.z(t)).applyMatrix4(m);
          stacks.push({ x: c.x, z: c.z, r: cls.beam * 0.8 });
        }
      }
    }
  }
}

/** Bake the ship-local position into the vertices, so the rot follows the timber and not the world. */
function tag(src: BufferGeometry, kind: number, m?: Matrix4): BufferGeometry {
  const g = src.clone();
  if (m) g.applyMatrix4(m);
  g.deleteAttribute('aSail');
  const p = g.getAttribute('position'), a = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) a.set([p.getX(i), p.getY(i), p.getZ(i), kind], i * 4);
  g.setAttribute('aL', new BufferAttribute(a, 4));
  return g;
}

/** Drop every triangle above the break and leave a splintered end. */
function snap(src: BufferGeometry, top: number, seed: number): BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();
  const p = g.getAttribute('position');
  const keep: number[] = [];
  for (let i = 0; i < p.count; i += 3) {
    const low = Math.min(p.getY(i), p.getY(i + 1), p.getY(i + 2));
    if (low < top) keep.push(i, i + 1, i + 2);
  }
  const o = new BufferGeometry();
  for (const name of Object.keys(g.attributes)) {
    const s = g.getAttribute(name), size = s.itemSize, a = new Float32Array(keep.length * size);
    keep.forEach((v, k) => {
      for (let c = 0; c < size; c++) a[k * size + c] = s.array[v * size + c];
    });
    o.setAttribute(name, new BufferAttribute(a, size));
  }
  const y = o.getAttribute('position');
  for (let i = 0; i < y.count; i++) {
    if (y.getY(i) > top) y.setY(i, top + Math.sin(y.getX(i) * 23 + y.getZ(i) * 31 + seed) * 0.7);
  }
  return o;
}

function wreckMaterial(): MeshStandardMaterial {
  return inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0, side: DoubleSide }), {
    key: 'wreck', yields: 0,
    vPars: 'attribute vec4 aL; varying vec4 vL;',
    vPos: 'vL = aL;',
    fPars: `varying vec4 vL; ${NOISE_GLSL}`,
    fColor: /* glsl */ `
      {
        vec3 q = vL.xyz;
        float big = kNoise(q * vec3(0.3, 0.42, 0.2) + 4.7), fine = kNoise(q * 1.15);
        float rot = big * 0.7 + fine * 0.3;
        float band = q.y * 1.75, seam = abs(fract(band) - 0.5);
        if (vL.w < 0.5) {
          // Planking gone in patches, frames still standing behind it.
          float rib = step(abs(fract(q.z * 0.34) - 0.5), 0.11);
          if (rot > 0.57 && rib < 0.5) discard;
          if (rot > 0.49 && seam > 0.36 && rib < 0.5) discard;
        } else if (vL.w > 1.5) {
          if (kNoise(q * vec3(0.9, 0.34, 0.5) + 9.0) * 0.7 + fine * 0.3 > 0.43) discard;
        }
        float lum = dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1));
        vec3 old = mix(vec3(0.30, 0.27, 0.21), vec3(0.48, 0.46, 0.38), kNoise(vec3(q.z * 0.8, floor(band) * 3.7, q.x))) * (0.82 + min(lum, 0.3) * 1.6);
        diffuseColor.rgb = mix(diffuseColor.rgb, old, vL.w > 1.5 ? 0.55 : 0.8) * mix(0.55, 1.0, (1.0 - smoothstep(0.4, 0.5, seam)));
        vec3 fw = normalize(cross(dFdx(vKW.xyz), dFdy(vKW.xyz)));
        float drowned = smoothstep(-1.0, 3.0, vKW.w - vKW.y);
        float weed = smoothstep(0.42, 0.72, kNoise(q * 0.62 + 21.0) * 0.6 + fine * 0.4 + abs(fw.y) * 0.16) * drowned;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.30, 0.13) * (0.7 + fine * 0.8), weed * 0.72);
        float crust = smoothstep(0.7, 0.82, kNoise(q * 2.9 + 7.0)) * smoothstep(0.35, 0.6, big);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.60, 0.50), crust * 0.7);
        // Silt settles on whatever faces up.
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60, 0.54, 0.40), smoothstep(0.72, 0.95, abs(fw.y)) * drowned * 0.45);
      }`,
  });
}
