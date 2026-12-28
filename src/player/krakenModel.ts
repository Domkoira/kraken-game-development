/**
 * The Kraken's visible body: mantle, fins, eyes, beak, eight skinned arms, suckers and the webbing
 * between them. Its skin is also a status display. Like real cephalopods it changes with state:
 * camouflage when hidden, pallor when hurt, light when the Rupture is ready.
 */
import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage,
  Float32BufferAttribute, FrontSide, Group, InstancedMesh, LatheGeometry, Mesh, MeshDepthMaterial, MeshStandardMaterial,
  Quaternion, SphereGeometry, Vector2, Vector3, Vector4,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm3 } from '../core/noise';
import { clamp, DEG, lerp, smoothstep, TAU } from '../core/math';
import { inMedium, NOISE_GLSL } from '../render/medium';
import { ROOT_R, ROOT_Y } from './poses';
import { NODES, type Tentacle } from './tentacle';

const SUB = 2;
const RINGS = (NODES - 1) * SUB + 1;
const SEGS = 10;
/** Pairs of suckers on each arm, one at every node: the first and the last ring that carry them. */
const SUCK_FROM = 3, SUCK_TO = RINGS - 4;
/** More rings close each arm at the root, so that it leaves the head as a shoulder and not as a cut pipe: [how far in, how wide], in root radii. */
const SHOULDER = [[0.52, 0.86], [0.86, 0.52], [1, 0.06]] as const;
const ROWS = RINGS + SHOULDER.length;
/** How many rings of an arm swell and take the light of the head they grow from. */
const COLLAR = 6;
const SUCKERS = Math.floor((SUCK_TO - SUCK_FROM) / SUB) + 1;
const WEB_K = 6;
const WEB_M = 5;

/** Where the siphon opens, on the body's midline: height and distance to the front. */
const LIP = [-0.1, -4.05] as const;

/** Mantle silhouette: [height along the axis, radius]. */
const PROFILE: [number, number][] = [
  [-2.9, 0.9], [-2.2, 2.05], [-1.1, 2.78], [0.3, 3.05], [1.5, 2.78], [2.25, 2.42], [2.75, 2.92], [4.3, 3.62], [6.2, 3.5],
  [8.1, 2.75], [9.8, 1.7], [11.1, 0.72], [11.9, 0.06],
];

function profile(y: number): number {
  const P = PROFILE;
  if (y <= P[0][0]) return P[0][1];
  for (let i = 0; i < P.length - 1; i++) {
    if (y <= P[i + 1][0]) {
      const h = (y - P[i][0]) / (P[i + 1][0] - P[i][0]);
      const p0 = P[Math.max(i - 1, 0)][1], p1 = P[i][1], p2 = P[i + 1][1], p3 = P[Math.min(i + 2, P.length - 1)][1];
      const h2 = h * h, h3 = h2 * h;
      return Math.max(0.02, 0.5 * (2 * p1 + (p2 - p0) * h + (2 * p0 - 5 * p1 + 4 * p2 - p3) * h2 + (3 * p1 - p0 - 3 * p2 + p3) * h3));
    }
  }
  return P[P.length - 1][1];
}

/** The same silhouette from 3 m below the middle of the head to 3 m above it, every 10 cm. */
const CHEEK = Float32Array.from({ length: 61 }, (_, i) => profile(-3 + i * 0.1));

/** A funnel of flesh with rings of teeth that point the way things go. Its mouth is at y = 0, facing -Y. */
function gullet(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const paint = (g: BufferGeometry, at: (y: number) => Color): void => {
    const p = g.getAttribute('position'), c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) at(p.getY(i)).toArray(c, i * 3);
    g.setAttribute('color', new BufferAttribute(c, 3));
    g.deleteAttribute('uv');
    parts.push(g);
  };
  const lip = new Color(0x9c3440), pit = new Color(0x0d0103), tmp = new Color();
  paint(
    new LatheGeometry([[1.04, -0.12], [1.1, 0], [0.98, 0.2], [0.82, 0.6], [0.55, 1.15], [0.3, 1.7], [0, 1.9]].map(([x, y]) => new Vector2(x, y)), 20),
    (y) => tmp.copy(lip).lerp(pit, clamp(y / 1.3, 0, 1)),
  );
  const bone = new Color(0xe9dcc0), root = new Color(0x8c5a4a);
  for (const [n, r, y, len] of [[13, 0.98, 0.1, 0.52], [10, 0.8, 0.55, 0.42], [7, 0.58, 1.02, 0.3]] as const) {
    for (let i = 0; i < n; i++) {
      const a = ((i + (n % 2) * 0.5) / n) * TAU;
      const g = new ConeGeometry(0.15 * len * 1.9, len, 5).translate(0, len / 2, 0);
      // Leaning in and out toward the prey.
      g.rotateX(-Math.PI * 0.72).rotateY(a).translate(Math.sin(a) * r, y, Math.cos(a) * r);
      paint(g, () => tmp.copy(bone).lerp(root, 0.12));
    }
  }
  return mergeGeometries(parts.map((g) => g.index ? g.toNonIndexed() : g));
}

/** One eye in its socket: where that is on a head held straight, and which way round it faces. */
interface Eye {
  group: Group;
  at: Vector3;
  side: number;
  upper: Mesh;
  under: Mesh;
  look: Vector3;
}

/**
 * The head turns on the ring of arms, and tips on it like something on a thick neck: all of it at the eyes, and less
 * of it further up, where the mantle only follows. In the shader for the skin, and here for the eyes.
 */
