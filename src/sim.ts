/**
 * The simulation: owns every gameplay system, advances them in a fixed order, and draws them.
 * It knows nothing about menus, waves or score, so the same object runs under the title screen,
 * in play, and headless under the play-test bot.
 */
import { Vector3 } from 'three';
import { CameraRig, NEUTRAL_PITCH } from './camera/cameraRig';
import { Contact } from './combat/contact';
import { Feast } from './combat/feast';
import { Focus } from './combat/focus';
import { Grab } from './combat/grab';
import { Guard } from './combat/guard';
import { Maw } from './combat/maw';
import { Rupture } from './combat/rupture';
import { Strike } from './combat/strike';
import { Sweep } from './combat/sweep';
import { Vitals } from './combat/vitals';
import type { Ctx, Tuning } from './core/context';
import { EventBus } from './core/events';
import type { Input } from './core/input';
import { clamp, damp, saturate, vrng } from './core/math';
import type { Settings } from './core/settings';
import { Awareness } from './enemies/awareness';
import { Crew } from './enemies/crew';
import { Debris } from './enemies/debris';
import { Fleet } from './enemies/fleet';
import { Harpoons } from './enemies/harpoons';
import { MosaPack } from './enemies/mosasaur';
import { Powder } from './enemies/powder';
import { Shots } from './enemies/shots';
import { Effects } from './fx/effects';
import { Trails } from './fx/trails';
import { Instinct } from './player/instinct';
import { Kraken } from './player/kraken';
import type { Pipeline } from './render/pipeline';
import { derive, type Levels, type Stats } from './systems/upgrades';
import { MAW } from './world/terrain';
import { sea, seaHeight } from './world/waves';
import { World } from './world/world';

const MAX_STEP = 1 / 90;
const A = new Vector3();
const B = new Vector3();

export class Sim implements Ctx {
  readonly events = new EventBus();
  readonly world: World;
  readonly fx: Effects;
  readonly trails: Trails;
  readonly rig: CameraRig;
  readonly kraken: Kraken;
  readonly vitals: Vitals;
  readonly awareness: Awareness;
  readonly fleet: Fleet;
  readonly crew: Crew;
  readonly debris: Debris;
  readonly powder: Powder;
  readonly shots: Shots;
  readonly harpoons: Harpoons;
  readonly mosas: MosaPack;
  readonly strike: Strike;
  readonly grab: Grab;
  readonly guard: Guard;
  readonly rupture: Rupture;
  readonly maw: Maw;
  readonly focus: Focus;
  private readonly contact: Contact;
  /** The arm that stays out for as long as the button is down. */
  readonly sweep: Sweep;
  /** Hearts, and what is done with them. */
  readonly feast: Feast;
  /** What the animal does when nobody tells it to. */
  readonly instinct: Instinct;
  stats: Stats = derive({});
  readonly tuning: Tuning = { damage: 1, spread: 1, reload: 1, volleys: 2, hull: 1, hunt: 1, resist: 1, sight: 9, pots: true, grim: false, powder: 1 };

  /** False while a menu or cutscene owns the Kraken. */
  controlled = true;
  /** Steers the Kraken while nobody is playing. */
  pilot: { wish: Vector3; yaw: number } | null = null;
  /** Seconds of simulated play. */
  clock = 0;
  private freeze = 0;
  private slowT = 0;
  private slowDur = 1;
  private slowK = 1;
  private readonly wish = new Vector3();
  private sinceAct = 9;
  private stance = 0;
  private real = 0;
  private wet = 0;
  private wasUnder = true;
  private readonly subject;

  constructor(readonly pipe: Pipeline, detail = 1) {
    this.world = new World(pipe.profile);
    this.fx = new Effects(this.world, detail);
    this.trails = new Trails(this.world.scene);
    this.rig = new CameraRig(this.world.terrain, this.world.props.solids);
    this.kraken = new Kraken(this.world, this.events);
    this.world.scene.add(this.kraken.model.root);
    this.vitals = new Vitals(this);
    this.awareness = new Awareness(this);
    this.crew = new Crew(this);
    this.debris = new Debris(this);
    this.powder = new Powder(this);
    this.harpoons = new Harpoons(this);
    this.shots = new Shots(this);
    this.fleet = new Fleet(this);
    this.mosas = new MosaPack(this);
    this.grab = new Grab(this);
    this.strike = new Strike(this);
    this.guard = new Guard(this);
    this.rupture = new Rupture(this);
    this.maw = new Maw(this);
    this.focus = new Focus(this);
    this.contact = new Contact(this);
    this.sweep = new Sweep(this, this.contact);
    this.feast = new Feast(this);
    this.instinct = new Instinct(this);
    this.fx.shake = (a, p) => this.rig.shake(a, p);
    const b = this.kraken.body;
    this.subject = { pos: b.pos, vel: b.vel, depth: 16, sprinting: false };
    this.wire();
  }

