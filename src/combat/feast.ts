/**
 * What a dead Mosasaurus is worth. Four arms haul the carcass in; two pin it, two dig, pull, and pull again until the
 * ribs give. The heart comes out still beating, is held up for a moment, and goes down the throat. An octopus has
 * three hearts. This is how it gets one back.
 */
import { CatmullRomCurve3, IcosahedronGeometry, Mesh, MeshStandardMaterial, TubeGeometry, Vector3, BufferAttribute, type BufferGeometry } from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Ctx } from '../core/context';
import { damp, easeInOut, saturate, smoothstep, UP, vrng } from '../core/math';
import { bodyRadius, GAP } from '../enemies/mosaModel';
import type { Mosa, Pin } from '../enemies/mosasaur';
import { outwardOf, poseCoil, poseCurve, rootOf } from '../player/poses';
import type { Tentacle } from '../player/tentacle';
import { inMedium } from '../render/medium';

/** Seconds from the first touch: suckers on, three pulls, heart out, off to the beak, swallowed, done. */
const GRASP = 0.3;
const PULLS = [0.62, 0.88, 1.12];
const TORN = 1.36;
const LIFT = 1.9;
const EATEN = 2.55;
const DONE = 2.95;
/** How far away a carcass can be and still be hauled in. */
export const FEAST_REACH = 27;

const A = new Vector3();
const B = new Vector3();
const C = new Vector3();
const G = new Vector3();
const L = new Vector3();
const O = new Vector3();
const pts = Array.from({ length: 4 }, () => new Vector3());

/** Two quick knocks and a rest, `t` in beats: 0 slack, 1 clenched. */
export const lubdub = (t: number): number => {
  const u = t - Math.floor(t);
  return Math.exp(-((u - 0.1) ** 2) / 0.0022) + 0.7 * Math.exp(-((u - 0.32) ** 2) / 0.0035);
};

export class Feast {
  /** A carcass with its heart still in it, close enough to be opened. */
  offer: Mosa | null = null;
  /** The one being opened. */
  beast: Mosa | null = null;
  t = 0;
  /** Phase of the heartbeat, in beats. */
  pulse = 0;
  readonly heart: Mesh<BufferGeometry, MeshStandardMaterial>;
  /** Where the heart is, once it is out. */
  readonly at = new Vector3();
  private readonly vel = new Vector3();
  private readonly lay = new Vector3();
  private readonly arms: Tentacle[] = [];
  private readonly from = Array.from({ length: 4 }, () => new Vector3());
  private readonly tips = Array.from({ length: 4 }, () => new Vector3());
  private pins: Pin[] = [];
  private tugs = 0;
  private stage: 'haul' | 'torn' | 'eaten' = 'haul';

  constructor(private readonly ctx: Ctx) {
    this.heart = new Mesh(heartGeometry(), inMedium(new MeshStandardMaterial({ vertexColors: true, roughness: 0.3, emissive: 0xff3414, emissiveIntensity: 0.5 }), { key: 'heart' }));
    this.heart.visible = false;
    this.heart.castShadow = true;
    ctx.world.scene.add(this.heart);
  }

  get active(): boolean {
    return !!this.beast;
  }
  /** Something is happening that nothing on screen should stand in front of. */
  get staged(): boolean {
    return !!this.beast && this.stage !== 'eaten';
  }
  /** The heart is out and on its way: from here nothing stops it. */
  get torn(): boolean {
    return !!this.beast && this.stage !== 'haul';
  }

  reset(): void {
    this.finish();
    this.offer = null;
  }

  private finish(): void {
    const m = this.beast;
    if (m) for (const p of this.pins) {
      const i = m.pins.indexOf(p);
      if (i >= 0) m.pins.splice(i, 1);
    }
    this.pins = [];
    for (const a of this.arms) if (a.task === 'feed') a.setTask('retract');
    this.arms.length = 0;
    this.beast = null;
    this.heart.visible = false;
  }

