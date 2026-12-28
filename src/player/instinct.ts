/**
 * What the animal does of its own accord: what catches its eye, which arms wander off to feel things over, how it
 * carries itself when it is hurt or hungry. None of this may ever be felt in the controls. It only borrows arms
 * that have nothing to do, and any order takes them back at once; the head turns, but the body does not.
 */
import { Quaternion, Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, damp, saturate, smoothstep, TAU, UP, vrng } from '../core/math';
import type { Pirate } from '../enemies/crew';
import type { Loose } from '../enemies/debris';
import type { Ship } from '../enemies/ship';
import type { Bearing } from './kraken';
import { outwardOf, poseFeel, poseFlinch, rootOf } from './poses';
import type { Tentacle } from './tentacle';

/** How far away something can be and still be worth an arm, from the body. */
const CURIOUS = 17;
/** A shot that will pass closer than this makes it flinch, this many seconds ahead. */
const CLOSE = 10, SOON = 0.85;
/** How far the head turns on the body, and nods. Radians. */
const TURN = 0.55, NOD = 0.3;

const A = new Vector3();
const B = new Vector3();
const D = new Vector3();
const R = new Vector3();
const O = new Vector3();
const NR = new Vector3();
const W1 = new Vector3();
const W2 = new Vector3();
const Q = new Quaternion();

/** Something worth a feel. */
interface Curio {
  kind: 'stone' | 'loose' | 'floor' | 'man' | 'hull';
  at: Vector3;
  r: number;
  loose: Loose | null;
  man: Pirate | null;
  ship: Ship | null;
  /** How far along the keel. */
  z: number;
}

/** One arm's worth of curiosity. */
interface Feeler {
  arm: Tentacle | null;
  what: Curio;
  /** 0 not started .. 1 there. */
  k: number;
  t: number;
  stay: number;
  wait: number;
  touched: boolean;
  /** Which way over the surface it creeps. */
  way: number;
  readonly pts: Vector3[];
}

const feeler = (wait: number): Feeler => ({
  arm: null, what: { kind: 'floor', at: new Vector3(), r: 1, loose: null, man: null, ship: null, z: 0 }, k: 0, t: 0, stay: 0, wait, touched: false, way: 0,
  pts: Array.from({ length: 7 }, () => new Vector3()),
});

export type Interest = 'nothing' | 'shot' | 'beast' | 'ship' | 'man' | 'heart' | 'thing';

export class Instinct implements Bearing {
  /** What the eyes are on: a point in the world, and what is there. */
  readonly gaze = new Vector3(0, -10, 60);
  interest: Interest = 'nothing';
  /** The head on the body: about its own upright, and up and down. */
  turn = 0;
  nod = 0;
  /** Up and after something; hurt; watching prey that has not seen it; shying from something. All 0..1. */
  hunt = 0;
  wary = 0;
  stalk = 0;
  flinch = 0;
  /** Where the thing it shies from is coming from. */
  readonly from = new Vector3(0, 0, 1);
  readonly feelers = [feeler(1.2), feeler(3.4)];
  private subject: Vector3 | null = null;
  private lift = 0;
  private lookT = 0;
  private foe = 999;
  /** Seconds each arm still has to be nursed. */
  private readonly sore = new Float32Array(8);
  private readonly flexing: { arm: Tentacle | null; t: number; dur: number }[] = [{ arm: null, t: 0, dur: 1 }, { arm: null, t: 0, dur: 1 }];
  private flexT = 2;
  private lastCurio: unknown = null;

  constructor(private readonly ctx: Ctx) {
    ctx.events.on('playerHit', (e) => {
      if (e.blocked || e.amount < 5) return;
      // The arm nearest the blow is held close for a while.
      let best = 0, bd = -9;
      A.subVectors(e.from, ctx.kraken.body.pos).normalize();
      for (const t of ctx.kraken.arms) {
        const d = outwardOf(t, ctx.kraken.body, O).dot(A);
        if (d > bd) (bd = d), (best = t.index);
      }
      this.sore[best] = Math.max(this.sore[best], clamp(e.amount * 0.28, 2, 7));
    });
  }

