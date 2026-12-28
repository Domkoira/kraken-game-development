/**
 * What it sounds like when a ship breaks.
 *
 * Brittle toys click: short pure tones, evenly scattered, with nothing between them. Wet oak does not. It fails as
 * thousands of tiny fractures of every size, crowding together toward the moment it lets go and trailing off after it;
 * its fibres tear, which is noise, not notes; and every one of those cracks shakes the same great damped box, so
 * they are heard as one thing breaking and not as many small things falling. So: the cracks are written into one
 * "excitation", and that is played through one hull.
 */
import { type Buf, bubbles, bump, glide, mix, noise, type RNG, Rumble, seconds, SR, string, Svf, thump } from './dsp';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- what excites it

/** One fracture, 0..1. Small ones are bright ticks of a fraction of a millisecond, large ones a dull rending of many. */
function fracture(x: Buf, at: number, e: number, r: RNG): void {
  const i0 = Math.floor(at * SR);
  if (i0 < 0) return;
  const d = (0.00035 + 0.0052 * e * e) * r.range(0.7, 1.4) * SR, len = Math.min(x.length - i0, Math.ceil(d * 6)), k = mix(0.95, 0.5, Math.sqrt(e)) * r.range(0.85, 1.05);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    lp += (r.next() * 2 - 1 - lp) * k;
    x[i0 + i] += lp * Math.exp(-i / d) * e * (1.2 + 1.8 * e);
  }
}

/** A failure at `tc`: fractures as dense as one over the distance to it, before and after, few of them large. */
export function failure(x: Buf, tc: number, before: number, after: number, n: number, g: number, r: RNG): void {
  for (let i = 0; i < n; i++) {
    const u = r.next(), pre = before > 0 && r.next() < 0.36;
    const t = tc + (pre ? -before * Math.pow(0.006, u) : after * Math.pow(0.005, u));
    fracture(x, t, g * Math.min(1, 0.075 * Math.pow(r.next() + 1e-4, -0.58)), r);
  }
}

/** The blow itself: two to five fractures, almost together, the way a beam goes in steps. */
export function crackle(x: Buf, at: number, g: number, steps: number, spread: number, r: RNG): void {
  fracture(x, at, g, r);
  for (let i = 1; i < steps; i++) fracture(x, at + spread * Math.pow(i / steps, 0.8) * r.range(0.7, 1.3), g * r.range(0.45, 0.9), r);
}

/** Fibres parting one after another along a plank: noise, chopped up by the fibres. */
export function rip(x: Buf, at: number, dur: number, g: number, f0: number, f1: number, r: RNG): void {
  const i0 = Math.floor(at * SR), len = Math.min(x.length - i0, Math.floor(dur * SR)), f = new Svf();
  const wob = r.range(5, 11), ph = r.range(0, 6);
  let e = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len, jerk = 0.55 + 0.45 * Math.sin((u * dur * wob + ph) * TAU * 0.5) * Math.sin(u * dur * wob * 2.3 + ph);
    if (r.next() < (glide(620, 90, u) * (0.3 + jerk)) / SR) e = Math.max(e, 0.25 + 0.75 * r.next());
    e *= 1 - 1 / ((0.0011 + 0.0034 * u) * SR);
    x[i0 + i] += f.run(r.next() * 2 - 1, glide(f0, f1, u) * (0.8 + 0.4 * jerk), 0.85).bp * e * g * (0.35 + 0.65 * jerk) * Math.min(1, u * 14) * (1 - u) ** 0.6;
  }
}

/**
 * Two timbers under load hold, slip, and catch again, tens of times a second: the slower the rate and the longer they
 * hold, the bigger they are. `lo` and `hi` are slips per second as the load comes on.
 */
