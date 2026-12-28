/**
 * A sailing ship: a buoyant rigid body carrying everything that can be torn off it. Damage has a
 * place. Blows punch holes, flood the nearest compartments so the hull lists, smash the guns they
 * land on and throw the crew standing there. Dead ships really sink, in one piece or two.
 */
import {
  Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion,
  Vector3, Vector4, type Texture,
} from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { AIR_G, blowDamage } from '../core/impact';
import { UP, clamp, damp, lerp, rng, saturate, segDistance, smoothstep, vrng } from '../core/math';
import { inMedium, NOISE_GLSL } from '../render/medium';
import { makeEmblemTexture, makeFlagTexture, type Sign } from '../render/textures';
import { seaHeight } from '../world/waves';
import type { Pirate } from './crew';
import type { Loose } from './debris';
import type { Keg } from './powder';
import { deckPlan, type DeckPlan } from './deckPlan';
import { RigidBody } from './rigidBody';
import type { ShipClass } from './shipClasses';
import { flagGeometry, shipParts, type HullForm, type MastParts, type ShipParts } from './shipGeometry';

/** Weight of a floating hull. Out of the water it is AIR_G. */
export const SHIP_G = 11;
const HOLES = 12;
/** Seconds from the killing blow until the last of her is under. */
const SINK = (length: number): number => 3.4 + 0.093 * length;

export interface Blow {
  /** World contact point. */
  pos: Vector3;
  /** Unit vector the force travels along. */
  dir: Vector3;
  amount: number;
  /** Momentum transferred, tonne-metres per second. */
  impulse: number;
  method: KillMethod;
  heavy: boolean;
  /** Where the momentum acts, when that is not the contact point. */
  lever?: Vector3;
  /** An explosion on deck: everyone within this many metres is thrown outward from it. */
  radial?: number;
}

export interface Gun {
  side: number;
  mount: Vector3;
  alive: boolean;
  /** Seconds until ready. */
  reload: number;
  recoil: number;
  /** Fuse burning: seconds until the shot leaves, or -1. */
  lit: number;
}

export interface Mast {
  parts: MastParts;
  group: Group;
  hp: number;
  state: 'up' | 'falling' | 'gone';
  axis: Vector3;
  angle: number;
  rate: number;
}

const flags: (Texture | null)[] = [null, null, null];
const flagTex = (i: 0 | 1 | 2): Texture => (flags[i] ??= makeFlagTexture(i));
const signs = new Map<Sign, Texture>();
const signTex = (s: Sign): Texture => {
  let t = signs.get(s);
  if (!t) signs.set(s, (t = makeEmblemTexture(s)));
  return t;
};
let flagGeo: ReturnType<typeof flagGeometry> | null = null;

/** One floating chunk of hull. A whole ship is one piece; a snapped ship is two, stern first. */
export class Piece {
  readonly group = new Group();
  readonly flood: Float32Array;
  readonly wet: Float32Array;
  /** Fraction of float points touching water. */
  wetness = 1;
  /** Share of the weight the water is carrying. */
  borne = 1;
  /** 1 when every point is deeper than the deck. */
  drowned = 0;
  resting = 0;

  constructor(
    readonly body: RigidBody,
    /** Centre of mass in ship space; the body's origin sits here. */
    readonly com: Vector3,
    /** Float points in ship space. */
    readonly pts: Vector3[],
    /** 0 for a whole hull, -1 for the stern half, 1 for the bow. */
    readonly end: -1 | 0 | 1 = 0,
  ) {
    this.flood = new Float32Array(pts.length);
    this.wet = new Float32Array(pts.length).fill(1);
    this.group.matrixAutoUpdate = false;
  }

  sync(): void {
    this.group.matrix.copy(this.body.mat).multiply(M.makeTranslation(-this.com.x, -this.com.y, -this.com.z));
    this.group.matrixWorldNeedsUpdate = true;
  }
  /** Ship space to world. */
  world(l: Vector3, out: Vector3): Vector3 {
    return this.body.toWorld(out.copy(l).sub(this.com), out);
  }
  local(w: Vector3, out: Vector3): Vector3 {
    return this.body.toLocal(w, out).add(this.com);
  }
}

const M = new Matrix4();
const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const D = new Vector3();
const F = new Vector3();
const Q = new Quaternion();

let nextId = 1;

export class Ship {
  readonly id = nextId++;
  readonly form: HullForm;
  readonly parts: ShipParts;
  readonly plan: DeckPlan;
  /** Powder lashed to the deck. */
  readonly kegs: Keg[] = [];
  readonly pieces: Piece[] = [];
  readonly guns: Gun[] = [];
  readonly masts: Mast[] = [];
  readonly holes: Vector4[] = Array.from({ length: HOLES }, () => new Vector4(0, 0, 0, 0));
  private holeAt = 0;

  readonly fwd = new Vector3(0, 0, 1);
  /** Port to starboard: local -X. */
  readonly right = new Vector3(-1, 0, 0);
  readonly up = new Vector3(0, 1, 0);

  readonly maxHp: number;
  hp: number;
  alive = true;
  deadT = 0;
  killedBy: KillMethod = 'strike';
  /** Every part of her is under water. */
  sunk = false;
  /** Progress of the sinking, in seconds of being in the water, out of `sinkFor`. */
  private sinkT = 0;
  sinkFor = 5;
  /** Share of the sinking at which what is left of the hull gives way, and whether it parts in two. */
  private breakAt = 0.6;
  private parts2 = false;
  private broken = false;
  private seamT = 0;
  /** Which end and which side fill first: signs along z and x. */
  private readonly lean: [number, number] = [1, 1];
  private stage = 0;
  private slapT = 0;
  private slap = 0;
  /** Seconds left in which she is heaving herself upright and cannot be rolled or held. */
  righting = 0;
  private heaveSide = 0;
  private surged = true;
  /** Lying still on the sea floor. */
  wreck = false;
  /** Fading away to make room for newer wrecks. */
  gone = 0;

  /** Pirates on their feet; kept by Crew. */
  hands: number;
  /** Pirates aboard who have been knocked down. */
  fallen = 0;
  /** Men still below, who come up as the deck empties. */
  reserve: number;
  /** Seconds until the next of them appears. */
  relief = 2;
  /** Arms currently wrapped around the hull. */
  held = 0;
  /** Seconds in which nobody aboard serves a gun: hit out of nowhere, by something they cannot see. */
  startled = 0;
  /** Her captain, while she has one. */
  master: Pirate | null = null;
  /** Seconds before somebody else has taken the wheel and got the crew in hand. */
  astray = 0;
  /** Seconds since thrown, or -1. */
  thrown = -1;
  lastMethod: KillMethod = 'strike';
  sinceHit = 99;
  capsizeT = 0;
  drownT = 0;

  /** Helm, set by the captain. */
  throttle = 1;
  rudder = 0;
  boost = 1;

  private smokeT = 0;
  private wakeT = 0;
  private shudder = 0;
  private bubbleT = 0;
  private readonly hullU = { uHoles: { value: this.holes }, uChar: { value: 0 }, uHitFlash: { value: 0 } };
  private readonly sailU = {
    uTorn: { value: 0 }, uShake: { value: 0 }, uSeed: { value: Math.random() * 50 },
    uSign: { value: null as Texture | null }, uPaint: { value: new Color() }, uBurn: { value: 0 },
  };
  private readonly glowU = { uGlowK: { value: 1 } };
  private readonly mats: (MeshStandardMaterial | MeshBasicMaterial | LineBasicMaterial)[] = [];

  private static moored: Ship['mats'] | null = null;

  /** One of the ruthless. */
  readonly grim: boolean;

