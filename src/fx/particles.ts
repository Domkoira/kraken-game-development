/**
 * One pooled billboard system for every sprite effect. Simulation runs on flat arrays; rendering is
 * two instanced draws that split particles by side of the water so they sort correctly against the
 * translucent sea. Premultiplied blending lets additive fire and opaque smoke share a draw call.
 */
import {
  Color, CustomBlending, DynamicDrawUsage, Float32BufferAttribute, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, type Texture, Vector3,
} from 'three';
import { MEDIUM_FUNCS, MEDIUM_PARS, U } from '../render/medium';
import { seaHeight, WAVES_GLSL } from '../world/waves';

export const Sprite = { Soft: 0, Smoke: 1, Bubble: 2, Drop: 3, Spark: 4, Ring: 5, Foam: 6, Ink: 7 } as const;
/** How a particle moves and dies. */
export const Mode = { Air: 0, Bubble: 1, Spray: 2, Float: 3, Water: 4 } as const;

export interface ParticleSpec {
  sprite: number;
  mode: number;
  life: number;
  size0: number;
  size1: number;
  color: Color;
  alpha: number;
  /** 0 = normal alpha blending, 1 = additive. */
  add: number;
  /** 1 = receives scene light, 0 = self-luminous. */
  lit: number;
  gravity: number;
  drag: number;
  spin: number;
  /** Velocity stretch factor, 0 for camera-facing sprites. */
  stretch: number;
  /** Fraction of life spent fading in. */
  fadeIn: number;
}

export const spec = (o: Partial<ParticleSpec> & { sprite: number }): ParticleSpec => ({
  mode: Mode.Air, life: 1, size0: 1, size1: 1, color: new Color(1, 1, 1), alpha: 1, add: 0, lit: 1, gravity: 0, drag: 0, spin: 0,
  stretch: 0, fadeIn: 0.05, ...o,
});

const MAX = 3600;
const F = 19; // floats per particle in the simulation array

export class Particles {
  readonly group = new Group();
  private readonly d = new Float32Array(MAX * F);
  private count = 0;
  private budget = MAX;
  private readonly aPos = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly aCol = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly aVel = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly aMisc = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly geo = new InstancedBufferGeometry();
  private readonly modes = new Uint8Array(MAX);
  private readonly sprites = new Uint8Array(MAX);

  constructor(atlas: Texture) {
    this.geo.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    for (const a of [this.aPos, this.aCol, this.aVel, this.aMisc]) a.setUsage(DynamicDrawUsage);
    this.geo.setAttribute('aPos', this.aPos);
    this.geo.setAttribute('aCol', this.aCol);
    this.geo.setAttribute('aVel', this.aVel);
    this.geo.setAttribute('aMisc', this.aMisc);
    this.geo.instanceCount = 0;
    // Far side of the water draws before the ocean (renderOrder 10), camera side after it.
    for (const [near, order] of [[0, 5], [1, 20]] as const) {
      const m = new Mesh(this.geo, material(atlas, near));
      m.frustumCulled = false;
      m.renderOrder = order;
      this.group.add(m);
    }
  }

  setDetail(k: number): void {
    this.budget = Math.round(MAX * k);
  }

  get live(): number {
    return this.count;
  }

  emit(s: ParticleSpec, p: Vector3, vx: number, vy: number, vz: number, scale = 1, rot = Math.random() * 6.28): void {
    if (this.count >= this.budget) return;
    const i = this.count++;
    const o = i * F;
    const d = this.d;
    d[o] = p.x; d[o + 1] = p.y; d[o + 2] = p.z;
    d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = 0; d[o + 7] = s.life;
    d[o + 8] = s.size0 * scale; d[o + 9] = s.size1 * scale;
    d[o + 10] = rot; d[o + 11] = s.spin;
    d[o + 12] = s.gravity; d[o + 13] = s.drag;
    d[o + 14] = s.alpha; d[o + 15] = s.fadeIn;
    d[o + 16] = s.add; d[o + 17] = s.lit; d[o + 18] = s.stretch;
    this.modes[i] = s.mode;
    this.sprites[i] = s.sprite;
    const c = i * 4;
    this.aCol.array[c] = s.color.r;
    this.aCol.array[c + 1] = s.color.g;
    this.aCol.array[c + 2] = s.color.b;
  }

  /** Override the lifetime of the most recently emitted particle. */
  lifeLast(seconds: number): void {
    if (this.count) this.d[(this.count - 1) * F + 7] = seconds;
  }

  /** Change the tint of the most recently emitted particle. */
  tintLast(r: number, g: number, b: number): void {
    if (this.count === 0) return;
    const c = (this.count - 1) * 4;
    this.aCol.array[c] = r;
    this.aCol.array[c + 1] = g;
    this.aCol.array[c + 2] = b;
  }

  clear(): void {
    this.count = 0;
    this.geo.instanceCount = 0;
  }

  private kill(i: number): void {
    const l = --this.count;
    if (i === l) return;
    this.d.copyWithin(i * F, l * F, l * F + F);
    this.modes[i] = this.modes[l];
    this.sprites[i] = this.sprites[l];
    const c = this.aCol.array as Float32Array;
    c.copyWithin(i * 4, l * 4, l * 4 + 4);
  }

