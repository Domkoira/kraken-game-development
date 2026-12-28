/** Cannonballs and mortar shells: ballistic, swept against everything, and mutually hostile. */
import { DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, ShaderMaterial, Vector3, AdditiveBlending } from 'three';
import type { Ctx } from '../core/context';
import { clamp, closestApproach, closestOnSegment, rng, vrng } from '../core/math';
import { inMedium, MEDIUM_PARS, U } from '../render/medium';
import { seaHeight } from '../world/waves';
import type { Ship } from './ship';

export const BALL_SPEED = 58;
export const BALL_G = 13;

export interface Shot {
  kind: 'ball' | 'mortar';
  pos: Vector3;
  prev: Vector3;
  vel: Vector3;
  damage: number;
  owner: Ship | null;
  /** Sent back by a perfect block, or flung away by the Rupture. */
  reflected: boolean;
  wet: boolean;
  age: number;
  trail: number;
  /** Mortar aim point and flight time, for the warning ring. */
  target: Vector3;
  flight: number;
  dead: boolean;
  /** Caught in the pull of the open maw. */
  drawn: boolean;
  /** Spat back: how much iron is in it, or 0 for an ordinary shot. */
  spat: number;
  /** What a spat shot bends its path toward, and where on it, in ship space. */
  prey: Ship | null;
  spot: Vector3;
  /** Caught by an arm: it goes where the arm goes. */
  held: boolean;
  /** Thrown by an arm, with a good deal more weight behind it than any gun has. */
  hurled: boolean;
}

const CAP = 170;
const M = new Matrix4();
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const P0 = new Vector3();
const P1 = new Vector3();
const near = [0];
/** Metres of water that take most of the speed out of a ball thrown by hand. */
export const GLIDE = 74;

/** Low-arc launch direction to hit `d` (relative) at speed v under gravity g. Returns false if out of range. */
export function lob(d: Vector3, v: number, g: number, out: Vector3): boolean {
  const h = Math.hypot(d.x, d.z);
  const v2 = v * v;
  const q = v2 * v2 - g * (g * h * h + 2 * d.y * v2);
  if (q < 0 || h < 0.01) {
    out.set(d.x, h, d.z).normalize();
    return false;
  }
  const tan = (v2 - Math.sqrt(q)) / (g * h);
  out.set(d.x / h, tan, d.z / h).normalize();
  return true;
}

export class Shots {
  readonly live: Shot[] = [];
  private readonly pool: Shot[] = [];
  private readonly mesh: InstancedMesh;
  private readonly hot: InstancedMesh;
  private readonly rings: Mesh<PlaneGeometry, ShaderMaterial>[] = [];

  constructor(private readonly ctx: Ctx) {
    this.mesh = new InstancedMesh(new IcosahedronGeometry(0.5, 2), inMedium(new MeshStandardMaterial({ color: 0x17191c, roughness: 0.35, metalness: 0.6 }), { key: 'plain' }), CAP);
    // A dim ember shell keeps fast iron readable against dark water.
    this.hot = new InstancedMesh(
      new IcosahedronGeometry(0.56, 2),
      inMedium(new MeshBasicMaterial({ color: 0xff7a2a, transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false }), { key: 'hot', lit: false }),
      CAP,
    );
    for (const m of [this.mesh, this.hot]) {
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      ctx.world.scene.add(m);
    }
    for (let i = 0; i < 8; i++) {
      const g = new PlaneGeometry(2, 2);
      g.rotateX(-Math.PI / 2);
      const r = new Mesh(g, new ShaderMaterial({
        transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, uniforms: { ...U, uK: { value: 0 } },
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `${MEDIUM_PARS} varying vec2 vP; uniform float uK;
          void main(){ float r = length(vP); float a = atan(vP.y, vP.x);
            float rim = smoothstep(0.90, 0.95, r) * (1.0 - smoothstep(0.97, 1.0, r)) * step(0.35, fract(a * 2.546 + uTime * 0.6));
            float close = (1.0 - smoothstep(0.0, 0.06, abs(r - (1.0 - uK)))) * 0.9;
            float fill = (1.0 - smoothstep(0.2, 1.0, r)) * 0.12 * uK;
            float v = (rim + close + fill) * step(r, 1.0);
            gl_FragColor = vec4(vec3(1.0, 0.13, 0.07) * v * 1.15, 1.0); }`,
      }));
      r.visible = false;
      r.renderOrder = 22;
      this.rings.push(r);
      ctx.world.scene.add(r);
    }
  }