  reset(): void {
    for (const f of this.feelers) {
      f.arm = null;
      f.k = 0;
      f.wait = vrng.range(0.8, 3);
    }
    for (const f of this.flexing) f.arm = null;
    this.sore.fill(0);
    this.hunt = this.wary = this.stalk = this.flinch = this.turn = this.nod = 0;
    this.subject = null;
    this.interest = 'nothing';
    this.lastCurio = null;
  }

  /**
   * `idle`: the player is asking nothing of the arms. `still`: the head is wanted where it is. `toward`: what to look at
   * when there is nothing else, if not whatever the player is looking at.
   */
  step(dt: number, idle: boolean, still: boolean, toward: Vector3 | null): void {
    const { kraken, vitals, awareness: aw } = this.ctx;
    const b = kraken.body;
    this.shy(dt);
    this.lookT -= dt;
    if (this.lookT <= 0) {
      this.lookT = 0.14;
      this.notice();
    }
    this.watch(dt, still, toward);

    const near = smoothstep(95, 32, this.foe) * (vitals.dead ? 0 : 1);
    const unseen = aw.hidden > 1.1;
    this.hunt = damp(this.hunt, near * (unseen ? 0.25 : 1) * (1 - aw.cloak), 1.1, dt);
    this.stalk = damp(this.stalk, idle && unseen ? smoothstep(80, 45, this.foe) * (vitals.dead ? 0 : 1) : 0, 1.4, dt);
    this.wary = damp(this.wary, vitals.dead ? 0 : smoothstep(0.55, 0.14, vitals.hp / vitals.max), 1.3, dt);
    b.hunt = this.hunt;
    b.wary = this.wary;
    b.stalk = this.stalk;

    this.fidget(dt, idle);
    // Hidden with prey about, it lies as still as the stone it pretends to be.
    const calm = idle && !vitals.dead && b.speed < 7 && this.flinch < 0.15 && !b.airborne && (aw.cloak < 0.4 || this.foe > 70) && this.hunt < 0.75;
    for (const f of this.feelers) this.feel(f, dt, calm);
  }

  // ---------------------------------------------------------------- eyes and head

  /** Anything about to hit it. */
  private shy(dt: number): void {
    const { shots, harpoons, mosas, kraken, guard, vitals } = this.ctx;
    this.flinch = Math.max(0, this.flinch - dt * 2.4);
    if (vitals.dead || guard.up) return;
    const c = kraken.center(B);
    const start = (at: Vector3, k: number): void => {
      if (k <= this.flinch) return;
      this.flinch = Math.min(k, this.flinch + dt * 14);
      this.from.subVectors(at, c).normalize();
    };
    for (const s of shots.live) {
      const t = shots.approach(s, CLOSE);
      if (t >= 0 && t < SOON) start(s.pos, 1 - 0.35 * (t / SOON));
    }
    for (const h of harpoons.all) {
      const t = harpoons.approach(h, CLOSE);
      if (t >= 0 && t < SOON) start(h.head, 1);
    }
    for (const m of mosas.list) if (m.state === 'charge' && m.pos.distanceTo(c) < 24 * m.scale ** 0.5) start(m.pos, 0.85);
  }

