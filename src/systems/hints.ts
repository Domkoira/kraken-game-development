/**
 * Teaching by context. A tip appears when the situation it is about is happening, and is gone the
 * moment you do the thing. Each is learned once per browser. What a hunt can be survived without comes
 * later, and one thing at a time.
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
  /** The first wave in which to bring this up. Such a tip also keeps its distance from the one before. */
  from?: number;
}

/** Quiet seconds before a tip that is not about staying alive. */
const BREATH = 13;

const KEY = 'kraken.tips.v1';

/** Said during a hunt, and again when a wave ends with one still to be had. */
export const HEART = 'Its heart still beats. Swim up to it and press [E] to tear it out: it mends one of yours.';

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
  private steered = 0;
  private lastY = 0;
  /** Seconds since the last tip went away. */
  private quiet = 0;
  private readonly flags = new Set<string>();

  constructor(private readonly ctx: Ctx, private readonly director: Director) {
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
    events.on('catchShot', flag('caught'));
    events.on('uproot', flag('uproot'));
    events.on('heartEaten', flag('heart'));
    events.on('captainLost', flag('captain'));
    events.on('veil', (e) => e.on && this.flags.add('veil'));
    const f = (x: string): boolean => this.flags.has(x);
    const { kraken, vitals, fleet, mosas, grab, shots, crew, maw, awareness, feast } = ctx;
    const b = kraken.body;
    const near = (r: number): boolean => fleet.ships.some((s) => s.alive && s.pos.distanceTo(b.pos) < r);
    const bulky = (): boolean => grab.main?.what.kind === 'ship' || !!grab.beast;
    this.tips = [
      { id: 'swim', text: 'Swim with [W] [A] [S] [D]. The mouse turns your gaze.', when: () => true, done: () => this.swum > 26 },
      { id: 'depth', text: '[Space] rises, [C] dives. Swimming also follows your gaze.', when: () => true, done: () => this.climbed > 16 },
      { id: 'surge', text: 'Hold [Shift] to surge.', when: () => true, done: () => this.surged > 1.1 },
      { id: 'hide', text: 'Lookouts only see so far down. Dive until the eye closes, then strike: blows from hiding land harder.', when: () => near(130), read: 6 },
      { id: 'strike', text: '[LMB] strikes toward the crosshair. The third blow in a row is a slam.', when: () => near(52), done: () => f('hit') },
      { id: 'steer', text: 'Keep [LMB] held and the arm goes where you look. Swing it hard to sweep a deck.', when: () => near(44) && f('hit'), done: () => this.steered > 1.3, read: 9, from: 1 },
      { id: 'block', text: 'Hold [Q] to block. Raise it just as a shot lands to send it back.', when: () => shots.live.some((s) => !s.reflected && s.pos.distanceTo(b.pos) < 48), done: () => f('blocked'), read: 10 },
      { id: 'catch', text: 'Press [RMB] when the ring round a shot turns bright, and an arm snatches it. [LMB] hurls it back.', when: () => !!grab.incoming && !grab.busy, done: () => f('caught'), read: 12, from: 2 },
      { id: 'maw', text: 'When [G] lights up beside a ship, face it and press. Your maw swallows what its guns send.', when: () => maw.ready && (f('blocked') || this.learned.has('block')) && shots.live.some((s) => !s.reflected && s.pos.distanceTo(b.pos) < 70), done: () => f('gulp'), read: 11 },
      { id: 'spit', text: 'Iron in the belly. [G] again spits it back at the ship you are facing.', when: () => maw.loaded, done: () => f('spat') },
      { id: 'powder', text: 'Red kegs on a deck are full of powder. Strike one, or pluck it off with [RMB] and throw it at somebody.', when: () => fleet.ships.some((s) => s.alive && s.kegs.length > 0 && s.pos.distanceTo(b.pos) < 80), done: () => f('blast'), read: 9, from: 1 },
      { id: 'seize', text: '[RMB] seizes what the brackets mark. Look up to lift, down to drown.', when: () => grab.candidate?.kind === 'ship' && f('hit'), done: () => f('latch:ship') },
      { id: 'hold', text: '[E] crushes the hull. [LMB] hurls a ship light enough to lift.', when: () => grab.holdingShip, done: () => f('crushed'), read: 7 },
      { id: 'slam', text: 'Two catches in your arms: [E] drives one into the other.', when: () => !!grab.anvil(grab.main), read: 7 },
      { id: 'heart', text: HEART, when: () => !!feast.offer || mosas.list.some((m) => m.heart && !m.gone && m.pos.distanceTo(b.pos) < 110), done: () => f('heart'), read: 24 },
      { id: 'wrestle', text: 'It tears your arms off one by one. Crush it with [E], or swing it into something hard.', when: () => !!grab.beast?.alive, read: 8 },
      { id: 'swing', text: 'What you hold goes where you look. Swing it into a rock, or into another hull.', when: () => bulky() && grab.canHurl, read: 9, from: 1 },
      { id: 'mast', text: 'Look at a mast of the ship you hold and press [E]. It comes out whole, and makes a fine club.', when: () => grab.holdingShip && f('crushed') && grab.main!.what.kind === 'ship' && grab.main!.what.ref.masts.some((m) => m.state === 'up'), done: () => f('uproot'), read: 10, from: 2 },
      { id: 'captain', text: 'The tall man at the wheel commands her. Strike him down, or pluck him off with [RMB], and she drifts.', when: () => fleet.ships.some((s) => s.alive && !!s.master && s.pos.distanceTo(b.pos) < 46) && b.depth < 12, done: () => f('captain'), read: 12, from: 2 },
      { id: 'rupture', text: 'Hold [F] to charge the Rupture. Let go to tear the sea open.', when: () => vitals.energy > 55 && f('sunk') && near(60), done: () => f('rupture'), from: 1 },
      { id: 'lines', text: 'A red line is a harpoon being aimed. Dodge with [X] or by tapping a direction twice.', when: () => f('aimed'), done: () => f('dodge'), read: 8 },
      { id: 'kegs', text: 'Powder kegs sink toward you. Seize one and throw it back.', when: () => f('keg'), done: () => f('latch:keg'), read: 8 },
      { id: 'feed', text: 'Wounded? Seize a swimmer with [RMB] and devour him with [E], or rest in the deep.', when: () => vitals.hp < vitals.max * 0.55 && crew.swimmers > 0, done: () => f('ate'), read: 9 },
      { id: 'beast', text: 'Strike a Mosasaurus as it charges to stun it. Then seize it.', when: () => mosas.list.some((m) => m.alive && m.pos.distanceTo(b.pos) < 100), done: () => f('counter') || f('latch:mosasaur'), read: 10 },
      { id: 'oak', text: 'Its flanks shrug off blows. Attack the keel, from below.', when: () => fleet.ships.some((s) => s.alive && s.cls.armor > 0.3 && s.pos.distanceTo(b.pos) < 110), read: 7, from: 1 },
      { id: 'breach', text: 'Surge straight up from the deep to breach. Land on something.', when: () => director.wave >= 2 && b.depth > 22 && near(70), done: () => f('slam'), read: 8, from: 2 },
      { id: 'veil', text: 'Lie still against the sea bed, a rock or a wreck, and your skin takes its colour. Come out striking.', when: () => awareness.cover.near > 0.6 && b.depth > 9 && !grab.busy, done: () => f('veil'), read: 11, from: 2 },
      { id: 'floor', text: 'Boulders, anchors, old guns: whatever lies on the sea bed can be torn up and thrown.', when: () => grab.candidate?.kind === 'debris' && grab.candidate.ref.sinks && b.depth > 14, done: () => f('latch:debris'), read: 10, from: 2 },
      { id: 'two', text: 'You have eight arms. With one thing held, look at another and press [RMB].', when: () => grab.holding && !!grab.candidate, done: () => grab.all.length > 1, read: 9, from: 3 },
      { id: 'shield', text: 'What hangs in your arms stops shot. Keep it between you and their guns.', when: () => bulky() && shots.live.some((s) => !s.reflected && s.pos.distanceTo(b.pos) < 70), read: 8, from: 3 },
      { id: 'gaze', text: '[R] locks your gaze on a target.', when: () => director.wave >= 2 && director.alive > 2, read: 5, from: 2 },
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
    this.swum = this.climbed = this.surged = this.steered = 0;
    this.quiet = 0;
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
    this.quiet = 0;
  }

  /** Text to show now, or an empty string. */
  step(dt: number): string {
    const b = this.ctx.kraken.body;
    this.swum += b.speed * dt;
    this.climbed += Math.abs(b.pos.y - this.lastY);
    this.lastY = b.pos.y;
    if (b.sprinting) this.surged += dt;
    if (this.ctx.sweep.active) this.steered += dt;
    this.quiet += dt;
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
        this.quiet = 0;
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
      if (t.from && (this.director.wave < t.from || this.quiet < BREATH)) continue;
      if (!t.when()) continue;
      this.now = t;
      this.t = 0;
      return t.text;
    }
    return '';
  }
}
