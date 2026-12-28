/**
 * A sailing ship: a buoyant rigid body carrying everything that can be torn off it. Damage has a
 * place. Blows punch holes, flood the nearest compartments so the hull lists, smash the guns they
 * land on and throw the crew standing there. Dead ships really sink, in one piece or two.
 */
import {
  DoubleSide, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion,
  Vector3, Vector4, type Texture,
} from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { UP, clamp, damp, lerp, rng, saturate, smoothstep, vrng } from '../core/math';
import { inMedium, NOISE_GLSL } from '../render/medium';
import { makeFlagTexture } from '../render/textures';
import { seaHeight } from '../world/waves';
import type { Keg } from './powder';
import { deckPlan, type DeckPlan } from './deckPlan';
import { RigidBody } from './rigidBody';
import type { ShipClass } from './shipClasses';
import { flagGeometry, shipParts, type HullForm, type MastParts, type ShipParts } from './shipGeometry';

export const SHIP_G = 11;
const HOLES = 8;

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
let flagGeo: ReturnType<typeof flagGeometry> | null = null;

/** One floating chunk of hull. A whole ship is one piece; a snapped ship is two. */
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
  sunk = false;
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
  /** Seconds since thrown, or -1. */
  thrown = -1;
  /** Speed at which a thrown ship was released, for impact scaling. */
  throwSpeed = 0;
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
  private readonly sailU = { uTorn: { value: 0 }, uShake: { value: 0 }, uSeed: { value: Math.random() * 50 } };
  private readonly glowU = { uGlowK: { value: 1 } };
  private readonly mats: (MeshStandardMaterial | MeshBasicMaterial | LineBasicMaterial)[] = [];

  private static moored: Ship['mats'] | null = null;

  constructor(readonly cls: ShipClass, private readonly ctx: Ctx, hull = 1) {
    this.parts = shipParts(cls);
    this.form = this.parts.form;
    this.plan = deckPlan(cls, this.parts);
    this.maxHp = this.hp = cls.hp * hull;
    this.hands = cls.crew;
    this.reserve = cls.below;
    const { mass: m, beam, height, length } = cls;
    const body = new RigidBody(m, RigidBody.boxInertia(m, beam * 1.05, height * 1.5, length * 0.92));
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
  /** Still solid enough to be worth hitting. */
  get solid(): boolean {
    return this.alive || this.deadT < 2.6;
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
    const sail = sailMaterial(this.sailU);
    const rope = inMedium(new LineBasicMaterial({ color: 0x2a2018 }), { key: 'rope', yields: 0.3, lit: false });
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

  step(dt: number): void {
    if (this.wreck) return;
    this.sinceHit += dt;
    if (!this.alive) {
      this.deadT += dt;
      this.takeOnWater(dt);
    } else {
      this.sail(dt);
      this.pumps(dt);
      this.ballast();
    }
    for (const p of this.pieces) this.float(p, dt);
    this.axes();
    if (this.thrown >= 0) {
      this.thrown += dt;
      if (this.thrown > 0.5 && this.pieces[0].wetness > 0.7) this.thrown = -1;
    }
    if (this.alive) this.checkCapsize(dt);
    else this.checkRest();
  }

  /** Buoyancy at each float point, drag, and contact with the sea floor. */
  private float(p: Piece, dt: number): void {
    const { cls } = this;
    const b = p.body;
    const n = p.pts.length;
    b.addForce(F.set(0, -SHIP_G * b.mass, 0));
    const per = (b.mass * SHIP_G) / n;
    const upY = b.mat.elements[5];
    // Upside down, the freeboard is what displaces water.
    const ext = cls.draft * (0.5 + 0.5 * upY) + (cls.height - cls.draft) * (0.5 - 0.5 * upY);
    const cap = cls.height / cls.draft;
    let wet = 0, drowned = 0, splash = 0, borne = 0;
    for (let i = 0; i < n; i++) {
      p.world(p.pts[i], A);
      const s = seaHeight(A.x, A.z) - A.y + ext;
      const r = clamp(s / cls.draft, 0, cap);
      b.pointVel(A, B);
      if (r > 0) {
        wet++;
        const deep = s > cls.height ? 1 : 0;
        drowned += deep;
        const f = p.flood[i];
        const lift = r * Math.max(0.05, 1 - 0.8 * f);
        borne += lift;
        const k = deep ? 0.12 : 0.34 * Math.min(1, r);
        b.addForceAt(F.set(0, per * lift - per * k * B.y, 0), A);
        if (p.wet[i] === 0 && B.y < -5.5) splash = Math.max(splash, -B.y);
      }
      p.wet[i] = r > 0 ? 1 : 0;
      if (!this.alive) {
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
      this.ctx.fx.splash(at, clamp(splash * 0.12 * Math.sqrt(cls.length / 17), 0.8, 5));
      this.ctx.events.emit('waterCross', { pos: at, speed: splash, up: false });
    }
    // Keels resist sideways motion far more than forward motion.
    const w = p.wetness;
    if (w > 0) {
      const e = b.mat.elements;
      const vf = b.vel.x * e[8] + b.vel.y * e[9] + b.vel.z * e[10];
      const vs = b.vel.x * e[0] + b.vel.y * e[1] + b.vel.z * e[2];
      const kf = this.alive ? 0.22 : 0.7, ks = this.held ? 0.7 : 1.5;
      b.vel.addScaledVector(A.set(e[8], e[9], e[10]), -vf * (1 - Math.exp(-kf * w * dt)));
      b.vel.addScaledVector(A.set(e[0], e[1], e[2]), -vs * (1 - Math.exp(-ks * w * dt)));
      b.ang.multiplyScalar(Math.exp(-(p.drowned > 0.8 ? 1.1 : 0.85) * w * dt));
    } else b.ang.multiplyScalar(Math.exp(-0.25 * dt));
    b.integrate(dt);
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
   * fights her way back up, so rolling a great ship takes several goes or a hull already beaten.
   */
  private overturn(): void {
    const c = this.cls, p = this.pieces[0], { crew, events, fx } = this.ctx;
    const toll = this.maxHp * (c.boss ? 0.09 : c.length > 40 ? 0.24 : 0.5);
    this.capsizeT = 0;
    if (c.length < 20 || this.hp <= toll) {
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

  private takeOnWater(dt: number): void {
    const rate = this.cls.boss ? 0.13 : this.cls.length > 40 ? 0.2 : 0.3;
    for (const p of this.pieces) {
      for (let i = 0; i < p.flood.length; i++) {
        // Flooded compartments drag their neighbours down with them.
        p.flood[i] = Math.min(1.16, p.flood[i] + dt * rate * (0.35 + 1.5 * p.flood[i]));
      }
    }
  }

  private checkRest(): void {
    const d = seaHeight(this.pos.x, this.pos.z) - this.pos.y;
    if (!this.sunk && d > this.cls.height + 5) {
      this.sunk = true;
      this.ctx.events.emit('shipSunkFully', { pos: this.pos });
      this.ctx.world.foam.stamp(this.pos.x, this.pos.z, this.cls.length * 0.55, 0.8);
      this.ctx.fx.bubbleBurst(this.pos, 3);
    }
    if (this.deadT > 9 && this.pieces.every((p) => p.resting > 1.2 && p.body.vel.lengthSq() < 0.5 && p.body.ang.lengthSq() < 0.02)) this.wreck = true;
    if (this.deadT > 40) this.wreck = true;
  }

  // ---------------------------------------------------------------- geometry queries

  /** The floating piece a ship-space station belongs to. */
  pieceAt(z: number): Piece {
    return this.pieces.length > 1 && z > 0 ? this.pieces[1] : this.pieces[0];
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

  /** Is a ship-space point inside the hull, grown by `pad`? */
  contains(l: Vector3, pad: number): boolean {
    if (Math.abs(l.z) > this.form.half + pad) return false;
    const t = this.form.t(l.z);
    const top = this.deckAt(l.z) + this.form.bulwark * 0.7, bot = this.form.keel(t);
    if (l.y > top + pad || l.y < bot - pad) return false;
    return Math.abs(l.x) < this.halfWidth(t, l.y, bot, top) + pad;
  }

  /**
   * Push a sphere out of the hull. Writes the ship-space normal and returns the penetration depth,
   * or 0 when clear.
   */
  penetration(l: Vector3, r: number, normal: Vector3): number {
    const ez = this.form.half + r - Math.abs(l.z);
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
    else normal.set(0, 0, Math.sign(l.z) || 1);
    return Math.min(ex, et, eb, ez);
  }

  /** First point along the world segment a-b inside the hull. */
  sweep(a: Vector3, b: Vector3, pad: number, out: Vector3): boolean {
    const p = this.pieces[0];
    p.local(a, C);
    p.local(b, D);
    const n = Math.min(8, 1 + Math.ceil(C.distanceTo(D) / 1.3));
    for (let i = 0; i <= n; i++) {
      out.lerpVectors(C, D, i / n);
      if (this.contains(out, pad)) {
        p.world(out, out);
        return true;
      }
    }
    return false;
  }

  gunMuzzle(g: Gun, out: Vector3): Vector3 {
    return this.pieces[0].world(out.set(g.mount.x + g.side * 1.7, g.mount.y + 0.12, g.mount.z), out);
  }

  // ---------------------------------------------------------------- damage

  hit(b: Blow): number {
    const p = this.pieces[0];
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
      if (b.heavy && this.pieces.length === 1 && this.deadT < 2.6) this.split();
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
    this.ctx.crew.blast(this, b.pos, b.radial ? null : b.dir, b.radial ?? (b.heavy ? 5.6 : 3.7), b.heavy ? 1.35 : 0.9);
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
    this.ctx.debris.toss('barrel', at, A.copy(dir).multiplyScalar(9).add(B.set(0, 9, 0)), 0.35);
    this.ctx.events.emit('cannonBreak', { pos: at });
  }

  /** Returns true when the blow brings the mast down. */
  hitMast(m: Mast, power: number, dir: Vector3, at: Vector3): boolean {
    if (m.state !== 'up') return false;
    m.hp -= power;
    this.shudder = Math.min(1.8, this.shudder + 0.8);
    this.sailU.uTorn.value = Math.min(1, this.sailU.uTorn.value + 0.16);
    this.ctx.fx.woodBurst(at, dir, 0.8);
    this.body.addImpulseAt(F.copy(dir).multiplyScalar(this.cls.mass * 0.7), at);
    if (m.hp > 0) return false;
    this.fell(m, dir);
    return true;
  }

  private fell(m: Mast, dir: Vector3): void {
    m.state = 'falling';
    // Hinge axis in ship space, perpendicular to the direction of fall.
    A.copy(dir).applyQuaternion(Q.copy(this.body.quat).invert());
    A.y = 0;
    if (A.lengthSq() < 0.05) A.set(rng.sign(), 0, rng.range(-0.4, 0.4));
    A.normalize();
    m.axis.set(A.z, 0, -A.x);
    m.rate = 0.7;
    const base = this.pieces[0].world(B.set(0, m.parts.base + 1, m.parts.z), B);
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
    const violent = method === 'crush' || method === 'rupture' || method === 'throw' || method === 'breach' || method === 'keg';
    const at = this.pos.clone();
    // Lopsided flooding decides how she goes down: by the head, by the stern or on her beam ends.
    const end = rng.sign(), side = rng.sign();
    for (let i = 0; i < p.pts.length; i++) {
      const q = p.pts[i];
      p.flood[i] = Math.max(p.flood[i], 0.3) + 0.24 * (Math.sign(q.z) === end ? 1 : 0) + 0.12 * (Math.sign(q.x) === side ? 1 : 0);
    }
    this.glowU.uGlowK.value = 0.25;
    this.ctx.powder.doom(this);
    if (violent || (dir && c.length < 30 && rng.chance(0.55)) || c.boss) this.split();
    if (method === 'reflect' || method === 'spit' || method === 'keg' || c.length > 40 || rng.chance(0.25)) {
      const mag = p.world(A.set(0, this.form.deck(0.35) * 0.4, this.form.z(0.35)), new Vector3());
      this.ctx.fx.explosion(mag, c.boss ? 4.2 : 1.5 + c.length * 0.035);
      this.ctx.events.emit('explosion', { pos: mag, size: 1.4 + c.length * 0.04, under: false });
    }
    for (const m of this.masts) if (m.state === 'up' && rng.chance(violent ? 0.75 : 0.4)) this.fell(m, B.set(rng.range(-1, 1), 0, rng.range(-1, 1)).normalize().clone());
    const n = Math.round(1 + c.length / 11);
    for (let i = 0; i < n; i++) {
      const q = p.world(A.set(rng.range(-0.4, 0.4) * c.beam, this.form.freeboard + 1, rng.range(-0.35, 0.35) * c.length), new Vector3());
      const kind = c.kegs && rng.chance(0.3) ? 'keg' : rng.chance(0.55) ? 'barrel' : 'crate';
      this.ctx.debris.toss(kind, q, B.set(rng.range(-9, 9), rng.range(7, 15), rng.range(-9, 9)), 1);
    }
    this.ctx.fx.splinters.burst(at, B.set(0, 1, 0), Math.round(14 + c.length * 0.8), 17, 1.7, 1.2);
    this.ctx.crew.abandon(this);
    this.ctx.events.emit('shipKilled', { pos: at, cls: c.id, method, boss: c.boss });
  }

  /** Snap the keel: bow and stern become separate bodies. */
  split(): void {
    if (this.pieces.length > 1) return;
    const old = this.pieces[0], c = this.cls;
    const bow = old.group.getObjectByName('bow');
    if (!bow) return;
    const half = c.mass * 0.5;
    const make = (sign: number): Piece => {
      const com = new Vector3(0, 0, sign * c.length * 0.25);
      const body = new RigidBody(half, RigidBody.boxInertia(half, c.beam, c.height * 1.3, c.length * 0.5));
      old.world(com, body.pos);
      body.quat.copy(old.body.quat);
      old.body.pointVel(body.pos, body.vel);
      body.ang.copy(old.body.ang);
      body.sync();
      const pts = old.pts.filter((q) => Math.sign(q.z) === sign);
      const piece = new Piece(body, com, pts);
      // The torn ends fill first, so each half rears up as it goes under.
      pts.forEach((q, i) => (piece.flood[i] = Math.abs(q.z) < c.length * 0.25 ? 0.95 : 0.12));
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
    if (!this.alive && this.pos.y < seaHeight(this.pos.x, this.pos.z)) {
      this.bubbleT += dt;
      if (this.bubbleT > 0.09) {
        this.bubbleT = 0;
        for (const p of this.pieces) fx.bubbles(p.body.pos, 3, this.cls.length * 0.2);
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
      float kHole = 0.0, kRim = 0.0;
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
        // Weed and wet timber near the waterline.
        diffuseColor.rgb *= mix(1.0, 0.55, smoothstep(1.4, -0.4, vKW.y - vKW.w) * side);
        for (int i = 0; i < ${HOLES}; i++) {
          vec4 h = uHoles[i];
          if (h.w <= 0.0) continue;
          vec3 d = vL - h.xyz;
          // Broken planks leave long jagged teeth along the strakes.
          float teeth = (kHash(vec3(floor(band * 1.0), float(i), 2.0)) - 0.5) * 1.1 + (kNoise(vL * 2.4 + float(i) * 5.0) - 0.5) * 0.7;
          float r = length(d * vec3(0.5, 1.05, 0.82)) / h.w + teeth * 0.42;
          kHole = max(kHole, smoothstep(1.0, 0.9, r));
          kRim = max(kRim, smoothstep(1.55, 1.0, r));
        }
        vec3 raw = vec3(0.62, 0.40, 0.20) * (0.55 + grain * 0.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, raw, kRim * 0.75 * (1.0 - kHole));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012, 0.008, 0.007), kHole);
        float soot = smoothstep(0.42, 0.8, kNoise(vL * 0.42) * 0.7 + kNoise(vL * 1.3) * 0.4);
        diffuseColor.rgb *= 1.0 - uChar * soot * 0.72;
      }`,
    fRough: 'roughnessFactor = mix(roughnessFactor, 0.38, smoothstep(1.2, -0.2, vKW.y - vKW.w));',
    fEmissive: /* glsl */ `
      // Sky and sea light bounced onto the shaded side.
      totalEmissiveRadiance += diffuseColor.rgb * mix(uFogColor, uSkyTop, 0.4) * 0.16;
      totalEmissiveRadiance += diffuseColor.rgb * vec3(2.0, 1.7, 1.4) * uHitFlash * kRim * (1.0 - kHole);
      totalEmissiveRadiance += vec3(1.0, 0.28, 0.05) * uChar * kHole * (0.35 + 0.3 * sin(uTime * 9.0 + vL.z)) * step(0.0, vKW.y - vKW.w);`,
  });
}

function sailMaterial(u: Record<string, { value: unknown }>): MeshStandardMaterial {
  return inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: DoubleSide }), {
    key: 'sail', yields: 0.22,
    uniforms: u,
    vPars: 'varying vec3 vL; uniform float uShake, uSeed;',
    vPos: /* glsl */ `
      vL = position;
      {
        float w = sin(uTime * 2.3 + uSeed + position.y * 0.5) * 0.12 + sin(uTime * 5.1 + position.x * 0.9 + uSeed) * 0.05;
        transformed.z += w * (1.0 + uShake * 5.0) + sin(uTime * 34.0 + position.x * 1.7 + position.y) * uShake * 0.28;
      }`,
    fPars: `varying vec3 vL; uniform float uTorn, uSeed; ${NOISE_GLSL}`,
    fColor: /* glsl */ `
      {
        float n = kNoise(vL * vec3(0.55, 0.42, 0.3) + uSeed) * 0.65 + kNoise(vL * 1.7 + uSeed) * 0.35;
        float cut = 0.86 - uTorn * 0.42;
        if (n > cut) discard;
        diffuseColor.rgb *= mix(0.45, 1.0, smoothstep(0.0, 0.05, cut - n));
        // Cloth panels and reef lines.
        diffuseColor.rgb *= 0.93 + 0.07 * smoothstep(0.02, 0.06, abs(fract(vL.x * 0.62) - 0.5));
        diffuseColor.rgb *= 0.9 + 0.16 * kNoise(vL * 0.8);
      }`,
    // Sun through canvas.
    fEmissive: /* glsl */ `
      {
        vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
        float back = max(-dot(wn, uSunDir), 0.0);
        totalEmissiveRadiance += diffuseColor.rgb * uSunColor * (back * 0.42 + 0.05) * smoothstep(-2.0, 1.0, vKW.y - vKW.w);
      }`,
  });
}

const flagMats = new Map<Texture, MeshStandardMaterial>();
function flagMaterial(map: Texture): MeshStandardMaterial {
  let m = flagMats.get(map);
  if (!m) {
    m = inMedium(new MeshStandardMaterial({ map, roughness: 0.9, side: DoubleSide }), {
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
