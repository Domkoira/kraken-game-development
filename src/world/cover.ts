/**
 * What there is to blend into round a point under water: how close it is, what it is made of and what colours it
 * has. The skin and the lookouts both work from this, so whatever looks hidden is hidden.
 */
import { Color, Vector3, Vector4 } from 'three';
import { saturate, smoothstep } from '../core/math';
import type { Props } from './props';
import { floorTint, type Terrain } from './terrain';

export type Ground = 'sand' | 'rock' | 'dark' | 'wreck';

/** The centre of the body rests about five metres above whatever it lies on. */
const TOUCH = 7, AWAY = 25;
const STONE = new Color(0x59666d), CLEFT = new Color(0x39464d), MOSS = new Color(0x55805a);
const TIMBER = new Color(0x6b6454), SEAM = new Color(0x2f2b22), ALGAE = new Color(0x2c4d21);

const tint = { c: new Color(), sand: 0, rock: 0, weed: 0, dark: 0 };
const C = new Color();
const N = new Vector3();

export class Cover {
  /** 0 open water .. 1 lying against something. */
  near = 0;
  /** Metres from the body to the sea bed. */
  gap = 99;
  kind: Ground = 'sand';
  /** Shares of sand, stone, deep dark stone and old timber in what is near. They add up to 1. */
  readonly mix = new Vector4(1, 0, 0, 0);
  /** Its colour, the colour of its hollows, and that of what grows on it. */
  readonly hide = new Color(0x888888);
  readonly mottle = new Color(0x444444);
  readonly growth = new Color(0x4f7a52);
  /** How much grows on it, 0..1. */
  moss = 0;

  constructor(private readonly terrain: Terrain, private readonly props: Props) {}

  look(p: Vector3): void {
    const { terrain, mix } = this;
    this.gap = p.y - terrain.height(p.x, p.z);
    const floor = 1 - smoothstep(TOUCH, AWAY, this.gap);
    let sand = 0, rock = 0, dark = 0, weed = 0;
    this.hide.setRGB(0, 0, 0);
    // The ground the arms lie on, not only what is right underneath.
    for (let i = 0; i < 7; i++) {
      const a = i * 1.0472, r = i ? 11 : 0;
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      floorTint(x, terrain.height(x, z), z, 1 - terrain.normal(x, z, N).y, tint);
      this.hide.add(tint.c);
      sand += tint.sand / 7;
      rock += tint.rock / 7;
      dark += tint.dark / 7;
      weed += tint.weed / 7;
    }
    this.hide.multiplyScalar(1 / 7);
    let stone = 0, wood = 0;
    for (const o of this.props.solids) {
      const reach = o.r + AWAY;
      const d2 = o.c.distanceToSquared(p);
      if (d2 > reach * reach) continue;
      const k = 1 - smoothstep(4.5, 18, Math.sqrt(d2) - o.r);
      if (o.wood) wood = Math.max(wood, k);
      else stone = Math.max(stone, k);
    }
    this.near = Math.max(floor, stone, wood);
    const all = floor + stone * 1.6 + wood * 2.2 || 1;
    const f = floor / all, s = (stone * 1.6) / all, w = (wood * 2.2) / all;
    mix.set(sand * f, rock * f + s, dark * f, w);
    mix.multiplyScalar(1 / (mix.x + mix.y + mix.z + mix.w || 1));
    this.hide.multiplyScalar(f || (s + w ? 0 : 1)).add(C.copy(STONE).multiplyScalar(s)).add(C.copy(TIMBER).multiplyScalar(w));
    this.mottle.copy(this.hide).multiplyScalar(0.58).lerp(CLEFT, mix.y * 0.7).lerp(SEAM, mix.w * 0.85);
    this.growth.copy(MOSS).lerp(ALGAE, mix.w);
    this.moss = saturate(weed * f * 1.3 + s * 0.45 + w * 0.75);
    const { x, y, z, w: t } = mix;
    this.kind = t > 0.4 ? 'wreck' : y > Math.max(x, z) ? 'rock' : z > x ? 'dark' : 'sand';
  }
}
