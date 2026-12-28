/**
 * Pirates. They man the guns, point, duck, fight for their balance, get knocked flat, slide down a heeling deck, hang
 * from the rail, go over the side, swim for it, hold on to wreckage, run out of breath, are rescued by other ships,
 * and are, above all, edible. On their feet they are animated; the moment something hits them they are a body with
 * weight, until they can stand or swim again.
 */
import { Quaternion, Vector3, Color } from 'three';
import type { Ctx } from '../core/context';
import type { Cry } from '../core/events';
import { angleDelta, clamp, closestOnSegment, damp, easeInOut, rng, saturate, smoothstep, TAU, UP, vrng } from '../core/math';
import { seaHeight } from '../world/waves';
import type { Loose } from './debris';
import { Figures, Pose, stand, type Bearing, IRON, MASK } from './figure';
import { Ragdoll, type Ground } from './ragdoll';
import type { Piece, Ship } from './ship';

export interface Pirate {
  /** On his feet, knocked down, getting up, hanging on by his hands, in flight, in the water, in your grip, drowning. */
  state: 'deck' | 'down' | 'rise' | 'cling' | 'air' | 'swim' | 'held' | 'drown';
  ship: Ship | null;
  /** Ship-space foot position while aboard. */
  local: Vector3;
  goal: Vector3;
  /** Where his feet are, or would be: always 1.1 m below his middle. */
  pos: Vector3;
  vel: Vector3;
  yaw: number;
  phase: number;
  t: number;
  /** Countdown before jumping from a doomed ship, or -1. */
  jump: number;
  scale: number;
  coat: Color;
  /** Iron, or a mask: what else he wears. */
  kit: number;
  /** Master of the ship he is on, or was. */
  captain: boolean;
  marine: boolean;
  reload: number;
  panic: number;
  thrown: boolean;
  dead: boolean;
  moving: boolean;
  /** His body, while he is not in charge of it. */
  doll: Ragdoll | null;
  /** Seconds before he can think of standing. */
  daze: number;
  /** Seconds he has lain still. */
  rest: number;
  /** Knocked off a ship by force, and not yet in the sea. */
  cast: boolean;
  /** The pose he is moving out of, in the space of his ship or relative to `pos`, and how much of it is left. */
  from: Pose | null;
  mix: number;
  fade: number;
  /** 0 a coward .. 1 a brute. What he does when it all goes wrong follows from it. */
  nerve: number;
  /** His voice, 0..1, and seconds until he will use it again. */
  voice: number;
  hush: number;
  /** When his ship is lost: over the side, up to whichever end is highest, or hold on. */
  fate: 'leap' | 'climb' | 'hold';
  /** Seconds his hands will last. */
  grasp: number;
  /** Seconds of breath, and whether he is spending them. */
  breath: number;
  under: boolean;
  /** Seconds of ducking with his arms over his head, and of pointing at the monster. */
  cower: number;
  point: number;
  /** Fighting for his balance, 0..1. */
  reel: number;
  /** Seconds left of climbing the ship's side, out of the sea. */
  board: number;
  /** The wreckage he is making for, whether he has it, and where he hangs from it: along it, and to which side. */
  raft: Loose | null;
  aboardRaft: boolean;
  along: number;
  side: number;
}

/** How the deck is moving under a crew: its speed at the last step, and its acceleration, smoothed. */
interface Feel {
  v: Vector3;
  w: Vector3;
  a: Vector3;
  /** When her crew last had sight of you. */
  saw: number;
}

const CAP = 170;
/** Middle of the body above the soles. */
const MID = 1.1;
/** Seconds a man takes to get back on his feet. */
const RISE = 0.95;
/** Seconds to climb a ship's side. */
const CLIMB = 2.1;
/** Seconds a man can hold his breath. */
const LUNGS = 13;
/** Seconds before the next man may cry out in the same way: a deck full of men is a chorus, not a machine. */
const GAP: Record<Cry, number> = { grabbed: 0.3, thrown: 0.2, fall: 0.35, panic: 0.5, alarm: 1.4, hurt: 0.25, strain: 1, drown: 0.9, gasp: 0.35 };
/** How many can hold on to one thing. */
const ROOM: Partial<Record<Loose['kind'], number>> = { barrel: 1, crate: 2, timber: 2, mast: 4 };
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const O = new Vector3();
const FLOW = new Vector3();
const FEET = new Vector3();
const AX = new Vector3();
/** Where the two hands go on whatever `purchase` found, in ship space. */
const G1 = new Vector3();
const G2 = new Vector3();
const Q = new Quaternion();
const Q2 = new Quaternion();
const P1 = new Pose();
const P2 = new Pose();
const XAXIS = new Vector3(1, 0, 0);
const how: Bearing = { lift: 0, stride: 0, phase: 0, flail: 0, crouch: 0, afloat: false, aiming: false, crawl: 0, point: false };

let groundId = 1;

export class Crew {
  readonly all: Pirate[] = [];
  private readonly figures = new Figures(CAP);
  private readonly captains = new Figures(16, true);
  private readonly spare: Ragdoll[] = [];
  private readonly grounds = new WeakMap<Piece, Ground>();
  private readonly feel = new WeakMap<Ship, Feel>();
  /** When each kind of cry may next be heard. */
  private readonly quiet: Partial<Record<Cry, number>> = {};
  /** How many hold on to what. */
  private readonly riders = new Map<Loose, number>();
  private clock = 0;

  constructor(private readonly ctx: Ctx) {
    ctx.world.scene.add(this.figures.mesh, this.captains.mesh);
  }

  clear(): void {
    for (const p of this.all) this.limber(p);
    this.all.length = 0;
  }

  private make(s: Ship): Pirate {
    const { cls } = s;
    const masked = (cls.boss ? 0.42 : cls.length > 20 ? 0.12 : 0.03) + (s.grim ? 0.34 : 0);
    return {
      state: 'deck', ship: null, local: new Vector3(), goal: new Vector3(), pos: new Vector3(), vel: new Vector3(),
      yaw: rng.range(0, TAU), phase: rng.range(0, TAU), t: 0, jump: -1, scale: rng.range(1.08, 1.26), coat: new Color(rng.pick(cls.pal.coat)),
      kit: vrng.chance(masked) ? MASK : 0, captain: false,
      marine: false, reload: rng.range(1.5, 5), panic: 0, thrown: false, dead: false, moving: false,
      doll: null, daze: 0, rest: 0, cast: false, from: null, mix: 0, fade: 1,
      nerve: vrng.next(), voice: vrng.next(), hush: vrng.range(0, 2), fate: 'leap', grasp: 0, breath: LUNGS, under: false,
      cower: 0, point: 0, reel: 0, board: 0, raft: null, aboardRaft: false, along: 0, side: 1,
    };
  }

  /** He cries out, unless he only just did or enough others are at it already. */
  private cry(p: Pirate, kind: Cry, now = false): void {
    if (now) p.hush = 0;
    if (p.hush > 0 || (this.quiet[kind] ?? 0) > this.clock) return;
    p.hush = vrng.range(1.1, 2.8);
    this.quiet[kind] = this.clock + GAP[kind] * vrng.range(0.7, 1.7);
    this.ctx.events.emit('crewVoice', { pos: new Vector3(p.pos.x, p.pos.y + 1.6, p.pos.z), cry: kind, who: p.voice });
  }

  /** In the water, something soft has just closed round his leg. */
  dread(p: Pirate): void {
    if (p.dead || p.doll || p.state !== 'swim') return;
    p.panic = 1;
    p.vel.y += 1.4;
    this.cry(p, 'panic', true);
  }

  /** Share of a crew that carries muskets. */
  private marines(s: Ship): number {
    return s.cls.boss ? 0.5 : s.cls.length > 40 ? 0.42 : s.cls.length > 26 ? 0.18 : 0;
  }

  /** Put a full crew aboard. */
  muster(s: Ship): void {
    const share = this.marines(s);
    for (let i = 0; i < s.cls.crew && this.all.length < CAP; i++) {
      const p = this.make(s);
      p.ship = s;
      if (!i) this.appoint(p, s);
      this.post(p, p.local);
      p.local.y = s.plan.floor(p.local.z);
      s.pieces[0].world(p.local, p.pos);
      this.post(p, p.goal);
      p.marine = rng.next() < share && !p.captain;
      if (p.marine) p.kit |= IRON;
      this.all.push(p);
    }
  }