  /** Once per frame: what is there to eat? */
  scan(): void {
    const { mosas, kraken, vitals, rupture, maw, grab } = this.ctx;
    this.offer = null;
    if (this.beast || vitals.dead || rupture.charging || rupture.bursting || maw.busy) return;
    kraken.center(A);
    let bd = FEAST_REACH;
    for (const m of mosas.list) {
      if (!m.heart || m.gone) continue;
      if (grab.has(m)) {
        this.offer = m;
        return;
      }
      if (grab.all.length) continue;
      const d = m.chest(B).distanceTo(A);
      if (d > bd) continue;
      bd = d;
      this.offer = m;
    }
  }

  /** E. Returns true if there was something to tear open. */
  press(): boolean {
    if (this.beast) return true;
    const m = this.offer, { ctx } = this;
    if (!m) return false;
    ctx.grab.release(false);
    ctx.strike.cancel();
    ctx.sweep.reset();
    ctx.guard.drop();
    this.offer = null;
    this.beast = m;
    this.stage = 'haul';
    this.t = this.tugs = 0;
    const { kraken } = ctx, f = kraken.body;
    // The front pair digs; the pair behind it pins the neck and the loins.
    this.arms.push(kraken.arms[0], kraken.arms[7], kraken.arms[1], kraken.arms[6]);
    this.arms.forEach((a, i) => {
      a.setTask('feed');
      a.tip(this.from[i]);
    });
    this.lay.subVectors(m.node(2, A), m.node(7, B));
    this.lay.y *= 0.3;
    this.lay.normalize();
    // Each brace takes the end that lies on its own side.
    const swap = this.lay.dot(outwardOf(this.arms[2], f, O)) < 0;
    this.pins = [swap ? 8 : 2, swap ? 2 : 8].map((node) => ({ node, goal: m.node(node, new Vector3()), drift: new Vector3(), max: 0, load: 0 }));
    m.pins.push(...this.pins);
    ctx.events.emit('grabReach', { pos: m.chest(new Vector3()) });
    return true;
  }

  /** Pulled away before the ribs gave. The heart stays where it is. */
  cancel(): void {
    if (this.beast && this.stage === 'haul') this.finish();
  }

  step(dt: number): void {
    const { ctx } = this, m = this.beast;
    // Every heart in the water keeps its own slow time; the one in hand is in a hurry.
    this.pulse += dt * (m ? 1.5 + 0.9 * saturate(this.t / TORN) : 1.05);
    if (!m) return;
    if (ctx.vitals.dead || m.gone || this.arms.some((a) => a.task !== 'feed')) {
      if (this.stage === 'haul' || ctx.vitals.dead) {
        this.finish();
        return;
      }
    }
    this.t += dt;
    const { kraken, rig, fx } = ctx, f = kraken.body, { t } = this;
    f.iframes = Math.max(f.iframes, 0.1);
    m.t = Math.min(m.t, 18);
    this.haul(dt, m);
    const chest = m.chest(C);
    if (this.stage === 'haul') {
      this.at.copy(chest);
      if (this.tugs < PULLS.length && t > PULLS[this.tugs]) this.tug(m, chest);
      if (t >= TORN) this.tear(m, chest);
      return;
    }
    if (this.stage === 'torn') {
      const mouth = ctx.maw.mouth(A), r = this.size;
      // Up into the light for a beat, then round and under to the beak.
      const u = easeInOut(saturate((t - LIFT) / (EATEN - LIFT)));
      B.copy(chest).addScaledVector(rig.dir, -2 - 2.4 * m.scale).addScaledVector(rig.lensUp, 2 + 0.3 * Math.sin(t * 9));
      G.lerpVectors(B, mouth, u).addScaledVector(f.fwd, Math.sin(u * Math.PI) * 3.4);
      this.vel.lerp(L.subVectors(G, this.at).multiplyScalar(11), 1 - Math.exp(-24 * dt));
      this.at.addScaledVector(this.vel, dt);
      if (t > LIFT - 0.1) ctx.maw.bite = 1;
      if (vrng.chance(dt * 15)) fx.blood(L.copy(this.at).addScaledVector(rig.dir, r), 0.3);
      if (vrng.chance(dt * 40)) fx.embers(this.at, 1, 2);
      if (t >= EATEN) this.swallow(mouth);
      return;
    }
    if (t > DONE) this.finish();
  }

