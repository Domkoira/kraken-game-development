/**
 * An adaptive score in 6/8, played by a small synthetic crew: bowed bass, frame drums, a
 * concertina, plucked strings and a choir of drowned men. Danger decides who plays; changes
 * happen on bar lines, so the music turns with the fight without ever stumbling.
 */
import { clamp, damp } from '../core/math';
import type { SoundId } from './sounds';

type Chord = readonly [root: number, minor: boolean];
const m = (r: number): Chord => [r, true];
const M = (r: number): Chord => [r, false];

/** Semitones above D. */
const CALM: Chord[] = [m(0), m(0), M(-4), M(-2), m(0), m(5), M(-4), M(-5)];
const HUNT: Chord[] = [m(0), M(3), M(-2), m(5), M(-4), m(5), M(-5), M(-5)];
const DREAD: Chord[] = [m(0), M(1), m(0), M(1), m(-2), M(-4), M(-5), M(-5)];

/** [semitones above D4, eighths], one row per bar. */
const TUNE: (readonly [number, number])[][] = [
  [[0, 3], [3, 2], [2, 1]],
  [[7, 4], [5, 1], [3, 1]],
  [[3, 2], [5, 1], [8, 3]],
  [[5, 3], [2, 3]],
  [[3, 2], [2, 1], [0, 3]],
  [[8, 2], [7, 1], [5, 3]],
  [[3, 1], [5, 1], [3, 1], [0, 3]],
  [[-1, 4], [2, 2]],
];

const OSTINATO = [[0, 0, 7, 0, 0, 7], [0, 0, 12, 0, 7, 0], [0, 12, 0, 7, 0, 3]];
const ACCENT = [1, 0.5, 0.62, 0.88, 0.5, 0.66];

export interface MusicMood {
  /** 0 still water .. 1 all hands. */
  level: number;
  /** 0..1: lying hidden, with prey close by. */
  stalk: number;
  boss: boolean;
  title: boolean;
  silent: boolean;
}

export type PlayNote = (id: SoundId, when: number, opts: { semi?: number; g: number; dur?: number; attack?: number; pan?: number }) => void;

export class Music {
  readonly mood: MusicMood = { level: 0, stalk: 0, boss: false, title: true, silent: false };
  private level = 0;
  private next = 0;
  private step = 0;
  private bar = 0;
  private phrase = 0;
  private prog = CALM;
  /** Level as heard: only changes on bar lines. */
  private heard = 0;
  private eighth = 0.36;
  private quiet = false;
  private hush = false;

  constructor(private readonly play: PlayNote) {}

  restart(now: number): void {
    this.next = now + 0.15;
    this.step = this.bar = this.phrase = 0;
    this.level = this.heard = 0;
  }

  frame(now: number, dt: number): void {
    const { mood } = this;
    this.level = damp(this.level, mood.level, mood.level > this.level ? 1.1 : 0.22, dt);
    // Coming back from a suspended context: skip what was missed.
    if (this.next < now - 0.3) this.next = now + 0.05;
    while (this.next < now + 0.22) {
      if (this.step === 0) this.turn();
      if (!this.quiet) this.sound(this.next);
      this.next += this.eighth;
      if (++this.step === 6) {
        this.step = 0;
        if (++this.bar === 8) {
          this.bar = 0;
          this.phrase++;
        }
      }
    }
  }

  /** Decisions taken at the start of each bar. */
  private turn(): void {
    const { mood } = this;
    this.quiet = mood.silent;
    this.hush = !mood.title && mood.stalk > 0.45;
    this.heard = mood.title ? 0.12 : this.level;
    if (this.bar === 0) this.prog = mood.boss ? DREAD : this.heard > 0.5 ? HUNT : CALM;
    const bpm = mood.title ? 46 : mood.boss ? 90 : 54 + 32 * clamp(this.heard * 1.35 - 0.2, 0, 1);
    this.eighth += (60 / bpm / 3 - this.eighth) * (this.phrase === 0 && this.bar === 0 ? 1 : 0.6);
  }

