/**
 * The men. None of this is speech, except that a few of them shout the one word everybody knows.
 *
 * What tells a scream from singing is roughness: the loudness of a real scream flutters thirty to a hundred times a
 * second, faster than any vibrato, and nothing else a throat does sounds like it. So the more frightened the cry, the
 * more of that it has; and the pitch goes up, the jaw drops (which raises the first formant), and the breath runs out.
 */
import { type Buf, bubbles, bump, curve, mix, noise, type RNG, seconds, SR, Svf, thump, voice } from './dsp';

type Points = [number, number][];

/** Mouth shapes: the first four resonances of a man's throat. */
const V = {
  a: [860, 1290, 2580, 3400], ae: [760, 1660, 2500, 3500], o: [540, 900, 2500, 3300], u: [370, 860, 2300, 3250],
  e: [560, 1820, 2560, 3500], i: [330, 2150, 2850, 3550], uh: [630, 1240, 2480, 3400], er: [500, 1320, 1700, 3200], n: [270, 1500, 2350, 3200],
} as const;
type Vowel = keyof typeof V;

interface Bit {
  /** Mouth shape, seconds, pitch and loudness at its middle. */
  v: Vowel;
  d: number;
  p: number;
  g: number;
  /** What it starts with. */
  c?: 'k' | 'h' | 't';
}

interface How {
  /** Speaking pitch in Hz. */
  f: number;
  /** Size of the throat: above 1 is a smaller man. */
  size: number;
  /** 0 a call .. 1 out of his mind. */
  fear: number;
  breath?: number;
}

function say(b: Buf, at: number, bits: Bit[], h: How, r: RNG, g = 1): number {
  const f0: Points = [], env: Points = [[0, 0]], fs: Points[] = [[], [], [], []];
  let t = 0;
  for (const [n, q] of bits.entries()) {
    const stop = q.c === 'k' || q.c === 't' ? 0.055 : q.c === 'h' ? 0.03 : 0;
    if (stop && n) {
      env.push([t - 0.012, 0.05], [t + stop - 0.012, 0.03]);
      t += stop;
    }
    if (q.c === 'k') noise(b, at + t - 0.012, r, { kind: 'bp', f: [V[q.v][1] * 1.25 * h.size, V[q.v][1] * h.size], q: 2.2, a: 0.001, d: 0.012, g: 0.9 * g });
    if (q.c === 't') noise(b, at + t - 0.012, r, { kind: 'bp', f: [4200, 3600], q: 1.2, a: 0.001, d: 0.01, g: 0.7 * g });
    if (q.c === 'h') noise(b, at + t, r, { kind: 'bp', f: [V[q.v][1] * h.size, V[q.v][1] * h.size], q: 1.1, a: 0.012, d: 0.02, g: 0.5 * g });
    const m = t + q.d * 0.5;
    f0.push([t, h.f * q.p * (n ? 1 : 0.8)], [m, h.f * q.p * r.range(0.97, 1.04)]);
    env.push([t + Math.min(0.035, q.d * 0.3), q.g], [m, q.g], [t + q.d * 0.86, q.g * 0.8]);
    V[q.v].forEach((f, k) => {
      const F = f * h.size * (k ? 1 : 1 + 0.12 * h.fear);
      fs[k].push([t + q.d * 0.22, F], [t + q.d * 0.8, F]);
    });
    t += q.d;
  }
  f0.push([t, h.f * bits[bits.length - 1].p * mix(0.72, 0.86, r.next())]);
  env.push([t + 0.05, 0]);
  voice(b, at, t + 0.05, {
    f0, env, jitter: 0.018 + 0.05 * h.fear, sub: 0.12 * h.fear, breath: h.breath ?? 0.16 + 0.2 * h.fear, drive: 1.9 + 1.3 * h.fear,
    rasp: [r.range(48, 88), 0.1 + 0.42 * h.fear],
    formants: [{ f: fs[0], q: 6.5, g: 1 }, { f: fs[1], q: 9, g: 0.8 }, { f: fs[2], q: 11, g: 0.55 }, { f: fs[3], q: 12, g: 0.4 }],
  }, r, g);
  return t + 0.05;
}

