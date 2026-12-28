/**
 * The medium everything is seen through: haze in the air, absorbing and scattering water below.
 * One GLSL implementation is shared by every material in the game. Built-in three.js materials are
 * routed through it with `inMedium()`, which also offers hooks for each material's own surface code.
 */
import { Color, ShaderChunk, Vector3, Vector4, type IUniform, type Material, type Texture } from 'three';
import { WAVES_GLSL } from '../world/waves';

export const U = {
  uTime: { value: 0 },
  uSeaState: { value: 0.8 },
  uVortex: { value: new Vector4(0, 0, 0, 30) },
  uSunDir: { value: new Vector3(0.4, 0.5, 0.6).normalize() },
  /** Direction towards the sun as seen from under water (refracted at a flat surface). */
  uSunDirW: { value: new Vector3(0.3, 0.9, 0.4).normalize() },
  uSunColor: { value: new Color(1, 0.9, 0.7) },
  uSkyTop: { value: new Color(0x2a5a8a) },
  uFogColor: { value: new Color(0xa8c0cc) },
  uFogSun: { value: new Color(0xffc890) },
  uAirDensity: { value: 0.0016 },
  uWaterDeep: { value: new Color(0x03202e) },
  uWaterShallow: { value: new Color(0x1f8a94) },
  uWaterDensity: { value: 0.0125 },
  uCausticGain: { value: 1 },
  /** 1 when the camera is below the local water surface. */
  uUnder: { value: 0 },
  /** Water surface height at the camera. */
  uCamSurf: { value: 0 },
  uLightning: { value: 0 },
  /** What the lens is meant to see: the Kraken and the water just above it. */
  uSight: { value: new Vector3() },
  /** Where the Kraken's body is, and how it is moving: xyz m/s, w speed. */
  uBody: { value: new Vector3(0, -999, 0) },
  uWash: { value: new Vector4() },
  /** 1 in play, 0 in composed shots, where ships are the subject and must stay whole. */
  uVeil: { value: 1 },
  uPattern: { value: null as Texture | null },
  uRipple: { value: null as Texture | null },
};

export const MEDIUM_PARS = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunDirW;
uniform vec3 uSunColor;
uniform vec3 uSkyTop;
uniform vec3 uFogColor;
uniform vec3 uFogSun;
uniform float uAirDensity;
uniform vec3 uWaterDeep;
uniform vec3 uWaterShallow;
uniform float uWaterDensity;
uniform float uCausticGain;
uniform float uUnder;
uniform float uCamSurf;
uniform float uLightning;
uniform vec3 uSight;
uniform vec3 uBody;
uniform vec4 uWash;
uniform float uVeil;
uniform sampler2D uPattern;
`;

/** How far the water at p has been shouldered out of the way by something enormous going past, metres. */
export const WASH_GLSL = /* glsl */ `
vec3 kWash(vec3 p) {
  vec3 d = p - uBody + uWash.xyz * 0.12;
  float r2 = dot(d, d);
  return (d / sqrt(r2 + 6.0) * 4.2 + uWash.xyz * 0.09) * exp(-r2 / 110.0) * smoothstep(3.0, 26.0, uWash.w);
}
`;

export const MEDIUM_FUNCS = /* glsl */ `
/** Light scattered towards the eye by a long stretch of water. y is height relative to the surface. */
vec3 kScatter(vec3 rd, float y) {
  float d = clamp(-y / 70.0, 0.0, 1.0);
  vec3 c = mix(uWaterShallow, uWaterDeep, pow(d, 0.62));
  float up = rd.y * 0.5 + 0.5;
  c *= mix(0.42, 1.5, up * up);
  float s = max(dot(rd, uSunDirW), 0.0);
  c += uWaterShallow * uSunColor * (0.35 * pow(s, 5.0) + 0.5 * pow(s, 28.0)) * (1.0 - d * 0.8);
  c += uWaterShallow * uLightning * 0.7 * up;
  return c;
}

vec3 kHaze(vec3 rd) {
  float s = pow(max(dot(rd, uSunDir), 0.0), 7.0);
  return mix(uFogColor, uFogSun, s * 0.8) + vec3(0.55, 0.6, 0.75) * uLightning * 0.5;
}

/** Sky radiance without clouds; used for reflections, refraction and distant haze. */
vec3 kSky(vec3 rd) {
  float y = max(rd.y, 0.0);
  float s = max(dot(rd, uSunDir), 0.0);
  vec3 c = mix(uFogColor, uSkyTop, 1.0 - exp(-y * 4.6));
  c = mix(c, uFogSun, pow(s, 7.0) * 0.8 * exp(-y * 2.4));
  c += uSunColor * (pow(s, 90.0) * 0.22 + pow(s, 1400.0) * 5.0);
  c += vec3(0.55, 0.6, 0.75) * uLightning * 0.5;
  return c;
}