  clear(): void {
    this.pool.push(...this.live.splice(0));
    for (const r of this.rings) r.visible = false;
  }

  private add(): Shot | null {
    if (this.live.length >= CAP) return null;
    const s = this.pool.pop() ?? {
      kind: 'ball', pos: new Vector3(), prev: new Vector3(), vel: new Vector3(), damage: 0, owner: null, reflected: false, wet: false,
      age: 0, trail: 0, target: new Vector3(), flight: 1, dead: false, drawn: false, spat: 0, prey: null, spot: new Vector3(), held: false, hurled: false,
    };
    s.kind = 'ball';
    s.reflected = s.wet = s.dead = s.drawn = s.held = s.hurled = false;
    s.age = s.trail = s.spat = 0;
    s.prey = null;
    this.live.push(s);
    return s;
  }

  ball(from: Vector3, vel: Vector3, damage: number, owner: Ship): void {
    const s = this.add();
    if (!s) return;
    s.pos.copy(from);
    s.prev.copy(from);
    s.vel.copy(vel);
    s.damage = damage;
    s.owner = owner;
  }

  mortar(from: Vector3, target: Vector3, flight: number, damage: number, owner: Ship): void {
    const s = this.add();
    if (!s) return;
    s.kind = 'mortar';
    s.pos.copy(from);
    s.prev.copy(from);
    s.vel.subVectors(target, from).multiplyScalar(1 / flight);
    s.vel.y += 0.5 * BALL_G * flight;
    s.target.copy(target);
    s.flight = flight;
    s.damage = damage;
    s.owner = owner;
  }

  /** Swallowed iron on its way out. It carries its own heat, so the sea hardly slows it. */
  spit(from: Vector3, vel: Vector3, damage: number, worth: number, prey: Ship | null, spot: Vector3): void {
    const s = this.add();
    if (!s) return;
    s.pos.copy(from);
    s.prev.copy(from);
    s.vel.copy(vel);
    s.damage = damage;
    s.owner = null;
    s.reflected = true;
    s.wet = from.y < seaHeight(from.x, from.z);
    s.spat = worth;
    s.prey = prey;
    s.spot.copy(spot);
  }

  /** Bend a spat shot toward its mark, within reason. */
  private seek(s: Shot, dt: number): void {
    const o = s.prey!;
    if (!o.solid || s.age > 1.7) {
      s.prey = null;
      return;
    }
    const v = s.vel.length();
    A.copy(s.spot);
    o.pieceAt(s.spot.z).world(A, A).sub(s.pos);
    const d = A.length(), t = d / Math.max(v, 1);
    if (d < 5) return;
    A.addScaledVector(o.vel, t);
    if (!s.wet) A.y += 0.5 * BALL_G * t * t;
    A.normalize();
    B.copy(s.vel).multiplyScalar(1 / Math.max(v, 1));
    const angle = Math.acos(clamp(A.dot(B), -1, 1));
    if (angle > 1.1) s.prey = null;
    else if (angle > 1e-3) s.vel.copy(B.lerp(A, Math.min(1, (2.6 * dt) / angle)).normalize()).multiplyScalar(v);
  }

  /** Turn a shot back on whoever fired it. */
  reflect(s: Shot, power: number): void {
    const o = s.owner;
    s.reflected = true;
    s.age = 0;
    s.wet = false;
    s.damage *= power;
    if (o && o.alive) {
      A.copy(o.pos).addScaledVector(o.up, o.form.freeboard * 0.4);
      A.addScaledVector(o.fwd, rng.range(-0.25, 0.25) * o.cls.length);
      A.sub(s.pos);
      lob(A, 88, BALL_G, B);
      s.vel.copy(B).multiplyScalar(88).addScaledVector(o.vel, 0.6);
    } else {
      s.vel.multiplyScalar(-1.2);
      s.vel.y = Math.abs(s.vel.y) + 6;
    }
  }

