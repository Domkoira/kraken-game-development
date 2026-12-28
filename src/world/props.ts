/** Rocks, arches, sea stacks, kelp, coral, bones and ruins. Large solids register colliders. */
import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group, IcosahedronGeometry,
  InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Quaternion, SphereGeometry, TorusGeometry,
  TubeGeometry, CatmullRomCurve3, Vector3, Float32BufferAttribute,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm3, ridged3 } from '../core/noise';
import { RNG, TAU, UP } from '../core/math';
import { inMedium, WASH_GLSL } from '../render/medium';
import { ARENA_R, MAW, type Terrain } from './terrain';
import { Wrecks } from './wrecks';

export interface SolidSphere {
  c: Vector3;
  r: number;
  /** Part of a wreck. */
  wood?: boolean;
}

/** Vertical-ish column that ships must steer around. */
export interface SeaStack {
  x: number;
  z: number;
  r: number;
}

const paint = (g: BufferGeometry, hex: number, vary = 0): BufferGeometry => {
  const c = new Color(hex);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  const p = g.getAttribute('position');
  for (let i = 0; i < n; i++) {
    const v = 1 + fbm3(p.getX(i) * 1.7, p.getY(i) * 1.7, p.getZ(i) * 1.7, 2) * vary;
    a[i * 3] = c.r * v;
    a[i * 3 + 1] = c.g * v;
    a[i * 3 + 2] = c.b * v;
  }
  g.setAttribute('color', new BufferAttribute(a, 3));
  return g;
};

export function rockGeometry(seed: number, detail: number, rough: number): BufferGeometry {
  const g = new IcosahedronGeometry(1, detail);
  const p = g.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const n = ridged3(v.x * 1.25 + seed, v.y * 1.25 - seed, v.z * 1.25 + seed * 2, 4);
    const m = fbm3(v.x * 3.4 - seed, v.y * 3.4, v.z * 3.4 + seed, 3);
    v.multiplyScalar(0.72 + n * rough + m * rough * 0.35);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  // Icosahedron geometry is unindexed; weld by position so normals are smooth across facets.
  const key = new Map<string, number>();
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    let j = key.get(k);
    if (j === undefined) {
      j = pos.length / 3;
      key.set(k, j);
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
    }
    idx.push(j);
  }
  const o = new BufferGeometry();
  o.setAttribute('position', new Float32BufferAttribute(pos, 3));
  o.setIndex(idx);
  o.computeVertexNormals();
  const n = o.getAttribute('normal');
  const col: number[] = [];
  const a = new Color(0x59666d), b = new Color(0x39464d), moss = new Color(0x55805a), t = new Color();
  for (let i = 0; i < n.count; i++) {
    const f = fbm3(pos[i * 3] * 3, pos[i * 3 + 1] * 3 + seed, pos[i * 3 + 2] * 3, 3);
    t.copy(a).lerp(b, f * 0.5 + 0.5).lerp(moss, Math.max(0, n.getY(i)) * 0.45 * (f + 0.6));
    col.push(t.r, t.g, t.b);
  }
  o.setAttribute('color', new Float32BufferAttribute(col, 3));
  return o;
}

/** Lower to upper: metres above the sea, radius as a share of the stack's nominal width. */
const STACK: [number, number][] = [
  [-64, 2.3], [-40, 1.95], [-26, 1.62], [-15, 1.3], [-7, 1.06], [-1.5, 0.88], [2.5, 0.84], [7, 0.95], [16, 0.86], [26, 0.62], [33, 0.4], [38, 0.1],
];

/**
 * A pillar the sea has been eating for ages: spreading talus below, a notch worn at the waterline,
 * fluted walls and a broken crown. y is in metres for a full-size stack, radius is a unit.
 */
