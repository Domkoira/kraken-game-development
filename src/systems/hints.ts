/**
 * Teaching by context. A tip appears when the situation it is about is happening, and is gone the
 * moment you do the thing. Each is learned once per browser.
 */
import type { Ctx } from '../core/context';
import type { Director } from './director';

interface Tip {
  id: string;
  text: string;
  /** Worth saying right now? */
  when: () => boolean;
  /** Learned? Checked while showing and before showing. */
  done?: () => boolean;
  /** Seconds on screen before it counts as read. */
  read?: number;
}

const KEY = 'kraken.tips.v1';

export class Hints {
  enabled = true;
  private readonly learned = new Set<string>();
  private readonly tips: Tip[];
  private now: Tip | null = null;
  private t = 0;
  private gap = 0;
  private swum = 0;
  private climbed = 0;
  private surged = 0;
  private lastY = 0;
  private readonly flags = new Set<string>();

  constructor(private readonly ctx: Ctx, director: Director) {
    try {
      for (const id of JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]) this.learned.add(id);
    } catch {
      /* no storage: every visit is a first visit */
    }
    const { events } = ctx;
    const flag = (f: string) => () => void this.flags.add(f);
    events.on('strikeHit', flag('hit'));
    events.on('guardBlock', flag('blocked'));
    events.on('rupture', flag('rupture'));
    events.on('dodge', flag('dodge'));
    events.on('devour', flag('ate'));
    events.on('kegDrop', flag('keg'));
    events.on('kegBlast', flag('blast'));
    events.on('gulp', flag('gulp'));
    events.on('spit', flag('spat'));
    events.on('harpoonWarn', flag('aimed'));
    events.on('breachSlam', flag('slam'));
    events.on('shipKilled', flag('sunk'));
    events.on('crush', flag('crushed'));
    events.on('grabLatch', (e) => this.flags.add(`latch:${e.kind}`));
    events.on('mosaStun', (e) => e.counter && this.flags.add('counter'));
    const f = (x: string): boolean => this.flags.has(x);
    const { kraken, vitals, fleet, mosas, grab, shots, crew, maw } = ctx;
    const b = kraken.body;
    const near = (r: number): boolean => fleet.ships.some((s) => s.alive && s.pos.distanceTo(b.pos) < r);
    this.tips = [
      { id: 'swim', text: 'Swim with [W] [A] [S] [D]. The mouse turns your gaze.', when: () => true, done: () => this.swum > 26 },
      { id: 'depth', text: '[Space] rises, [C] dives. Swimming also follows your gaze.', when: () => true, done: () => this.climbed > 16 },
      { id: 'surge', text: 'Hold [Shift] to surge.', when: () => true, done: () => this.surged > 1.1 },
      { id: 'hide', text: 'Lookouts only see so far down. Dive until the eye closes, then strike: blows from hiding land harder.', when: () => near(130), read: 6 },
      { id: 'strike', text: '[LMB] strikes toward the crosshair. The third blow in a row is a slam.', when: () => near(52), done: () => f('hit') },
      { id: 'block', text: 'Hold [Q] to block. Raise it just as a shot lands to send it back.', when: () => shots.live.some((s) => !s.reflected && s.pos.distanceTo(b.pos) < 48), done: () => f('blocked'), read: 14 },
      { id: 'maw', text: 'When [G] lights up beside a ship, face it and press. Your maw swallows what its guns send.', when: () => maw.ready && (f('blocked') || this.learned.has('block')) && shots.live.some((s) => !s.reflected && s.pos.distanceTo(b.pos) < 70), done: () => f('gulp'), read: 16 },
      { id: 'spit', text: 'Iron in the belly. [G] again spits it back at the ship you are facing.', when: () => maw.loaded, done: () => f('spat') },
      { id: 'powder', text: 'Red kegs on a deck are full of powder. Strike one, or pluck it off with [RMB] and throw it at somebody.', when: () => fleet.ships.some((s) => s.alive && s.kegs.length > 0 && s.pos.distanceTo(b.pos) < 80), done: () => f('blast'), read: 14 },
      { id: 'seize', text: '[RMB] seizes what the brackets mark. Look up to lift, down to drown.', when: () => grab.candidate?.kind === 'ship' && f('hit'), done: () => f('latch:ship') },
      { id: 'hold', text: '[E] crushes the hull. [LMB] hurls a ship light enough to lift.', when: () => grab.holdingShip, done: () => f('crushed'), read: 7 },
      { id: 'rupture', text: 'Hold [F] to charge the Rupture. Let go to tear the sea open.', when: () => vitals.energy > 55 && f('sunk') && near(60), done: () => f('rupture') },
      { id: 'lines', text: 'A red line is a harpoon being aimed. Dodge with [X] or by tapping a direction twice.', when: () => f('aimed'), done: () => f('dodge'), read: 8 },
      { id: 'kegs', text: 'Powder kegs sink toward you. Seize one and throw it back.', when: () => f('keg'), done: () => f('latch:keg'), read: 8 },
      { id: 'feed', text: 'Wounded? Seize a swimmer with [RMB] and devour him with [E], or rest in the deep.', when: () => vitals.hp < vitals.max * 0.55 && crew.swimmers > 0, done: () => f('ate'), read: 9 },
      { id: 'beast', text: 'Strike a Mosasaurus as it charges to stun it. Then seize it.', when: () => mosas.list.some((m) => m.alive && m.pos.distanceTo(b.pos) < 100), done: () => f('counter') || f('latch:mosasaur'), read: 10 },
      { id: 'oak', text: 'Its flanks shrug off blows. Attack the keel, from below.', when: () => fleet.ships.some((s) => s.alive && s.cls.armor > 0.3 && s.pos.distanceTo(b.pos) < 110), read: 7 },
      { id: 'breach', text: 'Surge straight up from the deep to breach. Land on something.', when: () => director.wave >= 2 && b.depth > 22 && near(70), done: () => f('slam'), read: 8 },
      { id: 'gaze', text: '[R] locks your gaze on a target.', when: () => director.wave >= 2 && director.alive > 2, read: 6 },
    ];
  }

  /** Forget everything taught so far. */
  relearn(): void {
    this.learned.clear();
    this.save();
  }

  reset(): void {
    this.now = null;
    this.gap = 1.2;
    this.flags.clear();
    this.swum = this.climbed = this.surged = 0;
    this.lastY = this.ctx.kraken.body.pos.y;
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify([...this.learned]));
    } catch {
      /* fine */
    }
  }

  private learn(t: Tip): void {
    this.learned.add(t.id);
    this.save();
    this.now = null;
    this.gap = 1.1;
  }

  /** Text to show now, or an empty string. */
  step(dt: number): string {
    const b = this.ctx.kraken.body;
    this.swum += b.speed * dt;
    this.climbed += Math.abs(b.pos.y - this.lastY);
    this.lastY = b.pos.y;
    if (b.sprinting) this.surged += dt;
    if (!this.enabled || this.ctx.vitals.dead) return '';
    if (this.now) {
      this.t += dt;
      const { done, read, when } = this.now;
      if (this.t > 1.6 && done?.()) this.learn(this.now);
      else if (read && this.t > read) this.learn(this.now);
      else if (!done && !read && !when()) this.now = null;
      else if (this.t > 26) {
        // Not ready for this one yet; come back to it another time.
        this.now = null;
        this.gap = 6;
      }
      return this.now?.text ?? '';
    }
    this.gap -= dt;
    if (this.gap > 0) return '';
    this.gap = 0.25;
    for (const t of this.tips) {
      if (this.learned.has(t.id)) continue;
      if (t.done?.()) {
        this.learned.add(t.id);
        continue;
      }
      if (!t.when()) continue;
      this.now = t;
      this.t = 0;
      return t.text;
    }
    return '';
  }
}
