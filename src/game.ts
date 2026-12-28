/**
 * The run: title, waves, evolutions, deaths and endings. Owns every rule about when things start
 * and stop; the simulation underneath only knows how they behave.
 */
import { Vector3 } from 'three';
import { AudioEngine } from './audio/engine';
import type { KillMethod } from './core/events';
import { clamp, rng, smoothstep } from './core/math';
import type { Input } from './core/input';
import { type BestRun, type Checkpoint, loadBest, loadCheckpoint, saveBest, saveCheckpoint, saveSettings, type Settings } from './core/settings';
import type { Pipeline } from './render/pipeline';
import { Governor } from './render/governor';
import { Sim } from './sim';
import { Director, FINAL_WAVE, waveDef } from './systems/director';
import { HEART, Hints } from './systems/hints';
import { Score, type RunStats } from './systems/score';
import { canGrow, type Levels, offer, upgradeById, type UpgradeDef, type UpgradeId } from './systems/upgrades';
import { TitleScene } from './title';
import { Hud } from './ui/hud';
import { Menus, type Pick } from './ui/menus';
import { Overlay } from './ui/overlay';
import { MAW } from './world/terrain';

export type State = 'title' | 'playing' | 'paused' | 'cleared' | 'draft' | 'dying' | 'over' | 'won' | 'victory';

const NUMBER = ['No', 'One', 'Two', 'Three', 'Four'];

export class Game {
  state: State = 'title';
  readonly score: Score;
  readonly director: Director;
  readonly hints: Hints;
  readonly hud: Hud;
  readonly overlay: Overlay;
  readonly menus: Menus;
  readonly audio: AudioEngine;
  readonly governor: Governor;
  levels: Levels = {};
  private endless = false;
  /** The evolution on offer is for a wave that has to be fought again. */
  private lesson = false;
  private readonly title: TitleScene;
  /** Seconds in the current state. */
  private t = 0;
  private fade = 1;
  private fadeTo = 0;
  private fadeRate = 1.4;
  private after: (() => void) | null = null;
  private best: BestRun | null = loadBest();
  private dirty = true;
  private before: 'playing' | 'cleared' = 'playing';
  /** Asked to pause while a heart was stopping. Honoured on waking. */
  private owedPause = false;
  private readonly orbit = { eye: new Vector3(), look: new Vector3(), fov: 50 };
  /** When the water closed over the flagship, in seconds since she was beaten. */
  private under = 0;
  private readonly fallen = new Vector3();