  /** Seconds until this shot comes nearest to the Kraken, or -1 if it will miss by more than `miss` metres. */
  approach(s: Shot, miss: number): number {
    if (s.reflected || s.held || s.dead || s.drawn) return -1;
    const { kraken } = this.ctx;
    const t = closestApproach(s.pos, s.vel, kraken.center(A), kraken.body.vel, near);
    return t < 0 || near[0] > miss ? -1 : t;
  }

  /** Plucked out of the air. A shell's fuse goes on burning. */
  seize(s: Shot): void {
    s.held = s.reflected = true;
    s.age = 0;
    s.vel.set(0, 0, 0);
    if (s.kind === 'mortar') s.flight = 3.2;
  }

  /** Thrown back by hand, or simply let go of. */
  hurl(s: Shot, vel: Vector3, worth: number): void {
    s.held = false;
    s.hurled = true;
    s.age = 0;
    s.wet = s.pos.y < seaHeight(s.pos.x, s.pos.z);
    s.vel.copy(vel);
    s.damage *= worth;
  }

  /** A tentacle happens to cross a shot in mid-air. */
  swat(a: Vector3, b: Vector3, r: number): void {
    for (const s of this.live) {
      if (s.reflected || s.kind !== 'ball' || s.age < 0.08) continue;
      closestOnSegment(s.pos, a, b, A);
      if (A.distanceTo(s.pos) > r) continue;
      this.reflect(s, 2.4);
      this.ctx.fx.sparks(s.pos, B.copy(s.vel).normalize(), 10, 20, true);
      this.ctx.events.emit('guardBlock', { pos: s.pos.clone(), perfect: true });
      this.ctx.vitals.gain(4);
    }
  }

  /** Scatter everything in flight near a point. */
  repel(center: Vector3, radius: number): number {
    let n = 0;
    for (const s of this.live) {
      if (s.reflected || s.pos.distanceTo(center) > radius) continue;
      n++;
      s.reflected = true;
      s.damage *= 3;
      A.subVectors(s.pos, center).normalize();
      s.vel.copy(A).multiplyScalar(70);
      s.vel.y += 12;
    }
    return n;
  }