const HEAD_GLSL = /* glsl */ `
uniform vec2 uHead;
void kHead(inout vec3 p, inout vec3 n) {
  float a = clamp(p.y + 1.9, 0.0, 2.5), c = clamp(p.y - 1.8, 0.0, 2.4);
  float tip = uHead.y * (a / 2.5 - 0.65 * c / 2.4), yaw = uHead.x * (a / 2.5 - 0.35 * c / 2.4);
  float on = uHead.y * (a * a / 5.0 + clamp(p.y - 0.6, 0.0, 1.2) + c - 0.65 * c * c / 4.8 + 0.35 * max(p.y - 4.2, 0.0));
  float s = sin(tip), k = cos(tip), sy = sin(yaw), ky = cos(yaw);
  p = vec3(p.x, p.y - p.z * s, p.z * k + on);
  n = vec3(n.x, n.y * k - n.z * s, n.y * s + n.z * k);
  p.xz = vec2(p.x * ky + p.z * sy, p.z * ky - p.x * sy);
  n.xz = vec2(n.x * ky + n.z * sy, n.z * ky - n.x * sy);
}`;
function headAt(p: Vector3, turn: number, nod: number): void {
  const a = clamp(p.y + 1.9, 0, 2.5), tip = nod * (a / 2.5), yaw = turn * (a / 2.5);
  const on = nod * ((a * a) / 5 + clamp(p.y - 0.6, 0, 1.2)), y = p.y - p.z * Math.sin(tip), z = p.z * Math.cos(tip) + on;
  const s = Math.sin(yaw), k = Math.cos(yaw);
  p.set(p.x * k + z * s, y, z * k - p.x * s);
}
/** The siphon at the back of the head widens and narrows as she breathes, and swings round to push her the way she wants to go. */
const JET_GLSL = /* glsl */ `
attribute float aJet; uniform vec3 uJet;
void kJet(inout vec3 p) {
  float j = aJet * aJet;
  p = mix(p, vec3(0.0, ${LIP[0].toFixed(2)}, ${LIP[1].toFixed(2)}), -uJet.z * j) + vec3(uJet.xy, 0.0) * j;
}`;
/** How much of the head's turn the eyes are carried along with. */
const EYE_K = 0.94;
const Q = new Quaternion();

export class KrakenModel {
  readonly root = new Group();
  /** Follows the body's position and orientation. */
  readonly body = new Group();
  readonly skin = {
    uCamo: { value: 0 },
    /** Disguise: how far the skin has turned, then what it copies. See `Cover`. */
    uCloak: { value: 0 },
    uGround: { value: new Vector4(1, 0, 0, 0) },
    uHide: { value: new Color(0x888888) },
    uMottle: { value: new Color(0x444444) },
    uGrowth: { value: new Color(0x4f7a52) },
    uMoss: { value: 0 },
    uPale: { value: 0 },
    uGlow: { value: 0 },
    uCharge: { value: 0 },
    uHit: { value: 0 },
    uGuard: { value: 0 },
    uBend: { value: new Vector3() },
    uFlap: { value: 0 },
    uBreath: { value: 0 },
    /** Swallowed iron: how hot, and how far up the body it has got. */
    uHeat: { value: 0 },
    uGulp: { value: 0 },
    uGape: { value: 0 },
    /** A beat of a new heart rolling out along the arms: how far it has got, in metres, and how strong it is. */
    uMend: { value: new Vector2() },
    /** How far the head is turned on the body, and how far it is tipped forward. Radians. */
    uHead: { value: new Vector2() },
    /** The siphon: how far its mouth has swung sideways and up, in metres, and how much wider it is than at rest. */
    uJet: { value: new Vector3() },
  };
  private readonly jaws: Mesh[];
  private readonly throat: Mesh;
  /** How wide it gapes, how hot it is inside. */
  private readonly mawU = { uMaw: { value: new Vector2() } };
  private readonly eyeU = { uEye: { value: 1 }, uRage: { value: 0 } };
  private readonly eyes: Eye[] = [];
  private readonly armGeo = new BufferGeometry();
  private readonly suckers: InstancedMesh;
  private readonly webGeo = new BufferGeometry();
  private readonly flashAttr: BufferAttribute;