function stackGeometry(seed: number): BufferGeometry {
  const rows = 40, seg = 34;
  const pos: number[] = [], idx: number[] = [], col: number[] = [];
  const lo = STACK[0][0], hi = STACK[STACK.length - 1][0];
  const width = (y: number): number => {
    for (let i = 0; i < STACK.length - 1; i++) {
      const [y0, r0] = STACK[i], [y1, r1] = STACK[i + 1];
      if (y <= y1) {
        const u = (y - y0) / (y1 - y0);
        return r0 + (r1 - r0) * u * u * (3 - 2 * u);
      }
    }
    return STACK[STACK.length - 1][1];
  };
  for (let j = 0; j <= rows; j++) {
    // Rows bunch around the waterline, where the shape changes fastest.
    const t = (j / rows) * 2 - 1;
    const y = t < 0 ? -lo * t * Math.pow(-t, 0.35) : hi * Math.pow(t, 1.15);
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * TAU;
      const cx = Math.cos(a), cz = Math.sin(a);
      const flute = ridged3(cx * 1.5 + seed, y * 0.018, cz * 1.5 - seed, 4);
      const lump = fbm3(cx * 1.1 - seed, y * 0.05, cz * 1.1 + seed, 3);
      const ledge = fbm3(cx * 0.4 + seed * 3, y * 0.21, cz * 0.4, 2);
      const r = width(y) * (0.8 + flute * 0.42 + lump * 0.34) + ledge * 0.12;
      const lean = (y / 38) * 0.14;
      const crown = Math.max(0, y - 14) * (lump * 1.1 + flute * 0.35 - 0.12);
      pos.push(cx * r + lean, y + crown, cz * r - lean * 0.6);
      if (j < rows) {
        const p = j * seg + i, q = j * seg + ((i + 1) % seg);
        idx.push(p, p + seg, q, q, p + seg, q + seg);
      }
    }
  }
  const top = pos.length / 3;
  let cy = 0;
  for (let i = 0; i < seg; i++) cy += pos[(rows * seg + i) * 3 + 1] / seg;
  pos.push(0.14, cy + 1, -0.08);
  for (let i = 0; i < seg; i++) idx.push(rows * seg + i, top, rows * seg + ((i + 1) % seg));
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.getAttribute('normal');
  const pale = new Color(0x6a7478), dark = new Color(0x3a464c), moss = new Color(0x5a7f52), t = new Color();
  for (let i = 0; i < n.count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const f = fbm3(x * 2.4, y * 0.12 + seed, z * 2.4, 3);
    t.copy(pale).lerp(dark, f * 0.6 + 0.45).lerp(moss, Math.max(0, n.getY(i)) * (y > 4 ? 0.75 : 0.4) * (f + 0.7));
    col.push(t.r, t.g, t.b);
  }
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  return g;
}

/** Beds of harder and softer stone, split by cracks, mapped from three sides of `at`. */
const stone = (at: string): string => /* glsl */ `
        vec3 fw = pow(abs(normalize(cross(dFdx(${at}), dFdy(${at})))) + 0.01, vec3(4.0));
        fw /= fw.x + fw.y + fw.z;
        vec2 a = ${at}.xz * 0.045, b = ${at}.xy * 0.045, c = ${at}.zy * 0.045;
        vec4 big = texture2D(uPattern, a) * fw.y + texture2D(uPattern, b) * fw.z + texture2D(uPattern, c) * fw.x;
        vec4 sml = texture2D(uPattern, a * 3.7) * fw.y + texture2D(uPattern, b * 3.7) * fw.z + texture2D(uPattern, c * 3.7) * fw.x;
        float n = big.b, m = sml.a;
        float bed = smoothstep(0.25, 0.75, sin(${at}.y * 0.9 + n * 7.0) * 0.5 + 0.5);
        // Cracks open only where the stone is weak, or the network would read as reptile hide.
        float crack = smoothstep(0.45, 1.0, sml.r) * smoothstep(0.5, 0.72, n) * 0.5;
        diffuseColor.rgb *= (0.42 + n * 0.95 + m * 0.42 + sml.b * 0.5) * mix(0.8, 1.12, bed) * (1.0 - crack);`;

