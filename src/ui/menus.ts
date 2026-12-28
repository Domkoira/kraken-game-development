/** Every full-screen page: title, pause, settings, how to play, evolution draft, endings. */
import type { BestRun, Checkpoint, Nerve, Quality, Settings } from '../core/settings';
import type { RunStats } from '../systems/score';
import { type Levels, UPGRADES, type UpgradeDef, type UpgradeId } from '../systems/upgrades';
import { button, el, keyed } from './dom';
import { CONTROLS } from './hud';
import { heartIcon, upgradeIcon } from './icons';

export type Screen = 'title' | 'pause' | 'settings' | 'help' | 'draft' | 'over' | 'victory';
export type Pick = UpgradeId | 'rest';

export interface MenuHooks {
  start(): void;
  continueRun(): void;
  resume(): void;
  retryWave(): void;
  restart(): void;
  quit(): void;
  endless(): void;
  pick(p: Pick): void;
  settingsChanged(): void;
  ui(kind: 'hover' | 'click' | 'back' | 'start' | 'card'): void;
}

const num = new Intl.NumberFormat('en-US');

const LORE: [string, string][] = [
  ['Hide, then strike', 'Go deep, or lie still against sand, rock or wreck until your skin takes its colour. The first blow from hiding lands far harder.'],
  ['Steer an arm', 'Hold the left button and an arm goes where you look. Swung hard it sweeps decks clean; moved slowly it only pushes.'],
  ['Seize what you like', 'Ships, beasts, men, guns, boulders on the sea floor, several at once. What you hold follows your gaze, stops shot, and can be thrown.'],
  ['Break a ship', 'Haul down on her and she rolls over or goes under. Hurl a light one. Tear out a mast with E, or drive two ships together. Be quick: crews hack at your arms.'],
  ['Take the captain', 'Strike down the man at the wheel, or pluck him from the deck, and his ship drifts until he climbs back aboard.'],
  ['Light their powder', 'Red kegs go up at a strike, a returned shot or a Rupture, and one sets off the next. Or pluck a keg from the deck and throw it.'],
  ['Turn their iron', 'Raised arms soak up a volley; raised at the last moment, they send it back. Or seize a shot in flight as its ring turns bright.'],
  ['Swallow it', 'When G lights up beside a ship, face it and press: your maw takes in up to three shots. Press again to spit them back.'],
  ['Break the line', 'A harpoon rope drags you toward its ship. Swim hard away, hammer E, dodge, or slash the rope with a strike.'],
  ['Tear the sea open', 'Hold F to gather the Rupture, let go to release it. A full charge splits hulls, scatters shot and stuns beasts.'],
  ['Hunt the hunter', 'Strike a Mosasaurus head on as it charges and it floats stunned. Coil your arms round it and swing it into hull or rock.'],
  ['Heal', 'Rest in the deep, or devour a swimming pirate. You have three hearts, and that of a slain Mosasaurus mends one.'],
];

export class Menus {
  readonly root = el('div', 'menus');
  current: Screen | null = null;
  private readonly screens = new Map<Screen, HTMLElement>();
  private readonly back: Screen[] = [];
  private readonly titleMenu = el('div', 'menu');
  private readonly best = el('p', 'best');
  /** A phone or tablet, as far as anyone can tell: no mouse has moved and no key has been pressed. */
  private bareHands = matchMedia('(pointer: coarse)').matches;
  private retitle: () => void = () => {};
  private readonly pauseHead = el('h2', 'heading');
  private readonly pauseSub = el('p', 'lede');
  private readonly kit = el('div', 'kit');
  private readonly cards = el('div', 'cards');
  private readonly draftHead = el('h2');
  private readonly draftSub = el('p', 'lede');
  private readonly rest: HTMLButtonElement;
  private readonly over = el('div', 'pad');
  private readonly won = el('div', 'pad');
  private readonly toastBox = el('div', 'toast');
  private toastTimer = 0;
  private refreshSettings: () => void = () => {};

