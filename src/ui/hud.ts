/** Fixed instruments: hearts, the health limb with its energy suckers, wave, score, boss, hints. */
import { clamp, damp, saturate } from '../core/math';
import { MIN_CHARGE } from '../combat/rupture';
import type { Sim } from '../sim';
import type { Director } from '../systems/director';
import { COMBO_WINDOW, type Score } from '../systems/score';
import { el, keyed, restart, setText, svg } from './dom';
import { onScreen, type Taken } from './overlay';
import { eyeIcon, finIcon, heartIcon, LIMB, sailIcon } from './icons';

export const CONTROLS: [string, string][] = [
  ['[W] [A] [S] [D]', 'Swim'],
  ['[Space] [C]', 'Rise, dive'],
  ['[Shift]', 'Surge'],
  ['[X]', 'Dodge'],
  ['[LMB]', 'Strike, throw. Hold: steer the arm'],
  ['[RMB]', 'Seize, catch a shot, let go'],
  ['[Q]', 'Block'],
  ['[F]', 'Abyssal Rupture'],
  ['[G]', 'Swallow a shot, spit it back'],
  ['[E]', 'Crush, rip, devour, break free'],
  ['[R]', 'Lock gaze'],
];

const SUCKERS = 10;
const VEILED = { sand: 'One with the sand', rock: 'One with the rock', dark: 'One with the dark', wreck: 'One with the wreck' };
const num = new Intl.NumberFormat('en-US');

export class Hud {
  readonly root = el('div', 'hud');
  private readonly hearts = el('div', 'hearts');
  private readonly eye = el('div', 'eye');
  private readonly depth = el('span', 'depth');
  private readonly mood = el('span', 'mood');
  private readonly limb: SVGElement;
  private readonly hpClip: SVGRectElement;
  private readonly ghostClip: SVGRectElement;
  private readonly dots: SVGElement[] = [];
  private readonly ready = el('div', 'ready', keyed('[F]'), el('span', '', 'Rupture'));
  private readonly maw: HTMLElement;
  private readonly mawArc: SVGElement;
  private readonly mawText = el('span', 'say');
  private readonly mawKey = el('span', 'key', keyed('[G]'));
  private readonly mawDots = el('span', 'iron');
  private mawNow = '';
  private readonly hpText = el('span', 'hp');
  private readonly waveNo = el('div', 'no');
  private readonly ships = el('span', 'n');
  private readonly beasts = el('span', 'n');
  private readonly beastBox: HTMLElement;
  private readonly score = el('div', 'total');
  private readonly mult = el('div', 'mult');
  private readonly comboBar = el('i');
  private readonly combo = el('div', 'combo', this.mult, el('div', 'bar', this.comboBar));
  private readonly feedBox = el('div', 'feed');
  private readonly boss = el('div', 'boss');
  private readonly bossName = el('div', 'name');
  private readonly bossFill = el('i');
  private readonly bossGhost = el('i', 'ghost');
  private readonly bannerBox = el('div', 'banner');
  private readonly hintBox = el('div', 'hint');
  private readonly guide = el('div', 'guide');
  private shownScore = 0;
  private ghost = 1;
  private bossG = 1;
  private bannerT = 0;
  private guideOn = true;
  private hintNow = '';
  private surveyed = '';
  /** Frames until the layout is measured again although nothing seems to have changed. */
  private lookAgain = -1;
  readonly taken: Taken = { blocks: [], left: 1e5, top: 1e5 };

