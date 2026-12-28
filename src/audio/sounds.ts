/**
 * Sound recipes. Each entry renders one or more variations; the engine picks among them and
 * varies pitch slightly, so repeated blows never sound copied.
 */
import { ad, type Buf, bubbles, bump, curve, glide, loopable, mix, modes, noise, normalize, RNG, Rumble, sat, seconds, SR, string, Svf, thump, voice } from './dsp';
import { armTorn, caught, dredge, heartOut, knockIron, loom, mended, surge, tail, thrash, thud, tug, veil, windup } from './beasts';
import { backbreak, breakWood, collapse, crushWood, flooding, goneUnder, groanWood, knockStone, knockWood, mastfall, ropeParts } from './timber';
import { alarm, drowning, effort, gasping, hurt, mob, scream, seized, shouting, whoa } from './voices';

export interface Recipe {
  /** Number of variations. */
  n: number;
  /** Playback level relative to other sounds. */
  g: number;
  loop?: boolean;
  /** How far over full scale it may be pushed to be loud enough. Low for what is all bass, and should stay clean. */
  drive?: number;
  make(r: RNG, i: number): Buf;
}

const planks = (r: RNG, base: number, d: number): [number, number, number][] =>
  [1, 1.71, 2.43, 3.62, 5.3, 7.4].map((k, i) => [base * k * r.range(0.93, 1.07), d * r.range(0.6, 1.2) / (1 + i * 0.35), r.range(0.5, 1) / (1 + i * 0.5)]);

/** Splinters: a scatter of tiny dry cracks. */
function splinters(b: Buf, at: number, dur: number, n: number, r: RNG, g: number): void {
  for (let i = 0; i < n; i++) {
    const t = at + dur * Math.pow(r.next(), 1.6);
    const f = r.range(900, 3400);
    modes(b, t, [[f, r.range(0.004, 0.016), 1], [f * 1.63, r.range(0.003, 0.009), 0.6]], g * r.range(0.25, 1));
  }
}

function splash(b: Buf, at: number, r: RNG, size: number): void {
  noise(b, at, r, { kind: 'lp', f: [1600, 260], s: 0.1, a: 0.004, d: 0.1 + 0.1 * size, g: 1.1 });
  noise(b, at + 0.015, r, { kind: 'bp', f: [3400, 1100], s: 0.3 * size, q: 0.6, a: 0.05 * size, d: 0.17 + 0.32 * size, g: 0.85 });
  thump(b, at, 120, 46, 0.07, 0.1 + 0.12 * size, 0.6 * size);
  bubbles(b, at + 0.12, 0.4 + 0.6 * size, Math.round(14 + 20 * size), r, 0.2, 260, 1500);
}

const kraken = (r: RNG, dur: number, base: number, open: number, drive = 2.4) => ({
  f0: [[0, base * 0.72], [dur * 0.22, base * 1.22 * r.range(0.95, 1.06)], [dur * 0.6, base], [dur, base * 0.55]] as [number, number][],
  formants: [
    { f: [[0, 190], [dur * 0.25, 330 * open], [dur * 0.65, 300 * open], [dur, 170]] as [number, number][], q: 4.5, g: 1.1 },
    { f: [[0, 520], [dur * 0.3, 860 * open], [dur, 480]] as [number, number][], q: 6, g: 0.65 },
    { f: [[0, 1500], [dur * 0.3, 2100], [dur, 1300]] as [number, number][], q: 7, g: 0.24 },
  ],
  env: [[0, 0], [dur * 0.09, 0.85], [dur * 0.3, 1], [dur * 0.62, 0.7], [dur, 0]] as [number, number][],
  jitter: 0.11, sub: 0.55, breath: 0.42, rasp: [r.range(19, 25), 0.45] as [number, number], drive,
});

const lizard = (r: RNG, dur: number, base: number, k = 1) => ({
  f0: [[0, base * 0.8], [dur * 0.18, base * 1.5 * r.range(0.94, 1.08)], [dur * 0.5, base * 1.1], [dur, base * 0.6]] as [number, number][],
  formants: [
    { f: [[0, 420 * k], [dur * 0.25, 780 * k], [dur, 380 * k]] as [number, number][], q: 5, g: 1 },
    { f: [[0, 1100 * k], [dur * 0.3, 1650 * k], [dur, 950 * k]] as [number, number][], q: 7, g: 0.7 },
    { f: [[0, 2600], [dur, 2300]] as [number, number][], q: 8, g: 0.3 },
  ],
  env: [[0, 0], [dur * 0.06, 1], [dur * 0.4, 0.8], [dur, 0]] as [number, number][],
  jitter: 0.16, sub: 0.3, breath: 0.75, rasp: [r.range(38, 52), 0.7] as [number, number], drive: 2.8,
});

/** Stick-slip groan of loaded timber. */
function creak(b: Buf, at: number, dur: number, r: RNG, g: number, low = 1): void {
  const body = [310, 655, 1130, 1840].map((f) => ({ f: f * low * r.range(0.9, 1.1), s: new Svf() }));
  const i0 = Math.floor(at * SR), len = Math.min(b.length - i0, Math.ceil(dur * SR));
  const a = r.range(16, 30), c = r.range(38, 75), wob = r.range(1.2, 3);
  let ph = 0, next = 1;
  for (let i = 0; i < len; i++) {
    const t = i / SR, u = t / dur;
    ph += (mix(a, c, bump(u * 0.9 + 0.05)) * (1 + 0.25 * Math.sin(t * wob * 6.28))) / SR;
    let x = 0;
    if (ph >= next) {
      x = r.range(0.6, 1.2) * 7;
      next = ph + r.range(0.7, 1.3);
    }
    let y = 0;
    for (let k = 0; k < body.length; k++) y += body[k].s.run(x, body[k].f, 11).bp / (1 + k * 0.5);
    b[i0 + i] += y * g * bump(Math.min(1, u * 0.92 + 0.04));
  }
}

