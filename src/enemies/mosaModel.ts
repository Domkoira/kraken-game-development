/** Visible Mosasaurus: a skinned body rebuilt from spine nodes, plus skull, jaw, flippers and fluke. */
import {
  BufferAttribute, BufferGeometry, ConeGeometry, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Group, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { basisFromForwardUp, clamp, lerp, TAU } from '../core/math';
import { inMedium, NOISE_GLSL } from '../render/medium';

export const SPINE = 16;
const SUB = 2;
const RINGS = (SPINE - 1) * SUB + 1;
const SEG = 14;

/** Width and height radii along the body, metres at scale 1. */
const W = [0.78, 0.86, 0.95, 1.2, 1.42, 1.5, 1.46, 1.32, 1.1, 0.86, 0.66, 0.5, 0.36, 0.25, 0.16, 0.05];
const H = [0.66, 0.74, 0.86, 1.1, 1.3, 1.4, 1.38, 1.28, 1.12, 0.94, 0.8, 0.68, 0.56, 0.44, 0.3, 0.08];

export const bodyRadius = (i: number): number => Math.max(W[i], H[i]);

const tan = new Vector3();
const up = new Vector3();
const side = new Vector3();
const c = new Vector3();
const f = new Vector3();

export class MosaModel {
  readonly root = new Group();
  private readonly geo = new BufferGeometry();
  private readonly head = new Group();
  private readonly jaw = new Group();
  private readonly flippers: Group[] = [];
  private readonly fluke: Mesh;
  private readonly collar: Mesh;
  readonly u = { uHit: { value: 0 }, uRage: { value: 0 }, uStun: { value: 0 }, uAlpha: { value: 0 } };

  constructor(private readonly scale: number, alpha: boolean) {
    this.u.uAlpha.value = alpha ? 1 : 0;
    const skin = hide(this.u, false), thin = hide(this.u, true);
    const n = RINGS * SEG;
    for (const k of ['position', 'normal']) {
      const a = new BufferAttribute(new Float32Array(n * 3), 3);
      a.setUsage(DynamicDrawUsage);
      this.geo.setAttribute(k, a);
    }
    const sk = new Float32Array(n * 4), idx: number[] = [];
    for (let r = 0; r < RINGS; r++) for (let j = 0; j < SEG; j++) {
      const a = (j / SEG) * TAU;
      sk.set([Math.sin(a) * 1.4, -r * 0.6, Math.cos(a) * 1.4, Math.cos(a)], (r * SEG + j) * 4);
      if (r < RINGS - 1) {
        const p = r * SEG + j, q = r * SEG + ((j + 1) % SEG);
        idx.push(p, q, p + SEG, q, q + SEG, p + SEG);
      }
    }
    this.geo.setAttribute('aSkin', new BufferAttribute(sk, 4));
    this.geo.setIndex(idx);
    const body = new Mesh(this.geo, skin);
    body.frustumCulled = false;
    body.castShadow = true;

    const upper = new Mesh(jawGeometry(true), thin), lower = new Mesh(jawGeometry(false), thin);
    const bone = inMedium(new MeshStandardMaterial({ color: 0xefe6cf, roughness: 0.35 }), { key: 'plain' });
    const gum = inMedium(new MeshStandardMaterial({ color: 0x8a2a34, roughness: 0.45, side: DoubleSide }), { key: 'plain' });
    const tu = new Mesh(teeth(true), bone), tl = new Mesh(teeth(false), bone);
    const eye = inMedium(new MeshBasicMaterial({ color: 0xffc23a }), {
      key: 'mosaeye', lit: false, uniforms: this.u, fPars: 'uniform float uRage, uStun;',
      fColor: 'diffuseColor.rgb = mix(vec3(1.0, 0.62, 0.12), vec3(1.0, 0.1, 0.04), uRage) * (0.9 + uRage * 5.0) * (1.0 - uStun * 0.8);',
    });
    for (const s of [-1, 1]) {
      const e = new Mesh(new SphereGeometry(0.17, 10, 8), eye);
      e.position.set(s * 0.74, 0.62, 1.05);
      e.scale.set(0.6, 1, 1);
      this.head.add(e);
      const brow = new Mesh(skinTag(new SphereGeometry(0.3, 8, 6).scale(0.6, 0.55, 1.35)), thin);
      brow.position.set(s * 0.72, 0.8, 1.02);
      brow.rotation.x = 0.35;
      this.head.add(brow);
    }
    const mouthU = new Mesh(mouth(0.02), gum), mouthL = new Mesh(mouth(-0.02), gum);
    this.head.add(upper, tu, mouthU);
    this.jaw.add(lower, tl, mouthL);
    this.jaw.position.set(0, -0.06, 0.15);
    this.head.add(this.jaw);
    upper.castShadow = true;

    for (const [front, s] of [[1, -1], [1, 1], [0, -1], [0, 1]] as const) {
      const g = new Group();
      const m = new Mesh(flipper(front ? 1 : 0.72), thin);
      m.scale.x = s;
      g.add(m);
      g.userData = { node: front ? 4 : 9, s };
      this.flippers.push(g);
      this.root.add(g);
    }
    this.fluke = new Mesh(flukeGeometry(), thin);
    this.fluke.castShadow = true;
    // An iron collar trailing a few links of snapped chain: someone thought they owned it.
    const iron: BufferGeometry[] = [new TorusGeometry(1.12, 0.15, 7, 20)];
    for (let i = 0; i < 6; i++) {
      const l = new TorusGeometry(0.24, 0.075, 5, 9);
      if (i % 2) l.rotateY(Math.PI / 2);
      l.scale(1, 1.4, 1);
      l.translate(0, -1.35 - i * 0.45, 0.1 * i);
      iron.push(l);
    }
    this.collar = new Mesh(mergeGeometries(iron), inMedium(new MeshStandardMaterial({ color: 0x4a4540, roughness: 0.55, metalness: 0.7 }), { key: 'plain' }));
    this.root.add(body, this.head, this.fluke, this.collar);
    for (const o of [this.head, this.fluke, this.collar, ...this.flippers]) o.scale.multiplyScalar(scale);
  }

  /**
   * `p` holds SPINE nodes, head first. `roll` turns the animal belly-up when stunned; `gape` opens
   * the jaw; `flap` drives the paddles.
   */
  update(p: Float32Array, look: Vector3, roll: number, gape: number, flap: number): void {
    const P = this.geo.getAttribute('position').array as Float32Array;
    const N = this.geo.getAttribute('normal').array as Float32Array;
    const S = this.scale;
    const cr = Math.cos(roll), sr = Math.sin(roll);
    for (let r = 0; r < RINGS; r++) {
      const i = Math.min(Math.floor(r / SUB), SPINE - 2), h = r / SUB - i;
      const i0 = Math.max(i - 1, 0) * 3, i1 = i * 3, i2 = (i + 1) * 3, i3 = Math.min(i + 2, SPINE - 1) * 3;
      const h2 = h * h, h3 = h2 * h;
      const b0 = -0.5 * h3 + h2 - 0.5 * h, b1 = 1.5 * h3 - 2.5 * h2 + 1, b2 = -1.5 * h3 + 2 * h2 + 0.5 * h, b3 = 0.5 * h3 - 0.5 * h2;
      c.set(p[i0] * b0 + p[i1] * b1 + p[i2] * b2 + p[i3] * b3, p[i0 + 1] * b0 + p[i1 + 1] * b1 + p[i2 + 1] * b2 + p[i3 + 1] * b3, p[i0 + 2] * b0 + p[i1 + 2] * b1 + p[i2 + 2] * b2 + p[i3 + 2] * b3);
      // Points from tail to head.
      tan.set(p[i1] - p[i2], p[i1 + 1] - p[i2 + 1], p[i1 + 2] - p[i2 + 2]);
      this.frame(cr, sr);
      const w = lerp(W[i], W[i + 1], h) * S, hh = lerp(H[i], H[i + 1], h) * S;
      for (let j = 0; j < SEG; j++) {
        const a = (j / SEG) * TAU;
        const x = Math.sin(a), y = Math.cos(a);
        // Flattened belly, ridged spine.
        const ky = y > 0 ? hh * (1 + 0.13 * Math.pow(y, 6)) : hh * 0.86;
        const o = (r * SEG + j) * 3;
        const vx = side.x * x * w + up.x * y * ky, vy = side.y * x * w + up.y * y * ky, vz = side.z * x * w + up.z * y * ky;
        P[o] = c.x + vx; P[o + 1] = c.y + vy; P[o + 2] = c.z + vz;
        const nx = side.x * x * hh + up.x * y * w, ny = side.y * x * hh + up.y * y * w, nz = side.z * x * hh + up.z * y * w;
        const l = 1 / (Math.hypot(nx, ny, nz) || 1);
        N[o] = nx * l; N[o + 1] = ny * l; N[o + 2] = nz * l;
      }
    }
    this.geo.getAttribute('position').needsUpdate = true;
    this.geo.getAttribute('normal').needsUpdate = true;

    tan.set(p[0] - p[3], p[1] - p[4], p[2] - p[5]).normalize();
    // The head may turn a little ahead of the neck.
    f.copy(look).sub(tan).clampLength(0, 0.55).add(tan).normalize();
    tan.copy(f);
    this.frame(cr, sr);
    this.head.position.set(p[0], p[1], p[2]).addScaledVector(f, -0.35 * S);
    basisFromForwardUp(f, up, this.head.quaternion);
    this.jaw.rotation.x = 0.04 + gape * 0.78;
    for (const g of this.flippers) {
      const { node, s } = g.userData as { node: number; s: number };
      const k = node * 3;
      tan.set(p[k - 3] - p[k + 3], p[k - 2] - p[k + 4], p[k - 1] - p[k + 5]);
      this.frame(cr, sr);
      g.position.set(p[k], p[k + 1], p[k + 2]).addScaledVector(side, s * W[node] * S * 0.8).addScaledVector(up, -H[node] * S * 0.45);
      basisFromForwardUp(tan, up, g.quaternion);
      g.rotateZ(s * (-0.35 + Math.sin(flap + node * 0.4) * 0.38));
      g.rotateX(Math.cos(flap + node * 0.4) * 0.25);
    }
    const t = (SPINE - 4) * 3;
    tan.set(p[t] - p[t + 9], p[t + 1] - p[t + 10], p[t + 2] - p[t + 11]);
    this.frame(cr, sr);
    this.fluke.position.set(p[t + 3], p[t + 4], p[t + 5]);
    basisFromForwardUp(tan, up, this.fluke.quaternion);
    tan.set(p[0] - p[6], p[1] - p[7], p[2] - p[8]);
    this.frame(cr, sr);
    this.collar.position.set(p[6], p[7], p[8]);
    basisFromForwardUp(tan, up, this.collar.quaternion);
  }

  private frame(cr: number, sr: number): void {
    tan.normalize();
    up.set(0, 1, 0).addScaledVector(tan, -tan.y);
    if (up.lengthSq() < 1e-4) up.set(0, 0, 1);
    up.normalize();
    side.crossVectors(up, tan).normalize();
    if (sr !== 0 || cr !== 1) {
      const ux = up.x, uy = up.y, uz = up.z;
      up.set(ux * cr + side.x * sr, uy * cr + side.y * sr, uz * cr + side.z * sr);
      side.set(side.x * cr - ux * sr, side.y * cr - uy * sr, side.z * cr - uz * sr);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.geo.dispose();
  }
}

/** Attach noise-space coordinates; w carries dorsal (+1) to ventral (-1) shading. */
function skinTag(g: BufferGeometry, bias = 0): BufferGeometry {
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const p = g.getAttribute('position'), n = g.getAttribute('normal');
  const a = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) a.set([p.getX(i), p.getZ(i), p.getY(i), clamp(n.getY(i) + bias, -1, 1)], i * 4);
  g.setAttribute('aSkin', new BufferAttribute(a, 4));
  return g;
}

const L = 4.3;
const ZT = [0, 0.14, 0.28, 0.46, 0.66, 0.86, 1];
const JW = [0.8, 0.98, 0.92, 0.64, 0.46, 0.36, 0.14];
const JU = [0.72, 0.92, 0.86, 0.52, 0.36, 0.28, 0.1];
const JL = [0.5, 0.52, 0.42, 0.3, 0.24, 0.18, 0.07];

const sample = (arr: number[], u: number): number => {
  for (let i = 0; i < ZT.length - 1; i++) if (u <= ZT[i + 1]) return lerp(arr[i], arr[i + 1], (u - ZT[i]) / (ZT[i + 1] - ZT[i]));
  return arr[arr.length - 1];
};

function jawGeometry(upper: boolean): BufferGeometry {
  const nz = 16, na = 10;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= nz; i++) {
    const u = i / nz, w = sample(JW, u) * (upper ? 1 : 0.9), h = upper ? sample(JU, u) : -sample(JL, u);
    for (let j = 0; j <= na; j++) {
      const a = (j / na) * Math.PI;
      pos.push(Math.cos(a) * w, Math.pow(Math.sin(a), 0.75) * h, u * L);
      if (i < nz && j < na) {
        const p = i * (na + 1) + j;
        idx.push(p, p + 1, p + na + 1, p + 1, p + na + 2, p + na + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (upper) {
    const n = g.getAttribute('normal');
    for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  }
  return skinTag(g, upper ? 0.1 : -0.35);
}

function mouth(y: number): BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  const nz = 12;
  for (let i = 0; i <= nz; i++) {
    const u = i / nz, w = sample(JW, u) * 0.88;
    pos.push(-w, y, u * L * 0.98, w, y, u * L * 0.98);
    if (i < nz) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function teeth(upper: boolean): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const n = 11;
  for (let i = 0; i < n; i++) {
    const u = 0.3 + ((i + (upper ? 0 : 0.5)) / n) * 0.68;
    const w = sample(JW, u) * (upper ? 0.93 : 0.82);
    for (const s of [-1, 1]) {
      const h = 0.44 - Math.abs(u - 0.62) * 0.3;
      const t = new ConeGeometry(0.09, h, 5);
      if (upper) t.rotateX(Math.PI);
      t.rotateX(upper ? 0.24 : -0.24);
      t.translate(s * w, (upper ? -1 : 1) * h * 0.42, u * L);
      parts.push(t);
    }
  }
  return mergeGeometries(parts);
}

function flipper(k: number): BufferGeometry {
  const nu = 9, nv = 5;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu;
    const chord = 1.15 * Math.pow(Math.sin(Math.PI * (0.18 + u * 0.8)), 0.7) * k;
    for (let j = 0; j <= nv; j++) {
      const v = j / nv - 0.5;
      pos.push(u * 3.3 * k, -u * u * 0.6 * k + (0.25 - v * v) * 0.35 * (1 - u) * k, -u * u * 1.9 * k + v * chord * -1.4 + 0.2);
      if (i < nu && j < nv) {
        const p = i * (nv + 1) + j;
        idx.push(p, p + 1, p + nv + 1, p + 1, p + nv + 2, p + nv + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return skinTag(g, 0.2);
}

/** Reversed shark tail: the lower lobe carries the spine. */
function flukeGeometry(): BufferGeometry {
  const outline = [[1.6, 0.35], [0.4, 0.75], [-1.2, 2.3], [-1.9, 2.5], [-1.5, 1.1], [-1.7, 0.1], [-2.6, -1.2], [-3.9, -2.4], [-3.0, -2.35], [-1.2, -1.35], [0.5, -0.65], [1.6, -0.35]];
  const pos: number[] = [0, 0, -0.6], idx: number[] = [];
  for (const [z, y] of outline) pos.push(0, y, z);
  for (let i = 1; i <= outline.length; i++) idx.push(0, i, i === outline.length ? 1 : i + 1);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return skinTag(g, 0.5);
}

function hide(u: Record<string, { value: number }>, thin: boolean): MeshStandardMaterial {
  return inMedium(new MeshStandardMaterial({ roughness: 0.4, side: thin ? DoubleSide : 0 }), {
    key: `mosa${thin ? 'T' : ''}`,
    uniforms: u,
    vPars: 'attribute vec4 aSkin; varying vec4 vSk;',
    vPos: 'vSk = aSkin;',
    fPars: `varying vec4 vSk; uniform float uHit, uRage, uStun, uAlpha; ${NOISE_GLSL}`,
    fColor: /* glsl */ `
      float n1 = kFbm(vSk.xyz * vec3(0.7, 0.55, 0.7));
      float n2 = kNoise(vSk.xyz * vec3(3.4, 3.0, 3.4));
      float bars = smoothstep(0.35, 0.75, sin(vSk.y * 1.15 + n1 * 5.0) * 0.5 + 0.5);
      vec3 dorsal = mix(vec3(0.045, 0.13, 0.15), vec3(0.018, 0.05, 0.07), bars);
      dorsal = mix(dorsal, vec3(0.09, 0.028, 0.03), uAlpha * 0.75);
      vec3 ventral = mix(vec3(0.62, 0.60, 0.47), vec3(0.42, 0.45, 0.38), n1);
      ventral = mix(ventral, vec3(0.42, 0.36, 0.32), uAlpha * 0.6);
      float d = smoothstep(-0.42, 0.28, vSk.w + (n1 - 0.5) * 0.7);
      vec3 mc = mix(ventral, dorsal, d) * (0.78 + n2 * 0.42);
      // Old scars.
      float scar = smoothstep(0.035, 0.0, abs(sin(vSk.y * 0.9 + vSk.x * 1.6) * 0.5 + n1 - 0.62)) * step(0.55, kNoise(vSk.xyz * 0.6 + 9.0));
      mc = mix(mc, vec3(0.55, 0.36, 0.34), scar * 0.6);
      diffuseColor.rgb = mc;`,
    fRough: 'roughnessFactor = 0.3 + n2 * 0.3;',
    fEmissive: /* glsl */ `
      {
        vec3 vd = normalize(vViewPosition);
        float rim = pow(1.0 - clamp(abs(dot(normal, vd)), 0.0, 1.0), 2.6);
        // Edge light from the bright water behind it, with a floor so it never melts into the dark.
        totalEmissiveRadiance += max(uWaterShallow, vec3(0.05, 0.19, 0.24)) * rim * 0.75 + mc * 0.16;
        totalEmissiveRadiance += vec3(1.0, 0.45, 0.32) * uHit * (0.25 + rim * 0.8);
        totalEmissiveRadiance += vec3(1.0, 0.12, 0.04) * uRage * (rim * 0.5 + scar * 0.8 * uAlpha);
        totalEmissiveRadiance += vec3(1.0, 0.16, 0.05) * scar * uAlpha * 0.5;
        totalEmissiveRadiance += vec3(0.35, 0.8, 1.0) * uStun * rim * 0.5;
      }`,
  });
}
