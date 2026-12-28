/**
 * Powder on deck. Some ships carry a few red kegs lashed near the rail. Hit one and the ship that brought it
 * pays: guns, masts and men go up together, and so does any other keg close by. They can also be plucked off
 * the deck and thrown, they tear loose when a ship is rolled, and a burning hull may not need you at all.
 */
import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, closestOnSegment, rng, UP, vrng } from '../core/math';
import { inMedium } from '../render/medium';
import { seaHeight } from '../world/waves';
import type { Loose } from './debris';
import type { Ship } from './ship';
import type { ShipClassId } from './shipClasses';
import { barrelGeometry } from './shipGeometry';

export interface Keg {
  readonly ship: Ship;
  /** Where it stands, in ship space. `r` and `top` make it an obstacle for the crew. */
  x: number;
  y: number;
  z: number;
  r: number;
  top: number;
  scale: number;
  turn: Quaternion;
  /** Seconds left before it goes up, or -1 while nobody has troubled it. */
  fuse: number;
  /** How far the lashings have parted, 0..1. */
  slack: number;
  gone: boolean;
}

/** Chance that a ship of each class carries powder, how many kegs, and their size. */
const STOWAGE: Record<ShipClassId, { odds: number; min: number; max: number; scale: number }> = {
  sloop: { odds: 0.12, min: 1, max: 1, scale: 0.72 },
  brig: { odds: 0.3, min: 1, max: 2, scale: 0.85 },
  whaler: { odds: 0.28, min: 1, max: 2, scale: 0.85 },
  warship: { odds: 0.58, min: 2, max: 4, scale: 1 },
  dread: { odds: 1, min: 3, max: 4, scale: 1.12 },
};
/** Stations along the hull with room for a keg by the rail. */
const PLACES = [0.13, 0.36, 0.41, 0.53, 0.57, 0.65, 0.72, 0.88];

const CAP = 48;
const BLAST = 11.5;
/** Burning splinters carry further along a deck than the blast does, so one keg usually finds the next. */
const CHAIN = 18;
const DOWN = new Vector3(0, -1, 0);
const M = new Matrix4();
const L = new Matrix4();
const S = new Vector3();
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();

export class Powder {
  private readonly mesh: InstancedMesh;
  private readonly mat: MeshStandardMaterial;
  /** Ships seen since one last carried powder: the longer the wait, the likelier the next. */
  private dry = 0;
  private t = 0;