  constructor(private readonly settings: Settings, private readonly hooks: MenuHooks) {
    this.rest = el('button', 'plain rest', heartIcon(), 'Regrow a heart instead');
    this.rest.type = 'button';
    this.rest.addEventListener('click', () => this.choose('rest'));
    this.add('title', 'title', el('div', 'pad',
      el('header', '', el('h1', '', 'Kraken'), el('p', 'tag', 'Terror of the Deep')),
      this.titleMenu,
      this.best,
    ));
    const restart = this.confirm('Start over', 'Lose this run?', () => hooks.restart());
    this.add('pause', 'veil', el('div', 'pad', this.pauseHead, this.pauseSub, el('div', 'split',
      el('div', 'menu',
        this.item('Resume', () => hooks.resume(), 'lead'),
        this.item('Retry this wave', () => hooks.retryWave()),
        restart,
        this.item('How to play', () => this.go('help')),
        this.item('Settings', () => this.go('settings')),
        this.item('Leave to title', () => hooks.quit()),
      ), this.kit)));
    this.add('settings', 'veil', this.settingsPage());
    this.add('help', 'veil', this.helpPage());
    this.add('draft', 'draft shade', el('div', 'pad', el('div', '', this.draftHead, this.draftSub), this.cards, this.rest));
    this.add('over', 'ending veil', this.over);
    this.add('victory', 'ending veil', this.won);
    this.root.append(this.toastBox);
    window.addEventListener('keydown', this.onKey);
    if (this.bareHands) {
      const armed = (e: Event): void => {
        if (e instanceof PointerEvent && e.pointerType !== 'mouse') return;
        window.removeEventListener('pointermove', armed);
        window.removeEventListener('keydown', armed);
        this.bareHands = false;
        if (this.current === 'title') this.retitle();
      };
      window.addEventListener('pointermove', armed);
      window.addEventListener('keydown', armed);
    }
    this.root.addEventListener('pointerover', (e) => {
      const b = (e.target as HTMLElement).closest?.('button');
      const from = (e.relatedTarget as HTMLElement | null)?.closest?.('button');
      if (b && b !== from) hooks.ui('hover');
    });
  }

  private add(id: Screen, cls: string, ...kids: Node[]): void {
    const s = el('section', `screen ${cls}`, ...kids);
    s.inert = true;
    this.screens.set(id, s);
    this.root.append(s);
  }

  private item(label: string, act: () => void, cls = '', note = ''): HTMLButtonElement {
    const b = button(label, () => {
      this.hooks.ui('click');
      act();
    }, cls);
    if (note) b.append(el('small', '', note));
    return this.follow(b);
  }

  /** Two presses for anything that throws progress away. */
  private confirm(label: string, sure: string, act: () => void): HTMLButtonElement {
    let armed = 0;
    const b = button(label, () => {
      this.hooks.ui('click');
      if (armed) {
        clearTimeout(armed);
        disarm();
        act();
        return;
      }
      b.firstElementChild!.textContent = sure;
      b.classList.add('warn');
      armed = window.setTimeout(disarm, 3200);
    });
    const disarm = (): void => {
      armed = 0;
      b.firstElementChild!.textContent = label;
      b.classList.remove('warn');
    };
    return this.follow(b);
  }

  /** The mouse and the keyboard share one highlight. */
  private follow(b: HTMLButtonElement): HTMLButtonElement {
    b.addEventListener('pointerenter', () => b.focus({ preventScroll: true }));
    return b;
  }

  // ---------------------------------------------------------------- navigation

  show(id: Screen | null, focus = true): void {
    this.back.length = 0;
    this.open(id, focus);
  }

  /** Open a page that returns to the current one. */
  go(id: Screen): void {
    if (this.current) this.back.push(this.current);
    this.open(id, true);
  }

  /** Returns false when there was nowhere to go back to. */
  goBack(): boolean {
    const to = this.back.pop();
    if (!to) return false;
    this.hooks.ui('back');
    this.open(to, true);
    return true;
  }