function strain(x: Buf, at: number, dur: number, g: number, lo: number, hi: number, r: RNG): void {
  let t = 0, mean = 1;
  const a = r.range(0.35, 0.62), w1 = r.range(0.8, 1.7), w2 = r.range(2.1, 3.7), p = r.range(0, 6);
  while (t < dur) {
    const u = t / dur, load = Math.pow(u < a ? u / a : 1 - (u - a) / (1 - a), 0.8) * (0.82 + 0.18 * Math.sin(t * w1 * TAU * 0.5 + p)) * (0.88 + 0.12 * Math.sin(t * w2 * TAU + p));
    let gap = r.range(0.82, 1.24) / glide(lo, hi, load);
    // Now and then it sticks fast, and then goes with a jerk.
    const stuck = r.next() < 0.035;
    if (stuck) gap *= r.range(2.2, 5);
    mean = mix(mean, gap * hi, 0.3);
    t += gap;
    const i0 = Math.floor((at + t) * SR), wide = Math.floor(r.range(0.0011, 0.0027) * SR), k = 0.5 * g * (0.25 + 0.75 * load) * Math.min(1.8, 0.6 + mean * 0.5) * r.range(0.75, 1.15) * Math.min(1, u * 8, (1 - u) * 7);
    if (i0 + wide * 3 >= x.length || k <= 0) continue;
    for (let i = 0; i < wide; i++) x[i0 + i] += k * (Math.sin((TAU * i) / wide) + 0.12) * Math.sin((Math.PI * i) / wide);
    for (let i = 0; i < wide * 3; i++) x[i0 + i] += k * 0.16 * (r.next() * 2 - 1) * Math.exp(-i / wide);
    if (stuck) fracture(x, at + t, 0.35 * g, r);
  }
}

// ---------------------------------------------------------------- what it excites

/** Natural frequencies of a built-up hull, over its lowest. Nothing in it is in tune with anything else. */
const MODES = [1, 1.49, 2.13, 2.86, 3.93, 5.4, 7.3, 9.9, 13.6, 18.4, 25];

/** Play the excitation through one hull. `f` is its lowest note: 40 Hz for a man-o'-war, 120 for a boat. */
export function hull(out: Buf, x: Buf, f: number, q: number, tilt: number, g: number, r: RNG): void {
  MODES.forEach((m, i) => {
    const hz = f * m * r.range(0.94, 1.07);
    if (hz > 7000) return;
    const w = (TAU * hz) / SR, d = Math.exp((-Math.PI * hz) / (q * r.range(0.75, 1.3) * SR)), c1 = 2 * d * Math.cos(w), c2 = d * d, a = Math.sin(w) * g * Math.pow(m, tilt);
    let y1 = 0, y2 = 0;
    for (let k = 0; k < x.length; k++) {
      // The constant keeps the tail out of the range where processors slow to a crawl.
      const y = c1 * y1 - c2 * y2 + x[k] * a + 1e-18;
      y2 = y1;
      y1 = y;
      out[k] += y;
    }
  });
}

/** And some of it straight to the ear, duller the bigger the ship. */
export function direct(out: Buf, x: Buf, g: number, cut: number): void {
  const f = new Svf(), h = new Svf();
  for (let i = 0; i < x.length; i++) out[i] += h.run(f.run(x[i], cut, 0.6).lp, 260, 0.6).hp * g;
}

/** The sea finding its way in: a roar with lumps in it, and the hollow note of the space it is filling, going up. */
function pour(out: Buf, at: number, dur: number, g: number, cavity: number, r: RNG): void {
  const i0 = Math.floor(at * SR), len = Math.min(out.length - i0, Math.floor(dur * SR));
  const a = new Svf(), b = new Svf(), c = new Svf(), low = new Svf(), n = new Rumble(r);
  let s1 = 0, s2 = 0, t1 = 0, t2 = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len, t = i / SR, w = r.next() * 2 - 1;
    if (i % 900 === 0) {
      t1 = r.next();
      t2 = r.next();
    }
    s1 += (t1 - s1) * 0.0011;
    s2 += (t2 - s2) * 0.0007;
    const e = Math.min(1, t / 0.18) * Math.pow(1 - u, 0.55) * (0.45 + 0.9 * s1), hole = cavity * (1 + 1.1 * u) * (0.94 + 0.12 * s2);
    out[i0 + i] += (a.run(w, 420 + 900 * s1, 0.8).bp * 0.9 + b.run(w, 1700 + 1500 * s2, 0.7).bp * 0.3 * s2 + c.run(w, hole, 7).bp * 0.75 + low.run(n.next(), 170, 0.8).lp * 1.7) * e * g;
  }
  // Gulps of air coming back out past it.
  for (let t = r.range(0.2, 0.4); t < dur * 0.92; t += r.range(0.09, 0.34)) {
    const f = cavity * r.range(0.7, 1.7);
    thump(out, at + t, f, f * r.range(1.35, 1.9), 0.06, r.range(0.03, 0.07), g * r.range(0.25, 0.7), 0.012);
  }
}

