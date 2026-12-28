/**
 * The tide of pirates. Ten authored waves, each built around one new problem, then an endless
 * mode assembled from a budget. Squads arrive when the sea has thinned out or patience has run
 * out, whichever is first, so a fast player is never left waiting and a slow one is not buried.
 */
import type { Ctx } from '../core/context';
import { clamp, lerp, RNG, rng } from '../core/math';
import type { Nerve } from '../core/settings';
import type { ShipClassId } from '../enemies/shipClasses';
import type { MoodName } from '../world/weather';

export type Unit = ShipClassId | 'mosa' | 'alpha';

export interface Squad {
  units: Unit[];
  /** Arrives once this many enemies or fewer are left... */
  when: number;
  /** ...or this many seconds after the previous squad. */
  after: number;
}

export interface WaveDef {
  title: string;
  subtitle: string;
  mood: MoodName;
  squads: Squad[];
}

export const FINAL_WAVE = 10;

const squad = (units: Unit[], when = 0, after = 0): Squad => ({ units, when, after });

export const WAVES: WaveDef[] = [
  {
    title: 'First Blood', subtitle: 'Cutters have strayed into your waters.', mood: 'golden',
    squads: [squad(['sloop', 'sloop']), squad(['sloop', 'sloop'], 1, 40)],
  },
  {
    title: 'The Bounty', subtitle: 'One of them must have lived to talk.', mood: 'golden',
    squads: [squad(['sloop', 'sloop']), squad(['brig', 'sloop'], 1, 34), squad(['brig', 'sloop'], 1, 38)],
  },
  {
    title: 'The Whalers', subtitle: 'Long ropes and barbed iron. Watch for the red line.', mood: 'trade',
    squads: [squad(['whaler', 'sloop', 'sloop']), squad(['brig', 'whaler'], 1, 38), squad(['brig', 'sloop', 'sloop'], 1, 40)],
  },
  {
    title: 'Old Teeth', subtitle: 'They have unchained something older than ships.', mood: 'trade',
    squads: [squad(['mosa', 'sloop']), squad(['brig', 'sloop', 'sloop'], 1, 34), squad(['mosa', 'whaler'], 1, 40)],
  },
  {
    title: 'Red Sails', subtitle: "A man-o'-war. Its flanks are oak. Its keel is not.", mood: 'crimson',
    squads: [squad(['warship', 'sloop']), squad(['brig', 'sloop', 'sloop'], 1, 40), squad(['brig', 'whaler', 'sloop'], 1, 44)],
  },
  {
    title: 'The Long Hunt', subtitle: 'They hunt in packs now.', mood: 'crimson',
    squads: [squad(['brig', 'whaler', 'sloop']), squad(['mosa', 'brig', 'sloop'], 1, 42), squad(['mosa', 'whaler', 'brig'], 2, 46)],
  },
  {
    title: 'The Drowning Hour', subtitle: 'The storm is yours. So is everything in it.', mood: 'storm',
    squads: [squad(['mosa', 'sloop', 'sloop', 'sloop']), squad(['mosa', 'brig', 'whaler'], 2, 44), squad(['warship', 'sloop', 'sloop'], 1, 48)],
  },
  {
    title: 'Thunder and Oak', subtitle: 'Every navy lends a gun.', mood: 'storm',
    squads: [squad(['warship', 'brig', 'sloop']), squad(['whaler', 'brig', 'sloop', 'sloop'], 1, 48), squad(['warship', 'warship', 'whaler'], 1, 52)],
  },
  {
    title: 'The Matriarch', subtitle: 'The mother of the pack has come up from the trench.', mood: 'moon',
    squads: [squad(['alpha']), squad(['whaler', 'brig', 'sloop'], 0, 36), squad(['mosa', 'whaler', 'sloop', 'sloop'], 1, 50)],
  },
  {
    title: 'The Dread Sovereign', subtitle: 'Their king has come to watch you die.', mood: 'blood',
    squads: [
      squad(['dread', 'sloop', 'sloop']), squad(['brig', 'whaler', 'sloop'], 1, 48), squad(['mosa', 'brig', 'sloop'], 1, 54),
      squad(['warship', 'sloop', 'sloop'], 1, 60), squad(['brig', 'whaler', 'mosa'], 1, 64),
    ],
  },
];