export const RECIPES = {
  // ------------------------------------------------ guns and powder
  cannon: {
    n: 3, g: 0.95,
    make(r) {
      const b = seconds(1.7);
      noise(b, 0, r, { kind: 'hp', f: [2200, 900], a: 0.0005, d: 0.012, g: 0.9 });
      noise(b, 0, r, { kind: 'lp', f: [3400, 190], s: 0.09, q: 0.9, a: 0.002, d: 0.15, g: 2 });
      thump(b, 0, r.range(150, 180), 52, 0.05, 0.2, 1.7);
      noise(b, 0.004, r, { kind: 'bp', f: [620, 210], s: 0.16, q: 0.9, a: 0.004, d: 0.17, g: 1.7 });
      noise(b, 0.05, r, { kind: 'lp', f: [420, 130], s: 0.4, a: 0.05, d: 0.42, g: 0.9 });
      noise(b, 0.23, r, { kind: 'lp', f: [700, 200], a: 0.02, d: 0.14, g: 0.32 });
      for (let i = 0; i < b.length; i++) b[i] = sat(b[i] * 1.3);
      return b;
    },
  },
  musket: {
    n: 3, g: 0.34,
    make(r) {
      const b = seconds(0.5);
      noise(b, 0, r, { kind: 'bp', f: [2600, 700], s: 0.03, q: 0.6, a: 0.0005, d: 0.028, g: 2 });
      noise(b, 0.012, r, { kind: 'lp', f: [900, 240], a: 0.004, d: 0.08, g: 0.7 });
      return b;
    },
  },
  blast: {
    n: 3, g: 1,
    make(r) {
      const b = seconds(2.6);
      noise(b, 0, r, { kind: 'hp', f: [1800, 700], a: 0.0005, d: 0.02, g: 0.8 });
      noise(b, 0, r, { kind: 'lp', f: [4200, 140], s: 0.13, a: 0.003, d: 0.3, g: 2.2 });
      thump(b, 0, 150, 40, 0.09, 0.4, 1.8);
      noise(b, 0.01, r, { kind: 'bp', f: [760, 160], s: 0.24, q: 0.8, a: 0.008, d: 0.3, g: 1.9 });
      noise(b, 0.12, r, { kind: 'lp', f: [600, 110], s: 0.7, a: 0.1, d: 0.6, g: 0.9 });
      splinters(b, 0.1, 1.1, 34, r, 0.35);
      for (let i = 0; i < b.length; i++) b[i] = sat(b[i] * 1.2);
      return b;
    },
  },
  depth: {
    n: 2, g: 1,
    make(r) {
      const b = seconds(2.6);
      thump(b, 0, 118, 38, 0.12, 0.5, 2);
      noise(b, 0.01, r, { kind: 'bp', f: [420, 130], s: 0.3, q: 1, a: 0.01, d: 0.34, g: 1.8 });
      noise(b, 0, r, { kind: 'lp', f: [900, 90], s: 0.12, a: 0.004, d: 0.34, g: 2 });
      noise(b, 0.16, r, { kind: 'lp', f: [420, 120], a: 0.12, d: 0.45, g: 1 });
      bubbles(b, 0.2, 2, 60, r, 0.22, 130, 700);
      for (let i = 0; i < b.length; i++) b[i] = sat(b[i] * 1.25);
      return b;
    },
  },
  fuse: {
    n: 1, g: 0.3,
    make(r) {
      const b = seconds(0.9);
      const f = new Svf();
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        b[i] = f.run(r.next() * 2 - 1, 4200, 0.8).bp * (0.5 + 0.5 * r.next()) * bump(t / 0.9);
      }
      return b;
    },
  },

  // ------------------------------------------------ timber (see timber.ts)
  /** Blows that it stands: small, and on a ship's side. */
  wood: { n: 5, g: 0.72, make: (r) => knockWood(r, r.range(0.05, 0.3)) },
  hull: { n: 5, g: 0.95, make: (r) => knockWood(r, r.range(0.7, 1)) },
  /** And that it does not: a rail or a crate, a plank, a beam. */
  snapwood: { n: 5, g: 0.62, make: (r) => breakWood(r, r.range(0, 0.2)) },
  crack: { n: 6, g: 0.85, make: (r) => breakWood(r, r.range(0.4, 0.6)) },
  burst: { n: 4, g: 1.05, make: (r) => breakWood(r, r.range(0.85, 1)) },
  backbreak: { n: 3, g: 1.25, make: (r) => backbreak(r) },
  collapse: { n: 2, g: 1.2, make: (r) => collapse(r) },
  /** Under load. */
  groan: { n: 5, g: 0.62, make: (r) => groanWood(r, r.range(0.55, 0.75)) },
  lament: { n: 3, g: 0.8, make: (r) => groanWood(r, 1, r.range(4, 5)) },
  flood: { n: 3, g: 0.6, make: (r, i) => flooding(r, i / 2) },
  gone: { n: 2, g: 1, make: (r) => goneUnder(r) },
  rope: { n: 4, g: 0.7, make: (r) => ropeParts(r) },
  stone: { n: 4, g: 0.95, make: (r) => knockStone(r) },
  mast: { n: 3, g: 1, make: (r, i) => mastfall(r, i / 2) },
  creak: { n: 5, g: 0.4, make: (r) => groanWood(r, r.range(0, 0.3)) },
  crush: { n: 4, g: 1.05, make: (r) => crushWood(r) },

  // ------------------------------------------------ water
  splash: { n: 4, g: 0.62, make(r) { const b = seconds(1.5); splash(b, 0, r, 0.7); return b; } },
  bigSplash: { n: 3, g: 0.95, make(r) { const b = seconds(3); splash(b, 0, r, 1.7); noise(b, 0.05, r, { kind: 'lp', f: [900, 200], s: 0.8, a: 0.12, d: 0.6, g: 0.9 }); return b; } },
  bubbles: { n: 3, g: 0.4, make(r) { const b = seconds(1.2); bubbles(b, 0, 0.9, 46, r, 0.5, 180, 1300); return b; } },
  jet: {
    n: 3, g: 0.62,
    make(r) {
      const b = seconds(1);
      noise(b, 0, r, { kind: 'bp', f: [2300, 260], s: 0.13, q: 0.7, a: 0.012, d: 0.16, g: 1.8 });
      noise(b, 0, r, { kind: 'lp', f: [420, 110], a: 0.02, d: 0.2, g: 1.4 });
      bubbles(b, 0.06, 0.7, 40, r, 0.3, 240, 1500);
      return b;
    },
  },

  // ------------------------------------------------ arms
  swing: {
    n: 4, g: 0.5,
    make(r) {
      const b = seconds(0.62), f = new Svf(), l = new Svf(), n = new Rumble(r);
      const top = r.range(620, 900);
      for (let i = 0; i < b.length; i++) {
        const u = i / b.length;
        const e = bump(Math.pow(u, 0.8));
        b[i] = f.run(r.next() * 2 - 1, mix(170, top, e), 1.5).bp * e * e * 1.4 + l.run(n.next(), 150, 0.8).lp * e * 1.8;
      }
      return b;
    },
  },
  slam: {
    n: 2, g: 0.75,
    make(r) {
      const b = seconds(0.95), f = new Svf(), l = new Svf(), n = new Rumble(r);
      for (let i = 0; i < b.length; i++) {
        const u = i / b.length, e = bump(Math.pow(u, 0.62));
        b[i] = f.run(r.next() * 2 - 1, mix(110, 560, e), 1.3).bp * e * e * 1.5 + l.run(n.next(), 120, 0.9).lp * e * 2.6;
      }
      return b;
    },
  },
  flesh: {
    n: 4, g: 0.8,
    make(r) {
      const b = seconds(0.6);
      noise(b, 0, r, { kind: 'lp', f: [2100, 300], s: 0.03, a: 0.001, d: 0.045, g: 1.6 });
      thump(b, 0, 150, 52, 0.04, 0.13, 1.5);
      noise(b, 0.05, r, { kind: 'bp', f: [700, 320], q: 1.4, a: 0.02, d: 0.06, g: 0.6 });
      return b;
    },
  },
  latch: {
    n: 3, g: 0.72,
    make(r) {
      const b = seconds(0.75);
      noise(b, 0, r, { kind: 'lp', f: [1500, 260], s: 0.03, a: 0.001, d: 0.05, g: 1.4 });
      thump(b, 0, 120, 48, 0.05, 0.14, 1.3);
      for (let i = 0; i < 7; i++) thump(b, 0.05 + i * r.range(0.022, 0.05), r.range(380, 760), r.range(140, 230), 0.012, 0.014, 0.6);
      return b;
    },
  },
  release: { n: 2, g: 0.5, make(r) { const b = seconds(0.5); for (let i = 0; i < 6; i++) thump(b, i * r.range(0.02, 0.05), r.range(200, 340), r.range(520, 900), 0.02, 0.016, 0.7); noise(b, 0, r, { kind: 'bp', f: [500, 1200], q: 1, a: 0.02, d: 0.05, g: 0.6 }); return b; } },
  devour: {
    n: 2, g: 0.85,
    make(r) {
      const b = seconds(1.3);
      for (let i = 0; i < 4; i++) {
        const t = i * 0.12 + r.range(0, 0.02);
        noise(b, t, r, { kind: 'bp', f: [1500, 500], q: 1.1, a: 0.002, d: 0.028, g: 1.3 });
        thump(b, t, 170, 70, 0.02, 0.05, 0.8);
      }
      thump(b, 0.56, 95, 230, 0.05, 0.05, 1.1, 0.02);
      thump(b, 0.68, 210, 60, 0.07, 0.12, 1.4, 0.015);
      voice(b, 0.62, 0.6, kraken(r, 0.6, 44, 0.8), r, 0.5);
      return b;
    },
  },
  /** The maw opening: water rushing down a very large pipe. */
  inhale: {
    n: 2, g: 0.8,
    make(r) {
      const b = seconds(1.9);
      const f = new Svf(), l = new Svf(), w = r.range(7, 9);
      for (let i = 0; i < b.length; i++) {
        const t = i / SR, u = t / 1.9, e = Math.min(1, t / 0.22) * Math.pow(1 - u, 0.7);
        const n = r.next() * 2 - 1, wob = 1 + 0.25 * Math.sin(t * w * 6.283);
        b[i] = (f.run(n, mix(260, 1250, Math.min(1, t / 0.5)) * wob, 1.6).bp * 1.2 + l.run(n, 150 * wob, 2).lp * 2.4) * e;
      }
      voice(b, 0, 0.9, kraken(r, 0.9, 40, 1.2), r, 0.35);
      return b;
    },
  },
  /** Iron going down: clack of the beak, then a deep swallow. */
  gulp: {
    n: 3, g: 0.95,
    make(r) {
      const b = seconds(1.1);
      modes(b, 0, planks(r, 210, 0.05), 0.5);
      thump(b, 0, 260, 88, 0.03, 0.07, 1.2);
      thump(b, 0.1, 90, 260, 0.06, 0.05, 1.1, 0.02);
      thump(b, 0.22, 230, 44, 0.08, 0.2, 1.7, 0.012);
      noise(b, 0.2, r, { kind: 'lp', f: [900, 180], s: 0.08, a: 0.01, d: 0.09, g: 0.7 });
      bubbles(b, 0.28, 0.4, 9, r, 0.3, 160, 620);
      return b;
    },
  },
  /** And coming back up. */
  spit: {
    n: 3, g: 1.05,
    make(r) {
      const b = seconds(1.7);
      thump(b, 0, 210, 34, 0.07, 0.34, 1.9);
      noise(b, 0, r, { kind: 'lp', f: [3400, 240], s: 0.07, a: 0.001, d: 0.13, g: 1.7 });
      voice(b, 0, 0.55, kraken(r, 0.55, 72, 1.35, 3.2), r, 0.9);
      splash(b, 0.03, r, 0.7);
      return b;
    },
  },
  block: {
    n: 4, g: 0.85,
    make(r) {
      const b = seconds(0.7);
      thump(b, 0, 135, 47, 0.045, 0.17, 1.7);
      noise(b, 0, r, { kind: 'lp', f: [1800, 260], s: 0.025, a: 0.001, d: 0.04, g: 1.3 });
      const f = r.range(330, 420);
      modes(b, 0.001, [[f, 0.07, 0.5], [f * 2.42, 0.05, 0.35], [f * 4.1, 0.03, 0.2]], 0.55);
      return b;
    },
  },
  parry: {
    n: 2, g: 1,
    make(r) {
      const b = seconds(1.9);
      thump(b, 0, 150, 36, 0.06, 0.34, 1.6);
      noise(b, 0, r, { kind: 'bp', f: [3200, 1200], q: 0.7, a: 0.001, d: 0.05, g: 1 });
      // D, A, D, F, with the shimmer of slightly mistuned pairs.
      modes(b, 0.004, [[293.7, 0.5, 0.5], [440, 0.45, 0.45], [587.3, 0.42, 0.42], [590.8, 0.4, 0.3], [880, 0.3, 0.28], [1396.9, 0.24, 0.22], [1404, 0.2, 0.18]], 0.75);
      return b;
    },
  },
  /** Weight (see beasts.ts): a stroke of the arms, sheer mass, drawing back to throw, meeting the sea floor. */
  surge: { n: 5, g: 0.62, drive: 1.5, make: (r) => surge(r) },
  loom: { n: 3, g: 1.1, drive: 1.3, make: (r) => loom(r) },
  windup: { n: 3, g: 0.8, drive: 2, make: (r) => windup(r, kraken(r, 0.7, 46, 0.75, 2)) },
  thud: { n: 3, g: 1.05, drive: 1.9, make: (r) => thud(r) },
  caught: { n: 4, g: 1, make: (r) => caught(r) },
  iron: { n: 4, g: 0.75, make: (r) => knockIron(r) },
  dredge: { n: 3, g: 0.8, make: (r) => dredge(r) },
  veil: { n: 2, g: 0.32, make: (r, i) => veil(r, i === 0) },
  guardBreak: { n: 1, g: 0.95, make(r) { const b = seconds(1.4); noise(b, 0, r, { kind: 'lp', f: [2600, 200], s: 0.06, a: 0.001, d: 0.12, g: 1.6 }); thump(b, 0, 190, 30, 0.16, 0.35, 1.7); voice(b, 0.03, 1.1, kraken(r, 1.1, 58, 1.1, 3), r, 0.8); return b; } },

  // ------------------------------------------------ the Kraken
  roar: { n: 2, g: 1, make(r) { const b = seconds(3); voice(b, 0, 2.7, kraken(r, 2.7, 47, 1.15, 3), r, 1); thump(b, 0.05, 60, 34, 0.8, 0.9, 0.7, 0.2); return b; } },
  grunt: { n: 4, g: 0.62, make(r) { const d = r.range(0.42, 0.62), b = seconds(d + 0.1); voice(b, 0, d, kraken(r, d, r.range(52, 66), r.range(0.8, 1.05)), r, 1); return b; } },
  moan: { n: 2, g: 0.6, make(r) { const b = seconds(3.4); voice(b, 0, 3.2, { ...kraken(r, 3.2, 34, 0.7, 1.6), rasp: [9, 0.25] }, r, 1); return b; } },
  rupture: {
    n: 1, g: 1.25,
    make(r) {
      const b = seconds(4.2);
      noise(b, 0, r, { kind: 'hp', f: [1400, 500], a: 0.0008, d: 0.03, g: 0.9 });
      noise(b, 0, r, { kind: 'lp', f: [5200, 110], s: 0.22, a: 0.004, d: 0.5, g: 2.4 });
      thump(b, 0, 150, 31, 0.2, 0.9, 2.1);
      noise(b, 0.01, r, { kind: 'bp', f: [900, 120], s: 0.4, q: 0.8, a: 0.01, d: 0.55, g: 2.4 });
      thump(b, 0.02, 236, 40, 0.1, 0.3, 0.9);
      noise(b, 0.18, r, { kind: 'bp', f: [1700, 420], s: 0.9, q: 0.6, a: 0.25, d: 0.75, g: 1 });
      voice(b, 0.02, 2.6, kraken(r, 2.6, 52, 1.2, 3.2), r, 0.7);
      bubbles(b, 0.7, 3, 90, r, 0.16, 140, 900);
      for (let i = 0; i < b.length; i++) b[i] = sat(b[i] * 1.1);
      return b;
    },
  },
  stage: { n: 1, g: 0.6, make(r) { const b = seconds(1.2); thump(b, 0, 70, 52, 0.2, 0.32, 1.4, 0.01); modes(b, 0, [[146.8, 0.4, 0.6], [220, 0.36, 0.5], [293.7, 0.3, 0.35]], 0.8); noise(b, 0, r, { kind: 'bp', f: [300, 900], q: 2, a: 0.05, d: 0.14, g: 0.8 }); return b; } },
  heart: { n: 1, g: 0.8, make() { const b = seconds(0.5); thump(b, 0, 72, 43, 0.03, 0.07, 1, 0.006); thump(b, 0.17, 62, 38, 0.03, 0.08, 0.8, 0.006); return b; } },

  // ------------------------------------------------ harpoons
  pipe: {
    // Bosun's whistle: the call that means iron is coming.
    n: 1, g: 0.5,
    make(r) {
      const b = seconds(1.15);
      let ph = 0;
      const f = new Svf();
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        const hz = curve(t, [[0, 1750], [0.09, 2050], [0.5, 2080], [0.62, 2950], [1.1, 2900]]) * (1 + 0.006 * Math.sin(t * 6.28 * 21));
        ph += (6.2832 * hz) / SR;
        const e = curve(t, [[0, 0], [0.03, 0.8], [0.5, 0.75], [0.6, 1], [1.02, 0.9], [1.13, 0]]);
        b[i] = (Math.sin(ph) + 0.16 * Math.sin(2 * ph) + f.run(r.next() * 2 - 1, hz, 9).bp * 0.5) * e;
      }
      return b;
    },
  },
  harpoon: {
    n: 2, g: 0.9,
    make(r) {
      const b = seconds(1.2);
      thump(b, 0, 160, 55, 0.04, 0.12, 1.2);
      string(b, 0, 74, 0.7, 0.55, 1.6, r);
      noise(b, 0.02, r, { kind: 'bp', f: [2800, 700], s: 0.2, q: 1.6, a: 0.02, d: 0.14, g: 1.1 });
      return b;
    },
  },
  pierce: { n: 2, g: 0.95, make(r) { const b = seconds(1.3); noise(b, 0, r, { kind: 'lp', f: [3000, 300], s: 0.025, a: 0.0008, d: 0.05, g: 1.7 }); thump(b, 0, 140, 50, 0.04, 0.14, 1.5); string(b, 0.05, 58, 0.8, 0.4, 1.1, r); creak(b, 0.12, 0.9, r, 0.4, 1.3); return b; } },
  snap: { n: 3, g: 0.8, make(r) { const b = seconds(0.9); noise(b, 0, r, { kind: 'hp', f: [1500, 1200], a: 0.0004, d: 0.014, g: 1.8 }); string(b, 0.004, 128, 0.5, 0.8, 1.5, r, 0.5); return b; } },

  // ------------------------------------------------ Mosasaurus
  hunter: { n: 3, g: 0.95, make(r) { const d = r.range(1.3, 1.7), b = seconds(d + 0.2); voice(b, 0, d, lizard(r, d, r.range(88, 104)), r, 1); return b; } },
  matriarch: { n: 2, g: 1.1, make(r) { const b = seconds(3); voice(b, 0, 2.7, lizard(r, 2.7, 54, 0.72), r, 1); thump(b, 0.1, 70, 40, 0.7, 0.8, 0.6, 0.2); return b; } },
  thrash: { n: 4, g: 0.8, make: (r) => thrash(r, lizard(r, 0.7, 96)) },
  tail: { n: 2, g: 1.1, drive: 2.4, make: (r) => tail(r) },
  armTorn: { n: 3, g: 0.95, make: (r) => armTorn(r) },
  /** Its heart: three pulls, out, down. */
  tug: { n: 3, g: 0.95, make: (r) => tug(r) },
  heartOut: { n: 1, g: 1.1, make: (r) => heartOut(r) },
  mended: { n: 2, g: 1, make: (r, i) => mended(r, { ...kraken(r, 2, 42, 0.9, 2), rasp: [12, 0.3] }, i === 0) },
  coil: {
    // Rising rattle before a charge.
    n: 2, g: 0.9,
    make(r) {
      const d = 0.85, b = seconds(d + 0.1);
      voice(b, 0, d, {
        f0: [[0, 60], [d, 150]], formants: [{ f: [[0, 340], [d, 900]], q: 5, g: 1 }, { f: [[0, 1200], [d, 2100]], q: 7, g: 0.7 }],
        env: [[0, 0], [d * 0.75, 1], [d, 0]], jitter: 0.12, sub: 0.2, breath: 0.9, rasp: [26, 0.9], drive: 2.6,
      }, r, 1);
      return b;
    },
  },
  bite: {
    n: 3, g: 1,
    make(r) {
      const b = seconds(0.8);
      noise(b, 0, r, { kind: 'bp', f: [600, 1700], s: 0.05, q: 1.2, a: 0.05, d: 0.03, g: 0.8 });
      modes(b, 0.075, [[840, 0.02, 1], [1490, 0.016, 0.8], [2350, 0.012, 0.6], [310, 0.05, 0.8]], 1.6);
      modes(b, 0.095, [[720, 0.02, 1], [1310, 0.014, 0.7]], 0.9);
      thump(b, 0.075, 150, 50, 0.03, 0.12, 1.4);
      return b;
    },
  },
  yelp: { n: 3, g: 0.8, make(r) { const d = r.range(0.5, 0.75), b = seconds(d + 0.1); voice(b, 0, d, { ...lizard(r, d, 170, 1.15), f0: [[0, 260], [d * 0.2, 340], [d, 120]] }, r, 1); return b; } },

  // ------------------------------------------------ men (see voices.ts)
  scream: { n: 7, g: 0.85, make: (r, i) => scream(r, i / 6) },
  whoa: { n: 6, g: 0.72, make: (r) => whoa(r) },
  seized: { n: 6, g: 0.85, make: (r) => seized(r) },
  shout: { n: 9, g: 0.6, make: (r) => shouting(r) },
  alarm: { n: 5, g: 0.85, make: (r, i) => alarm(r, i) },
  hurt: { n: 6, g: 0.55, make: (r) => hurt(r) },
  effort: { n: 4, g: 0.45, make: (r) => effort(r) },
  drown: { n: 6, g: 0.7, make: (r) => drowning(r) },
  gasp: { n: 4, g: 0.5, make: (r) => gasping(r) },
  mob: { n: 2, g: 0.6, make: (r) => mob(r) },
  bell: { n: 1, g: 0.34, make() { const b = seconds(2.6); const f = 742; const p: [number, number, number][] = [[f * 0.5, 0.8, 0.3], [f, 0.7, 1], [f * 1.19, 0.5, 0.5], [f * 2.01, 0.38, 0.6], [f * 2.98, 0.2, 0.35], [f * 4.12, 0.12, 0.25]]; modes(b, 0, p, 0.8); modes(b, 0.27, p, 0.65); return b; } },

  // ------------------------------------------------ sky
  thunder: {
    n: 3, g: 0.9,
    make(r, i) {
      const b = seconds(5), n = new Rumble(r), f = new Svf();
      if (i === 0) {
        noise(b, 0, r, { kind: 'hp', f: [1200, 600], a: 0.001, d: 0.05, g: 1 });
        for (let k = 0; k < 9; k++) noise(b, r.range(0, 0.35), r, { kind: 'bp', f: [r.range(900, 2600), 300], q: 0.6, a: 0.001, d: r.range(0.02, 0.07), g: 0.9 });
      }
      const rolls = Array.from({ length: 9 }, () => [r.range(0, 3.2), r.range(0.3, 0.9), r.range(0.4, 1)]);
      for (let k = 0; k < b.length; k++) {
        const t = k / SR;
        let e = 0;
        for (const [at, d, g] of rolls) e += ad(t - at, 0.06, d) * g;
        b[k] += f.run(n.next(), 90 + 260 * Math.exp(-t * 0.9), 0.7).lp * e * 1.6;
      }
      return b;
    },
  },

  // ------------------------------------------------ signs and interface
  horn: {
    n: 1, g: 0.62,
    make(r) {
      // A conch, blown from far below.
      const b = seconds(3.4);
      for (const [hz, g] of [[73.42, 1], [110, 0.6], [73.9, 0.7]] as const) {
        const f = new Svf();
        let ph = r.next();
        for (let i = 0; i < b.length; i++) {
          const t = i / SR;
          ph += (hz * (1 + 0.004 * Math.sin(t * 27) * Math.min(1, t)) * (1 - 0.06 * Math.exp(-t * 9))) / SR;
          const saw = 2 * (ph - Math.floor(ph)) - 1;
          const e = curve(t, [[0, 0], [0.22, 0.8], [1.3, 1], [2.1, 0.75], [3.3, 0]]);
          b[i] += f.run(saw, 180 + 1050 * e * e, 1.1).lp * e * g * 0.5;
        }
      }
      return b;
    },
  },
  calm: { n: 1, g: 0.5, make() { const b = seconds(4); [146.8, 220, 293.7, 349.2, 440, 659.3].forEach((f, i) => modes(b, i * 0.11, [[f, 0.9, 1], [f * 2.003, 0.5, 0.35], [f * 3.01, 0.25, 0.15]], 0.5)); return b; } },
  evolve: { n: 1, g: 0.62, make(r) { const b = seconds(2.6); bubbles(b, 0, 0.6, 30, r, 0.25, 300, 1500); [110, 146.8, 220, 293.7].forEach((f, i) => modes(b, i * 0.05, [[f, 0.7, 1], [f * 2, 0.4, 0.4], [f * 2.76, 0.2, 0.2]], 0.55)); thump(b, 0, 90, 44, 0.1, 0.4, 1.2, 0.01); return b; } },
  hover: { n: 3, g: 0.13, make(r) { const b = seconds(0.14); const f = r.range(520, 640); thump(b, 0, f, f * 1.7, 0.03, 0.018, 1, 0.003); return b; } },
  click: { n: 2, g: 0.36, make(r) { const b = seconds(0.3); thump(b, 0, 420, 880, 0.03, 0.022, 0.8, 0.003); thump(b, 0, 170, 90, 0.03, 0.05, 1); noise(b, 0, r, { kind: 'bp', f: [1400, 700], q: 1, a: 0.001, d: 0.012, g: 0.5 }); return b; } },
  back: { n: 1, g: 0.32, make() { const b = seconds(0.3); thump(b, 0, 760, 330, 0.04, 0.03, 0.8, 0.003); thump(b, 0, 130, 80, 0.03, 0.06, 0.8); return b; } },
  empty: { n: 1, g: 0.4, make() { const b = seconds(0.4); thump(b, 0, 140, 92, 0.04, 0.06, 1, 0.004); thump(b, 0.11, 124, 80, 0.04, 0.07, 0.9, 0.004); return b; } },

  // ------------------------------------------------ beds
  deep: {
    n: 1, g: 0.6, loop: true,
    make(r) {
      const b = seconds(15), n = new Rumble(r), f = new Svf(), h = new Svf();
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        const swell = 0.7 + 0.3 * Math.sin(t * 0.84) * Math.sin(t * 0.31 + 1);
        b[i] = f.run(n.next(), 120 + 60 * swell, 0.8).lp * 1.5 * swell + h.run(r.next() * 2 - 1, 420 + 160 * Math.sin(t * 0.42), 2.4).bp * 0.035;
      }
      // Something else, very far away.
      for (const [at, f0, f1] of [[2.6, 118, 164], [8.4, 172, 96]] as const) {
        let ph = 0;
        for (let i = 0; i < 3 * SR; i++) {
          const u = i / (3 * SR);
          ph += (6.2832 * glide(f0, f1, u) * (1 + 0.012 * Math.sin(u * 60))) / SR;
          b[Math.floor(at * SR) + i] += (Math.sin(ph) + 0.4 * Math.sin(2 * ph)) * bump(u) * 0.06;
        }
      }
      bubbles(b, 0.5, 13, 26, r, 0.05, 260, 900);
      return loopable(b, 2.5);
    },
  },
  surf: {
    n: 1, g: 0.5, loop: true,
    make(r) {
      const b = seconds(14.5), fs = [new Svf(), new Svf(), new Svf()], hi = new Svf();
      for (let i = 0; i < b.length; i++) {
        const t = i / SR, w = r.next() * 2 - 1;
        let y = 0;
        for (let k = 0; k < 3; k++) {
          const e = Math.pow(0.5 + 0.5 * Math.sin(t * (0.62 + k * 0.23) + k * 2.1), 2.2);
          y += fs[k].run(w, 260 + k * 330 + 500 * e, 0.7).bp * (0.25 + e) * (1 - k * 0.22);
        }
        b[i] = y * 0.8 + hi.run(w, 3600, 0.6).hp * 0.05 * (0.6 + 0.4 * Math.sin(t * 0.9));
      }
      return loopable(b, 2.5);
    },
  },
  wind: {
    n: 1, g: 0.5, loop: true,
    make(r) {
      const b = seconds(12.5), f = new Svf(), g = new Svf();
      for (let i = 0; i < b.length; i++) {
        const t = i / SR, w = r.next() * 2 - 1;
        const a = 0.5 + 0.5 * Math.sin(t * 0.7 + Math.sin(t * 0.37) * 2), c = 0.5 + 0.5 * Math.sin(t * 1.13 + 2);
        b[i] = f.run(w, 260 + 420 * a, 3.2).bp * (0.3 + 0.7 * a) + g.run(w, 700 + 500 * c, 6).bp * 0.35 * c;
      }
      return loopable(b, 2.5);
    },
  },
  rain: {
    n: 1, g: 0.32, loop: true,
    make(r) {
      const b = seconds(7), f = new Svf();
      for (let i = 0; i < b.length; i++) b[i] = f.run(r.next() * 2 - 1, 3200, 0.5).bp * 0.6 + (r.next() < 0.0011 ? r.range(-0.45, 0.45) : 0);
      return loopable(b, 1);
    },
  },

  // ------------------------------------------------ instruments (see music.ts)
  taiko: { n: 2, g: 1, make(r) { const b = seconds(1.5); thump(b, 0, 135, 66, 0.045, 0.27, 1.5, 0.002); thump(b, 0, 250, 132, 0.03, 0.12, 0.8); noise(b, 0, r, { kind: 'bp', f: [900, 300], s: 0.03, q: 0.8, a: 0.001, d: 0.05, g: 1.3 }); return b; } },
  tom: { n: 2, g: 1, make(r) { const b = seconds(0.9); thump(b, 0, 210, 112, 0.03, 0.14, 1.4); noise(b, 0, r, { kind: 'bp', f: [1700, 500], s: 0.02, q: 0.8, a: 0.001, d: 0.025, g: 0.9 }); return b; } },
  stick: { n: 2, g: 1, make(r) { const b = seconds(0.25); modes(b, 0, [[870, 0.018, 1], [1720, 0.012, 0.8], [2900, 0.008, 0.5]], 0.8); noise(b, 0, r, { kind: 'hp', f: [2600, 1800], a: 0.0005, d: 0.012, g: 0.6 }); return b; } },
  chug: {
    // Short low bow stroke on D2.
    n: 2, g: 1,
    make(r) {
      const b = seconds(0.75), f = new Svf(), body = [new Svf(), new Svf()];
      const p = [r.next(), r.next()];
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        let x = 0;
        for (let k = 0; k < 2; k++) {
          p[k] += (73.42 * (1 + (k ? 0.0035 : -0.0035)) * (1 + 0.012 * Math.exp(-t * 40))) / SR;
          x += 2 * (p[k] - Math.floor(p[k])) - 1;
        }
        x = x * 0.5 + (r.next() * 2 - 1) * 0.22 * Math.exp(-t * 18);
        const e = ad(t, 0.012, 0.15);
        const y = f.run(x, 380 + 2300 * Math.exp(-t * 13), 0.9).lp;
        b[i] = (y + body[0].run(x, 235, 4).bp * 0.5 + body[1].run(x, 480, 5).bp * 0.35) * e;
      }
      return b;
    },
  },
  reed: {
    // Concertina on D4: two reeds that almost agree.
    n: 1, g: 1,
    make() {
      const b = seconds(3.2);
      for (const [cents, g] of [[-5, 1], [6, 0.8]] as const) {
        const f0 = 293.66 * Math.pow(2, cents / 1200);
        for (let h = 1; h <= 14; h++) {
          const a = (h % 2 ? 1 : 0.55) / Math.pow(h, 1.05) * (h > 3 && h < 8 ? 1.5 : 1) * g;
          const w = (6.2832 * f0 * h) / SR;
          for (let i = 0; i < b.length; i++) b[i] += Math.sin(w * i + h * 1.7) * a;
        }
      }
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        b[i] *= Math.min(1, t / 0.07) * (0.93 + 0.07 * Math.sin(t * 34)) * curve(t, [[0, 0.6], [0.2, 1], [2.6, 0.85], [3.15, 0]]);
      }
      return b;
    },
  },
  choir: {
    // Men on an open "oh", D3.
    n: 1, g: 1,
    make(r) {
      const b = seconds(5.6);
      for (let v = 0; v < 5; v++) {
        const p = 146.83 * Math.pow(2, r.range(-9, 9) / 1200), k = r.range(0.93, 1.07);
        voice(b, r.range(0, 0.12), 5.4, {
          f0: [[0, p * 0.985], [0.3, p], [2.5, p * 1.003], [5.4, p * 0.997]],
          formants: [{ f: [[0, 390 * k], [5.4, 430 * k]], q: 7, g: 1 }, { f: [[0, 790 * k], [5.4, 820 * k]], q: 9, g: 0.55 }, { f: [[0, 2500 * k], [5.4, 2500 * k]], q: 12, g: 0.16 }],
          env: [[0, 0], [0.7, 0.9], [2.6, 1], [4.4, 0.8], [5.4, 0]], jitter: 0.012, sub: 0, breath: 0.1, drive: 0.9,
        }, r, 0.4);
      }
      return b;
    },
  },
  cello: {
    // Long low bow, D2.
    n: 1, g: 1,
    make(r) {
      const b = seconds(5.6), f = new Svf(), body = [new Svf(), new Svf(), new Svf()];
      const p = [r.next(), r.next(), r.next()];
      for (let i = 0; i < b.length; i++) {
        const t = i / SR;
        const vib = 1 + 0.0035 * Math.sin(t * 31) * Math.min(1, t / 1.2);
        let x = 0;
        for (let k = 0; k < 3; k++) {
          p[k] += (73.42 * vib * (1 + (k - 1) * 0.003)) / SR;
          x += 2 * (p[k] - Math.floor(p[k])) - 1;
        }
        x = x / 3 + (r.next() * 2 - 1) * 0.03;
        const e = curve(t, [[0, 0], [0.5, 0.85], [2.4, 1], [4.2, 0.8], [5.5, 0]]);
        b[i] = (f.run(x, 260 + 640 * e, 0.8).lp + body[0].run(x, 215, 5).bp * 0.5 + body[1].run(x, 440, 6).bp * 0.4 + body[2].run(x, 1100, 6).bp * 0.12) * e;
      }
      return b;
    },
  },
  pluck: { n: 1, g: 1, make(r) { const b = seconds(2.4); string(b, 0, 293.66, 2, 0.5, 1, r); return b; } },
} satisfies Record<string, Recipe>;

