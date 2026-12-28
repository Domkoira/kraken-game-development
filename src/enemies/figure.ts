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
import { limb } from './shapes';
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
  /** Swimming for it: the arms go round and round, 0..1. */
  crawl: number;
  /** One arm flung out at something in front of him. */
  point: boolean;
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
    // Over the top and back down past the hip, one after the other.
    const round = ((ph * 0.55 + s * 1.4) % TAU) - Math.PI;
    const lift = m.point && s ? 1.62 + 0.1 * Math.sin(m.phase * 2.3) : m.lift - swing;
    const pitch = -(m.crawl > 0.5 ? 1.5 - round : lift);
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
  attribute vec4 aPart; // part, what it belongs to, bare skin or fire, dyed cloth
  attribute vec4 aCoat; // colour of the cloth, what he wears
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
  /** Every man owns more than he wears: the rest folds away to nothing. Two hats, iron, a mask, a captain's hat. */
  bool kDoffed(float who) {
    int part = int(aPart.y + 0.5), kit = int(aCoat.w + 0.5);
    if (part == 0) return false;
    if (part == 3) return (kit & 1) == 0;
    if (part == 4) return (kit & 2) == 0;
    if (part == 5) return (kit & 1) != 0;
    return (kit & 1) != 0 || (part == 1) != (who < 0.45);
  }
