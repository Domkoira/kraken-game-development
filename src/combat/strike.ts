/**
 * Tentacle strikes. Alternating whips build to a two-armed slam; a flick of the mouse overrides the
 * direction. Contact is tested against the simulated arm, node by node, so reach, momentum and
 * angle genuinely matter.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { launchSpeed } from '../core/impact';
import { clamp, closestOnSegment, rng, segDistance, UP } from '../core/math';
import type { Pirate } from '../enemies/crew';
import type { Keg } from '../enemies/powder';
import type { Mosa } from '../enemies/mosasaur';
import type { Mast, Ship } from '../enemies/ship';
import { poseStrike, rootOf, type SwingShape } from '../player/poses';
import { NODES, type Tentacle } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import type { Ribbon } from '../fx/trails';

export const REACH = 31;
type Kind = 'left' | 'right' | 'slam' | 'upper';

interface Swing {
  arms: Tentacle[];
  shapes: SwingShape[];
  ribbons: Ribbon[];
  t: number;
  kind: Kind;
  heavy: boolean;
  damage: number;
  end: number;
  hits: Set<unknown>;
  ambush: boolean;
  /** What striking out of hiding is worth against a ship. */
  edge: number;
  connected: boolean;
  aim: Vector3;
  /** The mast this blow was aimed at. The hull does not stop it on the way there. */
  mast: Mast | null;
  /** The same for a powder keg on deck, and for the man at the wheel. */
  keg: Keg | null;
  man: Pirate | null;
  /** Whatever carries the mark along while the arm is on its way. */
  ship: Ship | null;
  beast: Mosa | null;
}

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const N = new Vector3();
const V = new Vector3();
/** Which way the lens is shoved. Its own: blows are felt in the middle of a sweep that is still using the rest. */
const SHOVE = new Vector3();
/** Speed at which a whip, and a slam, usually lands. The arm is fastest at full stretch and slower close in. */
const WHIP = 238;
const SLAM = 188;

export class Strike {
  private readonly swings: Swing[] = [];
  private buffer = 0;
  private lock = 0;
  private chain = 0;
  private sinceLast = 9;
  private lastSide: 'left' | 'right' = 'left';
  /** The arm that led the last blow. */
  private led: Tentacle | null = null;
  /** Seconds of empowered attack left after a perfect block. */
  riposte = 0;
  frenzy = 0;
  /** Seconds since a swing last connected; drives the crosshair and camera. */
  sinceHit = 9;

  constructor(private readonly ctx: Ctx) {}

  get busy(): boolean {
    return this.swings.some((s) => s.t < s.shapes[0].wind + s.shapes[0].swing);
  }
  get active(): boolean {
    return this.swings.length > 0;
  }

  press(): void {
    this.buffer = 0.24;
  }

  /** Hand over the arm that struck last, once its blow is spent. */
  lend(): Tentacle | null {
    const a = this.led;
    if (!a || this.sinceLast > 1.3 || this.buffer > 0) return null;
    const k = this.swings.findIndex((s) => s.arms.includes(a));
    if (k < 0) return a.free ? a : null;
    const s = this.swings[k], sh = s.shapes[s.arms.indexOf(a)];
    if (s.t < sh.wind + sh.swing + 0.04) return null;
    for (const o of s.arms) if (o !== a && o.task === 'strike') o.setTask('retract');
    this.swings.splice(k, 1);
    return a;
  }

  cancel(): void {
    for (const s of this.swings) for (const a of s.arms) if (a.task === 'strike') a.setTask('idle');
    this.swings.length = 0;
    this.buffer = 0;
  }

  step(dt: number): void {
    const { ctx } = this;
    this.buffer -= dt;
    this.lock -= dt;
    this.sinceLast += dt;
    this.sinceHit += dt;
    this.riposte = Math.max(0, this.riposte - dt);
    this.frenzy = Math.max(0, this.frenzy - dt);
    if (this.sinceLast > 1.05) this.chain = 0;
    if (this.buffer > 0 && this.lock <= 0 && !ctx.vitals.dead && !ctx.rupture.charging) this.begin();
    const speed = ctx.stats.haste * (this.frenzy > 0 ? 1.3 : 1);
    for (let i = this.swings.length - 1; i >= 0; i--) {
      const s = this.swings[i];
      s.t += dt * speed;
      this.follow(s, dt);
      if (s.t >= s.end) {
        if (!s.connected) ctx.events.emit('strikeWhiff', { pos: ctx.kraken.body.pos });
        for (const a of s.arms) if (a.task === 'strike') a.setTask('idle');
        this.swings.splice(i, 1);
      }
    }
  }