  constructor(readonly cls: ShipClass, private readonly ctx: Ctx, hull = 1) {
    this.grim = ctx.tuning.grim;
    this.parts = shipParts(cls, this.grim);
    this.form = this.parts.form;
    this.plan = deckPlan(cls, this.parts);
    this.maxHp = this.hp = cls.hp * hull;
    this.hands = cls.crew;
    this.reserve = cls.below;
    const { mass: m, beam, height, length } = cls;
    const body = new RigidBody(m, RigidBody.boxInertia(m, beam * 1.05, height * 1.5, length * 0.92));
    body.spin = 58 / (length + 6);
    const pts: Vector3[] = [];
    for (const z of [-0.41, -0.14, 0.14, 0.4]) for (const s of [-1, 1]) pts.push(new Vector3(s * beam * 0.33, 0, z * length));
    const whole = new Piece(body, new Vector3(0, 0, 0), pts);
    this.pieces.push(whole);
    this.build(whole.group);
    for (const g of this.parts.guns) this.guns.push({ side: g.side, mount: g.pos, alive: true, reload: rng.range(1, 3), recoil: 0, lit: -1 });
  }

  get body(): RigidBody {
    return this.pieces[0].body;
  }
  get pos(): Vector3 {
    return this.pieces[0].body.pos;
  }
  get vel(): Vector3 {
    return this.pieces[0].body.vel;
  }
  /** Broad-phase radius. */
  get radius(): number {
    return this.cls.length * 0.56;
  }
  /** Still there to be hit, held or run into: until the sea has closed over her. */
  get solid(): boolean {
    return this.alive || !this.sunk;
  }
  /** 0 when afloat or freshly killed, 1 when she should be gone. */
  get doom(): number {
    return this.alive ? 0 : saturate(this.sinkT / this.sinkFor);
  }
  get tilt(): number {
    return Math.acos(clamp(this.up.y, -1, 1));
  }
  /** Fraction of the crew still fighting. */
  get morale(): number {
    return this.hands / this.cls.crew;
  }

