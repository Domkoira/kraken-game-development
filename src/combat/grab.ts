/**
 * Grabbing. Small things ride at the tip of one arm; ships are engulfed by four and pulled with
 * real, limited force, so a cutter can be hoisted out of the sea while a man-o'-war drags you.
 * Whatever you hold follows your gaze: look up to lift, down to drown.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { NEUTRAL_PITCH } from '../camera/cameraRig';
import { clamp, damp, easeInOut, rng, saturate, smoothstep, UP } from '../core/math';
import type { Pirate } from '../enemies/crew';
import type { Loose } from '../enemies/debris';
import { KRAKEN_MASS } from '../enemies/fleet';
import type { Mosa } from '../enemies/mosasaur';
import type { Keg } from '../enemies/powder';
import { SHIP_G, type Ship } from '../enemies/ship';
import { lob } from '../enemies/shots';
import { outwardOf, poseCurve, rootOf } from '../player/poses';
import type { Tentacle } from '../player/tentacle';
import { seaHeight } from '../world/waves';
import { Aim } from './aim';

export type Catch =
  | { kind: 'crew'; ref: Pirate }
  | { kind: 'debris'; ref: Loose }
  /** A keg still lashed to a deck. Once in hand it is debris like any other. */
  | { kind: 'powder'; ref: Keg }
  | { kind: 'mosa'; ref: Mosa }
  | { kind: 'ship'; ref: Ship };

const REACH = 32;
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const F = new Vector3();
const pts = Array.from({ length: 7 }, () => new Vector3());

export class Grab {
  readonly aim: Aim;
  phase: 'none' | 'reach' | 'hold' | 'feed' | 'lash' = 'none';
  /** What a press of the button would take right now. */
  candidate: Catch | null = null;
  what: Catch | null = null;
  /** Remaining hold on a struggling catch, 1..0. */
  grip = 1;
  /** World position of the catch, for the HUD. */
  readonly at = new Vector3();
  private arms: Tentacle[] = [];
  private t = 0;
  private cd = 0;
  private squeeze = 0;
  private squeezeCd = 0;
  /** Smoothed gaze direction the catch follows. */
  private readonly carry = new Vector3(0, 0, 1);
  /** Ship-space station where the arms wrap. */
  private station = 0;
  private side = 1;
  private readonly from = new Vector3();
  private readonly tipVel = new Vector3();
  private readonly lastTip = new Vector3();
  private stick = 0;
  private strainT = 0;
  readonly rig;

  constructor(private readonly ctx: Ctx) {
    this.aim = new Aim(ctx);
    this.rig = ctx.rig;
  }

  get holding(): boolean {
    return this.phase === 'hold' || this.phase === 'feed';
  }
  get holdingShip(): boolean {
    return this.phase === 'hold' && this.what?.kind === 'ship';
  }
  get busy(): boolean {
    return this.phase !== 'none';
  }
  /** Can the held ship be thrown bodily? */
  get canHurl(): boolean {
    return this.what?.kind === 'ship' && this.what.ref.cls.mass * SHIP_G * 1.25 < this.ctx.stats.gripForce;
  }
  /** Movement multiplier from the load. */
  get slow(): number {
    if (this.phase !== 'hold' || !this.what) return 1;
    if (this.what.kind === 'ship') return clamp(1 - this.what.ref.cls.mass / (620 + this.ctx.stats.gripForce * 0.25), 0.42, 0.9);
    return this.what.kind === 'mosa' ? 0.8 : 1;
  }

  // ---------------------------------------------------------------- targeting

  private position(c: Catch, out: Vector3): Vector3 {
    if (c.kind === 'ship') return out.copy(c.ref.pos);
    if (c.kind === 'mosa') return c.ref.node(4, out);
    if (c.kind === 'powder') return this.ctx.powder.at(c.ref, out);
    if (c.kind === 'crew') return out.copy(c.ref.pos).setY(c.ref.pos.y + 1.1);
    return out.copy(c.ref.pos);
  }