  /** The first man aboard is her master, and stands taller than the rest. */
  private appoint(p: Pirate, s: Ship): void {
    const { cls } = s;
    p.captain = true;
    p.scale = cls.boss ? 1.85 : cls.length > 40 ? 1.62 : cls.length > 20 ? 1.52 : 1.4;
    p.coat.setHex(cls.boss ? 0x1a1420 : cls.pal.coat[1]);
    p.kit = cls.boss ? IRON : 0;
    p.nerve = 1;
    s.master = p;
  }

  /** Nobody at the wheel. The matches go out, the ship falls off the wind, and the men look at each other. */
  private bereave(s: Ship): void {
    s.master = null;
    if (!s.alive) return;
    s.startle(2.4);
    s.astray = 13;
    for (const p of this.all) {
      if (p.ship !== s || p.nerve > 0.8) continue;
      p.panic = 1;
      p.point = 0;
      if (vrng.chance(0.25)) this.cry(p, 'panic');
    }
    this.ctx.events.emit('captainLost', { pos: s.pos.clone().setY(s.pos.y + s.cls.height + 4), cls: s.cls.id });
  }

  /** Men from the lower decks take the places of the lost, one at a time, while the ship is upright. */
  private relieve(dt: number): void {
    for (const s of this.ctx.fleet.ships) {
      if (!s.alive || s.reserve <= 0 || s.held || s.righting > 0 || s.tilt > 0.35 || s.hands + s.fallen >= s.cls.crew * 0.6 || this.all.length >= CAP) continue;
      s.relief -= dt;
      if (s.relief > 0) continue;
      s.relief = rng.range(0.7, 1.3) * (s.cls.length > 40 ? 0.8 : 1.5);
      s.reserve--;
      s.hands++;
      const p = this.make(s);
      p.ship = s;
      const z = s.form.z(rng.pick([0.3, 0.5, 0.68]));
      // Up through a hatch.
      p.local.set(rng.range(-0.8, 0.8), s.plan.floor(z) - 1.9, z);
      s.pieces[0].world(p.local, p.pos);
      this.post(p, p.goal);
      p.panic = 0.5;
      p.marine = rng.next() < this.marines(s);
      if (p.marine) p.kit |= IRON;
      this.all.push(p);
    }
  }

  /** Somewhere sensible to stand: by a gun, at the helm, or on open deck. */
  private post(p: Pirate, out: Vector3): void {
    const s = p.ship!;
    if (p.captain) {
      // He has not left that wheel in years.
      out.copy(s.parts.helm);
      out.x += vrng.range(-0.5, 0.5);
      s.plan.clear(out, 0.34, s.kegs);
      out.y = 0;
      return;
    }
    const t = rng.range(0.07, 0.86);
    out.set(rng.range(-0.62, 0.62) * s.form.beam(t), 0, s.form.z(t));
    if (rng.chance(0.45)) {
      const g = rng.pick(s.guns);
      const x = g.mount.x - g.side * rng.range(1.0, 1.8);
      if (g.mount.y > s.form.freeboard * 0.75) out.set(x, 0, g.mount.z + rng.range(-0.9, 0.9));
    } else if (rng.chance(0.12)) out.copy(s.parts.helm);
    s.plan.clear(out, 0.34, s.kegs);
    out.y = 0;
  }

  // ---------------------------------------------------------------- losing one's footing

  /** What a body aboard this piece can touch. */
  private ground(s: Ship, piece: Piece): Ground {
    let g = this.grounds.get(piece);
    if (!g) this.grounds.set(piece, (g = { id: groundId++, piece, plan: s.plan, mast: (i) => s.masts[i].state === 'up', extra: s.kegs }));
    return g;
  }

  /** The ship, if any, whose timbers this point is close enough to touch. */
  private under(at: Vector3, out: { ship: Ship | null }): Ground | null {
    for (const s of this.ctx.fleet.ships) {
      if (s.sunk || s.gone > 0) continue;
      const r = s.radius + 5;
      if (s.pos.distanceToSquared(at) > r * r) continue;
      for (let i = 0; i < s.pieces.length; i++) {
        const piece = s.pieces[i], l = piece.local(at, C);
        if (s.pieces.length > 1 && (i ? l.z < -0.6 : l.z > 0.6)) continue;
        if (Math.abs(l.z) > s.form.half + 2) continue;
        s.plan.at(l.z);
        if (Math.abs(l.x) > s.plan.b + 2 || l.y > s.plan.f + 4 || l.y < s.plan.k - 2) continue;
        out.ship = s;
        return this.ground(s, piece);
      }
    }
    out.ship = null;
    return null;
  }

  /** Give a man over to physics, exactly as he stands. */
  private unhand(p: Pirate): Ragdoll {
    if (p.doll) return p.doll;
    const d = this.spare.pop() ?? new Ragdoll();
    d.start(this.pose(p, P1), p.scale);
    p.doll = d;
    p.mix = 0;
    if (p.ship) p.ship.pieceAt(p.local.z).body.pointVel(p.pos, A);
    else A.copy(p.vel);
    d.launch(A);
    return d;
  }

  private limber(p: Pirate): void {
    if (p.doll) this.spare.push(p.doll);
    p.doll = null;
  }

  /** Read his place off his body. */
  private track(p: Pirate): void {
    const d = p.doll!;
    d.centre(p.pos).y -= MID;
    d.velocity(p.vel);
    if (!(Math.abs(p.pos.x) + Math.abs(p.pos.y) + Math.abs(p.pos.z) < 1e5)) p.dead = true;
  }

  /** Off his feet, still aboard. */
  private topple(p: Pirate, dx: number, dy: number, dz: number, daze: number): void {
    const s = p.ship;
    if (!s) return;
    const d = this.unhand(p);
    d.letGo();
    if (p.state === 'deck') s.hands = Math.max(0, s.hands - 1);
    if (vrng.chance(0.55)) this.cry(p, 'hurt');
    if (p.state !== 'down') {
      p.state = 'down';
      p.t = p.rest = 0;
      p.daze = daze;
    } else p.daze = Math.max(p.daze, daze);
    p.panic = 1;
    d.will = 0.5;
    d.push(dx, dy, dz);
    // The feet stay where they were; the rest of him does not.
    for (let i = 27; i < 39; i += 3) {
      d.v[i] -= dx * 0.8;
      d.v[i + 2] -= dz * 0.8;
    }
  }

  /** Into the air. `from` is where the blow landed, if it was a blow; otherwise he just goes. */
  private fling(p: Pirate, vel: Vector3, from: Vector3 | null, spin = 5): void {
    const d = this.unhand(p), s = p.ship;
    d.letGo();
    p.raft = null;
    p.aboardRaft = p.under = false;
    if (s) {
      if (p.state === 'deck') s.hands = Math.max(0, s.hands - 1);
      p.cast = true;
      p.ship = null;
    }
    p.state = 'air';
    p.t = p.rest = 0;
    p.jump = -1;
    p.thrown = false;
    d.pin = null;
    d.will = 1;
    d.poise = 0;
    d.buoyancy = 1.12;
    if (from) d.blow(from, vel);
    else {
      // A man already on his way is not sent twice as fast by the next blow.
      d.velocity(A).multiplyScalar(0.7).add(vel).clampLength(0, Math.max(42, vel.length()));
      d.launch(A, vrng.dir(B).multiplyScalar(spin));
    }
    this.track(p);
  }

