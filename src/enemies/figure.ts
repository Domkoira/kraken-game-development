/**
 * The anatomy of a pirate: ten rigid parts on joints, the poses a living one strikes, and the texture that
 * carries every joint to the graphics card. A walking man and a limp one are drawn by the same code, so the
 * first can turn into the second in the middle of a step.
 */
import {
  BoxGeometry, BufferAttribute, Color, ConeGeometry, CylinderGeometry, DataTexture, DynamicDrawUsage, FloatType, InstancedBufferAttribute,
  InstancedMesh, MeshDepthMaterial, MeshStandardMaterial, NearestFilter, RGBAFormat, SphereGeometry, Vector3, type BufferGeometry, type Quaternion,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TAU } from '../core/math';
import { inMedium } from '../render/medium';

/** Parts. Left and right follow the model's own +X and -X; pairs sit next to each other. */
export const TORSO = 0, HEAD = 1, ARM = 2, FORE = 4, THIGH = 6, SHIN = 8, BONES = 10;

/** Where each part turns, in the model's space: feet at 0, two metres of coat and hat above, facing +Z. */
export const PIVOT: readonly (readonly [number, number, number])[] = [
  [0, 0.8, 0], [0, 1.47, 0],
  [0.31, 1.38, 0], [-0.31, 1.38, 0], [0.31, 1.07, 0], [-0.31, 1.07, 0],
  [0.125, 0.8, 0], [-0.125, 0.8, 0], [0.125, 0.41, 0], [-0.125, 0.41, 0],
];
const PARENT = [-1, 0, 0, 0, 2, 3, 0, 0, 6, 7];
/** Hip to knee, knee to ankle, ankle to sole. */
const THIGH_L = 0.39, SHIN_L = 0.35, SOLE = 0.06;

/** One figure's joints: where the hips are, and how every part is turned. */
export class Pose {
  readonly hip = new Vector3();
  /** World rotation of each part, xyzw. */
  readonly q = new Float32Array(BONES * 4);
  /** Each pivot relative to the hips, unscaled, in world axes. */
  readonly at = new Float32Array(BONES * 3);

  copy(o: Pose): this {
    this.hip.copy(o.hip);
    this.q.set(o.q);
    return this;
  }

  /** Blend toward another pose, k in 0..1. */
  mix(o: Pose, k: number): this {
    const a = this.q, b = o.q;
    this.hip.lerp(o.hip, k);
    for (let i = 0; i < BONES * 4; i += 4) {
      const s = a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2] + a[i + 3] * b[i + 3] < 0 ? -k : k;
      const x = a[i] * (1 - k) + b[i] * s, y = a[i + 1] * (1 - k) + b[i + 1] * s, z = a[i + 2] * (1 - k) + b[i + 2] * s, w = a[i + 3] * (1 - k) + b[i + 3] * s;
      const n = 1 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1);
      a[i] = x * n;
      a[i + 1] = y * n;
      a[i + 2] = z * n;
      a[i + 3] = w * n;
    }
    return this;
  }

  /** Turn and move the whole figure, as a deck does with whoever lies on it. */
  carry(by: Quaternion, origin: Vector3): this {
    this.hip.applyQuaternion(by).add(origin);
    for (let i = 0; i < BONES * 4; i += 4) times(by.x, by.y, by.z, by.w, this.q[i], this.q[i + 1], this.q[i + 2], this.q[i + 3], this.q, i);
    return this;
  }

  /** Work the joints out from the hips down. */
  solve(): this {
    const { q, at } = this;
    at[0] = at[1] = at[2] = 0;
    for (let b = 1; b < BONES; b++) {
      const p = PARENT[b], P = PIVOT[p], B = PIVOT[b];
      turn(q, p * 4, B[0] - P[0], B[1] - P[1], B[2] - P[2]);
      at[b * 3] = at[p * 3] + T.x;
      at[b * 3 + 1] = at[p * 3 + 1] + T.y;
      at[b * 3 + 2] = at[p * 3 + 2] + T.z;
    }
    return this;
  }

  /** World position of a point fixed to a part, given in the model's space. Needs `solve()` first. */
  point(b: number, x: number, y: number, z: number, scale: number, out: Vector3): Vector3 {
    const P = PIVOT[b];
    turn(this.q, b * 4, x - P[0], y - P[1], z - P[2]);
    return out.set(this.at[b * 3] + T.x, this.at[b * 3 + 1] + T.y, this.at[b * 3 + 2] + T.z).multiplyScalar(scale).add(this.hip);
  }
}