  constructor(private readonly sim: Sim, private readonly sc: Score, private readonly director: Director) {
    this.limb = svg(`viewBox="0 0 334 74" class="limb"><defs>
      <clipPath id="k-hp"><rect x="0" y="-10" width="334" height="80"/></clipPath>
      <clipPath id="k-gh"><rect x="0" y="-10" width="334" height="80"/></clipPath>
      <linearGradient id="k-lg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ff8272"/><stop offset=".55" stop-color="#f0483f"/><stop offset="1" stop-color="#b3203a"/></linearGradient></defs>
      <path class="back" d="${LIMB}"/><path class="gh" d="${LIMB}" clip-path="url(#k-gh)"/><path class="hp" d="${LIMB}" clip-path="url(#k-hp)" fill="url(#k-lg)"/><path class="edge" d="${LIMB}"/>${this.suckers()}`);
    this.hpClip = this.limb.querySelector('#k-hp rect')!;
    this.ghostClip = this.limb.querySelector('#k-gh rect')!;
    this.limb.querySelectorAll('.dot').forEach((d) => this.dots.push(d as SVGElement));
    this.eye.append(eyeIcon(), this.mood, this.depth);
    // A ring around a beak: full when it can open, draining while it is open, refilling as the throat cools.
    const gauge = svg(`viewBox="0 0 48 48" class="ring"><circle class="track" cx="24" cy="24" r="20.5"/><circle class="arc" cx="24" cy="24" r="20.5" pathLength="100" stroke-dasharray="100 100" transform="rotate(-90 24 24)"/>
      <path class="beak up" d="M11 23C13 14 18 10.500 24 10.500S35 14 37 23c-5-3-9-2-13 4-4-6-8-7-13-4Z"/><path class="beak low" d="M14 28c3 6 6 8.500 10 8.500S31 34 34 28c-4 0-7 1-10 4-3-3-6-4-10-4Z"/>`);
    this.mawArc = gauge.querySelector('.arc')!;
    this.maw = el('div', 'maw', gauge, this.mawKey, this.mawText, this.mawDots);
    const vitals = el('div', 'vitals', this.maw, el('div', 'row', this.hearts, this.eye), el('div', 'arm', this.limb, this.hpText, this.ready));
    this.beastBox = el('span', 'unit', finIcon(), this.beasts);
    const wave = el('div', 'wave', this.waveNo, el('div', 'left', el('span', 'unit', sailIcon(), this.ships), this.beastBox));
    const score = el('div', 'score', this.score, this.combo, this.feedBox);
    this.boss.append(this.bossName, el('div', 'bar', this.bossGhost, this.bossFill));
    for (const [k, v] of CONTROLS) this.guide.append(el('span', 'k', keyed(k)), el('span', 'v', v));
    this.guide.append(el('span', 'k', keyed('[H]')), el('span', 'v', 'Hide this list'));
    this.root.append(wave, score, this.boss, this.bannerBox, this.hintBox, vitals, this.guide);
    this.hintBox.setAttribute('role', 'status');

    const { events } = sim;
    events.on('playerHit', (e) => {
      if (!e.blocked && e.source !== 'musket') restart(vitals, 'hurt');
    });
    events.on('score', (e) => {
      // Deeds with no place on screen are listed under the score; the overlay pins the rest to the sea.
      if (!e.pos || !onScreen(sim, e.pos)) this.feed(`${e.label} +${num.format(e.amount)}`);
    });
    events.on('combo', (e) => {
      if (e.count > 1) restart(this.mult, 'bump');
    });
    events.on('gulp', () => restart(this.maw, 'gulp'));
    events.on('heartEaten', (e) => {
      const h = this.hearts.children[sim.vitals.hearts - 1];
      if (h) restart(h as HTMLElement, e.restored ? 'mend' : 'glut');
      restart(this.limb, 'fed');
    });
    events.on('mawBusy', () => restart(this.maw, 'busy'));
    events.on('volleyWarn', (e) => {
      if (sim.maw.tempted(e.pos.distanceTo(sim.kraken.body.pos))) restart(this.maw, 'now');
    });
    events.on('lowEnergy', () => restart(this.limb, 'empty'));
    events.on('chargeStage', () => restart(this.limb, 'surge'));
  }

  private suckers(): string {
    let s = '';
    for (let i = 0; i < SUCKERS; i++) {
      const u = i / (SUCKERS - 1);
      const x = 13 + u * 232, r = 8.2 - u * 3.6, y = 54 - u * 8 - Math.sin(u * Math.PI) * 4;
      s += `<g class="dot" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><circle class="cup" r="${r.toFixed(1)}"/><circle class="lit" r="${(r - 2.2).toFixed(1)}"/></g>`;
    }
    return s;
  }