  /** Decide what is most worth looking at. */
  private notice(): void {
    const { shots, harpoons, mosas, fleet, crew, debris, kraken, feast, awareness: aw, vitals } = this.ctx;
    const c = kraken.center(B), was = this.subject;
    let best = 0.3, what: Interest = 'nothing';
    let at: Vector3 | null = null, lift = 0;
    this.foe = 999;
    const offer = (p: Vector3, worth: number, kind: Interest, up = 0): void => {
      const w = p === was ? worth * 1.3 : worth;
      if (w <= best) return;
      best = w;
      at = p;
      what = kind;
      lift = up;
    };
    if (!vitals.dead) {
      for (const s of shots.live) {
        const t = shots.approach(s, 16);
        if (t >= 0 && t < 1.3) offer(s.pos, 6 - t, 'shot');
      }
      for (const h of harpoons.all) if (h.state === 'fly') offer(h.head, 6, 'shot');
      for (const m of mosas.list) {
        const d = m.pos.distanceTo(c);
        if (m.state === 'dead') continue;
        if (d < 130) this.foe = Math.min(this.foe, d);
        const k = m.state === 'charge' || m.state === 'windup' || m.state === 'latched' ? 4.5 : m.state === 'stalk' || m.state === 'tail' ? 2.6 : 1.7;
        offer(m.pos, k * smoothstep(135, 25, d), 'beast');
      }
      for (const s of fleet.ships) {
        if (s.sunk) continue;
        const d = s.pos.distanceTo(c);
        if (s.alive) this.foe = Math.min(this.foe, d);
        // Slow matches at the ports are worth a second look.
        const lit = s.guns.some((g) => g.lit >= 0) ? 1.7 : 1;
        offer(s.pos, (s.alive ? 1.9 : 0.8) * lit * (aw.visible ? 1 : 0.85) * smoothstep(120, 14, d), 'ship', s.form.freeboard + 1);
      }
      if (feast.offer) offer(feast.offer.pos, 2.4, 'heart');
      for (const p of crew.all) if (p.state === 'swim' || p.state === 'air') {
        const d = p.pos.distanceTo(c);
        if (d < 34) offer(p.pos, 1.2 * (1 - d / 40), 'man', 1);
      }
      for (const f of this.feelers) if (f.arm && f.k > 0.3) offer(f.what.at, 0.75, 'thing');
      for (const d of debris.items) if (!d.dead && d.vel.lengthSq() > 30 && d.pos.distanceTo(c) < 40) offer(d.pos, 0.9, 'thing');
    }
    this.subject = at;
    this.lift = lift;
    this.interest = what;
  }

  private watch(dt: number, still: boolean, toward: Vector3 | null): void {
    const { kraken, rig } = this.ctx, b = kraken.body;
    if (this.subject) A.copy(this.subject).setY(this.subject.y + this.lift);
    else if (toward) A.copy(toward);
    // Nothing going on: they rest on whatever the player is looking at.
    else A.copy(rig.camera.position).addScaledVector(rig.dir, 75);
    // Eyes jump, and then hold.
    this.gaze.lerp(A, 1 - Math.exp(-(this.interest === 'shot' ? 26 : 13) * dt));
    D.subVectors(this.gaze, kraken.center(B)).applyQuaternion(Q.copy(b.quat).invert());
    const flat = Math.hypot(D.x, D.z), free = still || kraken.limp ? 0 : 1 - 0.55 * smoothstep(14, 30, b.speed);
    const yaw = Math.atan2(D.x, D.z), pitch = -Math.atan2(D.y, Math.max(flat, 0.1));
    // What is behind it, it only glances toward.
    const back = 1 - 0.6 * smoothstep(1.9, 3, Math.abs(yaw));
    const quick = this.interest === 'shot' || this.interest === 'beast' ? 7 : 3.4;
    this.turn = damp(this.turn, clamp(yaw * 0.7, -TURN, TURN) * back * free, quick, dt);
    this.nod = damp(this.nod, clamp(pitch * 0.5, -NOD, NOD) * free + 0.13 * this.wary, quick, dt);
  }

  // ---------------------------------------------------------------- arms