  /**
   * Throw everyone near a blow into the air, and take the legs from under those a little further off.
   * Without a direction they fly every way at once, outward from the blast.
   */
  blast(s: Ship, pos: Vector3, dir: Vector3 | null, radius: number, power: number): number {
    let n = 0;
    const at = O.copy(pos);
    for (const p of this.all) {
      if (p.ship !== s) continue;
      p.panic = Math.max(p.panic, 1);
      s.pieceAt(p.local.z).world(D.copy(p.local).setY(p.local.y + MID), D);
      if (p.doll) p.doll.centre(D);
      const d = D.distanceTo(at);
      if (d > radius) {
        const near = 1 - (d - radius) / (radius * 0.8 + 1.5);
        if (near > 0 && rng.chance(near * power * 0.8)) {
          D.sub(at).setY(0).normalize().multiplyScalar(rng.range(1.5, 4) * power);
          this.topple(p, D.x, rng.range(0.5, 2) * power, D.z, rng.range(0.7, 1.8));
        } else if (p.state === 'deck' && d < radius * 2.6 + 4) p.cower = Math.max(p.cower, vrng.range(0.5, 1.7) * (1.25 - p.nerve));
        continue;
      }
      const k = (1.15 - d / radius) * power;
      if (dir) D.copy(dir);
      else D.sub(at).setY(0).normalize();
      D.multiplyScalar(rng.range(7, 13) * k);
      D.y += rng.range(7, 13) * Math.sqrt(k);
      this.fling(p, D, at);
      n++;
    }
    if (n) this.ctx.events.emit('crewFlung', { pos: at.clone(), count: n });
    return n;
  }

  /** Pirates near a segment (a passing tentacle). */
  sweep(a: Vector3, b: Vector3, r: number, visit: (p: Pirate) => void): void {
    for (const p of this.all) {
      if (p.dead || p.state === 'held' || p.state === 'air' || p.state === 'drown') continue;
      if (Math.abs(p.pos.x - a.x) > 14 || Math.abs(p.pos.z - a.z) > 14) continue;
      A.copy(p.pos).y += 1;
      closestOnSegment(A, a, b, B);
      if (A.distanceToSquared(B) < r * r) visit(p);
    }
  }

  eject(p: Pirate, vel: Vector3, from: Vector3 | null = null): void {
    this.fling(p, D.copy(vel), from, vrng.range(3, 9));
  }

  /** The ship is lost, and every man settles it for himself. */
  abandon(s: Ship): void {
    const T = s.sinkFor;
    for (const p of this.all) {
      if (p.ship !== s) continue;
      const u = rng.next();
      p.fate = p.captain ? 'hold' : u < 0.68 - 0.22 * p.nerve ? 'leap' : u < 0.84 ? 'climb' : 'hold';
      p.jump = p.fate === 'leap' ? T * rng.range(0.04, 0.5) : p.fate === 'climb' ? T * rng.range(0.55, 0.85) : -1;
      p.daze = Math.min(p.daze, rng.range(0.1, 0.9));
      p.panic = 1;
      p.point = 0;
      p.hush = Math.min(p.hush, vrng.range(0, 1.2));
    }
  }

  // ---------------------------------------------------------------- in your grip

  /** Caught by a tentacle, off the deck or out of the sea. */
  seize(p: Pirate): void {
    const d = this.unhand(p);
    if (p.ship && p.state === 'deck') p.ship.hands = Math.max(0, p.ship.hands - 1);
    d.letGo();
    p.raft = null;
    p.aboardRaft = p.under = false;
    p.ship = null;
    p.state = 'held';
    p.t = 0;
    p.jump = -1;
    p.cast = false;
    d.poise = 0;
    d.pin = new Vector3().copy(p.pos).setY(p.pos.y + MID);
    this.cry(p, 'grabbed', true);
  }
  carry(p: Pirate, at: Vector3): void {
    p.doll?.pin?.copy(at);
    p.pos.copy(at).setY(at.y - MID);
  }
  drop(p: Pirate, vel: Vector3): void {
    if (p.doll) p.doll.launch(vel);
    this.fling(p, D.set(0, 0, 0), null, 2);
  }
  hurl(p: Pirate, vel: Vector3): void {
    this.drop(p, D.set(0, 0, 0));
    p.doll!.launch(vel, rng.dir(B).multiplyScalar(9));
    p.thrown = true;
    this.cry(p, 'thrown', true);
  }

  /** The sea takes hold of a swimmer. */
  drag(p: Pirate, dx: number, dy: number, dz: number): void {
    if (p.doll) p.doll.push(dx, dy, dz);
    else p.vel.set(p.vel.x + dx, p.vel.y + dy, p.vel.z + dz);
  }

  /** Best swimmer or deckhand to snatch along a ray. */
  pick(origin: Vector3, dir: Vector3, reach: number, from: Vector3): { p: Pirate; score: number } | null {
    let best: Pirate | null = null, bs = 1e9;
    for (const p of this.all) {
      if (p.dead || p.state === 'held' || p.state === 'drown') continue;
      const aboard = !!p.ship;
      if (aboard && p.jump < 0 && p.ship!.held === 0 && p.pos.distanceTo(from) > reach * 0.85) continue;
      const d = p.pos.distanceTo(from);
      if (d > reach) continue;
      // His chest, not his feet: that is where one looks.
      A.subVectors(p.pos, origin);
      A.y += p.scale;
      const along = A.dot(dir);
      if (along < 1) continue;
      const off = A.addScaledVector(dir, -along).length() / along;
      if (off > 0.19) continue;
      const score = off * 60 + d * 0.12 + (aboard ? 4 : 0);
      if (score < bs) {
        bs = score;
        best = p;
      }
    }
    return best ? { p: best, score: bs } : null;
  }

  count(s: Ship): number {
    let n = 0;
    for (const p of this.all) if (p.ship === s && p.state === 'deck') n++;
    return n;
  }

  get swimmers(): number {
    let n = 0;
    for (const p of this.all) if (p.state === 'swim') n++;
    return n;
  }

  // ---------------------------------------------------------------- simulation

  step(dt: number): void {
    this.clock += dt;
    for (const s of this.ctx.fleet.ships) {
      s.fallen = 0;
      const m = s.master;
      if (!m) continue;
      if (m.dead || m.state === 'held' || m.state === 'swim' || m.state === 'drown' || (m.ship && m.ship !== s)) this.bereave(s);
      // Flat on his back, or on his way through the air to who knows where: nobody has the wheel.
      else if (m.state !== 'deck') s.astray = Math.max(s.astray, 0.6);
    }
    this.riders.clear();
    for (const p of this.all) {
      if (p.ship && p.state !== 'deck') p.ship.fallen++;
      if (p.raft) this.riders.set(p.raft, (this.riders.get(p.raft) ?? 0) + 1);
    }
    this.relieve(dt);
    this.jolts(dt);
    for (const p of this.all) {
      p.t += dt;
      p.hush -= dt;
      p.panic = Math.max(0, p.panic - dt * 0.35);
      p.mix = Math.max(0, p.mix - dt * p.fade);
      if (p.state === 'deck') this.aboard(p, dt);
      else if (p.state === 'cling') this.clinging(p, dt);
      else if (p.state === 'down') this.sprawled(p, dt);
      else if (p.state === 'rise') this.rising(p, dt);
      else if (p.state === 'air') this.airborne(p, dt);
      else if (p.state === 'swim') this.swim(p, dt);
      else if (p.state === 'drown') this.sink(p, dt);
      else this.struggle(p, dt);
    }
    this.pile();
    for (let i = this.all.length - 1; i >= 0; i--) {
      const p = this.all[i];
      if (!p.dead) continue;
      this.limber(p);
      this.all.splice(i, 1);
    }
  }

  /** There it is. A few of them say so. */
  private sighted(s: Ship): void {
    let n = 1 + Math.round(vrng.range(0, 1 + s.cls.length / 22));
    for (const p of this.all) {
      if (p.ship !== s || p.state !== 'deck' || p.panic > 0.4 || !vrng.chance(0.5)) continue;
      p.point = vrng.range(1.5, 3);
      this.cry(p, 'alarm', true);
      if (!--n) break;
    }
  }