  reset(): void {
    this.shownScore = this.sc.total;
    this.ghost = this.bossG = 1;
    this.feedBox.replaceChildren();
    this.bannerBox.className = 'banner';
    this.bannerT = 0;
    this.hint('');
  }

  show(on: boolean): void {
    this.root.classList.toggle('on', on);
  }

  toggleGuide(on = !this.guideOn): void {
    this.guideOn = on;
  }

  private feed(s: string): void {
    const e = el('div', '', s);
    this.feedBox.prepend(e);
    setTimeout(() => e.remove(), 4200);
    while (this.feedBox.children.length > 4) this.feedBox.lastChild!.remove();
  }

  banner(title: string, sub: string, tone: '' | 'boss' | 'clear' = '', seconds = 4.2): void {
    this.bannerBox.replaceChildren(el('div', 'title', title), el('div', 'sub', sub));
    this.bannerBox.className = `banner ${tone}`;
    restart(this.bannerBox, 'on');
    this.bannerT = seconds;
  }

  /** A banner is up; anything less important should wait. */
  get busy(): boolean {
    return this.bannerT > 0;
  }

  hint(text: string): void {
    if (text === this.hintNow) return;
    this.hintNow = text;
    if (text) this.hintBox.replaceChildren(keyed(text));
    this.hintBox.classList.toggle('on', !!text);
  }