  /** A ship sails on during the blow, and a man at her wheel with her. The arm goes where he will be. */
  private follow(s: Swing, dt: number): void {
    if (s.ship) V.copy(s.ship.vel);
    else if (s.beast) V.copy(s.beast.dir).multiplyScalar(s.beast.speed * 0.6);
    else return;
    for (const sh of s.shapes) if (sh.hitAt < 0) sh.target.addScaledVector(V, dt);
  }

  /** Pose the arms. Runs before the arm simulation. */
  pose(): void {
    const b = this.ctx.kraken.body;
    for (const s of this.swings) s.arms.forEach((a, i) => poseStrike(a, b, s.shapes[i], s.t));
  }

  private arm(first: number, second: number): Tentacle | null {
    const { arms } = this.ctx.kraken;
    for (const i of [first, second]) if (arms[i].free) return arms[i];
    // Everything is busy: steal the older swing on that side.
    for (const i of [first, second]) if (arms[i].task === 'strike') {
      const k = this.swings.findIndex((s) => s.arms.includes(arms[i]) && s.t > s.shapes[0].wind + s.shapes[0].swing * 0.8);
      if (k < 0) continue;
      for (const a of this.swings[k].arms) if (a !== arms[i]) a.setTask('idle');
      this.swings.splice(k, 1);
      return arms[i];
    }
    return null;
  }

  private direction(): Kind {
    const { aim } = this.ctx.grab;
    const fx = aim.flickX, fy = aim.flickY;
    if (Math.max(Math.abs(fx), Math.abs(fy) * 1.25) > 2.4) {
      if (Math.abs(fx) > Math.abs(fy) * 1.25) return fx > 0 ? 'left' : 'right';
      return fy > 0 ? 'upper' : 'slam';
    }
    if (this.chain >= 2) return this.ctx.rig.pitch > 0.42 ? 'upper' : 'slam';
    return this.lastSide === 'left' ? 'right' : 'left';
  }