  private sound(at: number): void {
    const { step: s, bar, phrase, heard: v, mood, play } = this;
    const [root, minor] = this.prog[bar];
    const third = minor ? 3 : 4;
    const barLen = this.eighth * 6;
    const { boss, title } = mood;

    // The band holds its breath with you: a drone, a slow heart, and one note that ought not to be there.
    if (this.hush) {
      if (s === 0 && bar % 2 === 0) play('cello', at, { g: 0.32, dur: barLen * 2, attack: 0.25 });
      if (s === 0 && bar % 4 === 2) play('cello', at, { semi: 13, g: 0.075, dur: barLen * 2, attack: 1.1, pan: 0.4 });
      if (s < 2) play('taiko', at, { semi: -5, g: s ? 0.24 : 0.38 });
      return;
    }

    // Bowed bass holds the floor.
    if (s === 0 && (bar % 2 === 0 || this.prog[bar - 1][0] !== root)) {
      const dur = barLen * (this.prog[(bar + 1) % 8][0] === root ? 2 : 1);
      play('cello', at, { semi: root, g: 0.34 + v * 0.12, dur, attack: 0.05 });
      if (v > 0.25 || title) play('cello', at, { semi: root + 7, g: 0.15 + v * 0.08, dur, attack: 0.1, pan: 0.3 });
    }

    // Plucked figure for still water.
    if (v < 0.5) {
      const fig = [root, null, root + 7, root + 12, null, root + 12 + third][s];
      if (fig !== null) play('pluck', at, { semi: fig, g: (0.36 - v * 0.3) * (s === 0 ? 1 : 0.7), pan: s < 3 ? -0.35 : 0.35 });
      if (title && s === 0 && bar % 4 === 0) play('pluck', at, { semi: root + 24, g: 0.12, pan: 0.5 });
    }

    // The tune, every other phrase, or whenever the fight peaks.
    const sing = title ? phrase % 2 === 1 : boss ? phrase % 2 === 1 : v < 0.3 ? phrase % 3 === 2 : v > 0.72 && phrase % 2 === 1;
    if (sing && this.prog !== HUNT) {
      let t = 0;
      for (const [n, d] of TUNE[bar]) {
        if (t === s && !(this.prog === DREAD && bar > 0 && bar < 5 && bar % 2 === 1)) {
          play('reed', at, { semi: boss ? n - 12 : n, g: title ? 0.17 : 0.2, dur: d * this.eighth * 0.96, attack: 0.03, pan: -0.15 });
        }
        t += d;
      }
    }

    // Drowned men.
    if (s === 0 && bar % 2 === 0 && (boss || v > 0.62 || (title && phrase % 2 === 0))) {
      const g = (title ? 0.12 : 0.2) * (boss ? 1.25 : 1), dur = barLen * 2;
      play('choir', at, { semi: root, g, dur, attack: 0.4, pan: -0.3 });
      play('choir', at, { semi: root + 7, g: g * 0.8, dur, attack: 0.5, pan: 0.3 });
      if (boss) play('choir', at, { semi: root + third + 12, g: g * 0.5, dur, attack: 0.5 });
    }
    if (title) return;

    // Short bows drive the hunt.
    if (v > 0.32) {
      const pat = OSTINATO[boss ? 2 : (phrase + (bar >> 2)) % 2];
      const n = pat[s] === 3 ? third : pat[s];
      play('chug', at, { semi: root + n, g: 0.34 * ACCENT[s] * clamp((v - 0.22) * 2.4, 0, 1), pan: -0.2 });
      if (v > 0.6) play('chug', at, { semi: root + n + 12, g: 0.17 * ACCENT[s], pan: 0.3 });
    }

    // Drums.
    const last = bar === 7;
    if (v > 0.24) {
      const k = clamp((v - 0.1) * 1.5, 0, 1);
      const hit = v > 0.55 ? [1, 0, 0.5, 0.85, 0, 0.55][s] : [1, 0, 0, 0.7, 0, 0][s];
      if (last && v > 0.45) play('taiko', at, { semi: s, g: (0.3 + s * 0.09) * k, pan: s % 2 ? 0.25 : -0.25 });
      else if (hit) play('taiko', at, { g: 0.62 * hit * k, semi: s === 3 ? 2 : 0 });
    }
    if (v > 0.5 && !last && [0, 0.5, 0, 0, 0.55, 0.8][s]) play('tom', at, { g: 0.26 * [0, 0.5, 0, 0, 0.55, 0.8][s], semi: s === 5 ? 3 : 0, pan: 0.35 });
    if (v > 0.68) play('stick', at, { g: 0.12 * (s % 3 === 0 ? 1 : 0.55), pan: -0.4 });
  }

  /** Final chord of a run. */
  sting(now: number, won: boolean): void {
    const at = now + 0.05;
    this.mood.silent = true;
    this.quiet = true;
    const notes = won ? [0, 7, 12, 16] : [0, 7, 12, 15];
    notes.forEach((n, i) => {
      this.play('choir', at + i * 0.09, { semi: n, g: 0.24, dur: 5.2, attack: 0.3, pan: (i - 1.5) * 0.3 });
      this.play('cello', at, { semi: n, g: 0.16, dur: 5, attack: 0.05 });
    });
    this.play('taiko', at, { g: 0.9 });
    if (won) [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => this.play('pluck', at + 0.3 + i * 0.14, { semi: n, g: 0.3, pan: (i - 3) * 0.15 }));
  }
}