  /** A hull that is suddenly somewhere else leaves her crew behind; one that is merely shaken makes them stagger. */
  private jolts(dt: number): void {
    const seen = this.ctx.awareness.visible && !this.ctx.vitals.dead;
    for (const s of this.ctx.fleet.ships) {
      const { vel, ang } = s.body;
      let w = this.feel.get(s);
      if (!w) this.feel.set(s, (w = { v: vel.clone(), w: ang.clone(), a: new Vector3(), saw: -99 }));
      if (seen && s.alive && s.pos.distanceTo(this.ctx.kraken.body.pos) < 130) {
        if (this.clock - w.saw > 8) this.sighted(s);
        w.saw = this.clock;
      }
      A.subVectors(vel, w.v);
      B.subVectors(ang, w.w);
      const k = A.length() + B.length() * s.cls.beam * 0.5;
      // What the feet feel: the hull's own acceleration, and that of a deck some metres above the point it rolls about.
      C.crossVectors(B, D.copy(s.up).multiplyScalar(s.form.freeboard + 2)).add(A).multiplyScalar(1 / dt).clampLength(0, 60);
      w.a.lerp(C, 1 - Math.exp(-9 * dt));
      w.v.copy(vel);
      w.w.copy(ang);
      if (k < 1.1 || s.pieces.length > 1) continue;
      const odds = Math.min(0.9, (k - 0.9) / 4);
      A.clampLength(0, 5);
      const dx = -A.x, dz = -A.z;
      for (const p of this.all) if (p.ship === s && p.state === 'deck' && rng.chance(odds)) this.topple(p, dx * 0.5, 0.6, dz * 0.5, rng.range(0.5, 1.5));
    }
  }

  private aboard(p: Pirate, dt: number): void {
    const s = p.ship!;
    const { ctx } = this;
    if (p.captain) {
      // Back over the rail, wet through, and in a worse temper than before.
      if (!s.master && s.alive) {
        s.master = p;
        s.astray = Math.min(s.astray, 1.5);
        p.goal.copy(s.parts.helm);
      }
      // He does not duck, and he does not run.
      p.cower = 0;
      p.panic = Math.min(p.panic, 0.2);
      if (vrng.chance(dt * 5)) ctx.fx.slowMatch(s.pieceAt(p.local.z).world(A.copy(p.local).setY(p.local.y + 1.7 * p.scale), B));
    }
    p.cower = Math.max(0, p.cower - dt);
    p.point = Math.max(0, p.point - dt);
    // The deck has gone from under him, or the sea has come up to it.
    p.rest = s.sunk || p.pos.y + 1 < seaHeight(p.pos.x, p.pos.z) ? p.rest + dt : 0;
    if (p.rest > 0.25 || s.sunk) {
      this.unhand(p);
      s.hands = Math.max(0, s.hands - 1);
      p.cast = s.alive;
      this.immerse(p);
      return;
    }
    if (p.jump >= 0) {
      p.jump -= dt;
      if (p.jump < 0) {
        const side = Math.sign(p.local.x) || rng.sign();
        A.copy(s.right).multiplyScalar(-side * rng.range(5, 9));
        A.y += rng.range(4, 8);
        this.fling(p, D.copy(A), null, 1);
        p.cast = false;
        p.doll!.poise = 0.8;
        this.cry(p, 'fall');
        return;
      }
    }
    if (!s.alive) this.doomed(p, s);
    const tilt = s.tilt, last = !s.alive && p.fate === 'hold';
    if (tilt > 0.27 || last) {
      // The deck is turning into a wall. Whoever can reach something takes hold of it.
      if (rng.chance((last ? 8 : 1.4 + 2.4 * p.nerve) * dt) && this.purchase(p, s, last ? 1.7 : 1.3)) {
        this.cling(p, s, last ? 60 : rng.range(2, 6));
        return;
      }
    }
    if (tilt > 0.44 && rng.chance((tilt - 0.38) * 6 * dt)) {
      // Nothing to hold, and he is on his way down it.
      const g = Math.sign(s.right.y) * -(1 + tilt * 2);
      this.topple(p, s.right.x * g, 0.3, s.right.z * g, rng.range(0.6, 1.2));
      this.cry(p, 'panic');
      return;
    }
    const piece = s.pieceAt(p.local.z);
    // Whatever the deck does, his feet find out first.
    const feel = this.feel.get(s);
    let shove = 0;
    if (feel) {
      A.copy(feel.a).applyQuaternion(Q.copy(piece.body.quat).invert());
      shove = Math.hypot(A.x, A.z);
      p.reel = Math.max(p.reel - dt * 1.5, saturate((shove - 1.8) / 6));
      if (p.reel > 0.2) {
        p.local.x -= clamp(A.x, -16, 16) * 0.055 * dt;
        p.local.z -= clamp(A.z, -16, 16) * 0.055 * dt;
        p.phase += dt * 8 * p.reel;
      }
    }
    const dx = p.goal.x - p.local.x, dz = p.goal.z - p.local.z;
    const d = Math.hypot(dx, dz);
    const sp = (1.7 + p.panic * 3.6 + (s.held ? 1.6 : 0)) * (1 - 0.6 * p.reel);
    p.moving = d > 0.25 && p.cower <= 0 && p.point <= 0;
    if (p.moving) {
      const k = Math.min(1, (sp * dt) / d);
      A.copy(p.local);
      p.local.x += dx * k;
      p.local.z += dz * k;
      s.plan.clear(p.local, 0.3, s.kegs);
      p.yaw += angleDelta(p.yaw, Math.atan2(dx, dz)) * (1 - Math.exp(-9 * dt));
      p.phase += dt * sp * 4.2;
      // Something is in the way and he is walking on the spot: think again.
      if (s.alive && Math.hypot(p.local.x - A.x, p.local.z - A.z) < sp * dt * 0.25 && rng.chance(dt * 5)) this.post(p, p.goal);
    } else {
      s.plan.clear(p.local, 0.3, s.kegs);
      if (s.alive && p.point <= 0 && rng.chance(dt * (0.32 + p.panic))) this.away(p, s);
      else if (ctx.awareness.visible && (!p.panic || p.point > 0 || p.cower > 0)) {
        // Look toward the monster.
        piece.local(ctx.kraken.body.pos, A);
        p.yaw += angleDelta(p.yaw, Math.atan2(A.x - p.local.x, A.z - p.local.z)) * (1 - Math.exp(-(p.point > 0 ? 9 : 3) * dt));
      }
    }
    p.local.y = damp(p.local.y, s.plan.floor(p.local.z) + 0.02, 14, dt);
    piece.world(p.local, p.pos);
    if ((p.panic > 0.75 || !s.alive) && vrng.chance(dt * 0.5)) this.cry(p, 'panic');
    if (p.marine) this.shoot(p, s, dt);
  }

  /** Somewhere else to be; when he is frightened, the side of the ship you are not on. */
  private away(p: Pirate, s: Ship): void {
    this.post(p, p.goal);
    const k = this.ctx.kraken.body.pos;
    if (p.panic < 0.3 || !this.ctx.awareness.visible || s.pos.distanceTo(k) > 60) return;
    s.pieces[0].local(k, B);
    for (let i = 0; i < 2; i++) {
      C.copy(p.goal);
      this.post(p, p.goal);
      if (Math.hypot(C.x - B.x, C.z - B.z) > Math.hypot(p.goal.x - B.x, p.goal.z - B.z)) p.goal.copy(C);
    }
  }

  /** She is going down. */
  private doomed(p: Pirate, s: Ship): void {
    const h = s.plan.half, split = s.pieces.length > 1;
    if (p.fate === 'climb') {
      // Whichever end of what he is standing on is the higher.
      const up = B.set(0, 0, 1).applyQuaternion(s.pieceAt(p.local.z).body.quat).y;
      const lo = split && p.local.z > 0 ? 1.4 : -h * 0.82, hi = split && p.local.z <= 0 ? -1.4 : h * 0.82;
      if (Math.abs(up) > 0.05) p.goal.set(clamp(p.goal.x, -1.4, 1.4), 0, up > 0 ? hi : lo);
    } else if (p.fate === 'leap') {
      s.plan.at(p.local.z);
      p.goal.set((p.local.x < 0 ? -1 : 1) * s.plan.wall, 0, p.local.z);
    } else if (this.purchase(p, s, 30)) p.goal.copy(G1).lerp(G2, 0.5).setY(0);
  }

  // ---------------------------------------------------------------- holding on