  update(dt: number): void {
    const d = this.d;
    const pos = this.aPos.array as Float32Array, col = this.aCol.array as Float32Array;
    const vel = this.aVel.array as Float32Array, misc = this.aMisc.array as Float32Array;
    for (let i = this.count - 1; i >= 0; i--) {
      const o = i * F;
      const age = (d[o + 6] += dt);
      if (age >= d[o + 7]) {
        this.kill(i);
        continue;
      }
      const mode = this.modes[i];
      const k = Math.exp(-d[o + 13] * dt);
      d[o + 3] *= k; d[o + 4] *= k; d[o + 5] *= k;
      d[o + 4] -= d[o + 12] * dt;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      d[o + 10] += d[o + 11] * dt;
      if (mode !== Mode.Air) {
        const surf = seaHeight(d[o], d[o + 2]);
        if (mode === Mode.Bubble) {
          d[o] += Math.sin(age * 9 + i) * dt * 0.9;
          d[o + 2] += Math.cos(age * 8 + i * 1.7) * dt * 0.9;
          if (d[o + 1] > surf - 0.25) {
            this.kill(i);
            continue;
          }
        } else if (mode === Mode.Spray) {
          if (d[o + 1] < surf - 0.3 && d[o + 4] < 0) {
            this.kill(i);
            continue;
          }
        } else if (mode === Mode.Float) {
          d[o + 1] = surf + 0.12;
        } else if (mode === Mode.Water && d[o + 1] > surf - 0.3) {
          d[o + 1] = surf - 0.3;
        }
      }
    }
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const o = i * F, c = i * 4;
      const t = d[o + 6] / d[o + 7];
      const fin = d[o + 15] > 0 ? Math.min(1, t / d[o + 15]) : 1;
      const out = 1 - t;
      pos[c] = d[o]; pos[c + 1] = d[o + 1]; pos[c + 2] = d[o + 2];
      const e = 1 - (1 - t) * (1 - t);
      pos[c + 3] = d[o + 8] + (d[o + 9] - d[o + 8]) * e;
      col[c + 3] = d[o + 14] * fin * (out > 0.5 ? 1 : out * 2);
      vel[c] = d[o + 3]; vel[c + 1] = d[o + 4]; vel[c + 2] = d[o + 5]; vel[c + 3] = d[o + 18];
      misc[c] = this.sprites[i]; misc[c + 1] = d[o + 10]; misc[c + 2] = d[o + 16]; misc[c + 3] = d[o + 17];
    }
    this.geo.instanceCount = n;
    if (n > 0) {
      for (const a of [this.aPos, this.aCol, this.aVel, this.aMisc]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, n * 4);
        a.needsUpdate = true;
      }
    }
  }
}

function material(atlas: Texture, near: 0 | 1): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    uniforms: { ...U, tAtlas: { value: atlas } },
    vertexShader: /* glsl */ `
      ${MEDIUM_PARS}
      ${WAVES_GLSL}
      ${MEDIUM_FUNCS}
      attribute vec4 aPos; attribute vec4 aCol; attribute vec4 aVel; attribute vec4 aMisc;
      varying vec2 vUv; varying vec4 vC; varying float vAdd;
      void main() {
        vec3 p = aPos.xyz;
        float surf = kSeaHeight(p.xz, distance(p.xz, cameraPosition.xz));
        float below = step(p.y, surf - 0.02);
        float same = 1.0 - abs(below - step(0.5, uUnder));
        ${near ? 'if (same < 0.5)' : 'if (same > 0.5)'} { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vec2 q = position.xy;
        float s = sin(aMisc.y), c = cos(aMisc.y);
        vec2 off = vec2(q.x * c - q.y * s, q.x * s + q.y * c) * aPos.w;
        if (aVel.w > 0.0) {
          vec3 vv = (viewMatrix * vec4(aVel.xyz, 0.0)).xyz;
          float sp = length(vv.xy);
          vec2 d = sp > 0.01 ? vv.xy / sp : vec2(0.0, 1.0);
          float l = aPos.w * (1.0 + sp * aVel.w);
          off = d * q.y * l + vec2(-d.y, d.x) * q.x * aPos.w;
        }
        // Sprites larger than their distance would fill the screen; fade them near the lens.
        // Bubbles have hard rims, so they need far more room than smoke before they stop reading as soap;
        // foam gets some too, or a Rupture would white out the view of its own work.
        float room = abs(aMisc.x - 2.0) < 0.5 ? 16.0 : abs(aMisc.x - 6.0) < 0.5 ? 2.8 : abs(aMisc.x - 1.0) < 0.5 ? 1.5 : 0.5;
        float nearFade = smoothstep(0.6, 2.2 + aPos.w * room, -mv.z) * (1.0 - 0.65 * kLid(p));
        mv.xy += off;
        gl_Position = projectionMatrix * mv;
        float cell = aMisc.x;
        vec2 uv = position.xy * 0.5 + 0.5;
        vUv = vec2((mod(cell, 4.0) + 0.02 + uv.x * 0.96) / 4.0, 1.0 - (floor(cell / 4.0) + 1.0 - (0.02 + uv.y * 0.96)) / 2.0);
        vec3 light = mix(uSkyTop, uFogColor, 0.6) * 0.85 + uSunColor * 0.42;
        float depth = max(surf - p.y, 0.0);
        light *= exp(-depth * vec3(0.04, 0.014, 0.009));
        vec3 col = aCol.rgb * mix(vec3(1.0), light, aMisc.w);
        // Flame cools through red as it dies.
        if (aMisc.z > 0.7 && aMisc.z < 0.95) col *= mix(vec3(0.6, 0.16, 0.08), vec3(1.0), smoothstep(0.15, 0.9, aCol.a));
        vec3 seen = kMedium(col, p, surf);
        vec3 through = seen - kMedium(vec3(0.0), p, surf);
        vC = vec4(mix(seen, through, aMisc.z), aCol.a * nearFade);
        vAdd = aMisc.z;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tAtlas;
      varying vec2 vUv; varying vec4 vC; varying float vAdd;
      void main() {
        float a = texture2D(tAtlas, vUv).a * vC.a;
        if (a < 0.003) discard;
        gl_FragColor = vec4(vC.rgb * a, a * (1.0 - vAdd));
      }`,
  });
}
