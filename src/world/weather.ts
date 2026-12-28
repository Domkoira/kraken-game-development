/**
 * Time of day and weather. Each act of the run has its own light, sea and sky, and every parameter
 * cross-fades, so progress is felt as the world turning against you.
 */
import { Color, Vector3 } from 'three';
import { clamp, damp, DEG, lerp } from '../core/math';

export interface Mood {
  sunAz: number;
  sunEl: number;
  sun: Color;
  sunPower: number;
  skyTop: Color;
  fog: Color;
  fogSun: Color;
  airDensity: number;
  shallow: Color;
  deep: Color;
  waterDensity: number;
  hemiSky: Color;
  hemiGround: Color;
  hemiPower: number;
  sea: number;
  cloud: number;
  cloudDark: number;
  stars: number;
  disc: number;
  /** How hard the sun, or whatever is left of it, glitters on the swell. */
  glint: number;
  rain: number;
  lightning: number;
  exposure: number;
  /** How far eyes adapt under water: in foul light the deep would otherwise swallow its hunters. */
  gloom: number;
  bloom: number;
  rays: number;
  caustics: number;
  tint: Color;
  saturation: number;
}

const c = (hex: number): Color => new Color(hex);

const base: Mood = {
  sunAz: 214, sunEl: 21, sun: c(0xffdba8), sunPower: 3.3,
  skyTop: c(0x1f5f9e), fog: c(0x93b9c9), fogSun: c(0xffbd72), airDensity: 0.00105,
  shallow: c(0x1b8fb0), deep: c(0x052a4e), waterDensity: 0.0108,
  hemiSky: c(0xbfe0ea), hemiGround: c(0x24505a), hemiPower: 1.25,
  sea: 0.62, cloud: 0.42, cloudDark: 0.1, stars: 0, disc: 1, glint: 0.8, rain: 0, lightning: 0,
  exposure: 1.0, gloom: 0, bloom: 0.5, rays: 0.55, caustics: 1, tint: c(0xffffff), saturation: 1.08,
};

export const MOODS = {
  /** Late golden light: a calm sea that has not met you yet. */
  golden: base,
  /** High pale noon with a stiff wind. */
  trade: {
    ...base, sunAz: 170, sunEl: 46, sun: c(0xfff1d6), sunPower: 3.5, skyTop: c(0x2a76b8), fog: c(0xb4d2dc), fogSun: c(0xe8eee4),
    shallow: c(0x1d9cc0), deep: c(0x06325a), sea: 0.92, cloud: 0.5, glint: 0.9, hemiPower: 1.4, exposure: 0.95,
  },
  /** Red sails, red sky. */
  crimson: {
    ...base, sunAz: 238, sunEl: 8, sun: c(0xff8a4a), sunPower: 3.4, skyTop: c(0x3a3560), fog: c(0xb87a6c), fogSun: c(0xff8d4e),
    airDensity: 0.0015, shallow: c(0x2b7f9c), deep: c(0x101f44), hemiSky: c(0xd9a9a0), hemiGround: c(0x283a52), hemiPower: 1.15,
    sea: 1.05, cloud: 0.62, cloudDark: 0.38, glint: 1, exposure: 1.04, gloom: 0.28, bloom: 0.6, rays: 0.75,
  },
  /** Storm: black swell, rain, lightning. */
  storm: {
    ...base, sunAz: 200, sunEl: 32, sun: c(0xbfd2dd), sunPower: 1.7, skyTop: c(0x26363f), fog: c(0x66797f), fogSun: c(0x8fa3a5),
    airDensity: 0.0027, shallow: c(0x1c7690), deep: c(0x05203a), waterDensity: 0.0118, hemiSky: c(0x9fb9c0), hemiGround: c(0x1d3b44),
    hemiPower: 1.5, sea: 1.85, cloud: 1, cloudDark: 0.85, disc: 0, glint: 0.12, rain: 1, lightning: 1, exposure: 1.1, gloom: 0.42, bloom: 0.55, rays: 0.25,
    caustics: 0.55, saturation: 0.92,
  },
  /** Moonlight. The hunter of the deep comes out. The sky stays pale enough to draw black rigging against. */
  moon: {
    ...base, sunAz: 150, sunEl: 34, sun: c(0xa9cdf5), sunPower: 2.3, skyTop: c(0x1d3759), fog: c(0x2b4a5e), fogSun: c(0x6f93b0),
    airDensity: 0.0013, shallow: c(0x1b7a9c), deep: c(0x041a38), waterDensity: 0.0108, hemiSky: c(0x7fa6c9), hemiGround: c(0x143044),
    hemiPower: 1.5, sea: 0.95, cloud: 0.4, cloudDark: 0.5, stars: 1, glint: 0.6, exposure: 1.22, gloom: 0.3, bloom: 0.75, rays: 0.5, caustics: 0.9, saturation: 1.05,
  },
  /** The dread fleet arrives under a bleeding dawn. */
  blood: {
    ...base, sunAz: 196, sunEl: 11, sun: c(0xff8450), sunPower: 3.3, skyTop: c(0x2d2740), fog: c(0x8a5a58), fogSun: c(0xff8652),
    airDensity: 0.0019, shallow: c(0x286f8a), deep: c(0x101a38), hemiSky: c(0xc98f8a), hemiGround: c(0x24303f), hemiPower: 1.3,
    sea: 1.55, cloud: 0.8, cloudDark: 0.62, glint: 1, rain: 0.25, lightning: 0.45, exposure: 1.1, gloom: 0.32, bloom: 0.6, rays: 0.8, caustics: 0.8, saturation: 0.98,
  },
} satisfies Record<string, Mood>;