const COST: Record<Unit, number> = { sloop: 1, brig: 2, whaler: 2.4, mosa: 3, warship: 5, alpha: 9, dread: 12 };
const NAMES = ['No Quarter', 'Black Tide', 'Fresh Fools', 'The Price on Your Head', 'Salt and Splinters', 'Widowmakers', 'The Hungry Dark', 'Letters of Marque', 'Drowned Men Sail', 'What the Tide Brings'];
const LINES = ['They keep coming. Good.', 'The sea remembers every one of them.', 'Someone, somewhere, is still paying.', 'Your legend outgrows your shadow.', 'No chart shows this place any more.'];

/** Deterministic per wave number, so a retried endless wave is the same wave. */
export function endlessWave(n: number): WaveDef {
  const r = new RNG(9173 + n * 131);
  const over = n - FINAL_WAVE;
  let budget = 15 + over * 2;
  const units: Unit[] = [];
  if (over % 5 === 0) {
    const boss: Unit = over % 10 === 0 ? 'dread' : 'alpha';
    units.push(boss);
    budget -= COST[boss] * 0.7;
  }
  const pool: Unit[] = ['sloop', 'sloop', 'brig', 'brig', 'whaler', 'mosa', 'warship'];
  let mosas = 0;
  while (budget >= 1 && units.length < 18) {
    const u = pool[r.int(0, pool.length - 1)];
    if (COST[u] > budget || (u === 'mosa' && ++mosas > 3)) {
      budget -= 0.34;
      continue;
    }
    units.push(u);
    budget -= COST[u];
  }
  const squads: Squad[] = [];
  const size = clamp(3 + Math.floor(over / 4), 3, 5);
  for (let i = 0; i < units.length; i += size) squads.push(squad(units.slice(i, i + size), 1, i ? 40 : 0));
  const moods: MoodName[] = ['trade', 'crimson', 'storm', 'moon', 'blood', 'golden'];
  return { title: NAMES[n % NAMES.length], subtitle: LINES[n % LINES.length], mood: moods[over % moods.length], squads };
}

export const waveDef = (n: number): WaveDef => (n <= FINAL_WAVE ? WAVES[n - 1] : endlessWave(n));

const NERVE: Record<Nerve, { damage: number; hull: number; reload: number }> = {
  timid: { damage: 0.58, hull: 0.85, reload: 1.2 },
  bold: { damage: 0.9, hull: 1, reload: 1 },
  ruthless: { damage: 1.4, hull: 1.15, reload: 0.88 },
};

export class Director {
  private nerve: Nerve = 'bold';
  wave = 0;
  state: 'idle' | 'intro' | 'fight' | 'clear' = 'idle';
  /** Seconds in the current state. */
  t = 0;
  total = 0;
  /** What this wave's boss sails in with: less than 1 if it has beaten you before. */
  scar = 1;
  private queue: Squad[] = [];
  private since = 0;

  constructor(private readonly ctx: Ctx) {}

  get pending(): number {
    let n = 0;
    for (const s of this.queue) n += s.units.length;
    return n;
  }
  get alive(): number {
    return this.ctx.fleet.alive + this.ctx.mosas.alive;
  }
  get remaining(): number {
    return this.alive + this.pending;
  }
  /** Still to be dealt with, by kind, including those not yet on the horizon. */
  get counts(): { ships: number; beasts: number } {
    let ships = this.ctx.fleet.alive, beasts = this.ctx.mosas.alive;
    for (const s of this.queue) for (const u of s.units) if (u === 'mosa' || u === 'alpha') beasts++; else ships++;
    return { ships, beasts };
  }

  /** Strength left in this wave's boss: 0 once it is dead, null if there is none or it has yet to arrive. */
  get boss(): number | null {
    const b = this.ctx.fleet.boss ?? this.ctx.mosas.boss;
    if (b) return b.hp / b.maxHp;
    const led = (s: Squad): boolean => s.units.includes('dread') || s.units.includes('alpha');
    return waveDef(this.wave).squads.some(led) && !this.queue.some(led) ? 0 : null;
  }

  /** Takes effect at once for incoming damage, and for hulls from the next ship on. */
  setNerve(n: Nerve): void {
    this.nerve = n;
    if (this.wave) this.tune(this.wave);
  }

  stop(): void {
    this.state = 'idle';
    this.queue = [];
  }

  /** The last enemies of a wave: show where they are. */
  get late(): boolean {
    return this.state === 'fight' && !this.queue.length && this.alive <= 2;
  }