  private open(id: Screen | null, focus: boolean): void {
    for (const [k, s] of this.screens) {
      s.classList.toggle('on', k === id);
      s.inert = k !== id;
    }
    this.current = id;
    if (!id) return;
    const s = this.screens.get(id)!;
    s.scrollTop = 0;
    if (id === 'settings') this.refreshSettings();
    if (!focus) return;
    // On a row of choices, start on the one in force rather than the first.
    const list = this.focusables(s), first = list[0];
    const chosen = first?.closest('.seg')?.querySelector<HTMLElement>('[aria-pressed="true"]');
    (chosen ?? first)?.focus({ preventScroll: true });
  }

  private focusables(s: HTMLElement): HTMLElement[] {
    return [...s.querySelectorAll<HTMLElement>('button, input')].filter((e) => !(e as HTMLButtonElement).disabled && e.offsetParent !== null);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.current) return;
    const s = this.screens.get(this.current)!;
    if (this.current === 'draft' && /^(Digit|Numpad)[1-4]$/.test(e.code)) {
      (this.cards.children[Number(e.code.slice(-1)) - 1] as HTMLElement | undefined)?.click();
      return;
    }
    const range = document.activeElement?.matches('input[type=range]') ?? false;
    const next = e.key === 'ArrowDown' || (e.key === 'ArrowRight' && !range);
    const prev = e.key === 'ArrowUp' || (e.key === 'ArrowLeft' && !range);
    if (!next && !prev) return;
    e.preventDefault();
    const list = this.focusables(s);
    const i = list.indexOf(document.activeElement as HTMLElement);
    list[(i + (next ? 1 : -1) + list.length) % list.length]?.focus();
    this.hooks.ui('hover');
  };

  toast(text: string, seconds = 3.5): void {
    this.toastBox.textContent = text;
    this.toastBox.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastBox.classList.remove('on'), seconds * 1000);
  }

  // ---------------------------------------------------------------- pages

  title(run: Checkpoint | null, best: BestRun | null): void {
    const { hooks } = this;
    this.retitle = () => this.title(run, best);
    const items: HTMLElement[] = [];
    if (this.bareHands) items.push(el('p', 'hands', 'Hunting takes a mouse and a keyboard. Open this page on a computer to play.'));
    else if (run) items.push(this.item('Continue', () => hooks.continueRun(), 'lead', `Wave ${run.wave}, ${num.format(run.score)} points`));
    if (!this.bareHands) items.push(run ? this.confirm('New hunt', 'Lose the saved hunt?', () => hooks.start()) : this.item('Rise', () => hooks.start(), 'lead'));
    items.push(
      this.item('How to play', () => this.go('help')),
      this.item('Settings', () => this.go('settings')),
    );
    this.titleMenu.replaceChildren(...items);
    this.best.textContent = best ? `Best hunt: ${num.format(best.score)} points, ${best.victory ? 'the Dread Sovereign sunk' : `wave ${best.wave}`}` : 'Pirates have found your waters. Show them what lives here.';
    this.show('title');
  }

  pause(wave: number, name: string, score: number, levels: Levels): void {
    this.pauseHead.textContent = 'Paused';
    this.pauseSub.textContent = `Wave ${wave}, ${name}. ${num.format(score)} points.`;
    const own = UPGRADES.filter((u) => levels[u.id]);
    this.kit.replaceChildren(...own.map((u) => el('div', 'item', upgradeIcon(u.id), el('div', '', el('b', '', u.name), this.pips(u, levels[u.id]!, 0)))));
    this.show('pause');
  }

  private pips(u: UpgradeDef, have: number, extra: number): HTMLElement {
    const p = el('span', 'pips');
    for (let i = 0; i < u.levels.length; i++) p.append(el('i', i < have ? 'on' : i < have + extra ? 'new' : ''));
    p.setAttribute('aria-label', `level ${have + extra} of ${u.levels.length}`);
    return p;
  }

  draft(title: string, sub: string, offer: UpgradeDef[], levels: Levels, canRest: boolean): void {
    this.draftHead.textContent = title;
    this.draftSub.textContent = sub;
    this.cards.replaceChildren(...offer.map((u, i) => {
      const have = levels[u.id] ?? 0;
      const b = el('button', '', el('kbd', '', String(i + 1)), upgradeIcon(u.id), el('b', '', u.name), u.unique ? el('span', 'pips') : this.pips(u, have, 1),
        el('span', 'does', u.levels[have]), el('em', '', u.flavor));
      b.type = 'button';
      b.addEventListener('click', () => this.choose(u.id));
      return b;
    }));
    this.rest.style.display = canRest ? '' : 'none';
    this.show('draft', false);
    // Focus the page rather than a card, so a held key cannot pick one by accident.
    const s = this.screens.get('draft')!;
    s.tabIndex = -1;
    s.style.outline = 'none';
    s.focus({ preventScroll: true });
  }

  private choose(p: Pick): void {
    if (this.current !== 'draft') return;
    this.hooks.ui('card');
    this.hooks.pick(p);
  }

  private tally(s: RunStats, score: number, wave: number): HTMLElement {
    const cell = (label: string, v: string, cls = ''): HTMLElement => el('div', cls, el('b', '', v), el('span', '', label));
    const m = Math.floor(s.seconds / 60), sec = Math.floor(s.seconds % 60);
    return el('div', 'tally',
      cell('Score', num.format(score), 'main'), cell('Wave', String(wave)), cell(s.ships === 1 ? 'Ship sunk' : 'Ships sunk', String(s.ships)), cell('Beasts slain', String(s.mosas)),
      cell('Pirates overboard', String(s.overboard)), cell('Devoured', String(s.devoured)), cell('Perfect blocks', String(s.parries)), cell('Best chain', String(s.bestCombo)),
      cell('Time', `${m}:${String(sec).padStart(2, '0')}`));
  }

  /**
   * `terms` is what trying the wave again costs and gives, empty if there is nothing to go back to. `grudge` is
   * what is left of the boss that did it.
   */
  gameOver(stats: RunStats, score: number, wave: number, signature: string, record: boolean, terms: string, grudge: string): void {
    const { hooks } = this;
    const kids: Node[] = [el('h2', 'heading', 'The deep takes you back'), el('p', 'lede', grudge || (wave > 1 ? `Wave ${wave} was one too many.` : 'It happens to the young ones.'))];
    if (record) kids.push(el('div', '', el('span', 'record', 'New best hunt')));
    kids.push(this.tally(stats, score, wave));
    if (signature) kids.push(el('p', 'mark', signature));
    kids.push(el('div', 'menu',
      ...(terms
        ? [this.item(`Retry wave ${wave}`, () => hooks.retryWave(), 'lead', terms), this.confirm('New hunt', 'Lose the saved hunt?', () => hooks.start())]
        : [this.item('Rise again', () => hooks.start(), 'lead')]),
      this.item('Leave to title', () => hooks.quit()),
    ));
    this.over.replaceChildren(...kids);
    this.show('over');
  }

  victory(stats: RunStats, score: number, wave: number, signature: string, record: boolean): void {
    const { hooks } = this;
    const kids: Node[] = [el('h2', 'heading', 'The sea is yours'), el('p', 'lede', 'The Dread Sovereign lies in your garden. For a while, no one will sail here.')];
    if (record) kids.push(el('div', '', el('span', 'record', 'New best hunt')));
    kids.push(this.tally(stats, score, wave));
    if (signature) kids.push(el('p', 'mark', signature));
    kids.push(el('div', 'menu',
      this.item('Hunt without end', () => hooks.endless(), 'lead', 'The waves keep coming, and keep growing'),
      this.item('Leave to title', () => hooks.quit())));
    this.won.replaceChildren(...kids);
    this.show('victory');
  }

  private helpPage(): HTMLElement {
    const keys = el('div', 'keys');
    for (const [k, v] of CONTROLS) keys.append(el('span', 'k', keyed(k)), el('span', '', v));
    keys.append(el('span', 'k', keyed('[Esc]')), el('span', '', 'Pause'), el('span', 'k', 'Mouse, wheel'), el('span', '', 'Look, zoom'));
    const lore = el('div', 'lore');
    for (const [h, t] of LORE) lore.append(el('div', '', el('h3', '', h), el('p', '', t)));
    const back = el('button', 'plain', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => this.goBack());
    return el('div', 'pad', el('h2', 'heading', 'How to hunt'), el('div', 'learn', keys, lore), el('div', 'foot', back));
  }

  private settingsPage(): HTMLElement {
    const s = this.settings;
    const form = el('div', 'form');
    const fresh: (() => void)[] = [];
    const changed = (): void => this.hooks.settingsChanged();
    const slider = (id: 'master' | 'sfx' | 'music' | 'sensitivity' | 'shake' | 'cameraDistance', label: string, min: number, max: number, step: number, show: (v: number) => string): void => {
      const input = el('input');
      input.type = 'range';
      input.id = `set-${id}`;
      Object.assign(input, { min: String(min), max: String(max), step: String(step) });
      const lab = el('label', '', label);
      lab.htmlFor = input.id;
      const out = el('output');
      const paint = (): void => {
        out.textContent = show(s[id]);
        input.style.setProperty('--v', `${((s[id] - min) / (max - min)) * 100}%`);
      };
      input.addEventListener('input', () => {
        s[id] = Number(input.value);
        paint();
        changed();
      });
      fresh.push(() => {
        input.value = String(s[id]);
        paint();
      });
      form.append(lab, input, out);
    };
    const pct = (v: number): string => `${Math.round(v * 100)}%`;
    const choice = <T extends string | boolean>(label: string, options: [T, string][], get: () => T, set: (v: T) => void): void => {
      const seg = el('div', 'seg');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', label);
      const bs = options.map(([v, t]) => {
        const b = el('button', '', t);
        b.type = 'button';
        b.addEventListener('click', () => {
          set(v);
          this.hooks.ui('click');
          for (const f of fresh) f();
          changed();
        });
        seg.append(b);
        return [v, b] as const;
      });
      fresh.push(() => {
        for (const [v, b] of bs) b.setAttribute('aria-pressed', String(v === get()));
      });
      form.append(el('span', 'lab', label), seg, el('span'));
    };
    choice<Nerve>('The pirates are', [['timid', 'Timid'], ['bold', 'Bold'], ['ruthless', 'Ruthless']], () => s.nerve, (v) => (s.nerve = v));
    slider('master', 'Volume', 0, 1, 0.05, pct);
    slider('sfx', 'Effects', 0, 1, 0.05, pct);
    slider('music', 'Music', 0, 1, 0.05, pct);
    slider('sensitivity', 'Mouse speed', 0.2, 3, 0.05, (v) => `${v.toFixed(2)}×`);
    choice<boolean>('Look up and down', [[false, 'Normal'], [true, 'Inverted']], () => s.invertY, (v) => (s.invertY = v));
    slider('cameraDistance', 'Camera distance', 0.7, 1.5, 0.05, pct);
    slider('shake', 'Screen shake', 0, 1.5, 0.05, pct);
    choice<Quality>('Graphics', [['auto', 'Automatic'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], () => s.quality, (v) => (s.quality = v));
    choice<boolean>('Tips while playing', [[true, 'On'], [false, 'Off']], () => s.hints, (v) => (s.hints = v));
    choice<boolean>('Full screen', [[false, 'Off'], [true, 'On']], () => !!document.fullscreenElement, (v) => {
      const p = v ? document.documentElement.requestFullscreen?.() : document.fullscreenElement ? document.exitFullscreen() : undefined;
      if (!p) this.toast('Full screen is not available here.');
      else p.then(() => {
        // In full screen, Chromium lets the game keep Ctrl+W and friends to itself.
        const kb = (navigator as unknown as { keyboard?: { lock?: (k: string[]) => Promise<void> } }).keyboard;
        if (v) kb?.lock?.(['KeyW', 'KeyS', 'KeyD', 'KeyA', 'Tab'])?.catch(() => {});
      }).catch(() => this.toast('Full screen was refused by the browser.'));
    });
    document.addEventListener('fullscreenchange', () => fresh.forEach((f) => f()));
    this.refreshSettings = () => fresh.forEach((f) => f());
    const back = el('button', 'plain', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => this.goBack());
    return el('div', 'pad', el('h2', 'heading', 'Settings'), el('div', 'split', form), el('div', 'foot', back));
  }
}