/** How squarely p stands between the lens and the Kraken: 1 on the line of sight, 0 beside or beyond it. */
float kLid(vec3 p) {
  vec3 l = uSight - cameraPosition, c = p - cameraPosition;
  float t = dot(c, l) / max(dot(l, l), 0.01);
  float r = distance(c, l * t) / max(t, 0.08);
  return (1.0 - smoothstep(9.0, 18.0, r)) * smoothstep(0.02, 0.08, t) * (1.0 - smoothstep(0.86, 1.0, t)) * uVeil;
}

/** Attenuate and tint a surface colour seen at world position p, whose local sea height is surf. */
vec3 kMedium(vec3 col, vec3 p, float surf) {
  vec3 v = p - cameraPosition;
  float dist = max(length(v), 1e-3);
  vec3 rd = v / dist;
  float cy = cameraPosition.y - uCamSurf;
  float py = p.y - surf;
  float wd;
  vec3 ext = uWaterDensity * vec3(1.7, 1.0, 0.86);
  if (uUnder > 0.5) {
    cy = min(cy, -0.02);
    float f = py <= 0.0 ? 1.0 : clamp(-cy / max(py - cy, 1e-3), 0.0, 1.0);
    wd = dist * f;
    col = mix(kHaze(rd), col, exp(-(dist - wd) * uAirDensity));
    col = mix(kScatter(rd, min(cy + rd.y * 27.0, 0.0)), col, exp(-wd * ext));
  } else {
    cy = max(cy, 0.02);
    float f = py >= 0.0 ? 1.0 : clamp(cy / max(cy - py, 1e-3), 0.0, 1.0);
    float ad = dist * f;
    wd = dist - ad;
    col = mix(kScatter(rd, -2.0 + rd.y * 24.0), col, exp(-wd * ext * 1.5));
    col = mix(kHaze(rd), col, exp(-ad * uAirDensity));
  }
  return col;
}
`;

/** Fragment shaders only: it reads chosen mip levels. */
const CAUSTIC_GLSL = /* glsl */ `
/**
 * Dancing light under the surface, on a face turned n. Waves focus sunlight into a net a few metres down;
 * below that the net spreads and dissolves, so it is read from ever softer copies of the pattern and is
 * gone long before the sea bed. Drawn crisp at any depth it is not light but scribble.
 */
float kCaustic(vec3 p, vec3 n, float depth) {
  vec2 uv = (p.xz + uSunDirW.xz / max(uSunDirW.y, 0.35) * depth) * 0.03;
  float soft = 2.1 + depth * 0.045;
  vec2 warp = texture2D(uPattern, uv * 0.43 + uTime * vec2(0.009, -0.006), 3.0).ba + texture2D(uPattern, uv * 0.9 - uTime * vec2(0.007, 0.012), 3.0).ab;
  float net = texture2D(uPattern, uv + (warp - 1.0) * 0.09, soft).r;
  float fine = texture2D(uPattern, uv * 1.7 - (warp - 1.0) * 0.07 + 0.37, soft + 0.6).r;
  float patches = texture2D(uPattern, uv * 0.21 + uTime * vec2(-0.004, 0.005), 2.0).b;
  float c = (net * net * 3.4 + fine * 0.6) * (0.3 + 1.4 * patches);
  // Light only lands on what faces it: on a steep side the net would be drawn out into streaks.
  float faces = smoothstep(0.12, 0.85, dot(n, uSunDirW));
  return c * faces * exp(-depth * 0.055) * smoothstep(0.0, 2.5, depth) * (1.0 - smoothstep(34.0, 52.0, depth)) * uCausticGain;
}
`;

/**
 * Vertex colours are read at a point the triangle really covers. Read at the middle of the pixel, as is usual, a face seen
 * edge-on and thinner than a pixel would be asked for its colour far outside itself, and answer blacker than black or with a white spark.
 */
const COLOR_VERTEX = ShaderChunk.color_pars_vertex.replace('varying', 'centroid varying');
const COLOR_FRAGMENT = ShaderChunk.color_pars_fragment.replace('varying', 'centroid varying');

const WORLD_VERTEX = /* glsl */ `
  vec4 kwp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    kwp = instanceMatrix * kwp;
  #endif
  kwp = modelMatrix * kwp;
  vKW = vec4(kwp.xyz, kSeaHeight(kwp.xz, distance(kwp.xz, cameraPosition.xz)));