  constructor(private readonly ctx: Ctx) {
    this.mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, emissive: new Color(0xb3200c) });
    this.mesh = new InstancedMesh(barrelGeometry(true), inMedium(this.mat, { key: 'plain', yields: 0.2 }), CAP);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.count = 0;
    ctx.world.scene.add(this.mesh);
  }

  /** A new run: the first ship allowed to carry powder will. */
  reset(): void {
    this.dry = 9;
  }

  // ---------------------------------------------------------------- stowing

  /** Decide whether a new ship carries powder, and lash it down. */
  muster(s: Ship): void {
    const k = this.ctx.tuning.powder, w = STOWAGE[s.cls.id];
    if (k <= 0) return;
    if (!rng.chance(w.odds * k + this.dry * 0.05)) {
      this.dry++;
      return;
    }
    this.dry = 0;
    this.stow(s, rng.int(w.min, w.max));
  }

  /** Lash `n` kegs down in clear spots by the rail, in pairs where there is room. */
  stow(s: Ship, n: number): void {
    const { scale } = STOWAGE[s.cls.id], r = 0.87 * scale, d = s.plan;
    const spots = rng.shuffle([...PLACES]);
    let side = rng.sign();
    for (const t of spots) {
      if (s.kegs.length >= n) return;
      if (t > 0.8 && s.cls.length < 20) continue;
      const z = s.form.z(t);
      for (const dz of [0, 2.1 * r]) {
        if (s.kegs.length >= n) return;
        d.at(z + dz);
        A.set(side * (d.wall - r - 0.12), 0, z + dz);
        const x = A.x, step = d.step;
        d.clear(A, r + 0.1, s.kegs);
        // Only where it stands clear of everything without being shoved half across the deck.
        if (Math.abs(A.x - x) > 1.1 || Math.abs(A.z - z - dz) > 1.6 || Math.abs(A.x) < 0.3) continue;
        d.at(A.z);
        if (d.step !== step || Math.abs(A.x) > d.wall - r * 0.7) continue;
        if ([...d.posts, ...s.kegs].some((p) => Math.hypot(p.x - A.x, p.z - A.z) < p.r + r - 0.05)) continue;
        const h = d.hatch;
        if (A.z > h.z0 - r && A.z < h.z1 + r && Math.abs(A.x) < h.x + r) continue;
        s.kegs.push({
          ship: s, x: A.x, y: d.f + 0.95 * scale, z: A.z, r, top: d.f + 1.9 * scale, scale,
          turn: new Quaternion().setFromAxisAngle(UP, rng.range(0, 6.28)), fuse: -1, slack: 0, gone: false,
        });
      }
      side = -side;
    }
  }

  // ---------------------------------------------------------------- queries

  at(k: Keg, out: Vector3, up = 0): Vector3 {
    return k.ship.pieceAt(k.z).world(out.set(k.x, k.y + up, k.z), out);
  }

  get count(): number {
    let n = 0;
    for (const s of this.ctx.fleet.ships) n += s.kegs.length;
    return n;
  }

  /** The keg an arm could reach that lies closest to the line of sight, unless a hull is in the way. */
  pick(o: Vector3, d: Vector3, reach: number, body: Vector3): { keg: Keg; score: number } | null {
    let best: Keg | null = null, bs = 1e9;
    for (const s of this.ctx.fleet.ships) {
      for (const k of s.kegs) {
        this.at(k, A);
        const q = A.distanceTo(body);
        if (q > reach) continue;
        const along = B.subVectors(A, o).dot(d);
        if (along < 2) continue;
        const off = B.addScaledVector(d, -along).length() / along;
        const score = off * 60 + q * 0.12 - (k.fuse >= 0 ? 3 : 0);
        if (off > 0.1 || score > bs || this.hidden(s, o, A)) continue;
        bs = score;
        best = k;
      }
    }
    return best && { keg: best, score: bs };
  }

  private hidden(s: Ship, from: Vector3, to: Vector3): boolean {
    for (let i = 0; i < 7; i++) {
      B.lerpVectors(from, to, 0.3 + i * 0.1);
      if (s.contains(s.pieces[0].local(B, C), -0.5)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- setting them off

  light(k: Keg, fuse: number): void {
    if (k.gone) return;
    if (k.fuse >= 0) {
      k.fuse = Math.min(k.fuse, fuse);
      return;
    }
    k.fuse = fuse;
    this.ctx.events.emit('kegLit', { pos: this.at(k, new Vector3()), fuse });
  }

  /** A blow landed on this hull. Powder close to it does not forgive. */
  jar(s: Ship, pos: Vector3, reach: number): void {
    for (const k of s.kegs) {
      const q = this.at(k, A).distanceTo(pos) - k.r;
      if (q < reach) this.light(k, q < 1.2 ? 0.06 : 0.3 + q * 0.06);
    }
  }

  /** An explosion nearby. */
  shock(s: Ship, pos: Vector3, radius: number): void {
    for (const k of s.kegs) {
      const q = this.at(k, A).distanceTo(pos);
      if (q < radius) this.light(k, 0.14 + q * 0.035);
    }
  }

  /** Did a tentacle just come down on one? */
  sweep(a: Vector3, b: Vector3, r: number, visit: (k: Keg) => void): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.kegs.length || s.pos.distanceTo(a) > s.radius + 8) continue;
      for (const k of s.kegs) {
        this.at(k, A);
        if (closestOnSegment(A, a, b, B), A.distanceTo(B) < r + k.r) visit(k);
      }
    }
  }

  /** Iron or timber crosses the deck. Returns true if a keg was in the way. */
  touch(a: Vector3, b: Vector3, r: number, spare: Ship | null = null): boolean {
    let hit = false;
    this.sweep(a, b, r, (k) => {
      if (k.ship === spare) return;
      this.light(k, 0.02);
      hit = true;
    });
    return hit;
  }

  /** She is lost. Some of it burns with her, and the rest floats off as she goes. */
  doom(s: Ship): void {
    for (const k of s.kegs) if (rng.chance(0.55)) this.light(k, rng.range(0.35, 2));
  }

  // ---------------------------------------------------------------- letting go

  private remove(k: Keg): void {
    k.gone = true;
    const i = k.ship.kegs.indexOf(k);
    if (i >= 0) k.ship.kegs.splice(i, 1);
  }

  /** Take it off the deck: from here on it is an ordinary loose keg, still burning if it was. */
  pluck(k: Keg): Loose | null {
    if (k.gone) return null;
    const p = k.ship.pieceAt(k.z);
    const pos = this.at(k, new Vector3());
    const d = this.ctx.debris.toss('keg', pos, p.body.pointVel(pos, B), k.scale);
    if (!d) return null;
    d.quat.copy(p.body.quat).multiply(k.turn);
    d.ang.multiplyScalar(0.3);
    d.fuse = k.fuse;
    this.remove(k);
    return d;
  }

  private explode(k: Keg): void {
    const { ctx } = this, s = k.ship, p = s.pieceAt(k.z);
    const { fx, events, fleet, mosas, vitals, kraken, crew, debris } = ctx;
    const pos = this.at(k, new Vector3());
    const under = pos.y < seaHeight(pos.x, pos.z) - 1;
    this.remove(k);
    fx.explosion(pos, 1.1 + 0.4 * k.scale);
    fx.woodBurst(pos, UP, 2);
    fx.sparks(pos, UP, 26, 30);
    fx.shake(0.42, pos);
    events.emit('explosion', { pos: pos.clone(), size: 1.5, under });
    events.emit('kegBlast', { pos: pos.clone(), cls: s.cls.id });
    if (pos.distanceTo(ctx.rig.camera.position) < 90) ctx.hitstop(0.05);
    // Decks are not armoured. The keel is: she squats under it and rolls away from the blast.
    if (s.solid) {
      const { x, z } = k;
      s.hit({ pos, dir: UP, amount: (95 + 0.05 * s.maxHp) / (1 - s.cls.armor), impulse: 0, method: 'keg', heavy: true, radial: 9.5 });
      p.body.addImpulseAt(A.copy(DOWN).multiplyScalar(p.body.mass * 4.5 * Math.min(1, Math.sqrt(60 / p.body.mass))), pos);
      for (const m of s.masts) if (m.state === 'up' && Math.abs(m.parts.z - z) < 6) s.hitMast(m, 58, A.set(-Math.sign(x), 0, rng.range(-0.4, 0.4)).applyQuaternion(s.body.quat).normalize().clone(), pos);
    } else crew.blast(s, pos, null, 9.5, 1.3);
    // Neighbours, beasts, flotsam, and a Kraken with its face in it.
    fleet.blast(pos, BLAST, 60, 'keg', true, 0.5, s);
    mosas.blast(pos, BLAST + 2, 60, 'keg');
    debris.rattle(pos, BLAST);
    this.shock(s, pos, CHAIN);
    const q = kraken.center(A).distanceTo(pos);
    if (q < 9) vitals.damage(10 * ctx.tuning.damage * clamp(1.4 - q / 9, 0.4, 1), pos, 'keg');
  }

  // ---------------------------------------------------------------- simulation

  step(dt: number): void {
    this.t += dt;
    const { ctx } = this;
    for (const s of ctx.fleet.ships) {
      for (let i = s.kegs.length - 1; i >= 0; i--) {
        const k = s.kegs[i];
        if (!k) continue;
        if (k.fuse >= 0) {
          k.fuse -= dt;
          if (vrng.chance(dt * 40)) ctx.fx.fuse(this.at(k, A, 1.15 * k.scale));
          if (k.fuse <= 0) {
            this.explode(k);
            continue;
          }
          // Fire finds the powder of a ship that is nearly done. The flagship has to be finished by hand.
        } else if (s.alive && !s.cls.boss && s.hp < s.maxHp * 0.28 && rng.chance(dt * 0.05)) this.light(k, rng.range(1.6, 2.4));
        // Rope only holds so much. Rolled far enough, or drowned, they come adrift.
        const p = s.pieceAt(k.z), up = A.copy(UP).applyQuaternion(p.body.quat).y;
        this.at(k, B);
        const wet = seaHeight(B.x, B.z) - B.y > 1.2;
        k.slack = clamp(k.slack + dt * (up < 0.74 ? 0.6 + (0.74 - up) * 7 : wet ? 1.6 : -0.5), 0, 1);
        if (k.slack >= 1) {
          const d = this.pluck(k);
          if (d) {
            // Down the slope of the deck and over the side.
            A.copy(UP).applyQuaternion(p.body.quat).setY(0);
            d.vel.addScaledVector(A, 5).y += 1.5;
          } else this.remove(k);
        }
      }
    }
  }

  clear(): void {
    this.mesh.count = 0;
  }

  present(): void {
    // A slow ember in the paint, so they read as a threat from across the bay.
    this.mat.emissiveIntensity = 0.3 + 0.16 * Math.sin(this.t * 3.1);
    let n = 0;
    for (const s of this.ctx.fleet.ships) {
      for (const k of s.kegs) {
        if (n >= CAP) break;
        // A lit one strains at its hoops.
        const j = k.fuse >= 0 ? 1.05 + 0.09 * Math.sin(this.t * 46) : 1;
        L.compose(A.set(k.x, k.y, k.z), k.turn, S.set(k.scale * j, k.scale, k.scale * j));
        this.mesh.setMatrixAt(n++, M.multiplyMatrices(s.pieceAt(k.z).group.matrix, L));
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
