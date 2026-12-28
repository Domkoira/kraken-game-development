/** Mixer: turns game events into placed, filtered, never-quite-identical sounds. */
import { Vector3 } from 'three';
import { clamp, damp, saturate, vrng } from '../core/math';
import type { Settings } from '../core/settings';
import type { State } from '../game';
import type { Sim } from '../sim';
import type { Director } from '../systems/director';
import { seaHeight } from '../world/waves';
import { RNG, SR } from './dsp';
import { Music } from './music';
import { impulse, RECIPES, type Recipe, render, SOUND_IDS, type SoundId } from './sounds';

const A = new Vector3();
const MAX_VOICES = 44;

interface PlayOpts {
  pos?: Vector3;
  g?: number;
  rate?: number;
  delay?: number;
  /** Never quieter than this however far away; for warnings the player must hear. */
  floor?: number;
  /** Minimum seconds between two of the same sound. */
  gap?: number;
  i?: number;
  ui?: boolean;
}

interface Loop {
  gain: GainNode;
  filter: BiquadFilterNode;
  src: AudioBufferSourceNode;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private readonly raw = new Map<string, Float32Array>();
  private readonly bufs = new Map<string, AudioBuffer>();
  private master!: GainNode;
  private sfx!: GainNode;
  private musicBus!: GainNode;
  private musicLp!: BiquadFilterNode;
  private amb!: GainNode;
  private ui!: GainNode;
  private send!: GainNode;
  private loops: Partial<Record<'deep' | 'surf' | 'wind' | 'rain' | 'rush', Loop>> = {};
  private charge: { gain: GainNode; osc: OscillatorNode; osc2: OscillatorNode; lp: BiquadFilterNode; trem: OscillatorNode; tremG: GainNode } | null = null;
  private readonly last = new Map<SoundId, number>();
  private readonly turn = new Map<SoundId, number>();
  private voices = 0;
  private readonly music: Music;
  private ducked = false;
  private hidden = false;
  private beatT = 0;
  private ropeT = 0;
  private fight = 0;
  private lastState: State | '' = '';
  private ready = false;

  constructor(private readonly sim: Sim, private readonly settings: Settings) {
    this.music = new Music((id, when, o) => this.note(id, when, o));
    this.wire();
  }

  // ---------------------------------------------------------------- set-up

  /** Synthesise everything, yielding to the page every few milliseconds. */
  async prepare(progress: (k: number) => void): Promise<void> {
    const jobs: [SoundId, number][] = [];
    for (const id of SOUND_IDS) for (let i = 0; i < (RECIPES[id] as Recipe).n; i++) jobs.push([id, i]);
    let t = performance.now();
    for (let k = 0; k < jobs.length; k++) {
      const [id, i] = jobs[k];
      this.raw.set(`${id}${i}`, render(id, i));
      if (performance.now() - t > 24) {
        progress(k / jobs.length);
        await new Promise((r) => setTimeout(r));
        t = performance.now();
      }
    }
    this.ready = true;
    progress(1);
    if (this.ctx) this.load();
  }

