/** The rendered sea surface: polar grid around the camera, seen from above and from below. */
import {
  BufferGeometry, CustomBlending, DoubleSide, Float32BufferAttribute, Mesh, OneFactor, OneMinusSrcAlphaFactor,
  ShaderMaterial, Vector4,
} from 'three';
import { smoothstep, TAU } from '../core/math';
import { MEDIUM_FUNCS, MEDIUM_PARS, U } from '../render/medium';
import { FOAM_EXTENT, type FoamMap } from './foam';
import { sea, WAVES_GLSL } from './waves';

const RIPPLES = 10;

const DISTURB_GLSL = /* glsl */ `
uniform vec4 uRipples[${RIPPLES}];
uniform vec4 uBulge; // x, z, height, radius
void kDisturb(vec2 p, out float h, out vec2 g) {
  h = 0.0; g = vec2(0.0);
  vec2 bd = p - uBulge.xy; float br2 = uBulge.w * uBulge.w;
  float be = uBulge.z * exp(-dot(bd, bd) / br2);
  h += be; g -= be * 2.0 * bd / br2;
  for (int i = 0; i < ${RIPPLES}; i++) {
    vec4 r = uRipples[i];
    if (r.w <= 0.0) continue;
    float age = uTime - r.z;
    vec2 d = p - r.xy; float dist = max(length(d), 0.01);
    float wdt = 3.4 + r.w * 0.8 + age * 3.6;
    float x = (dist - age * 15.0) / wdt;
    if (abs(x) > 3.0) continue;
    // A ring takes a moment to rise: born at full height it would be a spike of glass.
    float env = r.w * exp(-x * x - age * 0.95) * smoothstep(0.0, 0.3, age);
    float k = 4.6 / wdt;
    float ph = x * 4.6;
    h += env * cos(ph);
    g += env * (-sin(ph) * k - 2.0 * x / wdt * cos(ph)) * d / dist;
  }
}
`;

export class Ocean {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly ripples: Vector4[] = Array.from({ length: RIPPLES }, () => new Vector4(0, 0, -99, 0));
  private next = 0;
  readonly bulge = new Vector4(0, 0, 0, 9);
  /** Strength of the sun's glitter. */
  readonly glint = { value: 1 };

  constructor(foam: FoamMap, density = 1) {
    this.mesh = new Mesh(buildGrid(density), this.material(foam));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }

  setDensity(d: number): void {
    this.mesh.geometry.dispose();
    this.mesh.geometry = buildGrid(d);
  }

  /** Expanding ring of real displacement. `strength` is the initial crest height in metres. */
  ripple(x: number, z: number, strength: number): void {
    this.ripples[this.next].set(x, z, sea.time, strength);
    this.next = (this.next + 1) % RIPPLES;
  }

  /** How far the swell at a point is raised by a passing body or a spreading ring: the twin of kDisturb(). */
  disturbance(x: number, z: number): number {
    const b = this.bulge;
    let h = b.z * Math.exp(-((x - b.x) ** 2 + (z - b.y) ** 2) / (b.w * b.w));
    for (const r of this.ripples) {
      if (r.w <= 0) continue;
      const age = sea.time - r.z, wide = 3.4 + r.w * 0.8 + age * 3.6;
      const q = (Math.hypot(x - r.x, z - r.y) - age * 15) / wide;
      if (age < 0 || Math.abs(q) > 3) continue;
      h += r.w * Math.exp(-q * q - age * 0.95) * smoothstep(0, 0.3, age) * Math.cos(q * 4.6);
    }
    return h;
  }

  update(camX: number, camZ: number): void {
    this.mesh.position.set(camX, 0, camZ);
    for (const r of this.ripples) if (r.w > 0 && sea.time - r.z > 6) r.w = 0;
  }

  reset(): void {
    for (const r of this.ripples) r.set(0, 0, -99, 0);
  }