  // ---------------------------------------------------------------- time

  // Bound, so systems may destructure them from the context.
  readonly hitstop = (seconds: number): void => {
    this.freeze = Math.min(0.16, Math.max(this.freeze, seconds));
  };
  readonly slowmo = (factor: number, seconds: number): void => {
    if (this.slowT > seconds) return;
    this.slowK = factor;
    this.slowT = this.slowDur = seconds;
  };

  // ---------------------------------------------------------------- life cycle

  /** Empty the sea and place the Kraken in the Maw. */
  reset(levels: Levels, depth = 20): void {
    this.clear();
    this.powder.reset();
    this.stats = derive(levels);
    this.kraken.limp = false;
    this.kraken.hurt = this.kraken.charge = 0;
    this.place(MAW.x, -depth, MAW.z, Math.PI * 0.12);
    this.vitals.reset(this.stats.hearts, this.stats.maxHp, 45);
    this.guard.reset();
    this.freeze = this.slowT = 0;
    this.clock = 0;
  }

  /** Remove every enemy and effect but leave the Kraken where it is. */
  clear(): void {
    this.focus.clear();
    this.grab.reset();
    this.strike.cancel();
    this.sweep.reset();
    this.feast.reset();
    this.rupture.reset();
    this.maw.reset();
    this.fleet.clear();
    this.crew.clear();
    this.debris.clear();
    this.powder.clear();
    this.shots.clear();
    this.harpoons.clear();
    this.mosas.clear();
    this.fx.clear();
  }

  place(x: number, y: number, z: number, yaw: number): void {
    const b = this.kraken.body;
    b.spawn(x, y, z, yaw);
    this.instinct.reset();
    this.kraken.snap();
    this.awareness.reset(b.pos);
    this.subject.depth = b.depth;
    this.rig.reset(this.subject, yaw);
  }

  setLevels(l: Levels): void {
    this.stats = derive(l);
  }

  private wire(): void {
    const { events, fx } = this;
    events.on('waterCross', (e) => fx.splash(e.pos, clamp(Math.abs(e.speed) / 6, 0.5, 5)));
    events.on('dodge', (e) => {
      fx.bubbleBurst(e.pos, 1.5);
      if (this.stats.ink && !this.vitals.dead) {
        fx.ink(e.pos, A.copy(e.dir).negate());
        this.awareness.vanish();
        this.harpoons.struggle(0.2);
      }
    });
    // Each pull of the arms drives a column of water out behind it.
    events.on('stroke', (e) => {
      const n = 2 + Math.round(e.power * 9);
      fx.bubbles(A.copy(e.pos).addScaledVector(e.dir, -5), n, 2.2, B.copy(e.dir).multiplyScalar(-14 - 16 * e.power));
      if (this.kraken.body.depth < 5) fx.wakeSpray(A.setY(seaHeight(A.x, A.z)), this.kraken.body.vel, 0.4 + e.power);
    });
    events.on('bodyImpact', (e) => {
      const k = clamp((e.speed - 5) / 24, 0.1, 1.2);
      if (e.stone) fx.rubble(e.pos, e.dir, 0.6 + k * 1.6);
      else {
        fx.silt(e.pos, 1 + k * 4);
        for (let i = 0; i < 3 + k * 6; i++) {
          const a = vrng.range(0, Math.PI * 2), r = vrng.range(3, 8);
          B.set(e.pos.x + Math.cos(a) * r, 0, e.pos.z + Math.sin(a) * r);
          fx.silt(B.setY(this.world.terrain.height(B.x, B.z) + 0.4), 0.5 + k);
        }
        this.debris.rattle(e.pos, 9 + k * 8, 0.35 * k);
      }
      fx.bubbles(e.pos, Math.round(6 + k * 16), 3);
      this.rig.shake(0.14 + k * 0.42);
      this.rig.punch(e.dir, -(0.3 + k * 1.1));
    });
    events.on('shipKilled', () => {
      if (this.stats.frenzy) this.strike.frenzy = 8;
    });
    events.on('mosaKilled', () => {
      if (this.stats.frenzy) this.strike.frenzy = 8;
    });
  }