// ---------------------------------------------------------------- the pieces themselves

/** A blow on timber that holds, `s` 0..1 from a crate to a frigate's side. */
export function knockWood(r: RNG, s: number): Buf {
  const b = seconds(0.5 + 1.1 * s), x = seconds(0.5 + 1.1 * s);
  crackle(x, 0.002, 0.55 + 0.45 * s, 2 + Math.round(2 * s), 0.02 + 0.03 * s, r);
  failure(x, 0.012, 0, 0.16 + 0.4 * s, Math.round(18 + 60 * s), 0.3, r);
  hull(b, x, glide(150, 60, s), 9 + 3 * s, 0.28 - 0.1 * s, 1, r);
  direct(b, x, 1.2 + 4.2 * s, glide(6500, 5200, s));
  thump(b, 0, glide(170, 108, s), glide(82, 42, s), 0.04, 0.05 + 0.11 * s, 0.7 + 0.8 * s);
  return b;
}

/** Something in her breaks. 0: a rail, a yard. 1: one of the great beams. */
export function breakWood(r: RNG, s: number): Buf {
  const dur = 0.9 + 1.5 * s, b = seconds(dur), x = seconds(dur), at = 0.012 + 0.09 * s;
  failure(x, at, at * 0.95, 0.28 + 0.7 * s, Math.round(50 + 110 * s), 0.75, r);
  crackle(x, at, 1, 3 + Math.round(2 * s), 0.05 + 0.08 * s, r);
  rip(x, at + 0.01, 0.2 + 0.55 * s, 0.55, glide(3400, 2100, s), glide(1300, 520, s), r);
  if (s > 0.4) crackle(x, at + r.range(0.2, 0.42), 0.6, 3, 0.07, r);
  hull(b, x, glide(128, 50, s), 8 + 3 * s, 0.3 - 0.1 * s, 1, r);
  direct(b, x, 2 + 7 * s, glide(8000, 6000, s));
  noise(b, at, r, { kind: 'lp', f: [glide(2600, 1500, s), 180], s: 0.05, a: 0.001, d: 0.04 + 0.08 * s, g: 0.7 + 0.5 * s });
  thump(b, at, glide(150, 100, s), glide(70, 36, s), 0.06, 0.07 + 0.17 * s, 0.7 + 1.1 * s);
  return b;
}

/** Timber complaining. 0: a deck plank. 1: the frames of a man-o'-war. */
export function groanWood(r: RNG, s: number, dur = 1.4 + 2.2 * s): Buf {
  const b = seconds(dur + 0.3), x = seconds(dur + 0.3);
  const n = 1 + Math.round(s * 2);
  for (let i = 0; i < n; i++) {
    const d = dur * (i ? r.range(0.4, 0.7) : 1), at = i ? r.range(0, dur - d) : 0, k = r.range(0.85, 1.2);
    strain(x, at, d, i ? 0.6 : 1, glide(38, 15, s) * k, glide(190, 78, s) * k, r);
  }
  failure(x, dur * r.range(0.45, 0.7), dur * 0.4, dur * 0.3, Math.round(6 + 16 * s), 0.3, r);
  hull(b, x, glide(190, 78, s), 15, 0.22, 1, r);
  direct(b, x, 0.35, 3200);
  return b;
}