  constructor(readonly pipe: Pipeline, readonly sim: Sim, readonly input: Input, readonly settings: Settings, ui: HTMLElement) {
    const { events } = sim;
    this.score = new Score(sim);
    this.director = new Director(sim);
    this.hints = new Hints(sim, this.director);
    this.overlay = new Overlay(sim);
    this.hud = new Hud(sim, this.score, this.director);
    this.overlay.taken = this.hud.taken;
    this.audio = new AudioEngine(sim, settings);
    this.governor = new Governor(pipe, sim.world, settings);
    this.title = new TitleScene(sim);
    this.menus = new Menus(settings, {
      start: () => this.leaveMenu(() => this.newRun()),
      continueRun: () => this.carryOn(),
      resume: () => this.resume(),
      retryWave: () => this.carryOn(),
      restart: () => this.leaveMenu(() => this.newRun()),
      quit: () => this.quit(),
      endless: () => this.goEndless(),
      pick: (p) => this.pick(p),
      settingsChanged: () => this.applySettings(),
      ui: (kind) => events.emit('ui', { kind }),
    });
    ui.append(this.overlay.canvas, this.hud.root, this.menus.root);

    events.on('waveStart', (e) => {
      const boss = e.wave === FINAL_WAVE || e.wave === 9;
      this.hud.banner(e.title, e.subtitle, boss ? 'boss' : '', 5);
    });
    events.on('waveClear', (e) => {
      if (this.state !== 'playing') return;
      this.set('cleared');
      this.hud.banner(e.flawless ? 'Untouched' : 'The sea is quiet', this.beating() ? `Wave ${e.wave} is over, but one heart still beats` : `Wave ${e.wave} is over`, 'clear', 3);
    });
    events.on('playerDeath', () => {
      if (this.state !== 'playing' && this.state !== 'cleared') return;
      this.set('dying');
      this.owedPause = false;
      sim.slowmo(0.28, 1.3);
    });
    events.on('shipKilled', (e) => {
      const fighting = this.state === 'playing' || this.state === 'dying';
      if (e.boss && this.director.wave === FINAL_WAVE && !this.endless && fighting) this.win(e.pos);
      else if (e.boss) sim.slowmo(0.25, 1.1);
    });

    input.onPause = () => this.escape();
    input.onLockLost = () => this.pause();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      this.audio.suspend(document.hidden);
    });
    window.addEventListener('blur', () => {
      if (!input.locked) this.pause();
    });
    window.addEventListener('beforeunload', (e) => {
      if (this.state === 'playing') e.preventDefault();
    });
    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      if (e.code === 'KeyH' && !e.repeat && this.running) this.hud.toggleGuide();
    });
    window.addEventListener('pointerdown', () => this.audio.unlock(), true);
    this.applySettings();
  }

  /** A run is on screen and advancing. */
  get running(): boolean {
    return this.state === 'playing' || this.state === 'cleared' || this.state === 'dying' || this.state === 'won';
  }

  private set(s: State): void {
    this.state = s;
    this.t = 0;
    const live = s === 'playing' || s === 'cleared' || s === 'dying' || s === 'won';
    this.input.capturing = live;
    if (!live) this.input.clear();
    document.body.classList.toggle('playing', live);
    this.hud.show(live || s === 'draft');
    this.hud.root.classList.toggle('film', s === 'won');
    this.hud.root.classList.toggle('draft', s === 'draft');
    this.overlay.visible = live && s !== 'won';
    this.score.active = live;
    if (!live && s !== 'paused') this.overlay.clear();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- flow

  boot(): void {
    this.title.enter();
    this.menus.title(loadCheckpoint(), this.best);
    this.set('title');
    this.fade = 1;
    this.fadeTo = 0;
  }

  /**
   * Compile every shader and draw every kind of thing once behind the loading screen, so the first
   * cannon shot of the game does not cost a hitch.
   */
  async warm(): Promise<void> {
    const { sim, pipe } = this;
    const { fleet, mosas, rig, fx, kraken } = sim;
    const at = kraken.body.pos.clone();
    fleet.spawn('sloop', at.x + 40, at.z + 60, 0);
    fleet.spawn('whaler', at.x - 40, at.z + 70, 1);
    fleet.spawn('warship', at.x, at.z + 110, 2);
    mosas.spawn(true, 0);
    fx.splash(at.clone().setY(0), 3);
    fx.shell(at, 20, 0.5, 0xffffff);
    fx.ink(at, new Vector3(0, 1, 0));
    sim.debris.scatter(4, 10, 40);
    sim.frame(1 / 60, null, this.settings, false);
    await pipe.compile(sim.world.scene, rig.camera);
    sim.frame(1 / 60, null, this.settings, true);
    // And once more from above the surface.
    const shot = rig.shot;
    rig.shot = { eye: new Vector3(at.x, 16, at.z - 60), look: new Vector3(at.x, 0, at.z + 40), fov: 60 };
    for (let i = 0; i < 2; i++) sim.frame(1 / 60, null, this.settings, true);
    rig.shot = shot;
    this.title.enter();
    sim.frame(1 / 60, null, this.settings, true);
  }

  /** Dip to black, then act. The pointer is captured now, while the click still counts. */
  private leaveMenu(then: () => void, lock = true): void {
    if (this.after) return;
    this.sim.events.emit('ui', { kind: 'start' });
    if (lock) this.input.requestLock();
    this.menus.show(null);
    this.dip(then, 2.6);
  }

  private dip(then: () => void, rate = 2): void {
    this.fadeTo = 1;
    this.fadeRate = rate;
    this.after = then;
  }

  private newRun(): void {
    this.levels = {};
    this.endless = false;
    this.begin(1, 0, undefined, null);
  }

  /** Take the saved hunt up again. The cursor stays free if there is an evolution to choose first. */
  private carryOn(): void {
    const c = loadCheckpoint();
    this.leaveMenu(() => this.load(c), !c?.owed);
  }

  private load(c: Checkpoint | null): void {
    if (!c) {
      this.newRun();
      return;
    }
    this.levels = { ...(c.upgrades as Levels) };
    this.endless = c.endless;
    const { methods, ...flat } = c.stats as unknown as RunStats;
    this.begin(c.wave, c.score, { ...flat, methods }, c);
  }

  private begin(wave: number, score: number, stats: Partial<RunStats> | undefined, c: Checkpoint | null): void {
    const { sim } = this;
    this.title.leave();
    sim.rig.shot = null;
    sim.reset(this.levels);
    if (c) sim.vitals.reset(clamp(c.hearts, 1, sim.stats.hearts), Math.max(c.health, sim.stats.maxHp * 0.5), c.energy);
    sim.debris.scatter(16, 30, 150);
    sim.debris.furnish();
    this.score.reset(score, stats);
    this.hints.reset();
    this.hud.reset();
    this.overlay.clear();
    sim.world.weather.set(waveDef(wave).mood, 0);
    this.hud.toggleGuide(wave === 1);
    this.lesson = false;
    const scar = c?.scar ?? 1;
    if (!c?.owed || !this.teach(wave, scar)) this.launch(wave, 0.01, scar);
  }

  private launch(wave: number, seconds?: number, scar?: number): void {
    this.lesson = false;
    this.sim.controlled = true;
    this.set('playing');
    this.director.begin(wave, seconds, scar);
    this.save();
  }

  /** The run as it stands at the start of a wave. */
  private save(): void {
    const { vitals } = this.sim;
    saveCheckpoint({
      wave: this.director.wave,
      score: this.score.total,
      hearts: vitals.hearts,
      health: Math.round(vitals.hp),
      energy: Math.round(vitals.energy),
      upgrades: { ...this.levels } as Record<string, number>,
      endless: this.endless,
      stats: { ...this.score.stats } as unknown as Record<string, number>,
      scar: this.director.scar,
    });
  }

  private escape(): void {
    if (this.state === 'playing' || this.state === 'cleared' || this.state === 'dying') this.pause();
    else if (this.menus.goBack()) return;
    else if (this.state === 'paused') this.resume();
  }

  pause(): void {
    if (this.state === 'dying') this.owedPause = true;
    if (this.state !== 'playing' && this.state !== 'cleared') return;
    this.before = this.state;
    const { wave } = this.director;
    this.set('paused');
    this.hud.show(false);
    this.input.releaseLock();
    this.menus.pause(wave, waveDef(wave).title, this.score.total, this.levels);
    this.audio.duck(true);
  }

  private resume(): void {
    if (this.state !== 'paused') return;
    this.input.requestLock();
    this.menus.show(null);
    const t = this.before;
    this.set(t);
    this.audio.duck(false);
  }

  private quit(): void {
    if (this.after) return;
    this.record();
    this.menus.show(null);
    this.dip(() => {
      this.director.stop();
      this.audio.duck(false);
      this.title.enter();
      this.menus.title(loadCheckpoint(), this.best);
      this.set('title');
    });
  }

  private record(victory = false): boolean {
    const s = this.score.total, w = this.director.wave;
    if (!s || (this.best && this.best.score >= s && !(victory && !this.best.victory))) return false;
    this.best = { score: Math.max(s, this.best?.score ?? 0), wave: Math.max(w, this.best?.wave ?? 0), victory: victory || this.endless || !!this.best?.victory };
    saveBest(this.best);
    return true;
  }

  // ---------------------------------------------------------------- between waves

  private openDraft(): void {
    const { sim } = this;
    const next = this.director.wave + 1;
    const cards = offer(this.levels, next, rng);
    const rest = sim.vitals.hearts < sim.stats.hearts;
    if (cards.length || rest) this.deal('Choose what you become', `Wave ${next}: ${waveDef(next).title}. ${waveDef(next).subtitle}`, cards, rest);
    else this.launch(next);
  }

  /** A hunt lost on a wave makes you stronger for the next try at it, so nobody is stuck for good. */
  private teach(wave: number, scar: number): boolean {
    const cards = offer(this.levels, wave, rng);
    if (!cards.length) return false;
    this.director.stop();
    this.director.wave = wave;
    this.director.scar = scar;
    this.lesson = true;
    this.deal('What killed you has taught you', `Choose one more evolution, then face wave ${wave} again.`, cards, false);
    return true;
  }

  private deal(title: string, sub: string, cards: UpgradeDef[], rest: boolean): void {
    const { sim } = this;
    sim.controlled = false;
    sim.grab.release(false);
    sim.guard.drop();
    sim.rupture.cancel();
    this.set('draft');
    this.input.releaseLock();
    this.menus.draft(title, sub, cards, this.levels, rest);
  }

  private pick(p: Pick): void {
    if (this.state !== 'draft') return;
    const { sim } = this;
    const { vitals } = sim;
    if (p === 'rest') vitals.hearts = Math.min(sim.stats.hearts, vitals.hearts + 1);
    else {
      const had = sim.stats.maxHp;
      this.levels[p] = (this.levels[p] ?? 0) + 1;
      sim.setLevels(this.levels);
      vitals.hp += sim.stats.maxHp - had;
      if (p === 'heart') vitals.hearts++;
      sim.events.emit('upgradeTaken', { id: p });
      this.menus.toast(`${upgradeById(p).name}: ${upgradeById(p).levels[this.levels[p]! - 1]}`, 4.5);
    }
    vitals.heal(sim.stats.maxHp * 0.4);
    vitals.gain(20);
    this.input.requestLock();
    this.menus.show(null);
    const { wave, scar } = this.director;
    if (this.lesson) this.launch(wave, undefined, scar);
    else this.launch(wave + 1);
  }

  /**
   * The wave is won, and the sea is worth a look. The last hull goes all the way down before anything covers her, and a
   * heart that still beats within reach waits a while to be eaten.
   */
  private lull(): boolean {
    const { feast, fleet, kraken, vitals, stats } = this.sim, { t } = this;
    if (feast.active) return true;
    if (t < 9.5 && fleet.ships.some((s) => !s.alive && !s.sunk && s.pos.distanceTo(kraken.body.pos) < 160)) return true;
    return t < (vitals.hearts < stats.hearts ? 16 : 9) && this.beating();
  }

  /** A carcass near enough to swim to, with its heart still in it. */
  private beating(): boolean {
    const { kraken, mosas } = this.sim;
    return mosas.list.some((m) => m.heart && !m.gone && m.pos.distanceTo(kraken.body.pos) < 140);
  }

  // ---------------------------------------------------------------- endings

  private fall(): void {
    const { sim } = this;
    const { vitals } = sim;
    if (vitals.hearts > 0) {
      const foe = sim.fleet.nearest(sim.kraken.body.pos, 400);
      const yaw = foe ? Math.atan2(foe.pos.x - MAW.x, foe.pos.z - MAW.z) : 0;
      sim.harpoons.freeAll();
      sim.place(MAW.x, -24, MAW.z, yaw);
      vitals.revive();
      this.set('playing');
      this.fadeTo = 0;
      this.fadeRate = 1.1;
      const n = vitals.hearts;
      this.hud.banner(n === 1 ? 'Last heart' : `${NUMBER[n]} hearts left`, 'You wake in the Maw. They think you are dead.', n === 1 ? 'boss' : '', 3.2);
      if (this.owedPause) this.pause();
      return;
    }
    const wave = this.director.wave;
    const c = loadCheckpoint();
    const retry = !!c && c.wave === wave && wave > 1;
    // A second chance costs points, never the run itself. And a boss that beat you is only half mended when you
    // meet again, and never in better shape than the last time: ground won stays won.
    const left = this.director.boss;
    const scar = Math.min(this.director.scar, left === null ? 1 : (1 + left) / 2);
    if (retry && c) saveCheckpoint({ ...c, hearts: sim.stats.hearts, health: sim.stats.maxHp, energy: 60, score: Math.floor(c.score / 2), owed: true, scar });
    else saveCheckpoint(null);
    const fresh = this.record();
    this.fallen.copy(sim.kraken.body.pos);
    this.director.stop();
    this.set('over');
    this.input.releaseLock();
    this.fadeTo = 0;
    this.fadeRate = 0.7;
    const terms = !retry ? '' : canGrow(this.levels, wave) ? 'All hearts back and one more evolution, for half your score' : 'All hearts back, for half your score';
    this.menus.gameOver(this.score.stats, this.score.total, wave, this.epitaph(), fresh, terms, retry ? this.grudge(left) : '');
  }

  /** What became of the one that beat you. */
  private grudge(left: number | null): string {
    if (!left || left > 0.93) return '';
    const pct = Math.max(1, Math.round(left * 100));
    return this.sim.fleet.boss
      ? `The Dread Sovereign limps away with ${pct}% of her hull. Next time she will be only half mended.`
      : `The Matriarch crawls off with ${pct}% of her strength. Next time she will be only half healed.`;
  }

  private epitaph(): string {
    const s = this.score.signature;
    if (!s || s.count < 2) return '';
    const how: Record<KillMethod, string> = {
      strike: 'beaten to splinters', rupture: 'torn open by the Rupture', crush: 'crushed in your arms', drag: 'dragged under', throw: 'broken by a thrown ship',
      reflect: 'sunk by their own cannonballs', spit: 'sunk by the iron you swallowed', keg: 'blown up by their own powder', breach: 'flattened from above', ram: 'rammed', capsize: 'rolled over',
      mosasaur: 'fed to the beast', friendly: 'sunk by their friends', missile: 'sunk by whatever you had to hand', club: 'beaten to death with their own fleet',
      slam: 'dashed to pieces',
    };
    return `Your signature: ${s.count} ships ${how[s.method]}.`;
  }

  private win(at: Vector3): void {
    const { sim } = this;
    this.set('won');
    this.under = 0;
    this.fallen.copy(at);
    this.director.stop();
    this.fadeTo = 0;
    sim.slowmo(0.2, 1.8);
    if (sim.vitals.dead) {
      // She took you with her. It still counts, and one more heart finds its beat.
      sim.vitals.hearts = Math.max(1, sim.vitals.hearts);
      sim.vitals.revive();
    }
    this.spare();
    this.hud.banner('The Dread Sovereign falls', 'Watch it go.', 'clear', 6);
  }

  /** Only a fight can hurt you. The powder of the last ship, still burning, cannot. */
  private spare(): void {
    this.sim.vitals.invuln = Math.max(this.sim.vitals.invuln, 1);
  }

  private showVictory(): void {
    const fresh = this.record(true);
    saveCheckpoint(null);
    this.sim.controlled = false;
    this.set('victory');
    this.input.releaseLock();
    this.menus.victory(this.score.stats, this.score.total, this.director.wave, this.epitaph(), fresh);
  }

  private goEndless(): void {
    if (this.after) return;
    this.endless = true;
    this.sim.vitals.hearts = Math.min(this.sim.stats.hearts, this.sim.vitals.hearts + 1);
    this.menus.show(null);
    this.dip(() => {
      const { sim } = this;
      sim.rig.shot = null;
      sim.clear();
      sim.place(MAW.x, -20, MAW.z, 0);
      this.fadeTo = 0;
      this.openDraft();
    });
  }

  // ---------------------------------------------------------------- frame

  applySettings(): void {
    saveSettings(this.settings);
    this.hints.enabled = this.settings.hints;
    this.director.setNerve(this.settings.nerve);
    this.audio.setVolumes();
    this.governor.apply();
    this.dirty = true;
  }

  resized(): void {
    this.overlay.resize(window.innerWidth, window.innerHeight);
    this.dirty = true;
  }

  frame(dtReal: number, draw = true): void {
    const { sim, input, settings, pipe } = this;
    const dt = Math.min(dtReal, 1 / 15);
    this.t += dt;
    // Fades run on the wall clock so a paused or slowed world cannot hold up a menu.
    const step = this.fadeRate * dt;
    this.fade = this.fade < this.fadeTo ? Math.min(this.fadeTo, this.fade + step) : Math.max(this.fadeTo, this.fade - step);
    if (this.after && this.fade >= 1) {
      const f = this.after;
      this.after = null;
      this.fadeTo = 0;
      this.fadeRate = 1.5;
      f();
    }
    pipe.post.fade = smoothstep(0, 1, this.fade);

    if (this.state === 'paused') {
      if (this.dirty || this.fade > 0 || this.after) {
        if (draw) sim.redraw();
        this.dirty = false;
      }
      this.audio.frame(dt, this.state, this.director);
      return;
    }
    this.dirty = false;

    switch (this.state) {
      case 'title':
        this.title.frame(dt);
        break;
      case 'playing':
        this.director.step(dt);
        // However it came about, a wave that is over moves on.
        if (this.state === 'playing' && this.director.state === 'clear') this.set('cleared');
        break;
      case 'cleared':
        if (this.t > 3.1 && !this.lull()) this.openDraft();
        break;
      case 'dying':
        if (this.t > 1.7) {
          this.fadeTo = 1;
          this.fadeRate = 1.3;
        }
        if (this.t > 2.7 && this.fade >= 1) this.fall();
        break;
      case 'won':
      case 'over':
      case 'victory':
        this.wake(dt);
        break;
    }
    if (this.state === 'cleared' || this.state === 'draft' || this.state === 'won' || this.state === 'victory') this.spare();
    sim.frame(dt, input, settings, draw);
    this.score.step(dt);
    if (this.running || this.state === 'draft') {
      this.hud.update(dt);
      if (draw) this.overlay.draw(dt);
      this.hud.hint(this.hud.busy ? '' : this.state === 'playing' ? this.hints.step(dt) : this.state === 'cleared' && this.beating() ? HEART : '');
    }
    this.audio.frame(dt, this.state, this.director);
    if (draw) this.governor.frame(dtReal);
  }

  /** Slow orbit around whatever just went down. */
  private wake(dt: number): void {
    const { sim, orbit } = this;
    if (this.state === 'won') {
      if (this.t < 1.1) return;
      // All the way down, and a moment of empty water, before anyone counts points.
      if (sim.fleet.ships.some((s) => s.cls.boss && !s.sunk)) this.under = this.t;
      if (this.t > Math.min(16, Math.max(7.5, this.under + 1.6))) {
        this.showVictory();
        return;
      }
    }
    const wreck = this.state !== 'over';
    const a = sim.clock * 0.05 + 0.6, d = wreck ? 74 : 46;
    const x = this.fallen.x + Math.sin(a) * d, z = this.fallen.z + Math.cos(a) * d;
    const y = wreck ? 15 : Math.max(this.fallen.y - 4, -30);
    const first = sim.rig.shot !== orbit;
    if (first) {
      orbit.eye.copy(sim.rig.camera.position);
      orbit.look.copy(sim.rig.camera.position).addScaledVector(sim.rig.dir, 40);
      orbit.fov = sim.rig.camera.fov;
      sim.controlled = false;
      sim.rig.shot = orbit;
    }
    const k = 1 - Math.exp(-dt * (this.state === 'over' ? 6 : 1.5));
    orbit.eye.lerp(new Vector3(x, y, z), k);
    orbit.look.lerp(new Vector3(this.fallen.x - Math.cos(a) * -9, wreck ? 0 : this.fallen.y + 2, this.fallen.z + Math.sin(a) * -9), k);
    orbit.fov += (50 - orbit.fov) * k;
  }

  /** Skip to a wave with a given build (automated play-tests). */
  jump(wave: number, levels: Partial<Record<UpgradeId, number>> = {}): void {
    this.menus.show(null);
    this.levels = { ...levels };
    this.endless = wave > FINAL_WAVE;
    this.fade = this.fadeTo = 0;
    this.after = null;
    this.begin(wave, 0, undefined, null);
  }
}