  // ---------------------------------------------------------------- frame

  frame(dtReal: number, input: Input | null, settings: Settings, draw = true): void {
    const dt = Math.min(dtReal, 1 / 15);
    this.real += dt;
    const { rig, world, kraken, pipe } = this;
    if (input) {
      input.beginFrame();
      if (this.controlled) rig.look(input, settings, dt);
    }
    let scale = 1;
    if (this.freeze > 0) {
      this.freeze -= dt;
      scale = 0.03;
    } else if (this.slowT > 0) {
      this.slowT -= dt;
      const u = saturate(this.slowT / this.slowDur);
      scale = this.slowK + (1 - this.slowK) * Math.pow(1 - u, 2);
    }
    this.grab.scan(dt);
    if (input && this.controlled) this.verbs(input);
    this.focus.update();
    this.maw.scan();
    this.feast.scan();
    const sdt = dt * scale;
    const n = Math.max(1, Math.ceil(sdt / MAX_STEP));
    for (let i = 0; i < n; i++) {
      this.step(sdt / n, input);
      input?.consumeEdges();
    }
    const b = kraken.body;
    world.updateWeather(dt, (near) => this.events.emit('thunder', { near }));
    this.subject.depth = b.depth;
    this.subject.sprinting = b.sprinting || b.dodgeT > 0;
    rig.update(dt, this.subject, settings);
    this.present(sdt, dt);
    world.sync(rig.camera, rig.shot ? rig.shot.look : b.pos, !!rig.shot, pipe);
    this.look(dt);
    if (draw) {
      world.foam.update(pipe.renderer, sdt);
      this.redraw();
    }
  }

  /** Draw the current instant again without advancing anything (paused, resized). */
  redraw(): void {
    this.pipe.render(this.world.scene, this.rig.camera, this.real);
  }

  /** One-shot actions, read once per frame. */
  private verbs(input: Input): void {
    const { strike, grab, rupture, harpoons, vitals, feast } = this;
    if (vitals.dead) return;
    if (feast.active) {
      // Both hands full, so to speak. Dodging out of it is handled with the rest of the movement.
      this.sinceAct = 0;
      if (rupture.charging) rupture.let();
      return;
    }
    if (input.pressed('strike')) {
      this.sinceAct = 0;
      if (!grab.throwHeld()) strike.press();
    }
    if (input.pressed('grab')) {
      this.sinceAct = 0;
      grab.press();
    }
    if (input.pressed('interact')) {
      this.sinceAct = 0;
      if (!feast.press() && !grab.interact()) harpoons.struggle(0.15);
    }
    if (input.pressed('focus')) this.focus.toggle();
    if (input.pressed('maw')) this.maw.press();
    if (input.pressed('rupture')) rupture.press();
    if (input.released('rupture') || (rupture.charging && !input.isHeld('rupture') && !input.pressed('rupture'))) rupture.let();
  }