  /** Per frame: decide what the button would grab. Projectiles are never candidates. */
  scan(dt: number): void {
    const { ctx } = this;
    this.aim.update(dt);
    this.stick -= dt;
    if (this.busy || ctx.vitals.dead) {
      this.candidate = null;
      return;
    }
    const o = ctx.rig.camera.position, d = ctx.rig.dir;
    const body = ctx.kraken.center(C);
    let best: Catch | null = null, bs = 1e9;
    const offer = (c: Catch, s: number) => {
      // A little loyalty stops the bracket flickering between neighbours.
      const cur = this.candidate;
      if (cur && cur.kind === c.kind && cur.ref === c.ref) s -= 1.4;
      if (s < bs) {
        bs = s;
        best = c;
      }
    };
    for (const m of ctx.mosas.list) {
      if (m.state !== 'stunned') continue;
      m.node(4, A);
      if (A.distanceTo(body) > REACH + 5) continue;
      const along = B.subVectors(A, o).dot(d);
      const off = B.addScaledVector(d, -along).length() / Math.max(along, 1);
      if (off < 0.4) offer({ kind: 'mosa', ref: m }, -12 + off * 20);
    }
    const p = ctx.crew.pick(o, d, REACH, body);
    if (p) {
      const deck = !!p.p.ship;
      if (!deck || p.score < 8.2) offer({ kind: 'crew', ref: p.p }, p.score + (deck ? 1 : 0));
    }
    const k = ctx.powder.pick(o, d, REACH, body);
    if (k) offer({ kind: 'powder', ref: k.keg }, k.score);
    for (const it of ctx.debris.items) {
      if (it.dead || it.held || it.scale < 0.5 || it.age > it.life - 2) continue;
      const q = it.pos.distanceTo(body);
      if (q > REACH) continue;
      const along = B.subVectors(it.pos, o).dot(d);
      if (along < 2) continue;
      const off = Math.max(0, B.addScaledVector(d, -along).length() - it.half * 0.7) / along;
      if (off < 0.16) offer({ kind: 'debris', ref: it }, off * 60 + q * 0.12 + (it.fuse >= 0 ? -5 : it.kind === 'keg' ? 0 : 1.5));
    }
    if (this.cd <= 0) {
      const h = this.aim.hit;
      if (h.ship && h.ship.alive && h.dist < REACH + 4) {
        if (h.ship.righting <= 0) offer({ kind: 'ship', ref: h.ship }, 6);
      }
      else {
        const s = ctx.fleet.nearest(body, 24);
        if (s && s.righting <= 0) {
          const along = B.subVectors(s.pos, o).dot(d);
          const off = B.addScaledVector(d, -along).length() / Math.max(along, 1);
          if (along > 0 && off < 0.42) offer({ kind: 'ship', ref: s }, 7 + off * 14);
        }
      }
    }
    this.candidate = best;
  }

  // ---------------------------------------------------------------- verbs

  /** Right mouse button: take, or let go. */
  press(): void {
    const { ctx } = this;
    if (ctx.vitals.dead || ctx.rupture.charging) return;
    if (this.phase === 'hold') {
      this.release(false);
      return;
    }
    if (this.phase !== 'none') return;
    const c = this.candidate;
    if (!c) {
      const a = this.pickArms(1, this.aim.dir);
      if (!a.length) return;
      this.arms = a;
      this.phase = 'lash';
      this.t = 0;
      a[0].setTask('reach');
      a[0].tip(this.from);
      ctx.events.emit('grabWhiff', { pos: ctx.kraken.body.pos });
      return;
    }
    A.subVectors(this.position(c, B), ctx.kraken.body.pos);
    const want = c.kind === 'ship' ? 4 : c.kind === 'mosa' ? 3 : 1;
    const arms = this.pickArms(want, A);
    if (!arms.length) return;
    this.arms = arms;
    this.what = c;
    this.phase = 'reach';
    this.t = 0;
    this.grip = 1;
    arms[0].tip(this.from);
    for (const a of arms) a.setTask('reach');
    this.carry.copy(ctx.rig.dir);
    if (c.kind === 'ship') this.wrapStation(c.ref);
    ctx.events.emit('grabReach', { pos: ctx.kraken.body.pos });
  }