  /** Browsers only allow sound after a gesture; called on every click and key until it works. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !this.hidden) void this.ctx.resume().catch(() => {});
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      return;
    }
    this.build();
    if (this.ready) this.load();
    void this.ctx.resume().catch(() => {});
  }

  private build(): void {
    const c = this.ctx!;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -15;
    comp.knee.value = 14;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    const make = (to: AudioNode, g = 1): GainNode => {
      const n = c.createGain();
      n.gain.value = g;
      n.connect(to);
      return n;
    };
    this.master = make(c.destination, 0);
    comp.connect(this.master);
    this.sfx = make(comp);
    this.amb = make(comp);
    this.ui = make(comp);
    this.musicBus = make(comp);
    this.musicLp = c.createBiquadFilter();
    this.musicLp.type = 'lowpass';
    this.musicLp.frequency.value = 18000;
    this.musicLp.connect(this.musicBus);
    const rev = c.createConvolver();
    const [l, r] = impulse(2.8, new RNG(5), c.sampleRate);
    const ir = c.createBuffer(2, l.length, c.sampleRate);
    ir.copyToChannel(l as Float32Array<ArrayBuffer>, 0);
    ir.copyToChannel(r as Float32Array<ArrayBuffer>, 1);
    rev.buffer = ir;
    rev.connect(make(this.sfx, 0.9));
    this.send = make(rev, 1);
    this.setVolumes();
  }

  private load(): void {
    const c = this.ctx!;
    for (const [k, v] of this.raw) {
      const b = c.createBuffer(1, v.length, SR);
      b.copyToChannel(v as Float32Array<ArrayBuffer>, 0);
      this.bufs.set(k, b);
    }
    this.raw.clear();
    const bed = (id: SoundId, type: BiquadFilterType, f: number): Loop => {
      const src = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
      src.buffer = this.bufs.get(`${id}0`)!;
      src.loop = true;
      filter.type = type;
      filter.frequency.value = f;
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.amb);
      src.start(0, vrng.next() * 4);
      return { src, filter, gain };
    };
    this.loops = { deep: bed('deep', 'lowpass', 2400), surf: bed('surf', 'lowpass', 9000), wind: bed('wind', 'lowpass', 6000), rain: bed('rain', 'lowpass', 9000), rush: bed('surf', 'bandpass', 420) };
    this.loops.rush!.filter.Q.value = 0.8;

    // The Rupture gathering: two beating oscillators under an opening filter, with a quickening pulse.
    const osc = c.createOscillator(), osc2 = c.createOscillator(), lp = c.createBiquadFilter(), gain = c.createGain(), trem = c.createOscillator(), tremG = c.createGain(), am = c.createGain();
    osc.type = osc2.type = 'sawtooth';
    osc.frequency.value = 55;
    osc2.frequency.value = 55.7;
    lp.type = 'lowpass';
    lp.Q.value = 5;
    lp.frequency.value = 160;
    gain.gain.value = 0;
    am.gain.value = 0.7;
    trem.frequency.value = 4;
    tremG.gain.value = 0.3;
    trem.connect(tremG).connect(am.gain);
    osc.connect(lp);
    osc2.connect(lp);
    lp.connect(am).connect(gain).connect(this.sfx);
    osc.start();
    osc2.start();
    trem.start();
    this.charge = { gain, osc, osc2, lp, trem, tremG };
    this.music.restart(c.currentTime);
  }

  setVolumes(): void {
    const c = this.ctx;
    if (!c) return;
    const s = this.settings, t = c.currentTime;
    this.master.gain.setTargetAtTime(s.master * s.master * 1.25, t, 0.05);
    this.sfx.gain.setTargetAtTime(s.sfx * (this.ducked ? 0.12 : 1), t, 0.08);
    this.amb.gain.setTargetAtTime(s.sfx * 0.8 * (this.ducked ? 0.4 : 1), t, 0.2);
    this.ui.gain.setTargetAtTime(s.sfx, t, 0.05);
    this.musicBus.gain.setTargetAtTime(s.music * 1.05 * (this.ducked ? 0.45 : 1), t, 0.2);
  }

  /** Lower the world while a menu covers it. */
  duck(on: boolean): void {
    this.ducked = on;
    this.setVolumes();
  }

  suspend(on: boolean): void {
    this.hidden = on;
    if (!this.ctx) return;
    void (on ? this.ctx.suspend() : this.ctx.resume()).catch(() => {});
  }

  // ---------------------------------------------------------------- playing

  private pick(id: SoundId, i?: number): AudioBuffer | undefined {
    const n = (RECIPES[id] as Recipe).n;
    if (i !== undefined) return this.bufs.get(`${id}${i % n}`);
    // Round robin with a random skip: never the same take twice running.
    const t = ((this.turn.get(id) ?? 0) + 1 + (n > 2 && vrng.chance(0.4) ? 1 : 0)) % n;
    this.turn.set(id, t);
    return this.bufs.get(`${id}${t}`);
  }