const T = { x: 0, y: 0, z: 0 };
/** Rotate a vector by the quaternion at q[i..i+3]. */
function turn(q: Float32Array, i: number, x: number, y: number, z: number): void {
  const a = q[i], b = q[i + 1], c = q[i + 2], w = q[i + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  T.x = x + w * tx + b * tz - c * ty;
  T.y = y + w * ty + c * tx - a * tz;
  T.z = z + w * tz + a * ty - b * tx;
}

/** Quaternion product a*b into out[o..o+3]. */
function times(ax: number, ay: number, az: number, aw: number, bx: number, by: number, bz: number, bw: number, out: Float32Array, o: number): void {
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** Part `b` = part `a` pitched about its own X axis, then (for arms) spread sideways. */
function bend(q: Float32Array, a: number, b: number, pitch: number, spread = 0): void {
  const i = a * 4, s = Math.sin(pitch / 2), c = Math.cos(pitch / 2), u = Math.sin(spread / 2), v = Math.cos(spread / 2);
  // rotX(pitch) * rotZ(spread)
  times(q[i], q[i + 1], q[i + 2], q[i + 3], s * v, -s * u, c * u, c * v, q, b * 4);
}

/** How a conscious man carries himself. Angles in radians. */
export interface Bearing {
  /** Arms raised forward: 0 hangs, 1.5 level, 3 overhead. */
  lift: number;
  stride: number;
  phase: number;
  /** How wildly the arms wave. */
  flail: number;
  /** 0 upright .. 1 down on his haunches. */
  crouch: number;
  /** Treading water: nothing to plant the feet on. */
  afloat: boolean;
  /** Levelling a musket. */
  aiming: boolean;
}

/** Strike a living pose at `feet`, with `base` turning the model's axes to the world's. */
export function stand(out: Pose, feet: Vector3, base: Quaternion, scale: number, m: Bearing): Pose {
  const { q } = out;
  const run = m.stride, c = m.crouch;
  // The trunk rides on `base`; the legs hang from it unbent by any lean.
  const lean = (m.afloat ? 0 : run * 0.14) + c * 0.75 + (m.aiming ? 0.06 : 0);
  q[0] = base.x;
  q[1] = base.y;
  q[2] = base.z;
  q[3] = base.w;
  let tall = 0;
  for (let s = 0; s < 2; s++) {
    const ph = m.phase + s * Math.PI, sin = Math.sin(ph), cos = Math.cos(ph);
    const hip = sin * run * 0.8 + c * 1.2 + (m.afloat ? 0.35 : 0);
    const knee = Math.max(0, cos) * run * 1.25 + 0.05 + c * 2.15 + (m.afloat ? 0.5 + 0.35 * cos : 0);
    bend(q, TORSO, THIGH + s, -hip);
    bend(q, THIGH + s, SHIN + s, knee);
    tall = Math.max(tall, THIGH_L * Math.cos(hip) + SHIN_L * Math.cos(hip - knee));
  }
  bend(q, TORSO, TORSO, lean);
  bend(q, TORSO, HEAD, -lean * 0.8 + (m.lift > 2 ? -0.12 : 0));
  for (let s = 0; s < 2; s++) {
    const side = s ? -1 : 1, ph = m.phase + s * Math.PI;
    const swing = Math.sin(ph) * (run * 0.75 * (m.lift < 1 ? 1 : 0.2) + m.flail);
    const pitch = -(m.lift - swing);
    const spread = side * (0.1 + (m.lift > 2 ? 0.34 : 0) + m.flail * 0.35);
    bend(q, TORSO, ARM + s, pitch, m.aiming ? side * -0.24 : spread);
    bend(q, ARM + s, FORE + s, -(m.aiming ? 0.35 + s * 0.6 : 0.16 + run * 0.7 + m.flail * (0.7 + 0.5 * Math.cos(ph * 1.3)) + c * 0.5));
  }
  const up = (m.afloat ? THIGH_L + SHIN_L : tall) + SOLE;
  // The hips stand above the soles along the model's own up axis.
  const { x, y, z, w } = base;
  out.hip.set(2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)).multiplyScalar(up * scale).add(feet);
  return out;
}

const TEX_W = BONES * 2;

/** Skin every vertex to its part. Two texels per part: rotation, then translation. */
const SKIN_PARS = /* glsl */ `
  attribute vec4 aPart; // part, hat, bare skin, dyed cloth
  uniform highp sampler2D uBones;
  vec4 gQ; vec3 gT;
  vec3 kTurn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  void kPart() {
    int b = int(aPart.x + 0.5) * 2;
    gQ = texelFetch(uBones, ivec2(b, gl_InstanceID), 0);
    gT = texelFetch(uBones, ivec2(b + 1, gl_InstanceID), 0).xyz;
  }
  /** Each pirate's build doubles as a stable seed for his hat and complexion. */
  float kWho() {
    #ifdef USE_INSTANCING
      return fract(length(instanceMatrix[0].xyz) * 61.7);
    #else
      return 0.5;
    #endif
  }
  /** Every man owns two hats and wears one: the other folds away to nothing. */
  bool kDoffed(float who) { return aPart.y > 0.5 && (aPart.y < 1.5) != (who < 0.45); }
`;

/** Every pirate alive or otherwise, drawn in one call. */
export class Figures {
  readonly mesh: InstancedMesh;
  private readonly bones: Float32Array;
  private readonly tex: DataTexture;
  private readonly coat: InstancedBufferAttribute;
  private n = 0;

  constructor(private readonly cap: number) {
    this.bones = new Float32Array(cap * TEX_W * 4);
    this.tex = new DataTexture(this.bones, TEX_W, cap, RGBAFormat, FloatType);
    this.tex.minFilter = this.tex.magFilter = NearestFilter;
    this.tex.generateMipmaps = false;
    this.tex.needsUpdate = true;
    const uniforms = { uBones: { value: this.tex } };
    const geo = pirateGeometry();
    this.coat = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.coat.setUsage(DynamicDrawUsage);
    geo.setAttribute('aCoat', this.coat);
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), {
      key: 'pirate', yields: 0.3, uniforms,
      vPars: `attribute vec3 aCoat;${SKIN_PARS}`,
      vNormal: 'kPart(); objectNormal = kTurn(gQ, objectNormal);',
      vPos: /* glsl */ `
        {
          float who = kWho();
          if (kDoffed(who)) transformed = vec3(0.0, 1.7, 0.0);
          if (aPart.z > 0.5) vColor.rgb *= mix(vec3(1.06, 1.0, 0.95), vec3(0.34, 0.25, 0.21), smoothstep(0.35, 1.0, fract(who * 7.3)));
          vColor.rgb *= mix(vec3(1.0), aCoat, aPart.w);
          transformed = kTurn(gQ, transformed) + gT;
        }`,
      fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.1;',
    });
    this.mesh = new InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.count = 0;
    // The shadow has to fall the way the body does.
    const shade = new MeshDepthMaterial();
    shade.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${SKIN_PARS}`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nkPart();\nif (kDoffed(kWho())) transformed = vec3(0.0, 1.7, 0.0);\ntransformed = kTurn(gQ, transformed) + gT;');
    };
    shade.customProgramCacheKey = () => 'pirate-shade';
    this.mesh.customDepthMaterial = shade;
  }

  begin(): void {
    this.n = 0;
  }

  /** Draw one figure. `origin` is any point near him; it keeps the numbers in the texture small. */
  put(origin: Vector3, scale: number, coat: Color, pose: Pose): void {
    if (this.n >= this.cap) return;
    const n = this.n++;
    pose.solve();
    const { q, at, hip } = pose, k = 1 / scale;
    const hx = (hip.x - origin.x) * k, hy = (hip.y - origin.y) * k, hz = (hip.z - origin.z) * k;
    const { bones } = this;
    let o = n * TEX_W * 4;
    for (let b = 0; b < BONES; b++) {
      const P = PIVOT[b], i = b * 4;
      turn(q, i, P[0], P[1], P[2]);
      bones[o] = q[i];
      bones[o + 1] = q[i + 1];
      bones[o + 2] = q[i + 2];
      bones[o + 3] = q[i + 3];
      bones[o + 4] = hx + at[b * 3] - T.x;
      bones[o + 5] = hy + at[b * 3 + 1] - T.y;
      bones[o + 6] = hz + at[b * 3 + 2] - T.z;
      o += 8;
    }
    const m = this.mesh.instanceMatrix.array as Float32Array, j = n * 16;
    m.fill(0, j, j + 16);
    m[j] = m[j + 5] = m[j + 10] = scale;
    m[j + 12] = origin.x;
    m[j + 13] = origin.y;
    m[j + 14] = origin.z;
    m[j + 15] = 1;
    const c = this.coat.array as Float32Array;
    c[n * 3] = coat.r;
    c[n * 3 + 1] = coat.g;
    c[n * 3 + 2] = coat.b;
  }

  end(): void {
    this.mesh.count = this.n;
    if (!this.n) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.coat.needsUpdate = true;
    this.tex.needsUpdate = true;
  }
}

const TRICORN = 1, BANDANA = 2;

function pirateGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const add = (g: BufferGeometry, hex: number, part: number, dyed = 0, skin = 0, hat = 0) => {
    const n = g.index ? g.toNonIndexed() : g;
    const c = new Color(hex), k = n.getAttribute('position').count;
    const col = new Float32Array(k * 3), tag = new Float32Array(k * 4);
    for (let i = 0; i < k; i++) {
      col.set([c.r, c.g, c.b], i * 3);
      tag.set([part, hat, skin, dyed], i * 4);
    }
    n.setAttribute('color', new BufferAttribute(col, 3));
    n.setAttribute('aPart', new BufferAttribute(tag, 4));
    n.deleteAttribute('uv');
    parts.push(n);
  };
  const cyl = (top: number, low: number, h: number, seg = 6, open = false) => new CylinderGeometry(top, low, h, seg, 1, open);
  const skin = 0xe0a884, white = 0xffffff, linen = 0xe6dcc6, dark = 0x1a1412;
  // Coat with a pinched waist and a flared skirt, shirt front, belt and buckle.
  add(cyl(0.235, 0.2, 0.4, 9).scale(1.16, 1, 0.8).translate(0, 1.24, 0), white, TORSO, 1);
  add(cyl(0.12, 0.235, 0.09, 9).scale(1.16, 1, 0.8).translate(0, 1.485, 0), white, TORSO, 1);
  add(cyl(0.2, 0.33, 0.4, 9).scale(1.12, 1, 0.86).translate(0, 0.84, 0), 0xc4c0c0, TORSO, 1);
  add(new BoxGeometry(0.15, 0.36, 0.04).rotateX(-0.09).translate(0, 1.27, 0.168), linen, TORSO);
  add(cyl(0.21, 0.215, 0.075, 9).scale(1.18, 1, 0.86).translate(0, 1.045, 0), 0x33200f, TORSO);
  add(new BoxGeometry(0.08, 0.07, 0.03).translate(0, 1.045, 0.185), 0xe0b04a, TORSO);
  // Head: jaw, nose, beard, eyes.
  add(cyl(0.065, 0.08, 0.12).translate(0, 1.53, 0), skin, HEAD, 0, 1);
  add(new SphereGeometry(0.15, 9, 7).scale(0.94, 1.1, 1).translate(0, 1.68, 0.01), skin, HEAD, 0, 1);
  add(new ConeGeometry(0.032, 0.085, 4).rotateX(1.9).translate(0, 1.675, 0.17), skin, HEAD, 0, 1);
  add(new SphereGeometry(0.125, 7, 5, 0, TAU, Math.PI * 0.42).scale(1, 1.25, 0.95).translate(0, 1.625, 0.045), 0x3a2415, HEAD);
  for (const s of [-1, 1]) add(new SphereGeometry(0.02, 5, 3).translate(s * 0.056, 1.705, 0.143), dark, HEAD);
  add(cyl(0.34, 0.17, 0.11, 3).rotateY(Math.PI).translate(0, 1.8, 0.01), 0x201c22, HEAD, 0, 0, TRICORN);
  add(cyl(0.345, 0.335, 0.025, 3).rotateY(Math.PI).translate(0, 1.86, 0.01), 0xc79a3e, HEAD, 0, 0, TRICORN);
  add(new SphereGeometry(0.155, 8, 4, 0, TAU, 0, Math.PI / 2).scale(1, 1.1, 1).translate(0, 1.8, 0.01), 0x201c22, HEAD, 0, 0, TRICORN);
  add(new SphereGeometry(0.163, 8, 4, 0, TAU, 0, Math.PI * 0.52).scale(0.97, 1.02, 1.04).translate(0, 1.715, 0), white, HEAD, 1, 0, BANDANA);
  add(new ConeGeometry(0.05, 0.2, 4).rotateX(-2.5).translate(0.02, 1.66, -0.2), white, HEAD, 1, 0, BANDANA);
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1, x = s * 0.31;
    add(new SphereGeometry(0.095, 6, 5).translate(x * 0.94, 1.4, 0), white, ARM + i, 1);
    add(cyl(0.085, 0.074, 0.32).translate(x, 1.24, 0), white, ARM + i, 1);
    add(new SphereGeometry(0.074, 6, 4).translate(x, 1.07, 0), white, ARM + i, 1);
    add(cyl(0.075, 0.095, 0.08).translate(x, 1.02, 0), 0xb8b0a8, FORE + i, 1);
    add(cyl(0.052, 0.042, 0.24, 5).translate(x, 0.94, 0), skin, FORE + i, 0, 1);
    add(new SphereGeometry(0.058, 5, 4).scale(0.85, 1.25, 1).translate(x, 0.81, 0.01), skin, FORE + i, 0, 1);
    const l = s * 0.125;
    add(new SphereGeometry(0.128, 6, 4).translate(l, 0.8, 0), 0x574b40, THIGH + i);
    add(cyl(0.125, 0.09, 0.4).translate(l, 0.61, 0), 0x574b40, THIGH + i);
    add(new SphereGeometry(0.09, 6, 4).translate(l, 0.41, 0), 0x574b40, THIGH + i);
    add(cyl(0.108, 0.09, 0.09).translate(l, 0.37, 0), 0x2e2018, SHIN + i);
    add(cyl(0.078, 0.07, 0.32).translate(l, 0.21, 0), dark, SHIN + i);
    add(new SphereGeometry(0.09, 6, 4).scale(0.85, 0.7, 1.7).translate(l, 0.06, 0.06), dark, SHIN + i);
  }
  return mergeGeometries(parts);
}