  /** Choose arms on the target's side, sparing the two striking arms when possible. */
  private pickArms(n: number, toward: Vector3): Tentacle[] {
    const { kraken } = this.ctx;
    const f = kraken.body;
    const free = kraken.arms.filter((a) => a.task === 'idle' || a.task === 'guard');
    return free
      .map((a) => ({ a, s: outwardOf(a, f, D).dot(toward) / (toward.length() || 1) - (a.index === 0 || a.index === 7 ? 0.9 : 0) }))
      .sort((p, q) => q.s - p.s)
      .slice(0, n)
      .map((x) => x.a);
  }

  private wrapStation(s: Ship): void {
    const p = s.pieces[0];
    const at = this.aim.hit.ship === s ? this.aim.hit.point : this.ctx.kraken.body.pos;
    p.local(at, A);
    this.station = clamp(A.z, -s.form.half * 0.55, s.form.half * 0.5);
    p.local(this.ctx.kraken.body.pos, A);
    this.side = Math.sign(A.x) || 1;
  }

  release(thrown: boolean): void {
    const w = this.what;
    if (this.phase === 'none') return;
    for (const a of this.arms) if (a.task === 'reach' || a.task === 'hold' || a.task === 'feed') a.setTask('idle');
    if (w && (this.phase === 'hold' || this.phase === 'feed')) {
      if (w.kind === 'ship') {
        w.ref.held = 0;
        this.cd = thrown ? 0.7 : 0.45;
      } else if (w.kind === 'debris') {
        w.ref.held = false;
        if (!thrown) w.ref.vel.copy(this.tipVel).clampLength(0, 26);
      } else if (w.kind === 'crew') {
        if (!w.ref.dead) this.ctx.crew.drop(w.ref, D.copy(this.tipVel).clampLength(0, 20));
      } else if (w.kind === 'mosa' && !thrown) w.ref.release(null);
      this.ctx.events.emit('grabRelease', { pos: this.at.clone(), thrown, kind: w.kind });
    }
    this.phase = 'none';
    this.what = null;
    this.arms = [];
    this.squeeze = 0;
  }

  /** Left mouse button while holding. Returns true if it was used for a throw. */
  throwHeld(): boolean {
    const { ctx } = this;
    const w = this.what;
    if (this.phase !== 'hold' || !w || w.kind === 'powder') return false;
    if (w.kind === 'ship') {
      if (!this.canHurl) return false;
      this.hurlShip(w.ref);
      return true;
    }
    const from = this.at;
    const target = B.copy(this.aim.point);
    const h = this.aim.hit;
    const speed = w.kind === 'crew' ? 46 : w.kind === 'mosa' ? 44 : w.ref && 'kind' in w.ref && w.ref.kind === 'mast' ? 46 : 62;
    if (h.ship) target.addScaledVector(h.ship.vel, target.distanceTo(from) / speed);
    A.subVectors(target, from);
    if (from.y > seaHeight(from.x, from.z) - 1) lob(A, speed, 12, C);
    else C.copy(A).normalize();
    const vel = C.multiplyScalar(speed).addScaledVector(ctx.kraken.body.vel, 0.4);
    const arm = this.arms[0];
    if (w.kind === 'crew') {
      this.release(true);
      ctx.crew.hurl(w.ref, vel);
      ctx.events.emit('crewScream', { pos: from.clone() });
    } else if (w.kind === 'debris') {
      this.release(true);
      ctx.debris.launch(w.ref, vel);
    } else {
      const m = w.ref;
      this.release(true);
      m.release(vel.clone());
    }
    arm.kick(from, C.normalize().multiplyScalar(70), 24);
    ctx.kraken.body.vel.addScaledVector(C.normalize(), -3);
    ctx.rig.punch(C, 0.8);
    ctx.fx.shake(0.18);
    return true;
  }