  private build(g: Group): void {
    const c = this.cls, p = this.parts;
    const hull = hullMaterial(this.hullU);
    const glow = inMedium(new MeshBasicMaterial({ vertexColors: true }), {
      key: 'glow', yields: 0.06, lit: false, uniforms: this.glowU, fPars: 'uniform float uGlowK;', fColor: 'diffuseColor.rgb *= uGlowK * 3.4;',
    });
    const spar = inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), { key: 'plain', yields: 0.3 });
    this.sailU.uSign.value = signTex(c.id);
    this.sailU.uPaint.value.set(this.grim && c.id !== 'dread' ? 0xff4a1e : c.pal.paint);
    this.sailU.uBurn.value = c.id === 'dread' ? 0.3 : this.grim ? 0.22 : 0;
    const sail = sailMaterial(this.sailU);
    const rope = inMedium(new LineBasicMaterial({ color: 0x15100d }), { key: 'rope', yields: 0.3, lit: false });
    const flag = flagMaterial(flagTex(c.flag));
    this.mats.push(hull, glow, spar, sail, rope);
    const stern = new Mesh(p.stern, hull), bow = new Mesh(p.bow, hull);
    stern.name = 'stern';
    bow.name = 'bow';
    for (const m of [stern, bow]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    const lamps = new Mesh(p.glow, glow);
    g.add(stern, bow, lamps);
    for (const mp of p.masts) {
      const mg = new Group();
      mg.position.set(0, mp.base, mp.z);
      const wood = new Mesh(mp.wood, spar), sails = new Mesh(mp.sails, sail);
      wood.castShadow = sails.castShadow = true;
      mg.add(wood, sails, new LineSegments(mp.lines, rope));
      if (mp.flag) {
        const f = new Mesh((flagGeo ??= flagGeometry()), flag);
        f.scale.setScalar(c.boss ? 7 : c.length > 40 ? 5.4 : 3.6);
        f.position.copy(mp.flag);
        mg.add(f);
      }
      g.add(mg);
      this.masts.push({ parts: mp, group: mg, hp: c.length < 20 ? 34 : c.length < 40 ? 62 : 105, state: 'up', axis: new Vector3(1, 0, 0), angle: 0, rate: 0 });
    }
  }

  place(x: number, z: number, yaw: number): void {
    const b = this.body;
    b.pos.set(x, seaHeight(x, z), z);
    b.quat.setFromAxisAngle(A.set(0, 1, 0), yaw);
    b.sync();
    this.axes();
    b.vel.copy(this.fwd).multiplyScalar(this.cls.speed);
    this.pieces[0].sync();
  }

  private axes(): void {
    const e = this.body.mat.elements;
    this.right.set(-e[0], -e[1], -e[2]);
    this.up.set(e[4], e[5], e[6]);
    this.fwd.set(e[8], e[9], e[10]);
  }

  // ---------------------------------------------------------------- physics

  /** Struck out of nowhere: matches are dropped and guns abandoned until somebody has worked out where to point them. */
  startle(seconds: number): void {
    if (!this.alive || seconds <= this.startled) return;
    this.startled = seconds;
    for (const g of this.guns) g.lit = -1;
  }

  step(dt: number): void {
    if (this.wreck) return;
    this.startled = Math.max(0, this.startled - dt);
    this.astray = Math.max(0, this.astray - dt);
    this.sinceHit += dt;
    this.slapT -= dt;
    if (!this.alive) {
      this.deadT += dt;
      if (!this.sunk) this.founder(dt);
    } else {
      this.sail(dt);
      this.pumps(dt);
      this.ballast();
    }
    for (const p of this.pieces) this.float(p, dt);
    this.axes();
    if (this.slap > 0) this.slammed();
    if (this.thrown >= 0) {
      this.thrown += dt;
      // Skipping over the waves she is as much a missile as she was above them.
      if (this.thrown > 0.5 && this.pieces[0].wetness > 0.7 && (this.pieces[0].body.vel.lengthSq() < 64 || this.thrown > 5)) this.thrown = -1;
    }
    if (this.alive) this.checkCapsize(dt);
    else this.checkRest();
  }

  /** Buoyancy at each float point, drag, and contact with the sea floor. */
  private float(p: Piece, dt: number): void {
    const { cls } = this;
    const b = p.body;
    const n = p.pts.length;
    // The sea carries most of a floating hull's weight for her. Lifted clear, she weighs what she weighs.
    b.addForce(F.set(0, -lerp(AIR_G, SHIP_G, p.wetness) * b.mass, 0));
    const per = (b.mass * SHIP_G) / n;
    const upY = b.mat.elements[5];
    // Upside down, the freeboard is what displaces water.
    const ext = cls.draft * (0.5 + 0.5 * upY) + (cls.height - cls.draft) * (0.5 - 0.5 * upY);
    const cap = cls.height / cls.draft;
    // The arms that throw her carry her clear of the sea before they let her go.
    const free = this.thrown >= 0 && this.thrown < 0.35;
    let wet = 0, drowned = 0, splash = 0, borne = 0;
    for (let i = 0; i < n; i++) {
      p.world(p.pts[i], A);
      const s = this.ctx.world.surface(A.x, A.z) - A.y + ext;
      const r = clamp(s / cls.draft, 0, cap);
      b.pointVel(A, B);
      if (r > 0) {
        wet++;
        const deep = s > cls.height ? 1 : 0;
        drowned += deep;
        const f = p.flood[i];
        const lift = r * Math.max(0.05, 1 - 0.8 * f);
        borne += lift;
        const k = free ? 0 : deep ? 0.12 : 0.34 * Math.min(1, r);
        b.addForceAt(F.set(0, per * lift - per * k * B.y, 0), A);
        if (p.wet[i] === 0 && B.y < -5.5) splash = Math.max(splash, -B.y);
        // Carried by the water, when the water moves. What rolls a cutter on her side is lost on a man-o'-war.
        if (!this.held && this.ctx.world.flow(A, F).lengthSq() > 1) {
          const heed = per * Math.min(1, 45 / cls.mass);
          b.addForceAt(F.set(F.x * 0.2, F.y * 0.42, F.z * 0.2).multiplyScalar(heed).clampLength(0, heed * 2.4), A);
        }
      }
      p.wet[i] = r > 0 ? 1 : 0;
      if (!this.alive || this.held) {
        const floor = this.ctx.world.terrain.height(A.x, A.z) + ext * 0.8;
        const pen = floor - A.y;
        if (pen > 0) {
          b.addForceAt(F.set(-B.x * per * 0.4, per * Math.min(pen * 1.6, 5) - per * 0.5 * B.y, -B.z * per * 0.4), A);
          p.resting += dt;
        }
      }
    }
    p.wetness = wet / n;
    p.borne = Math.min(1, borne / n);
    p.drowned = drowned / n;
    if (splash > 0) {
      const at = B.copy(b.pos);
      this.ctx.fx.splash(at, clamp(splash * 0.12 * Math.sqrt(cls.length / 17), 0.8, 6));
      if (splash > 11) this.ctx.fx.surge(at, cls.length * (p.end ? 0.3 : 0.5), splash);
      this.ctx.events.emit('waterCross', { pos: at, speed: splash, up: false });
      this.slap = Math.max(this.slap, splash);
    }
    // Keels resist sideways motion far more than forward motion.
    const w = p.wetness;
    if (w > 0 && !free) {
      const e = b.mat.elements;
      const vf = b.vel.x * e[8] + b.vel.y * e[9] + b.vel.z * e[10];
      const vs = b.vel.x * e[0] + b.vel.y * e[1] + b.vel.z * e[2];
      const kf = this.alive ? 0.22 : 0.7, ks = this.held ? 0.7 : 1.5;
      b.vel.addScaledVector(A.set(e[8], e[9], e[10]), -vf * (1 - Math.exp(-kf * w * dt)));
      b.vel.addScaledVector(A.set(e[0], e[1], e[2]), -vs * (1 - Math.exp(-ks * w * dt)));
      b.ang.multiplyScalar(Math.exp(-(p.drowned > 0.8 ? 1.1 : 0.85) * w * dt));
    } else b.ang.multiplyScalar(Math.exp(-0.12 * dt));
    b.integrate(dt);
  }

  /** From a height, the sea is a hard floor too. */
  private slammed(): void {
    const v = this.slap;
    this.slap = 0;
    if (v < 10 || this.slapT > 0 || (this.thrown < 0 && !this.held)) return;
    this.slapT = 0.6;
    const c = this.cls, p = this.pieces[0];
    const at = p.world(A.set(0, this.form.keel(0.5) * 0.8, rng.range(-0.25, 0.25) * c.length), new Vector3());
    this.ctx.fx.shake(Math.min(0.6, 0.012 * v * Math.sqrt(c.length / 17)), at);
    this.ctx.crew.blast(this, p.world(A.set(0, this.form.freeboard, 0), new Vector3()), UP, c.length * 0.6, clamp(v / 16, 0.6, 1.6));
    this.hit({ pos: at, dir: UP.clone(), amount: blowDamage(c.mass, v) * 0.62, impulse: 0, method: this.held ? 'slam' : 'throw', heavy: v > 18 });
  }

  /** Sails and rudder. */
  private sail(dt: number): void {
    const p = this.pieces[0], b = p.body;
    if (this.held || p.wetness < 0.6 || this.up.y < 0.5) return;
    const up = this.masts.filter((m) => m.state === 'up').length / Math.max(1, this.masts.length);
    const drive = 0.38 + 0.62 * up;
    const e = b.mat.elements;
    const vf = b.vel.x * e[8] + b.vel.z * e[10];
    const top = this.cls.speed * this.throttle * drive * this.boost;
    const dv = clamp(top - vf, -this.cls.accel, this.cls.accel * this.boost) * dt;
    b.vel.addScaledVector(A.set(e[8], 0, e[10]).normalize(), dv);
    const want = this.rudder * this.cls.turn * (0.4 + 0.6 * saturate(vf / this.cls.speed)) * (0.55 + 0.45 * drive);
    b.ang.y += (want - b.ang.y) * (1 - Math.exp(-1.7 * dt));
    // Heel out of the turn.
    const heel = -want * vf * 0.028 * b.mass * SHIP_G * 0.16;
    b.addTorque(A.set(e[8], e[9], e[10]).multiplyScalar(-heel));
  }

  /**
   * Stones in the keel. A sound hull rolls, shudders and comes back up; only one that is badly
   * holed, or in your arms, can be laid on its side. Capsizing is a way to finish a ship.
   */
  private ballast(): void {
    const p = this.pieces[0];
    if (this.thrown >= 0 || p.wetness < 0.2) return;
    const sound = saturate((this.hp / this.maxHp - 0.12) / 0.45);
    let k = (0.2 + 1.4 * sound) * (this.held ? 0.35 : 1) * p.wetness;
    if (this.righting > 0) k = 2.2;
    // up x Y, so the torque vanishes when the deck is level.
    F.set(-this.up.z, 0, this.up.x).multiplyScalar(p.body.mass * SHIP_G * k);
    p.body.addTorque(F);
  }

  private pumps(dt: number): void {
    const f = this.pieces[0].flood;
    const under = this.pieces[0].drowned;
    for (let i = 0; i < f.length; i++) {
      if (under > 0.7) f[i] = Math.min(1.1, f[i] + dt * 0.3);
      else f[i] = Math.max(0, f[i] - dt * 0.012 * (1 + this.morale));
    }
  }

  private checkCapsize(dt: number): void {
    const p = this.pieces[0];
    this.capsizeT = this.up.y < 0.12 && p.wetness > 0.4 ? this.capsizeT + dt : 0;
    this.drownT = p.drowned > 0.85 ? this.drownT + dt : Math.max(0, this.drownT - dt);
    if (this.righting > 0) {
      this.righting = Math.max(0, this.righting - dt);
      this.capsizeT = 0;
      this.heave(dt);
    }
    if (this.capsizeT > 1.1) this.overturn();
    else if (this.drownT > (this.cls.length < 20 ? 2.6 : 4)) this.kill('drag');
  }

  /** Rolls her back about the keel, the way she went over, even from flat upside down. */
  private heave(dt: number): void {
    const { body } = this.pieces[0];
    const e = body.mat.elements;
    A.set(e[8], e[9], e[10]);
    const up = e[5];
    if (up > 0.35) this.heaveSide = 0;
    else if (!this.heaveSide) this.heaveSide = -e[1] >= 0 ? 1 : -1;
    const side = this.heaveSide || (-e[1] >= 0 ? 1 : -1);
    const want = side * clamp(Math.acos(clamp(up, -1, 1)) * 1.1, 0, 1.5);
    body.ang.addScaledVector(A, (want - body.ang.dot(A)) * (1 - Math.exp(-2.6 * dt)));
    if (!this.surged && up > 0.3) {
      // Tons of sea pour off the deck as it comes level.
      this.surged = true;
      for (const z of [-0.36, -0.12, 0.12, 0.36]) this.ctx.fx.splash(this.pieces[0].world(B.set(rng.range(-0.4, 0.4) * this.cls.beam, this.form.freeboard, z * this.cls.length), new Vector3()), 1 + this.cls.length * 0.035);
      this.ctx.events.emit('shipCreak', { pos: this.pos.clone(), power: 0.8 });
    }
  }

  /**
   * On her beam ends. A cutter is finished there and then. Anything bigger floods, sheds her crew and
   * fights her way back up, so rolling a great ship takes several goes or a hull already beaten. Unless
   * something still has hold of her and hauls her right over: then there is no way back.
   */
  private overturn(): void {
    const c = this.cls, p = this.pieces[0], { crew, events, fx } = this.ctx;
    const toll = this.maxHp * (c.boss ? 0.09 : c.length > 40 ? (this.held ? 0.4 : 0.24) : 0.5);
    this.capsizeT = 0;
    if (c.length < 20 || this.hp <= toll || (this.held && c.length <= 40)) {
      this.kill('capsize');
      return;
    }
    this.hp -= toll;
    this.sinceHit = 0;
    this.righting = c.boss ? 6 : c.length > 40 ? 5 : 4;
    this.heaveSide = 0;
    this.surged = false;
    this.shudder = 1.6;
    for (let i = 0; i < p.flood.length; i++) p.flood[i] = Math.min(0.5, p.flood[i] + 0.12);
    for (const g of this.guns) if (g.alive && rng.chance(0.22)) this.breakGun(g, UP);
    crew.blast(this, p.world(A.set(0, this.form.freeboard, 0), new Vector3()), UP, c.length * 0.5, 1.1);
    for (const z of [-0.32, 0, 0.32]) fx.splash(p.world(A.set(0, this.form.freeboard, z * c.length), new Vector3()), 1.4 + c.length * 0.045);
    fx.shake(0.4, this.pos);
    events.emit('shipCreak', { pos: this.pos.clone(), power: 1 });
    events.emit('shipKnockdown', { pos: this.pos.clone(), cls: c.id });
  }

  /**
   * How a ship dies. The blow that kills her only breaks her back. Seams part along the waterline, one after
   * another; the sea comes in, more at one end than the other; she settles, the deck goes awash, she lists and
   * trims; then the strain breaks up what is left, and it goes down.
   */
  private founder(dt: number): void {
    const c = this.cls, { fx } = this.ctx;
    let wet = 0;
    for (const p of this.pieces) wet = Math.max(wet, p.wetness);
    // Held up out of the water, or in flight, she hardly fills at all.
    this.sinkT += dt * (wet > 0.3 ? 1 : 0.25);
    const s = this.sinkT / this.sinkFor;
    for (const p of this.pieces) {
      const m = p.flood.length;
      for (let i = 0; i < m; i++) {
        const q = p.pts[i], first = this.lean[0] * Math.sign(q.z) * 0.5 + this.lean[1] * Math.sign(q.x) * 0.28;
        // Broken in two, the torn ends fill first and each half rears up.
        const torn = p.end && Math.abs(q.z) < c.length * 0.25 ? 0.3 : 0;
        const to = 1.02 - 0.34 * clamp(first + torn, -0.25, 1);
        p.flood[i] = Math.max(p.flood[i], 1.16 * smoothstep(-0.06, to, s));
      }
    }
    this.seamT -= dt;
    if (this.seamT <= 0 && s < 0.86 && wet > 0) {
      this.seamT = rng.range(0.2, 0.42);
      this.openSeam(s);
    }
    const stage = s < 0.16 ? 2 : s < 0.36 ? 3 : s < this.breakAt ? 4 : 5;
    if (stage > this.stage) {
      this.stage = stage;
      if (stage < 5) this.ctx.events.emit('shipDying', { pos: this.pos.clone(), stage, size: saturate(c.length / 58) });
    }
    if (!this.broken && s > this.breakAt) this.giveWay();
    // Air on its way out, and the sea on its way in.
    if (vrng.chance(dt * (2 + 9 * s)) && wet > 0.3) {
      const p = vrng.pick(this.pieces), z = p.end ? p.end * vrng.range(0.02, 0.44) : vrng.range(-0.42, 0.42);
      p.world(A.set(vrng.range(-0.42, 0.42) * c.beam, this.form.freeboard * 0.9, z * c.length), A);
      const surf = seaHeight(A.x, A.z);
      if (A.y < surf + 1.4) {
        A.y = surf;
        fx.geyser(A, 0.5 + c.length * 0.018 + s);
      }
    }
  }

  /** Planks spring somewhere near the waterline. */
  private openSeam(s: number): void {
    const c = this.cls, p = rng.pick(this.pieces);
    const t = p.end ? 0.5 + p.end * rng.range(0.04, 0.42) : rng.range(0.1, 0.9);
    const side = rng.sign(), y = rng.range(-0.25, 0.55) * this.form.freeboard;
    const l = A.set(side * this.form.beam(t), y, this.form.z(t));
    this.addHole(l, rng.range(0.8, 1.7) * (c.length > 40 ? 1.35 : 1));
    const at = p.world(l, new Vector3()), out = B.set(side, 0.35, 0).applyQuaternion(p.body.quat).normalize();
    this.shudder = Math.min(1.5, this.shudder + 0.5);
    if (at.y > seaHeight(at.x, at.z) - 0.5) this.ctx.fx.woodBurst(at, out, 0.7 + c.length * 0.012);
    else this.ctx.fx.bubbles(at, 14, 2.2);
    p.body.ang.addScaledVector(p.end || rng.chance(0.5) ? this.right : this.fwd, rng.range(-0.05, 0.05));
    this.ctx.events.emit('shipSeam', { pos: at, power: 0.35 + 0.65 * s, size: saturate(c.length / 58) });
  }

  /** The hull lets go: masts, deck and whatever is still holding the two ends together. */
  private giveWay(): void {
    const c = this.cls, { fx, debris, events } = this.ctx;
    this.broken = true;
    if (this.parts2) this.split();
    for (const m of this.masts) if (m.state === 'up' && rng.chance(0.8)) this.fell(m, B.set(rng.range(-1, 1), 0, rng.range(-1, 1)).normalize().clone());
    const size = saturate(c.length / 58), n = Math.round(1 + c.length / 8);
    for (let i = 0; i < n; i++) {
      const z = rng.range(-0.4, 0.4) * c.length;
      const q = this.pieceAt(z).world(A.set(rng.range(-0.4, 0.4) * c.beam, this.form.freeboard + 0.5, z), new Vector3());
      const u = rng.next();
      const d = debris.toss(u < 0.5 ? 'timber' : u < 0.66 ? 'chunk' : u < 0.84 ? 'barrel' : 'crate', q, B.set(rng.range(-7, 7), rng.range(4, 11), rng.range(-7, 7)), u < 0.66 ? rng.range(0.7, 1.05) : 1);
      if (d && !d.sinks) d.life = 95;
    }
    const at = this.pos.clone();
    fx.woodBurst(at.setY(at.y + this.form.freeboard), UP, 1.6 + size * 2);
    fx.shake(0.2 + size * 0.4, at);
    this.shudder = 1.6;
    events.emit('shipCollapse', { pos: at, size });
  }

  /** The highest corners of every piece, against the sea above them. */
  private under(): boolean {
    const f = this.form;
    for (const p of this.pieces) {
      if (p.wetness < 1) return false;
      for (const t of p.end < 0 ? [0.02, 0.5] : p.end > 0 ? [0.5, 0.97] : [0.02, 0.97]) {
        for (const s of [-1, 1]) for (const y of [f.keel(t), f.deck(t) + f.bulwark]) {
          p.world(A.set(s * f.beam(t) * 0.9, y, f.z(t)), A);
          if (A.y > seaHeight(A.x, A.z)) return false;
        }
      }
    }
    return true;
  }

  private checkRest(): void {
    if (!this.sunk && this.under()) {
      this.sunk = true;
      if (!this.broken) this.giveWay();
      const size = saturate(this.cls.length / 58);
      for (const p of this.pieces) {
        const { x, z } = p.body.pos;
        // Once the sea has closed over her there is no air left to bring her back.
        for (let i = 0; i < p.flood.length; i++) p.flood[i] = Math.max(p.flood[i], 1.12);
        this.ctx.world.foam.stamp(x, z, this.cls.length * (p.end ? 0.36 : 0.55), 0.9);
        this.ctx.fx.bubbleBurst(p.body.pos, 2 + size * 4);
        for (let i = 0; i < 3 + size * 5; i++) this.ctx.fx.geyser(A.set(x + rng.range(-0.25, 0.25) * this.cls.length, seaHeight(x, z), z + rng.range(-0.25, 0.25) * this.cls.length), 1 + size * 2);
      }
      this.ctx.events.emit('shipSunkFully', { pos: this.pos.clone(), size });
    }
    if (this.deadT > 9 && this.pieces.every((p) => p.resting > 1.2 && p.body.vel.lengthSq() < 0.5 && p.body.ang.lengthSq() < 0.02)) this.wreck = true;
    if (this.deadT > 40) this.wreck = true;
  }

  // ---------------------------------------------------------------- geometry queries

  /** The floating piece a ship-space station belongs to. */
  pieceAt(z: number): Piece {
    return this.pieces.length > 1 && z > 0 ? this.pieces[1] : this.pieces[0];
  }
  /** The piece nearest to a world point. */
  pieceNear(w: Vector3): Piece {
    const [a, b] = this.pieces;
    return !b || a.body.pos.distanceToSquared(w) <= b.body.pos.distanceToSquared(w) ? a : b;
  }
  /** Rough distance from a world point to the nearest part of her; for ruling her out. */
  gap(w: Vector3): number {
    let d = 1e9;
    for (const p of this.pieces) d = Math.min(d, p.body.pos.distanceTo(w) - this.cls.length * (p.end ? 0.32 : 0.56));
    return d;
  }

  /** Height of the walkable deck at a ship-space station, including the castle aft. */
  deckAt(z: number): number {
    const t = this.form.t(z);
    let y = this.form.deck(t);
    if (t < this.parts.castleT) y += this.parts.castleH;
    if (this.cls.length > 40 && t < 0.15) y += this.parts.castleH * 0.85;
    return y;
  }

  private halfWidth(t: number, y: number, bot: number, top: number): number {
    const q = clamp((y - bot) / Math.max(top - bot, 0.1), 0, 1);
    return this.form.beam(t) * Math.pow(Math.sin(Math.min(1, q * 1.32) * Math.PI * 0.5), 0.8);
  }

  /** Is a ship-space point inside the hull, grown by `pad`? With `p`, inside that piece of it. */
  contains(l: Vector3, pad: number, p?: Piece): boolean {
    if (Math.abs(l.z) > this.form.half + pad || (p && p.end && l.z * p.end < -pad)) return false;
    const t = this.form.t(l.z);
    const top = this.deckAt(l.z) + this.form.bulwark * 0.7, bot = this.form.keel(t);
    if (l.y > top + pad || l.y < bot - pad) return false;
    return Math.abs(l.x) < this.halfWidth(t, l.y, bot, top) + pad;
  }

  /**
   * Push a sphere out of the hull. Writes the ship-space normal and returns the penetration depth,
   * or 0 when clear.
   */
  penetration(l: Vector3, r: number, normal: Vector3, p?: Piece): number {
    let ez = this.form.half + r - Math.abs(l.z), nz = Math.sign(l.z) || 1;
    if (p && p.end) {
      // The torn end is a face as well.
      const torn = l.z * p.end + r;
      if (torn < ez) {
        ez = torn;
        nz = -p.end;
      }
    }
    if (ez <= 0) return 0;
    const t = this.form.t(l.z);
    const top = this.form.deck(t) + this.form.bulwark, bot = this.form.keel(t);
    const et = top + r - l.y, eb = l.y - (bot - r);
    if (et <= 0 || eb <= 0) return 0;
    const ex = this.halfWidth(t, l.y, bot, top) + r - Math.abs(l.x);
    if (ex <= 0) return 0;
    if (ex <= et && ex <= eb && ex <= ez) normal.set(Math.sign(l.x) || 1, 0, 0);
    else if (eb <= et && eb <= ez) normal.set(0, -1, 0);
    else if (et <= ez) normal.set(0, 1, 0);
    else normal.set(0, 0, nz);
    return Math.min(ex, et, eb, ez);
  }

  /** First point along the world segment a-b inside the hull. */
  sweep(a: Vector3, b: Vector3, pad: number, out: Vector3): boolean {
    for (const p of this.pieces) {
      p.local(a, C);
      p.local(b, D);
      const n = Math.min(8, 1 + Math.ceil(C.distanceTo(D) / 1.3));
      for (let i = 0; i <= n; i++) {
        out.lerpVectors(C, D, i / n);
        if (!this.contains(out, pad, p)) continue;
        p.world(out, out);
        return true;
      }
    }
    return false;
  }

  /** The first standing mast that passes within `r` of a segment. */
  mastTouch(a: Vector3, b: Vector3, r: number): Mast | null {
    for (const m of this.masts) {
      if (m.state !== 'up') continue;
      const p = this.pieceAt(m.parts.z);
      p.world(C.set(0, m.parts.base + 1.5, m.parts.z), C);
      p.world(D.set(0, m.parts.base + m.parts.h * 0.95, m.parts.z), D);
      if (segDistance(a, b, C, D) < r + this.cls.beam * 0.04) return m;
    }
    return null;
  }

  gunMuzzle(g: Gun, out: Vector3): Vector3 {
    return this.pieces[0].world(out.set(g.mount.x + g.side * 1.7, g.mount.y + 0.12, g.mount.z), out);
  }

  // ---------------------------------------------------------------- damage

  hit(b: Blow): number {
    const p = this.pieceNear(b.pos);
    const l = p.local(b.pos, new Vector3());
    const keel = l.y < -this.cls.draft * 0.3;
    let dmg = b.amount;
    if (!keel) dmg *= 1 - this.cls.armor;
    else if (b.method === 'strike') dmg *= 1.1;
    this.sinceHit = 0;
    this.lastMethod = b.method;
    this.shudder = Math.min(1.6, this.shudder + (b.heavy ? 1 : 0.55));
    p.body.addImpulseAt(F.copy(b.dir).multiplyScalar(b.impulse), b.lever ?? b.pos);
    if (!this.alive) {
      // Nothing left to lose but time and timber.
      if (!this.sunk) {
        this.addHole(l, clamp(0.75 + dmg * 0.028, 0.9, 3));
        this.sinkT += Math.min(0.5, dmg * 0.004);
        if (b.heavy && !this.broken && this.sinkT > this.sinkFor * 0.22) this.giveWay();
        this.ctx.events.emit('shipHit', { pos: b.pos.clone(), amount: dmg, heavy: b.heavy });
      }
      return 0;
    }
    this.hp -= dmg;
    this.hullU.uHitFlash.value = 1;
    this.addHole(l, clamp(0.75 + dmg * 0.028, 0.9, 3.4) * (this.cls.length > 40 ? 1.25 : 1));
    // Water comes in where the planks gave way.
    const share = (dmg / this.maxHp) * (keel ? 1.7 : 1.15);
    for (let i = 0; i < p.pts.length; i++) {
      const d = Math.hypot(p.pts[i].x - l.x, p.pts[i].z - l.z);
      p.flood[i] = Math.min(this.held ? 0.9 : 0.5, p.flood[i] + share * Math.exp(-Math.pow(d / (this.cls.length * 0.26), 2)));
    }
    const reach = b.heavy ? 4.4 : 2.7;
    for (const g of this.guns) if (g.alive && g.mount.distanceToSquared(l) < reach * reach) this.breakGun(g, b.dir);
    this.ctx.crew.blast(this, b.pos, b.radial ? null : b.dir, b.radial ?? (b.heavy ? 6.4 : 4.3), b.heavy ? 1.35 : 0.9);
    if (b.amount > 8) this.ctx.powder.jar(this, b.pos, reach);
    this.ctx.events.emit('shipHit', { pos: b.pos.clone(), amount: dmg, heavy: b.heavy });
    if (this.hp <= 0) this.kill(b.method, b.dir);
    return dmg;
  }

  /** Arrive with an earlier beating still showing. */
  limp(hull: number): void {
    const f = this.form;
    this.hp = this.maxHp * hull;
    for (let i = Math.round((1 - hull) * 14); i > 0; i--) {
      const t = rng.range(0.14, 0.86);
      this.addHole(A.set(rng.sign(), lerp(f.keel(t), f.deck(t) + f.bulwark, rng.range(0.45, 0.95)), f.z(t)), rng.range(1, 2.3));
    }
  }

  private addHole(l: Vector3, r: number): void {
    // Snap the wound onto the planking so it is visible from outside.
    const t = this.form.t(l.z);
    const top = this.form.deck(t) + this.form.bulwark, bot = this.form.keel(t);
    const y = clamp(l.y, bot, top);
    const w = this.halfWidth(t, y, bot, top);
    const x = l.y > top - 0.4 ? clamp(l.x, -w, w) : Math.sign(l.x || 1) * w;
    // Repeated blows widen an existing breach.
    for (const h of this.holes) {
      if (h.w > 0 && Math.hypot(h.x - x, h.y - y, h.z - l.z) < h.w * 0.9) {
        h.w = Math.min(h.w + r * 0.3, this.cls.height * 0.55);
        return;
      }
    }
    this.holes[this.holeAt].set(x, y, l.z, r);
    this.holeAt = (this.holeAt + 1) % HOLES;
  }

  breakGun(g: Gun, dir: Vector3): void {
    g.alive = false;
    g.lit = -1;
    const at = this.gunMuzzle(g, new Vector3());
    this.ctx.fx.woodBurst(at, dir, 0.7);
    this.ctx.fx.sparks(at, dir, 6, 14);
    // Some guns go over the side whole, and lie where they fall.
    if (vrng.chance(0.4)) this.ctx.debris.toss('cannon', at, A.copy(dir).multiplyScalar(7).add(B.set(0, 7, 0)), 0.85);
    else this.ctx.debris.toss('barrel', at, A.copy(dir).multiplyScalar(9).add(B.set(0, 9, 0)), 0.35);
    this.ctx.events.emit('cannonBreak', { pos: at });
  }

  /** Returns true when the blow brings the mast down. */
  hitMast(m: Mast, power: number, dir: Vector3, at: Vector3): boolean {
    if (m.state !== 'up') return false;
    m.hp -= power;
    this.shudder = Math.min(1.8, this.shudder + 0.8);
    this.sailU.uTorn.value = Math.min(1, this.sailU.uTorn.value + 0.16);
    this.ctx.fx.woodBurst(at, dir, 0.8);
    this.pieceAt(m.parts.z).body.addImpulseAt(F.copy(dir).multiplyScalar(this.cls.mass * 0.7), at);
    if (m.hp > 0) return false;
    this.fell(m, dir);
    return true;
  }

  /** Torn out by the roots, whole, and handed over. */
  uproot(m: Mast, vel: Vector3): Loose | null {
    if (m.state !== 'up') return null;
    m.state = 'gone';
    m.hp = 0;
    const p = this.pieceAt(m.parts.z), c = this.cls;
    const base = p.world(B.set(0, m.parts.base + 0.6, m.parts.z), new Vector3());
    this.shudder = 1.8;
    this.sailU.uTorn.value = Math.min(1, this.sailU.uTorn.value + 0.2);
    this.ctx.fx.woodBurst(base, UP, 1.8 + c.length * 0.02);
    this.ctx.crew.blast(this, base, UP, 4 + c.beam * 0.4, 1);
    this.ctx.events.emit('mastBreak', { pos: base.clone() });
    m.group.updateWorldMatrix(true, false);
    const d = this.ctx.debris.adoptMast(m.group, m.parts.h, vel);
    // The step of a mast is a hole through every deck she has.
    if (this.alive) this.hit({ pos: base, dir: UP.clone(), amount: this.maxHp * 0.09 + 14, impulse: 0, method: 'crush', heavy: true });
    return d;
  }

  private fell(m: Mast, dir: Vector3): void {
    m.state = 'falling';
    const p = this.pieceAt(m.parts.z);
    // Hinge axis in ship space, perpendicular to the direction of fall.
    A.copy(dir).applyQuaternion(Q.copy(p.body.quat).invert());
    A.y = 0;
    if (A.lengthSq() < 0.05) A.set(rng.sign(), 0, rng.range(-0.4, 0.4));
    A.normalize();
    m.axis.set(A.z, 0, -A.x);
    m.rate = 0.7;
    const base = p.world(B.set(0, m.parts.base + 1, m.parts.z), B);
    this.ctx.fx.woodBurst(base, dir, 1.4);
    this.ctx.events.emit('mastBreak', { pos: base.clone() });
  }

  kill(method: KillMethod, dir?: Vector3): void {
    if (!this.alive) return;
    this.alive = false;
    this.hp = 0;
    this.killedBy = method;
    this.deadT = 0;
    const p = this.pieces[0], c = this.cls;
    const violent = method === 'crush' || method === 'rupture' || method === 'throw' || method === 'slam' || method === 'breach' || method === 'keg' || method === 'missile';
    const at = this.pos.clone();
    // Lopsided flooding decides how she goes down: by the head, by the stern or on her beam ends. She fills
    // fastest where she is already open.
    let z = 0, x = 0;
    for (const h of this.holes) {
      z += h.z * h.w;
      x += h.x * h.w;
    }
    this.lean[0] = Math.abs(z) > c.length * 0.3 ? Math.sign(z) : rng.sign();
    this.lean[1] = Math.abs(x) > c.beam * 0.3 ? Math.sign(x) : rng.sign();
    this.sinkT = 0;
    this.sinkFor = SINK(c.length) * (violent ? 0.94 : 1.04) * rng.range(0.96, 1.06);
    // A back broken by main force goes early; a hull beaten to death holds out until the sea is in her.
    this.parts2 = violent || c.length > 40 || rng.chance(0.6);
    this.breakAt = violent ? rng.range(0.16, 0.3) : rng.range(0.52, 0.64);
    this.broken = false;
    this.seamT = 0.3;
    this.stage = 1;
    this.glowU.uGlowK.value = 0.25;
    this.ctx.powder.doom(this);
    if (method === 'crush') {
      this.broken = true;
      this.split();
    }
    if (method === 'reflect' || method === 'spit' || method === 'keg' || c.length > 40 || rng.chance(0.25)) {
      const mag = p.world(A.set(0, this.form.deck(0.35) * 0.4, this.form.z(0.35)), new Vector3());
      this.ctx.fx.explosion(mag, c.boss ? 4.2 : 1.5 + c.length * 0.035);
      this.ctx.events.emit('explosion', { pos: mag, size: 1.4 + c.length * 0.04, under: false });
    }
    for (const m of this.masts) if (m.state === 'up' && rng.chance(violent ? 0.6 : 0.25)) this.fell(m, B.set(rng.range(-1, 1), 0, rng.range(-1, 1)).normalize().clone());
    const n = Math.round(1 + c.length / 14);
    for (let i = 0; i < n; i++) {
      const q = p.world(A.set(rng.range(-0.4, 0.4) * c.beam, this.form.freeboard + 1, rng.range(-0.35, 0.35) * c.length), new Vector3());
      const kind = c.kegs && rng.chance(0.3) ? 'keg' : rng.chance(0.4) ? 'barrel' : rng.chance(0.5) ? 'crate' : 'timber';
      const d = this.ctx.debris.toss(kind, q, B.set(rng.range(-9, 9), rng.range(7, 15), rng.range(-9, 9)), 1);
      if (d && kind !== 'keg') d.life = 95;
    }
    this.ctx.fx.splinters.burst(at, B.set(0, 1, 0), Math.round(14 + c.length * 0.8), 17, 1.7, 1.2);
    this.ctx.crew.abandon(this);
    this.ctx.events.emit('shipKilled', { pos: at, cls: c.id, method, boss: c.boss });
    this.ctx.events.emit('shipDying', { pos: at.clone(), stage: 1, size: saturate(c.length / 58) });
  }

  /** Snap the keel: bow and stern become separate bodies. */
  split(): void {
    if (this.pieces.length > 1) return;
    const old = this.pieces[0], c = this.cls;
    const bow = old.group.getObjectByName('bow');
    if (!bow) return;
    const half = c.mass * 0.5;
    const make = (sign: -1 | 1): Piece => {
      const com = new Vector3(0, 0, sign * c.length * 0.25);
      const body = new RigidBody(half, RigidBody.boxInertia(half, c.beam, c.height * 1.3, c.length * 0.5));
      body.spin = 70 / (c.length * 0.6 + 6);
      old.world(com, body.pos);
      body.quat.copy(old.body.quat);
      old.body.pointVel(body.pos, body.vel);
      body.ang.copy(old.body.ang);
      body.sync();
      const pts = old.pts.filter((q) => Math.sign(q.z) === sign);
      const piece = new Piece(body, com, pts, sign);
      piece.wetness = old.wetness;
      // The torn ends fill first, so each half rears up as it goes under.
      pts.forEach((q, i) => {
        const was = old.flood[old.pts.indexOf(q)];
        piece.flood[i] = Math.abs(q.z) < c.length * 0.25 ? Math.min(1.16, was + 0.22) : was * 0.6;
      });
      return piece;
    };
    const front = make(1), back = make(-1);
    this.pieces.splice(0, 1, back, front);
    for (const o of [...old.group.children]) {
      const toBow = o === bow || (o.position.z > 0 && o !== old.group.getObjectByName('stern'));
      (toBow ? front : back).group.add(o);
    }
    old.group.parent?.add(back.group, front.group);
    old.group.removeFromParent();
    A.copy(this.fwd).multiplyScalar(3.2);
    front.body.vel.add(A);
    back.body.vel.sub(A);
    A.copy(this.right).multiplyScalar(0.55);
    front.body.ang.add(A);
    back.body.ang.sub(A);
    const mid = old.body.pos.clone();
    this.ctx.fx.woodBurst(mid, B.set(0, 1, 0), 2.6);
    this.ctx.fx.splash(mid, 2.2 + c.length * 0.03);
    this.ctx.events.emit('shipCreak', { pos: mid, power: 1 });
    back.sync();
    front.sync();
    this.axes();
  }

  // ---------------------------------------------------------------- presentation

  present(dt: number): void {
    const { fx, world } = this.ctx;
    for (const p of this.pieces) p.sync();
    const frac = this.hp / this.maxHp;
    this.hullU.uHitFlash.value = Math.max(0, this.hullU.uHitFlash.value - dt * 7);
    this.hullU.uChar.value = damp(this.hullU.uChar.value, smoothstep(0.75, 0.05, frac), 2, dt);
    this.shudder = Math.max(0, this.shudder - dt * 2.4);
    this.sailU.uShake.value = this.shudder;
    this.sailU.uTorn.value = Math.max(this.sailU.uTorn.value, smoothstep(0.85, 0, frac) * 0.7);
    for (const g of this.guns) g.recoil = damp(g.recoil, 0, 3.2, dt);
    for (const m of this.masts) {
      if (m.state !== 'falling') continue;
      m.rate += (0.5 + Math.sin(Math.min(m.angle, 1.5)) * 4.6) * dt;
      m.angle += m.rate * dt;
      m.group.quaternion.setFromAxisAngle(m.axis, m.angle);
      if (m.angle > 1.42) {
        m.state = 'gone';
        m.group.updateWorldMatrix(true, false);
        this.ctx.debris.adoptMast(m.group, m.parts.h, this.vel);
      }
    }
    if (this.wreck) {
      if (this.gone > 0) {
        this.gone += dt;
        for (const p of this.pieces) {
          p.body.pos.y -= dt * 2.2;
          p.body.sync();
        }
      }
      return;
    }
    const speed = Math.hypot(this.vel.x, this.vel.z);
    this.wakeT += dt;
    if (this.pieces[0].wetness > 0.5 && !this.sunk && this.wakeT > 0.06) {
      const L = this.cls.length;
      if (this.alive && speed > 2) {
        const k = clamp(speed / 10, 0, 1.4) * this.wakeT * 5;
        for (const s of [-1, 1]) {
          A.copy(this.pos).addScaledVector(this.fwd, L * 0.34).addScaledVector(this.right, s * this.cls.beam * 0.42);
          world.foam.stamp(A.x, A.z, this.cls.beam * 0.36, k * 0.75);
        }
        A.copy(this.pos).addScaledVector(this.fwd, -L * 0.5);
        world.foam.stamp(A.x, A.z, this.cls.beam * 0.55, k * 0.8);
        if (vrng.chance(0.3 * clamp(speed / 9, 0, 1.3))) {
          A.copy(this.pos).addScaledVector(this.fwd, L * 0.46);
          A.y = seaHeight(A.x, A.z) + 0.2;
          fx.wakeSpray(A, this.vel, 0.4 + this.cls.beam * 0.045);
        }
      }
      if (!this.alive) {
        A.set(this.pos.x + vrng.range(-0.4, 0.4) * L, 0, this.pos.z + vrng.range(-0.4, 0.4) * L);
        world.foam.stamp(A.x, A.z, vrng.range(3, 6), 0.3);
        A.y = seaHeight(A.x, A.z);
        if (vrng.chance(0.5)) fx.wakeSpray(A, B.set(0, 0, 0), 0.8);
      }
      this.wakeT = 0;
    }
    if (!this.alive && this.deadT < 26) {
      this.bubbleT += dt;
      if (this.bubbleT > 0.09) {
        this.bubbleT = 0;
        for (const p of this.pieces) if (p.body.pos.y < seaHeight(p.body.pos.x, p.body.pos.z)) fx.bubbles(p.body.pos, this.deadT < 14 ? 3 : 1, this.cls.length * 0.2);
      }
    }
    // Smoke, then fire, as the hull nears its end.
    if (frac < 0.55 && this.pieces[0].drowned < 0.5 && !this.sunk) {
      this.smokeT += dt * lerpRate(frac) * (this.alive ? 1 : 1.5);
      while (this.smokeT > 1) {
        this.smokeT -= 1;
        const h = vrng.pick(this.holes);
        if (h.w <= 0) continue;
        const at = this.pieces[0].world(A.set(h.x, Math.max(h.y, this.form.freeboard * 0.6), h.z), new Vector3());
        fx.smokePuff(at, 0.6 + h.w * 0.35, 1.5);
        if (frac < 0.3) fx.embers(at, 2, 5);
      }
    }
  }

  dispose(): void {
    for (const p of this.pieces) p.group.removeFromParent();
    // The renderer drops a shader with its last material, and compiling it again would cost a stutter
    // at the start of every wave. The first ship ever launched keeps hers.
    if (!Ship.moored) Ship.moored = this.mats;
    else if (Ship.moored !== this.mats) for (const m of this.mats) m.dispose();
  }
}