`;

/** What a man wears beside his coat. Iron comes with a musket. A captain's iron is a horned helm. */
export const IRON = 1, MASK = 2;

/** Every pirate alive or otherwise, drawn in one call. Their captains, who have more to them, in another. */
export class Figures {
  readonly mesh: InstancedMesh;
  private readonly bones: Float32Array;
  private readonly tex: DataTexture;
  private readonly coat: InstancedBufferAttribute;
  private n = 0;

  constructor(private readonly cap: number, captains = false) {
    this.bones = new Float32Array(cap * TEX_W * 4);
    this.tex = new DataTexture(this.bones, TEX_W, cap, RGBAFormat, FloatType);
    this.tex.minFilter = this.tex.magFilter = NearestFilter;
    this.tex.generateMipmaps = false;
    this.tex.needsUpdate = true;
    const uniforms = { uBones: { value: this.tex } };
    const geo = captains ? captainGeometry() : pirateGeometry();
    this.coat = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.coat.setUsage(DynamicDrawUsage);
    geo.setAttribute('aCoat', this.coat);
    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), {
      key: 'pirate', yields: 0.3, uniforms,
      vPars: `varying float vBurn;${SKIN_PARS}`, fPars: 'varying float vBurn;',
      vNormal: 'kPart(); objectNormal = kTurn(gQ, objectNormal);',
      vPos: /* glsl */ `
        {
          float who = kWho();
          if (kDoffed(who)) transformed = vec3(0.0, 1.7, 0.0);
          vBurn = step(1.5, aPart.z);
          if (aPart.z > 0.5 && aPart.z < 1.5) vColor.rgb *= mix(vec3(1.06, 1.0, 0.95), vec3(0.34, 0.25, 0.21), smoothstep(0.35, 1.0, fract(who * 7.3)));
          vColor.rgb *= mix(vec3(1.0), aCoat.rgb, aPart.w);
          transformed = kTurn(gQ, transformed) + gT;
        }`,
      // Dark men on a dark deck: a little of the sky comes off everything they wear.
      fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * (0.12 + vBurn * (3.2 + 1.4 * sin(uTime * 9.0 + vKW.x * 3.0))) + mix(uFogColor, uSkyTop, 0.5) * (0.012 + 0.2 * pow(1.0 - min(abs(dot(normal, normalize(vViewPosition))), 1.0), 2.5)) * smoothstep(-2.0, 0.5, vKW.y - vKW.w);',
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
  put(origin: Vector3, scale: number, coat: Color, kit: number, pose: Pose): void {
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
    c[n * 4] = coat.r;
    c[n * 4 + 1] = coat.g;
    c[n * 4 + 2] = coat.b;
    c[n * 4 + 3] = kit;
  }

  end(): void {
    this.mesh.count = this.n;
    if (!this.n) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.coat.needsUpdate = true;
    this.tex.needsUpdate = true;
  }
}

const TRICORN = 1, BANDANA = 2, ARMOUR = 3, SKULL = 4, GREAT_HAT = 5;
const FIRE = 2;
const HIDE = 0xd4a07c, CLOTH = 0xffffff, LINEN = 0x9c8f76, BLACK = 0x0f0c0d, LEATHER = 0x2c1b11, STEEL = 0x545a5f, RUSTED = 0x5a3a28, BONE = 0xb9ac8a, HAIR = 0x17100d;

type Add = (g: BufferGeometry, hex: number, part: number, dyed?: number, skin?: number, kit?: number) => void;
const cyl = (top: number, low: number, h: number, seg = 6, open = false): BufferGeometry => new CylinderGeometry(top, low, h, seg, 1, open);

/** Collects painted parts, each tagged with the bone it hangs from and the outfit it belongs to. */
function wardrobe(): { add: Add; done: () => BufferGeometry } {
  const parts: BufferGeometry[] = [];
  return {
    add: (g, hex, part, dyed = 0, skin = 0, kit = 0) => {
      const n = g.index ? g.toNonIndexed() : g;
      const c = new Color(hex), k = n.getAttribute('position').count;
      const col = new Float32Array(k * 3), tag = new Float32Array(k * 4);
      for (let i = 0; i < k; i++) {
        col.set([c.r, c.g, c.b], i * 3);
        tag.set([part, kit, skin, dyed], i * 4);
      }
      n.setAttribute('color', new BufferAttribute(col, 3));
      n.setAttribute('aPart', new BufferAttribute(tag, 4));
      n.deleteAttribute('uv');
      parts.push(n);
    },
    done: () => mergeGeometries(parts),
  };
}

/** Arms and legs, the same on everyone. */
function limbs(add: Add): void {
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1, x = s * 0.31;
    add(new SphereGeometry(0.095, 6, 5).translate(x * 0.94, 1.4, 0), CLOTH, ARM + i, 1);
    add(cyl(0.085, 0.074, 0.32).translate(x, 1.24, 0), CLOTH, ARM + i, 1);
    add(new SphereGeometry(0.074, 6, 4).translate(x, 1.07, 0), CLOTH, ARM + i, 1);
    add(cyl(0.075, 0.095, 0.08).translate(x, 1.02, 0), 0x9a9088, FORE + i, 1);
    add(cyl(0.052, 0.042, 0.24, 5).translate(x, 0.94, 0), HIDE, FORE + i, 0, 1);
    const l = s * 0.125;
    add(new SphereGeometry(0.128, 6, 4).translate(l, 0.8, 0), 0x2e2822, THIGH + i);
    add(cyl(0.125, 0.09, 0.4).translate(l, 0.61, 0), 0x2e2822, THIGH + i);
    add(new SphereGeometry(0.09, 6, 4).translate(l, 0.41, 0), 0x2e2822, THIGH + i);
    add(cyl(0.108, 0.09, 0.09).translate(l, 0.37, 0), 0x3a2417, SHIN + i);
    add(cyl(0.078, 0.07, 0.32).translate(l, 0.21, 0), BLACK, SHIN + i);
    add(new SphereGeometry(0.09, 6, 4).scale(0.85, 0.7, 1.7).translate(l, 0.06, 0.06), BLACK, SHIN + i);
  }
}

/** A death's head for a hat, `r` across. */
function badge(add: Add, r: number, y: number, z: number, kit: number): void {
  add(new SphereGeometry(r, 7, 5).scale(1, 0.95, 0.6).translate(0, y, z), BONE, HEAD, 0, 0, kit);
  add(new BoxGeometry(r * 1.05, r * 0.8, r * 0.7).translate(0, y - r * 0.95, z), BONE, HEAD, 0, 0, kit);
  for (const s of [-1, 1]) add(new BoxGeometry(r * 0.5, r * 0.46, r * 0.3).translate(s * r * 0.42, y - r * 0.05, z + r * 0.55), BLACK, HEAD, 0, 0, kit);
}

function pirateGeometry(): BufferGeometry {
  const { add, done } = wardrobe();
  // Coat with a pinched waist and a flared skirt, shirt front, crossed belts and a buckle.
  add(cyl(0.235, 0.2, 0.4, 9).scale(1.16, 1, 0.8).translate(0, 1.24, 0), CLOTH, TORSO, 1);
  add(cyl(0.12, 0.235, 0.09, 9).scale(1.16, 1, 0.8).translate(0, 1.485, 0), CLOTH, TORSO, 1);
  add(cyl(0.2, 0.33, 0.4, 9).scale(1.12, 1, 0.86).translate(0, 0.84, 0), 0xa8a2a0, TORSO, 1);
  add(new BoxGeometry(0.15, 0.36, 0.04).rotateX(-0.09).translate(0, 1.27, 0.168), LINEN, TORSO);
  for (const s of [-1, 1]) add(new BoxGeometry(0.055, 0.5, 0.03).rotateZ(s * 0.72).rotateX(-0.09).translate(0, 1.26, 0.196), LEATHER, TORSO);
  add(cyl(0.21, 0.215, 0.075, 9).scale(1.18, 1, 0.86).translate(0, 1.045, 0), LEATHER, TORSO);
  add(new BoxGeometry(0.09, 0.08, 0.03).translate(0, 1.045, 0.185), 0x8d7a4c, TORSO);
  // Head: jaw, nose, beard, eyes.
  add(cyl(0.065, 0.08, 0.12).translate(0, 1.53, 0), HIDE, HEAD, 0, 1);
  add(new SphereGeometry(0.15, 9, 7).scale(0.94, 1.1, 1).translate(0, 1.68, 0.01), HIDE, HEAD, 0, 1);
  add(new ConeGeometry(0.032, 0.085, 4).rotateX(1.9).translate(0, 1.675, 0.17), HIDE, HEAD, 0, 1);
  add(new SphereGeometry(0.125, 7, 5, 0, TAU, Math.PI * 0.42).scale(1, 1.25, 0.95).translate(0, 1.625, 0.045), HAIR, HEAD);
  for (const s of [-1, 1]) add(new SphereGeometry(0.02, 5, 3).translate(s * 0.056, 1.705, 0.143), BLACK, HEAD);
  add(cyl(0.36, 0.17, 0.11, 3).rotateY(Math.PI).translate(0, 1.8, 0.01), 0x17141a, HEAD, 0, 0, TRICORN);
  add(cyl(0.365, 0.355, 0.025, 3).rotateY(Math.PI).translate(0, 1.86, 0.01), 0x8f8468, HEAD, 0, 0, TRICORN);
  add(new SphereGeometry(0.155, 8, 4, 0, TAU, 0, Math.PI / 2).scale(1, 1.1, 1).translate(0, 1.8, 0.01), 0x17141a, HEAD, 0, 0, TRICORN);
  badge(add, 0.05, 1.86, 0.19, TRICORN);
  add(new SphereGeometry(0.163, 8, 4, 0, TAU, 0, Math.PI * 0.52).scale(0.97, 1.02, 1.04).translate(0, 1.715, 0), CLOTH, HEAD, 1, 0, BANDANA);
  add(new ConeGeometry(0.05, 0.2, 4).rotateX(-2.5).translate(0.02, 1.66, -0.2), CLOTH, HEAD, 1, 0, BANDANA);
  badge(add, 0.042, 1.8, 0.145, BANDANA);
  // Iron, and whatever the sea has done to it: breast and back, shoulders, a morion with a comb. These men carry the muskets.
  add(cyl(0.262, 0.238, 0.22, 9).scale(1.16, 1, 0.86).translate(0, 1.34, 0), STEEL, TORSO, 0, 0, ARMOUR);
  add(cyl(0.238, 0.224, 0.15, 9).scale(1.16, 1, 0.86).translate(0, 1.155, 0), RUSTED, TORSO, 0, 0, ARMOUR);
  add(new SphereGeometry(0.172, 9, 5, 0, TAU, 0, Math.PI * 0.52).scale(1, 1.06, 1.05).translate(0, 1.735, 0.01), STEEL, HEAD, 0, 0, ARMOUR);
  add(cyl(0.2, 0.235, 0.035, 10).scale(1, 1, 1.42).translate(0, 1.75, 0.02), RUSTED, HEAD, 0, 0, ARMOUR);
  add(cyl(0.185, 0.185, 0.03, 12).rotateZ(Math.PI / 2).scale(1, 0.62, 1.05).translate(0, 1.88, 0.01), STEEL, HEAD, 0, 0, ARMOUR);
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1;
    add(new SphereGeometry(0.135, 7, 4, 0, TAU, 0, Math.PI * 0.55).translate(s * 0.31, 1.385, 0), STEEL, ARM + i, 0, 0, ARMOUR);
    add(cyl(0.128, 0.142, 0.035, 7).translate(s * 0.31, 1.365, 0), RUSTED, ARM + i, 0, 0, ARMOUR);
  }
  add(new BoxGeometry(0.04, 0.72, 0.045).translate(-0.31, 0.62, 0.035), 0x20242a, FORE + 1, 0, 0, ARMOUR);
  add(new BoxGeometry(0.055, 0.36, 0.08).translate(-0.31, 1.06, 0.03), 0x3a2417, FORE + 1, 0, 0, ARMOUR);
  // Somebody's face, worn over his own.
  add(new SphereGeometry(0.158, 9, 7).scale(0.96, 1.06, 0.72).translate(0, 1.695, 0.052), 0xc9bd9c, HEAD, 0, 0, SKULL);
  add(new BoxGeometry(0.15, 0.09, 0.1).translate(0, 1.565, 0.09), 0xb3a684, HEAD, 0, 0, SKULL);
  for (const s of [-1, 1]) add(new SphereGeometry(0.043, 6, 5).scale(1.05, 1, 0.5).translate(s * 0.06, 1.7, 0.155), BLACK, HEAD, 0, 0, SKULL);
  add(new ConeGeometry(0.022, 0.05, 3).translate(0, 1.645, 0.164), BLACK, HEAD, 0, 0, SKULL);
  add(new BoxGeometry(0.12, 0.014, 0.02).translate(0, 1.585, 0.142), BLACK, HEAD, 0, 0, SKULL);
  limbs(add);
  for (let i = 0; i < 2; i++) add(new SphereGeometry(0.058, 5, 4).scale(0.85, 1.25, 1).translate((i ? -1 : 1) * 0.31, 0.81, 0.01), HIDE, FORE + i, 0, 1);
  return done();
}

/**
 * The man at the wheel. They say Blackbeard went into a fight with slow matches burning under his hat, so that
 * his face looked out of a cloud of smoke. The flagship's master has given up on having a face at all.
 */
function captainGeometry(): BufferGeometry {
  const { add, done } = wardrobe();
  const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
  // A greatcoat to the calves, cuffs and collar turned up.
  add(cyl(0.25, 0.2, 0.4, 10).scale(1.16, 1, 0.84).translate(0, 1.24, 0), CLOTH, TORSO, 1);
  add(cyl(0.13, 0.25, 0.09, 10).scale(1.16, 1, 0.84).translate(0, 1.485, 0), CLOTH, TORSO, 1);
  add(cyl(0.2, 0.46, 0.84, 10).scale(1.08, 1, 0.94).translate(0, 0.64, -0.03), 0x9a9492, TORSO, 1);
  add(cyl(0.2, 0.125, 0.17, 8, true).scale(1.1, 1, 1).translate(0, 1.56, -0.04), CLOTH, TORSO, 1);
  add(new BoxGeometry(0.17, 0.36, 0.04).rotateX(-0.09).translate(0, 1.27, 0.186), 0x6f1616, TORSO);
  // A sash, a sling with three brace of pistols.
  add(cyl(0.222, 0.228, 0.13, 10).scale(1.18, 1, 0.92).translate(0, 1.04, 0), 0x7c1414, TORSO);
  add(new BoxGeometry(0.07, 0.4, 0.03).rotateZ(-0.25).translate(-0.2, 0.86, 0.2), 0x7c1414, TORSO);
  add(new BoxGeometry(0.11, 0.62, 0.035).rotateZ(0.78).rotateX(-0.09).translate(0, 1.27, 0.212), LEATHER, TORSO);
  for (let i = 0; i < 3; i++) {
    const x = -0.13 + i * 0.13, y = 1.14 + i * 0.13;
    add(new BoxGeometry(0.035, 0.17, 0.04).rotateZ(-0.5).translate(x, y, 0.24), 0x4a2c18, TORSO);
    add(new BoxGeometry(0.03, 0.11, 0.03).rotateZ(-0.5).translate(x + 0.05, y - 0.1, 0.24), 0x3a3f44, TORSO);
  }
  add(new BoxGeometry(0.12, 0.1, 0.035).translate(0, 1.045, 0.215), 0x9a8450, TORSO);
  // Spiked iron on his shoulders.
  for (let i = 0; i < 2; i++) {
    const s = i ? -1 : 1;
    add(new SphereGeometry(0.16, 8, 4, 0, TAU, 0, Math.PI * 0.56).translate(s * 0.32, 1.4, 0), 0x2b2f33, ARM + i);
    add(cyl(0.152, 0.17, 0.035, 8).translate(s * 0.32, 1.375, 0), 0x8f8468, ARM + i);
    for (const z of [-0.08, 0.05]) add(new ConeGeometry(0.03, 0.16, 4).rotateZ(-s * 0.7).translate(s * 0.4, 1.56, z), 0x2b2f33, ARM + i);
  }
  // Face, hair, and the beard: to his belt, plaited, with the matches in it.
  add(cyl(0.07, 0.085, 0.12).translate(0, 1.53, 0), 0xb99a80, HEAD);
  add(new SphereGeometry(0.155, 9, 7).scale(0.94, 1.1, 1).translate(0, 1.68, 0.01), 0xb99a80, HEAD);
  add(new ConeGeometry(0.036, 0.1, 4).rotateX(1.9).translate(0, 1.68, 0.18), 0xa98a70, HEAD);
  for (const s of [-1, 1]) {
    add(new BoxGeometry(0.075, 0.022, 0.03).rotateZ(s * 0.35).translate(s * 0.062, 1.742, 0.15), HAIR, HEAD);
    add(new SphereGeometry(0.021, 5, 4).translate(s * 0.058, 1.71, 0.148), 0xff5a1a, HEAD, 0, FIRE);
  }
  add(cyl(0.16, 0.25, 0.42, 9).scale(1, 1, 0.72).translate(0, 1.6, -0.075), HAIR, HEAD);
  add(new SphereGeometry(0.15, 9, 6, 0, TAU, Math.PI * 0.42).scale(1.04, 1.3, 1).translate(0, 1.63, 0.045), HAIR, HEAD);
  add(new ConeGeometry(0.155, 0.58, 8).rotateX(Math.PI - 0.16).scale(1, 1, 0.62).translate(0, 1.33, 0.2), HAIR, HEAD);
  for (const [x, y, l, lean] of [[-0.12, 1.3, 0.4, 0.22], [0.12, 1.3, 0.4, -0.22], [-0.055, 1.2, 0.44, 0.08], [0.06, 1.2, 0.42, -0.1]]) {
    add(new ConeGeometry(0.045, l, 5).rotateX(Math.PI - 0.12).rotateZ(lean).translate(x, y, 0.235), HAIR, HEAD);
    add(new BoxGeometry(0.05, 0.03, 0.05).translate(x * 1.18, y - l * 0.24, 0.25), 0x7c1414, HEAD);
    add(new SphereGeometry(0.024, 5, 4).translate(x * 1.42, y - l * 0.52, 0.26), 0xff6a1e, HEAD, 0, FIRE);
  }
  // The hat: half a yard of black felt, bone for braid, his sign on the front, a red plume.
  add(cyl(0.56, 0.22, 0.17, 3).rotateY(Math.PI).translate(0, 1.85, 0.02), 0x121014, HEAD, 0, 0, GREAT_HAT);
  add(cyl(0.565, 0.55, 0.035, 3).rotateY(Math.PI).translate(0, 1.945, 0.02), 0x9b8f70, HEAD, 0, 0, GREAT_HAT);
  add(new SphereGeometry(0.19, 9, 5, 0, TAU, 0, Math.PI / 2).scale(1, 1.15, 1).translate(0, 1.86, 0), 0x121014, HEAD, 0, 0, GREAT_HAT);
  badge(add, 0.088, 1.97, 0.27, GREAT_HAT);
  add(limb([V(0.2, 1.93, -0.05), V(0.36, 2.2, -0.16), V(0.34, 2.3, -0.42), V(0.26, 2.08, -0.66)], (u) => 0.02 + 0.075 * Math.sin(Math.min(1, u * 1.15) * Math.PI), 5, 9), 0x7a1216, HEAD, 0, 0, GREAT_HAT);
  for (const s of [-1, 1]) add(new SphereGeometry(0.026, 5, 4).translate(s * 0.19, 1.77, 0.13), 0xff6a1e, HEAD, 0, FIRE, GREAT_HAT);
  // Or a beast's skull with the horns left on, and green fire where the eyes were.
  add(new SphereGeometry(0.21, 9, 7).scale(0.98, 1.05, 1.02).translate(0, 1.75, 0.02), 0xa89c7c, HEAD, 0, 0, ARMOUR);
  add(new ConeGeometry(0.13, 0.36, 6).rotateX(Math.PI / 2 + 0.55).scale(1, 1, 1).translate(0, 1.64, 0.25), 0xb9ac8a, HEAD, 0, 0, ARMOUR);
  for (const s of [-1, 1]) {
    add(new SphereGeometry(0.055, 6, 5).scale(1, 0.8, 0.6).translate(s * 0.095, 1.76, 0.2), BLACK, HEAD, 0, 0, ARMOUR);
    add(new SphereGeometry(0.03, 5, 4).translate(s * 0.095, 1.76, 0.225), 0x5affb0, HEAD, 0, FIRE, ARMOUR);
    add(limb([V(s * 0.16, 1.85, 0), V(s * 0.46, 1.94, -0.04), V(s * 0.6, 2.22, 0.03), V(s * 0.47, 2.5, 0.12)], (u) => 0.07 * Math.pow(1 - u, 0.7), 6, 9), 0x3a3328, HEAD, 0, 0, ARMOUR);
  }
  // A cutlass where his right hand is, and an iron hook where his left was.
  add(new SphereGeometry(0.06, 5, 4).scale(0.9, 1.25, 1).translate(-0.31, 0.81, 0.01), 0xb99a80, FORE + 1);
  add(cyl(0.085, 0.05, 0.05, 7).translate(-0.31, 0.73, 0.02), 0x8d7a4c, FORE + 1);
  add(limb([V(-0.31, 0.74, 0.02), V(-0.31, 0.42, 0.0), V(-0.31, 0.12, 0.05), V(-0.31, -0.12, 0.2)], (u) => 0.042 * Math.pow(1 - u, 0.35), 4, 7).scale(1, 1, 1), 0x9aa3a8, FORE + 1);
  add(cyl(0.062, 0.04, 0.09, 6).translate(0.31, 0.83, 0), 0x3a3f44, FORE);
  add(limb([V(0.31, 0.8, 0), V(0.31, 0.66, 0.02), V(0.31, 0.58, 0.1), V(0.31, 0.65, 0.19)], (u) => 0.024 * (1 - 0.7 * u), 5, 8), 0x6a7278, FORE);
  limbs(add);
  return done();
}
