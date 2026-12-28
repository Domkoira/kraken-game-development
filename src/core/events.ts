/**
 * Typed publish/subscribe bus. Combat and AI systems announce what happened; audio, effects,
 * score, HUD and hints react. Neither side needs to know about the other.
 */
import type { Vector3 } from 'three';

export type DamageSource = 'cannon' | 'harpoon' | 'bite' | 'keg' | 'ram' | 'mortar' | 'musket';
export type KillMethod =
  | 'strike' | 'rupture' | 'crush' | 'drag' | 'throw' | 'reflect' | 'spit' | 'keg' | 'breach' | 'ram' | 'capsize' | 'mosasaur' | 'friendly'
  /** Hit by something the Kraken threw, beaten with something it held, or slammed into stone, sea floor or another hull while held. */
  | 'missile' | 'club' | 'slam';

export interface GameEvents {
  strikeSwing: { pos: Vector3; heavy: boolean };
  /** The skin has taken on its surroundings, or given them up. */
  veil: { pos: Vector3; on: boolean; ground: 'sand' | 'rock' | 'dark' | 'wreck' };
  strikeHit: { pos: Vector3; heavy: boolean; kind: 'ship' | 'mosasaur' | 'crew' | 'debris' | 'mast' | 'cannon'; damage: number; ambush: boolean };
  strikeWhiff: { pos: Vector3 };
  grabReach: { pos: Vector3 };
  grabLatch: { pos: Vector3; kind: 'ship' | 'mosasaur' | 'crew' | 'debris' | 'keg' | 'mast' | 'shot' | 'rope' };
  /** One more arm closes on something already held. */
  grip: { pos: Vector3; kind: string };
  /** Drawing back to throw something, and letting it go. Tonnes. */
  heave: { pos: Vector3; mass: number };
  grabRelease: { pos: Vector3; thrown: boolean; kind: string; mass: number };
  grabWhiff: { pos: Vector3 };
  gripLost: { pos: Vector3 };
  /** A struggling beast has wrenched one arm off. With the neck free, it can bite. */
  armTorn: { pos: Vector3; neck: boolean };
  /** Lifted out of the sea bed. */
  unearth: { pos: Vector3; stuff: 'wood' | 'stone' | 'iron'; mass: number };
  /** A mast torn out of its ship, whole. */
  uproot: { pos: Vector3; size: number };
  /** Iron plucked out of the air. */
  catchShot: { pos: Vector3; kind: 'shot' | 'harpoon' };
  crush: { pos: Vector3 };
  devour: { pos: Vector3; heal: number };
  guardUp: Record<string, never>;
  guardBlock: { pos: Vector3; perfect: boolean };
  guardBreak: { pos: Vector3 };
  chargeStart: Record<string, never>;
  chargeStage: { stage: number };
  chargeCancel: Record<string, never>;
  rupture: { pos: Vector3; power: number; radius: number };
  /** The maw: opened, a shot swallowed, closed on nothing, not ready yet, spat, struck home. */
  mawOpen: { pos: Vector3 };
  gulp: { pos: Vector3; count: number };
  mawMiss: Record<string, never>;
  mawBusy: Record<string, never>;
  spit: { pos: Vector3; dir: Vector3; left: number };
  spitHit: { pos: Vector3; damage: number };
  dodge: { pos: Vector3; dir: Vector3 };
  /** One pull of the arms, while swimming. `power` 0..1. */
  stroke: { pos: Vector3; dir: Vector3; power: number };
  /** The Kraken has run into the sea floor or a rock. */
  bodyImpact: { pos: Vector3; dir: Vector3; speed: number; stone: boolean };
  breachLeap: { pos: Vector3 };
  breachSlam: { pos: Vector3; power: number };
  waterCross: { pos: Vector3; speed: number; up: boolean };
  playerHit: { amount: number; from: Vector3; source: DamageSource; blocked: boolean };
  playerDeath: { livesLeft: number };
  playerRespawn: Record<string, never>;
  harpoonWarn: { pos: Vector3; id: number };
  harpoonFire: { pos: Vector3 };
  harpoonAttach: { pos: Vector3 };
  harpoonBreak: { pos: Vector3; counter: boolean };
  cannonFire: { pos: Vector3; dir: Vector3; big: boolean };
  cannonSplash: { pos: Vector3 };
  musket: { pos: Vector3 };
  volleyWarn: { pos: Vector3; big: boolean };
  explosion: { pos: Vector3; size: number; under: boolean };
  kegDrop: { pos: Vector3 };
  /** Powder on a ship's deck: its fuse has caught, and it has gone up. */
  kegLit: { pos: Vector3; fuse: number };
  kegBlast: { pos: Vector3; cls: string };
  /** Something loose and solid hit something else. */
  knock: { pos: Vector3; stuff: 'wood' | 'stone' | 'iron'; power: number };
  mortarFire: { pos: Vector3 };
  shipHit: { pos: Vector3; amount: number; heavy: boolean };
  shipCreak: { pos: Vector3; power: number };
  mastBreak: { pos: Vector3 };
  cannonBreak: { pos: Vector3 };
  /** Rolled onto her beam ends, but big enough to fight her way back up. */
  shipKnockdown: { pos: Vector3; cls: string };
  shipKilled: { pos: Vector3; cls: string; method: KillMethod; boss: boolean };
  /** The slow part of a sinking: 1 broken, 2 opening up, 3 flooding, 4 settling, listing and trimming. `size` 0..1. */
  shipDying: { pos: Vector3; stage: number; size: number };
  /** A run of planks springs open. */
  shipSeam: { pos: Vector3; power: number; size: number };
  /** What is left of the hull breaks up. */
  shipCollapse: { pos: Vector3; size: number };
  /** The sea closes over the last of her. */
  shipSunkFully: { pos: Vector3; size: number };
  shipCollision: { pos: Vector3; speed: number };
  /** Thrown into the air by a blow. Where they come down is another matter. */
  crewFlung: { pos: Vector3; count: number };
  crewOverboard: { pos: Vector3; count: number };
  /** A man cries out, for a reason. `who` 0..1 is his voice: the same man always sounds like himself. */
  crewVoice: { pos: Vector3; cry: Cry; who: number };
  crewThrown: { pos: Vector3 };
  /** A ship has lost the man at her wheel. */
  captainLost: { pos: Vector3; cls: string };
  mosaRoar: { pos: Vector3; alpha: boolean };
  mosaTelegraph: { pos: Vector3; alpha: boolean };
  mosaBite: { pos: Vector3; hit: boolean };
  mosaTail: { pos: Vector3; hit: boolean };
  mosaStun: { pos: Vector3; counter: boolean };
  mosaHurt: { pos: Vector3 };
  /** Fighting the arms that hold it. */
  mosaStruggle: { pos: Vector3; alpha: boolean; power: number };
  /** Pulling at its ribs, for the nth time. Then the heart torn out, and eaten. `restored` when that mended one of yours. */
  heartTug: { pos: Vector3; n: number };
  heartTorn: { pos: Vector3 };
  heartEaten: { pos: Vector3; restored: boolean };
  mosaKilled: { pos: Vector3; alpha: boolean; method: KillMethod };
  score: { amount: number; label: string; pos: Vector3 | null; tier: 0 | 1 | 2 };
  combo: { count: number; mult: number };
  waveStart: { wave: number; title: string; subtitle: string };
  waveClear: { wave: number; bonus: number; flawless: boolean };
  upgradeTaken: { id: string };
  thunder: { near: number };
  lowEnergy: Record<string, never>;
  ui: { kind: 'hover' | 'click' | 'back' | 'start' | 'card' };
}

type Handler<T> = (e: T) => void;

/** What a man has to cry out about. */
export type Cry = 'grabbed' | 'thrown' | 'fall' | 'panic' | 'alarm' | 'hurt' | 'strain' | 'drown' | 'gasp';

export class EventBus {
  private map = new Map<keyof GameEvents, Handler<never>[]>();

  on<K extends keyof GameEvents>(type: K, fn: Handler<GameEvents[K]>): void {
    const list = this.map.get(type);
    if (list) list.push(fn as Handler<never>);
    else this.map.set(type, [fn as Handler<never>]);
  }

  emit<K extends keyof GameEvents>(type: K, e: GameEvents[K]): void {
    const list = this.map.get(type);
    if (!list) return;
    for (let i = 0; i < list.length; i++) (list[i] as Handler<GameEvents[K]>)(e);
  }
}