/** Loose boulders. The grain belongs to the stone and turns with it, instead of to the place it happens to be. */
export const boulderMaterial = (): MeshStandardMaterial =>
  inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }), {
    key: 'boulder', yields: 0.2,
    vPars: 'varying vec3 vL;',
    vPos: /* glsl */ `
      vL = position * 2.1;
      #ifdef USE_INSTANCING
        vL *= length(instanceMatrix[0].xyz);
      #endif`,
    fPars: 'varying vec3 vL;',
    fColor: `{${stone('vL')} diffuseColor.rgb *= vec3(0.92, 1.0, 0.96); }`,
    fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * uWaterShallow * smoothstep(0.0, 5.0, vKW.w - vKW.y) * 0.85;',
  });

export const rockMaterial = (): MeshStandardMaterial =>
  inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 }), {
    key: 'rock', yields: 0,
    fColor: /* glsl */ `
      {
        ${stone('vKW.xyz')}
        // Wet, weed-dark band where rock meets the sea.
        float tide = (1.0 - smoothstep(-1.0, 5.0, vKW.y - vKW.w));
        diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.25, 1.18, 1.05), diffuseColor.rgb * vec3(0.55, 0.72, 0.66), tide);
      }`,
    // Drowned stone is lit from every side by the water itself, so undersides keep their texture.
    fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * uWaterShallow * smoothstep(0.0, 5.0, vKW.w - vKW.y) * 0.85;',
    // Seen from below, churned water hugs the rock where it breaks the surface.
    fOut: /* glsl */ `
      {
        float sd = vKW.w - vKW.y;
        float sn = texture2D(uPattern, vKW.xz * 0.05 + vec2(vKW.y * 0.04 - uTime * 0.03, uTime * 0.02)).g;
        float churn = (1.0 - smoothstep(0.4, 5.5, sd + (0.5 - sn) * 4.0)) * step(-0.4, sd);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, (uWaterShallow * 1.05 + 0.05) * (0.55 + sn * 0.9), churn * mix(0.18, 0.85, uUnder));
      }`,
  });

export class Props {
  readonly group = new Group();
  readonly solids: SolidSphere[] = [];
  readonly stacks: SeaStack[] = [];
  readonly wrecks: Wrecks;
  private readonly rng = new RNG(2024);

  constructor(private readonly terrain: Terrain, detail: number) {
    const rock = rockMaterial();
    this.rocks(rock, detail);
    this.arches(rock);
    this.islands(rock);
    this.wrecks = new Wrecks(terrain, this.group, this.solids, this.stacks);
    this.kelp(detail);
    this.coral(detail);
    this.bones();
    this.ruins(rock);
  }

  private place(r0: number, r1: number): { x: number; z: number } {
    const a = this.rng.range(0, TAU), r = Math.sqrt(this.rng.range(r0 * r0, r1 * r1));
    return { x: Math.cos(a) * r, z: Math.sin(a) * r };
  }

