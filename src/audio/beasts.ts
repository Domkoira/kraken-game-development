/** Flesh, weight and water: the Kraken's own body, and what it does to the other one. */
import { type Buf, bubbles, bump, mix, modes, noise, type RNG, Rumble, sat, seconds, SR, Svf, thump, voice, type VoiceSpec } from './dsp';
import { crackle, direct, failure, hull, rip } from './timber';

/** One pull of eight arms: a hundred tonnes of water shoved astern. */
export function surge(r: RNG): Buf {
  const d = r.range(1.1, 1.5), b = seconds(d), low = new Svf(), mid = new Svf(), n = new Rumble(r), at = r.range(0.26, 0.38);
  for (let i = 0; i < b.length; i++) {
    const u = i / b.length, e = u < at ? (u / at) ** 1.6 : Math.exp(-(u - at) * 4.2), w = r.next() * 2 - 1;
    b[i] = low.run(n.next(), mix(46, 150, e), 1.1).lp * e * 3.4 + mid.run(w, mix(150, 540, e), 0.9).bp * e * e * 0.55;
  }
  thump(b, at * d * 0.6, 34, 58, 0.12, 0.2, 0.8, 0.12);
  bubbles(b, at * d, 0.6, 14, r, 0.16, 90, 420);
  return b;
}

/** Sheer size, moving. Felt more than heard. */
export function loom(r: RNG): Buf {
  const b = seconds(1.8), f = new Svf(), n = new Rumble(r);
  thump(b, 0, r.range(66, 80), 27, 0.16, 0.42, 2, 0.02);
  thump(b, 0.03, 132, 52, 0.12, 0.22, 0.6, 0.02);
  for (let i = 0; i < b.length; i++) {
    const t = i / SR;
    b[i] = sat(b[i] + f.run(n.next(), 90, 1).lp * 2 * Math.min(1, t / 0.05) * Math.exp(-t * 2.6));
  }
  return b;
}

/** Drawing back with a weight in it: water spiralling in, and the effort. */
export function windup(r: RNG, throat: VoiceSpec): Buf {
  const d = 0.75, b = seconds(d + 0.15), f = new Svf(), l = new Svf(), n = new Rumble(r);
  for (let i = 0; i < d * SR; i++) {
    const u = i / (d * SR), e = u ** 1.8 * (1 - u ** 9);
    b[i] = f.run(r.next() * 2 - 1, mix(130, 620, u * u), 1.6).bp * e * 1.1 + l.run(n.next(), mix(60, 130, u), 1).lp * e * 2.6;
  }
  voice(b, 0.04, d - 0.05, throat, r, 0.7);
  return b;
}

/** All of that weight, run into the sea floor. */
export function thud(r: RNG): Buf {
  const b = seconds(1.7), x = seconds(1.7);
  noise(b, 0, r, { kind: 'lp', f: [900, 130], s: 0.05, a: 0.003, d: 0.1, g: 1.7 });
  thump(b, 0, 92, 29, 0.07, 0.34, 2.3, 0.004);
  failure(x, 0.03, 0, 1.1, 70, 0.32, r);
  direct(b, x, 2, 1900);
  noise(b, 0.08, r, { kind: 'bp', f: [420, 190], s: 0.5, q: 0.7, a: 0.1, d: 0.34, g: 0.7 });
  bubbles(b, 0.1, 1.2, 26, r, 0.18, 120, 620);
  return b;
}

/** Suckers let go one by one, much too fast. */
export function armTorn(r: RNG): Buf {
  const b = seconds(1), x = seconds(1);
  for (let i = 0, t = 0; i < 13; i++) {
    thump(b, t, r.range(330, 620), r.range(120, 210), 0.012, 0.013, r.range(0.4, 0.8));
    t += r.range(0.012, 0.034);
  }
  rip(x, 0.02, 0.42, 1, 1300, 340, r);
  direct(b, x, 2.2, 2400);
  noise(b, 0.3, r, { kind: 'lp', f: [1700, 220], s: 0.05, a: 0.002, d: 0.08, g: 1.4 });
  thump(b, 0.3, 140, 40, 0.05, 0.17, 1.5);
  bubbles(b, 0.32, 0.5, 20, r, 0.3, 160, 900);
  return b;
}