  begin(wave: number, seconds = 9, scar = 1): void {
    const { ctx } = this;
    const def = waveDef(wave);
    this.wave = wave;
    this.scar = scar;
    this.queue = def.squads.map((s) => ({ ...s, units: [...s.units] }));
    this.total = this.pending;
    this.state = 'intro';
    this.t = this.since = 0;
    this.tune(wave);
    ctx.vitals.taken = 0;
    ctx.world.weather.set(def.mood, seconds);
    let afloat = 0;
    for (const d of ctx.debris.items) if (!d.sinks) afloat++;
    if (afloat < 18) ctx.debris.scatter(9, 30, 120);
    ctx.debris.furnish();
    ctx.events.emit('waveStart', { wave, title: def.title, subtitle: def.subtitle });
  }

  /** Skill, not just numbers: crews aim better, reload faster and coordinate more as word spreads. */
  private tune(wave: number): void {
    const k = clamp((wave - 1) / (FINAL_WAVE - 1), 0, 1), over = Math.max(0, wave - FINAL_WAVE);
    const { tuning } = this.ctx;
    tuning.damage = lerp(0.9, 1.7, k) + Math.min(over * 0.07, 1.2);
    tuning.spread = lerp(1.5, 0.85, k) * Math.max(0.6, 1 - over * 0.03);
    tuning.reload = lerp(1.35, 0.88, k) * Math.max(0.65, 1 - over * 0.025);
    tuning.volleys = wave < 3 ? 1 : wave < 7 ? 2 : wave < 14 ? 3 : 4;
    tuning.hull = lerp(1, 1.75, k) + Math.min(over * 0.1, 2.2);
    tuning.hunt = lerp(0.8, 1.25, k) + Math.min(over * 0.04, 0.5);
    tuning.resist = lerp(0.65, 1.2, k) + Math.min(over * 0.03, 0.6);
    tuning.sight = lerp(8, 13, k) + Math.min(over * 0.3, 3);
    tuning.pots = wave > 1;
    // The first wave is for learning to hit things. The second is where you meet the red kegs, so its brigantines
    // always carry some. From then on they turn up now and then.
    tuning.powder = wave > 2 ? 1 : wave === 2 ? 3.4 : 0;
    const n = NERVE[this.nerve];
    tuning.damage *= n.damage;
    tuning.hull *= n.hull;
    tuning.reload *= n.reload;
    tuning.grim = this.nerve === 'ruthless';
  }

  step(dt: number): void {
    if (this.state === 'idle' || this.state === 'clear') {
      this.t += dt;
      return;
    }
    this.t += dt;
    this.since += dt;
    if (this.state === 'intro') {
      if (this.t < 1.6) return;
      this.send(this.queue.shift()!, true);
      this.state = 'fight';
      return;
    }
    const next = this.queue[0];
    if (next && (this.alive <= next.when || this.since > next.after)) {
      this.queue.shift();
      this.send(next, false);
      return;
    }
    if (!next && this.alive === 0) {
      this.state = 'clear';
      this.t = 0;
      const flawless = this.ctx.vitals.taken < 1;
      this.ctx.events.emit('waveClear', { wave: this.wave, bonus: 150 + this.wave * 100, flawless });
    }
  }

  private send(s: Squad, first: boolean): void {
    const { fleet, mosas, rig } = this.ctx;
    this.since = 0;
    // The first sails of a wave rise where you are looking. Later ones try to come up behind you.
    const base = first ? rig.yaw : rig.yaw + rng.sign() * rng.range(0.9, 2.4);
    // Ships of a squad sail together, close enough to cover each other. Beasts come from the flank.
    const ships = s.units.filter((u): u is ShipClassId => u !== 'mosa' && u !== 'alpha');
    ships.forEach((u, i) => {
      const s = fleet.arrive(u, base + (i - (ships.length - 1) / 2) * 0.19 + rng.range(-0.03, 0.03));
      if (s.cls.boss && this.scar < 1) s.limp(this.scar);
    });
    let side = rng.sign();
    for (const u of s.units) {
      if (u !== 'mosa' && u !== 'alpha') continue;
      const m = mosas.spawn(u === 'alpha', base + (ships.length ? side * rng.range(0.7, 1.2) : 0));
      if (m.alpha) m.hp *= this.scar;
      side = -side;
    }
  }
}