  play(id: SoundId, o: PlayOpts = {}): void {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    const now = c.currentTime;
    if (now - (this.last.get(id) ?? -9) < (o.gap ?? 0.035)) return;
    let g = RECIPES[id].g * (o.g ?? 1), cut = 19000, pan = 0, wet = 0.1;
    if (o.pos) {
      const { rig, world } = this.sim;
      const cam = rig.camera, e = cam.matrixWorld.elements;
      A.subVectors(o.pos, cam.position);
      const d = A.length();
      pan = clamp((A.x * e[0] + A.y * e[1] + A.z * e[2]) / Math.max(d, 8), -1, 1) * 0.75;
      const far = Math.max(0, d - 30);
      let fall = 1 / Math.pow(1 + far / 55, 1.35);
      const under = o.pos.y < seaHeight(o.pos.x, o.pos.z) - 0.4;
      if (world.camUnder) {
        // Water carries its own sounds well and almost nothing from the air above.
        cut = under ? 5200 * Math.exp(-far / 110) + 500 : 620;
        if (!under) fall *= 0.62;
        wet = 0.42;
      } else {
        cut = under ? 900 : 19000 * Math.exp(-far / 210) + 900;
        if (under) fall *= 0.55;
        wet = 0.14;
      }
      g *= Math.max(fall, o.floor ?? 0);
    }
    if (g < 0.012 || (this.voices >= MAX_VOICES && g < 0.25) || this.voices > MAX_VOICES + 14) return;
    const buf = this.pick(id, o.i);
    if (!buf) return;
    this.last.set(id, now);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (o.rate ?? 1) * (o.ui ? 1 : vrng.range(0.94, 1.06));
    const gain = c.createGain();
    gain.gain.value = g;
    const p = c.createStereoPanner();
    p.pan.value = pan;
    let head: AudioNode = src;
    if (cut < 15000) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cut;
      src.connect(f);
      head = f;
    }
    head.connect(gain).connect(p);
    p.connect(o.ui ? this.ui : this.sfx);
    if (!o.ui) {
      const s = c.createGain();
      s.gain.value = wet;
      p.connect(s).connect(this.send);
    }
    this.voices++;
    src.onended = () => {
      this.voices--;
      p.disconnect();
    };
    src.start(now + (o.delay ?? 0));
  }

  private note(id: SoundId, when: number, o: { semi?: number; g: number; dur?: number; attack?: number; pan?: number }): void {
    const c = this.ctx!;
    const buf = this.pick(id);
    if (!buf) return;
    const src = c.createBufferSource(), g = c.createGain(), p = c.createStereoPanner();
    src.buffer = buf;
    src.playbackRate.value = Math.pow(2, (o.semi ?? 0) / 12);
    const at = Math.max(when, c.currentTime);
    g.gain.setValueAtTime(o.attack ? 0 : o.g, at);
    if (o.attack) g.gain.linearRampToValueAtTime(o.g, at + o.attack);
    if (o.dur) {
      g.gain.setValueAtTime(o.g, at + Math.max(o.dur - 0.05, o.attack ?? 0));
      g.gain.setTargetAtTime(0, at + o.dur, 0.09);
    }
    p.pan.value = o.pan ?? 0;
    src.connect(g).connect(p).connect(this.musicLp);
    const s = c.createGain();
    s.gain.value = 0.16;
    p.connect(s).connect(this.send);
    src.onended = () => p.disconnect();
    src.start(at);
    if (o.dur) src.stop(at + o.dur + 0.6);
  }

  // ---------------------------------------------------------------- continuous

  frame(dt: number, state: State, director: Director): void {
    const c = this.ctx;
    if (!c || !this.loops.deep) return;
    const { sim, music } = this;
    const { world, kraken, vitals, rupture, harpoons } = sim;
    const t = c.currentTime;
    const under = world.camUnder, w = world.weather.now;
    const set = (l: Loop | undefined, g: number, tau = 0.25): void => void l?.gain.gain.setTargetAtTime(g, t, tau);
    const paused = state === 'paused';
    const storm = clamp(w.sea, 0, 2);
    set(this.loops.deep, under ? 0.62 : 0.06);
    // Surf breathes with the swell passing the lens; a steady hiss would bury music and warnings alike.
    const cam = world.eye, lift = saturate(0.5 + (seaHeight(cam.x, cam.z) * 0.35) / Math.max(0.4, storm));
    set(this.loops.surf, under ? 0.04 : (0.13 + storm * 0.08) * (0.55 + lift * 0.9), 0.35);
    this.loops.surf!.filter.frequency.setTargetAtTime(under ? 500 : 2100 + lift * 2300, t, 0.3);
    set(this.loops.wind, under ? 0 : 0.05 + 0.3 * saturate(storm - 0.7), 0.5);
    set(this.loops.rain, w.rain > 0.02 ? w.rain * (under ? 0.1 : 0.5) : 0, 0.4);
    this.loops.rain!.filter.frequency.setTargetAtTime(under ? 700 : 9000, t, 0.15);
    const v = kraken.body.speed;
    set(this.loops.rush, paused ? 0 : Math.pow(saturate(v / 46), 1.7) * 0.95, 0.09);
    this.loops.rush!.filter.frequency.setTargetAtTime(240 + v * 16, t, 0.1);
    this.musicLp.frequency.setTargetAtTime(paused ? 900 : under ? 3600 : 18000, t, 0.25);

    const ch = this.charge!;
    const L = rupture.charging && !paused ? rupture.level : 0;
    ch.gain.gain.setTargetAtTime(rupture.charging && !paused ? 0.1 + L * 0.34 : 0, t, rupture.charging ? 0.12 : 0.04);
    ch.osc.frequency.setTargetAtTime(46 + L * 64, t, 0.08);
    ch.osc2.frequency.setTargetAtTime((46 + L * 64) * 1.507, t, 0.08);
    ch.lp.frequency.setTargetAtTime(130 + L * L * 2600, t, 0.08);
    ch.trem.frequency.setTargetAtTime(3 + L * 17, t, 0.08);

    const live = state === 'playing' || state === 'cleared';
    if (live && !vitals.dead) {
      const hp = vitals.hp / vitals.max;
      this.beatT -= dt;
      if (hp < 0.34 && this.beatT <= 0) {
        this.beatT = 0.42 + hp * 0.85;
        this.play('heart', { g: 1.1 - hp, ui: true });
      }
      this.ropeT -= dt;
      if (harpoons.attached && this.ropeT <= 0) {
        this.ropeT = vrng.range(0.7, 1.2);
        this.play('creak', { pos: kraken.body.pos, g: 0.9, rate: 1.5 });
      }
    }

    // How dangerous does this feel?
    this.fight = Math.max(0, this.fight - dt * 0.14);
    let near = 0;
    for (const s of sim.fleet.ships) if (s.alive) near += saturate(1.25 - s.pos.distanceTo(kraken.body.pos) / 150) * (s.cls.mass > 400 ? 0.5 : 0.24);
    for (const o of sim.mosas.list) if (o.alive) near += saturate(1.3 - o.pos.distanceTo(kraken.body.pos) / 110) * (o.alpha ? 0.6 : 0.34);
    const boss = !!(sim.fleet.boss ?? sim.mosas.boss) && state !== 'title';
    const mood = music.mood;
    mood.title = state === 'title' || state === 'over' || state === 'victory' || state === 'draft';
    mood.boss = boss && live;
    mood.level = !live && !paused ? 0.1 : clamp(0.14 + Math.min(near, 0.5) * 0.7 + this.fight * 0.5 + (sim.awareness.level > 0.5 ? 0.12 : 0) + (boss ? 0.25 : 0), 0, 1);
    if (director.remaining === 0 && state !== 'title') mood.level = Math.min(mood.level, 0.2);
    if (state !== this.lastState) {
      if (state === 'over') music.sting(t, false);
      if (state === 'victory') music.sting(t, true);
      if (state === 'title' || state === 'playing') mood.silent = false;
      if (state === 'dying') mood.silent = true;
      this.lastState = state;
    }
    music.frame(t, dt);
  }

  // ---------------------------------------------------------------- events

  private heat(n: number): void {
    this.fight = damp(this.fight, 1, n, 1);
  }

  private wire(): void {
    const { events: on } = this.sim;
    const p = this.play.bind(this);
    const me = (): Vector3 => this.sim.kraken.body.pos;
    on.on('strikeSwing', (e) => p(e.heavy ? 'slam' : 'swing', { pos: e.pos, g: 0.8 }));
    on.on('strikeHit', (e) => {
      this.heat(e.heavy ? 0.5 : 0.25);
      if (e.kind === 'ship') {
        p(e.heavy ? 'hull' : 'wood', { pos: e.pos, g: e.ambush ? 1.2 : 1 });
        p('flesh', { pos: e.pos, g: 0.55, rate: e.heavy ? 0.8 : 1 });
        if (e.ambush) p('stage', { pos: e.pos, g: 0.7, rate: 0.75, gap: 0.6 });
      } else if (e.kind === 'mast' || e.kind === 'cannon') p('wood', { pos: e.pos, rate: e.kind === 'mast' ? 0.8 : 1.25 });
      else if (e.kind === 'debris') p('wood', { pos: e.pos, g: 0.5, rate: 1.3 });
      else p('flesh', { pos: e.pos, g: e.heavy ? 1.1 : 0.85 });
    });
    on.on('strikeWhiff', (e) => p('bubbles', { pos: e.pos, g: 0.5, gap: 0.3 }));
    on.on('grabReach', (e) => p('swing', { pos: e.pos, g: 0.7, rate: 0.72 }));
    on.on('grabLatch', (e) => {
      p('latch', { pos: e.pos });
      if (e.kind === 'ship') {
        this.heat(0.3);
        p('creak', { pos: e.pos, g: 1.5, delay: 0.08 });
        p('grunt', { pos: me(), g: 0.7 });
      }
    });
    on.on('grabRelease', (e) => {
      p('release', { pos: e.pos });
      if (e.thrown) {
        p('slam', { pos: e.pos, g: 1.2 });
        p('grunt', { pos: me(), g: 1, rate: 0.9 });
      }
    });
    on.on('grabWhiff', (e) => p('bubbles', { pos: e.pos, g: 0.7 }));
    on.on('gripLost', (e) => {
      p('snap', { pos: e.pos });
      p('release', { pos: e.pos, delay: 0.05 });
    });
    on.on('crush', (e) => p('crush', { pos: e.pos }));
    on.on('mawOpen', (e) => p('inhale', { pos: e.pos, g: 1, floor: 0.85, gap: 0.3 }));
    on.on('gulp', (e) => {
      this.heat(0.15);
      p('gulp', { pos: e.pos, g: 1.1, rate: 0.92 + e.count * 0.07, floor: 0.9, gap: 0.03 });
    });
    on.on('mawMiss', () => p('gulp', { g: 0.35, rate: 0.7, floor: 1 }));
    on.on('mawBusy', () => p('empty', { ui: true, g: 0.7, gap: 0.2 }));
    on.on('spit', (e) => {
      this.heat(0.25);
      p('spit', { pos: e.pos, g: 1.1, floor: 0.9, gap: 0.04 });
    });
    on.on('devour', (e) => p('devour', { pos: e.pos, floor: 0.8 }));
    on.on('guardUp', () => p('flesh', { pos: me(), g: 0.4, rate: 0.62, gap: 0.3 }));
    on.on('guardBlock', (e) => p(e.perfect ? 'parry' : 'block', { pos: e.pos, floor: 0.7 }));
    on.on('guardBreak', () => p('guardBreak', { floor: 1 }));
    on.on('chargeStart', () => p('moan', { pos: me(), g: 0.7, rate: 1.1 }));
    on.on('chargeStage', (e) => p('stage', { g: 0.8 + e.stage * 0.15, rate: [1, 1, 1.189, 1.498][e.stage] ?? 1 }));
    on.on('chargeCancel', () => p('release', { pos: me(), g: 0.8, rate: 0.7 }));
    on.on('rupture', (e) => {
      this.heat(0.8);
      p('rupture', { g: 0.55 + 0.5 * e.power, rate: 1.18 - 0.2 * e.power, floor: 1 });
      if (e.power > 0.6) p('bigSplash', { g: 0.8, delay: 0.16, rate: 0.8 });
    });
    on.on('dodge', (e) => p('jet', { pos: e.pos, floor: 0.7 }));
    on.on('breachLeap', (e) => {
      p('bigSplash', { pos: e.pos, g: 0.8 });
      p('roar', { pos: e.pos, g: 0.75, rate: 1.05, gap: 2 });
    });
    on.on('breachSlam', (e) => {
      this.heat(0.4);
      p('bigSplash', { pos: e.pos, g: 0.7 + 0.5 * e.power, rate: 0.85, floor: 0.8 });
      p('depth', { pos: e.pos, g: 0.6 * e.power, floor: 0.6 });
    });
    on.on('waterCross', (e) => p(Math.abs(e.speed) > 15 ? 'bigSplash' : 'splash', { pos: e.pos, g: clamp(Math.abs(e.speed) / 16, 0.3, 1), gap: 0.4 }));
    on.on('playerHit', (e) => {
      if (e.blocked) return;
      this.heat(0.35);
      if (e.source === 'musket') return p('flesh', { pos: me(), g: 0.22, rate: 1.7, gap: 0.12 });
      if (e.source !== 'harpoon' && e.source !== 'bite') p('flesh', { pos: me(), g: 1, rate: 0.72 });
      if (e.amount > 5) p('grunt', { pos: me(), g: clamp(e.amount / 14, 0.6, 1.4), rate: 0.95, gap: 0.45, floor: 0.6 });
    });
    on.on('playerDeath', () => {
      p('roar', { g: 1, rate: 0.72, floor: 1, gap: 0 });
      p('moan', { g: 1, rate: 0.8, delay: 0.9, floor: 1 });
    });
    on.on('playerRespawn', () => {
      p('heart', { g: 1.2, ui: true });
      p('heart', { g: 1.2, ui: true, delay: 0.75, gap: 0 });
      p('moan', { g: 0.8, delay: 0.5 });
    });
    on.on('harpoonWarn', (e) => p('pipe', { pos: e.pos, floor: 0.55, gap: 0.5 }));
    on.on('harpoonFire', (e) => p('harpoon', { pos: e.pos, floor: 0.35 }));
    on.on('harpoonAttach', (e) => {
      p('pierce', { pos: e.pos, floor: 0.8 });
      p('grunt', { pos: e.pos, g: 1.2, delay: 0.05, gap: 0.2 });
    });
    on.on('harpoonBreak', (e) => p('snap', { pos: e.pos, g: e.counter ? 1.3 : 1, floor: 0.5 }));
    on.on('cannonFire', (e) => {
      this.heat(0.12);
      p('cannon', { pos: e.pos, g: e.big ? 1.15 : 0.82, rate: e.big ? 0.84 : 1.08, gap: 0.045 });
    });
    on.on('cannonSplash', (e) => p('splash', { pos: e.pos, g: 0.8, gap: 0.07 }));
    on.on('musket', (e) => p('musket', { pos: e.pos, gap: 0.06 }));
    on.on('volleyWarn', (e) => {
      p('shout', { pos: e.pos, g: 1.5, gap: 0.3 });
      p('fuse', { pos: e.pos, g: 1.2, delay: 0.1 });
      if (e.big) p('bell', { pos: e.pos, gap: 4 });
    });
    on.on('explosion', (e) => {
      this.heat(0.3);
      p(e.under ? 'depth' : 'blast', { pos: e.pos, g: clamp(0.5 + e.size * 0.3, 0.5, 1.3), rate: clamp(1.25 - e.size * 0.15, 0.7, 1.2), gap: 0.05 });
    });
    on.on('kegDrop', (e) => {
      p('splash', { pos: e.pos, g: 0.6 });
      p('fuse', { pos: e.pos, g: 1, delay: 0.2 });
    });
    on.on('kegLit', (e) => e.fuse > 0.25 && p('fuse', { pos: e.pos, g: 1.3, rate: 1.15, gap: 0.1 }));
    on.on('kegBlast', (e) => {
      this.heat(0.35);
      p('crush', { pos: e.pos, g: 1, rate: 1.1, floor: 0.35, gap: 0.05 });
    });
    on.on('mortarFire', (e) => p('cannon', { pos: e.pos, g: 1.1, rate: 0.66, gap: 0.05 }));
    on.on('shipHit', (e) => p('hull', { pos: e.pos, g: clamp(e.amount / 50, 0.35, 1.1), rate: 0.9, gap: 0.12 }));
    on.on('shipCreak', (e) => p('creak', { pos: e.pos, g: 0.7 + e.power * 0.8, gap: 0.35 }));
    on.on('mastBreak', (e) => p('mast', { pos: e.pos }));
    on.on('cannonBreak', (e) => p('wood', { pos: e.pos, rate: 1.2, gap: 0.08 }));
    on.on('shipKilled', (e) => {
      this.heat(0.5);
      p('crush', { pos: e.pos, g: 1.1, rate: e.boss ? 0.65 : 0.85, floor: 0.5 });
      p('sink', { pos: e.pos, g: 1.1, rate: e.boss ? 0.7 : 1, delay: 0.5, floor: 0.35 });
      if (e.boss) {
        p('blast', { pos: e.pos, g: 1.2, rate: 0.7, floor: 0.8, gap: 0 });
        p('roar', { g: 1, delay: 1, floor: 1, gap: 0 });
      }
    });
    on.on('shipSunkFully', (e) => p('sink', { pos: e.pos, g: 0.6, rate: 0.75 }));
    on.on('shipCollision', (e) => p('hull', { pos: e.pos, g: clamp(e.speed / 12, 0.3, 1.2), rate: 0.8, gap: 0.15 }));
    on.on('crewFlung', (e) => p('shout', { pos: e.pos, g: 1.1, gap: 0.09 }));
    on.on('crewOverboard', (e) => p('splash', { pos: e.pos, g: 0.45, rate: 1.3, gap: 0.08 }));
    on.on('crewScream', (e) => p('shout', { pos: e.pos, g: 1, gap: 0.12 }));
    on.on('mosaRoar', (e) => p(e.alpha ? 'matriarch' : 'hunter', { pos: e.pos, floor: 0.25, gap: 0.5 }));
    on.on('mosaTelegraph', (e) => p('coil', { pos: e.pos, rate: e.alpha ? 0.72 : 1, floor: 0.5 }));
    on.on('mosaBite', (e) => p('bite', { pos: e.pos, g: e.hit ? 1.2 : 0.8 }));
    on.on('mosaStun', (e) => {
      p('yelp', { pos: e.pos, g: 1.1, rate: 0.9 });
      if (e.counter) p('parry', { pos: e.pos, g: 0.75, floor: 0.5 });
    });
    on.on('mosaHurt', (e) => p('yelp', { pos: e.pos, gap: 0.45 }));
    on.on('mosaKilled', (e) => {
      p(e.alpha ? 'matriarch' : 'hunter', { pos: e.pos, rate: 0.6, floor: 0.6, gap: 0 });
      p('sink', { pos: e.pos, g: 0.5, delay: 0.8 });
    });
    on.on('waveStart', () => {
      p('horn', { ui: true });
      p('taiko', { ui: true, g: 0.8, delay: 0.02 });
    });
    on.on('waveClear', () => p('calm', { ui: true, delay: 0.5 }));
    on.on('upgradeTaken', () => p('evolve', { ui: true }));
    on.on('thunder', (e) => p('thunder', { i: e.near > 0.6 ? 0 : 1 + vrng.int(0, 1), g: 0.4 + e.near * 0.7, delay: (1 - e.near) * 1.6 }));
    on.on('lowEnergy', () => p('empty', { ui: true }));
    on.on('ui', (e) => {
      if (e.kind === 'hover') p('hover', { ui: true, gap: 0.05 });
      else if (e.kind === 'back') p('back', { ui: true });
      else if (e.kind === 'start') {
        p('stage', { ui: true, rate: 0.75 });
        p('moan', { ui: true, g: 0.9, delay: 0.1 });
      } else p('click', { ui: true });
    });
  }
}