/** A slap of wet leather on hot iron, and the ring of it stopped short. */
export function caught(r: RNG): Buf {
  const b = seconds(1.2), f = r.range(420, 500);
  noise(b, 0, r, { kind: 'lp', f: [3600, 400], s: 0.018, a: 0.0006, d: 0.034, g: 2 });
  thump(b, 0, 210, 52, 0.035, 0.16, 1.8);
  modes(b, 0.001, [[f, 0.09, 0.6], [f * 1.52, 0.07, 0.45], [f * 2.31, 0.05, 0.35], [f * 3.4, 0.035, 0.25]], 0.7);
  // The arm gives with it.
  thump(b, 0.05, 74, 44, 0.12, 0.16, 0.9, 0.03);
  modes(b, 0.012, [[587.3, 0.3, 0.4], [880, 0.26, 0.34], [1174.7, 0.2, 0.2]], 0.42);
  return b;
}

/** A cannon barrel, an anchor: too heavy to ring for long. */
export function knockIron(r: RNG): Buf {
  const b = seconds(1.3), f = r.range(170, 250);
  noise(b, 0, r, { kind: 'bp', f: [3400, 1300], q: 0.7, a: 0.0005, d: 0.014, g: 1.2 });
  modes(b, 0, [[f, 0.22, 0.8], [f * 2.09, 0.2, 0.75], [f * 3.37, 0.16, 0.6], [f * 4.9, 0.12, 0.45], [f * 6.6, 0.08, 0.35], [f * 9.1, 0.05, 0.25]], 0.55);
  thump(b, 0, 130, 48, 0.04, 0.13, 1.5);
  modes(b, r.range(0.09, 0.16), [[f * 1.02, 0.12, 0.4], [f * 2.13, 0.1, 0.4]], 0.4);
  return b;
}

/** The mud gives something up. */
export function dredge(r: RNG): Buf {
  const b = seconds(1.7), x = seconds(1.7), f = new Svf(), n = new Rumble(r);
  for (let i = 0; i < 0.5 * SR; i++) {
    const u = i / (0.5 * SR);
    b[i] += f.run(n.next(), mix(120, 520, u), 2.2).lp * u * u * 2.6;
  }
  thump(b, 0.46, 70, 190, 0.05, 0.06, 1.4, 0.01);
  thump(b, 0.52, 150, 42, 0.06, 0.18, 1.4);
  failure(x, 0.5, 0.35, 1, 130, 0.42, r);
  direct(b, x, 2.4, 2700);
  noise(b, 0.5, r, { kind: 'bp', f: [1100, 420], s: 0.5, q: 0.6, a: 0.08, d: 0.26, g: 0.55 });
  bubbles(b, 0.5, 0.9, 34, r, 0.26, 130, 900);
  return b;
}

/** Forty tonnes of lizard that does not want to be held. */
export function thrash(r: RNG, throat: VoiceSpec): Buf {
  const b = seconds(1.3), f = new Svf(), l = new Svf(), n = new Rumble(r), w = r.range(3.2, 5);
  for (let i = 0; i < b.length; i++) {
    const t = i / SR, u = t / 1.3, e = bump(Math.min(1, u * 0.95 + 0.03)) * (0.45 + 0.55 * Math.sin(t * w * 6.283) ** 2);
    b[i] = f.run(r.next() * 2 - 1, mix(240, 1100, e), 0.8).bp * e * 1.2 + l.run(n.next(), 140, 0.9).lp * e * 2.6;
  }
  voice(b, r.range(0.02, 0.2), 0.7, throat, r, 0.55);
  bubbles(b, 0.1, 1, 26, r, 0.2, 150, 800);
  return b;
}

/** A tail as long as a sloop, coming round. */
export function tail(r: RNG): Buf {
  const b = seconds(1.5), f = new Svf(), l = new Svf(), n = new Rumble(r);
  for (let i = 0; i < 0.62 * SR; i++) {
    const u = i / (0.62 * SR), e = u ** 2.2;
    b[i] = f.run(r.next() * 2 - 1, mix(140, 900, e), 1.1).bp * e * 1.3 + l.run(n.next(), 130, 1).lp * e * 3;
  }
  noise(b, 0.6, r, { kind: 'lp', f: [2300, 180], s: 0.05, a: 0.002, d: 0.12, g: 1.8 });
  thump(b, 0.6, 128, 34, 0.06, 0.26, 2.1);
  bubbles(b, 0.62, 0.7, 24, r, 0.24, 150, 900);
  return b;
}