export type MoodName = keyof typeof MOODS;

const cloneMood = (m: Mood): Mood => {
  const o = { ...m } as Record<string, unknown>;
  for (const k of Object.keys(o)) if (o[k] instanceof Color) o[k] = (o[k] as Color).clone();
  return o as unknown as Mood;
};

/** Smoothly blended current conditions. */
export class Weather {
  readonly now: Mood = cloneMood(MOODS.golden);
  private from: Mood = cloneMood(MOODS.golden);
  private to: Mood = MOODS.golden;
  private t = 1;
  private dur = 1;
  readonly sunDir = new Vector3();
  name: MoodName = 'golden';

  constructor() {
    this.apply(1);
  }

  set(name: MoodName, seconds: number): void {
    this.name = name;
    this.to = MOODS[name];
    this.from = cloneMood(this.now);
    this.dur = Math.max(seconds, 0.001);
    this.t = seconds <= 0 ? 1 : 0;
    if (seconds <= 0) this.apply(1);
  }

  update(dt: number): void {
    if (this.t >= 1) return;
    this.t = clamp(this.t + dt / this.dur, 0, 1);
    this.apply(this.t * this.t * (3 - 2 * this.t));
  }

  private apply(k: number): void {
    const n = this.now as unknown as Record<string, unknown>;
    const a = this.from as unknown as Record<string, unknown>;
    const b = this.to as unknown as Record<string, unknown>;
    for (const key of Object.keys(n)) {
      const v = n[key];
      if (v instanceof Color) v.lerpColors(a[key] as Color, b[key] as Color, k);
      else n[key] = lerp(a[key] as number, b[key] as number, k);
    }
    const az = this.now.sunAz * DEG, el = this.now.sunEl * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  }
}

/** Lightning: random strikes with a fast double flicker. */
export class Lightning {
  level = 0;
  private wait = 6;
  private flickers: number[] = [];

  update(dt: number, rate: number, rand: () => number, onStrike: (near: number) => void): void {
    this.level = damp(this.level, 0, 7, dt);
    if (rate < 0.05) return;
    this.wait -= dt * rate;
    if (this.wait <= 0) {
      this.wait = 5 + rand() * 11;
      this.flickers = [0, 0.09 + rand() * 0.06, 0.22 + rand() * 0.15];
      onStrike(rand());
    }
    for (let i = this.flickers.length - 1; i >= 0; i--) {
      this.flickers[i] -= dt;
      if (this.flickers[i] <= 0) {
        this.level = Math.max(this.level, 0.55 + rand() * 0.6);
        this.flickers.splice(i, 1);
      }
    }
  }
}