  /** Curling and uncurling for no reason, or because it hurts. */
  private fidget(dt: number, idle: boolean): void {
    const { kraken, awareness: aw } = this.ctx, b = kraken.body;
    const pace = 1.12 * (1 + 0.85 * this.hunt + 0.5 * this.flinch) * (1 - 0.4 * this.wary) * (1 - 0.55 * this.stalk) * (1 - 0.5 * aw.cloak);
    // Swimming, they wind about one another like rope, first one way and then the other.
    const wind = Math.sin(b.time * 0.37) * (1 - 0.6 * smoothstep(18, 30, b.speed));
    for (const t of kraken.arms) {
      t.sway += dt * pace;
      t.twist = wind;
      const s = (this.sore[t.index] = Math.max(0, this.sore[t.index] - dt));
      t.flex = damp(t.flex, 0.8 * Math.min(1, s), 5, dt);
    }
    this.flexT -= dt;
    if (this.flexT <= 0) {
      this.flexT = vrng.range(1.4, 4.2) * (1 - 0.4 * this.hunt);
      const f = this.flexing.find((q) => !q.arm), t = kraken.arms[vrng.int(0, 7)];
      if (f && idle && aw.cloak < 0.3 && t.task === 'idle' && !this.feelers.some((q) => q.arm === t)) {
        f.arm = t;
        f.t = 0;
        f.dur = vrng.range(1.8, 3.4);
      }
    }
    for (const f of this.flexing) {
      if (!f.arm) continue;
      f.t += dt / f.dur;
      if (f.t >= 1 || f.arm.task !== 'idle') f.arm = null;
      else f.arm.flex = Math.max(f.arm.flex, smoothstep(0, 0.36, f.t) * (1 - smoothstep(0.55, 1, f.t)));
    }
  }

  private feel(f: Feeler, dt: number, calm: boolean): void {
    const t = f.arm;
    if (!t) {
      f.wait -= dt * (calm ? 1 : 0);
      if (f.wait <= 0) {
        f.wait = 0.8;
        this.choose(f);
      }
      return;
    }
    if (t.task !== 'idle') {
      // Wanted elsewhere.
      f.arm = null;
      f.k = 0;
      f.wait = 1.6;
      return;
    }
    f.t += dt;
    const on = calm && f.t < f.stay && this.place(f);
    f.k = clamp(f.k + dt * (on ? 0.85 : calm ? -1 : -3.6), 0, 1);
    if (f.k > 0.12) t.mode = 'exploring';
    if (on && f.k >= 1 && !f.touched) this.contact(f, t);
    if (!on && f.k <= 0) {
      t.mode = 'idle';
      f.arm = null;
      f.wait = vrng.range(0.9, 2.8);
    }
  }