  private step(dt: number, input: Input | null): void {
    const { kraken, rig, guard, grab, strike, rupture, maw, harpoons, vitals, stats } = this;
    const b = kraken.body;
    sea.time += dt;
    this.clock += dt;
    this.sinceAct += dt;
    const live = !!input && this.controlled && !vitals.dead;
    const { wish } = this;
    wish.set(0, 0, 0);
    let sprint = false, dodge = false, block = false;
    if (live) {
      const ix = (input.isHeld('right') ? 1 : 0) - (input.isHeld('left') ? 1 : 0);
      const iz = (input.isHeld('forward') ? 1 : 0) - (input.isHeld('back') ? 1 : 0);
      const iy = (input.isHeld('up') ? 1 : 0) - (input.isHeld('down') ? 1 : 0);
      // Swimming follows the gaze, with a dead zone so a level cruise stays level.
      const p = rig.pitch - NEUTRAL_PITCH;
      const e = clamp(Math.sign(p) * Math.max(0, Math.abs(p) - 0.22) * 1.35, -1.3, 1.3);
      wish.copy(rig.flat).multiplyScalar(iz * Math.cos(e)).addScaledVector(rig.right, ix);
      wish.y += iz * Math.sin(e) + iy;
      if (wish.lengthSq() > 1) wish.normalize();
      sprint = input.isHeld('sprint');
      dodge = input.pressed('dodge');
      block = input.isHeld('block') && !this.feast.active;
      if (dodge) this.feast.cancel();
    }
    if (!live && this.pilot && !vitals.dead) wish.copy(this.pilot.wish);
    if (dodge) harpoons.struggle(0.34);
    const loaded = grab.slow;
    const slow = loaded * (this.feast.active ? 0.45 : 1) * harpoons.slow * (guard.up ? 0.58 : 1) * (rupture.charging ? 0.42 : 1) * (maw.state === 'open' ? 0.62 : 1) * (vitals.dead ? 0.1 : 1);
    if (guard.up || rupture.charging || maw.state === 'open' || loaded < 0.75) sprint = false;
    const acting = this.sinceAct < 1.1 || this.feast.active || strike.active || this.sweep.active || grab.busy || guard.up || rupture.charging || maw.busy;
    const face = !live && this.pilot ? this.pilot.yaw : acting || wish.lengthSq() > 0.05 ? rig.yaw : b.yaw;
    // Past 1 the underside, and the mouth in it, turns square to the crosshair.
    this.stance = damp(this.stance, vitals.dead || rupture.charging || rupture.bursting ? 0 : maw.busy || this.feast.torn ? 1.6 : acting ? 1 : 0, maw.busy ? 22 : acting ? 7 : 2, dt);
    kraken.stepBody(dt, { wish, sprint, dodge, faceYaw: face, slow, turnRate: maw.busy ? 24 : acting ? 11 : 5.5, aim: rig.dir, stance: this.stance, lensUp: rig.lensUp, lensGap: this.pilot ? 99 : rig.lensGap }, stats);
    if (vitals.dead) b.vel.y -= 3.2 * dt;
    if (b.slam > 0) this.breach(b.slam);
    this.stir();
    this.awareness.step(dt);

    maw.step(dt);
    guard.step(dt, block);
    grab.step(dt);
    strike.step(dt);
    this.sweep.step(dt, live && input.isHeld('strike') && !this.feast.active);
    this.feast.step(dt);
    rupture.step(dt);
    guard.pose();
    grab.pose();
    strike.pose();
    this.sweep.pose();
    this.feast.pose();
    rupture.pose();
    this.contact.gather();
    this.instinct.step(dt, !acting, guard.up || rupture.charging || rupture.bursting || maw.busy || this.feast.active, this.pilot ? rig.camera.position : null);
    kraken.stepArms(dt, this.floor, this.contact.touch, this.instinct.pose);
    strike.collide(dt);
    this.sweep.collide(dt);

    this.fleet.step(dt);
    this.crew.step(dt);
    this.powder.step(dt);
    this.debris.step(dt);
    this.shots.step(dt);
    this.harpoons.step(dt);
    this.mosas.step(dt);
    vitals.step(dt);
  }

  private readonly floor = (x: number, z: number): number => this.world.terrain.height(x, z);

  /** Everything big enough to move the water moves it. */
  private stir(): void {
    const { world, mosas } = this, b = this.kraken.body;
    world.still();
    world.stir(b.pos, b.vel, b.airborne ? 0 : 3.2);
    for (const m of mosas.list) world.stir(m.pos, m.nodeVel(1, A), 1.3 * m.scale);
  }

