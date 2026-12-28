/**
 * The Kraken's visible body: mantle, fins, eyes, beak, eight skinned arms, suckers and the webbing
 * between them. Its skin is also a status display. Like real cephalopods it changes with state:
 * camouflage when hidden, pallor when hurt, light when the Rupture is ready.
 */
import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage,
  Float32BufferAttribute, FrontSide, Group, InstancedMesh, LatheGeometry, Mesh, MeshStandardMaterial,
  type Quaternion, SphereGeometry, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm3 } from '../core/noise';
import { clamp, DEG, lerp, smoothstep, TAU } from '../core/math';
import { inMedium, NOISE_GLSL } from '../render/medium';
import { NODES, type Tentacle } from './tentacle';

const SUB = 2;
const RINGS = (NODES - 1) * SUB + 1;
const SEGS = 10;
const SUCKERS = 17;
const WEB_K = 6;
const WEB_M = 5;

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

export class KrakenModel {
  readonly root = new Group();
  /** Follows the body's position and orientation. */
  readonly body = new Group();
  readonly skin = {
    uCamo: { value: 0 },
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
  };
  readonly eyeMat: MeshStandardMaterial;
  private readonly jaws: Mesh[];
  private readonly throat: Mesh;
  /** How wide it gapes, how hot it is inside. */
  private readonly mawU = { uMaw: { value: new Vector2() } };
  private readonly eyeU = { uEye: { value: 1 }, uLook: { value: new Vector3() }, uRage: { value: 0 } };
  private readonly armGeo = new BufferGeometry();
  private readonly suckers: InstancedMesh;
  private readonly webGeo = new BufferGeometry();
  private readonly flashAttr: BufferAttribute;