  private hurlShip(s: Ship): void {
    const { ctx } = this;
    const w = s.cls.mass * SHIP_G;
    const v = 31 * Math.sqrt(clamp(ctx.stats.gripForce / (w * 1.6), 0.6, 1)) * Math.sqrt(ctx.stats.throwPower);
    const h = this.aim.hit;
    if (h.ship && h.ship !== s) A.copy(h.ship.pos).addScaledVector(h.ship.vel, 1.2).sub(s.pos);
    else {
      // Look past the ship in hand for something to hit.
      const other = this.beyond(s);
      if (other) A.copy(other.pos).addScaledVector(other.vel, 1.2).sub(s.pos);
      else A.copy(ctx.rig.flat).multiplyScalar(60).addScaledVector(UP, Math.max(0, ctx.rig.dir.y) * 40);
    }
    lob(A, v, SHIP_G, B);
    B.y = Math.max(B.y, 0.34);
    B.normalize();
    this.release(true);
    s.vel.copy(B).multiplyScalar(v);
    C.crossVectors(UP, B).normalize();
    s.body.ang.copy(C).multiplyScalar(1.5).addScaledVector(B, rng.range(-0.9, 0.9));
    s.thrown = 0;
    s.lastMethod = 'throw';
    s.pos.y += 0.6;
    ctx.crew.blast(s, s.pos, B, s.cls.length, 0.9);
    ctx.kraken.body.vel.addScaledVector(B, -8);
    ctx.fx.shake(0.4);
    ctx.rig.punch(B, 1.6);
    ctx.hitstop(0.07);
    ctx.slowmo(0.45, 0.35);
    for (const a of ctx.kraken.arms) a.kick(s.pos, A.copy(B).multiplyScalar(60), 30);
    ctx.events.emit('shipCreak', { pos: s.pos.clone(), power: 1 });
  }

  /** Another ship roughly ahead, to throw this one at. */
  private beyond(held: Ship): Ship | null {
    let best: Ship | null = null, bd = 0.8;
    for (const o of this.ctx.fleet.ships) {
      if (o === held || !o.alive) continue;
      A.subVectors(o.pos, this.ctx.kraken.body.pos);
      const d = Math.hypot(A.x, A.z);
      if (d > 92) continue;
      const f = (A.x * this.ctx.rig.flat.x + A.z * this.ctx.rig.flat.z) / d;
      if (f > bd) {
        bd = f;
        best = o;
      }
    }
    return best;
  }

  /** E: whatever is most brutal for the thing in hand. */
  interact(): boolean {
    const { ctx } = this;
    const w = this.what;
    if (this.phase !== 'hold' || !w || w.kind === 'powder') return false;
    if (w.kind === 'crew') {
      this.phase = 'feed';
      this.t = 0;
      for (const a of this.arms) a.setTask('feed');
      return true;
    }
    if (w.kind === 'debris') {
      const d = w.ref;
      if (d.kind === 'keg') return this.throwHeld();
      this.release(true);
      d.held = false;
      ctx.debris.crush(d);
      ctx.events.emit('crush', { pos: d.pos.clone() });
      return true;
    }
    if (this.squeezeCd > 0) return true;
    this.squeezeCd = 0.5;
    this.squeeze = 1;
    const at = this.at.clone();
    ctx.events.emit('crush', { pos: at });
    ctx.fx.shake(0.3);
    ctx.hitstop(0.05);
    for (const a of this.arms) a.flash = 1;
    if (w.kind === 'mosa') {
      this.grip -= 0.12;
      ctx.mosas.hurt(w.ref, 48 * ctx.stats.crush, at, UP.clone(), 'crush', 0);
      if (!w.ref.alive) this.release(true);
      return true;
    }
    const s = w.ref;
    this.grip -= 0.07;
    // Ribs crack where the arms bite.
    for (let i = 0; i < this.arms.length; i++) {
      if (!s.alive) break;
      const z = clamp(this.station + this.spread(i, s), -s.form.half * 0.8, s.form.half * 0.8);
      const x = (i % 2 ? 1 : -1) * s.form.beam(s.form.t(z));
      s.pieces[0].world(A.set(x, s.form.freeboard * 0.2, z), A);
      const pos = A.clone();
      s.hit({ pos, dir: B.subVectors(s.pos, pos).normalize().clone(), amount: (30 * ctx.stats.crush) / this.arms.length / Math.max(0.45, 1 - s.cls.armor), impulse: 0, method: 'crush', heavy: i === 0 });
      ctx.fx.woodBurst(pos, B.negate(), 0.9);
    }
    ctx.vitals.gain(3);
    if (!s.alive) this.release(true);
    return true;
  }

  // ---------------------------------------------------------------- simulation

  private spread(i: number, s: Ship): number {
    const n = this.arms.length;
    return ((i + 0.5) / n - 0.5) * Math.min(s.cls.length * 0.5, 15);
  }