  /** The nearest thing aboard that hands will close on, a rail or a standing mast. Leaves the places in G1 and G2. */
  private purchase(p: Pirate, s: Ship, reach: number): boolean {
    const { plan } = s, { x, z } = p.local;
    if (Math.abs(z) > plan.half * 0.93 || (s.pieces.length > 1 && Math.abs(z) < 1)) return false;
    plan.at(z);
    const side = x < 0 ? -1 : 1, grip = 0.21 * p.scale;
    let best = Math.abs(plan.wall - Math.abs(x));
    G1.set(side * (plan.wall + 0.03), plan.f + plan.rail + 0.04, z + grip);
    G2.copy(G1).setZ(z - grip);
    for (const m of plan.posts) {
      if (m.mast < 0 || s.masts[m.mast].state !== 'up') continue;
      const dx = x - m.x, dz = z - m.z, d = Math.hypot(dx, dz) || 1, gap = d - m.r;
      if (gap >= best) continue;
      best = gap;
      const nx = dx / d, nz = dz / d, y = plan.floor(z) + 1.75 * p.scale;
      G1.set(m.x + (nx * 0.7 - nz * 0.7) * m.r, y, m.z + (nz * 0.7 + nx * 0.7) * m.r);
      G2.set(m.x + (nx * 0.7 + nz * 0.7) * m.r, y + 0.16, m.z + (nz * 0.7 - nx * 0.7) * m.r);
    }
    return best < reach;
  }

  /** Both hands on what `purchase` found. */
  private cling(p: Pirate, s: Ship, grasp: number): void {
    const was = p.state, d = this.unhand(p), piece = s.pieceAt(p.local.z);
    if (was === 'deck') s.hands = Math.max(0, s.hands - 1);
    p.state = 'cling';
    p.t = p.rest = 0;
    p.grasp = grasp;
    p.panic = 1;
    d.poise = 0;
    piece.local(d.hand(0, A), B);
    piece.local(d.hand(1, A), C);
    const crossed = B.distanceTo(G1) + C.distanceTo(G2) > B.distanceTo(G2) + C.distanceTo(G1);
    d.hold(0, B, crossed ? G2 : G1);
    d.hold(1, C, crossed ? G1 : G2);
    this.cry(p, 'strain');
  }

  private clinging(p: Pirate, dt: number): void {
    const s = p.ship!, d = p.doll!, piece = s.pieceAt(p.local.z);
    d.centre(A);
    const surf = seaHeight(A.x, A.z);
    p.phase += dt * 9;
    d.gait.phase = p.phase;
    d.gait.lift = 2.9;
    d.will = 0.4;
    d.step(dt, this.ground(s, piece), surf);
    this.track(p);
    d.centre(A);
    piece.local(A, p.local);
    const hangs = d.touching < 0.15, deep = surf - A.y, feel = this.feel.get(s);
    p.grasp -= dt * ((hangs ? 1.1 : 0.45) + (feel ? feel.a.length() * 0.05 : 0));
    if (vrng.chance(dt * 0.8)) this.cry(p, hangs || !s.alive ? 'panic' : 'strain');
    s.plan.at(p.local.z);
    const inside = Math.abs(p.local.x) < s.plan.wall;
    // A man who means to hold on is taken some way down with her before he thinks better of it.
    if (deep > (p.fate === 'hold' && !s.alive ? 3.4 : 0.8) || s.sunk || s.gone > 0) {
      d.letGo();
      p.cast = s.alive;
      this.immerse(p);
    } else if (p.grasp <= 0 || s.masts.some((m) => m.state !== 'up' && Math.abs(m.parts.z - p.local.z) < 0.8 && Math.abs(p.local.x) < 1.2)) {
      d.letGo();
      if (inside && s.up.y > 0.35) {
        p.state = 'down';
        p.t = p.rest = 0;
        p.daze = 0.5;
      } else {
        p.ship = null;
        p.state = 'air';
        p.t = p.rest = 0;
        p.cast = true;
        d.will = 1;
        this.cry(p, 'fall', true);
      }
    } else if (s.alive && s.tilt < 0.24 && !s.held && s.thrown < 0 && p.t > 1) {
      // She has come upright. Back over the rail with him.
      d.letGo();
      this.rouse(p, s, piece);
    }
  }

  /** Marines: weak, constant harassment that makes loitering beside a warship costly. */
  private shoot(p: Pirate, s: Ship, dt: number): void {
    const { ctx } = this;
    p.reload -= dt;
    if (p.reload > 0 || !s.alive || s.tilt > 0.6) return;
    const k = ctx.kraken.body;
    if (!ctx.awareness.visible || k.depth > 2.6 || ctx.vitals.dead) return;
    const target = ctx.kraken.center(A);
    const d = target.distanceTo(p.pos);
    if (d > 46) return;
    p.reload = rng.range(3.4, 6.2) * ctx.tuning.reload;
    B.copy(p.pos);
    B.y += 1.6;
    C.subVectors(target, B).normalize();
    ctx.fx.musket(B, C, d);
    ctx.events.emit('musket', { pos: B.clone() });
    if (ctx.guard.covers(C)) return;
    if (rng.chance(0.42)) ctx.vitals.damage(1.4 * ctx.tuning.damage, B.clone(), 'musket');
  }

  /** Flat on the deck: sliding, coming round, or on his way over the side. */
  private sprawled(p: Pirate, dt: number): void {
    const s = p.ship!, d = p.doll!;
    p.daze -= dt;
    p.phase += dt * (p.daze > 0 ? 3 : 8);
    d.gait.phase = p.phase;
    d.will = damp(d.will, p.daze > 0 ? 0.04 : 0.35, 4, dt);
    d.poise = 0;
    d.centre(A);
    const piece = s.pieceAt(p.local.z);
    const surf = seaHeight(A.x, A.z);
    d.step(dt, this.ground(s, piece), surf);
    this.track(p);
    d.centre(A);
    piece.local(A, p.local);
    s.plan.at(p.local.z);
    if (A.y < surf - 0.4) {
      this.immerse(p);
      return;
    }
    const { wall, half, f } = s.plan;
    const over = Math.abs(p.local.x) > wall + 0.25;
    if (over && !s.sunk && d.slip < 10 && p.rest >= 0 && rng.chance(0.2 + 0.35 * p.nerve) && this.purchase(p, s, 1.3)) {
      // Halfway over, and one hand finds the rail.
      this.cling(p, s, rng.range(1.5, 5.5));
      return;
    }
    if (s.sunk || over || Math.abs(p.local.z) > half + 0.25 || p.local.y > f + 3.2 || p.local.y < f - 1.2) {
      p.ship = null;
      p.state = 'air';
      p.t = p.rest = 0;
      p.cast = true;
      d.will = 1;
      this.cry(p, 'fall');
      return;
    }
    if (s.tilt > 0.5 && p.daze < 0.7 && Math.abs(p.local.x) > wall - 0.9 && d.slip < 7 && rng.chance((0.8 + 2 * p.nerve) * dt) && this.purchase(p, s, 1.2)) {
      this.cling(p, s, rng.range(1.5, 5));
      return;
    }
    this.bowl(p, s);
    p.rest = d.slip < 1.3 ? p.rest + dt : 0;
    if (p.jump >= 0) p.jump = Math.max(0, p.jump - dt);
    if (p.daze <= 0 && p.rest > 0.25 && s.tilt < 0.38 && s.thrown < 0) this.rouse(p, s, piece);
  }