  private material(foam: FoamMap): ShaderMaterial {
    return new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      uniforms: { ...U, ...foam.uniforms, uRipples: { value: this.ripples }, uBulge: { value: this.bulge }, uGlint: this.glint },
      vertexShader: /* glsl */ `
        uniform float uTime;
        ${WAVES_GLSL}
        ${DISTURB_GLSL}
        varying vec3 vW;
        varying float vH;
        void main() {
          vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
          float dist = distance(p.xz, cameraPosition.xz);
          float h; vec2 g;
          kDisturb(p.xz, h, g);
          vH = kSeaHeight(p.xz, dist);
          p.y = vH + h;
          vW = p;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${MEDIUM_PARS}
        uniform sampler2D uRipple;
        uniform sampler2D uFoamMap;
        uniform float uGlint;
        ${WAVES_GLSL}
        ${DISTURB_GLSL}
        ${MEDIUM_FUNCS}
        varying vec3 vW;
        varying float vH;

        void main() {
          vec3 toCam = cameraPosition - vW;
          float dist = length(toCam);
          vec3 V = toCam / dist;
          bool under = uUnder > 0.5;

          float dh; vec2 dg;
          kDisturb(vW.xz, dh, dg);
          // Water this steep is already breaking, so it whitens rather than mirroring the sky.
          float slope = length(dg), torn = smoothstep(0.65, 1.7, slope);
          dg *= min(1.0, 1.8 / max(slope, 0.001));
          vec2 g = kSeaGrad(vW.xz, dist) + dg;
          vec2 q = vW.xz;
          float near = 1.0 - smoothstep(30.0, 620.0, dist);
          vec2 r1 = texture2D(uRipple, q * 0.021 + uTime * vec2(0.011, 0.016)).rg - 0.5;
          vec2 r2 = texture2D(uRipple, q * vec2(0.057, -0.057) + uTime * vec2(-0.021, 0.013)).rg - 0.5;
          vec2 r3 = texture2D(uRipple, q * 0.147 + uTime * vec2(0.037, -0.029)).rg - 0.5;
          float chop = 0.55 + uSeaState * 0.32;
          vec2 fine = (r1 * 0.62 + r2 * 0.5 * (0.35 + 0.65 * near) + r3 * 0.42 * near) * chop;
          vec3 N = normalize(vec3(-g.x - fine.x, 1.0, -g.y - fine.y));

          // Foam: wind-torn crests plus the persistent map left by everything that happens here.
          vec2 fuv = q / ${(FOAM_EXTENT * 2).toFixed(1)} + 0.5;
          vec2 fm = max(abs(fuv.x - 0.5), abs(fuv.y - 0.5)) < 0.498 ? texture2D(uFoamMap, fuv).rg : vec2(0.0);
          float web = texture2D(uPattern, q * 0.062 + fine * 0.05).g;
          float web2 = texture2D(uPattern, q * 0.19 - uTime * vec2(0.006, 0.004)).g;
          float lace = web * 0.55 + web2 * 0.55;
          float crest = smoothstep(0.62, 1.5, vH / (0.55 + uSeaState * 0.9)) * smoothstep(0.55, 1.35, uSeaState + 0.35);
          float foam = smoothstep(1.02 - fm.r * 0.95, 1.32 - fm.r * 0.62, lace + fm.r * 0.42) * step(0.012, fm.r);
          foam = max(foam, crest * smoothstep(0.5, 0.95, lace) * 0.7 * (0.35 + 0.65 * near));
          foam = max(foam, torn * (0.6 + 0.4 * lace));
          foam = clamp(foam, 0.0, 1.0) * (0.5 + 0.5 * smoothstep(0.35, 0.9, lace));
          // Over a submerged Kraken, foam and glare thin out: the player must never lose sight of it.
          float lid = under ? 0.0 : kLid(vW) * smoothstep(-4.0, 2.0, vW.y - uSight.y);
          foam *= 1.0 - 0.8 * lid;

          vec3 amb = mix(uSkyTop, uFogColor, 0.55);
          vec3 col; float a;

          if (!under) {
            float nv = clamp(dot(N, V), 0.0, 1.0);
            float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
            F = mix(F, min(F, 0.72), smoothstep(100.0, 900.0, dist)) * (1.0 - 0.5 * lid);
            vec3 R = reflect(-V, N);
            R.y = abs(R.y) + 0.015;
            R = normalize(R);
            vec3 sky = kSky(R);
            vec3 H = normalize(V + uSunDir);
            // Close by, every ripple throws its own small hot spark; far off they run together.
            float nh = max(dot(N, H), 0.0);
            float glint = pow(nh, mix(1700.0, 420.0, smoothstep(15.0, 170.0, dist))) * 7.0 + pow(nh, 240.0) * 0.5 + pow(nh, 60.0) * 0.1;
            // Water mirrors a low sun well and a high one hardly at all: sparks, never a white sheet over whoever is below.
            glint *= uGlint * mix(0.34, 1.0, smoothstep(0.03, 0.42, 0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0)));
            // Sunlight bleeding through the thin tops of waves.
            float back = pow(max(dot(-V, normalize(vec3(uSunDir.x, 0.12, uSunDir.z))), 0.0), 3.0);
            float thin = smoothstep(-0.4, 2.6, vH + dh);
            vec3 sss = uWaterShallow * (uSunColor * back * thin * 0.55 + amb * thin * 0.22);
            col = sky * F + uSunColor * glint * (1.0 - 0.7 * lid) + sss;
            a = F;
            vec3 stain = vec3(0.17, 0.006, 0.012);
            float bl = clamp(fm.g, 0.0, 0.85) * (1.0 - 0.6 * lid);
            col = mix(col, stain * (0.4 + amb), bl * 0.8);
            a = mix(a, 1.0, bl * 0.75);
            vec3 fc = (amb * 0.62 + uSunColor * 0.42 * max(dot(N, uSunDir), 0.15));
            fc = mix(fc, fc * vec3(1.0, 0.62, 0.62), clamp(fm.g * 1.4, 0.0, 1.0));
            col = mix(col, fc, foam);
            a = mix(a, 1.0, foam * 0.94);
            // At a distance the path through the water is long enough to hide whatever is behind it.
            float solid = smoothstep(45.0, 190.0, dist);
            col += kScatter(-V, -2.0 - V.y * 24.0) * (1.0 - a) * solid;
            a = mix(a, 1.0, solid);
            float haze = 1.0 - exp(-dist * uAirDensity);
            col = mix(col, kHaze(-V) * a, haze);
          } else {
            vec3 I = -V;
            vec3 Nd = -N;
            float c1 = clamp(dot(V, Nd), 0.0, 1.0);
            float k = 1.0 - 1.33 * 1.33 * (1.0 - c1 * c1);
            float window = smoothstep(-0.06, 0.2, k);
            vec3 T = normalize(1.33 * I + (1.33 * c1 - sqrt(max(k, 0.0))) * Nd);
            T.y = abs(T.y);
            vec3 sky = kSky(T);
            // Lift the window so hulls read as silhouettes even under a storm sky.
            sky = sky * 0.95 + uWaterShallow * 0.35;
            vec3 R = reflect(I, Nd);
            vec3 deep = kScatter(R, -9.0) * 1.05 + uWaterShallow * 0.1;
            col = mix(deep, sky, window * (1.0 - 0.9 * pow(1.0 - c1, 5.0)));
            col += uSunColor * pow(max(dot(T, uSunDir), 0.0), 220.0) * 1.8 * window;
            col *= 1.0 - foam * 0.35;
            col = mix(col, vec3(0.09, 0.004, 0.008), clamp(fm.g, 0.0, 0.7));
            a = mix(1.0, 0.72, window * (1.0 - foam));
            float wd = dist;
            vec3 ext = uWaterDensity * vec3(1.7, 1.0, 0.86);
            col = mix(kScatter(I, min(cameraPosition.y - uCamSurf + I.y * 27.0, 0.0)), col, exp(-wd * ext * 0.92));
            col *= a;
          }
          gl_FragColor = vec4(col, a);
        }`,
    });
  }
}

function buildGrid(density: number): BufferGeometry {
  const seg = Math.round(208 * density);
  const radii = [0];
  let r = 0, step = 1.15 / density;
  while (r < 2600) {
    r += step;
    radii.push(r);
    if (r > 46) step *= 1 + 0.054 / density;
  }
  const pos: number[] = [0, 0, 0];
  const idx: number[] = [];
  for (let i = 1; i < radii.length; i++) {
    for (let j = 0; j < seg; j++) {
      const a = ((j + (i % 2) * 0.5) / seg) * TAU;
      pos.push(Math.cos(a) * radii[i], 0, Math.sin(a) * radii[i]);
    }
  }
  const at = (i: number, j: number) => (i === 0 ? 0 : 1 + (i - 1) * seg + (j % seg));
  for (let j = 0; j < seg; j++) idx.push(0, at(1, j + 1), at(1, j));
  for (let i = 1; i < radii.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j), d = at(i + 1, j + 1);
      if (i % 2) idx.push(a, d, c, a, b, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}
