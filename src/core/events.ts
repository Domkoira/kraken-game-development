/**
 * Typed publish/subscribe bus. Combat and AI systems announce what happened; audio, effects,
 * score, HUD and hints react. Neither side needs to know about the other.
 */
import type { Vector3 } from 'three';

export type DamageSource = 'cannon' | 'harpoon' | 'bite' | 'keg' | 'ram' | 'mortar' | 'musket';
export type KillMethod =
  | 'strike' | 'rupture' | 'crush' | 'drag' | 'throw' | 'reflect' | 'spit' | 'keg' | 'breach' | 'ram' | 'capsize' | 'mosasaur' | 'friendly';

export interface GameEvents {
  strikeSwing: { pos: Vector3; heavy: boolean };
  strikeHit: { pos: Vector3; heavy: boolean; kind: 'ship' | 'mosasaur' | 'crew' | 'debris' | 'mast' | 'cannon'; damage: number; ambush: boolean };
  strikeWhiff: { pos: Vector3 };
  grabReach: { pos: Vector3 };
  grabLatch: { pos: Vector3; kind: 'ship' | 'mosasaur' | 'crew' | 'debris' | 'keg' };
  grabRelease: { pos: Vector3; thrown: boolean; kind: string };
  grabWhiff: { pos: Vector3 };
  gripLost: { pos: Vector3 };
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
  mortarFire: { pos: Vector3 };
  shipHit: { pos: Vector3; amount: number; heavy: boolean };
  shipCreak: { pos: Vector3; power: number };
  mastBreak: { pos: Vector3 };
  cannonBreak: { pos: Vector3 };
  /** Rolled onto her beam ends, but big enough to fight her way back up. */
  shipKnockdown: { pos: Vector3; cls: string };
  shipKilled: { pos: Vector3; cls: string; method: KillMethod; boss: boolean };
  shipSunkFully: { pos: Vector3 };
  shipCollision: { pos: Vector3; speed: number };
  /** Thrown into the air by a blow. Where they come down is another matter. */
  crewFlung: { pos: Vector3; count: number };
  crewOverboard: { pos: Vector3; count: number };
  crewScream: { pos: Vector3 };
  mosaRoar: { pos: Vector3; alpha: boolean };
  mosaTelegraph: { pos: Vector3; alpha: boolean };
  mosaBite: { pos: Vector3; hit: boolean };
  mosaStun: { pos: Vector3; counter: boolean };
  mosaHurt: { pos: Vector3 };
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