  /** Bring the carcass in and hold it across the gaze, close enough to work on. */
  private haul(dt: number, m: Mosa): void {
    const { kraken, rig } = this.ctx, s = m.scale;
    const near = smoothstep(0.1, 0.8, this.t);
    const side = Math.sign(this.lay.dot(rig.right)) || 1;
    A.copy(rig.right).multiplyScalar(side);
    this.lay.lerp(A, 1 - Math.exp(-3 * dt)).normalize();
    // Up in the middle of the picture, where the mantle cannot hide it.
    kraken.center(G).addScaledVector(rig.dir, 9.5 + 2.3 * s).addScaledVector(rig.lensUp, rig.lensGap * 0.56);
    if (this.stage === 'eaten') return;
    // Between pulls it gives a little; on each pull it is wrenched apart and toward you.
    const since = this.tugs ? this.t - PULLS[this.tugs - 1] : 9;
    const yank = this.stage === 'haul' ? Math.exp(-since * 7) : 0;
    for (const p of this.pins) {
      const k = (4 - p.node) * GAP * s;
      B.copy(G).addScaledVector(this.lay, k * (1 + yank * 0.16)).addScaledVector(rig.dir, -yank * 2.4);
      if (this.t < GRASP) continue;
      p.goal.lerp(B, 1 - Math.exp(-(4 + 9 * near) * dt));
      p.drift.copy(kraken.body.vel);
      p.max = 1500 * saturate((this.t - GRASP) * 3) * (this.stage === 'torn' ? 0.5 : 1);
    }
  }

  private tug(m: Mosa, chest: Vector3): void {
    const { fx, events, rig, hitstop } = this.ctx, n = ++this.tugs;
    m.hitFlash = 0.8;
    fx.blood(chest, 1 + n * 0.5);
    fx.bubbleBurst(chest, 0.7 + n * 0.2);
    fx.shake(0.12 + n * 0.05);
    rig.punch(rig.dir, -0.35 - n * 0.12);
    hitstop(0.02);
    this.arms[0].flash = this.arms[1].flash = 0.8;
    events.emit('heartTug', { pos: chest.clone(), n });
  }

  private tear(m: Mosa, chest: Vector3): void {
    const { ctx } = this, { fx, events, rig } = ctx;
    this.stage = 'torn';
    m.heart = false;
    m.hitFlash = 1;
    this.at.copy(chest);
    this.vel.copy(rig.dir).multiplyScalar(-14).addScaledVector(UP, 9);
    // Behind the heart, not in front of it.
    B.copy(chest).addScaledVector(rig.dir, 2.2 * m.scale);
    fx.blood(B, 3.4);
    fx.bubbleBurst(B, 1.4);
    fx.embers(chest, 26, 9);
    fx.shell(chest, 9, 0.4, 0xff7a4a);
    fx.shake(0.4);
    rig.punch(rig.dir, -1);
    ctx.hitstop(0.08);
    ctx.slowmo(0.38, 0.55);
    // What is left of it falls away from the arm that did this.
    for (let i = 0; i < 16; i++) {
      const j = i * 3, w = Math.exp(-((i - 4) ** 2) / 14);
      m.v[j] += rig.dir.x * 15 * w;
      m.v[j + 1] += (rig.dir.y * 15 - 6) * w;
      m.v[j + 2] += rig.dir.z * 15 * w;
    }
    events.emit('heartTorn', { pos: chest.clone() });
  }

  private swallow(mouth: Vector3): void {
    const { ctx } = this, { vitals, stats, fx, events, kraken, rig, maw } = ctx;
    this.stage = 'eaten';
    this.heart.visible = false;
    const restored = vitals.hearts < stats.hearts;
    if (restored) vitals.hearts++;
    vitals.heal(vitals.max * (restored ? 0.4 : 1));
    vitals.gain(100);
    maw.relish();
    kraken.body.squash = -0.65;
    kraken.mend = 1;
    for (const a of kraken.arms) a.flash = Math.max(a.flash, 1);
    const at = mouth.clone();
    fx.blood(at, 1.6);
    fx.bubbles(at, 26, 2.2);
    fx.embers(at, 22, 8);
    fx.shell(kraken.center(new Vector3()), 15, 0.6, 0xff6a3c);
    fx.shake(0.22);
    rig.fovKick -= 4;
    ctx.hitstop(0.05);
    ctx.slowmo(0.5, 0.3);
    events.emit('heartEaten', { pos: kraken.center(new Vector3()), restored });
  }

