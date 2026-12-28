/** Score, combo and run statistics, driven entirely by events. */
import { Vector3 } from 'three';
import type { Ctx } from '../core/context';
import type { KillMethod } from '../core/events';
import { SHIPS, type ShipClassId } from '../enemies/shipClasses';

export const COMBO_WINDOW = 14;
const MAX_MULT = 5;

const LABEL: Record<KillMethod, string> = {
  strike: 'Smashed', rupture: 'Ruptured', crush: 'Crushed', drag: 'Dragged under', throw: 'Hurled', reflect: 'Return to sender', spit: 'Spat back',
  keg: 'Their own powder', breach: 'Breached', ram: 'Rammed', capsize: 'Capsized', mosasaur: 'Fed to the beast', friendly: 'Friendly fire',
  missile: 'Bombarded', club: 'Bludgeoned', slam: 'Slammed',
};
/** Anything cleverer than hitting it until it sinks. */
const STYLISH = new Set<KillMethod>(['drag', 'throw', 'reflect', 'spit', 'keg', 'breach', 'capsize', 'mosasaur', 'friendly', 'missile', 'club', 'slam']);

export interface RunStats {
  ships: number;
  mosas: number;
  overboard: number;
  devoured: number;
  parries: number;
  bestCombo: number;
  damage: number;
  seconds: number;
  methods: Partial<Record<KillMethod, number>>;
}

const blank = (): RunStats => ({ ships: 0, mosas: 0, overboard: 0, devoured: 0, parries: 0, bestCombo: 0, damage: 0, seconds: 0, methods: {} });

export class Score {
  total = 0;
  combo = 0;
  /** Seconds left before the combo lapses. */
  left = 0;
  stats: RunStats = blank();
  active = false;
  private splashN = 0;
  private splashT = 0;
  private readonly splashAt = new Vector3();

  constructor(private readonly ctx: Ctx) {
    const { events } = ctx;
    events.on('shipKilled', (e) => {
      if (!this.active) return;
      const cls = SHIPS[e.cls as ShipClassId];
      const ambush = e.method === 'strike' && ctx.awareness.canAmbush;
      this.stats.ships++;
      this.stats.methods[e.method] = (this.stats.methods[e.method] ?? 0) + 1;
      this.chain();
      const style = STYLISH.has(e.method) || ambush ? 1.25 : 1;
      this.add(cls.score * style, ambush ? 'Ambush' : LABEL[e.method], e.pos, 2);
    });
    events.on('mosaKilled', (e) => {
      if (!this.active) return;
      this.stats.mosas++;
      this.chain();
      this.add(e.alpha ? 2500 : 400, e.alpha ? 'Matriarch slain' : 'Mosasaurus slain', e.pos, 2);
    });
    events.on('crewOverboard', (e) => {
      if (!this.active) return;
      this.stats.overboard += e.count;
      if (!this.splashN) this.splashT = 0.6;
      this.splashN += e.count;
      this.splashAt.copy(e.pos);
    });
    events.on('devour', (e) => {
      if (!this.active) return;
      this.stats.devoured++;
      this.add(25, 'Devoured', e.pos, 0);
    });
    events.on('shipKnockdown', (e) => this.active && this.add(SHIPS[e.cls as ShipClassId].score * 0.15, 'Laid on her side', e.pos, 1));
    events.on('mastBreak', (e) => this.active && this.add(30, 'Dismasted', e.pos, 1));
    events.on('kegBlast', (e) => this.active && this.add(50, 'Powder lit', e.pos, 1));
    events.on('mosaStun', (e) => this.active && e.counter && this.add(60, 'Countered', e.pos, 1));
    events.on('guardBlock', (e) => {
      if (!this.active || !e.perfect) return;
      this.stats.parries++;
      this.add(20, 'Parried', e.pos, 0);
    });
    events.on('captainLost', (e) => this.active && this.add(60, 'Captain taken', e.pos, 1));
    events.on('gulp', (e) => this.active && this.add(15, 'Swallowed', e.pos, 0));
    events.on('heartEaten', (e) => this.active && this.add(200, e.restored ? 'A heart regrown' : 'Heart devoured', e.pos, 1));
    events.on('playerHit', (e) => {
      if (this.active) this.stats.damage += e.amount;
    });
    events.on('playerDeath', () => this.lapse());
    events.on('waveClear', (e) => {
      if (!this.active) return;
      this.add(e.bonus, 'Wave cleared', null, 2, 1);
      if (e.flawless) this.add(e.bonus, 'Untouched', null, 2, 1);
    });
  }

  get mult(): number {
    return Math.min(MAX_MULT, Math.max(1, this.combo));
  }

  reset(total = 0, stats?: Partial<RunStats>): void {
    this.total = total;
    this.stats = { ...blank(), ...stats, methods: { ...(stats?.methods ?? {}) } };
    this.combo = this.left = this.splashN = 0;
  }

  /** The way this run kills most often, for the epitaph. */
  get signature(): { method: KillMethod; label: string; count: number } | null {
    let best: { method: KillMethod; label: string; count: number } | null = null;
    for (const [m, n] of Object.entries(this.stats.methods) as [KillMethod, number][]) {
      if (!best || n > best.count) best = { method: m, label: LABEL[m], count: n };
    }
    return best;
  }

  step(dt: number): void {
    if (!this.active) return;
    this.stats.seconds += dt;
    if (this.combo > 0) {
      this.left -= dt;
      if (this.left <= 0) this.lapse();
    }
    if (this.splashN > 0) {
      this.splashT -= dt;
      if (this.splashT <= 0) {
        const n = this.splashN;
        this.splashN = 0;
        this.add(10 * n, n > 1 ? `${n} overboard` : 'Overboard', this.splashAt, 0);
      }
    }
  }

  private chain(): void {
    this.combo++;
    this.left = COMBO_WINDOW;
    this.stats.bestCombo = Math.max(this.stats.bestCombo, this.combo);
    this.ctx.events.emit('combo', { count: this.combo, mult: this.mult });
  }
  private lapse(): void {
    if (!this.combo) return;
    this.combo = 0;
    this.left = 0;
    this.ctx.events.emit('combo', { count: 0, mult: 1 });
  }

  private add(base: number, label: string, pos: Vector3 | null, tier: 0 | 1 | 2, mult = this.mult): void {
    const amount = Math.round((base * mult) / 5) * 5;
    this.total += amount;
    this.ctx.events.emit('score', { amount, label, pos: pos ? pos.clone() : null, tier });
  }
}
