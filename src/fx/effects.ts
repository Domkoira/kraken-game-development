/** Composite effects built from particles, foam, ripples, lights and splinters. Purely cosmetic. */
import { AdditiveBlending, Color, IcosahedronGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { clamp, easeOutCubic, TAU, vrng } from '../core/math';
import { makeParticleAtlas } from '../render/textures';
import { MEDIUM_PARS, U } from '../render/medium';
import { seaHeight } from '../world/waves';
import type { World } from '../world/world';
import { Mode, Particles, spec, Sprite } from './particles';
import { Splinters } from './splinters';

const col = (h: number, k = 1): Color => new Color(h).multiplyScalar(k);

const S = {
  drop: spec({ sprite: Sprite.Drop, mode: Mode.Spray, life: 1.9, size0: 0.22, size1: 0.12, alpha: 0.85, gravity: 15, stretch: 0.055, color: col(0xf4fbff) }),
  mist: spec({ sprite: Sprite.Foam, life: 1.25, size0: 0.8, size1: 3.6, alpha: 0.55, gravity: 6.5, drag: 1.1, spin: 0.6, color: col(0xf2fafc) }),
  plume: spec({ sprite: Sprite.Foam, life: 1.7, size0: 1.1, size1: 4.2, alpha: 0.85, gravity: 14, drag: 0.22, spin: 0.7, fadeIn: 0.02, color: col(0xf7fdff) }),
  spray: spec({ sprite: Sprite.Foam, life: 0.8, size0: 0.5, size1: 1.9, alpha: 0.6, gravity: 11, drag: 0.8, spin: 1.2, color: col(0xffffff) }),
  bubble: spec({ sprite: Sprite.Bubble, mode: Mode.Bubble, life: 3.2, size0: 0.14, size1: 0.3, alpha: 0.75, gravity: -7, drag: 1.7, color: col(0xcdf6ff, 1.1) }),
  bubbleCloud: spec({ sprite: Sprite.Foam, mode: Mode.Water, life: 1.3, size0: 0.8, size1: 3.2, alpha: 0.4, gravity: -4, drag: 2.2, spin: 0.5, color: col(0xbdf0f5) }),
  flash: spec({ sprite: Sprite.Soft, life: 0.13, size0: 2.6, size1: 5, alpha: 0.9, add: 1, lit: 0, fadeIn: 0, color: col(0xffc98a, 2.1) }),
  fire: spec({ sprite: Sprite.Smoke, life: 0.62, size0: 0.9, size1: 3.2, alpha: 0.95, add: 0.85, lit: 0, drag: 2.6, gravity: -5, spin: 1.5, fadeIn: 0, color: col(0xff7a22, 1.25) }),
  smoke: spec({ sprite: Sprite.Smoke, life: 2.9, size0: 1.2, size1: 5.2, alpha: 0.62, gravity: -1.8, drag: 1.5, spin: 0.35, fadeIn: 0.12, color: col(0x5b5a58) }),
  gunsmoke: spec({ sprite: Sprite.Smoke, life: 2.4, size0: 0.7, size1: 4.4, alpha: 0.6, gravity: -0.7, drag: 2.6, spin: 0.4, fadeIn: 0.03, color: col(0xd8d6d0) }),
  trail: spec({ sprite: Sprite.Smoke, life: 0.85, size0: 0.42, size1: 1.25, alpha: 0.42, drag: 1, spin: 0.5, fadeIn: 0, color: col(0xb9b6ae) }),
  dust: spec({ sprite: Sprite.Smoke, life: 1.1, size0: 0.8, size1: 3.6, alpha: 0.55, gravity: 1.2, drag: 2.4, spin: 0.8, fadeIn: 0, color: col(0x9c7f5c) }),
  spark: spec({ sprite: Sprite.Spark, life: 0.62, size0: 0.26, size1: 0.1, alpha: 1, add: 1, lit: 0, gravity: 14, drag: 0.6, stretch: 0.05, fadeIn: 0, color: col(0xffb052, 4) }),
  tracer: spec({ sprite: Sprite.Spark, life: 0.3, size0: 0.12, size1: 0.12, alpha: 0.9, add: 1, lit: 0, stretch: 0.02, fadeIn: 0, color: col(0xffe2a8, 3) }),
  match: spec({ sprite: Sprite.Soft, life: 0.16, size0: 0.55, size1: 0.9, alpha: 1, add: 1, lit: 0, fadeIn: 0, color: col(0xff9a3a, 4.5) }),
  parry: spec({ sprite: Sprite.Spark, life: 0.42, size0: 0.32, size1: 0.1, alpha: 1, add: 1, lit: 0, drag: 3, stretch: 0.045, fadeIn: 0, color: col(0x8ffff0, 4) }),
  ring: spec({ sprite: Sprite.Ring, life: 0.3, size0: 0.8, size1: 4.8, alpha: 0.75, add: 1, lit: 0, fadeIn: 0, color: col(0x9ffff2, 1.5) }),
  blood: spec({ sprite: Sprite.Ink, mode: Mode.Water, life: 2.7, size0: 0.7, size1: 4, alpha: 0.7, drag: 2.6, spin: 0.3, color: col(0x8c0f16) }),
  bloodAir: spec({ sprite: Sprite.Drop, mode: Mode.Spray, life: 1, size0: 0.17, size1: 0.1, alpha: 0.95, gravity: 15, stretch: 0.05, color: col(0xa3121a) }),
  ink: spec({ sprite: Sprite.Ink, life: 5.4, size0: 2.4, size1: 10, alpha: 0.9, drag: 1.5, spin: 0.22, lit: 0, color: col(0x07050f) }),
  glow: spec({ sprite: Sprite.Soft, life: 0.7, size0: 0.35, size1: 0.1, alpha: 0.9, add: 1, lit: 0, drag: 0.4, fadeIn: 0.25, color: col(0x4ffbe0, 2.4) }),
  ember: spec({ sprite: Sprite.Soft, life: 1.7, size0: 0.13, size1: 0.05, alpha: 1, add: 1, lit: 0, gravity: -2.5, drag: 0.9, fadeIn: 0, color: col(0xff8a30, 4) }),
  heart: spec({ sprite: Sprite.Soft, life: 0.11, size0: 1, size1: 1.15, alpha: 0.5, add: 1, lit: 0, fadeIn: 0.3, color: col(0xff4a22, 1.5) }),
  silt: spec({ sprite: Sprite.Smoke, mode: Mode.Water, life: 3.6, size0: 0.9, size1: 5.6, alpha: 0.5, gravity: 0.3, drag: 1.7, spin: 0.22, fadeIn: 0.08, color: col(0xead9b0, 2.1) }),
  grit: spec({ sprite: Sprite.Smoke, life: 1.1, size0: 0.3, size1: 0.2, alpha: 0.95, gravity: 13, drag: 0.4, spin: 5, fadeIn: 0, color: col(0x6c7472) }),
  foamBob: spec({ sprite: Sprite.Foam, mode: Mode.Float, life: 2.2, size0: 1.2, size1: 3, alpha: 0.5, spin: 0.2, color: col(0xffffff) }),
};

interface Eruption {
  pos: Vector3;
  radius: number;
  power: number;
  t: number;
  rung: number;
}
/** Rings of a Rupture's eruption: when, how far out, how many jets, and how each is thrown. */
const RUNGS = [
  { at: 0, r: 0.17, n: 18, out: 11, up: 27, k: 1.15, drops: 6, mists: 6 },
  { at: 0.09, r: 0.42, n: 14, out: 8, up: 21, k: 1.15, drops: 6, mists: 6 },
  { at: 0.19, r: 0.68, n: 18, out: 6.5, up: 17, k: 1.05, drops: 6, mists: 5 },
  { at: 0.31, r: 0.94, n: 22, out: 5, up: 13, k: 0.95, drops: 5, mists: 4 },
];

/** Expanding refractive-looking shell used by the Rupture, breaches and big blasts. */
class ShockShell {
  readonly mesh: Mesh<IcosahedronGeometry, ShaderMaterial>;
  t = 9;
  dur = 0.5;
  radius = 10;
  constructor() {
    this.mesh = new Mesh(
      new IcosahedronGeometry(1, 14),
      new ShaderMaterial({
        transparent: true, depthWrite: false, blending: AdditiveBlending,
        uniforms: { ...U, uCol: { value: new Color() }, uA: { value: 0 } },
        vertexShader: `varying vec3 vN; varying vec3 vP; void main(){ vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `${MEDIUM_PARS} varying vec3 vN; varying vec3 vP; uniform vec3 uCol; uniform float uA;
          void main(){ float g = 1.0 - min(abs(dot(normalize(cameraPosition - vP), normalize(vN))), 1.0);
            vec3 q = normalize(vN);
            float w = texture2D(uPattern, q.xy * 0.7 + q.z * 0.31 + uTime * 0.07).g;
            float n = texture2D(uPattern, q.zy * 0.45 - q.x * 0.23 - uTime * 0.05).b;
            // A torn film of water, brightest where it is seen edge-on, never a clean glass ball.
            float f = pow(g, 7.0) * (0.25 + n * 1.1) + pow(g, 2.2) * w * w * 0.2;
            gl_FragColor = vec4(uCol * f * uA, 1.0); }`,
      }),
    );
    this.mesh.visible = false;
    this.mesh.renderOrder = 21;
    this.mesh.frustumCulled = false;
  }
}

export class Effects {
  readonly particles: Particles;
  readonly splinters = new Splinters();
  /** Hooked up by the camera rig. */
  shake: (amount: number, at?: Vector3) => void = () => undefined;
  private readonly shells = [new ShockShell(), new ShockShell(), new ShockShell()];
  private readonly eruptions: Eruption[] = [];
  private static readonly a = new Vector3();
  private static readonly b = new Vector3();

  constructor(readonly world: World, detail: number) {
    this.particles = new Particles(makeParticleAtlas());
    this.particles.setDetail(detail);
    world.scene.add(this.particles.group, this.splinters.mesh);
    for (const s of this.shells) world.scene.add(s.mesh);
  }

  clear(): void {
    this.particles.clear();
    this.splinters.clear();
    this.eruptions.length = 0;
    for (const s of this.shells) {
      s.t = 9;
      s.mesh.visible = false;
    }
  }

  update(dt: number): void {
    this.particles.update(dt);
    this.splinters.update(dt, (p) => this.splash(p, 0.35));
    for (let i = this.eruptions.length - 1; i >= 0; i--) {
      this.erupt(this.eruptions[i], dt);
      if (this.eruptions[i].t > 2.5) this.eruptions.splice(i, 1);
    }
    for (const s of this.shells) {
      if (!s.mesh.visible) continue;
      s.t += dt;
      const k = s.t / s.dur;
      if (k >= 1) {
        s.mesh.visible = false;
        continue;
      }
      s.mesh.scale.setScalar(Math.max(0.01, s.radius * easeOutCubic(k)));
      s.mesh.material.uniforms.uA.value = (1 - k) * (1 - k) * 1.15;
    }
  }

  shell(pos: Vector3, radius: number, dur: number, color: number): void {
    const s = this.shells.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.t = 0;
    s.dur = dur;
    s.radius = radius;
    s.mesh.position.copy(pos);
    s.mesh.material.uniforms.uCol.value.setHex(color);
    s.mesh.visible = true;
  }

  /** Column of water thrown up at the surface. power: 0.3 a plank, 1 a cannonball, 6 a breaching kraken. */
  splash(pos: Vector3, power: number): void {
    const { a } = Effects;
    const y = seaHeight(pos.x, pos.z);
    const P = this.particles;
    const n = Math.round(6 + power * 15);
    for (let i = 0; i < n; i++) {
      const th = vrng.range(0, TAU), out = vrng.range(0.4, 1) * (1.4 + power * 1.9);
      const up = vrng.range(0.35, 1) * (6.5 + power * 4.2);
      a.set(pos.x + Math.cos(th) * power * 0.5, y, pos.z + Math.sin(th) * power * 0.5);
      P.emit(S.drop, a, Math.cos(th) * out, up, Math.sin(th) * out, 0.8 + power * 0.3);
    }
    const m = Math.round(3 + power * 6);
    for (let i = 0; i < m; i++) {
      const th = vrng.range(0, TAU), out = vrng.range(0, 1) * (0.8 + power * 1.5);
      a.set(pos.x + Math.cos(th) * power * 0.7, y + 0.2, pos.z + Math.sin(th) * power * 0.7);
      P.emit(S.mist, a, Math.cos(th) * out, vrng.range(0.3, 1) * (4 + power * 2.8), Math.sin(th) * out, 0.55 + power * 0.42);
    }
    this.world.foam.stamp(pos.x, pos.z, 1.6 + power * 2.3, Math.min(1.1, 0.45 + power * 0.22));
    if (power > 0.7) {
      this.world.foam.stamp(pos.x, pos.z, 3 + power * 3.4, 0.5, 2);
      this.world.ocean.ripple(pos.x, pos.z, Math.min(3.2, power * 0.42));
    }
  }

  bubbles(pos: Vector3, n: number, spread: number, vel?: Vector3): void {
    const { a, b } = Effects;
    if (pos.y > seaHeight(pos.x, pos.z)) return;
    for (let i = 0; i < n; i++) {
      vrng.dir(a).multiplyScalar(spread * vrng.next()).add(pos);
      vrng.dir(b).multiplyScalar(spread * 1.1);
      if (vel) b.addScaledVector(vel, vrng.range(0.15, 0.6));
      this.particles.emit(S.bubble, a, b.x, b.y, b.z, vrng.range(0.6, 2.1));
    }
  }

  bubbleBurst(pos: Vector3, power: number): void {
    const { a, b } = Effects;
    this.bubbles(pos, Math.round(12 * power), 1.4 * power);
    for (let i = 0; i < 5 * power; i++) {
      vrng.dir(b).multiplyScalar(3.5 * power);
      a.copy(pos).addScaledVector(b, 0.12);
      this.particles.emit(S.bubbleCloud, a, b.x, b.y, b.z, 0.6 + power * 0.4);
    }
  }

  /** Splintering timber where something heavy connected. */
  woodBurst(pos: Vector3, dir: Vector3, power: number): void {
    const { a, b } = Effects;
    this.splinters.burst(pos, dir, Math.round(7 + power * 9), 9 + power * 5, 0.9 + power * 0.35);
    const under = pos.y < seaHeight(pos.x, pos.z);
    const s = under ? S.bubbleCloud : S.dust;
    for (let i = 0; i < 4 + power * 4; i++) {
      vrng.dir(b).multiplyScalar(4).addScaledVector(dir, 6 * vrng.next());
      a.copy(pos).addScaledVector(b, 0.1);
      this.particles.emit(s, a, b.x, b.y + 1, b.z, 0.7 + power * 0.35);
    }
    if (under) this.bubbles(pos, 9, 2);
  }

  /** Trapped air bursting out through a flooding hull. */
  geyser(pos: Vector3, power: number): void {
    const { a } = Effects;
    for (let i = 0; i < 3 + power * 3; i++) {
      a.copy(pos);
      a.x += vrng.range(-0.8, 0.8) * power;
      a.z += vrng.range(-0.8, 0.8) * power;
      this.particles.emit(i % 3 ? S.spray : S.mist, a, vrng.range(-2, 2), vrng.range(4, 9) * Math.sqrt(power), vrng.range(-2, 2), (0.45 + power * 0.3) * vrng.range(0.7, 1.3));
    }
    this.foamPatch(pos, 1.6 + power * 1.6);
  }

  /** A wall of water thrown outward by something enormous coming down. */
  surge(pos: Vector3, radius: number, speed: number): void {
    const { a } = Effects;
    const n = Math.round(12 + radius * 1.6), k = Math.min(2.4, speed / 14);
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2 + vrng.range(-0.15, 0.15);
      a.set(pos.x + Math.cos(t) * radius * 0.7, 0, pos.z + Math.sin(t) * radius * 0.7);
      a.y = seaHeight(a.x, a.z);
      const v = vrng.range(5, 10) * k;
      this.particles.emit(i % 4 ? S.spray : S.mist, a, Math.cos(t) * v, vrng.range(6, 13) * k, Math.sin(t) * v, vrng.range(0.9, 1.8) * k);
      if (i % 3 === 0) this.foamPatch(a, 3 + radius * 0.3);
    }
  }

  /** The sea floor, disturbed. */
  silt(pos: Vector3, power: number): void {
    const { a, b } = Effects;
    for (let i = 0; i < 3 + power * 6; i++) {
      vrng.dir(b).multiplyScalar(2.2 + power * 2.2);
      a.copy(pos).addScaledVector(b, 0.22);
      this.particles.emit(S.silt, a, b.x, Math.abs(b.y) * 0.7 + 0.4, b.z, (0.5 + power * 0.4) * vrng.range(0.7, 1.3));
    }
  }

  /** Stone breaking up. */
  rubble(pos: Vector3, dir: Vector3, size: number): void {
    const { a, b } = Effects;
    for (let i = 0; i < 10 + size * 10; i++) {
      vrng.dir(b).multiplyScalar(7).addScaledVector(dir, 5 * vrng.next());
      a.copy(pos).addScaledVector(b, 0.08 * size);
      this.particles.emit(S.grit, a, b.x, b.y + 2, b.z, vrng.range(0.6, 1.9));
    }
    if (pos.y < seaHeight(pos.x, pos.z)) this.silt(pos, size);
    else for (let i = 0; i < 6; i++) this.particles.emit(S.dust, pos, vrng.range(-4, 4), vrng.range(0, 4), vrng.range(-4, 4), 1 + size * 0.3);
  }

  /** Water running off something that has just been pulled out of the sea. */
  drip(pos: Vector3, vel: Vector3, n: number, spread: number): void {
    const { a, b } = Effects;
    for (let i = 0; i < n; i++) {
      a.copy(vrng.dir(b)).multiplyScalar(spread).add(pos);
      this.particles.emit(S.drop, a, vel.x * 0.35 + b.x, vel.y * 0.35 - 1.5, vel.z * 0.35 + b.z, vrng.range(0.7, 1.5));
    }
  }

  sparks(pos: Vector3, dir: Vector3, n: number, speed: number, parry = false): void {
    const { b } = Effects;
    for (let i = 0; i < n; i++) {
      vrng.dir(b).multiplyScalar(0.75).add(dir).normalize().multiplyScalar(speed * vrng.range(0.4, 1.1));
      this.particles.emit(parry ? S.parry : S.spark, pos, b.x, b.y, b.z);
    }
  }

  parryRing(pos: Vector3, scale = 1): void {
    this.particles.emit(S.ring, pos, 0, 0, 0, scale);
    this.particles.emit(S.flash, pos, 0, 0, 0, 0.8 * scale);
    this.particles.tintLast(1.4, 4.2, 3.8);
  }

  explosion(pos: Vector3, size: number): void {
    const { a, b } = Effects;
    const surf = seaHeight(pos.x, pos.z);
    const P = this.particles;
    if (pos.y < surf - 1) {
      this.bubbleBurst(pos, size * 1.6);
      P.emit(S.flash, pos, 0, 0, 0, size * 1.5);
      P.tintLast(3, 4.4, 4.2);
      this.shell(pos, size * 7.5, 0.4, 0x7fe9e0);
      const depth = surf - pos.y;
      if (depth < 22) this.splash(pos, size * clamp(2.2 - depth * 0.08, 0.3, 2.2));
      this.world.flash(pos, 0xbffcf0, 700 * size, 9);
      return;
    }
    P.emit(S.flash, pos, 0, 0, 0, size * 1.7);
    for (let i = 0; i < 7 * size; i++) {
      vrng.dir(b).multiplyScalar(8 * size * vrng.next());
      a.copy(pos).addScaledVector(b, 0.06);
      P.emit(S.fire, a, b.x, Math.abs(b.y) + 2, b.z, size * vrng.range(0.7, 1.3));
      // From yellow heart to red edge, so a fireball has a shape instead of being one white disc.
      const heat = vrng.next();
      P.tintLast(1.15 + heat * 0.5, 0.2 + heat * 0.5, 0.03 + heat * heat * 0.16);
    }
    for (let i = 0; i < 6 * size; i++) {
      vrng.dir(b).multiplyScalar(5 * size * vrng.next());
      a.copy(pos).addScaledVector(b, 0.2);
      P.emit(S.smoke, a, b.x, Math.abs(b.y) + 3, b.z, size * vrng.range(0.6, 1.2));
    }
    this.sparks(pos, Effects.b.set(0, 0.7, 0), Math.round(12 * size), 13 + size * 4);
    this.embers(pos, Math.round(8 * size), 6 * size);
    this.world.flash(pos, 0xffa050, 950 * size, 7);
    if (pos.y < surf + 3) this.world.foam.stamp(pos.x, pos.z, 4 * size, 0.7, 2);
  }

  embers(pos: Vector3, n: number, speed: number): void {
    const { b } = Effects;
    for (let i = 0; i < n; i++) {
      vrng.dir(b).multiplyScalar(speed * vrng.next());
      this.particles.emit(S.ember, pos, b.x, Math.abs(b.y) + 2, b.z, vrng.range(0.7, 1.8));
    }
  }

  /** Light of a living heart, for one frame: call it again next frame. */
  heartGlow(pos: Vector3, size: number, k: number): void {
    this.particles.emit(S.heart, pos, 0, 0, 0, size);
    this.particles.tintLast(1.5 * k, 0.3 * k, 0.12 * k);
  }

  muzzle(pos: Vector3, dir: Vector3, big: boolean): void {
    const k = big ? 1.25 : 0.85;
    const { b } = Effects;
    this.particles.emit(S.flash, pos, 0, 0, 0, 0.75 * k);
    for (let i = 0; i < 6; i++) {
      vrng.dir(b).multiplyScalar(1.8).addScaledVector(dir, vrng.range(5, 17));
      this.particles.emit(S.gunsmoke, pos, b.x, b.y, b.z, k * vrng.range(0.7, 1.2));
    }
    this.sparks(pos, dir, 5, 22);
    this.world.flash(pos, 0xffc070, 420 * k, 13);
  }

  /** Small-arms fire: a puff and a bright streak. */
  musket(pos: Vector3, dir: Vector3, dist: number): void {
    const { a, b } = Effects;
    a.copy(pos).addScaledVector(dir, 0.9);
    this.particles.emit(S.flash, a, 0, 0, 0, 0.24);
    for (let i = 0; i < 2; i++) {
      vrng.dir(b).addScaledVector(dir, 4);
      this.particles.emit(S.gunsmoke, a, b.x, b.y, b.z, 0.32);
    }
    const v = 150;
    this.particles.emit(S.tracer, a, dir.x * v, dir.y * v, dir.z * v);
    this.particles.lifeLast(Math.max(0.05, dist / v));
  }

  /** Match held to the touch-hole: the half-second of warning before a gun speaks. */
  slowMatch(pos: Vector3): void {
    this.particles.emit(S.match, pos, 0, 0.6, 0);
  }

  shotTrail(pos: Vector3, under: boolean): void {
    if (under) this.bubbles(pos, 1, 0.3);
    else this.particles.emit(S.trail, pos, vrng.range(-0.4, 0.4), vrng.range(0, 0.6), vrng.range(-0.4, 0.4));
  }

  smokePuff(pos: Vector3, size: number, dark = 1): void {
    this.particles.emit(S.smoke, pos, vrng.range(-1, 1), vrng.range(2, 4), vrng.range(-1, 1), size);
    this.particles.tintLast(0.13 / dark, 0.125 / dark, 0.12 / dark);
  }

  fuse(pos: Vector3): void {
    const { b } = Effects;
    vrng.dir(b).multiplyScalar(4);
    this.particles.emit(S.spark, pos, b.x, b.y + 2, b.z, 0.7);
    this.bubbles(pos, 1, 0.3);
  }

  blood(pos: Vector3, power: number): void {
    const { a, b } = Effects;
    const surf = seaHeight(pos.x, pos.z);
    if (pos.y < surf + 0.5) {
      for (let i = 0; i < 4 * power; i++) {
        vrng.dir(b).multiplyScalar(3 * power);
        a.copy(pos).addScaledVector(b, 0.15);
        this.particles.emit(S.blood, a, b.x, b.y, b.z, 0.5 + power * 0.5);
      }
      if (surf - pos.y < 7) this.world.foam.stamp(pos.x, pos.z, 2.5 + power * 2.4, 0.5 * Math.min(1, power), 1);
    }
    if (pos.y > surf - 1) {
      for (let i = 0; i < 9 * power; i++) {
        vrng.dir(b).multiplyScalar(6 * vrng.next());
        this.particles.emit(S.bloodAir, pos, b.x, Math.abs(b.y) + 3, b.z);
      }
    }
  }

  ink(pos: Vector3, dir: Vector3): void {
    const { a, b } = Effects;
    for (let i = 0; i < 24; i++) {
      vrng.dir(b).multiplyScalar(vrng.range(2, 9)).addScaledVector(dir, -vrng.range(2, 12));
      a.copy(pos).addScaledVector(b, 0.18);
      this.particles.emit(S.ink, a, b.x, b.y, b.z, vrng.range(0.6, 1.15));
    }
  }

  /** Motes drawn toward a point while the Rupture charges. */
  gather(center: Vector3, radius: number, strength: number): void {
    const { a, b } = Effects;
    vrng.dir(a);
    b.copy(a).multiplyScalar(radius * vrng.range(0.6, 1)).add(center);
    const sp = radius * 1.35;
    // Inward plus tangential velocity gives a spiral.
    this.particles.emit(
      S.glow, b, -a.x * sp - a.z * sp * 0.8, -a.y * sp, -a.z * sp + a.x * sp * 0.8, 0.8 + strength * 1.6,
    );
    if (b.y < seaHeight(b.x, b.z)) this.bubbles(b, 1, 0.5);
  }

  /** Water streaming into an open mouth. */
  inhale(mouth: Vector3, dir: Vector3, reach: number): void {
    const { a, b } = Effects;
    if (vrng.chance(0.35)) return;
    vrng.dir(a).multiplyScalar(0.62).add(dir).normalize();
    b.copy(a).multiplyScalar(reach * vrng.range(0.45, 0.95)).add(mouth);
    const sp = -reach * 2.1;
    if (b.y < seaHeight(b.x, b.z)) this.bubbles(b, 1, 0.3, a.multiplyScalar(sp));
    else this.particles.emit(S.spray, b, a.x * sp, a.y * sp, a.z * sp, 0.5);
  }

  wakeSpray(pos: Vector3, vel: Vector3, power: number): void {
    const { b } = Effects;
    vrng.dir(b).multiplyScalar(2.2);
    this.particles.emit(S.spray, pos, b.x + vel.x * 0.35, Math.abs(b.y) + 2.6 * power, b.z + vel.z * 0.35, 0.6 + power * 0.55);
    if (vrng.chance(0.6)) this.particles.emit(S.drop, pos, b.x * 1.6 + vel.x * 0.3, 4 + 4.5 * power * vrng.next(), b.z * 1.6 + vel.z * 0.3);
  }

  foamPatch(pos: Vector3, size: number): void {
    this.particles.emit(S.foamBob, pos, vrng.range(-0.6, 0.6), 0, vrng.range(-0.6, 0.6), size);
  }

  /** The Abyssal Rupture: sea torn open in rings. */
  rupture(pos: Vector3, radius: number, power: number): void {
    const { a } = Effects;
    const surf = seaHeight(pos.x, pos.z);
    this.shell(pos, radius * 1.15, 0.62, 0x58ffe4);
    this.world.flash(pos, 0x4fe8dc, 900 * power, 7);
    this.bubbleBurst(pos, 4 * power);
    this.sparks(pos, a.set(0, 0.2, 0), Math.round(50 * power), 46, true);
    if (surf - pos.y < 26) {
      this.world.ocean.ripple(pos.x, pos.z, 4.6 * power);
      this.world.foam.stamp(pos.x, pos.z, radius * 0.95, 0.42, 2);
      this.world.foam.stamp(pos.x, pos.z, radius * 0.45, 0.35);
      this.splash(pos, 3 * power);
      this.eruptions.push({ pos: pos.clone(), radius, power, t: 0, rung: 0 });
    }
  }

  /** A finger of water: white plumes and heavy drops strung out along a single throw. */
  private jet(x: number, z: number, dx: number, dz: number, out: number, up: number, k: number, drops: number, mists: number): void {
    const { a } = Effects;
    const P = this.particles;
    a.set(x, seaHeight(x, z), z);
    for (let i = 0; i < drops; i++) {
      const s = 0.42 + (0.58 * (i + vrng.next())) / drops, w = out * 0.16;
      P.emit(S.drop, a, dx * out * s + vrng.range(-w, w), up * s, dz * out * s + vrng.range(-w, w), k * (2.7 - s * 1.1));
      P.lifeLast(0.35 + (2 * up * s) / S.drop.gravity);
    }
    for (let i = 0; i < mists; i++) {
      const s = 0.3 + (0.68 * (i + vrng.next() * 0.8)) / mists;
      P.emit(S.plume, a, dx * out * s, up * s, dz * out * s, k * (1.2 - s * 0.45));
      P.lifeLast(0.45 + (1.75 * up * s) / S.plume.gravity);
    }
  }

  /**
   * The sea thrown up by a Rupture, over about a third of a second: a column where the whirlpool
   * slams shut, a crown around it, then walls of water rolling outward.
   */
  private erupt(e: Eruption, dt: number): void {
    const { eye } = this.world;
    e.t += dt;
    const p = Math.sqrt(e.power);
    if (e.t < 0.26 * e.power && vrng.chance(dt * 75)) {
      const th = vrng.range(0, TAU), up = vrng.range(20, 33) * p * (1 - e.t);
      this.jet(e.pos.x + Math.cos(th) * 2.4, e.pos.z + Math.sin(th) * 2.4, Math.cos(th), Math.sin(th), vrng.range(1, 4.5), up, 1.35, 5, 4);
    }
    while (e.rung < RUNGS.length && e.t >= RUNGS[e.rung].at) {
      const g = RUNGS[e.rung++];
      const n = Math.round(g.n * p), r = g.r * e.radius, turn = vrng.range(0, 1);
      for (let i = 0; i < n; i++) {
        const th = ((i + turn + vrng.range(-0.25, 0.25)) / n) * TAU, cx = Math.cos(th), cz = Math.sin(th);
        const x = e.pos.x + cx * r, z = e.pos.z + cz * r;
        // Leave a gap in the wall of water where the camera stands.
        if (Math.hypot(x - eye.x, z - eye.z) < 13) continue;
        this.jet(x, z, cx, cz, g.out * vrng.range(0.75, 1.15), g.up * p * vrng.range(0.7, 1.12), g.k, g.drops, g.mists);
        this.world.foam.stamp(x, z, 3 + g.k * 1.6, 0.8);
      }
    }
    // What went up comes down as rain.
    if (e.t > 1.1 && vrng.chance(dt * 26)) {
      const th = vrng.range(0, TAU), r = Math.sqrt(vrng.next()) * e.radius * 1.05;
      this.splash(Effects.a.set(e.pos.x + Math.cos(th) * r, 0, e.pos.z + Math.sin(th) * r).clone(), 0.32);
    }
  }
}
