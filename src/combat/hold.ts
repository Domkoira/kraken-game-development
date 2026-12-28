/**
 * One thing in the Kraken's grip, and the arms that have it. Every catch, from a man to a man-o'-war, goes through
 * the same life: arms reach for it, suckers close, it is carried on the end of real, limited strength, and it is let
 * go of, thrown, crushed or eaten. What differs is how much it weighs and how hard it fights.
 */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import { clamp, easeInOut } from '../core/math';
import type { Pirate } from '../enemies/crew';
import type { Loose } from '../enemies/debris';
import type { Launcher } from '../enemies/harpoons';
import type { Mosa } from '../enemies/mosasaur';
import type { Keg } from '../enemies/powder';
import type { Mast, Ship } from '../enemies/ship';
import type { Shot } from '../enemies/shots';
import { outwardOf, poseCurve, rootOf } from '../player/poses';
import type { Tentacle } from '../player/tentacle';
import type { Grab } from './grab';

export type Catch =
  | { kind: 'crew'; ref: Pirate }
  | { kind: 'debris'; ref: Loose }
  /** A keg still lashed to a deck. Once in hand it is debris like any other. */
  | { kind: 'powder'; ref: Keg }
  | { kind: 'mosa'; ref: Mosa }
  | { kind: 'ship'; ref: Ship }
  /** A mast still standing. Pull hard enough and it is debris too. */
  | { kind: 'mast'; ref: Mast; ship: Ship }
  /** Iron plucked out of the air. */
  | { kind: 'shot'; ref: Shot }
  /** A harpoon caught by the shaft, with its rope still running back to the ship. */
  | { kind: 'rope'; ref: Launcher };

export interface Hand {
  arm: Tentacle;
  /** Its suckers are on. */
  on: boolean;
  /** Seconds since this arm was sent. */
  t: number;
  /** Where the tip set out from. */
  readonly from: Vector3;
  /** This arm's own place on the catch: a station along a hull, a vertebra, a turn round a boulder. */
  spot: number;
  /** Where the tip is stuck fast. */
  readonly tip: Vector3;
}

export type Phase = 'reach' | 'hold' | 'heave' | 'feed';

const O = new Vector3();
const pts = Array.from({ length: 4 }, () => new Vector3());

export abstract class Hold {
  abstract readonly what: Catch;
  phase: Phase = 'reach';
  /** Seconds in this phase. */
  t = 0;
  /** What is left of the hold on something that struggles, 1..0. */
  grip = 1;
  /** World position of the catch, for aiming arms and for the screen. */
  readonly at = new Vector3();
  readonly hands: Hand[] = [];
  /** Arms it takes to hold this firmly, to begin with, and at the very least. */
  want = 1;
  first = 1;
  least = 1;
  /** Seconds until another arm comes to help. */
  join = 0.8;
  /** How far to the right of the gaze it is carried, and where it is on the way to being carried. */
  lane = 0;
  slot = 0;
  /** Tightening of the coils after a squeeze, 1..0. */
  squeeze = 0;
  /** How long the arms may take to get there. */
  patience = 0.62;
  /** Set once it is over; the controller drops it. */
  over = false;
  /** Another catch this one is being driven into, for a moment. */
  mark: Hold | null = null;
  markT = 0;
  /** Seconds since that began. */
  get driven(): number {
    return 0.68 - this.markT;
  }

  constructor(protected readonly ctx: Ctx, protected readonly grab: Grab) {}

  /** Arms with their suckers on. */
  get on(): number {
    let n = 0;
    for (const h of this.hands) if (h.on) n++;
    return n;
  }
  /** Share of a firm hold, up to 1. */
  get firm(): number {
    return clamp(this.on / this.want, 0.2, 1);
  }
  get held(): boolean {
    return this.phase !== 'reach';
  }
  /** May be sent flying from here. */
  get throwable(): boolean {
    return true;
  }
  /** Movement multiplier from the load. */
  get slow(): number {
    return 1;
  }
  /** Half the room it takes up across the gaze, for carrying it beside something else. */
  get girth(): number {
    return 2.8;
  }
  /** Extra camera distance, so that it stays in frame. */
  get pull(): number {
    return 0;
  }

  /** Does it still exist, and may it still be held? */
  abstract valid(): boolean;
  /** Keep `at` on the catch. */
  abstract locate(): void;
  /** Has this arm got to it? */
  abstract reaches(h: Hand): boolean;
  /** The first suckers are on. False if it could not be taken after all. */
  abstract take(): boolean;
  /** Give a newly sent arm its place on the catch. */
  assign(h: Hand): void {
    h.spot = this.hands.length;
  }
  /** Another arm has got hold. */
  grasped(_h: Hand): void {}
  /** An arm is leaving. */
  parted(_h: Hand): void {}
  abstract carry(dt: number): void;
  /** Drawing back and letting fly. */
  abstract heave(dt: number): void;
  feed(_dt: number): void {
    this.phase = 'hold';
  }
  /** E: whatever is most brutal. Returns false if there is nothing to be done with it. */
  abstract savage(): boolean;
  /** Opened the grip. */
  abstract drop(): void;
  /** It got away by itself. */
  slip(): void {
    this.drop();
  }
  /** It is no longer there to be held: leave nothing of the grip behind. */
  loose(): void {}
  /** Pose one arm. */
  abstract pose(h: Hand, i: number): void;
  /** Name for the events. */
  get tag(): 'ship' | 'mosasaur' | 'crew' | 'debris' | 'keg' | 'mast' | 'shot' | 'rope' {
    const w = this.what;
    if (w.kind === 'mosa') return 'mosasaur';
    if (w.kind === 'powder' || (w.kind === 'debris' && w.ref.kind === 'keg')) return 'keg';
    return w.kind;
  }

  begin(p: Phase): void {
    this.phase = p;
    this.t = 0;
  }

  /** An arm on its way: straight for the catch, with a bow in it so that it comes round rather than through. */
  protected poseReach(h: Hand, to: Vector3, seconds = 0.2, stiff = 1000): void {
    const f = this.ctx.kraken.body, a = h.arm;
    rootOf(a, f, pts[0]);
    outwardOf(a, f, O);
    const u = easeInOut(h.t / seconds);
    pts[3].lerpVectors(h.from, to, u);
    pts[1].copy(pts[0]).addScaledVector(O, 4.5);
    pts[2].lerpVectors(pts[1], pts[3], 0.6).addScaledVector(O, 1.6);
    pts[2].y += 1.2;
    poseCurve(a, pts, stiff, stiff);
    a.track = 1;
  }
}