  // ---------------------------------------------------------------- arms

  pose(): void {
    const m = this.beast;
    if (!m) return;
    const { body: f } = this.ctx.kraken, { t } = this;
    const u = easeInOut(t / GRASP);
    this.arms.forEach((a, i) => {
      if (a.task !== 'feed') return;
      a.mode = t < GRASP ? 'reaching' : i < 2 ? 'feeding' : 'holding';
      const tip = this.tips[i];
      if (i > 1) {
        const p = this.pins[i - 2];
        if (!p || this.stage === 'eaten') {
          a.setTask('retract');
          return;
        }
        m.node(p.node, B);
        if (t < GRASP) this.reach(a, i, B, u);
        else {
          m.node(p.node + 1, L).sub(B).normalize();
          poseCoil(a, f, B, L, bodyRadius(p.node) * m.scale + 0.4, i % 2 ? 1 : -1, tip);
          a.track = 1;
          a.pinned = tip;
        }
        return;
      }
      // Two diggers: into the chest from either side, and out again with what was in there.
      const lead = i === 0;
      rootOf(a, f, pts[0]);
      outwardOf(a, f, O);
      if (this.stage === 'haul') {
        m.chest(B);
        if (t < GRASP) {
          this.reach(a, i, B, u);
          return;
        }
        const since = this.tugs ? t - PULLS[this.tugs - 1] : 9;
        const open = Math.min(1, this.tugs / 3) * 1.1 + Math.exp(-since * 7) * 0.9;
        tip.copy(B).addScaledVector(this.lay, (lead ? 1 : -1) * Math.sign(this.lay.dot(O) || 1) * open).addScaledVector(this.ctx.rig.dir, -0.5 * m.scale);
        pts[1].copy(pts[0]).addScaledVector(O, 5.2).addScaledVector(UP, 1.5);
        pts[2].copy(tip).addScaledVector(O, 2.6 + open).addScaledVector(this.ctx.rig.dir, -3.2).addScaledVector(UP, 1.6);
        pts[3].copy(tip);
        poseCurve(a, pts, 900, 900);
        a.track = 1;
        a.pinned = tip;
        return;
      }
      if (!lead || this.stage === 'eaten') {
        a.setTask('retract');
        return;
      }
      // The arm that has it curls round the heart from below and follows it all the way in.
      const r = this.size;
      tip.copy(this.at).addScaledVector(O, -r * 0.7).addScaledVector(UP, r * 0.55);
      pts[1].copy(pts[0]).addScaledVector(O, 6);
      pts[2].copy(this.at).addScaledVector(O, r + 1.8).addScaledVector(UP, -r * 0.9);
      pts[3].copy(tip);
      poseCurve(a, pts, 900, 900);
      a.track = 1;
      a.pinned = tip;
    });
  }

  private reach(a: Tentacle, i: number, to: Vector3, u: number): void {
    rootOf(a, this.ctx.kraken.body, pts[0]);
    outwardOf(a, this.ctx.kraken.body, O);
    pts[3].lerpVectors(this.from[i], to, u);
    pts[1].copy(pts[0]).addScaledVector(O, 4.6);
    pts[2].lerpVectors(pts[1], pts[3], 0.6).addScaledVector(O, 1.6);
    pts[2].y += 1.2;
    poseCurve(a, pts, 1100, 1100);
    a.track = 1;
  }

  /** Radius of the heart in hand. */
  private get size(): number {
    return 0.82 * (this.beast?.scale ?? 1.55);
  }

  // ---------------------------------------------------------------- drawing