`;

export interface MediumOptions {
  /** Unique per distinct combination of injected code; drives three's program cache. */
  key: string;
  uniforms?: Record<string, IUniform>;
  /** Vertex: declarations, then code after normals / positions are initialised. */
  vPars?: string;
  vNormal?: string;
  vPos?: string;
  vEnd?: string;
  /** Fragment: declarations, then code after the matching three.js chunk. */
  fPars?: string;
  fColor?: string;
  fRough?: string;
  fNormal?: string;
  fEmissive?: string;
  fOut?: string;
  /** Unlit materials have no normal, so skip light absorption and caustics. */
  lit?: boolean;
  /**
   * How much stays of the part that stands between the lens and the Kraken. 0: it dissolves completely, as
   * scenery does. Above 0: it thins to that share, and only in play, since composed shots are about the ships.
   */
  yields?: number;
}

/** Under water light arrives from everywhere, so the deeper a shadow falls the fainter it is. */
const DEEP_LIGHTS = ShaderChunk.lights_fragment_begin.replace(
  'directionalLightShadow.shadowIntensity',
  'directionalLightShadow.shadowIntensity * exp(-max(vKW.w - vKW.y, 0.0) * 0.022)',
);

const yielding = (share: number): string => /* glsl */ `
  {
    vec3 sl = uSight - cameraPosition, sc = vKW.xyz - cameraPosition;
    float st = dot(sc, sl) / max(dot(sl, sl), 0.01), su = clamp(st, 0.0, 1.0);
    float sr = distance(sc, sl * su) / mix(6.0, 15.0, su);
    float keep = max(smoothstep(0.8, 1.0, sr), smoothstep(0.74, 0.92, st));
    ${share > 0 ? `keep = max(keep, max(smoothstep(6.0, 18.0, length(sc)) * ${share.toFixed(2)}, 1.0 - uVeil));` : ''}
    if (keep < 0.01 + 0.98 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
  }`;

export function inMedium<T extends Material>(mat: T, o: MediumOptions): T {
  const lit = o.lit ?? true;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, o.uniforms);
    const after = (src: string, chunk: string, code: string | undefined) =>
      code ? src.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`) : src;
    let v = s.vertexShader;
    v = after(v, 'common', `varying vec4 vKW;\nuniform float uTime;\n${WAVES_GLSL}\n${o.vPars ?? ''}`);
    v = after(v, 'beginnormal_vertex', o.vNormal);
    v = after(v, 'begin_vertex', o.vPos);
    v = after(v, 'project_vertex', WORLD_VERTEX + (o.vEnd ?? ''));
    s.vertexShader = v.replace('#include <color_pars_vertex>', COLOR_VERTEX);
    let f = s.fragmentShader;
    f = after(f, 'common', `varying vec4 vKW;\n${MEDIUM_PARS}\n${MEDIUM_FUNCS}\n${CAUSTIC_GLSL}\n${o.fPars ?? ''}`);
    f = f.replace('#include <lights_fragment_begin>', DEEP_LIGHTS);
    f = f.replace('#include <color_pars_fragment>', COLOR_FRAGMENT);
    f = after(f, 'color_fragment', o.fColor);
    f = after(f, 'roughnessmap_fragment', o.fRough);
    f = after(f, 'normal_fragment_maps', o.fNormal);
    f = after(f, 'emissivemap_fragment', o.fEmissive);
    f = f.replace(
      '#include <fog_fragment>',
      `${o.yields === undefined ? '' : yielding(o.yields)}${o.fOut ?? ''}
  {
    float kd = vKW.w - vKW.y;
    ${lit ? /* glsl */ `if (kd > 0.0) {
      vec3 kn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
      vec3 lit = gl_FragColor.rgb - totalEmissiveRadiance;
      lit *= mix(vec3(1.0), exp(-kd * vec3(0.046, 0.016, 0.010)), 0.92);
      lit += diffuseColor.rgb * uSunColor * kCaustic(vKW.xyz, kn, kd);
      // Water scatters light into every shadow: nothing below is ever pure black.
      lit += diffuseColor.rgb * uWaterShallow * (0.5 + 0.3 * kn.y) * max(exp(-kd * 0.016), 0.55);
      gl_FragColor.rgb = lit + totalEmissiveRadiance;
    }` : ''}
    gl_FragColor.rgb = kMedium(gl_FragColor.rgb, vKW.xyz, vKW.w);
  }`,
    );
    s.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => `medium:${o.key}:${lit ? 1 : 0}:${o.yields ?? ''}`;
  return mat;
}

/** Hash and value noise for object-space surface detail. */
export const NOISE_GLSL = /* glsl */ `
float kHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float kNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(kHash(i), kHash(i + vec3(1,0,0)), f.x), mix(kHash(i + vec3(0,1,0)), kHash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(kHash(i + vec3(0,0,1)), kHash(i + vec3(1,0,1)), f.x), mix(kHash(i + vec3(0,1,1)), kHash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
const mat3 kR = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
/** Octaves are rotated against each other so the lattice never lines up into visible blocks. */
float kFbm(vec3 p) {
  float v = kNoise(p) * 0.5;
  p = kR * p * 2.07 + 3.1; v += kNoise(p) * 0.28;
  p = kR * p * 2.11 + 7.7; v += kNoise(p) * 0.15;
  p = kR * p * 2.03 + 1.9; v += kNoise(p) * 0.07;
  return v;
}
/** Two misaligned lattices blended: smooth speckle without axis bias. */
float kSpeck(vec3 p) {
  return clamp(((kNoise(p) + kNoise(kR * p * 1.17 + 5.2)) * 0.5 - 0.5) * 1.5 + 0.5, 0.0, 1.0);
}
`;
