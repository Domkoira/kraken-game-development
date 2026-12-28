/** Offline synthesis toolkit. Everything heard in the game is computed here from noise and sines. */
import { RNG } from '../core/math';

/** Synthesis rate. Playback resamples; 32 kHz keeps the splash and saves a third of the work. */
export const SR = 32000;
const TAU = Math.PI * 2;

export type Buf = Float32Array;
export const seconds = (s: number): Buf => new Float32Array(Math.ceil(s * SR));

/** Zero-delay state variable filter; safe to sweep. Its coefficients follow the sweep four thousand times a second. */
export class Svf {
  private a = 0;
  private b = 0;
  private n = 0;
  private k = 0;
  private a1 = 0;
  private a2 = 0;
  private g = 0;
  lp = 0;
  bp = 0;
  hp = 0;
  run(x: number, f: number, q: number): this {
    if (--this.n < 0) {
      this.n = 7;
      this.g = Math.tan(Math.PI * Math.min(Math.max(f, 8) / SR, 0.46));
      this.k = 1 / q;
      this.a1 = 1 / (1 + this.g * (this.g + this.k));
      this.a2 = this.g * this.a1;
    }
    const { g, k, a1, a2 } = this;
    const v3 = x - this.b;
    const v1 = a1 * this.a + a2 * v3;
    const v2 = this.b + a2 * this.a + g * a2 * v3;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - k * v1 - v2;
    return this;
  }
}

/** Linear attack, exponential decay. */
export const ad = (t: number, a: number, d: number): number => (t < 0 ? 0 : t < a ? t / a : Math.exp(-(t - a) / d));
/** Smooth bump over [0, 1]. */
export const bump = (u: number): number => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2);
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
/** Exponential interpolation, right for frequencies. */
export const glide = (a: number, b: number, k: number): number => a * Math.pow(b / a, k < 0 ? 0 : k > 1 ? 1 : k);
export const sat = (x: number): number => Math.tanh(x);

/** Piecewise-linear curve through [time, value] points. */
export function curve(t: number, p: readonly (readonly [number, number])[]): number {
  if (t <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    if (t < p[i][0]) {
      const u = (t - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
      return mix(p[i - 1][1], p[i][1], u * u * (3 - 2 * u));
    }
  }
  return p[p.length - 1][1];
}

export interface NoiseSpec {
  kind: 'lp' | 'bp' | 'hp';
  /** Cutoff at the start and end of the sweep. */
  f: readonly [number, number];
  /** Sweep time constant. */
  s?: number;
  q?: number;
  a: number;
  d: number;
  g: number;
}

/** Add a burst of filtered noise. */
export function noise(out: Buf, at: number, r: RNG, n: NoiseSpec): void {
  const f = new Svf(), i0 = Math.floor(at * SR);
  const len = Math.min(out.length - i0, Math.ceil((n.a + n.d * 7) * SR));
  const s = n.s ?? n.d;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    f.run(r.next() * 2 - 1, n.f[1] + (n.f[0] - n.f[1]) * Math.exp(-t / s), n.q ?? 0.8);
    out[i0 + i] += f[n.kind] * ad(t, n.a, n.d) * n.g;
  }
}

/** Add a sine whose pitch falls (or rises) exponentially from f0 to f1. */
export function thump(out: Buf, at: number, f0: number, f1: number, s: number, d: number, g: number, a = 0.002): void {
  const i0 = Math.floor(at * SR), len = Math.min(out.length - i0, Math.ceil((a + d * 7) * SR));
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    ph += (TAU * (f1 + (f0 - f1) * Math.exp(-t / s))) / SR;
    out[i0 + i] += Math.sin(ph) * ad(t, a, d) * g;
  }
}

/** Add struck modes: [frequency, decay, gain]. */
export function modes(out: Buf, at: number, list: readonly (readonly [number, number, number])[], g = 1): void {
  const i0 = Math.floor(at * SR);
  for (const [f, d, k] of list) {
    const len = Math.min(out.length - i0, Math.ceil(d * 7 * SR));
    const w = (TAU * f) / SR, c = 2 * Math.cos(w), e = Math.exp(-1 / (d * SR));
    let y1 = -Math.sin(w), y2 = -Math.sin(2 * w), env = k * g;
    for (let i = 0; i < len; i++) {
      const y = c * y1 - y2;
      y2 = y1;
      y1 = y;
      out[i0 + i] += y * env;
      env *= e;
    }
  }
}

/** Bubbles: each a small sine that rises as it shrinks. */
export function bubbles(out: Buf, at: number, dur: number, n: number, r: RNG, g: number, lo = 220, hi = 1100): void {
  for (let i = 0; i < n; i++) {
    const t = at + dur * Math.pow(r.next(), 1.4);
    const f = glide(lo, hi, r.next()), d = r.range(0.012, 0.05);
    thump(out, t, f, f * r.range(1.3, 2.1), d * 2.5, d, g * r.range(0.3, 1) * Math.sqrt(300 / f), 0.003);
  }
}