  step(dt: number): void {
    this.t += dt;
    this.cd -= dt;
    this.squeezeCd -= dt;
    this.squeeze = Math.max(0, this.squeeze - dt * 3.4);
    if (this.phase === 'none') return;
    const { ctx } = this;
    const w = this.what;
    // Let go of anything that no longer exists.
    if (w && !this.valid(w)) {
      this.release(true);
      return;
    }
    const k = 1 - Math.exp(-6.5 * dt);
    A.copy(ctx.rig.dir);
    if (w?.kind === 'ship') {
      // Hoisting and drowning exaggerate the gaze: a glance up is enough to raise a hull clear of the sea.
      const p = clamp((ctx.rig.pitch - NEUTRAL_PITCH) * 1.4 - 0.08, -1.35, 1.25);
      A.copy(ctx.rig.flat).multiplyScalar(Math.cos(p)).setY(Math.sin(p));
    }
    this.carry.lerp(A, k).normalize();
    if (w) this.position(w, this.at);
    if (this.phase === 'reach') this.checkLatch(w!);
    else if (this.phase === 'hold') this.hold(w!, dt);
    else if (this.phase === 'feed') this.feed(w!);
    else if (this.phase === 'lash' && this.t > 0.42) this.release(false);
  }

  private valid(w: Catch): boolean {
    if (w.kind === 'ship') return w.ref.alive && w.ref.righting <= 0;
    if (w.kind === 'mosa') return w.ref.alive && (this.phase === 'reach' ? w.ref.state === 'stunned' : w.ref.state === 'held');
    return w.kind === 'powder' ? !w.ref.gone : !w.ref.dead;
  }

  private checkLatch(w: Catch): void {
    const { ctx } = this;
    const a = this.arms[0];
    const min = w.kind === 'ship' ? 0.3 : 0.16;
    if (this.t < min) return;
    let near = false;
    if (w.kind === 'ship') {
      // Latched when at least two arms are truly touching hull.
      let n = 0;
      for (const arm of this.arms) {
        for (let i = 9; i < 21; i += 2) {
          arm.node(i, A);
          if (w.ref.contains(w.ref.pieces[0].local(A, B), 2.4)) {
            n++;
            break;
          }
        }
      }
      near = n >= Math.min(2, this.arms.length);
    } else near = a.tip(A).distanceTo(this.at) < (w.kind === 'mosa' ? 5 : 2.7);
    if (near && w.kind === 'powder') {
      // The lashings snap and it is just a keg in the hand, still burning if it was.
      const d = ctx.powder.pluck(w.ref);
      if (d) {
        this.what = w = { kind: 'debris', ref: d };
        ctx.fx.splinters.burst(d.pos, UP, 4, 8, 0.6);
      } else near = false;
    }
    if (near) {
      this.phase = 'hold';
      this.t = 0;
      for (const arm of this.arms) arm.setTask('hold');
      if (w.kind === 'ship') {
        w.ref.held = this.arms.length;
        w.ref.sinceHit = 0;
        ctx.awareness.reveal(3);
        ctx.fx.shake(0.22);
        ctx.fx.woodBurst(this.arms[0].node(16, A), UP, 0.9);
      } else if (w.kind === 'mosa') w.ref.hold();
      else if (w.kind === 'crew') ctx.crew.seize(w.ref);
      else if (w.kind === 'debris') w.ref.held = true;
      this.lastTip.copy(this.at);
      ctx.events.emit('grabLatch', { pos: this.at.clone(), kind: w.kind === 'mosa' ? 'mosasaur' : w.kind === 'powder' || (w.kind === 'debris' && w.ref.kind === 'keg') ? 'keg' : w.kind });
    } else if (this.t > (w.kind === 'ship' ? 0.75 : 0.6)) {
      ctx.events.emit('grabWhiff', { pos: this.at.clone() });
      this.release(false);
    }
  }