/** An arm of the Kraken closing on a hull: the groan climbs, the cracking gathers, and a frame goes. */
export function crushWood(r: RNG): Buf {
  const dur = 2.1, b = seconds(dur), x = seconds(dur), at = 0.5;
  strain(x, 0, 0.75, 0.5, 26, 150, r);
  failure(x, at, 0.48, 0.7, 150, 0.8, r);
  crackle(x, at, 1, 5, 0.12, r);
  crackle(x, at + r.range(0.2, 0.34), 0.8, 4, 0.09, r);
  rip(x, at, 0.75, 0.6, 2300, 480, r);
  hull(b, x, 60, 10, 0.2, 1, r);
  direct(b, x, 7, 6000);
  thump(b, at, 98, 34, 0.08, 0.24, 1.6);
  thump(b, at + 0.27, 82, 36, 0.06, 0.16, 1);
  return b;
}

/** Her back is broken: a second of warning, one crack that everything hears, and a long rending after it. */
export function backbreak(r: RNG): Buf {
  const dur = 4.6, b = seconds(dur), x = seconds(dur), at = 0.42;
  strain(x, 0, 0.8, 0.45, 18, 120, r);
  failure(x, at, 0.4, 2.4, 330, 0.9, r);
  crackle(x, at, 1, 6, 0.16, r);
  crackle(x, at + 0.012, 1, 3, 0.03, r);
  for (let i = 0; i < 4; i++) crackle(x, at + r.range(0.35, 1.7), r.range(0.5, 0.9), 4, 0.12, r);
  rip(x, at + 0.02, 1.5, 0.75, 2100, 380, r);
  rip(x, at + r.range(0.7, 1.1), 1.2, 0.5, 1500, 340, r);
  strain(x, at + 0.9, 2.6, 0.32, 14, 66, r);
  hull(b, x, 46, 10, 0.18, 1, r);
  direct(b, x, 9, 5600);
  noise(b, at, r, { kind: 'lp', f: [1900, 120], s: 0.1, a: 0.002, d: 0.24, g: 1.5 });
  thump(b, at, 104, 29, 0.12, 0.5, 2.6);
  thump(b, at + 0.02, 58, 31, 0.3, 0.8, 0.9, 0.03);
  return b;
}

/** A mast going by the board: its foot splits, the stays part, it comes down through the air, and arrives. */
export function mastfall(r: RNG, size: number): Buf {
  const dur = 3.4, b = seconds(dur), x = seconds(dur), at = 0.2, land = 1.42;
  strain(x, 0, 1.1, 0.34, 24, 130, r);
  failure(x, at, 0.19, 0.8, 120, 0.8, r);
  crackle(x, at, 1, 5, 0.14, r);
  rip(x, at, 0.95, 0.8, 2900, 620, r);
  crackle(x, land, 0.9, 5, 0.1, r);
  failure(x, land, 0, 0.9, 90, 0.75, r);
  hull(b, x, glide(96, 56, size), 10, 0.24, 1, r);
  direct(b, x, 6.5, 7000);
  // Shrouds and stays, one after another.
  for (let i = 0; i < 5; i++) {
    const t = at + 0.18 + i * r.range(0.11, 0.2);
    noise(b, t, r, { kind: 'hp', f: [1700, 1300], a: 0.0004, d: 0.011, g: 0.75 });
    string(b, t, r.range(84, 150), 0.32, 0.6, 0.5, r, 0.4);
  }
  // Canvas and air.
  const f = new Svf(), i0 = Math.floor(0.45 * SR), n = Math.floor(1.05 * SR);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    b[i0 + i] += f.run(r.next() * 2 - 1, mix(210, 780, u * u), 1.1).bp * Math.pow(u, 1.6) * (1 - u ** 12) * (0.8 + 0.35 * Math.sin(u * 60)) * 0.8;
  }
  thump(b, land, 112, 38, 0.07, 0.2 + 0.1 * size, 1.9);
  noise(b, land, r, { kind: 'lp', f: [1500, 170], s: 0.08, a: 0.002, d: 0.13, g: 1.1 });
  return b;
}