  /** Falling back into the sea from a breach: the oldest weapon there is. */
  private breach(power: number): void {
    const { kraken, stats, fx, fleet, mosas, crew, events, rig } = this;
    const at = kraken.body.pos.clone();
    at.y = seaHeight(at.x, at.z);
    const big = stats.breach > 1;
    const radius = (15 + 6 * power) * (big ? 1.5 : 1);
    events.emit('breachSlam', { pos: at, power });
    fx.splash(at, 5 * power + 1);
    fx.shell(at, radius, 0.5, 0xbfeff5);
    fx.shake(0.55 * power);
    this.hitstop(0.05);
    rig.fovKick += 6 * power;
    fleet.blast(at, radius, 62 * power * stats.breach * stats.strike, 'breach', true, 1.5);
    mosas.blast(at, radius, 55 * power * stats.breach, 'breach');
    for (const p of crew.all) {
      if (p.state !== 'swim' || p.pos.distanceTo(at) > radius) continue;
      crew.eject(p, B.subVectors(p.pos, at).setY(0).normalize().multiplyScalar(14).setY(13));
    }
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      this.world.foam.stamp(at.x + Math.cos(a) * radius * 0.6, at.z + Math.sin(a) * radius * 0.6, 5, 0.6);
    }
    this.awareness.reveal(3);
  }

  // ---------------------------------------------------------------- drawing

  private present(sdt: number, dt: number): void {
    const { world, rig, kraken, pipe, awareness } = this;
    const b = kraken.body, w = world.weather.now;
    world.updateFx(dt, rig.camera);
    world.ambience.update(sdt, b.pos, b.speed, world.camUnder, w.rain, w.rays, pipe.renderer.getPixelRatio());
    this.churn(sdt);
    this.fx.update(sdt);
    this.trails.update(sdt);
    kraken.camo = this.pilot ? 0 : saturate(1 - awareness.level * 1.4) * (b.speed < 12 && !this.strike.active ? 0.8 : 0.4);
    kraken.cloak = this.pilot ? 0 : awareness.cloak;
    kraken.rage = this.strike.frenzy > 0 ? 1 : saturate(1 - this.strike.sinceHit / 2.5) * 0.7;
    kraken.present(Math.max(sdt, 1e-4), this.instinct, awareness.cover);
    this.fleet.present(sdt);
    this.crew.present();
    this.debris.present();
    this.powder.present();
    this.shots.present();
    this.harpoons.present();
    this.mosas.present(sdt);
    this.feast.present(sdt);
  }

  /** What fast swimming does to the sea round the body: torn water off the arms, and the sea bed lifting as it skims by. */
  private churn(dt: number): void {
    const { kraken, fx, world } = this;
    const b = kraken.body;
    if (b.speed < 9 || b.airborne || dt <= 0) return;
    const fast = saturate((b.speed - 9) / 24);
    if (vrng.chance(dt * (4 + 26 * fast))) {
      const t = kraken.arms[vrng.int(0, 7)];
      t.node(vrng.int(9, 21), A);
      fx.bubbles(A, 1 + Math.round(fast * 2), 0.5, B.copy(b.vel).multiplyScalar(0.18));
    }
    // Pressure ahead of the body reaches the bottom before it does.
    A.copy(b.pos).addScaledVector(b.vel, 0.12);
    const floor = world.terrain.height(A.x, A.z), gap = b.pos.y - floor;
    if (gap < 13 && vrng.chance(dt * (10 + 34 * fast) * (1 - gap / 13) * 1.6)) {
      A.x += vrng.range(-4, 4);
      A.z += vrng.range(-4, 4);
      A.y = world.terrain.height(A.x, A.z) + 0.3;
      fx.silt(A, 0.25 + 0.75 * fast);
    }
  }

  /** Screen-space mood driven by the body: pain, speed, cold, power. */
  private look(dt: number): void {
    const { pipe, world, kraken, vitals, rupture } = this;
    const p = pipe.post, b = kraken.body;
    p.under = world.camUnder ? 1 : 0;
    if (this.wasUnder && !world.camUnder) this.wet = 1;
    this.wasUnder = world.camUnder;
    this.wet = Math.max(0, this.wet - dt * 0.7);
    p.wet = this.wet;
    p.damage = damp(p.damage, kraken.hurt, 14, dt);
    const low = vitals.dead ? (this.controlled ? 1 : 0.2) : saturate(1 - vitals.hp / (vitals.max * 0.34));
    p.low = damp(p.low, low, 3, dt);
    const rush = saturate((b.speed - 24) / 26);
    p.radial = damp(p.radial, Math.max(rush * 0.5, rupture.flare * 0.55, rupture.charging ? rupture.level * 0.35 : 0), 9, dt);
    p.chroma = damp(p.chroma, Math.max(kraken.hurt * 0.7, rupture.flare * 0.45, rupture.charging ? rupture.level * 0.4 : 0), 9, dt);
    // One beat of light, then the water must be readable again: the player needs to see what they broke.
    p.flash = damp(p.flash, 0, 16, dt);
    if (rupture.flare > 0.9) {
      p.flash = Math.max(p.flash, 0.1);
      p.flashColor.setRGB(0.2, 0.75, 0.7);
    }
    p.vignette = damp(p.vignette, 0.35 + (rupture.charging ? rupture.level * 0.4 : 0), 5, dt);
  }
}