  private hold(w: Catch, dt: number): void {
    if (w.kind === 'powder') return;
    if (w.kind === 'ship') {
      this.holdShip(w.ref, dt);
      return;
    }
    const { ctx } = this;
    if (w.kind === 'mosa') {
      this.holdPoint(D, 13);
      w.ref.grip.lerp(D, 1 - Math.exp(-7 * dt));
      this.grip -= dt / 3.6;
      if (this.grip <= 0) {
        const m = w.ref;
        this.release(false);
        m.release(null);
        m.t = 99;
        ctx.events.emit('gripLost', { pos: this.at.clone() });
      }
      return;
    }
    // One arm, one small thing: it goes where the tip goes.
    this.arms[0].tip(A);
    this.tipVel.subVectors(A, this.lastTip).multiplyScalar(1 / dt);
    this.lastTip.copy(A);
    if (w.kind === 'debris') {
      w.ref.pos.copy(A);
      w.ref.prev.copy(A);
    } else ctx.crew.carry(w.ref, A);
  }

  /** Where a held thing should hang, given where you are looking. */
  private holdPoint(out: Vector3, dist: number): Vector3 {
    const { kraken } = this.ctx;
    return kraken.center(out).addScaledVector(this.carry, dist).addScaledVector(UP, 2.2);
  }

  private holdShip(s: Ship, dt: number): void {
    const { ctx } = this;
    const { stats, kraken } = ctx;
    const b = s.body, m = b.mass;
    const up = Math.max(0, this.carry.y);
    const dist = 9.5 + s.cls.beam * 0.55 + s.cls.height * 0.3 + up * (7 + s.cls.height * 0.5);
    kraken.center(D).addScaledVector(this.carry, dist);
    // Pull as hard as the arms allow; heavier hulls simply answer more slowly.
    A.subVectors(D, s.pos).multiplyScalar(3).clampLength(0, 26);
    A.sub(b.vel).multiplyScalar(m * 4.6);
    // Carry whatever share of her weight the sea no longer does.
    A.y += m * SHIP_G * (1 - s.pieces[0].borne);
    const max = stats.gripForce * (this.arms.length / 4) * saturate(this.t * 3 + 0.3);
    const light = this.canHurl;
    if (light) {
      // Strength goes into the lift first, so a hoisted hull really leaves the water.
      F.set(A.x, 0, A.z);
      const fy = clamp(A.y, -max, max);
      F.clampLength(0, Math.max(max * 0.45, Math.sqrt(max * max - fy * fy))).setY(fy);
      b.addForce(F);
      b.ang.multiplyScalar(Math.exp(-1.6 * dt));
    } else {
      F.copy(A).clampLength(0, max);
      // Hauling on the near rail rolls a big hull toward you.
      const z = this.station, t = s.form.t(z);
      s.pieces[0].world(B.set(this.side * s.form.beam(t) * 0.86, s.form.deck(t) * 0.85, z), B);
      b.addForceAt(F, B);
    }
    kraken.body.vel.addScaledVector(F, (-0.42 / KRAKEN_MASS) * dt);
    this.tether(s, dist + 4, max, dt);

    // Constriction, and a crew hacking at your arms.
    const squeezeDps = (5.5 + 3 * stats.gripLevel) * dt;
    s.hp -= Math.min(squeezeDps, Math.max(0, s.hp - 1));
    s.sinceHit = 0;
    // A sound ship has the hands and the planks to cut itself free. Batter it first and it stays held.
    const fight = 0.2 + 0.8 * Math.pow(s.hp / s.maxHp, 1.4);
    this.grip -= ((s.cls.resist / 100) * fight * (0.35 + 0.65 * s.morale) * stats.gripDrain * ctx.tuning.resist) * dt;
    this.strainT += dt * (1 + (1 - this.grip) * 2);
    if (this.strainT > 1.3) {
      this.strainT = 0;
      ctx.events.emit('shipCreak', { pos: s.pos.clone(), power: 0.4 });
      if (s.hands > 0) ctx.fx.blood(this.arms[rng.int(0, this.arms.length - 1)].node(17, A), 0.25);
    }
    if (this.grip <= 0) {
      ctx.events.emit('gripLost', { pos: this.at.clone() });
      this.release(false);
      this.cd = 1.4;
      A.subVectors(s.pos, kraken.body.pos).setY(0).normalize();
      b.vel.addScaledVector(A, 5);
    } else if (s.pos.distanceTo(kraken.body.pos) > 44 + s.cls.beam) {
      ctx.events.emit('gripLost', { pos: this.at.clone() });
      this.release(false);
    }
  }