  private begin(): void {
    const { ctx } = this;
    const { kraken, stats, awareness, fx, events } = ctx;
    const aim = ctx.grab.aim;
    const b = kraken.body;
    const kind = this.direction();
    const heavy = kind === 'slam' || kind === 'upper';
    const arms: Tentacle[] = [];
    if (heavy) {
      const r = this.arm(0, 1), l = this.arm(7, 6);
      if (r) arms.push(r);
      if (l) arms.push(l);
    } else {
      const a = kind === 'right' ? this.arm(0, 1) : this.arm(7, 6);
      if (a) arms.push(a);
      this.lastSide = kind === 'right' ? 'right' : 'left';
    }
    if (!arms.length) return;
    this.buffer = 0;
    this.sinceLast = 0;
    this.led = arms[0];
    this.chain = this.chain >= 2 ? 0 : this.chain + 1;

    const reach = REACH * stats.reach;
    const target = new Vector3();
    const far = Math.min(aim.hit.kind === 'none' ? 24 : aim.hit.dist, reach + 2);
    kraken.center(target).addScaledVector(aim.dir, far);
    // Caught on a rope, a blow toward it goes for the rope, unless something solid is right there.
    if (aim.hit.kind === 'none' || aim.hit.dist > 16) ctx.harpoons.cutPoint(kraken.center(C), aim.dir, target);
    // Commit the body behind the blow when the target is just out of reach.
    if (aim.hit.kind !== 'none' && aim.hit.dist > 21 && aim.hit.dist < reach + 14 && !b.airborne) {
      b.vel.addScaledVector(aim.dir, clamp((aim.hit.dist - 21) * 1.15, 3, 19));
    }

    const into = clamp(b.vel.dot(aim.dir) / 31, 0, 1);
    // A slam lands both arms, so each carries a little more than a single whip.
    let damage = (heavy ? (arms.length > 1 ? 27 : 40) : 20) * stats.strike * (1 + into * 0.35);
    const ambush = awareness.canAmbush;
    if (this.riposte > 0) {
      damage *= 1.6;
      this.riposte = 0;
    }

    const right = ctx.rig.right;
    const mast = aim.hit.kind === 'mast' ? aim.hit.mast : null;
    const keg = aim.hit.kind === 'keg' ? aim.hit.keg : null;
    const { man } = aim.hit;
    const shapes = arms.map((a, i): SwingShape => {
      const axis = new Vector3(), t = target.clone();
      rootOf(a, b, A);
      V.subVectors(target, A).normalize();
      if (kind === 'left' || kind === 'right') {
        // Tilt each whip a little so successive swings never trace the same line.
        // One meant for the rigging or the deck comes down from above, clear of the rail.
        axis.copy(UP).addScaledVector(right, (kind === 'right' ? 1 : -1) * (mast ? -0.6 : keg || man ? -0.9 : rng.range(0.15, 0.4)));
      } else {
        axis.copy(right);
        t.addScaledVector(right, (i === 0 ? 1 : -1) * (arms.length > 1 ? 1.7 : 0));
      }
      axis.addScaledVector(V, -axis.dot(V)).normalize();
      const sign = kind === 'right' ? -1 : kind === 'left' ? 1 : kind === 'slam' ? 1 : -1;
      return {
        target: t, axis, wound: sign * (heavy ? 2.15 : 1.9), through: -sign * (heavy ? 0.7 : 1.0), wind: heavy ? 0.19 : 0.1, swing: heavy ? 0.23 : 0.21, hitAt: -1,
      };
    });
    for (const a of arms) a.setTask('strike');
    const ribbons = arms.map((a) => ctx.trails.take(a, this.frenzy > 0 ? 0xff9a86 : ambush ? 0x7dffe6 : 0xbfeff5, heavy ? 1.15 : 0.75));
    this.swings.push({ arms, shapes, ribbons, t: 0, kind, heavy, damage, end: heavy ? 0.74 : 0.5, hits: new Set(), ambush, edge: awareness.edge(), connected: false, aim: aim.dir.clone(), mast, keg, man, ship: aim.hit.ship, beast: aim.hit.mosa });
    this.lock = (heavy ? 0.6 : 0.32) / (stats.haste * (this.frenzy > 0 ? 1.3 : 1));
    ctx.guard.suspend(heavy ? 0.5 : 0.36);
    events.emit('strikeSwing', { pos: arms[0].tip(new Vector3()), heavy });
    if (b.depth > 0) fx.bubbles(arms[0].tip(A), 5, 1.5);
  }

  /**
   * How much of a full blow this contact is: the arm's own speed where it landed, and how squarely. A side lash always
   * comes in along the planks a little, a slam always from above, so each is measured against its own kind.
   */
  private force(s: Swing, v: number, square: number): number {
    const k = s.heavy ? Math.pow(v / SLAM, 1.15) * (0.76 + 0.3 * square) : Math.pow(v / WHIP, 1.15) * (0.87 + 0.48 * square);
    return clamp(k, 0.5, 1.5);
  }