  /** What is within reach, and which arm is nearest to it. */
  private choose(f: Feeler): void {
    const { kraken, debris, world, crew, fleet, awareness: aw } = this.ctx, b = kraken.body, w = f.what;
    let best = 0;
    let ref: unknown = null;
    const offer = (worth: number, kind: Curio['kind'], at: Vector3, r: number, what: unknown): void => {
      if (this.feelers.some((q) => q !== f && q.arm && q.what.kind === kind && q.what.at.distanceToSquared(at) < 9)) return;
      const s = worth * vrng.range(0.5, 1.5) * (what && what === this.lastCurio ? 0.25 : 1);
      if (s <= best) return;
      best = s;
      ref = what;
      w.kind = kind;
      w.at.copy(at);
      w.r = r;
      w.loose = kind === 'loose' ? (what as Loose) : null;
      w.man = kind === 'man' ? (what as Pirate) : null;
      w.ship = kind === 'hull' ? (what as Ship) : null;
    };
    for (const d of debris.items) {
      // Never anything with a fuse in it.
      if (d.dead || d.held || d.kind === 'keg' || d.radius > 4) continue;
      const q = d.pos.distanceTo(b.pos);
      if (q < CURIOUS && q > 4) offer(3 - q * 0.1, 'loose', d.pos, Math.max(0.9, d.radius), d);
    }
    for (const o of world.props.solids) {
      const q = o.c.distanceTo(b.pos) - o.r;
      if (q < CURIOUS - 2 && q > 3) offer(o.wood ? 2.6 : 1.9, 'stone', o.c, o.r, o);
    }
    for (const p of crew.all) if (p.state === 'swim' && p.pos.distanceTo(b.pos) < CURIOUS - 2) offer(2.4, 'man', p.pos, 1.5, p);
    // Along the keel of a ship whose people have no idea.
    if (aw.hidden > 1.1) for (const s of fleet.ships) {
      if (!s.alive || s.pieces.length > 1) continue;
      const p = s.pieces[0], l = p.local(b.pos, B), half = s.cls.length * 0.4;
      const z = clamp(l.z + vrng.range(-5, 5), -half, half);
      p.world(l.set(0, s.form.keel(s.form.t(z)), z), A);
      if (A.distanceTo(b.pos) < CURIOUS && A.y > b.pos.y) {
        w.z = z;
        offer(3.4, 'hull', A, 1, s);
      }
    }
    const a = vrng.range(0, TAU), q = vrng.range(8, 13);
    A.set(b.pos.x + Math.sin(a) * q, 0, b.pos.z + Math.cos(a) * q);
    A.y = world.terrain.height(A.x, A.z);
    if (A.distanceTo(b.pos) < CURIOUS) offer(1.5, 'floor', A, 1, null);
    if (best <= 0) return;

    let arm: Tentacle | null = null, bd = 0.12;
    D.subVectors(w.at, b.pos).normalize();
    for (const t of kraken.arms) {
      if (t.task !== 'idle' || t.sore > 0 || this.sore[t.index] > 0 || this.feelers.some((o) => o.arm === t)) continue;
      const d = outwardOf(t, b, O).dot(D);
      if (d > bd) (bd = d), (arm = t);
    }
    if (!arm) return;
    this.lastCurio = ref;
    f.arm = arm;
    f.k = f.t = 0;
    f.touched = false;
    f.stay = vrng.range(3.6, 7.5);
    f.way = vrng.range(0, TAU);
  }

  /** Where the arm has to lie to feel it over. False once it is gone or out of reach. */
  private place(f: Feeler): boolean {
    const { kraken, world } = this.ctx, b = kraken.body, t = f.arm!, { what: w, pts } = f;
    if (w.loose) {
      if (w.loose.dead || w.loose.held) return false;
      w.at.copy(w.loose.pos);
    } else if (w.man) {
      if (w.man.dead || w.man.state !== 'swim') return false;
      w.at.copy(w.man.pos).y += 0.6;
    } else if (w.ship) {
      if (!w.ship.alive || w.ship.pieces.length > 1) return false;
      w.ship.pieces[0].world(A.set(0, w.ship.form.keel(w.ship.form.t(w.z)), w.z), w.at);
    }
    rootOf(t, b, R);
    outwardOf(t, b, O);
    if (R.distanceTo(w.at) - w.r > CURIOUS + 3) return false;
    const way = f.way + Math.sin(f.t * 0.55) * 1.1 + f.t * 0.12;
    pts[1].copy(R).addScaledVector(O, 4.6);
    if (w.kind === 'floor') {
      // Along the bottom, turning this way and that.
      NR.copy(UP);
      const creep = 1.4 * Math.sin(f.t * 0.8);
      pts[3].set(w.at.x + Math.sin(way) * creep, 0, w.at.z + Math.cos(way) * creep);
      pts[3].y = world.terrain.height(pts[3].x, pts[3].z) + 0.45;
      const left = this.left(t, pts, NR);
      let h = way;
      for (let j = 1; j <= 3; j++) {
        h += 0.55 * Math.sin(f.t * 0.7 + j);
        const p = pts[3 + j].copy(pts[2 + j]);
        p.x += (Math.sin(h) * left) / 3;
        p.z += (Math.cos(h) * left) / 3;
        p.y = world.terrain.height(p.x, p.z) + 0.45;
      }
      return true;
    }
    if (w.ship) {
      // Up to the planks, then along them, swinging from one side of the keel to the other.
      const p = w.ship.pieces[0], form = w.ship.form, c = w.ship.cls;
      NR.set(0, -1, 0).applyQuaternion(p.body.quat);
      const left = this.left(t, pts, NR), dir = Math.cos(f.way) > 0 ? 1 : -1;
      let z = w.z + Math.sin(f.t * 0.6) * 1.6;
      for (let j = 0; j <= 3; j++) {
        z = clamp(z, -c.length * 0.45, c.length * 0.4);
        const x = Math.sin(f.t * 0.8 + j * 1.3) * c.beam * 0.17 * (0.4 + 0.3 * j);
        p.world(A.set(x, form.keel(form.t(z)) - 0.35, z), pts[3 + j]);
        z += (dir * left) / 3;
      }
      this.left(t, pts, NR);
      return true;
    }
    // Round something round: to its nearest side, then on over the surface.
    NR.subVectors(R, w.at).normalize();
    W1.crossVectors(NR, Math.abs(NR.y) > 0.9 ? O : UP).normalize();
    W2.crossVectors(NR, W1);
    W1.multiplyScalar(Math.cos(way)).addScaledVector(W2, Math.sin(way));
    const r = w.r + 0.4, slide = 0.22 * Math.sin(f.t * 0.9);
    pts[3].copy(w.at).addScaledVector(NR, Math.cos(slide) * r).addScaledVector(W1, Math.sin(slide) * r);
    const step = Math.min(this.left(t, pts, NR) / 3 / r, 1.5);
    for (let j = 1; j <= 3; j++) {
      const a = slide + step * j;
      pts[3 + j].copy(w.at).addScaledVector(NR, Math.cos(a) * r).addScaledVector(W1, Math.sin(a) * r);
      const floor = world.terrain.height(pts[3 + j].x, pts[3 + j].z) + 0.4;
      if (pts[3 + j].y < floor) pts[3 + j].y = floor;
    }
    return true;
  }