  /**
   * Arms are not elastic. Past their length the ship is hauled with everything the grip can bear,
   * and whatever it cannot move holds the Kraken back instead.
   */
  private tether(s: Ship, length: number, max: number, dt: number): void {
    const k = this.ctx.kraken.body;
    A.subVectors(s.pos, k.pos);
    const d = A.length(), over = d - length;
    if (over <= 0) return;
    A.multiplyScalar(1 / d);
    const pull = Math.min(over / 5, 1);
    s.body.addForce(B.copy(A).multiplyScalar(-max * 1.5 * pull));
    const away = -k.vel.dot(A) + s.vel.dot(A);
    if (away > 0) k.vel.addScaledVector(A, away * (1 - Math.exp(-14 * pull * dt)));
    k.vel.addScaledVector(A, over * 1.6 * dt);
  }

  private feed(w: Catch): void {
    if (w.kind !== 'crew') {
      this.release(false);
      return;
    }
    const { ctx } = this;
    this.arms[0].tip(A);
    ctx.crew.carry(w.ref, A);
    if (this.t < 0.36) return;
    const heal = 14 * ctx.stats.devour;
    ctx.vitals.heal(heal);
    ctx.vitals.gain(6 * ctx.stats.devour);
    ctx.fx.blood(A, 1.8);
    ctx.fx.shake(0.12);
    ctx.kraken.body.squash = Math.min(0.3, ctx.kraken.body.squash + 0.14);
    w.ref.dead = true;
    ctx.events.emit('devour', { pos: A.clone(), heal });
    this.release(true);
  }

  // ---------------------------------------------------------------- poses

  pose(): void {
    if (this.phase === 'none') return;
    const { kraken, rig } = this.ctx;
    const f = kraken.body;
    if (this.phase === 'lash') {
      const a = this.arms[0];
      const u = Math.sin(saturate(this.t / 0.42) * Math.PI);
      rootOf(a, f, pts[0]);
      outwardOf(a, f, A);
      pts[1].copy(pts[0]).addScaledVector(A, 4).addScaledVector(this.aim.dir, 3);
      pts[3].copy(kraken.center(B)).addScaledVector(this.aim.dir, 8 + 17 * u);
      pts[2].lerpVectors(pts[1], pts[3], 0.55).addScaledVector(UP, 1.5);
      poseCurve(a, pts.slice(0, 4), 600, 420);
      return;
    }
    const w = this.what!;
    if (w.kind === 'ship') {
      this.arms.forEach((a, i) => this.poseWrap(a, i, w.ref));
      return;
    }
    if (w.kind === 'mosa') {
      this.arms.forEach((a, i) => this.poseCoil(a, i, w.ref));
      return;
    }
    const a = this.arms[0];
    rootOf(a, f, pts[0]);
    outwardOf(a, f, A);
    if (this.phase === 'reach') {
      const u = easeInOut(this.t / 0.2);
      pts[3].lerpVectors(this.from, this.at, u);
      pts[1].copy(pts[0]).addScaledVector(A, 4.5);
      pts[2].lerpVectors(pts[1], pts[3], 0.6).addScaledVector(UP, 1.6);
      poseCurve(a, pts.slice(0, 4), 900, 900);
    } else if (this.phase === 'feed') {
      const u = smoothstep(0, 0.3, this.t);
      const beak = B.copy(f.pos).addScaledVector(f.axis, -4.2).addScaledVector(f.fwd, 0.8);
      pts[1].copy(pts[0]).addScaledVector(A, 6).addScaledVector(f.axis, -2);
      pts[3].lerpVectors(this.lastTip, beak, u);
      pts[2].copy(pts[3]).addScaledVector(A, 5 * (1 - u * 0.4)).addScaledVector(f.axis, -5);
      poseCurve(a, pts.slice(0, 4), 600, 520);
    } else {
      this.holdPoint(pts[3], 11.5).addScaledVector(rig.right, (a.side > 0 ? 1 : -1) * 2.6);
      pts[1].copy(pts[0]).addScaledVector(A, 5.5);
      pts[2].copy(pts[3]).addScaledVector(this.carry, -4).addScaledVector(UP, -2.6);
      const heavy = w.kind === 'debris' && w.ref.kind === 'mast';
      poseCurve(a, pts.slice(0, 4), heavy ? 260 : 420, heavy ? 90 : 230);
    }
  }