  constructor(private readonly arms: readonly Tentacle[]) {
    const loose = this.skinMaterial('loose');
    const hide = new Mesh(mergeGeometries([mantleGeometry(), siphonGeometry(), finGeometry()]), this.skinMaterial('body'));
    // The shadow has to bend the way the body does.
    const shade = new MeshDepthMaterial();
    shade.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.skin);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${HEAD_GLSL}\n${JET_GLSL}\nuniform vec3 uBend;`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n{ vec3 hn = vec3(0.0); kJet(transformed); kHead(transformed, hn); float up = max(transformed.y - 1.6, 0.0) / 10.0; transformed += uBend * up * up; }');
    };
    shade.customProgramCacheKey = () => 'kraken-shade';
    hide.customDepthMaterial = shade;
    hide.castShadow = true;
    hide.receiveShadow = true;
    this.body.add(hide);

    const ball = (uLook: { value: Vector3 }): MeshStandardMaterial => inMedium(new MeshStandardMaterial({ roughness: 0.12, metalness: 0 }), {
      key: 'eye',
      uniforms: { ...this.eyeU, uLook },
      vPars: `varying vec3 vEye;`,
      vPos: `vEye = position;`,
      fPars: `varying vec3 vEye; uniform float uEye, uRage; uniform vec3 uLook;`,
      fColor: /* glsl */ `
        vec3 en = normalize(vEye);
        vec2 ep = en.xy - uLook.xy;
        float er = length(ep);
        float ea = atan(ep.y, ep.x + 1e-6);
        float fib = 0.66 + 0.34 * sin(ea * 41.0 + sin(ea * 9.0) * 2.0);
        // Horizontal, slightly W-shaped pupil: unmistakably cephalopod.
        float pup = (1.0 - smoothstep(-0.05, 0.05, max(abs(ep.y + 0.045 * cos(ep.x * 13.0)) - 0.17 * uLook.z, abs(ep.x) - 0.56)));
        float iris = (1.0 - smoothstep(0.8, 0.9, er)) * step(0.0, en.z);
        vec3 inner = mix(vec3(1.0, 0.70, 0.16), vec3(1.0, 0.22, 0.05), uRage);
        vec3 outer = mix(vec3(0.72, 0.16, 0.02), vec3(0.62, 0.02, 0.02), uRage);
        vec3 gold = mix(inner, outer, smoothstep(0.18, 0.78, er)) * mix(1.0, fib, smoothstep(0.2, 0.45, er));
        vec3 ec = mix(vec3(0.02, 0.008, 0.02), gold, iris) * (1.0 - pup);
        diffuseColor.rgb = ec * 0.55;`,
      fEmissive: `totalEmissiveRadiance += ec * (0.55 + uRage * 1.1) * uEye * 1.7;`,
    });
    const eyeGeo = new SphereGeometry(1, 28, 20);
    for (const s of [-1, 1]) {
      const g = new Group();
      const a = 56 * DEG * s;
      const r = profile(0.45) * 0.86;
      g.position.set(-Math.sin(a) * r, 0.45, Math.cos(a) * r);
      g.rotation.y = -a;
      const uLook = { value: new Vector3(0, 0, 1) };
      const orb = new Mesh(eyeGeo, ball(uLook));
      orb.scale.setScalar(1.22);
      // A heavy, slanted upper lid gives the face its scowl.
      const lid = new SphereGeometry(1.36, 24, 12, 0, TAU, 0, Math.PI * 0.4);
      lid.rotateX(0.06);
      lid.rotateZ(-s * 0.46);
      skinAttrs(lid, 0.05);
      const lower = new SphereGeometry(1.34, 24, 8, 0, TAU, Math.PI * 0.76, Math.PI * 0.24);
      skinAttrs(lower, 0.4);
      const upper = new Mesh(lid, loose), under = new Mesh(lower, loose);
      g.add(orb, upper, under);
      this.body.add(g);
      this.eyes.push({ group: g, at: g.position.clone(), side: a, upper, under, look: uLook.value });
    }
    // Beak: two hinged halves over a throat that lights up when there is iron in it.
    const horn = inMedium(new MeshStandardMaterial({ color: 0x6e5646, roughness: 0.38 }), { key: 'plain' });
    this.jaws = [
      new Mesh(new ConeGeometry(0.85, 1.9, 9).rotateX(Math.PI).translate(0, -1.0, 0.1), horn),
      new Mesh(new ConeGeometry(0.72, 1.4, 9).rotateX(Math.PI * 0.93).translate(0, -0.75, -0.1), horn),
    ];
    this.jaws[0].position.set(0, -2.3, 0.14);
    this.jaws[1].position.set(0, -2.3, -0.25);
    this.throat = new Mesh(gullet(), inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.35, side: DoubleSide }), {
      key: 'gullet',
      uniforms: this.mawU,
      vPars: 'varying float vDeep;',
      vPos: 'vDeep = clamp(position.y / 1.9, 0.0, 1.0);',
      fPars: 'varying float vDeep; uniform vec2 uMaw;',
      fEmissive: `float deep = clamp(vDeep, 0.0, 1.0);
        totalEmissiveRadiance += diffuseColor.rgb * uMaw.x * 0.16 * (1.0 - deep);
        totalEmissiveRadiance += vec3(1.0, 0.25, 0.035) * uMaw.y * (0.12 + 3.2 * deep * deep);`,
    }));
    this.throat.position.set(0, -2.75, 0);
    this.body.add(...this.jaws, this.throat);

    // Arms: one dynamic mesh for all eight.
    const vpr = SEGS, nv = arms.length * ROWS * vpr;
    this.armGeo.setAttribute('position', dyn(new Float32Array(nv * 3), 3));
    this.armGeo.setAttribute('normal', dyn(new Float32Array(nv * 3), 3));
    const skinA = new Float32Array(nv * 4);
    this.flashAttr = dyn(new Float32Array(nv), 1);
    this.armGeo.setAttribute('aFlash', this.flashAttr);
    const idx: number[] = [];
    const { tan, nrm, bin, v } = KrakenModel;
    for (let a = 0; a < arms.length; a++) {
      const L = arms[a].length, sa = Math.sin(arms[a].angle), ca = Math.cos(arms[a].angle);
      // The markings run on from the head: an arm at rest starts with the ones the head would have had there.
      tan.set(-sa * 0.75, -0.66, ca * 0.75).normalize();
      nrm.set(sa, -0.55, -ca).addScaledVector(tan, -nrm.dot(tan)).normalize();
      bin.crossVectors(tan, nrm);
      for (let r = 0; r < ROWS; r++) {
        const s = r / (RINGS - 1), sh = SHOULDER[r - RINGS];
        // Further out they are drawn along the arm.
        const far = sh ? -sh[0] : s * L * 0.62 + 0.76 * (1 - Math.exp(-s * L * 0.5));
        const rad = sh ? 1.1 * sh[1] : lerp(1.1, 0.35, Math.sqrt(s));
        for (let j = 0; j < vpr; j++) {
          const th = (j / vpr) * TAU;
          const p = (a * ROWS + r) * vpr, k = (p + j) * 4;
          v.set(-sa * ROOT_R, ROOT_Y, ca * ROOT_R).addScaledVector(tan, far)
            .addScaledVector(nrm, Math.cos(th) * rad).addScaledVector(bin, Math.sin(th) * rad).toArray(skinA, k);
          // j = 0 faces the suckers. Never above 1, which would make it a fin.
          skinA[k + 3] = smoothstep(0.15, 0.95, Math.cos(th)) * 0.999;
          if (r === RINGS - 1) continue;
          // Each ring joins the next one out: the first of the shoulder joins the first of the arm.
          const out = (a * ROWS + (r === RINGS ? 0 : sh ? r - 1 : r + 1)) * vpr, jn = (j + 1) % vpr;
          idx.push(p + j, p + jn, out + j, p + jn, out + jn, out + j);
        }
      }
    }
    this.armGeo.setAttribute('aSkin', new BufferAttribute(skinA, 4));
    this.armGeo.setIndex(idx);
    const armMesh = new Mesh(this.armGeo, this.skinMaterial('arm'));
    armMesh.frustumCulled = false;
    armMesh.castShadow = true;
    armMesh.receiveShadow = true;

    const cup = mergeGeometries([
      new CylinderGeometry(1, 0.72, 0.5, 9, 1, true),
      new CylinderGeometry(0.98, 0.5, 0.02, 9, 1).translate(0, 0.06, 0),
    ]);
    const cupC = new Float32Array(cup.getAttribute('position').count * 3);
    const cp = cup.getAttribute('position');
    for (let i = 0; i < cp.count; i++) {
      const inner = Math.hypot(cp.getX(i), cp.getZ(i)) < 0.8 ? 0.42 : 1;
      cupC[i * 3] = 0.9 * inner; cupC[i * 3 + 1] = 0.56 * inner; cupC[i * 3 + 2] = 0.5 * inner;
    }
    cup.setAttribute('color', new BufferAttribute(cupC, 3));
    this.suckers = new InstancedMesh(
      cup,
      inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.4, side: DoubleSide }), {
        key: 'sucker', uniforms: this.skin, fPars: `uniform float uCamo, uPale, uGlow, uCharge, uCloak; uniform vec3 uHide;`,
        fColor: `diffuseColor.rgb = mix(diffuseColor.rgb * mix(1.0, 0.55, uCamo), uHide * 0.85, uCloak * 0.88);`,
        fEmissive: `totalEmissiveRadiance += vec3(0.16, 0.9, 0.8) * (uCharge * 1.5 + uGlow * 0.12) + diffuseColor.rgb * 0.06;`,
      }),
      arms.length * SUCKERS * 2,
    );
    this.suckers.instanceMatrix.setUsage(DynamicDrawUsage);
    this.suckers.frustumCulled = false;

    const wn = arms.length * WEB_K * WEB_M;
    this.webGeo.setAttribute('position', dyn(new Float32Array(wn * 3), 3));
    this.webGeo.setAttribute('normal', dyn(new Float32Array(wn * 3), 3));
    const wskin = new Float32Array(wn * 4);
    const widx: number[] = [];
    for (let a = 0; a < arms.length; a++) {
      for (let k = 0; k < WEB_K; k++) {
        for (let m = 0; m < WEB_M; m++) {
          const v = a * WEB_K * WEB_M + k * WEB_M + m;
          wskin.set([a * 3.1 + (m / (WEB_M - 1)) * 2.6, -k * 0.7, 4, 0.32], v * 4);
          if (k < WEB_K - 1 && m < WEB_M - 1) widx.push(v, v + 1, v + WEB_M, v + 1, v + WEB_M + 1, v + WEB_M);
        }
      }
    }
    this.webGeo.setAttribute('aSkin', new BufferAttribute(wskin, 4));
    this.webGeo.setIndex(widx);
    const web = new Mesh(this.webGeo, loose);
    web.frustumCulled = false;
    web.receiveShadow = true;

    this.root.add(this.body, armMesh, this.suckers, web);
  }

  /**
   * One hide for all of her. `body` is everything from the head up, a closed skin that bends, breathes and flutters at the
   * fins. `loose` is for thin things that hang between other parts, and so neither turn nor bend with the head: lids, webs.
   */
  private skinMaterial(part: 'body' | 'arm' | 'loose'): MeshStandardMaterial {
    const arm = part === 'arm', loose = part === 'loose';
    return inMedium(new MeshStandardMaterial({ roughness: 0.42, metalness: 0, side: loose ? DoubleSide : FrontSide }), {
      key: `skin-${part}`,
      uniforms: loose ? { ...this.skin, uHead: { value: new Vector2() }, uBend: { value: new Vector3() } } : this.skin,
      vPars: `attribute vec4 aSkin; varying vec4 vSkin; uniform vec3 uBend; uniform float uFlap, uBreath, uHeat, uGulp; ${arm ? 'attribute float aFlash; varying float vFlash;' : HEAD_GLSL}${arm || loose ? '' : JET_GLSL}`,
      vNormal: arm ? undefined : 'vec3 hp = position; kHead(hp, objectNormal);',
      vPos: arm
        ? `vSkin = aSkin; vFlash = aFlash;`
        : /* glsl */ `
          vSkin = aSkin;
          {
            float up = max(transformed.y - 1.6, 0.0) / 10.0;
            ${loose ? '' : /* glsl */ `
            float br = 1.0 + uBreath * 0.07 * smoothstep(0.05, 0.4, up) * (1.0 - smoothstep(0.55, 1.0, up));
            float gulp = (position.y - uGulp) * 0.5;
            br *= 1.0 + 0.2 * uHeat * exp(-gulp * gulp);
            // From the hinge of a fin, 0, to its hem, 1.
            float fw = max(aSkin.w - 1.0, 0.0);
            transformed.xz *= mix(br, 1.0, 0.7 * fw);
            transformed.z += sin(uTime * 3.4 - position.y * 0.75) * fw * fw * (0.35 + uFlap * 1.1);`}
            vec3 hn = vec3(0.0);
            ${loose ? '' : 'kJet(transformed);'}
            kHead(transformed, hn);
            transformed += uBend * up * up;
          }`,
      fPars: /* glsl */ `
        varying vec4 vSkin; ${arm ? 'varying float vFlash;' : ''}
        uniform float uCamo, uPale, uGlow, uCharge, uHit, uGuard, uHeat, uGulp, uGape, uCloak, uMoss;
        uniform vec3 uHide, uMottle, uGrowth;
        uniform vec4 uGround;
        uniform vec2 uMend;
        ${NOISE_GLSL}`,
      fColor: /* glsl */ `
        ${arm || loose ? '' : 'if (uGape > 0.02 && vSkin.y < -2.2 && length(vSkin.xz) < 0.35 + uGape * 1.3) discard;'}
        float vent = clamp(vSkin.w > 1.0 ? 0.12 : vSkin.w, 0.0, 1.0);
        float n1 = kFbm(vSkin.xyz * 0.52);
        float n2 = kSpeck(vSkin.xyz * 1.9 + n1 * 1.6);
        // How much hide one pixel covers. Warts smaller than that can only flicker, so there the skin goes smooth.
        float grain = max(length(dFdx(vSkin.xyz)), length(dFdy(vSkin.xyz)));
        float n3 = mix(kSpeck(vSkin.xyz * 5.2), 0.5, smoothstep(0.07, 0.24, grain));
        vec3 back = mix(vec3(0.35, 0.026, 0.062), vec3(0.105, 0.013, 0.088), smoothstep(0.36, 0.62, n1));
        back = mix(back, vec3(0.56, 0.075, 0.055), smoothstep(0.56, 0.86, n2) * 0.55);
        vec3 belly = mix(vec3(0.60, 0.24, 0.20), vec3(0.42, 0.10, 0.13), n2 * 0.7);
        vec3 skinCol = mix(back, belly, vent * 0.85);
        skinCol *= 0.74 + 0.5 * n3;
        // Chromatophores: hidden = ink blue, hurt = blotched pallor, guarding = dark hide.
        skinCol = mix(skinCol, vec3(0.012, 0.05, 0.075) * (0.6 + n2), uCamo * 0.72);
        float hid = 0.0;
        if (uCloak > 0.002) {
          // The change runs over the body like the shadow of a cloud: every patch of skin turns in its own time.
          float turn = kNoise(vSkin.xyz * 0.19 + 5.0) * 0.6 + n1 * 0.4;
          hid = smoothstep(turn - 0.17, turn + 0.17, uCloak * 1.36 - 0.17);
          // Ripples for sand, broken blotches for stone, seams for timber.
          float ripple = 0.5 + 0.5 * sin(vSkin.y * 2.4 + vSkin.x * 0.7 + n1 * 10.0);
          float blot = smoothstep(0.40, 0.60, n1 * 0.55 + n2 * 0.45);
          float seam = smoothstep(0.30, 0.47, abs(fract(vSkin.y * 0.62 + n1 * 0.3) - 0.5));
          float hollow = dot(uGround, vec4(0.12 + 0.34 * ripple * n3, blot, 0.25 + 0.4 * blot, max(seam, blot * 0.55)));
          vec3 look = mix(uHide, uMottle, hollow);
          look = mix(look, uGrowth, uMoss * smoothstep(0.46, 0.66, kNoise(vSkin.xyz * 0.55 + 17.0) * 0.7 + n3 * 0.3));
          skinCol = mix(skinCol, look * (0.72 + 0.56 * n3), hid * 0.95);
        }
        skinCol = mix(skinCol, vec3(0.50, 0.36, 0.34) * (0.6 + 0.5 * n2), uPale * smoothstep(0.35, 0.62, n1 + uPale * 0.22) * 0.75);
        skinCol = mix(skinCol, vec3(0.05, 0.016, 0.03) * (0.5 + n2), uGuard * 0.55 * (1.0 - vent));
        diffuseColor.rgb = skinCol;`,
      fRough: `roughnessFactor = mix(mix(0.34, 0.62, n2) - uGuard * 0.12, 0.95, hid);`,
      fNormal: /* glsl */ `
        {
          // Hiding among stone, the skin raises itself into warts.
          float bh = n2 * 0.17 + n1 * 0.22 + hid * (uGround.y + uGround.w * 0.6) * (n3 * 0.2 + n2 * 0.16);
          vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
          float dhx = dFdx(bh), dhy = dFdy(bh);
          vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
          normal = normalize(max(abs(det), 1e-9) * normal - grad * 0.85 * (1.0 - smoothstep(0.06, 0.26, grain)));
        }`,
      fEmissive: /* glsl */ `
        {
          vec3 vd = normalize(vViewPosition);
          float rim = pow(1.0 - clamp(dot(normal, vd), 0.0, 1.0), 3.0);
          vec3 lum = vec3(0.10, 0.95, 0.84);
          // Photophores: small round lights that brighten as energy fills and race when charging.
          vec3 gp = vSkin.xyz * vec3(1.05, 0.8, 1.05);
          vec3 gi = floor(gp);
          vec3 go = vec3(kHash(gi + 1.7), kHash(gi + 5.3), kHash(gi + 9.1)) * 0.5 + 0.25;
          float gd = length(fract(gp) - go);
          float on = step(0.52, kHash(gi + 3.3));
          float spot = ((1.0 - smoothstep(0.06, 0.17, gd)) + (1.0 - smoothstep(0.0, 0.42, gd)) * 0.16) * on * (1.0 - vent);
          float run = 0.55 + 0.45 * sin(vSkin.y * 1.5 + uTime * (1.5 + uCharge * 15.0));
          totalEmissiveRadiance += lum * spot * (0.07 + uGlow * 1.15 + uCharge * 4.2 * run) * (1.0 - uCamo * 0.35) * (1.0 - hid * 0.92);
          totalEmissiveRadiance += lum * uCharge * uCharge * (0.10 + rim * 0.9);
          totalEmissiveRadiance += (uWaterShallow * 0.30 + 0.02) * rim * (1.0 - uCamo * 0.6) * (1.0 - hid * 0.7);
          // Red dies first in deep water; a faint inner light keeps the hide crimson and its form readable.
          float sunk = smoothstep(0.0, 22.0, vKW.w - vKW.y);
          float top = (vec4(normal, 0.0) * viewMatrix).y * 0.5 + 0.5;
          totalEmissiveRadiance += skinCol * mix(vec3(0.06 + sunk * (0.22 + 0.5 * top)) * (1.0 - uCamo * 0.35), uWaterShallow * sunk * (uGround.y * 0.85 + uGround.w * 0.2), hid);
          totalEmissiveRadiance += uWaterShallow * sunk * top * top * (0.035 + rim * 0.3) * (1.0 - uCamo * 0.5) * (1.0 - hid * 0.85);
          totalEmissiveRadiance += vec3(1.0, 0.42, 0.32) * uHit * (0.08 + 0.12 * top * top + rim * 0.75);
          float roll = (distance(vKW.xyz, uSight) - uMend.x) * 0.3;
          totalEmissiveRadiance += vec3(1.0, 0.16, 0.07) * uMend.y * exp(-roll * roll) * (0.12 + 0.6 * smoothstep(0.4, 0.7, n1) + rim * 0.6);
          ${arm ? '' : /* glsl */ `
          // Iron in the belly, seen through the hide: brightest where the skin is thin between the blotches.
          vec3 mq = vSkin.xyz - vec3(0.0, uGulp, 0.0);
          float vein = smoothstep(0.36, 0.72, n1 + (n3 - 0.5) * 0.12);
          totalEmissiveRadiance += vec3(1.0, 0.24, 0.025) * uHeat * exp(-dot(mq, mq) * 0.058) * (0.5 + 3.7 * vein * vein) * (0.84 + 0.16 * sin(uTime * 7.0 + mq.y));`}
          ${arm ? 'totalEmissiveRadiance += mix(vec3(1.0, 0.86, 0.7), lum, uGuard) * clamp(vFlash, 0.0, 1.0) * (0.05 + rim * 0.75);' : ''}
          // Down the siphon it is dark.
          ${arm || loose ? '' : 'float pit = 1.0 + clamp(vSkin.w, -1.0, 0.0); diffuseColor.rgb *= pit; totalEmissiveRadiance *= pit; roughnessFactor = mix(1.0, roughnessFactor, pit);'}
        }`,
    });
  }

  setMaw(gape: number, heat: number): void {
    const [front, rear] = this.jaws;
    front.position.z = 0.14 + gape * 1.25;
    front.rotation.x = -gape * 0.5;
    rear.position.z = -0.25 - gape * 1.1;
    rear.rotation.x = gape * 0.62;
    this.skin.uGape.value = gape;
    this.throat.scale.set(0.5 + gape * 1.15, 1 + gape * 0.25, 0.5 + gape * 1.15);
    this.mawU.uMaw.value.set(gape, heat);
  }

  /** Call after `update`: the eyes sit in the head, which has to be where it is going to be drawn. */
  setEyes(e: { glow: number; rage: number; pupil: number; shut: number; gaze: Vector3 }): void {
    this.eyeU.uEye.value = e.glow;
    this.eyeU.uRage.value = e.rage;
    const { v, w } = KrakenModel, { x: turn, y: nod } = this.skin.uHead.value;
    w.copy(e.gaze).sub(this.body.position).applyQuaternion(Q.copy(this.body.quaternion).invert());
    for (const o of this.eyes) {
      const g = o.group;
      headAt(g.position.copy(o.at), turn, nod);
      g.rotation.set(nod * EYE_K, 0, 0);
      g.rotation.order = 'YXZ';
      g.rotation.y = turn * EYE_K - o.side;
      // Each eye finds the same point from where it sits. What is round the back of it, it can only strain toward.
      v.copy(w).sub(g.position).applyQuaternion(Q.copy(g.quaternion).invert()).normalize();
      const m = Math.hypot(v.x, v.y) || 1, k = v.z < 0 ? 1 / m : 1;
      o.look.set(clamp(v.x * k * 0.62, -0.46, 0.46), clamp(v.y * k * 0.62, -0.3, 0.26), e.pupil);
      o.upper.rotation.x = e.shut * 1.06;
      o.under.rotation.x = -0.3 * Math.max(0, e.shut);
    }
  }

  private static readonly tan = new Vector3();
  private static readonly nrm = new Vector3();
  private static readonly bin = new Vector3();
  private static readonly v = new Vector3();
  private static readonly w = new Vector3();
  private static readonly back = new Quaternion();

  /** Rebuild arm, sucker and web geometry from the simulated nodes. */
  update(pos: Vector3, quat: Quaternion): void {
    this.body.position.copy(pos);
    this.body.quaternion.copy(quat);
    const P = this.armGeo.getAttribute('position').array as Float32Array;
    const M = this.armGeo.getAttribute('normal').array as Float32Array;
    const Fl = this.flashAttr.array as Float32Array;
    const im = this.suckers.instanceMatrix.array as Float32Array;
    const { tan, nrm, bin, v, w } = KrakenModel;
    const back = KrakenModel.back.copy(quat).invert(), tuck = 1 - this.skin.uGape.value;
    let sk = 0;
    for (let a = 0; a < this.arms.length; a++) {
      const t = this.arms[a];
      const p = t.p;
      // Suckers face the body's underside, i.e. inward and down at the root.
      nrm.set(Math.sin(t.angle), -0.55, -Math.cos(t.angle)).applyQuaternion(quat).normalize();
      for (let r = 0; r < RINGS; r++) {
        const i = Math.min(Math.floor(r / SUB), NODES - 2);
        const h = r / SUB - i;
        const i0 = Math.max(i - 1, 0) * 3, i1 = i * 3, i2 = (i + 1) * 3, i3 = Math.min(i + 2, NODES - 1) * 3;
        const h2 = h * h, h3 = h2 * h;
        const b0 = -0.5 * h3 + h2 - 0.5 * h, b1 = 1.5 * h3 - 2.5 * h2 + 1, b2 = -1.5 * h3 + 2 * h2 + 0.5 * h, b3 = 0.5 * h3 - 0.5 * h2;
        const x = p[i0] * b0 + p[i1] * b1 + p[i2] * b2 + p[i3] * b3;
        const y = p[i0 + 1] * b0 + p[i1 + 1] * b1 + p[i2 + 1] * b2 + p[i3 + 1] * b3;
        const z = p[i0 + 2] * b0 + p[i1 + 2] * b1 + p[i2 + 2] * b2 + p[i3 + 2] * b3;
        const c0 = -1.5 * h2 + 2 * h - 0.5, c1 = 4.5 * h2 - 5 * h, c2 = -4.5 * h2 + 4 * h + 0.5, c3 = 1.5 * h2 - h;
        tan.set(
          p[i0] * c0 + p[i1] * c1 + p[i2] * c2 + p[i3] * c3,
          p[i0 + 1] * c0 + p[i1 + 1] * c1 + p[i2 + 1] * c2 + p[i3 + 1] * c3,
          p[i0 + 2] * c0 + p[i1 + 2] * c1 + p[i2 + 2] * c2 + p[i3 + 2] * c3,
        );
        if (tan.lengthSq() < 1e-8) tan.set(0, -1, 0);
        tan.normalize();
        // Parallel transport keeps the sucker side continuous along the arm.
        nrm.addScaledVector(tan, -nrm.dot(tan));
        if (nrm.lengthSq() < 1e-6) nrm.set(1, 0, 0).addScaledVector(tan, -tan.x);
        nrm.normalize();
        bin.crossVectors(tan, nrm);
        const swell = Math.max(0, 1 - r / COLLAR);
        const rad = lerp(t.radius[i], t.radius[i + 1], h) * (1 + 0.14 * swell * swell * tuck);
        const end = r === RINGS - 1 ? 0.25 : 1;
        for (let j = 0; j < SEGS; j++) {
          const th = (j / SEGS) * TAU;
          const ct = Math.cos(th), st = Math.sin(th);
          const flat = ct > 0.4 ? 0.86 : 1;
          const nx = nrm.x * ct + bin.x * st, ny = nrm.y * ct + bin.y * st, nz = nrm.z * ct + bin.z * st;
          const at = (a * ROWS + r) * SEGS + j, k = at * 3;
          P[k] = x + nx * rad * flat * end;
          P[k + 1] = y + ny * rad * flat * end;
          P[k + 2] = z + nz * rad * flat * end;
          M[k] = nx; M[k + 1] = ny; M[k + 2] = nz;
          if (swell > 0 && ct < 0.4) this.fuse(k, Math.min(1, swell * 1.6) * smoothstep(0.4, -0.3, ct), pos, quat, back);
          Fl[at] = t.flash;
        }
        if (r === 0) {
          // Up into the head and in toward its middle, bent to where the arm comes from. Out of the way of an open mouth.
          v.set(Math.sin(t.angle) * 0.6, 0.8, -Math.cos(t.angle) * 0.6).applyQuaternion(quat).addScaledVector(tan, -0.7).normalize();
          for (let m = 0; m < SHOULDER.length; m++) {
            const wide = SHOULDER[m][1], deep = lerp(-0.3, SHOULDER[m][0], tuck);
            const cx = x + v.x * deep * rad, cy = y + v.y * deep * rad, cz = z + v.z * deep * rad;
            for (let j = 0; j < SEGS; j++) {
              const th = (j / SEGS) * TAU, ct = Math.cos(th), st = Math.sin(th), q = rad * wide * (ct > 0.4 ? 0.86 : 1);
              const nx = nrm.x * ct + bin.x * st, ny = nrm.y * ct + bin.y * st, nz = nrm.z * ct + bin.z * st;
              const at = (a * ROWS + RINGS + m) * SEGS + j, k = at * 3;
              P[k] = cx + nx * q; P[k + 1] = cy + ny * q; P[k + 2] = cz + nz * q;
              M[k] = nx * wide + v.x * deep; M[k + 1] = ny * wide + v.y * deep; M[k + 2] = nz * wide + v.z * deep;
              if (ct < 0.4) this.fuse(k, smoothstep(0.4, -0.3, ct), pos, quat, back);
              Fl[at] = t.flash;
            }
          }
        }
        if (r >= SUCK_FROM && r <= SUCK_TO && (r - SUCK_FROM) % SUB === 0) {
          for (const e of [-1, 1]) {
            const an = 0.46 * e;
            const ca = Math.cos(an), sa = Math.sin(an);
            v.set(nrm.x * ca + bin.x * sa, nrm.y * ca + bin.y * sa, nrm.z * ca + bin.z * sa);
            w.crossVectors(tan, v);
            const q = rad * 0.36;
            const o = sk * 16;
            const d = rad * 0.88;
            im[o] = tan.x * q; im[o + 1] = tan.y * q; im[o + 2] = tan.z * q; im[o + 3] = 0;
            im[o + 4] = v.x * q; im[o + 5] = v.y * q; im[o + 6] = v.z * q; im[o + 7] = 0;
            im[o + 8] = w.x * q; im[o + 9] = w.y * q; im[o + 10] = w.z * q; im[o + 11] = 0;
            im[o + 12] = x + v.x * d; im[o + 13] = y + v.y * d; im[o + 14] = z + v.z * d; im[o + 15] = 1;
            sk++;
          }
        }
      }
    }
    this.suckers.instanceMatrix.needsUpdate = true;
    this.armGeo.getAttribute('position').needsUpdate = true;
    this.armGeo.getAttribute('normal').needsUpdate = true;
    this.flashAttr.needsUpdate = true;
    this.updateWeb(pos);
  }

  /**
   * Turn a corner of an arm to face the way the head does there, the more so the nearer it is to it. Light then runs
   * from one onto the other, and what is two bodies stuck into each other looks like one that has grown. For the back
   * of the arm only: its underside ends at the mouth.
   */
  private fuse(k: number, by: number, pos: Vector3, quat: Quaternion, back: Quaternion): void {
    const P = this.armGeo.getAttribute('position').array as Float32Array;
    const M = this.armGeo.getAttribute('normal').array as Float32Array;
    const o = KrakenModel.w.set(P[k] - pos.x, P[k + 1] - pos.y, P[k + 2] - pos.z).applyQuaternion(back);
    const at = clamp((o.y + 3) * 10, 1, 58), c = Math.floor(at), r = Math.hypot(o.x, o.z) || 1;
    const slope = (CHEEK[c + 1] - CHEEK[c - 1]) * 5;
    const gap = (r - lerp(CHEEK[c], CHEEK[c + 1], at - c)) / Math.hypot(1, slope);
    const near = by * smoothstep(1.15, 0, gap);
    if (near <= 0) return;
    o.set(o.x / r, -slope, o.z / r).normalize().applyQuaternion(quat);
    M[k] = lerp(M[k], o.x, near); M[k + 1] = lerp(M[k + 1], o.y, near); M[k + 2] = lerp(M[k + 2], o.z, near);
  }

  private updateWeb(pos: Vector3): void {
    const P = this.webGeo.getAttribute('position').array as Float32Array;
    const n = this.arms.length;
    for (let a = 0; a < n; a++) {
      const A = this.arms[a].p, B = this.arms[(a + 1) % n].p;
      const at = 4 * 3;
      const gap = Math.hypot(A[at] - B[at], A[at + 1] - B[at + 1], A[at + 2] - B[at + 2]);
      const ext = Math.max(0.18, 1 - Math.max(0, gap - 4.6) / 6);
      for (let k = 0; k < WEB_K; k++) {
        for (let m = 0; m < WEB_M; m++) {
          const u = m / (WEB_M - 1);
          const arch = Math.sin(Math.PI * u);
          const f = k * ext * (1 - 0.42 * arch);
          // Where the arms still touch, it lies in the fold between them.
          const pull = arch * 0.2 * smoothstep(1.6, 4, f);
          const i = Math.min(Math.floor(f), NODES - 2), h = f - i;
          const o = (a * WEB_K * WEB_M + k * WEB_M + m) * 3;
          for (let c = 0; c < 3; c++) {
            const pa = A[i * 3 + c] * (1 - h) + A[i * 3 + 3 + c] * h;
            const pb = B[i * 3 + c] * (1 - h) + B[i * 3 + 3 + c] * h;
            const q = pa * (1 - u) + pb * u;
            const mid = c === 0 ? pos.x : c === 1 ? pos.y : pos.z;
            P[o + c] = q + (mid - q) * pull;
          }
        }
      }
    }
    this.webGeo.getAttribute('position').needsUpdate = true;
    this.webGeo.computeVertexNormals();
  }
}

const dyn = (a: Float32Array, n: number): BufferAttribute => {
  const b = new BufferAttribute(a, n);
  b.setUsage(DynamicDrawUsage);
  return b;
};

/** Attach noise coordinates + constant ventral weight to simple parts. */
function skinAttrs(g: BufferGeometry, vent: number): void {
  const p = g.getAttribute('position');
  const a = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) a.set([p.getX(i), p.getY(i), p.getZ(i), vent], i * 4);
  g.setAttribute('aSkin', new BufferAttribute(a, 4));
}

function mantleGeometry(): BufferGeometry {
  const rows = 52, seg = 44;
  const y0 = PROFILE[0][0], y1 = PROFILE[PROFILE.length - 1][0];
  const pos: number[] = [], skin: number[] = [], idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const y = lerp(y0, y1, r / rows);
    // Closed at the tip.
    const base = r < rows ? profile(y) : 0;
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * TAU; // 0 = forward (+Z), positive = right (-X)
      const flat = smoothstep(2.6, 5, y);
      let rad = base;
      const da = Math.abs(((a + Math.PI) % TAU) - Math.PI);
      // Brow ridges and cheek hollows around the eyes.
      rad += 0.62 * Math.exp(-Math.pow((da - 0.98) / 0.46, 2) - Math.pow((y - 1.66) / 0.42, 2));
      rad -= 0.32 * Math.exp(-Math.pow((da - 0.98) / 0.36, 2) - Math.pow((y - 0.35) / 0.7, 2));
      // Muscular ribs and warts on the mantle, a crest down the back.
      rad += (0.07 * Math.cos(a * 11) + 0.2 * fbm3(Math.sin(a) * 2.2, y * 0.55, Math.cos(a) * 2.2, 3)) * smoothstep(-1.5, 1, y) * Math.min(1, base);
      rad += 0.36 * Math.exp(-Math.pow((Math.PI - da) / 0.2, 2)) * smoothstep(2.4, 4, y) * (0.6 + 0.4 * Math.cos(y * 3.6)) * Math.min(1, base * 0.6);
      const x = -Math.sin(a) * rad * (1 + flat * 0.1), z = Math.cos(a) * rad * (1 - flat * 0.16);
      pos.push(x, y, z);
      skin.push(x, y, z, smoothstep(-0.6, -2.4, y) * 0.9 + smoothstep(0.7, 1, Math.cos(a)) * smoothstep(2.4, 3.4, y) * 0.24);
      if (r < rows) {
        const p = r * seg + j, q = r * seg + ((j + 1) % seg);
        idx.push(p, p + seg, q, q, p + seg, q + seg);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('aSkin', new Float32BufferAttribute(skin, 4));
  g.setAttribute('aJet', new Float32BufferAttribute(new Float32Array(pos.length / 3), 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * The siphon: a funnel of muscle that grows out of the back of the head from under the mantle's edge and ends in a
 * rolled lip. aSkin.w below 0 is the dark inside of it, and aJet runs from 0 at the root to 1 at the lip.
 */
function siphonGeometry(): BufferGeometry {
  const seg = 30, A = [2.2, -1.6], B = [1.1, -2.99];
  // From the root to the lip on the outside, over the lip, and back up the inside: [how far along, radius, aSkin.w].
  const rows: [number, number, number][] = [];
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    const ring = 0.022 * Math.cos(t * 44) * smoothstep(0.35, 0.5, t) * smoothstep(1, 0.88, t);
    rows.push([t, 0.7 + 0.87 * Math.pow(1 - t, 3) + 0.25 * Math.pow(smoothstep(0.62, 1.05, t), 1.4) + ring, 0.14 * t * t]);
  }
  rows.push([1.035, 0.955, 0.3], [1.055, 0.9, 0.34], [1.045, 0.82, 0.2], [1, 0.73, -0.25], [0.92, 0.64, -0.62], [0.78, 0.55, -0.86], [0.6, 0.48, -0.96], [0.56, 0.02, -1]);
  const pos: number[] = [], skin: number[] = [], jet: number[] = [], idx: number[] = [];
  rows.forEach(([t, rad, w], r) => {
    const s = 1 - t;
    const cy = s * s * A[0] + 2 * s * t * B[0] + t * t * LIP[0], cz = s * s * A[1] + 2 * s * t * B[1] + t * t * LIP[1];
    const ty = s * (B[0] - A[0]) + t * (LIP[0] - B[0]), tz = s * (B[1] - A[1]) + t * (LIP[1] - B[1]), l = Math.hypot(ty, tz);
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * TAU;
      const q = rad * (1 + 0.02 * Math.sin(a * 5 + 1) * t), x = Math.cos(a) * q, n = Math.sin(a) * q;
      const y = cy - (tz / l) * n, z = cz + (ty / l) * n;
      pos.push(x, y, z);
      skin.push(x, y, z, w);
      jet.push(Math.min(t, 1));
      if (r < rows.length - 1) {
        const p = r * seg + j, k = r * seg + ((j + 1) % seg);
        idx.push(p, p + seg, k, k, p + seg, k + seg);
      }
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('aSkin', new Float32BufferAttribute(skin, 4));
  g.setAttribute('aJet', new Float32BufferAttribute(jet, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Two broad fins that flow out of the mantle's flanks and meet at its tip like an arrowhead. Each is
 * a closed lens: thick as muscle where it leaves the body, thin and ruffled at the rim.
 * aSkin.w above 1 encodes distance from the hinge.
 */
function finGeometry(): BufferGeometry {
  const U = 64, W = 10, ring = W * 2 + 1;
  const pos: number[] = [], skin: number[] = [], jet: number[] = [], idx: number[] = [];
  for (const s of [-1, 1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= U; i++) {
      const u = i / U;
      const y = lerp(4.3, 11.95, u);
      const bow = Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(u, 0.82))), 0.72);
      const span = 4.3 * bow * (1 + 0.035 * Math.sin(u * 34));
      // At the tip the mantle is thinner than the fins. There the two of them close over it.
      const root = Math.max(0, profile(y) * 0.84 - 0.25 * smoothstep(10.6, 11.6, y));
      const round = Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, u - 0.88) / 0.12, 2)));
      for (let j = 0; j < ring; j++) {
        // Out along the front face, round the rim, back along the rear face.
        const face = j <= W ? 1 : -1;
        const w = j <= W ? j / W : (ring - 1 - j) / W;
        const thick = (0.95 * Math.pow(1 - w, 2.3) + 0.11 * (1 - w)) * (0.3 + 0.7 * bow) * round;
        const ruffle = Math.sin(u * 27 + s) * 0.17 * w * w * w * bow;
        const x = s * (root + w * span);
        const yy = y + w * span * 0.24;
        const z = -0.2 - Math.pow(w, 1.7) * 1.15 * bow + ruffle + face * thick;
        pos.push(x, yy, z);
        skin.push(x * 0.8, yy * 1.35, z, 1 + w + 1e-3);
        jet.push(0);
        if (i < U && j < ring - 1) {
          const p = base + i * ring + j, q = p + ring;
          if (s > 0) idx.push(p, p + 1, q, p + 1, q + 1, q);
          else idx.push(p, q, p + 1, p + 1, q, q + 1);
        }
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('aSkin', new Float32BufferAttribute(skin, 4));
  g.setAttribute('aJet', new Float32BufferAttribute(jet, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