  private rocks(mat: MeshStandardMaterial, detail: number): void {
    const m = new Matrix4(), q = new Quaternion(), s = new Vector3(), p = new Vector3();
    const geos = [rockGeometry(1.3, 6, 0.55), rockGeometry(7.9, 6, 0.75)];
    const per = Math.round(34 * detail);
    for (let g = 0; g < 2; g++) {
      const im = new InstancedMesh(geos[g], mat, per);
      for (let i = 0; i < per; i++) {
        const { x, z } = this.place(30, ARENA_R + 8);
        const big = i < per * 0.3;
        const r = big ? this.rng.range(7, 14) : this.rng.range(1.5, 5.5);
        const y = this.terrain.height(x, z);
        q.setFromAxisAngle(UP, this.rng.range(0, TAU));
        s.set(r * this.rng.range(0.8, 1.25), r * this.rng.range(0.7, 1.5), r * this.rng.range(0.8, 1.25));
        p.set(x, y + s.y * 0.22, z);
        im.setMatrixAt(i, m.compose(p, q, s));
        if (big) this.solids.push({ c: p.clone(), r: (s.x + s.y + s.z) / 3 * 0.98 });
      }
      im.receiveShadow = true;
      this.group.add(im);
    }
    // Sea stacks break the surface around the caldera rim and frame the horizon.
    const angles = [0.35, 0.95, 1.75, 2.3, 3.05, 3.75, 4.4, 5.15, 5.75];
    const shapes = [2.7, 11.9, 23.1].map((seed) => new InstancedMesh(stackGeometry(seed), mat, 6));
    shapes.forEach((im) => (im.count = 0));
    let k = 0;
    const raise = (x: number, z: number, w: number, tall: number, deep: number): void => {
      const im = shapes[k++ % 3];
      q.setFromAxisAngle(UP, this.rng.range(0, TAU));
      im.setMatrixAt(im.count++, m.compose(p.set(x, 0, z), q, s.set(w, tall, w * deep)));
      this.stacks.push({ x, z, r: w * 1.05 });
      const f = tall > 0.8 ? 1 : tall;
      for (const [y, r] of [[-30, 1.45], [-17, 1.15], [-6, 0.92], [6, 0.84]]) this.solids.push({ c: new Vector3(x, y * f, z), r: w * r });
    };
    for (const a of angles) {
      const R = ARENA_R + this.rng.range(24, 54);
      const w = this.rng.range(14, 22);
      raise(Math.cos(a) * R, Math.sin(a) * R, w, this.rng.range(0.85, 1.35), this.rng.range(0.75, 1.1));
      const a2 = a + this.rng.range(0.09, 0.14) * (this.rng.chance(0.5) ? 1 : -1), R2 = R + this.rng.range(-20, 22);
      raise(Math.cos(a2) * R2, Math.sin(a2) * R2, this.rng.range(5, 8.5), this.rng.range(0.42, 0.62), 1);
    }
    for (const im of shapes) {
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      this.group.add(im);
    }
  }