  /** Collision. Runs after the arm simulation, using this step's true motion. */
  collide(dt: number): void {
    const { ctx } = this;
    const { crew, debris, harpoons, mosas, powder, shots, fx } = ctx;
    for (const s of this.swings) {
      const sh = s.shapes[0];
      if (s.t < sh.wind * 0.8 || s.t > sh.wind + sh.swing + 0.13) continue;
      const over = (!!s.mast && s.mast.state === 'up' && !s.hits.has(s.mast)) || (!!s.keg && !s.keg.gone && !s.hits.has(s.keg)) || (!!s.man?.ship && !s.hits.has(s.man));
      const clear = over && s.t < sh.wind + sh.swing * 1.1;
      for (let ai = 0; ai < s.arms.length; ai++) {
        const a = s.arms[ai], shape = s.shapes[ai];
        a.node(15, A);
        a.tip(B);
        s.ribbons[ai].push(A, B, dt);
        const under = B.y < seaHeight(B.x, B.z);
        if (under) fx.bubbles(B, 1, 0.7);
        if (shape.hitAt >= 0) continue;
        for (let i = NODES - 1; i >= 7; i--) {
          const j = i * 3;
          A.set(a.o[j], a.o[j + 1], a.o[j + 2]);
          B.set(a.p[j], a.p[j + 1], a.p[j + 2]);
          V.subVectors(B, A);
          const v = V.length() / dt;
          if (v < 15) continue;
          V.normalize();
          if (i > 9 && (i & 1)) harpoons.slash(A, B);
          crew.sweep(A, B, 1.9, (p) => {
            if (s.hits.has(p)) return;
            s.hits.add(p);
            // An arm that comes down on him does not drive him into the planks: it carries him off with it.
            C.copy(V);
            if (C.y < 0) C.setY(C.y * 0.15).addScaledVector(D.copy(s.aim).setY(0), 0.25).normalize();
            C.multiplyScalar(rng.range(13, 20)).addScaledVector(UP, rng.range(7, 12));
            crew.eject(p, C, D.copy(A).addScaledVector(V, -1));
            fx.blood(p.pos, 0.6);
            ctx.events.emit('strikeHit', { pos: p.pos.clone(), heavy: false, kind: 'crew', damage: 0, ambush: false });
            ctx.events.emit('crewFlung', { pos: p.pos.clone(), count: 1 });
          });
          powder.sweep(A, B, 1.5, (k) => {
            if (s.hits.has(k)) return;
            s.hits.add(k);
            powder.light(k, 0.04);
            this.feel(s, powder.at(k, new Vector3()), 0.8);
            ctx.awareness.reveal(4);
          });
          for (const d of debris.items) {
            if (d.held || d.dead || s.hits.has(d) || d.thrown >= 0 && d.thrown < 0.3) continue;
            closestOnSegment(d.pos, A, B, C);
            if (C.distanceTo(d.pos) > d.radius + 1.5 + (d.half ? d.half * 0.4 : 0)) continue;
            s.hits.add(d);
            // Bat it where the crosshair points, as far as its weight allows.
            const send = Math.min(s.heavy ? 58 : 47, launchSpeed(d.mass, s.heavy ? 0.6 : 0.32));
            debris.launch(d, C.copy(ctx.grab.aim.point).sub(d.pos).normalize().multiplyScalar(send).addScaledVector(UP, 4));
            fx.sparks(d.pos, V, 6, 16);
            this.feel(s, d.pos, 0.35);
            ctx.events.emit('strikeHit', { pos: d.pos.clone(), heavy: s.heavy, kind: 'debris', damage: 0, ambush: false });
          }
          if (i > 11) shots.swat(A, B, 1.9);
          if (this.masts(s, a, i, V, v)) continue;
          if (!clear && this.hull(s, shape, a, i, A, B, v)) break;
          const m = mosas.sweep(A, B, a.radius[i] + 0.5);
          if (m && !s.hits.has(m)) {
            s.hits.add(m);
            const helpless = m.helpless;
            C.copy(B);
            const force = this.force(s, v, s.heavy ? 0.8 : 0.27);
            const edge = ctx.awareness.edge(m);
            mosas.hurt(m, s.damage * 1.45 * edge * force, C.clone(), V.clone(), 'strike', (s.heavy ? 58 : 25) * force * (edge > 1 ? 1.5 : 1));
            shape.hitAt = s.t;
            a.landed = true;
            this.feel(s, C, (helpless ? 1.1 : 0.9) * Math.sqrt(force));
            ctx.events.emit('strikeHit', { pos: C.clone(), heavy: s.heavy, kind: 'mosasaur', damage: s.damage * force, ambush: edge > 1 });
            ctx.vitals.gain(s.heavy ? 3.5 : 1.8);
            break;
          }
        }
      }
    }
  }

