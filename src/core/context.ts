/**
 * Everything a gameplay system may touch, wired once by game.ts. Systems hold a reference to this
 * and import each other only as types, so there are no runtime cycles.
 */
import type { CameraRig } from '../camera/cameraRig';
import type { Feast } from '../combat/feast';
import type { Focus } from '../combat/focus';
import type { Grab } from '../combat/grab';
import type { Guard } from '../combat/guard';
import type { Maw } from '../combat/maw';
import type { Rupture } from '../combat/rupture';
import type { Strike } from '../combat/strike';
import type { Sweep } from '../combat/sweep';
import type { Vitals } from '../combat/vitals';
import type { Awareness } from '../enemies/awareness';
import type { Crew } from '../enemies/crew';
import type { Debris } from '../enemies/debris';
import type { Fleet } from '../enemies/fleet';
import type { Harpoons } from '../enemies/harpoons';
import type { MosaPack } from '../enemies/mosasaur';
import type { Powder } from '../enemies/powder';
import type { Shots } from '../enemies/shots';
import type { Effects } from '../fx/effects';
import type { Trails } from '../fx/trails';
import type { Kraken } from '../player/kraken';
import type { Stats } from '../systems/upgrades';
import type { World } from '../world/world';
import type { EventBus } from './events';

/** Difficulty knobs, set by the wave director. 1 is the reference value for each. */
export interface Tuning {
  damage: number;
  /** Multiplies aim error: above 1 is sloppier. */
  spread: number;
  /** Multiplies reload time: above 1 is slower. */
  reload: number;
  /** How many ships may open a broadside within the same short window. */
  volleys: number;
  hull: number;
  /** Mosasaurus aggression: shorter gaps between charges. */
  hunt: number;
  /** How hard crews fight a grapple. */
  resist: number;
  /** How far down lookouts can see, in metres. */
  sight: number;
  /** Whether even the cutters have learned to roll powder over the side. */
  pots: boolean;
  /** Whether these pirates have given up every last scruple, and hung the proof of it on their ships. */
  grim: boolean;
  /** Multiplies the odds that a ship carries powder kegs on deck. 0 for none. */
  powder: number;
}

export interface Ctx {
  events: EventBus;
  world: World;
  fx: Effects;
  trails: Trails;
  rig: CameraRig;
  kraken: Kraken;
  vitals: Vitals;
  stats: Stats;
  awareness: Awareness;
  fleet: Fleet;
  crew: Crew;
  debris: Debris;
  powder: Powder;
  shots: Shots;
  harpoons: Harpoons;
  mosas: MosaPack;
  strike: Strike;
  sweep: Sweep;
  feast: Feast;
  grab: Grab;
  guard: Guard;
  rupture: Rupture;
  maw: Maw;
  focus: Focus;
  tuning: Tuning;
  /** Freeze the simulation for a beat on impact. */
  hitstop(seconds: number): void;
  /** Cinematic slow motion. */
  slowmo(factor: number, seconds: number): void;
}