  present(dt: number): void {
    const { ctx, heart } = this, { fx, mosas, rig } = ctx;
    const beat = lubdub(this.pulse);
    // Through the ribs of every carcass that still has one, so that it can be found in dark water.
    for (const m of mosas.list) {
      if (!m.heart || m.gone) continue;
      m.chest(A);
      if (A.distanceTo(rig.camera.position) < 130) fx.heartGlow(A, m.scale * (1.5 + beat * 0.7), 0.35 + beat * 0.65);
    }
    heart.visible = this.stage === 'torn' && !!this.beast;
    if (!heart.visible) return;
    const into = saturate((this.t - EATEN + 0.16) / 0.16), r = this.size * (1 - 0.55 * into);
    heart.position.copy(this.at);
    heart.scale.set(r * (1 - beat * 0.13), r * (1 - beat * 0.05), r * (1 - beat * 0.13));
    heart.rotation.y += dt * 1.1;
    heart.rotation.z = 0.35 + Math.sin(this.t * 3) * 0.14;
    heart.material.emissiveIntensity = damp(heart.material.emissiveIntensity, 0.35 + beat * 1.5, 30, dt);
    fx.heartGlow(this.at, r * (3 + beat), 0.13 + beat * 0.2);
  }
}

/** Muscle, fat and the stumps of the great vessels. One metre across. */
function heartGeometry(): BufferGeometry {
  const muscle = mergeVertices(stripped(new IcosahedronGeometry(1, 9)));
  const p = muscle.getAttribute('position');
  const v = new Vector3();
  const tint = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const y = v.y, top = smoothstep(-0.2, 0.9, y);
    // Broad shoulders, a blunt point hanging to one side, and the groove between the chambers.
    const w = 0.62 + 0.46 * smoothstep(-1, 0.35, y) - 0.16 * smoothstep(0.55, 1, y);
    const groove = Math.exp(-((v.x * 0.9 + v.y * 0.35 - 0.05) ** 2) / 0.012) * (v.z > 0 ? 1 : 0.5) * (1 - top * 0.4);
    const lobe = 0.12 * Math.exp(-((v.x - 0.5) ** 2 + (y - 0.45) ** 2) / 0.12) + 0.14 * Math.exp(-((v.x + 0.52) ** 2 + (y - 0.4) ** 2) / 0.14);
    const k = w * (1 - groove * 0.09) + lobe;
    const vein = Math.max(0, Math.sin(v.x * 9 + Math.sin(y * 7) * 1.6 + v.z * 3) - 0.86) * 6 * (1 - top);
    p.setXYZ(i, v.x * k + (y < 0 ? y * y * 0.2 : 0), y * 1.12, v.z * k * 0.86 + vein * 0.02);
    const fat = smoothstep(0.5, 0.95, top + groove * 0.7) * 0.75;
    tint[i * 3] = 0.5 + fat * 0.3 - vein * 0.12;
    tint[i * 3 + 1] = 0.035 + fat * 0.36;
    tint[i * 3 + 2] = 0.045 + fat * 0.16 + vein * 0.06;
  }
  muscle.setAttribute('color', new BufferAttribute(tint, 3));
  const pipe = (way: [number, number, number][], r: number, c: [number, number, number]): BufferGeometry => {
    const g = stripped(new TubeGeometry(new CatmullRomCurve3(way.map((q) => new Vector3(...q))), 14, r, 9, false));
    const n = g.getAttribute('position').count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set(c, i * 3);
    g.setAttribute('color', new BufferAttribute(a, 3));
    return g;
  };
  const g = mergeGeometries([
    muscle,
    pipe([[0.05, 0.75, 0], [0.12, 1.25, 0.02], [-0.14, 1.52, -0.05], [-0.44, 1.32, -0.16], [-0.5, 1.02, -0.24]], 0.2, [0.62, 0.12, 0.1]),
    pipe([[-0.18, 0.7, 0.24], [-0.24, 1.12, 0.3], [-0.52, 1.3, 0.24]], 0.17, [0.24, 0.1, 0.3]),
    pipe([[0.5, 0.6, -0.1], [0.56, 1.1, -0.12], [0.52, 1.42, -0.1]], 0.15, [0.2, 0.09, 0.28]),
    pipe([[0.12, 1.4, 0], [0.2, 1.72, 0.04]], 0.085, [0.62, 0.12, 0.1]),
    pipe([[-0.08, 1.48, -0.03], [-0.08, 1.8, 0]], 0.08, [0.62, 0.12, 0.1]),
  ])!;
  g.computeVertexNormals();
  return g;
}

/** Only what every part has in common, so that they can be merged and welded. */
function stripped(g: BufferGeometry): BufferGeometry {
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  if (!g.index) {
    const n = g.getAttribute('position').count;
    g.setIndex(Array.from({ length: n }, (_, i) => i));
  }
  return g;
}