const lerpRate = (frac: number): number => 2 + (0.55 - frac) * 22;

function hullMaterial(u: Record<string, { value: unknown }>): MeshStandardMaterial {
  return inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 }), {
    key: 'hull', yields: 0.3,
    uniforms: u,
    vPars: 'varying vec3 vL; varying vec3 vLn;',
    vPos: 'vL = position; vLn = normal;',
    fPars: /* glsl */ `
      varying vec3 vL; varying vec3 vLn;
      uniform vec4 uHoles[${HOLES}]; uniform float uChar, uHitFlash;
      ${NOISE_GLSL}`,
    fColor: /* glsl */ `
      float kHole = 0.0, kRim = 0.0, kTar = 0.0;
      {
        // Planking: horizontal strakes on the sides, fore-and-aft boards on deck.
        float side = step(abs(vLn.y), 0.72);
        float band = side > 0.5 ? vL.y * 1.9 : vL.x * 1.7;
        float along = vL.z * 0.22 + floor(band) * 0.37;
        float seam = smoothstep(0.0, 0.09, abs(fract(band) - 0.5) * -1.0 + 0.5);
        float butt = smoothstep(0.0, 0.02, abs(fract(along) - 0.5) * -1.0 + 0.5);
        float plank = kHash(vec3(floor(band), floor(along), side * 3.0));
        float grain = kNoise(vec3(vL.z * 0.9, band * 7.0, plank * 9.0));
        diffuseColor.rgb *= (0.72 + plank * 0.28 + grain * 0.24) * mix(0.42, 1.0, seam) * mix(0.55, 1.0, butt);
        kTar = mix(0.25, 1.0, seam) * mix(0.4, 1.0, butt) * (0.5 + plank * 0.5 + grain * 0.5);
        // Weed and wet timber near the waterline.
        diffuseColor.rgb *= mix(1.0, 0.55, (1.0 - smoothstep(-0.4, 1.4, vKW.y - vKW.w)) * side);
        for (int i = 0; i < ${HOLES}; i++) {
          vec4 h = uHoles[i];
          if (h.w <= 0.0) continue;
          vec3 d = vL - h.xyz;
          // Broken planks leave long jagged teeth along the strakes.
          float teeth = (kHash(vec3(floor(band * 1.0), float(i), 2.0)) - 0.5) * 1.1 + (kNoise(vL * 2.4 + float(i) * 5.0) - 0.5) * 0.7;
          float r = length(d * vec3(0.5, 1.05, 0.82)) / h.w + teeth * 0.42;
          kHole = max(kHole, (1.0 - smoothstep(0.9, 1.0, r)));
          kRim = max(kRim, (1.0 - smoothstep(1.0, 1.55, r)));
        }
        vec3 raw = vec3(0.62, 0.40, 0.20) * (0.55 + grain * 0.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, raw, kRim * 0.75 * (1.0 - kHole));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012, 0.008, 0.007), kHole);
        float soot = smoothstep(0.42, 0.8, kNoise(vL * 0.42) * 0.7 + kNoise(vL * 1.3) * 0.4);
        diffuseColor.rgb *= 1.0 - uChar * soot * 0.72;
      }`,
    fRough: 'roughnessFactor = mix(roughnessFactor, 0.38, (1.0 - smoothstep(-0.2, 1.2, vKW.y - vKW.w)));',
    fEmissive: /* glsl */ `
      // Sky and sea light bounced onto the shaded side.
      totalEmissiveRadiance += diffuseColor.rgb * mix(uFogColor, uSkyTop, 0.4) * 0.3;
      // Black timber is still tarred, and takes a dull shine from the sky wherever it turns away.
      float tarRim = 1.0 - abs(dot(normal, normalize(vViewPosition)));
      totalEmissiveRadiance += mix(uFogColor, uSkyTop, 0.5) * (0.014 + 0.16 * tarRim * tarRim * tarRim) * kTar * (1.0 - kHole) * smoothstep(-1.5, 0.5, vKW.y - vKW.w);
      totalEmissiveRadiance += diffuseColor.rgb * vec3(2.0, 1.7, 1.4) * uHitFlash * kRim * (1.0 - kHole);
      totalEmissiveRadiance += vec3(1.0, 0.28, 0.05) * uChar * kHole * (0.35 + 0.3 * sin(uTime * 9.0 + vL.z)) * step(0.0, vKW.y - vKW.w);`,
  });
}