  step(dt: number): void {
    const { ctx } = this;
    const k = ctx.kraken.body;
    P0.copy(k.pos).addScaledVector(k.axis, -1.8);
    P1.copy(k.pos).addScaledVector(k.axis, 8.6);
    for (const s of this.live) {
      s.age += dt;
      if (s.held) {
        if (s.kind === 'mortar') {
          ctx.fx.fuse(s.pos);
          s.flight -= dt;
          if (s.flight <= 0) {
            s.reflected = false;
            this.burst(s);
          }
        }
        continue;
      }
      s.prev.copy(s.pos);
      const surf = seaHeight(s.pos.x, s.pos.z);
      if (s.spat) {
        if (s.prey) this.seek(s, dt);
        if (s.wet) s.vel.multiplyScalar(Math.exp(-0.35 * dt));
        else s.vel.y -= BALL_G * dt;
        if (s.wet && s.pos.y > surf + 0.4) {
          s.wet = false;
          ctx.fx.splash(s.pos, 1.3);
        }
        ctx.fx.embers(s.pos, 1, 3);
        if (s.age > 4 || s.pos.y < ctx.world.terrain.height(s.pos.x, s.pos.z)) {
          s.dead = true;
          ctx.fx.explosion(s.pos, 0.5);
          continue;
        }
      } else if (s.wet && s.pos.y > surf + 0.4) {
        // Out into the air again.
        s.wet = false;
        ctx.fx.splash(s.pos, 1);
      } else if (s.wet) {
        s.vel.multiplyScalar(s.hurled ? 1 / (1 + (s.vel.length() / GLIDE) * dt) : Math.exp(-3.4 * dt));
        s.vel.y -= (s.hurled ? 3 : 5) * dt;
      } else s.vel.y -= BALL_G * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.trail += dt;
      if (s.trail > (s.kind === 'mortar' ? 0.03 : 0.045)) {
        s.trail = 0;
        ctx.fx.shotTrail(s.pos, s.wet);
        if (s.reflected && !s.spat) ctx.fx.sparks(s.pos, A.copy(s.vel).normalize().negate(), 1, 6, true);
      }
      if (!s.wet && s.pos.y < surf) {
        s.wet = true;
        if (s.kind === 'mortar' && !s.drawn) {
          this.burst(s);
          continue;
        }
        ctx.fx.splash(s.pos, 1);
        ctx.events.emit('cannonSplash', { pos: s.pos });
      }
      if (s.age > 9 || (s.wet && s.vel.lengthSq() < 90) || s.pos.y < -70) {
        s.dead = true;
        continue;
      }
      if (!s.reflected && !s.drawn) {
        const d = ctx.debris.shield(s.prev, s.pos, A);
        if (d) {
          if (s.kind === 'mortar') {
            s.pos.copy(A);
            this.burst(s);
          } else {
            ctx.debris.stop(d, A, s.vel, s.damage);
            s.dead = true;
          }
          continue;
        }
      }
      if (!s.reflected && !s.drawn && !ctx.vitals.dead && this.versusKraken(s)) continue;
      this.versusShips(s);
      if (s.dead) continue;
      const m = s.reflected || s.age > 0.3 ? ctx.mosas.sweep(s.prev, s.pos, 0.6) : null;
      if (m) {
        ctx.mosas.hurt(m, s.damage * (s.spat ? 0.85 : s.reflected ? 1.5 : 0.6), s.pos, A.copy(s.vel).normalize(), s.spat ? 'spit' : s.reflected ? 'reflect' : 'friendly', s.reflected ? 25 : 4);
        if (s.spat) this.scorch(s, s.pos);
        s.dead = true;
        continue;
      }
      for (const r of ctx.world.props.solids) {
        if (r.c.distanceToSquared(s.pos) > r.r * r.r) continue;
        ctx.fx.sparks(s.pos, A.subVectors(s.pos, r.c).normalize(), 8, 14);
        s.dead = true;
        break;
      }
    }
    for (let i = this.live.length - 1; i >= 0; i--) {
      if (!this.live[i].dead) continue;
      this.pool.push(this.live[i]);
      this.live[i] = this.live[this.live.length - 1];
      this.live.pop();
    }
  }

  private versusKraken(s: Shot): boolean {
    const { ctx } = this;
    const verdict = ctx.guard.tryBlock(s.prev, s.pos, s.vel);
    if (verdict) {
      if (verdict === 'perfect') this.reflect(s, s.kind === 'mortar' ? 2 : 4.2 * ctx.stats.reflectPower);
      else {
        s.dead = true;
        ctx.vitals.damage(s.damage * 0.2 * ctx.tuning.damage, s.prev, 'cannon', true);
      }
      return true;
    }
    // Closest approach of the shot's path to the mantle.
    closestOnSegment(s.pos, P0, P1, A);
    closestOnSegment(A, s.prev, s.pos, B);
    closestOnSegment(B, P0, P1, C);
    if (B.distanceTo(C) > 3.5) return false;
    const bite = clamp(s.vel.length() / BALL_SPEED, 0, 1);
    if (s.kind === 'mortar') {
      this.burst(s);
      return true;
    }
    if (ctx.vitals.damage(s.damage * (bite < 0.35 ? 0 : bite) * ctx.tuning.damage, s.prev, 'cannon')) {
      ctx.fx.blood(B, 0.7);
      ctx.fx.sparks(B, A.copy(s.vel).normalize().negate(), 6, 12);
      k_kick(ctx, s.vel, 0.055);
      s.dead = true;
      return true;
    }
    return false;
  }