  private arches(mat: MeshStandardMaterial): void {
    const spots = [
      { x: -92, z: 58, r: 19, t: 5.2, a: 0.6 },
      { x: 104, z: -84, r: 23, t: 6.2, a: 2.2 },
      { x: 58, z: 118, r: 17, t: 4.8, a: 1.3 },
    ];
    for (const s of spots) {
      const g = new TorusGeometry(s.r, s.t, 14, 46, Math.PI * 1.08);
      const p = g.getAttribute('position');
      const v = new Vector3();
      const n = g.getAttribute('normal');
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const d = (ridged3(v.x * 0.09 + s.x, v.y * 0.09, v.z * 0.09, 4) - 0.5) * s.t * 1.25;
        p.setXYZ(i, v.x + n.getX(i) * d, v.y + n.getY(i) * d, v.z + n.getZ(i) * d);
      }
      g.computeVertexNormals();
      paint(g, 0x56636a, 0.35);
      const mesh = new Mesh(g, mat);
      const y = this.terrain.height(s.x, s.z) - 2.5;
      mesh.position.set(s.x, y, s.z);
      mesh.rotation.y = s.a;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      for (let i = 0; i <= 8; i++) {
        const th = (i / 8) * Math.PI;
        const lx = Math.cos(th) * s.r;
        this.solids.push({
          c: new Vector3(s.x + lx * Math.cos(s.a), y + Math.sin(th) * s.r, s.z - lx * Math.sin(s.a)),
          r: s.t * 1.1,
        });
      }
    }
  }

  /** Far silhouettes for scale. Purely visual, dissolved by haze. */
  private islands(mat: MeshStandardMaterial): void {
    const n = 40;
    const spec = [
      [0.55, 1050, 250, 105], [0.86, 1350, 330, 170], [2.5, 1180, 300, 85], [3.4, 980, 190, 120],
      [3.68, 1320, 400, 190], [5.0, 1250, 330, 95], [5.9, 1420, 360, 205],
    ];
    spec.forEach(([a, r, w, h], k) => {
      const pos: number[] = [], idx: number[] = [];
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
          const u = (i / n) * 2 - 1, v = (j / n) * 2 - 1;
          const d = Math.hypot(u, v * 1.25);
          const peak = Math.pow(Math.max(0, 1 - d), 0.85);
          const y = peak * (0.25 + ridged3(u * 1.7 + k * 9, k * 3.3, v * 1.7, 5) * 1.05) - 0.12;
          pos.push(u * w, y * h, v * w * 0.7);
          if (i < n && j < n) {
            const p = j * (n + 1) + i;
            idx.push(p, p + n + 1, p + 1, p + 1, p + n + 1, p + n + 2);
          }
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      paint(g, 0x46565a, 0.2);
      const m = new Mesh(g, mat);
      m.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      m.rotation.y = -a + Math.PI / 2;
      this.group.add(m);
    });
  }

  private kelp(detail: number): void {
    const parts: BufferGeometry[] = [];
    const H = 1;
    const stem = new CylinderGeometry(0.006, 0.013, H, 4, 12, true);
    stem.translate(0, H / 2, 0);
    parts.push(paint(stem, 0x5c6b2e));
    for (let i = 1; i < 17; i++) {
      const y = (i / 17) * H;
      const leaf = new PlaneGeometry(1, 0.15, 2, 6);
      leaf.translate(0, 0.075, 0);
      // A tapering blade: narrow at the float, broad in the middle, folded along its rib, tip drooping.
      const b = leaf.getAttribute('position');
      for (let v = 0; v < b.count; v++) {
        const u = Math.min(1, Math.max(0, b.getY(v) / 0.15)), side = b.getX(v) * 2;
        const half = 0.0135 * Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(1, 0.06 + 0.94 * Math.pow(u, 0.72)))), 0.8);
        b.setXYZ(v, side * half + Math.sin(u * 5 + i) * 0.004 * u, b.getY(v) - u * u * 0.03, Math.abs(side) * half * 0.55 - u * u * 0.05 + Math.sin(u * 9 + i * 2) * 0.004 * side);
      }
      leaf.computeVertexNormals();
      leaf.rotateX(0.85);
      leaf.rotateY(i * 2.4);
      leaf.translate(0, y, 0);
      parts.push(paint(leaf, i % 3 ? 0x7f9a35 : 0xa3a53e));
    }
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()));
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: DoubleSide }), {
      key: 'kelp', vPars: `uniform vec3 uSight, uBody; uniform vec4 uWash; ${WASH_GLSL}`,
      vPos: /* glsl */ `
        #ifdef USE_INSTANCING
          vec3 kb = instanceMatrix[3].xyz;
          float kh = transformed.y;
          float ks = length(instanceMatrix[1].xyz);
          float ph = uTime * 0.75 + kb.x * 0.11 + kb.z * 0.13;
          vec2 sw = vec2(sin(ph + kh * 2.6), cos(ph * 0.83 + kh * 2.1)) * kh * kh * 0.12;
          // Strands around the camera, or between it and the Kraken, shrink to nothing instead of
          // curtaining off the fight.
          vec2 kl = uSight.xz - cameraPosition.xz, kc = kb.xz - cameraPosition.xz;
          float kt = clamp(dot(kc, kl) / max(dot(kl, kl), 0.01), 0.0, 1.0);
          float kd = distance(kc, kl * kt) + step(1.0, kt) * 40.0;
          transformed.xz *= smoothstep(9.0, 24.0, length(kc)) * smoothstep(3.0, 9.0, kd);
          // Something going by lays it over.
          sw += kWash(vec3(kb.x, kb.y + kh * ks, kb.z)).xz * kh * (1.4 / ks);
          transformed.xz += sw * ks / max(length(instanceMatrix[0].xyz), 0.001);
        #endif`,
      fEmissive: `totalEmissiveRadiance += diffuseColor.rgb * uWaterShallow * 0.35;`,
    });
    const patches = [[-60, -20], [-130, 40], [40, 80], [120, 40], [90, -130], [-60, -140], [-150, -70], [10, 160]];
    const per = Math.round(26 * detail);
    const im = new InstancedMesh(geo, mat, patches.length * per);
    const m = new Matrix4(), q = new Quaternion(), s = new Vector3(), p = new Vector3();
    let k = 0;
    for (const [px, pz] of patches) {
      for (let i = 0; i < per; i++) {
        const a = this.rng.range(0, TAU), r = Math.sqrt(this.rng.next()) * 17;
        const x = px + Math.cos(a) * r, z = pz + Math.sin(a) * r;
        const y = this.terrain.height(x, z);
        const h = Math.min(this.rng.range(13, 30), -y - 7);
        q.setFromAxisAngle(UP, this.rng.range(0, TAU));
        im.setMatrixAt(k++, m.compose(p.set(x, y - 0.4, z), q, s.set(h * 0.85, h, h * 0.85)));
      }
    }
    im.frustumCulled = false;
    this.group.add(im);
  }

  private coral(detail: number): void {
    const branch = (): BufferGeometry => {
      const parts: BufferGeometry[] = [];
      const r = new RNG(77);
      const grow = (p: Vector3, d: Vector3, len: number, rad: number, depth: number) => {
        const g = new CylinderGeometry(rad * 0.62, rad, len, 5, 1, depth > 0);
        g.translate(0, len / 2, 0);
        g.applyQuaternion(new Quaternion().setFromUnitVectors(UP, d));
        g.translate(p.x, p.y, p.z);
        parts.push(g);
        if (depth === 0) return;
        const tip = p.clone().addScaledVector(d, len);
        for (let i = 0; i < 3; i++) {
          const nd = d.clone().add(new Vector3(r.range(-0.75, 0.75), r.range(0, 0.4), r.range(-0.75, 0.75))).normalize();
          grow(tip, nd, len * 0.72, rad * 0.66, depth - 1);
        }
      };
      grow(new Vector3(), UP.clone(), 0.42, 0.085, 3);
      return mergeGeometries(parts);
    };
    const fan = (): BufferGeometry => {
      const parts: BufferGeometry[] = [];
      for (let i = 0; i < 9; i++) {
        const g = new ConeGeometry(0.16, 1.1, 5, 1, true);
        g.translate(0, 0.55, 0);
        g.rotateZ((i - 4) * 0.2);
        g.scale(1, 1, 0.32);
        parts.push(g);
      }
      return mergeGeometries(parts);
    };
    const tint = [0xff6a5a, 0xf2a03d, 0xd95aa8, 0x57d3c0, 0xa48bc4, 0xe8d36a];
    const mat = inMedium(new MeshStandardMaterial({ roughness: 0.65 }), {
      key: 'coral',
      fEmissive: `totalEmissiveRadiance += diffuseColor.rgb * (0.16 + 0.1 * sin(uTime * 0.9 + vKW.x * 0.3));`,
    });
    const m = new Matrix4(), q = new Quaternion(), s = new Vector3(), p = new Vector3(), c = new Color();
    for (const geo of [branch(), fan()]) {
      const n = Math.round(90 * detail);
      const im = new InstancedMesh(geo, mat, n);
      for (let i = 0; i < n; i++) {
        let { x, z } = this.place(24, ARENA_R);
        if (i % 3 === 0) {
          // A third of it has colonised the wrecks.
          const w = this.wrecks.sites[(i / 3) % this.wrecks.sites.length | 0];
          const a = this.rng.range(0, TAU), r = w.r * this.rng.range(0.3, 1.15);
          x = w.x + Math.cos(a) * r;
          z = w.z + Math.sin(a) * r;
        }
        const h = this.rng.range(1.6, i % 3 ? 5.2 : 3.4);
        q.setFromAxisAngle(UP, this.rng.range(0, TAU));
        im.setMatrixAt(i, m.compose(p.set(x, this.terrain.height(x, z) - 0.2, z), q, s.setScalar(h)));
        im.setColorAt(i, c.setHex(this.rng.pick(tint)));
      }
      im.frustumCulled = false;
      this.group.add(im);
    }
  }

  /** Skeleton of something that lost. */
  private bones(): void {
    const parts: BufferGeometry[] = [];
    for (let i = 0; i < 11; i++) {
      const u = i / 10;
      const h = 5.4 * Math.sin(Math.PI * (0.16 + u * 0.72));
      for (const s of [-1, 1]) {
        const curve = new CatmullRomCurve3([
          new Vector3(0, 0, 0), new Vector3(s * h * 0.75, h * 0.42, 0.5), new Vector3(s * h * 0.95, h * 1.05, 0.9),
          new Vector3(s * h * 0.42, h * 1.72, 0.7),
        ]);
        const g = new TubeGeometry(curve, 12, 0.26 * (0.6 + 0.4 * Math.sin(Math.PI * u)), 5);
        g.translate(0, 0, (u - 0.5) * 27);
        parts.push(g);
      }
      const v = new SphereGeometry(0.62, 6, 5);
      v.scale(1, 0.8, 1.6);
      v.translate(0, 0, (u - 0.5) * 27);
      parts.push(v);
    }
    const skull = new SphereGeometry(2.4, 12, 9);
    skull.scale(0.85, 0.62, 1.9);
    skull.translate(0, 0.9, 18.5);
    parts.push(skull);
    for (const s of [-1, 1]) {
      const jaw = new CylinderGeometry(0.16, 0.42, 7.6, 5);
      jaw.rotateX(Math.PI / 2);
      jaw.rotateY(s * 0.16);
      jaw.translate(s * 1.5, 0.1, 21);
      parts.push(jaw);
    }
    const g = mergeGeometries(parts.map((p) => p.toNonIndexed()));
    paint(g, 0xd8cfb4, 0.25);
    const mesh = new Mesh(g, inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), { key: 'plain' }));
    const x = -38, z = 52;
    mesh.position.set(x, this.terrain.height(x, z) + 0.4, z);
    mesh.rotation.set(0.05, 0.9, 0.2);
    this.group.add(mesh);
  }

  /** Toppled columns around the Maw: someone used to worship here. */
  private ruins(mat: MeshStandardMaterial): void {
    const shaft = new CylinderGeometry(1.25, 1.5, 12, 14, 6);
    const p0 = shaft.getAttribute('position');
    for (let i = 0; i < p0.count; i++) {
      const a = Math.atan2(p0.getZ(i), p0.getX(i));
      const f = 1 - 0.055 * Math.abs(Math.sin(a * 7));
      p0.setX(i, p0.getX(i) * f);
      p0.setZ(i, p0.getZ(i) * f);
    }
    shaft.computeVertexNormals();
    const cap = new CylinderGeometry(2.05, 1.45, 1.1, 8);
    cap.translate(0, 6.4, 0);
    const foot = new CylinderGeometry(1.7, 2.1, 1, 8);
    foot.translate(0, -6.3, 0);
    const geo = mergeGeometries([shaft, cap, foot].map((g) => g.toNonIndexed()));
    paint(geo, 0x9a9a88, 0.3);
    const n = 13;
    const im = new InstancedMesh(geo, mat, n);
    const m = new Matrix4(), q = new Quaternion(), e = new Quaternion(), p = new Vector3();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + 0.2;
      const R = MAW.r + 13;
      const x = MAW.x + Math.cos(a) * R, z = MAW.z + Math.sin(a) * R;
      const down = i % 3 === 1;
      q.setFromAxisAngle(UP, this.rng.range(0, TAU));
      e.setFromAxisAngle(new Vector3(1, 0, 0), down ? 1.5 : this.rng.range(-0.12, 0.12));
      q.multiply(e);
      const y = this.terrain.height(x, z) + (down ? 1 : 5.4);
      im.setMatrixAt(i, m.compose(p.set(x, y, z), q, new Vector3(1, 1, 1)));
      if (!down) for (const dy of [-3, 1, 5]) this.solids.push({ c: new Vector3(x, y + dy, z), r: 1.9 });
    }
    im.receiveShadow = true;
    this.group.add(im);
  }

}