  constructor(private readonly arms: readonly Tentacle[]) {
    const skin = this.skinMaterial(false);
    const thin = this.skinMaterial(true);
    const mantle = new Mesh(mantleGeometry(), skin);
    const fins = new Mesh(finGeometry(), thin);
    const siphon = new CylinderGeometry(0.62, 0.95, 2.1, 12, 3, true);
    siphon.rotateX(-2.35);
    siphon.translate(0, 1.1, -3.1);
    skinAttrs(siphon, 0.25);
    const siphonMesh = new Mesh(siphon, thin);
    for (const m of [mantle, fins, siphonMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    this.body.add(mantle, fins, siphonMesh);

    this.eyeMat = inMedium(new MeshStandardMaterial({ roughness: 0.12, metalness: 0 }), {
      key: 'eye',
      uniforms: this.eyeU,
      vPars: `varying vec3 vEye;`,
      vPos: `vEye = position;`,
      fPars: `varying vec3 vEye; uniform float uEye, uRage; uniform vec3 uLook;`,
      fColor: /* glsl */ `
        vec3 en = normalize(vEye);
        vec2 ep = en.xy - uLook.xy;
        float er = length(ep);
        float ea = atan(ep.y, ep.x);
        float fib = 0.66 + 0.34 * sin(ea * 41.0 + sin(ea * 9.0) * 2.0);
        // Horizontal, slightly W-shaped pupil: unmistakably cephalopod.
        float pup = smoothstep(0.05, -0.05, max(abs(ep.y + 0.045 * cos(ep.x * 13.0)) - 0.17, abs(ep.x) - 0.56));
        float iris = smoothstep(0.9, 0.8, er) * step(0.0, en.z);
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
      const ball = new Mesh(eyeGeo, this.eyeMat);
      ball.scale.setScalar(1.22);
      // A heavy, slanted upper lid gives the face its scowl.
      const lid = new SphereGeometry(1.36, 24, 12, 0, TAU, 0, Math.PI * 0.4);
      lid.rotateX(0.06);
      lid.rotateZ(-s * 0.46);
      skinAttrs(lid, 0.05);
      const lower = new SphereGeometry(1.34, 24, 8, 0, TAU, Math.PI * 0.76, Math.PI * 0.24);
      skinAttrs(lower, 0.4);
      g.add(ball, new Mesh(lid, thin), new Mesh(lower, thin));
      this.body.add(g);
    }
    // Beak: two hinged halves over a throat that lights up when there is iron in it.
    const horn = inMedium(new MeshStandardMaterial({ color: 0x171013, roughness: 0.3 }), { key: 'plain' });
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
      fEmissive: `totalEmissiveRadiance += diffuseColor.rgb * uMaw.x * 0.16 * (1.0 - vDeep);
        totalEmissiveRadiance += vec3(1.0, 0.25, 0.035) * uMaw.y * (0.12 + 3.2 * vDeep * vDeep);`,
    }));
    this.throat.position.set(0, -2.75, 0);
    this.body.add(...this.jaws, this.throat);

    // Arms: one dynamic mesh for all eight.
    const vpr = SEGS, nv = arms.length * RINGS * vpr;
    this.armGeo.setAttribute('position', dyn(new Float32Array(nv * 3), 3));
    this.armGeo.setAttribute('normal', dyn(new Float32Array(nv * 3), 3));
    const skinA = new Float32Array(nv * 4);
    this.flashAttr = dyn(new Float32Array(nv), 1);
    this.armGeo.setAttribute('aFlash', this.flashAttr);
    const idx: number[] = [];
    for (let a = 0; a < arms.length; a++) {
      const L = arms[a].length;
      for (let r = 0; r < RINGS; r++) {
        const s = r / (RINGS - 1);
        for (let j = 0; j < vpr; j++) {
          const th = (j / vpr) * TAU;
          const k = (a * RINGS * vpr + r * vpr + j) * 4;
          const rad = lerp(0.95, 0.35, s);
          skinA[k] = Math.sin(th) * rad + a * 11.3;
          skinA[k + 1] = -s * L * 0.62;
          skinA[k + 2] = Math.cos(th) * rad;
          // j = 0 faces the suckers.
          skinA[k + 3] = smoothstep(0.15, 0.95, Math.cos(th)) + 0.0001;
          if (r < RINGS - 1) {
            const p = a * RINGS * vpr + r * vpr;
            const q = p + ((j + 1) % vpr);
            idx.push(p + j, q, p + j + vpr, q, q + vpr, p + j + vpr);
          }
        }
      }
    }
    this.armGeo.setAttribute('aSkin', new BufferAttribute(skinA, 4));
    this.armGeo.setIndex(idx);
    const armMesh = new Mesh(this.armGeo, this.skinMaterial(false, true));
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
        key: 'sucker', uniforms: this.skin, fPars: `uniform float uCamo, uPale, uGlow, uCharge;`,
        fColor: `diffuseColor.rgb *= mix(1.0, 0.55, uCamo);`,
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
    const web = new Mesh(this.webGeo, thin);
    web.frustumCulled = false;
    web.receiveShadow = true;

    this.root.add(this.body, armMesh, this.suckers, web);
  }

  private skinMaterial(thin: boolean, arm = false): MeshStandardMaterial {
    return inMedium(new MeshStandardMaterial({ roughness: 0.42, metalness: 0, side: thin ? DoubleSide : FrontSide }), {
      key: `skin${thin ? 'T' : ''}${arm ? 'A' : ''}`,
      uniforms: this.skin,
      vPars: `attribute vec4 aSkin; varying vec4 vSkin; uniform vec3 uBend; uniform float uFlap, uBreath, uHeat, uGulp; ${arm ? 'attribute float aFlash; varying float vFlash;' : ''}`,
      vPos: arm
        ? `vSkin = aSkin; vFlash = aFlash;`
        : /* glsl */ `
          vSkin = aSkin;
          {
            float up = max(transformed.y - 1.6, 0.0) / 10.0;
            float br = 1.0 + uBreath * 0.07 * smoothstep(0.05, 0.4, up) * (1.0 - smoothstep(0.55, 1.0, up));
            ${thin ? 'float fw = max(aSkin.w - 1.0, 0.0); transformed.z += sin(uTime * 3.4 - position.y * 0.75) * fw * fw * (0.35 + uFlap * 1.1);' : 'transformed.xz *= br * (1.0 + 0.2 * uHeat * exp(-pow((position.y - uGulp) * 0.5, 2.0)));'}
            transformed += uBend * up * up;
          }`,
      fPars: /* glsl */ `
        varying vec4 vSkin; ${arm ? 'varying float vFlash;' : ''}
        uniform float uCamo, uPale, uGlow, uCharge, uHit, uGuard, uHeat, uGulp, uGape;
        ${NOISE_GLSL}`,
      fColor: /* glsl */ `
        ${arm || thin ? '' : 'if (uGape > 0.02 && vSkin.y < -2.2 && length(vSkin.xz) < 0.35 + uGape * 1.3) discard;'}
        float vent = clamp(vSkin.w > 1.0 ? 0.12 : vSkin.w, 0.0, 1.0);
        float n1 = kFbm(vSkin.xyz * 0.52);
        float n2 = kSpeck(vSkin.xyz * 1.9 + n1 * 1.6);
        float n3 = kSpeck(vSkin.xyz * 5.2);
        vec3 back = mix(vec3(0.35, 0.026, 0.062), vec3(0.105, 0.013, 0.088), smoothstep(0.36, 0.62, n1));
        back = mix(back, vec3(0.56, 0.075, 0.055), smoothstep(0.56, 0.86, n2) * 0.55);
        vec3 belly = mix(vec3(0.60, 0.24, 0.20), vec3(0.42, 0.10, 0.13), n2 * 0.7);
        vec3 skinCol = mix(back, belly, vent * 0.85);
        skinCol *= 0.74 + 0.5 * n3;
        // Chromatophores: hidden = ink blue, hurt = blotched pallor, guarding = dark hide.
        skinCol = mix(skinCol, vec3(0.012, 0.05, 0.075) * (0.6 + n2), uCamo * 0.72);
        skinCol = mix(skinCol, vec3(0.50, 0.36, 0.34) * (0.6 + 0.5 * n2), uPale * smoothstep(0.35, 0.62, n1 + uPale * 0.22) * 0.75);
        skinCol = mix(skinCol, vec3(0.05, 0.016, 0.03) * (0.5 + n2), uGuard * 0.55 * (1.0 - vent));
        diffuseColor.rgb = skinCol;`,
      fRough: `roughnessFactor = mix(0.34, 0.62, n2) - uGuard * 0.12;`,
      fNormal: /* glsl */ `
        {
          float bh = n2 * 0.17 + n1 * 0.22;
          vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
          float dhx = dFdx(bh), dhy = dFdy(bh);
          vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
          normal = normalize(abs(det) * normal - grad * 0.85);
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
          float spot = (smoothstep(0.17, 0.06, gd) + smoothstep(0.42, 0.0, gd) * 0.16) * on * (1.0 - vent);
          float run = 0.55 + 0.45 * sin(vSkin.y * 1.5 + uTime * (1.5 + uCharge * 15.0));
          totalEmissiveRadiance += lum * spot * (0.07 + uGlow * 1.15 + uCharge * 4.2 * run) * (1.0 - uCamo * 0.35);
          totalEmissiveRadiance += lum * uCharge * uCharge * (0.10 + rim * 0.9);
          totalEmissiveRadiance += (uWaterShallow * 0.30 + 0.02) * rim * (1.0 - uCamo * 0.6);
          // Red dies first in deep water; a faint inner light keeps the hide crimson and its form readable.
          float sunk = smoothstep(0.0, 22.0, vKW.w - vKW.y);
          float top = (vec4(normal, 0.0) * viewMatrix).y * 0.5 + 0.5;
          totalEmissiveRadiance += skinCol * (0.06 + sunk * (0.22 + 0.5 * top)) * (1.0 - uCamo * 0.35);
          totalEmissiveRadiance += uWaterShallow * sunk * top * top * (0.035 + rim * 0.3) * (1.0 - uCamo * 0.5);
          totalEmissiveRadiance += vec3(1.0, 0.42, 0.32) * uHit * (0.22 + rim * 0.75);
          ${arm ? '' : /* glsl */ `
          // Iron in the belly, seen through the hide: brightest where the skin is thin between the blotches.
          vec3 mq = vSkin.xyz - vec3(0.0, uGulp, 0.0);
          float vein = smoothstep(0.36, 0.72, n1 + (n3 - 0.5) * 0.12);
          totalEmissiveRadiance += vec3(1.0, 0.24, 0.025) * uHeat * exp(-dot(mq, mq) * 0.058) * (0.5 + 3.7 * vein * vein) * (0.84 + 0.16 * sin(uTime * 7.0 + mq.y));`}
          ${arm ? 'totalEmissiveRadiance += mix(vec3(1.0, 0.86, 0.7), lum, uGuard) * min(vFlash, 1.0) * (0.05 + rim * 0.75);' : ''}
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

  setEyes(open: number, rage: number, lookX: number, lookY: number): void {
    this.eyeU.uEye.value = open;
    this.eyeU.uRage.value = rage;
    this.eyeU.uLook.value.set(lookX, lookY, 0);
  }

  private static readonly tan = new Vector3();
  private static readonly nrm = new Vector3();
  private static readonly bin = new Vector3();
  private static readonly v = new Vector3();
  private static readonly w = new Vector3();

  /** Rebuild arm, sucker and web geometry from the simulated nodes. */
  update(pos: Vector3, quat: Quaternion): void {
    this.body.position.copy(pos);
    this.body.quaternion.copy(quat);
    const P = this.armGeo.getAttribute('position').array as Float32Array;
    const M = this.armGeo.getAttribute('normal').array as Float32Array;
    const Fl = this.flashAttr.array as Float32Array;
    const im = this.suckers.instanceMatrix.array as Float32Array;
    const { tan, nrm, bin, v, w } = KrakenModel;
    let sk = 0;
    for (let a = 0; a < this.arms.length; a++) {
      const t = this.arms[a];
      const p = t.p;
      // Suckers face the body's underside, i.e. inward and down at the root.
      nrm.set(Math.sin(t.angle), -0.55, -Math.cos(t.angle)).applyQuaternion(quat).normalize();
      const sEvery = (RINGS - 5) / SUCKERS;
      let nextS = 3.2;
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
        const rad = lerp(t.radius[i], t.radius[i + 1], h);
        const end = r === RINGS - 1 ? 0.25 : 1;
        for (let j = 0; j < SEGS; j++) {
          const th = (j / SEGS) * TAU;
          const ct = Math.cos(th), st = Math.sin(th);
          const flat = ct > 0.4 ? 0.86 : 1;
          const nx = nrm.x * ct + bin.x * st, ny = nrm.y * ct + bin.y * st, nz = nrm.z * ct + bin.z * st;
          const k = (a * RINGS * SEGS + r * SEGS + j) * 3;
          P[k] = x + nx * rad * flat * end;
          P[k + 1] = y + ny * rad * flat * end;
          P[k + 2] = z + nz * rad * flat * end;
          M[k] = nx; M[k + 1] = ny; M[k + 2] = nz;
          Fl[a * RINGS * SEGS + r * SEGS + j] = t.flash;
        }
        if (r >= nextS && sk < this.suckers.count) {
          nextS += sEvery;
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
    this.suckers.count = sk;
    this.suckers.instanceMatrix.needsUpdate = true;
    this.armGeo.getAttribute('position').needsUpdate = true;
    this.armGeo.getAttribute('normal').needsUpdate = true;
    this.flashAttr.needsUpdate = true;
    this.updateWeb(pos);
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
          const i = Math.min(Math.floor(f), NODES - 2), h = f - i;
          const o = (a * WEB_K * WEB_M + k * WEB_M + m) * 3;
          for (let c = 0; c < 3; c++) {
            const pa = A[i * 3 + c] * (1 - h) + A[i * 3 + 3 + c] * h;
            const pb = B[i * 3 + c] * (1 - h) + B[i * 3 + 3 + c] * h;
            const q = pa * (1 - u) + pb * u;
            const mid = c === 0 ? pos.x : c === 1 ? pos.y : pos.z;
            P[o + c] = q + (mid - q) * arch * 0.12;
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
    const base = profile(y);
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
  const U = 26, W = 7, ring = W * 2 + 1;
  const pos: number[] = [], skin: number[] = [], idx: number[] = [];
  for (const s of [-1, 1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= U; i++) {
      const u = i / U;
      const y = lerp(4.3, 11.95, u);
      const bow = Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(u, 0.82))), 0.72);
      const span = 4.3 * bow * (1 + 0.035 * Math.sin(u * 34));
      const root = profile(y) * 0.84;
      for (let j = 0; j < ring; j++) {
        // Out along the front face, round the rim, back along the rear face.
        const face = j <= W ? 1 : -1;
        const w = j <= W ? j / W : (ring - 1 - j) / W;
        const thick = (0.95 * Math.pow(1 - w, 2.3) + 0.11 * (1 - w)) * (0.3 + 0.7 * bow);
        const ruffle = Math.sin(u * 27 + s) * 0.17 * w * w * w * bow;
        const x = s * (root + w * span);
        const yy = y + w * span * 0.24;
        const z = -0.2 - Math.pow(w, 1.7) * 1.15 * bow + ruffle + face * thick;
        pos.push(x, yy, z);
        skin.push(x * 0.8, yy * 1.35, z, 1 + w + 1e-3);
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
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