  private masts(s: Swing, a: Tentacle, i: number, v: Vector3, speed: number): boolean {
    const force = this.force(s, speed, s.heavy ? 0.8 : 0.27);
    for (const ship of this.ctx.fleet.ships) {
      if (!ship.solid || ship.gap(B) > 26) continue;
      for (const m of ship.masts) {
        if (m.state !== 'up' || s.hits.has(m)) continue;
        const p = ship.pieceAt(m.parts.z);
        p.world(C.set(0, m.parts.base + 1.5, m.parts.z), C);
        p.world(D.set(0, m.parts.base + m.parts.h * 0.95, m.parts.z), D);
        if (segDistance(A, B, C, D) > a.radius[i] + (m === s.mast ? 1.7 : 0.9)) continue;
        s.hits.add(m);
        const at = B.clone();
        const down = ship.hitMast(m, s.damage * s.edge * 1.35 * Math.max(0.8, force), v.clone(), at);
        ship.hit({ pos: at.clone().lerp(C, 0.55), dir: v.clone(), amount: s.damage * s.edge * 0.35, impulse: 0, method: 'strike', heavy: false });
        this.feel(s, at, down ? 1.2 : 0.6);
        this.ctx.awareness.reveal(4);
        this.ctx.events.emit('strikeHit', { pos: at, heavy: down, kind: 'mast', damage: s.damage, ambush: s.ambush });
        this.ctx.vitals.gain(1.8);
        return true;
      }
    }
    return false;
  }

  private hull(s: Swing, shape: SwingShape, a: Tentacle, i: number, from: Vector3, to: Vector3, speed: number): boolean {
    const { ctx } = this;
    for (const ship of ctx.fleet.ships) {
      if (!ship.solid || ship.gap(to) > 4) continue;
      if (!ship.sweep(from, to, a.radius[i] * 0.8, C)) continue;
      // Contact ends this arm's swing whether or not the hull was already hit.
      shape.hitAt = s.t;
      a.landed = true;
      a.flash = 1;
      const at = C.clone();
      const dir = V.clone().multiplyScalar(0.7).addScaledVector(s.aim, 0.55).normalize();
      const first = !s.hits.has(ship);
      s.hits.add(ship);
      const piece = ship.pieceNear(at);
      const met = ship.penetration(piece.local(at, D), 2, N, piece) > 0;
      const force = this.force(s, speed, met ? Math.max(0, -N.applyQuaternion(piece.body.quat).dot(V)) : s.heavy ? 0.8 : 0.27);
      const k = (first ? 1 : 0.3) * force;
      if (first && s.ambush) ship.startle(1.2 + 2.2 * ctx.awareness.guise);
      const dealt = ship.hit({ pos: at, dir, amount: s.damage * s.edge * k, impulse: (s.heavy ? 215 : 115) * clamp(Math.sqrt(ship.cls.mass / 60), 1, 3.4) * k * Math.sqrt(ctx.stats.strike), method: 'strike', heavy: s.heavy });
      ctx.fx.woodBurst(at, dir.clone().negate().addScaledVector(UP, 0.4).normalize(), (s.heavy ? 1.8 : 1) * Math.sqrt(force));
      if (first) {
        this.feel(s, at, Math.sqrt(force));
        ctx.awareness.reveal(4);
        ctx.events.emit('strikeHit', { pos: at, heavy: s.heavy, kind: 'ship', damage: dealt, ambush: s.ambush });
        if (ship.alive || dealt > 0) ctx.vitals.gain(s.heavy ? 3.5 : 1.8);
      }
      return true;
    }
    return false;
  }

  /** Impact feedback: a beat of stillness, a shove of the lens, light on the arm. */
  private feel(s: Swing, at: Vector3, k: number): void {
    const { ctx } = this;
    s.connected = true;
    this.sinceHit = 0;
    for (const a of s.arms) a.flash = Math.max(a.flash, 0.8 * k);
    ctx.hitstop((s.heavy ? 0.085 : 0.042) * Math.min(k, 1.2));
    ctx.rig.punch(SHOVE.subVectors(at, ctx.kraken.body.pos).normalize(), (s.heavy ? 1.15 : 0.55) * k);
    ctx.fx.shake((s.heavy ? 0.42 : 0.2) * k, at);
    ctx.rig.fovKick -= (s.heavy ? 3 : 1.2) * k;
  }
}