  /** The bend before the touch, and how much arm is left over after it. */
  private left(t: Tentacle, pts: Vector3[], n: Vector3): number {
    pts[2].copy(pts[3]).addScaledVector(n, 3.4);
    return Math.max(3.5, t.length * 0.96 - 4.6 - pts[1].distanceTo(pts[2]) - 3.4);
  }

  /** It is there: a barrel rolls, silt lifts, a swimmer finds out what is under him. */
  private contact(f: Feeler, t: Tentacle): void {
    const { fx, crew, events } = this.ctx, w = f.what;
    f.touched = true;
    t.tip(A);
    if (w.loose) {
      const d = w.loose;
      d.asleep = false;
      d.vel.addScaledVector(W1, 2.6 / (1 + d.mass * 0.8));
      d.ang.addScaledVector(NR, 0.8 / (1 + d.mass * 0.5));
    } else if (w.man) crew.dread(w.man);
    // They hear it inside, and tell each other it is the timbers.
    else if (w.ship) events.emit('shipCreak', { pos: w.at.clone(), power: 0.12 });
    if (w.kind === 'floor') fx.silt(f.pts[4], 0.16);
    else fx.bubbles(A, 2, 0.5);
  }

  /** On top of what an idle arm would be doing anyway. */
  readonly pose = (t: Tentacle): void => {
    const b = this.ctx.kraken.body;
    for (const f of this.feelers) if (f.arm === t && f.k > 0) poseFeel(t, b, f.pts, f.k * f.k * (3 - 2 * f.k));
    if (this.flinch > 0.02) {
      const k = saturate(outwardOf(t, b, O).dot(this.from) * 1.3 + 0.25) * saturate(this.flinch * 1.5);
      if (k > 0.02) poseFlinch(t, b, this.from, k);
    }
  };

  /** How many arms are feeling something at the moment. */
  get exploring(): number {
    let n = 0;
    for (const f of this.feelers) if (f.arm && f.k > 0.12) n++;
    return n;
  }
}

