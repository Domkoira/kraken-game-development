/**
 * The Kraken's territory: a drowned caldera. The floor is baked to a height grid once; rendering
 * and collision read the same grid.
 */
import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { fbm3, ridged3 } from '../core/noise';
import { clamp, lerp, smoothstep } from '../core/math';
import { inMedium } from '../render/medium';

/** Radius the player may roam freely. */
export const ARENA_R = 235;
const EXTENT = 470;
const RES = 220;

/** The Maw: a pit near the centre, the Kraken's lair and the place it is reborn. */
export const MAW = { x: 18, z: -34, r: 46 };

function shape(x: number, z: number): number {
  const r = Math.hypot(x, z);
  let h = -56 + fbm3(x * 0.0075 + 3.1, 1.7, z * 0.0075 - 8.2, 4) * 17;
  const crest = ridged3(x * 0.011 + 40, 5.5, z * 0.011 - 12, 4);
  h += Math.pow(crest, 2.4) * 25 * smoothstep(40, 130, r);
  h += fbm3(x * 0.05, 9.1, z * 0.05, 3) * 2.1;
  const dx = x - MAW.x, dz = z - MAW.z;
  const wob = 1 + fbm3(x * 0.03, 2.2, z * 0.03, 2) * 0.35;
  h -= 34 * Math.exp(-(dx * dx + dz * dz) / (MAW.r * MAW.r * wob));
  const rim = smoothstep(ARENA_R - 42, ARENA_R + 38, r);
  h = lerp(h, -17 + fbm3(x * 0.02, 4.4, z * 0.02, 3) * 9, rim);
  h -= smoothstep(ARENA_R + 65, ARENA_R + 190, r) * 62;
  return h;
}

const SAND = new Color(0xc9b48a), ROCK = new Color(0x55616a), WEED = new Color(0x4f7a52), DARK = new Color(0x3d5360);

/** What the sea bed is made of at a point, and the colour that gives it. `slope` is 0 on the flat. */
export function floorTint(x: number, y: number, z: number, slope: number, out: { c: Color; sand: number; rock: number; weed: number; dark: number }): void {
  const n = fbm3(x * 0.035, 7, z * 0.035, 3);
  const rock = smoothstep(0.05, 0.2, slope + n * 0.07);
  out.weed = smoothstep(0.08, 0.42, n) * 0.55 * smoothstep(-70, -40, y);
  out.dark = smoothstep(-66, -92, y) * 0.75;
  out.sand = (1 - rock) * (1 - out.dark);
  out.rock = rock * (1 - out.dark);
  out.c.copy(SAND).lerp(ROCK, rock).lerp(WEED, out.weed).lerp(DARK, out.dark);
}

export class Terrain {
  readonly mesh: Mesh;
  private readonly grid = new Float32Array((RES + 1) * (RES + 1));

  constructor() {
    const step = (EXTENT * 2) / RES;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j <= RES; j++) {
      for (let i = 0; i <= RES; i++) {
        const x = -EXTENT + i * step, z = -EXTENT + j * step;
        const y = shape(x, z);
        this.grid[j * (RES + 1) + i] = y;
        pos.push(x, y, z);
      }
    }
    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) {
        const a = j * (RES + 1) + i, b = a + 1, c = a + RES + 1, d = c + 1;
        if ((i + j) & 1) idx.push(a, c, b, b, c, d);
        else idx.push(a, c, d, a, d, b);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nrm = g.getAttribute('normal');
    const tint = { c: new Color(), sand: 0, rock: 0, weed: 0, dark: 0 };
    for (let k = 0; k < nrm.count; k++) {
      floorTint(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2], 1 - nrm.getY(k), tint);
      col.push(tint.c.r, tint.c.g, tint.c.b);
    }
    g.setAttribute('color', new Float32BufferAttribute(col, 3));

    const mat = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 }), {
      key: 'floor',
      fColor: /* glsl */ `
        float fs = texture2D(uPattern, vKW.xz * 0.021).b;
        float fg = texture2D(uPattern, vKW.xz * 0.17).a;
        float rip = sin((vKW.x * 0.8 + vKW.z * 0.5) * 1.5 + fs * 11.0) * 0.5 + 0.5;
        diffuseColor.rgb *= 0.62 + fs * 0.5 + fg * 0.2 + rip * 0.09;`,
      fNormal: /* glsl */ `
        {
          float e = 1.2;
          float h0 = texture2D(uPattern, vKW.xz * 0.05).b;
          float hx = texture2D(uPattern, (vKW.xz + vec2(e, 0.0)) * 0.05).b;
          float hz = texture2D(uPattern, (vKW.xz + vec2(0.0, e)) * 0.05).b;
          vec3 bump = (viewMatrix * vec4(h0 - hx, 0.0, h0 - hz, 0.0)).xyz;
          normal = normalize(normal + bump * 2.6);
        }`,
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.receiveShadow = true;
  }

  /** Floor height by bilinear lookup. */
  height(x: number, z: number): number {
    const s = RES / (EXTENT * 2);
    const fx = clamp((x + EXTENT) * s, 0, RES - 0.001), fz = clamp((z + EXTENT) * s, 0, RES - 0.001);
    const i = fx | 0, j = fz | 0;
    const u = fx - i, v = fz - j;
    const w = RES + 1;
    const g = this.grid;
    const a = g[j * w + i], b = g[j * w + i + 1], c = g[(j + 1) * w + i], d = g[(j + 1) * w + i + 1];
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }

  normal(x: number, z: number, out: Vector3): Vector3 {
    const e = 2.5;
    return out
      .set(this.height(x - e, z) - this.height(x + e, z), 2 * e, this.height(x, z - e) - this.height(x, z + e))
      .normalize();
  }
}