const man = (r: RNG, f: number, fear: number): How => ({ f: f * r.range(0.86, 1.16), size: r.range(0.94, 1.08), fear });

/** Thrown: it goes up, and on, and does not stop until he does. */
export function scream(r: RNG, long: number): Buf {
  const d = mix(1.1, 2.3, long), b = seconds(d + 0.2), h = man(r, 330, 0.95), v = r.pick(['a', 'ae', 'a', 'o'] as const);
  const up = r.range(1.25, 1.6);
  say(b, 0, [{ v, d: d * 0.18, p: 1.05, g: 0.9 }, { v, d: d * 0.32, p: up, g: 1 }, { v: 'a', d: d * 0.3, p: up * 0.93, g: 0.95 }, { v: v === 'o' ? 'o' : 'uh', d: d * 0.2, p: up * 0.72, g: 0.6 }], h, r);
  return b;
}

/** Losing his footing, or the rail. */
export function whoa(r: RNG): Buf {
  const d = r.range(0.7, 1.15), b = seconds(d + 0.25), h = man(r, 235, 0.6);
  say(b, 0, [{ v: r.pick(['u', 'o', 'uh'] as const), d: d * 0.28, p: 0.9, g: 0.75, c: r.chance(0.4) ? 'h' : undefined }, { v: r.pick(['a', 'o'] as const), d: d * 0.44, p: r.range(1.3, 1.6), g: 1 }, { v: 'a', d: d * 0.28, p: 0.95, g: 0.6 }], h, r);
  return b;
}

/** Something has him: choked off short, then higher. */
export function seized(r: RNG): Buf {
  const b = seconds(1.25), h = man(r, 300, 0.85), v = r.pick(['a', 'ae', 'uh'] as const);
  const t = say(b, 0, [{ v, d: r.range(0.1, 0.17), p: 1.1, g: 1, c: 'h' }], h, r);
  say(b, t + r.range(0.03, 0.07), [{ v: r.pick(['a', 'ae'] as const), d: r.range(0.16, 0.26), p: r.range(1.35, 1.6), g: 1 }, { v: 'a', d: r.range(0.2, 0.45), p: 1.2, g: 0.75 }], h, r, 0.95);
  return b;
}

/** Orders nobody is listening to, prayers, "help", "over the side". */
export function shouting(r: RNG): Buf {
  const b = seconds(1.55), h = man(r, 225, 0.45), n = r.int(1, 3), bits: Bit[] = [];
  for (let i = 0; i < n; i++) {
    const last = i === n - 1;
    bits.push({ v: r.pick(['a', 'e', 'o', 'uh', 'ae', 'i'] as const), d: last ? r.range(0.26, 0.46) : r.range(0.1, 0.19), p: r.range(0.95, 1.25) * (last ? 1.12 : 1), g: last ? 1 : r.range(0.7, 0.95), c: r.pick(['h', 'k', 't', undefined, undefined] as const) });
  }
  say(b, 0, bits, h, r);
  return b;
}

/** The lookout. The first three say what it is. */
export function alarm(r: RNG, i: number): Buf {
  const b = seconds(1.7), h = man(r, 215, 0.35);
  if (i < 3) say(b, 0, [{ v: 'er', d: 0.05, p: 0.95, g: 0.6, c: 'k' }, { v: 'a', d: 0.24, p: 1.2, g: 1 }, { v: 'uh', d: 0.13, p: 1.42, g: 0.95, c: 'k' }, { v: 'n', d: 0.32, p: 1.25, g: 0.5 }], h, r);
  else say(b, 0, [{ v: 'uh', d: 0.13, p: 0.95, g: 0.8 }, { v: 'o', d: 0.5, p: 1.4, g: 1, c: 'h' }, { v: 'i', d: 0.2, p: 1.2, g: 0.7 }], h, r);
  return b;
}