/** Everything that was still holding, all at once. */
export function collapse(r: RNG): Buf {
  const dur = 5.4, b = seconds(dur), x = seconds(dur);
  strain(x, 0, 1.3, 0.35, 16, 100, r);
  for (let i = 0; i < 11; i++) {
    const t = 0.16 + 3.2 * Math.pow(i / 11, 1.25) + r.range(0, 0.14), g = r.range(0.6, 1) * (1 - 0.05 * i);
    crackle(x, t, g, 4, 0.12, r);
    failure(x, t, 0.12, 0.5, 46, g * 0.8, r);
    if (i % 3 === 0) rip(x, t, r.range(0.5, 1), 0.6, r.range(1700, 2700), r.range(360, 620), r);
    thump(b, t, r.range(84, 112), r.range(30, 40), 0.08, r.range(0.16, 0.34), g * 1.2);
  }
  strain(x, 1.6, 3.3, 0.3, 13, 58, r);
  hull(b, x, 48, 10, 0.18, 1, r);
  direct(b, x, 8, 5600);
  pour(b, 0.7, 4.4, 0.9, 105, r);
  return b;
}

/** Planks stove in below the waterline, and what follows. */
export function flooding(r: RNG, s: number): Buf {
  const dur = 3.2 + 1.8 * s, b = seconds(dur), x = seconds(dur);
  strain(x, 0.1, dur * 0.7, 0.045, glide(30, 14, s), glide(120, 62, s), r);
  hull(b, x, glide(150, 80, s), 14, 0.2, 0.6, r);
  pour(b, 0, dur - 0.1, 1.1, glide(170, 84, s), r);
  return b;
}

/** The sea closing over her: the last air out of the hold, a groan from a long way down, and then only bubbles. */
export function goneUnder(r: RNG): Buf {
  const dur = 6, b = seconds(dur), x = seconds(dur), f = new Svf(), n = new Rumble(r);
  strain(x, 0.8, 3.9, 0.26, 11, 40, r);
  failure(x, 1.9, 1.2, 1.8, 26, 0.45, r);
  hull(b, x, 62, 19, 0, 1.2, r);
  for (let i = 0; i < 26; i++) {
    const t = 3.6 * Math.pow(r.next(), 1.5), hz = r.range(48, 150);
    thump(b, t, hz, hz * r.range(1.4, 2.1), 0.1, r.range(0.05, 0.12), r.range(0.3, 0.9) * (1 - t / 5), 0.02);
  }
  for (let i = 0; i < b.length; i++) b[i] += f.run(n.next(), 260, 0.8).lp * 2 * bump(Math.min(1, 0.12 + i / b.length));
  bubbles(b, 0.6, 5, 130, r, 0.13, 120, 760);
  return b;
}

/** A shroud as thick as a wrist: it pops strand by strand, parts, and whips. */
export function ropeParts(r: RNG): Buf {
  const b = seconds(1.1), x = seconds(1.1), at = 0.11;
  failure(x, at, 0.11, 0.05, 26, 0.45, r);
  fracture(x, at, 0.85, r);
  direct(b, x, 1.2, 5600);
  noise(b, at, r, { kind: 'hp', f: [1300, 900], a: 0.0004, d: 0.012, g: 1 });
  string(b, at + 0.002, r.range(58, 84), 0.45, 0.6, 1.5, r, 0.55);
  noise(b, at + 0.02, r, { kind: 'bp', f: [2100, 420], s: 0.09, q: 1.3, a: 0.03, d: 0.075, g: 0.9 });
  thump(b, at, 140, 58, 0.04, 0.07, 0.8);
  return b;
}

/** Stone on stone, or on timber: a dead weight and a shower of grit. */
export function knockStone(r: RNG): Buf {
  const b = seconds(1.5), x = seconds(1.5);
  crackle(x, 0.002, 1, 4, 0.05, r);
  failure(x, 0.01, 0, 0.8, 120, 0.3, r);
  hull(b, x, r.range(62, 80), 5, 0.1, 1, r);
  direct(b, x, 1.1, 3000);
  thump(b, 0, 118, 38, 0.05, 0.15, 1.7);
  noise(b, 0.05, r, { kind: 'bp', f: [900, 300], s: 0.4, q: 0.7, a: 0.05, d: 0.22, g: 0.5 });
  return b;
}