  private versusShips(s: Shot): void {
    const { ctx } = this;
    if (ctx.powder.touch(s.prev, s.pos, 0.6, s.reflected ? null : s.owner)) {
      s.dead = true;
      return;
    }
    for (const o of ctx.fleet.ships) {
      if (!o.solid || (o === s.owner && !s.reflected) || (s.hurled && o.held > 0 && s.age < 0.5)) continue;
      if (o.gap(s.pos) > 6) continue;
      if (!o.sweep(s.prev, s.pos, 0.4, A)) continue;
      const method = s.reflected ? 'reflect' : 'friendly';
      B.copy(s.vel).normalize();
      if (s.spat) {
        const pos = A.clone();
        this.scorch(s, pos);
        o.hit({ pos, dir: B.clone(), amount: s.damage, impulse: 150 * s.spat, method: 'spit', heavy: true, radial: 6.5 });
        ctx.fx.woodBurst(pos, B, 1.8);
        s.dead = true;
        return;
      }
      o.hit({ pos: A.clone(), dir: B.clone(), amount: s.reflected ? s.damage : s.damage * 1.1, impulse: s.reflected ? 60 : 24, method, heavy: s.reflected });
      ctx.fx.woodBurst(A, B, s.reflected ? 1.2 : 0.6);
      if (s.reflected && s.kind === 'mortar') {
        s.pos.copy(A);
        this.burst(s);
        return;
      }
      if (s.reflected) {
        ctx.fx.explosion(A, 0.8);
        ctx.events.emit('explosion', { pos: A.clone(), size: 0.8, under: false });
      }
      s.dead = true;
      return;
    }
  }

  /** A spat shot bursts where it lands. */
  private scorch(s: Shot, at: Vector3): void {
    const { fx, events, hitstop } = this.ctx;
    fx.explosion(at, 0.75 + 0.35 * s.spat);
    fx.shake(0.3, at);
    hitstop(0.04);
    events.emit('explosion', { pos: at.clone(), size: 1.1, under: s.wet });
    events.emit('spitHit', { pos: at.clone(), damage: s.damage });
  }

  private burst(s: Shot): void {
    const { ctx } = this;
    s.dead = true;
    ctx.fx.explosion(s.pos, 1.9);
    ctx.fx.splash(s.pos, 3);
    ctx.fx.shake(0.35, s.pos);
    ctx.events.emit('explosion', { pos: s.pos.clone(), size: 1.8, under: false });
    if (s.reflected) {
      ctx.fleet.blast(s.pos, 12, s.damage, 'reflect', true);
      return;
    }
    const d = ctx.kraken.center(A).distanceTo(s.pos);
    if (d < 13 && !ctx.vitals.dead) ctx.vitals.damage(s.damage * clamp(1.3 - d / 13, 0.3, 1) * ctx.tuning.damage, s.pos, 'mortar');
    ctx.fleet.blast(s.pos, 9, 18, 'friendly', false);
  }

  present(): void {
    let n = 0, r = 0;
    for (const s of this.live) {
      const k = s.kind === 'mortar' ? 1.9 : s.spat ? 1.2 + s.spat * 0.4 : 1;
      M.makeScale(k, k, k).setPosition(s.pos);
      this.mesh.setMatrixAt(n, M);
      if (s.spat) M.makeScale(k * 1.5, k * 1.5, k * 1.5).setPosition(s.pos);
      else if (s.wet) M.makeScale(0.001, 0.001, 0.001);
      this.hot.setMatrixAt(n, M);
      n++;
      if (s.kind === 'mortar' && !s.reflected && r < this.rings.length) {
        const ring = this.rings[r++];
        ring.visible = true;
        ring.position.set(s.target.x, seaHeight(s.target.x, s.target.z) + 0.4, s.target.z);
        ring.scale.setScalar(12);
        ring.material.uniforms.uK.value = clamp(s.age / s.flight, 0, 1);
      }
    }
    for (; r < this.rings.length; r++) this.rings[r].visible = false;
    this.mesh.count = this.hot.count = n;
    this.mesh.instanceMatrix.needsUpdate = this.hot.instanceMatrix.needsUpdate = true;
  }
}

function k_kick(ctx: Ctx, vel: Vector3, k: number): void {
  ctx.kraken.body.vel.addScaledVector(vel, k);
  for (const t of ctx.kraken.arms) t.kick(ctx.kraken.body.pos, A.copy(vel).multiplyScalar(0.12).add(vrng.dir(B).multiplyScalar(3)), 14);
}