  /** Hands and knees first. */
  private rouse(p: Pirate, s: Ship, piece: Piece): void {
    this.pose(p, P1);
    // Which way he ends up facing depends on how he was lying.
    const q = P1.q;
    A.set(2 * (q[0] * q[1] - q[3] * q[2]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]), 2 * (q[1] * q[2] + q[3] * q[0]));
    B.set(2 * (q[0] * q[2] + q[3] * q[1]), 2 * (q[1] * q[2] - q[3] * q[0]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
    Q.copy(piece.body.quat).invert();
    A.applyQuaternion(Q);
    B.applyQuaternion(Q);
    if (Math.abs(A.y) > 0.75) A.copy(B);
    else if (B.y > 0.2) A.negate();
    p.yaw = Math.atan2(A.x, A.z);
    s.plan.clear(p.local, 0.3, s.kegs);
    p.local.y = s.plan.floor(p.local.z) + 0.02;
    this.blend(p, 0.6, piece);
    this.limber(p);
    p.state = 'rise';
    p.t = 0;
    piece.world(p.local, p.pos);
  }

  private rising(p: Pirate, dt: number): void {
    const s = p.ship!;
    if (p.board > 0) {
      this.boarding(p, s, dt);
      return;
    }
    if (s.tilt > 0.55) {
      this.topple(p, 0, 0.3, 0, 0.6);
      return;
    }
    s.pieceAt(p.local.z).world(p.local, p.pos);
    if (p.t < RISE) return;
    p.state = 'deck';
    p.t = 0;
    s.hands++;
    this.post(p, p.goal);
  }

  /** Up the ship's side hand over hand, and over the rail. */
  private boarding(p: Pirate, s: Ship, dt: number): void {
    const feel = this.feel.get(s), side = p.local.x < 0 ? -1 : 1, { plan } = s;
    if (!s.alive || s.held || s.tilt > 0.6 || (feel && feel.a.lengthSq() > 90)) {
      p.board = 0;
      this.fling(p, D.copy(s.right).multiplyScalar(-side * 2.5), null, 2);
      this.cry(p, 'fall');
      return;
    }
    p.board = Math.max(0, p.board - dt);
    p.phase += dt * 10;
    const k = 1 - p.board / CLIMB, up = smoothstep(0, 0.8, k), over = smoothstep(0.78, 1, k);
    plan.at(p.local.z);
    const top = plan.f + plan.rail - 0.15;
    const y = -1.2 + (top + 1.2) * up;
    p.local.y = y + (plan.f - top) * over;
    p.local.x = side * (Math.max(plan.side(y), 0.3) + 0.34 + (plan.wall - 0.75 - plan.b - 0.34) * over);
    s.pieceAt(p.local.z).world(p.local, p.pos);
    if (p.board > 0) return;
    plan.clear(p.local, 0.3, s.kegs);
    p.state = 'deck';
    p.t = 0;
    s.hands++;
    this.post(p, p.goal);
    this.cry(p, 'gasp');
  }

  /** Remember how he looks now, and leave it gradually. */
  private blend(p: Pirate, seconds: number, piece: Piece | null): void {
    const f = (p.from ??= new Pose());
    f.copy(this.pose(p, P1));
    if (piece) {
      Q.copy(piece.body.quat).invert();
      f.carry(Q, piece.local(A.set(0, 0, 0), B));
    } else f.hip.sub(p.pos);
    p.mix = 1;
    p.fade = 1 / seconds;
  }

  /** A fast body takes the legs from under anyone it meets. */
  private bowl(p: Pirate, s: Ship): void {
    const d = p.doll!;
    if (d.slip < 5) return;
    d.centre(A);
    for (const o of this.all) {
      if (o.ship !== s || o.state !== 'deck' || o === p) continue;
      if (Math.abs(o.pos.x - A.x) > 1.1 || Math.abs(o.pos.z - A.z) > 1.1 || Math.abs(o.pos.y + 0.9 - A.y) > 1.3) continue;
      s.body.pointVel(A, B);
      const { x, y, z } = d.velocity(C).sub(B).multiplyScalar(0.6);
      this.topple(o, x, 1.5 + Math.max(0, y) * 0.5, z, rng.range(0.8, 1.8));
      d.push(-x * 0.4, 0, -z * 0.4);
      return;
    }
  }

  private readonly found: { ship: Ship | null } = { ship: null };

  private airborne(p: Pirate, dt: number): void {
    const d = p.doll!, { ctx } = this;
    p.phase += dt * 15;
    d.gait.phase = p.phase;
    d.gait.lift = 2.2;
    d.centre(A);
    const surf = seaHeight(A.x, A.z);
    const g = this.under(A, this.found), s = this.found.ship;
    d.step(dt, g, surf);
    this.solid(d);
    this.track(p);
    d.centre(A);
    if (A.y < surf - 0.3) {
      this.immerse(p);
      return;
    }
    if (!s || !g) return;
    if (p.thrown && d.knock > 7) {
      p.thrown = false;
      d.will = 0;
      p.daze = 3;
      ctx.fx.blood(d.knockAt, 0.8);
      if (s.alive) s.hit({ pos: d.knockAt.clone(), dir: d.velocity(C).normalize().clone(), amount: 9, impulse: 18, method: 'throw', heavy: false });
      return;
    }
    this.bowl(p, s);
    if (d.touching < 0.1 || p.t < 0.16 || d.poise > 0) return;
    // Landed. Inside the rail he is a passenger; anywhere else he is still falling.
    g.piece.local(d.centre(A), p.local);
    s.plan.at(p.local.z);
    p.rest = d.slip < 1.6 ? p.rest + dt : 0;
    const inside = Math.abs(p.local.x) < s.plan.wall;
    if (p.rest > 0.45) {
      // Hung over the rail like washing, for a moment.
      p.rest = 0;
      if (rng.chance(0.5) && this.purchase(p, s, 1.4)) {
        p.ship = s;
        this.cling(p, s, rng.range(2, 6));
        return;
      }
      const o = (p.local.x < 0 ? -1 : 1) * (inside ? -1 : 1);
      d.settle(inside ? 1 : -1);
      const { z } = p.local, step = s.plan.floor(z + 1.6) - s.plan.floor(z - 1.6);
      s.plan.at(z);
      // Doubled over the edge of a raised deck: that way he goes down it, not across.
      if (inside && Math.abs(step) > 0.6) d.push(-Math.sign(step) * s.fwd.x * 2.6, 1.4, -Math.sign(step) * s.fwd.z * 2.6);
      else d.push(-s.right.x * o * 2, 1.6, -s.right.z * o * 2);
      // Wherever that leaves him, he is aboard.
      if (!inside || p.t < 2.6) return;
    } else if (!inside || p.local.y > s.plan.f + 1.3 || p.local.y < s.plan.f - 0.3) return;
    p.state = 'down';
    p.ship = s;
    p.t = p.rest = 0;
    p.cast = false;
    p.jump = s.alive ? -1 : rng.range(0.3, 1.5);
    p.daze = Math.max(p.daze, clamp(0.6 + d.knock * 0.12, 0.6, 2.6) + rng.range(0, 0.7));
  }

  /** Rocks and krakens do not give way. */
  private solid(d: Ragdoll): void {
    const { kraken, world } = this.ctx;
    d.centre(A);
    kraken.center(B);
    if (A.distanceToSquared(B) < 64) d.keepOut(B, 4.6, kraken.body.vel);
    if (A.y < 14) for (const r of world.props.solids) {
      if (Math.abs(r.c.x - A.x) > r.r + 2 || Math.abs(r.c.z - A.z) > r.r + 2 || Math.abs(r.c.y - A.y) > r.r + 2) continue;
      d.keepOut(r.c, r.r, null);
    }
  }

  /** Into the sea, body and all. */
  private immerse(p: Pirate): void {
    const d = p.doll!;
    if (p.t > 0.12 || p.state === 'air') this.ctx.fx.splash(p.pos, clamp(0.25 + p.vel.length() * 0.015, 0.3, 0.8));
    if (p.cast) this.ctx.events.emit('crewOverboard', { pos: p.pos.clone(), count: 1 });
    p.ship = null;
    p.state = 'swim';
    p.t = 0;
    p.jump = -1;
    p.thrown = p.cast = false;
    p.panic = 1;
    p.raft = null;
    p.aboardRaft = p.under = false;
    // He takes a breath on the way in. Let go of down there, he has only what is left of the last one.
    const deep = seaHeight(p.pos.x, p.pos.z) - p.pos.y > 5;
    if (!deep) p.breath = LUNGS * vrng.range(0.7, 1.15);
    d.letGo();
    d.will = 0.8 * saturate(deep ? p.breath / 2 : 1);
    d.poise = 0.6;
  }

  private swim(p: Pirate, dt: number): void {
    const { ctx } = this;
    const surf = seaHeight(p.pos.x, p.pos.z);
    if (p.doll) {
      // Plunge, tumble, come up spluttering.
      const d = p.doll;
      p.phase += dt * 11;
      d.gait.phase = p.phase;
      d.centre(A);
      if (A.y < surf + 0.5 && ctx.world.flow(A, FLOW).lengthSq() > 4) d.push(FLOW.x * 1.6 * dt, FLOW.y * 1.6 * dt, FLOW.z * 1.6 * dt);
      d.step(dt, this.under(A, this.found), surf);
      this.solid(d);
      this.track(p);
      if (vrng.chance(dt * 14) && p.pos.y < surf - 1.6) ctx.fx.bubbles(p.pos, 2, 0.8);
      if (p.t < 1.2 || d.slip > 4) return;
      d.velocity(A);
      const q = this.pose(p, P1).q;
      p.yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
      this.blend(p, 0.7, null);
      this.limber(p);
      p.vel.copy(A);
    }
    if (p.aboardRaft && this.hang(p, surf, dt)) return;
    // Rolled under by a wash that would shift a launch.
    if (ctx.world.flow(p.pos, FLOW).lengthSq() > 30) {
      const d = this.unhand(p);
      d.push(FLOW.x * 0.5, FLOW.y * 0.5 + 1.5, FLOW.z * 0.5);
      d.will = 0.7;
      d.poise = 0.35;
      p.panic = 1;
      p.t = Math.min(p.t, 0.4);
      return;
    }
    const deep = surf - 1.35 - p.pos.y;
    if (deep > 1.1) {
      // Under. He claws for the light on what air he has.
      p.under = true;
      p.breath -= dt;
      p.phase += dt * (7 + 4 * saturate(1 - p.breath / 4));
      p.vel.y = damp(p.vel.y, Math.min(3.1, 0.8 + deep) * (p.breath < 2 ? 0.45 : 1), 2.6, dt);
      if (vrng.chance(dt * (p.breath < 3 ? 9 : 3))) ctx.fx.bubbles(A.copy(p.pos).setY(p.pos.y + 1.7), 1, 0.35);
      if (vrng.chance(dt * 0.9)) this.cry(p, 'drown');
      if (p.breath <= 0) {
        this.drown(p);
        return;
      }
    } else {
      if (p.under) {
        p.under = false;
        this.cry(p, 'gasp', true);
      }
      p.breath = Math.min(LUNGS, p.breath + dt * 4);
      p.phase += dt * (5 + p.panic * 5);
      // Worn out, he rides lower and lower.
      const low = p.t > 34 ? 0.35 + 0.35 * Math.sin(p.t * 1.7) : 0;
      p.vel.y += ((deep - low) * 9 - p.vel.y * 3.2) * dt;
    }
    if (this.course(p, dt)) return;
    p.vel.x = damp(p.vel.x, A.x, 2, dt);
    p.vel.z = damp(p.vel.z, A.z, 2, dt);
    p.pos.addScaledVector(p.vel, dt);
    if (A.x * A.x + A.z * A.z > 0.05) p.yaw += angleDelta(p.yaw, Math.atan2(A.x, A.z)) * (1 - Math.exp(-4 * dt));
    if (!p.under && vrng.chance(dt * 2.2)) ctx.world.foam.stamp(p.pos.x, p.pos.z, 1.5, 0.32);
    if (!p.under && vrng.chance(dt * 0.4)) this.cry(p, p.t > 34 ? 'drown' : 'panic');
    if (p.t > 48) this.drown(p);
  }

  /**
   * Which way he is trying to swim, into A, as a velocity: to a ship that still floats, to anything that floats, or
   * simply away from you. True if he has got where he was going.
   */
  private course(p: Pirate, dt: number): boolean {
    const { ctx } = this;
    let best: Ship | null = null, bd = 70;
    for (const s of ctx.fleet.ships) {
      if (!s.alive || s.held || s.hands + s.fallen >= s.cls.crew) continue;
      const d = s.pos.distanceTo(p.pos);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    let ax = 0, az = 0;
    if (best) {
      A.subVectors(best.pos, p.pos).setY(0).normalize();
      ax = A.x;
      az = A.z;
      best.pieces[0].local(p.pos, B);
      const side = Math.abs(B.x) - best.form.beam(best.form.t(B.z));
      if (side < 1.6 && Math.abs(B.z) < best.form.half && p.t > 2.5 && best.tilt < 0.4 && !p.under) {
        // Up the side with him.
        const piece = best.pieces[0], { x, z } = B, h = best.plan.half * 0.86;
        this.blend(p, 0.5, piece);
        p.state = 'rise';
        p.board = CLIMB;
        p.ship = best;
        p.raft = null;
        p.t = p.rest = 0;
        p.jump = -1;
        p.panic = Math.min(p.panic, 0.4);
        p.local.set(x < 0 ? -9 : 9, -1.2, clamp(z, -h, h));
        p.yaw = x < 0 ? Math.PI / 2 : -Math.PI / 2;
        this.boarding(p, best, 0);
        return true;
      }
    }
    // Wreckage is nearer than any ship, and does not shoot back.
    if (p.raft && !this.floats(p.raft)) p.raft = null;
    if (!p.raft && bd > 22 && vrng.chance(dt * 2)) {
      let near = 24;
      for (const it of ctx.debris.items) {
        if (!this.floats(it) || (this.riders.get(it) ?? 0) >= (ROOM[it.kind] ?? 0)) continue;
        const d = it.pos.distanceTo(p.pos);
        if (d >= near) continue;
        near = d;
        p.raft = it;
      }
      if (p.raft) {
        p.along = vrng.range(-0.8, 0.8);
        p.side = vrng.sign();
      }
    }
    if (p.raft) {
      this.berth(p, B);
      B.sub(p.pos);
      const d = Math.hypot(B.x, B.z);
      ax = B.x / Math.max(d, 0.1);
      az = B.z / Math.max(d, 0.1);
      if (d < 0.7 && !p.under) {
        p.aboardRaft = true;
        this.blend(p, 0.5, null);
        this.cry(p, 'gasp');
      }
    }
    B.subVectors(p.pos, ctx.kraken.body.pos).setY(0);
    const kd = B.length();
    if (kd < 26) {
      const k = (p.raft ? 0.7 : 1.2) / Math.max(kd, 0.1);
      ax = ax * 0.4 + B.x * k;
      az = az * 0.4 + B.z * k;
    }
    const sp = (p.under ? 0.7 : 1.5 + p.panic * 0.9) / Math.max(1, Math.hypot(ax, az));
    A.set(ax * sp, 0, az * sp);
    return false;
  }

  private floats(it: Loose): boolean {
    return !it.dead && !it.held && !it.sinks && it.fuse < 0 && it.wet && ROOM[it.kind] !== undefined && it.vel.lengthSq() < 36 && it.age < it.life - 3;
  }

  /** The place in the water beside his piece of wreckage where his feet should be. */
  private berth(p: Pirate, out: Vector3): void {
    const it = p.raft!;
    out.copy(it.pos);
    if (it.half > 0) {
      AX.copy(UP).applyQuaternion(it.quat).setY(0).normalize();
      out.addScaledVector(AX, p.along * it.half);
      out.x += AX.z * p.side * (it.radius + 0.42);
      out.z -= AX.x * p.side * (it.radius + 0.42);
    } else {
      const a = p.along * Math.PI + (p.side > 0 ? 0 : Math.PI);
      out.x += Math.sin(a) * (it.radius + 0.3);
      out.z += Math.cos(a) * (it.radius + 0.3);
    }
  }

  /** Arms over something that floats. False when it is no longer there to be held. */
  private hang(p: Pirate, surf: number, dt: number): boolean {
    const it = p.raft;
    if (!it || !this.floats(it)) {
      p.raft = null;
      p.aboardRaft = false;
      this.blend(p, 0.4, null);
      return false;
    }
    p.phase += dt * 3.2;
    p.panic = Math.max(p.panic, 0.2);
    p.t = Math.min(p.t, 12);
    this.berth(p, B);
    B.y = Math.max(it.pos.y, surf - 0.3) - 1.5 * p.scale;
    p.pos.lerp(B, 1 - Math.exp(-7 * dt));
    p.vel.copy(it.vel);
    p.yaw += angleDelta(p.yaw, Math.atan2(it.pos.x - p.pos.x, it.pos.z - p.pos.z)) * (1 - Math.exp(-6 * dt));
    if (it.half > 0) {
      // Square to the spar, not to the middle of it.
      AX.copy(UP).applyQuaternion(it.quat).setY(0).normalize();
      p.yaw += angleDelta(p.yaw, Math.atan2(-AX.z * p.side, AX.x * p.side)) * (1 - Math.exp(-12 * dt));
    }
    if (p.pos.distanceTo(this.ctx.kraken.body.pos) < 30 && vrng.chance(dt * 0.5)) this.cry(p, 'panic');
    return true;
  }

  /** The last of his air is gone. */
  private drown(p: Pirate): void {
    const d = this.unhand(p);
    p.state = 'drown';
    p.t = 0;
    p.raft = null;
    p.aboardRaft = false;
    d.poise = 0;
    d.buoyancy = 0.72;
    this.cry(p, 'drown', true);
    this.ctx.fx.bubbles(A.copy(p.pos).setY(p.pos.y + 1.7), 9, 0.5);
  }

  /** A few seconds of throes, and then nothing. */
  private sink(p: Pirate, dt: number): void {
    const d = p.doll!;
    p.phase += dt * 17;
    d.gait.phase = p.phase;
    d.gait.lift = 2.3;
    d.will = 0.85 * saturate(1 - p.t / 2.4);
    d.step(dt, null, 1e3);
    this.track(p);
    d.centre(A);
    const floor = this.ctx.world.terrain.height(A.x, A.z);
    if (vrng.chance(dt * (p.t < 2.4 ? 7 : 1))) this.ctx.fx.bubbles(A, 1, 0.3);
    if (A.y < floor + 0.4 || p.t > 24 || (p.t > 7 && A.distanceTo(this.ctx.kraken.body.pos) > 60)) p.dead = true;
  }

  private struggle(p: Pirate, dt: number): void {
    const d = p.doll!, surf = seaHeight(p.pos.x, p.pos.z), wet = p.pos.y + 1.6 < surf;
    p.phase += dt * 14;
    d.gait.phase = p.phase;
    d.gait.lift = 1.7 + 0.7 * Math.sin(p.phase * 0.21);
    // Held under, he has the air he took with him and no more. Then he hangs there.
    p.breath = wet ? Math.max(0, p.breath - dt) : Math.min(LUNGS, p.breath + dt * 4);
    d.will = 0.85 * saturate(p.breath / 2);
    d.step(dt, null, surf);
    if (p.breath <= 0) return;
    this.cry(p, wet ? 'drown' : 'grabbed');
    if (wet && vrng.chance(dt * 6)) this.ctx.fx.bubbles(A.copy(p.pos).setY(p.pos.y + 1.6), 1, 0.4);
  }

  /** Men in a heap lie on one another, not in one another. */
  private pile(): void {
    const { all } = this;
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      if (p.state !== 'down') continue;
      p.doll!.centre(A);
      for (let j = i + 1; j < all.length; j++) {
        const o = all[j];
        if (o.state !== 'down' || o.ship !== p.ship) continue;
        o.doll!.centre(B).sub(A);
        const d = B.length(), gap = 0.6 - d;
        if (gap <= 0) continue;
        if (d < 1e-3) B.set(0, 1, 0);
        else B.multiplyScalar(1 / d);
        // Upward first: there is always room above.
        B.y += 0.4;
        const k = gap * 0.12;
        p.doll!.shift(-B.x * k, -B.y * k * 0.2, -B.z * k);
        o.doll!.shift(B.x * k, B.y * k, B.z * k);
        p.doll!.centre(A);
      }
    }
  }

  // ---------------------------------------------------------------- drawing

  /** How he looks at this moment, in the world. */
  private pose(p: Pirate, out: Pose): Pose {
    if (p.doll) return p.doll.toPose(out);
    how.phase = p.phase;
    how.crouch = how.crawl = 0;
    how.aiming = how.afloat = how.point = false;
    FEET.copy(p.pos);
    let piece: Piece | null = null;
    if (p.ship) {
      piece = p.ship.pieceAt(p.local.z);
      Q.copy(piece.body.quat).multiply(Q2.setFromAxisAngle(UP, p.yaw));
      const deck = p.state === 'deck', scared = p.panic > 0.5, duck = deck && p.cower > 0, reel = deck ? p.reel : 0;
      if (deck) {
        // He keeps his own balance: plumb, not square to the planks, and leaning against whatever the deck does.
        A.copy(UP).applyQuaternion(piece.body.quat);
        B.copy(UP).multiplyScalar(0.8).addScaledVector(A, 0.2);
        const f = this.feel.get(p.ship);
        if (f) B.addScaledVector(C.copy(f.a).setY(0).clampLength(0, 14), 0.032);
        Q.premultiply(Q2.setFromUnitVectors(A.normalize(), B.normalize()));
      }
      how.stride = deck && p.moving ? 0.75 : 0.5 * reel;
      how.point = deck && p.point > 0;
      how.aiming = p.marine && p.reload < 0.9 && !scared && deck && !duck && !how.point;
      how.lift = how.aiming ? 1.45 : duck ? 2.75 : reel > 0.25 ? 1.35 : scared && deck ? 2.5 : 0.12;
      how.flail = duck ? 0.06 : Math.max(scared && deck ? 0.35 : 0.03, reel * 0.95);
      how.crouch = duck ? 0.62 * Math.min(1, p.cower * 4) : reel * 0.16;
      if (p.board > 0) {
        how.lift = 2.45;
        how.flail = 0.5;
        how.stride = 0.7;
        how.crouch = 0.18;
      } else if (p.state === 'rise') {
        how.crouch = 0.95 * (1 - easeInOut(saturate((p.t - 0.35) / (RISE - 0.35))));
        how.lift = 0.12 + how.crouch * 0.6;
      }
    } else {
      how.afloat = true;
      let pitch = 0.22 + Math.sin(p.phase * 0.5) * 0.12;
      if (p.aboardRaft) {
        pitch = 0.42;
        how.lift = 1.75;
        how.flail = 0.05;
        how.stride = 0.3;
      } else if (p.under) {
        // Both arms at once, reaching for the surface and hauling down on the water.
        pitch = 0.1 + 0.14 * Math.sin(p.phase * 0.35);
        how.lift = 1.85 + 1.2 * Math.sin(p.phase * 0.7);
        how.flail = p.breath < 3 ? 0.7 : 0.16;
        how.stride = 0.8;
      } else {
        const k = p.t > 34 ? 0 : smoothstep(0.7, 1.5, Math.hypot(p.vel.x, p.vel.z));
        how.lift = 2.3;
        how.flail = 0.75;
        how.stride = 0.5 + 0.3 * k;
        how.crawl = k;
        pitch += (1.22 - pitch) * k;
        // Lying along the surface instead of standing in it.
        FEET.y += k * 1.0;
        FEET.x -= Math.sin(p.yaw) * k * 0.8;
        FEET.z -= Math.cos(p.yaw) * k * 0.8;
      }
      Q.setFromAxisAngle(UP, p.yaw).multiply(Q2.setFromAxisAngle(XAXIS, pitch));
    }
    stand(out, FEET, Q, p.scale, how);
    if (p.mix > 0 && p.from) {
      const f = P2.copy(p.from);
      if (piece) f.carry(piece.body.quat, piece.world(A.set(0, 0, 0), B));
      else f.hip.add(p.pos);
      out.mix(f, smoothstep(0, 1, p.mix));
    }
    return out;
  }

  present(): void {
    const { figures, captains } = this;
    figures.begin();
    captains.begin();
    for (const p of this.all) {
      const pose = this.pose(p, P1);
      (p.captain ? captains : figures).put(A.copy(p.pos).setY(p.pos.y + 1), p.scale, p.coat, p.kit, pose);
    }
    figures.end();
    captains.end();
  }
}