function sailMaterial(u: Record<string, { value: unknown }>): MeshStandardMaterial {
  return inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: DoubleSide }), {
    key: 'sail', yields: 0.22,
    uniforms: u,
    vPars: 'attribute vec4 aSail; varying vec4 vS; varying vec3 vL; uniform float uShake, uSeed;',
    vPos: /* glsl */ `
      vL = position;
      vS = aSail;
      {
        float w = sin(uTime * 2.3 + uSeed + position.y * 0.5) * 0.12 + sin(uTime * 5.1 + position.x * 0.9 + uSeed) * 0.05;
        transformed.z += w * (1.0 + uShake * 5.0) + sin(uTime * 34.0 + position.x * 1.7 + position.y) * uShake * 0.28;
      }`,
    fPars: `varying vec3 vL; varying vec4 vS; uniform float uTorn, uSeed, uBurn; uniform sampler2D uSign; uniform vec3 uPaint; ${NOISE_GLSL}`,
    fColor: /* glsl */ `
      vec3 lit = vec3(0.0);
      {
        // The foot hangs in rags and the leeches are eaten away.
        float rag = kNoise(vec3(vL.x * 1.3 + vL.z, uSeed, 3.0)) * 0.62 + kNoise(vec3((vL.x + vL.z) * 5.2, uSeed, 7.0)) * 0.38;
        float hem = vS.y - (rag * rag * 0.34 - 0.02) * (1.0 + uTorn * 0.8);
        float leech = min(vS.x, 1.0 - vS.x) - kNoise(vec3(vL.y * 1.7, uSeed, vS.x > 0.5 ? 11.0 : 19.0)) * 0.055;
        if (hem < 0.0 || leech < 0.0) discard;
        float n = kNoise(vL * vec3(0.55, 0.42, 0.3) + uSeed) * 0.65 + kNoise(vL * 1.7 + uSeed) * 0.35;
        float cut = 0.8 - uTorn * 0.38;
        if (n > cut) discard;
        diffuseColor.rgb *= mix(0.45, 1.0, smoothstep(0.0, 0.05, cut - n));
        // Cloth panels and reef lines.
        diffuseColor.rgb *= 0.93 + 0.07 * smoothstep(0.02, 0.06, abs(fract(vL.x * 0.62) - 0.5));
        diffuseColor.rgb *= 0.82 + 0.34 * kNoise(vL * 0.8);
        diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 0.07, min(hem, leech * 1.6)));
        if (vS.z > 0.0) {
          vec2 q = (vS.xy - vec2(0.5, 0.53)) / vS.zw + 0.5;
          vec2 sign = texture2D(uSign, clamp(q, 0.0, 1.0)).rg;
          // Painted on by hand, long ago.
          float worn = smoothstep(0.30, 0.52, kNoise(vL * 1.5 + 4.0) * 0.55 + kNoise(vL * 6.0) * 0.45 + 0.12);
          vec3 paint = mix(uPaint, vec3(0.55, 0.02, 0.02), step(sign.r, sign.g));
          float on = max(sign.r, sign.g) * worn;
          diffuseColor.rgb = mix(diffuseColor.rgb, paint * 0.8, on);
          lit = paint * on * uBurn * (0.8 + 0.2 * sin(uTime * 5.0 + vL.y));
        }
      }`,
    // Sun through canvas.
    fEmissive: /* glsl */ `
      {
        vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
        float back = max(-dot(wn, uSunDir), 0.0);
        totalEmissiveRadiance += diffuseColor.rgb * uSunColor * (back * 0.42 + 0.05) * smoothstep(-2.0, 1.0, vKW.y - vKW.w);
        // Black cloth would be a hole in the sky without the light that glances off it.
        float edge = 1.0 - abs(dot(normal, normalize(vViewPosition)));
        totalEmissiveRadiance += mix(uFogColor, uSkyTop, 0.5) * (0.05 + 0.11 * edge * edge) * (0.45 + 1.1 * kNoise(vL * 0.8)) + lit;
      }`,
  });
}

const flagMats = new Map<Texture, MeshStandardMaterial>();
function flagMaterial(map: Texture): MeshStandardMaterial {
  let m = flagMats.get(map);
  if (!m) {
    m = inMedium(new MeshStandardMaterial({ map, alphaTest: 0.5, roughness: 0.9, side: DoubleSide }), {
      key: 'flag', yields: 0.22,
      vPos: /* glsl */ `
        {
          float d = -transformed.z;
          float ph = uTime * 7.0 + instanceSeed(modelMatrix) ;
          transformed.x += sin(d * 7.5 - ph) * 0.11 * d;
          transformed.y += sin(d * 4.0 - ph * 0.7) * 0.05 * d - d * d * 0.06;
        }`,
      vPars: 'float instanceSeed(mat4 m) { return m[3].x * 0.13 + m[3].z * 0.17; }',
      fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.12;',
    });
    flagMats.set(map, m);
  }
  return m;
}