  /** Lay an arm around the hull's own cross-section: over the deck or under the keel. */
  private poseWrap(a: Tentacle, i: number, s: Ship): void {
    const { kraken } = this.ctx;
    const p = s.pieces[0], form = s.form;
    const z = clamp(this.station + this.spread(i, s), -form.half * 0.86, form.half * 0.8);
    const t = form.t(z), hb = form.beam(t), deck = s.deckAt(z), keel = form.keel(t);
    const over = i % 2 === 0;
    const sd = this.side;
    const pad = 0.55 - this.squeeze * 0.5;
    const big = s.cls.beam > 10;
    rootOf(a, kraken.body, pts[0]);
    outwardOf(a, kraken.body, A);
    const sway = Math.sin(this.t * 3 + i * 2) * 0.25;
    if (over) {
      pts[2].set(sd * (hb + 1.1 + pad), deck + 0.6, z);
      pts[3].set(sd * hb * 0.35, deck + 1.5 + pad + (big ? 0.4 : 0), z + sway);
      pts[4].set(-sd * hb * (big ? 0.25 : 0.75), deck + 1.2 + pad, z + 0.5);
      pts[5].set(-sd * (hb + 0.7 + pad) * (big ? 0.55 : 1), big ? deck + 0.9 : deck * 0.35, z + 1.1);
      pts[6].set(-sd * hb * (big ? 0.4 : 0.8), big ? deck + 0.8 : keel * 0.5, z + 2.1 + sway);
    } else {
      pts[2].set(sd * (hb + 1 + pad), keel * 0.35, z);
      pts[3].set(sd * hb * 0.45, keel - 0.7 - pad, z + sway);
      pts[4].set(-sd * hb * 0.6, keel - 0.4 - pad, z - 0.5);
      pts[5].set(-sd * (hb + 0.9 + pad) * (big ? 0.8 : 1), big ? keel * 0.8 : keel * 0.1, z - 1);
      pts[6].set(-sd * (hb + 0.5 + pad), big ? keel * 0.3 : deck * 0.9, z - 1.9 + sway);
    }
    for (let j = 2; j < 7; j++) p.world(pts[j], pts[j]);
    pts[1].lerpVectors(pts[0], pts[2], 0.45).addScaledVector(A, 2.4).addScaledVector(UP, over ? 2 : -1.6);
    const k = this.phase === 'reach' ? 620 : 900;
    poseCurve(a, pts, k, k * 0.75);
  }

  private poseCoil(a: Tentacle, i: number, m: Mosa): void {
    const { kraken } = this.ctx;
    rootOf(a, kraken.body, pts[0]);
    outwardOf(a, kraken.body, A);
    const n0 = 3 + i * 2;
    m.node(n0, B);
    m.node(n0 + 1, C);
    const ax = D.subVectors(C, B).normalize();
    const u = F.crossVectors(ax, UP);
    if (u.lengthSq() < 0.05) u.set(1, 0, 0);
    u.normalize();
    const v = new Vector3().crossVectors(ax, u);
    const r = 1.9 * m.scale - this.squeeze * 0.5;
    const turn = i % 2 ? 1 : -1;
    for (let j = 0; j < 5; j++) {
      const th = turn * (j * 1.45 + i);
      pts[2 + j].copy(B).addScaledVector(u, Math.cos(th) * r).addScaledVector(v, Math.sin(th) * r).addScaledVector(ax, j * 0.75);
    }
    pts[1].lerpVectors(pts[0], pts[2], 0.45).addScaledVector(A, 2.5);
    poseCurve(a, pts, 700, 620);
  }

  /** Camera pull-back so a hoisted ship stays in frame. */
  get pull(): number {
    if (this.phase !== 'hold' || !this.what) return 0;
    if (this.what.kind === 'ship') return 6 + this.what.ref.cls.length * 0.16;
    return this.what.kind === 'mosa' ? 5 : 0;
  }

  /** Drop the smoothing state (new run). */
  reset(): void {
    this.release(false);
    this.cd = 0;
    this.carry.copy(this.ctx.rig.dir);
    this.grip = damp(1, 1, 1, 1);
  }
}