/** Struck, or landing badly. */
export function hurt(r: RNG): Buf {
  const b = seconds(0.6), h = { ...man(r, 175, 0.55), breath: 0.26 };
  say(b, 0, [{ v: r.pick(['uh', 'o', 'a'] as const), d: r.range(0.09, 0.15), p: r.range(1.1, 1.4), g: 1, c: 'h' }, { v: 'uh', d: r.range(0.08, 0.18), p: 0.8, g: 0.55 }], h, r);
  return b;
}

/** Holding on. */
export function effort(r: RNG): Buf {
  const d = r.range(0.45, 0.8), b = seconds(d + 0.4), h = { ...man(r, 165, 0.8), breath: 0.3 };
  say(b, 0, [{ v: 'n', d: d * 0.4, p: 1, g: 0.8 }, { v: r.pick(['uh', 'er'] as const), d: d * 0.6, p: r.range(1.15, 1.4), g: 1 }], h, r);
  noise(b, d + 0.06, r, { kind: 'bp', f: [1500, 900], q: 1.2, a: 0.05, d: 0.06, g: 0.35 });
  return b;
}

/** Shouting with a mouth full of sea. */
export function drowning(r: RNG): Buf {
  const d = r.range(0.8, 1.4), b = seconds(d + 0.5), dry = seconds(d + 0.5), h = man(r, 260, 0.9), f = new Svf(), w = r.range(9, 15), p = r.range(0, 6);
  say(dry, 0, [{ v: 'a', d: d * 0.4, p: 1.1, g: 1 }, { v: 'o', d: d * 0.3, p: 1.35, g: 0.9 }, { v: 'u', d: d * 0.3, p: 0.8, g: 0.6 }], h, r);
  for (let i = 0; i < dry.length; i++) {
    const t = i / SR, lap = 0.5 + 0.5 * Math.sin(t * w * 6.283 + Math.sin(t * 19 + p) * 1.6);
    b[i] = f.run(dry[i], mix(340, 1700, lap * lap), 1.4).lp * (0.35 + 0.65 * lap) * 1.5;
  }
  bubbles(b, 0.02, d, 34, r, 0.55, 240, 1100);
  for (let t = 0.05; t < d; t += r.range(0.07, 0.16)) thump(b, t, r.range(170, 330), r.range(330, 620), 0.03, 0.022, 0.5, 0.006);
  return b;
}

/** The surface, at last: a breath dragged in, and a cough. */
export function gasping(r: RNG): Buf {
  const b = seconds(1.15), h = { ...man(r, 170, 0.5), breath: 0.8 }, d = r.range(0.26, 0.4), hi = r.range(1500, 1900), f = new Svf(), g = new Svf();
  for (let i = 0; i < d * SR; i++) {
    const u = i / (d * SR), n = r.next() * 2 - 1;
    b[i] += (f.run(n, mix(700, hi, u), 3).bp + g.run(n, mix(1900, 2900, u), 4).bp * 0.6) * bump(Math.min(1, u * 0.86 + 0.06)) * 1.1;
  }
  let t = d + r.range(0.05, 0.12);
  for (let i = r.int(1, 2); i >= 0 && t < 0.8; i--) t += say(b, t, [{ v: r.pick(['uh', 'a'] as const), d: r.range(0.07, 0.12), p: r.range(1, 1.25), g: 1, c: 'k' }], h, r, 0.8) + r.range(0.03, 0.1);
  return b;
}

/** A whole deck of them. */
export function mob(r: RNG): Buf {
  const d = 3.6, b = seconds(d);
  for (let i = 0; i < 15; i++) {
    const v = r.chance(0.3) ? scream(r, r.next() * 0.4) : r.chance(0.35) ? whoa(r) : shouting(r);
    const at = Math.floor(r.range(0, 2.3) * SR), k = r.range(0.35, 1);
    // Further off is duller.
    const f = new Svf(), cut = mix(1300, 5200, k);
    for (let j = 0; j < v.length && at + j < b.length; j++) b[at + j] += f.run(v[j], cut, 0.7).lp * k;
  }
  for (let i = 0; i < b.length; i++) b[i] *= curve(i / SR, [[0, 0.2], [0.25, 1], [2.6, 1], [d, 0]]);
  return b;
}