export type SoundId = keyof typeof RECIPES;
export const SOUND_IDS = Object.keys(RECIPES) as SoundId[];

export function render(id: SoundId, i: number): Buf {
  const q: Recipe = RECIPES[id];
  let h = 2166136261;
  for (const c of `${id}${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const b = q.make(new RNG(h >>> 0), i);
  if (!q.loop) return normalize(b, 0.24, q.drive);
  // Loops are level-matched by loudness rather than peak, and must not be faded at the ends.
  let e = 0;
  for (let k = 0; k < b.length; k++) e += b[k] * b[k];
  const g = 0.16 / Math.sqrt(e / b.length + 1e-9);
  for (let k = 0; k < b.length; k++) b[k] *= g;
  return b;
}

/** Dark, wide tail for the open deep. A convolver insists on the rate of the context it runs in. */
export function impulse(dur: number, r: RNG, rate: number): [Buf, Buf] {
  const make = (): Buf => {
    const b = new Float32Array(Math.ceil(dur * rate)), f = new Svf();
    for (let i = 0; i < b.length; i++) {
      const t = i / rate;
      b[i] = f.run(r.next() * 2 - 1, ((240 + 3600 * Math.exp(-t * 2.2)) * SR) / rate, 0.7).lp * Math.exp(-t * (6.9 / dur)) * Math.min(1, t / 0.018);
    }
    return b;
  };
  return [make(), make()];
}