  update(dt: number): void {
    const { sim, sc, director } = this;
    const { vitals, stats, awareness, kraken } = sim;
    // Hearts: the one you are living on beats, faster as it fails.
    const want = Math.max(stats.hearts, vitals.hearts);
    while (this.hearts.children.length < want) this.hearts.append(el('div', 'heart', heartIcon()));
    while (this.hearts.children.length > want) this.hearts.lastChild!.remove();
    const hp = saturate(vitals.hp / vitals.max);
    for (let i = 0; i < want; i++) {
      const h = this.hearts.children[i] as HTMLElement;
      const live = i < vitals.hearts;
      h.classList.toggle('gone', !live);
      h.classList.toggle('beat', live && i === vitals.hearts - 1 && !vitals.dead);
    }
    this.hearts.style.setProperty('--beat', `${(0.42 + hp * 0.85).toFixed(2)}s`);
    this.hearts.setAttribute('aria-label', `${vitals.hearts} hearts left`);

    this.ghost = hp > this.ghost ? hp : damp(this.ghost, hp, vitals.sinceHurt < 0.5 ? 0.4 : 4, dt);
    this.hpClip.setAttribute('width', (hp * 334).toFixed(1));
    this.ghostClip.setAttribute('width', (this.ghost * 334).toFixed(1));
    this.limb.classList.toggle('low', hp < 0.3);
    setText(this.hpText, String(Math.ceil(vitals.hp)));
    const lit = (vitals.energy / 100) * SUCKERS;
    for (let i = 0; i < SUCKERS; i++) this.dots[i].style.setProperty('--e', clamp(lit - i, 0, 1).toFixed(2));
    this.limb.classList.toggle('able', vitals.energy >= MIN_CHARGE * 100);
    this.ready.classList.toggle('on', vitals.energy >= MIN_CHARGE * 100 && !vitals.dead);
    this.ready.classList.toggle('full', vitals.energy >= 99.5);

    this.gullet();

    const seen = awareness.level;
    this.eye.classList.toggle('seen', seen > 0.55);
    this.eye.classList.toggle('ambush', awareness.canAmbush && !vitals.dead);
    this.eye.classList.toggle('veiled', awareness.guise > 0.5 && seen <= 0.55 && !vitals.dead);
    setText(this.mood, vitals.dead ? '' : seen > 0.55 ? 'Seen' : awareness.cloak > 0.6 ? VEILED[awareness.cover.kind] : awareness.guise > 0.4 && awareness.canAmbush ? 'Strike now' : awareness.canAmbush ? 'Ambush ready' : 'Hidden');
    const d = Math.round(kraken.body.depth);
    setText(this.depth, d > 1 ? `${d} m deep` : d < -1 ? `${-d} m up` : 'surface');

    setText(this.waveNo, director.wave ? `Wave ${director.wave}` : '');
    const c = director.counts;
    setText(this.ships, String(c.ships));
    setText(this.beasts, String(c.beasts));
    this.beastBox.classList.toggle('none', c.beasts === 0);

    this.shownScore = Math.abs(sc.total - this.shownScore) < 3 ? sc.total : damp(this.shownScore, sc.total, 9, dt);
    setText(this.score, num.format(Math.round(this.shownScore)));
    const on = sc.combo > 1;
    this.combo.classList.toggle('on', on);
    if (on) {
      setText(this.mult, `×${sc.mult}`);
      this.comboBar.style.transform = `scaleX(${clamp(sc.left / COMBO_WINDOW, 0, 1).toFixed(3)})`;
    }

    const bs = sim.fleet.boss, bm = sim.mosas.boss;
    const b = bs ?? bm;
    this.boss.classList.toggle('on', !!b);
    if (b) {
      const k = clamp(b.hp / b.maxHp, 0, 1);
      this.bossG = k > this.bossG ? k : damp(this.bossG, k, 1.6, dt);
      setText(this.bossName, bs ? bs.cls.name : 'The Matriarch');
      this.bossFill.style.transform = `scaleX(${k.toFixed(4)})`;
      this.bossGhost.style.transform = `scaleX(${this.bossG.toFixed(4)})`;
    } else this.bossG = 1;

    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.bannerBox.classList.remove('on');
    }
    this.guide.classList.toggle('on', this.guideOn);
    this.survey(!!b);
  }

  private gullet(): void {
    const { maw } = this.sim;
    const n = maw.belly.length, hot = maw.loaded || maw.state === 'open';
    const wait = Math.ceil(maw.cooldown);
    const fill = maw.state === 'open' ? maw.left : maw.loaded ? 1 : maw.cooled;
    this.mawArc.setAttribute('stroke-dasharray', `${(fill * 100).toFixed(1)} 100`);
    const key = `${maw.state}|${n}|${maw.capacity}|${hot ? 0 : wait}`;
    if (key === this.mawNow) return;
    this.mawNow = key;
    this.maw.classList.toggle('open', maw.state === 'open');
    this.maw.classList.toggle('hot', hot);
    this.maw.classList.toggle('cool', !hot && wait > 0);
    setText(this.mawText, maw.state === 'open' ? 'Swallowing' : n ? 'Spit it back' : wait > 0 ? `Cooling, ${wait} s` : 'Swallow a shot');
    this.mawKey.style.display = maw.state === 'open' || wait > 0 ? 'none' : '';
    const dots = hot ? maw.capacity : 0;
    while (this.mawDots.children.length < dots) this.mawDots.append(el('i'));
    while (this.mawDots.children.length > dots) this.mawDots.lastChild!.remove();
    for (let i = 0; i < dots; i++) this.mawDots.children[i].classList.toggle('in', i < n);
  }

  /** Measure where text stands, only when it changes: reading layout is not free. */
  private survey(boss: boolean): void {
    const { taken, bannerBox, guide } = this;
    const title = this.bannerT > 0 ? bannerBox.textContent : '';
    const key = `${this.hintNow}|${boss}|${title}|${this.guideOn}|${window.innerWidth}|${window.innerHeight}`;
    if (key === this.surveyed && --this.lookAgain) return;
    this.surveyed = key;
    taken.blocks.length = 0;
    // Not laid out yet, or hidden because the window is small: then it takes no room, but look again soon.
    const there = this.guideOn && guide.offsetWidth > 0;
    this.lookAgain = this.guideOn && !there ? 40 : -1;
    taken.left = there ? guide.offsetLeft : 1e5;
    taken.top = there ? guide.offsetTop : 1e5;
    const add = (e: HTMLElement, y = 0): void => void taken.blocks.push({ half: e.offsetWidth / 2, top: y + e.offsetTop, low: y + e.offsetTop + e.offsetHeight });
    if (boss) add(this.boss);
    if (this.hintNow) add(this.hintBox);
    if (title) for (const e of bannerBox.children) add(e as HTMLElement, bannerBox.offsetTop);
  }
}