/** Plucked string (Karplus-Strong). */
export function string(out: Buf, at: number, f: number, decay: number, bright: number, g: number, r: RNG, bend = 0): void {
  const i0 = Math.floor(at * SR), n = Math.max(4, Math.round(SR / f));
  const line = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) line[i] = lp += (r.next() * 2 - 1 - lp) * bright;
  const loss = Math.pow(0.001, 1 / (decay * f));
  let p = 0, prev = 0;
  const len = Math.min(out.length - i0, Math.ceil(decay * 1.3 * SR));
  for (let i = 0; i < len; i++) {
    const x = line[Math.floor(p)];
    const y = (x * 0.5 + prev * 0.5) * loss;
    prev = x;
    line[Math.floor(p)] = y;
    p += 1 + bend * (i / len);
    if (p >= n) p -= n;
    out[i0 + i] += x * g * Math.min(1, i / 24);
  }
}

export interface VoiceSpec {
  /** Pitch over time in seconds. */
  f0: readonly (readonly [number, number])[];
  /** Formants: centre over time, bandwidth Q, gain. */
  formants: readonly { f: readonly (readonly [number, number])[]; q: number; g: number }[];
  env: readonly (readonly [number, number])[];
  /** Cycle-to-cycle irregularity. */
  jitter: number;
  /** Strength of the half-pitch subharmonic, the ingredient of size. */
  sub: number;
  /** Breath, gated by the glottal pulse. */
  breath: number;
  /** Rattle rate in Hz and depth. */
  rasp?: readonly [number, number];
  drive: number;
}

/** A throat: irregular pulses and breath through moving formants. */
export function voice(out: Buf, at: number, dur: number, v: VoiceSpec, r: RNG, g: number): void {
  const i0 = Math.floor(at * SR), len = Math.min(out.length - i0, Math.ceil(dur * SR));
  const fs = v.formants.map(() => new Svf());
  const tone = new Svf();
  let ph = 0, jit = 0, odd = 0, amp = 1, rasp = 0;
  // Formants move slowly; updating them every 16 samples is inaudible and much cheaper.
  const F = v.formants.map((o) => curve(0, o.f));
  let f0 = curve(0, v.f0), e = curve(0, v.env);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    if ((i & 15) === 0) {
      for (let k = 0; k < F.length; k++) F[k] = curve(t, v.formants[k].f);
      f0 = curve(t, v.f0);
      e = curve(t, v.env);
    }
    ph += (f0 * (1 + jit)) / SR;
    if (ph >= 1) {
      ph -= 1;
      jit = (r.next() * 2 - 1) * v.jitter;
      odd ^= 1;
      amp = 1 - v.jitter * r.next() - (odd ? v.sub : 0);
    }
    // Glottal pulse: slow opening, abrupt closing.
    const src = (ph < 0.72 ? ph / 0.72 : 1 - (ph - 0.72) / 0.28) * 2 - 1;
    const br = (r.next() * 2 - 1) * v.breath * (0.35 + ph);
    let x = src * amp + br;
    if (v.rasp) {
      rasp += v.rasp[0] / SR;
      x *= 1 - v.rasp[1] * (0.5 + 0.5 * Math.sin(TAU * rasp + Math.sin(TAU * rasp * 0.37) * 2));
    }
    let y = tone.run(x, 180, 0.7).lp * 0.35;
    for (let k = 0; k < F.length; k++) y += fs[k].run(x, F[k], v.formants[k].q).bp * v.formants[k].g;
    out[i0 + i] += sat(y * v.drive) * e * g;
  }
}

/**
 * Match sounds by how loud they seem rather than by peak. Bass is discounted the way ears and
 * small speakers discount it; whatever then exceeds full scale is folded over by a soft clipper,
 * whose overtones are what make a 50 Hz boom audible on a laptop.
 */
export function normalize(b: Buf, target = 0.24, drive = 4.2): Buf {
  const rumble = new Svf(), ear = new Svf(), n = Math.min(b.length, Math.floor(0.22 * SR));
  const w = new Float32Array(b.length);
  let sum = 0, best = 1e-9, peak = 1e-6;
  for (let i = 0; i < b.length; i++) {
    b[i] = rumble.run(b[i], 32, 0.7).hp;
    ear.run(b[i], 170, 0.6);
    w[i] = (ear.hp + ear.lp * 0.12) ** 2;
    sum += w[i] - (i >= n ? w[i - n] : 0);
    if (sum > best) best = sum;
    peak = Math.max(peak, Math.abs(b[i]));
  }
  const k = Math.min(target / Math.sqrt(best / n), drive / peak);
  const tail = Math.min(b.length >> 2, Math.floor(0.03 * SR));
  for (let i = 0; i < b.length; i++) {
    const x = b[i] * k, m = Math.abs(x);
    // Linear to 0.6, then an asymptote at 1.
    b[i] = m < 0.6 ? x : Math.sign(x) * (0.6 + 0.4 * Math.tanh((m - 0.6) / 0.4));
    const left = b.length - 1 - i;
    if (left < tail) b[i] *= left / tail;
  }
  for (let i = 0; i < 24 && i < b.length; i++) b[i] *= i / 24;
  return b;
}

/** Blend the extra tail into the head so the buffer repeats without a seam. */
export function loopable(b: Buf, fade: number): Buf {
  const n = Math.floor(fade * SR), len = b.length - n;
  const out = b.slice(0, len);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    out[i] = b[i] * Math.sqrt(u) + b[len + i] * Math.sqrt(1 - u);
  }
  return out;
}

/** Brown-ish noise source. */
export class Rumble {
  private y = 0;
  constructor(private readonly r: RNG) {}
  next(): number {
    this.y += (this.r.next() * 2 - 1) * 0.12;
    this.y *= 0.985;
    return this.y;
  }
}

export { RNG };
