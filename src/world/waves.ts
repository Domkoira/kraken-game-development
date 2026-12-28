/**
 * The sea surface as a sum of sharp-crested waves h(x,z,t). Exactly the same function runs on the
 * CPU (buoyancy, splashes, camera) and in GLSL (the rendered ocean), so ships sit on the water you
 * can see. It is a pure height field, which keeps point queries exact and cheap.
 */
import { TAU } from '../core/math';

const G = 9.81;
/** Mean of exp(sin(x) - 1), subtracted so the sea averages to y = 0. */
const MEAN = 0.46575961;
const SHARP = 1.6;

interface Wave {
  dx: number;
  dz: number;
  k: number;
  w: number;
  a: number;
}

const wave = (angle: number, length: number, amp: number): Wave => {
  const k = TAU / length;
  return { dx: Math.sin(angle), dz: Math.cos(angle), k, w: Math.sqrt(G * k), a: amp * SHARP };
};

const WAVES: Wave[] = [
  wave(0.3, 104, 1.05),
  wave(1.22, 63, 0.7),
  wave(-0.78, 39, 0.42),
  wave(2.3, 24, 0.23),
  wave(-2.05, 15, 0.1),
];

/** Mutable sea state shared by CPU queries and the GPU uniforms. */
export const sea = {
  time: 0,
  /** Overall swell multiplier: ~0.6 calm, ~2.2 storm. */
  state: 0.8,
  /** Whirlpool centre and strength while the Abyssal Rupture charges. */
  vortexX: 0,
  vortexZ: 0,
  vortexDepth: 0,
  vortexRadius: 30,
};

export function seaHeight(x: number, z: number): number {
  let h = 0;
  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i];
    const p = w.k * (w.dx * x + w.dz * z) - w.w * sea.time;
    h += w.a * (Math.exp(Math.sin(p) - 1) - MEAN);
  }
  h *= sea.state;
  if (sea.vortexDepth > 0.01) {
    const dx = x - sea.vortexX, dz = z - sea.vortexZ;
    const r2 = (dx * dx + dz * dz) / (sea.vortexRadius * sea.vortexRadius);
    if (r2 < 6) h -= sea.vortexDepth * Math.exp(-r2 * 1.6);
  }
  return h;
}

const f = (n: number): string => {
  const s = n.toPrecision(8);
  return /[.e]/.test(s) ? s : `${s}.0`;
};

/** GLSL twin of seaHeight(), plus an analytic gradient. Short waves fade with distance. */
export const WAVES_GLSL = /* glsl */ `
uniform float uSeaState;
uniform vec4 uVortex; // x, z, depth, radius

float kSeaHeight(vec2 p, float dist) {
  float h = 0.0; float ph;
${WAVES.map((w, i) => {
  const fade = i < 2 ? '1.0' : `(1.0 - smoothstep(${f((TAU / w.k) * 9)}, ${f((TAU / w.k) * 24)}, dist))`;
  return `  ph = ${f(w.k)} * (${f(w.dx)} * p.x + ${f(w.dz)} * p.y) - ${f(w.w)} * uTime;
  h += ${f(w.a)} * ${fade} * (exp(sin(ph) - 1.0) - ${f(MEAN)});`;
}).join('\n')}
  h *= uSeaState;
  if (uVortex.z > 0.01) {
    vec2 d = p - uVortex.xy;
    h -= uVortex.z * exp(-1.6 * dot(d, d) / (uVortex.w * uVortex.w));
  }
  return h;
}

vec2 kSeaGrad(vec2 p, float dist) {
  vec2 g = vec2(0.0); float ph;
${WAVES.map((w, i) => {
  const fade = i < 2 ? '1.0' : `(1.0 - smoothstep(${f((TAU / w.k) * 12)}, ${f((TAU / w.k) * 40)}, dist))`;
  return `  ph = ${f(w.k)} * (${f(w.dx)} * p.x + ${f(w.dz)} * p.y) - ${f(w.w)} * uTime;
  g += ${f(w.a * w.k)} * ${fade} * exp(sin(ph) - 1.0) * cos(ph) * vec2(${f(w.dx)}, ${f(w.dz)});`;
}).join('\n')}
  g *= uSeaState;
  if (uVortex.z > 0.01) {
    vec2 d = p - uVortex.xy;
    float r2 = uVortex.w * uVortex.w;
    g += uVortex.z * exp(-1.6 * dot(d, d) / r2) * 3.2 * d / r2;
  }
  return g;
}
`;