/** Ribs. */
export function tug(r: RNG): Buf {
  const b = seconds(0.95), x = seconds(0.95);
  rip(x, 0, 0.3, 1, 900, 380, r);
  crackle(x, 0.2, 0.85, 3, 0.06, r);
  hull(b, x, 150, 9, 0.1, 0.8, r);
  direct(b, x, 2.6, 3200);
  thump(b, 0.2, 130, 46, 0.05, 0.13, 1.3);
  noise(b, 0.02, r, { kind: 'lp', f: [500, 1300], a: 0.12, d: 0.08, g: 0.8 });
  bubbles(b, 0.2, 0.5, 14, r, 0.3, 160, 700);
  return b;
}

/** And out it comes. */
export function heartOut(r: RNG): Buf {
  const b = seconds(2.6), x = seconds(2.6);
  rip(x, 0, 0.6, 1, 1500, 300, r);
  crackle(x, 0.05, 1, 5, 0.2, r);
  failure(x, 0.1, 0.05, 0.4, 40, 0.6, r);
  hull(b, x, 120, 9, 0.1, 0.8, r);
  direct(b, x, 2.8, 3600);
  thump(b, 0.08, 150, 36, 0.07, 0.3, 2.1);
  noise(b, 0.1, r, { kind: 'lp', f: [1500, 180], s: 0.14, a: 0.01, d: 0.2, g: 1.5 });
  bubbles(b, 0.2, 1, 40, r, 0.26, 140, 900);
  // It is still going.
  for (const t of [0.95, 1.7]) {
    thump(b, t, 86, 44, 0.03, 0.09, 2, 0.006);
    thump(b, t + 0.17, 72, 40, 0.03, 0.1, 1.5, 0.006);
  }
  return b;
}

/** Swallowed; and then warmth, all the way down eight arms. */
export function mended(r: RNG, throat: VoiceSpec, restored: boolean): Buf {
  const b = seconds(4.2);
  for (let i = 0; i < 3; i++) {
    noise(b, i * 0.1, r, { kind: 'bp', f: [1300, 420], q: 1.1, a: 0.002, d: 0.03, g: 1 });
    thump(b, i * 0.1, 165, 66, 0.02, 0.05, 0.9);
  }
  thump(b, 0.36, 240, 46, 0.08, 0.2, 1.8, 0.012);
  for (let i = 0, t = 0.62; i < (restored ? 5 : 2); i++, t += 0.62 - i * 0.03) {
    thump(b, t, 84, 43, 0.03, 0.1, 1.7, 0.006);
    thump(b, t + 0.16, 70, 39, 0.03, 0.11, 1.3, 0.006);
  }
  voice(b, 0.7, 2, throat, r, restored ? 0.55 : 0.4);
  if (restored) [73.4, 146.8, 220, 293.7, 370, 440].forEach((f, i) => modes(b, 0.66 + i * 0.09, [[f, 1.1, 1], [f * 2.002, 0.6, 0.35], [f * 3.01, 0.3, 0.14]], 0.34));
  return b;
}

/** Colour running over skin. */
export function veil(r: RNG, on: boolean): Buf {
  const d = 1.3, b = seconds(d), f = new Svf(), g = new Svf();
  for (let i = 0; i < b.length; i++) {
    const u = i / b.length, k = on ? u : 1 - u, w = r.next() * 2 - 1, e = bump(Math.min(1, 0.04 + u * 0.92));
    b[i] = (f.run(w, mix(1900, 380, k), 5).bp + g.run(w, mix(3100, 720, k), 7).bp * 0.5) * e * (0.7 + 0.3 * Math.sin(i / SR * 71));
  }
  [293.7, 440, 587.3].forEach((h, i) => modes(b, (on ? 2 - i : i) * 0.09, [[h, 0.3, 0.12]], 0.5));
  return b;
}
