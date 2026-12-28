/**
 * Evolution. Stats are a pure function of upgrade levels, so nothing can drift: loading a
 * checkpoint, retrying a wave and picking a card all go through `derive`.
 */
import type { RNG } from '../core/math';
import type { MoveStats } from '../player/body';

export interface Stats extends MoveStats {
  strike: number;
  /** Multiplies swing speed. */
  haste: number;
  reach: number;
  maxHp: number;
  regen: number;
  energyRegen: number;
  energyGain: number;
  chargeSpeed: number;
  ruptureRadius: number;
  rupturePower: number;
  /** 1 when the vortex wounds and drags harder while charging. */
  maelstrom: number;
  gripForce: number;
  gripLevel: number;
  /** Multiplies how fast crews loosen your hold. */
  gripDrain: number;
  crush: number;
  throwPower: number;
  guardMax: number;
  /** Fraction of blocked damage that never lands. */
  guardReduce: number;
  perfect: number;
  reflectPower: number;
  ram: number;
  breach: number;
  stealth: number;
  ambush: number;
  ink: number;
  devour: number;
  frenzy: number;
  hearts: number;
  /** The maw: how many shots it holds, seconds to cool, how far it pulls, how hard it spits. */
  mawCap: number;
  mawCooldown: number;
  mawReach: number;
  mawPower: number;
}

export type UpgradeId =
  | 'limbs' | 'jet' | 'mantle' | 'well' | 'suckers' | 'chitin'
  | 'ink' | 'appetite' | 'gullet' | 'leviathan' | 'heart' | 'maelstrom' | 'frenzy' | 'shadow';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  /** What the next level does; index is the current level. */
  levels: string[];
  flavor: string;
  unique: boolean;
  /** Earliest wave that may offer it. */
  from: number;
}

export const UPGRADES: UpgradeDef[] = [
  {
    id: 'limbs', name: 'Crushing Limbs', unique: false, from: 1, flavor: 'Eight arms. No bones to break.',
    levels: ['Strikes deal +25% damage.', '+25% damage, longer reach.', '+25% damage, faster swings.', '+30% damage.'],
  },
  {
    id: 'jet', name: 'Jet Siphon', unique: false, from: 1, flavor: 'The sea steps aside.',
    levels: ['Swim 12% faster. Dodges recharge sooner.', '+12% speed and a third dodge.', '+12% speed. Ramming hulls hurts them more.'],
  },
  {
    id: 'mantle', name: 'Titan Mantle', unique: false, from: 1, flavor: 'Scar over scar over scar.',
    levels: ['+30 maximum health.', '+30 health. Wounds close faster.', '+40 health.'],
  },
  {
    id: 'well', name: 'Abyssal Wellspring', unique: false, from: 1, flavor: 'Something down there feeds you.',
    levels: ['Energy builds 30% faster. Rupture charges faster.', 'Energy +30%. Wider Rupture.', 'Energy +30%. Rupture hits 35% harder.'],
  },
  {
    id: 'suckers', name: 'Iron Suckers', unique: false, from: 1, flavor: 'What it holds, it keeps.',
    levels: ['Grip strength +45%. Crews break free slower.', 'Strong enough to lift a brigantine.', "Strong enough to hurl a man-o'-war. Throws hit 40% harder."],
  },
  {
    id: 'chitin', name: 'Chitin Guard', unique: false, from: 1, flavor: 'Iron rings against it and falls.',
    levels: ['Guard lasts 40% longer and blocks more.', 'Wider timing for perfect blocks.', 'Returned cannonballs hit twice as hard.'],
  },
  {
    id: 'ink', name: 'Ink Veil', unique: true, from: 2, flavor: 'Now you see it.',
    levels: ['Dodging releases ink: gunners lose sight of you.'],
  },
  {
    id: 'appetite', name: "Predator's Appetite", unique: true, from: 2, flavor: 'They taste of tar and rum.',
    levels: ['Devoured pirates heal twice as much and feed your energy.'],
  },
  {
    id: 'gullet', name: 'Furnace Gullet', unique: true, from: 2, flavor: 'Iron in, fire out.',
    levels: ['The maw holds five shots, cools a third sooner, and spits 40% harder.'],
  },
  {
    id: 'leviathan', name: 'Leviathan Leap', unique: true, from: 2, flavor: 'For a moment there is no sky.',
    levels: ['Breach slams strike a far wider area for double damage.'],
  },
  {
    id: 'shadow', name: 'Shadow of the Deep', unique: true, from: 2, flavor: 'The lookout said nothing. He saw nothing.',
    levels: ['Lookouts notice you later, your skin hides you sooner, and blows from hiding deal double damage.'],
  },
  {
    id: 'heart', name: 'Fourth Heart', unique: true, from: 4, flavor: 'Three was never enough.',
    levels: ['Gain one more heart, now and at full strength.'],
  },
  {
    id: 'maelstrom', name: 'Maelstrom', unique: true, from: 3, flavor: 'All waters lead to you.',
    levels: ['Charging the Rupture drags ships in and tears at their hulls.'],
  },
  {
    id: 'frenzy', name: 'Feeding Frenzy', unique: true, from: 3, flavor: 'Blood calls to blood.',
    levels: ['Kills quicken your arms for 8 seconds.'],
  },
];

export const upgradeById = (id: UpgradeId): UpgradeDef => UPGRADES.find((u) => u.id === id)!;

export type Levels = Partial<Record<UpgradeId, number>>;

const within = (l: Levels, wave: number): UpgradeDef[] => UPGRADES.filter((u) => (l[u.id] ?? 0) < u.levels.length && wave >= u.from);

/** Is there anything left to become? */
export const canGrow = (l: Levels, wave: number): boolean => within(l, wave).length > 0;

/** Up to three different cards. At most one unique, so there is always a dependable choice. */
export function offer(l: Levels, wave: number, r: RNG): UpgradeDef[] {
  const open = within(l, wave);
  const base = r.shuffle(open.filter((u) => !u.unique)), rare = r.shuffle(open.filter((u) => u.unique));
  const out: UpgradeDef[] = [];
  if (rare.length && (r.chance(0.72) || base.length < 3)) out.push(rare.shift()!);
  while (out.length < 3 && base.length) out.push(base.shift()!);
  while (out.length < 3 && rare.length) out.push(rare.shift()!);
  return r.shuffle(out);
}

export function derive(l: Levels): Stats {
  const v = (id: UpgradeId): number => l[id] ?? 0;
  const limbs = v('limbs'), jet = v('jet'), mantle = v('mantle'), well = v('well'), suck = v('suckers'), chitin = v('chitin');
  return {
    swim: 1 + jet * 0.12,
    sprint: 1,
    dodgeCharges: jet >= 2 ? 3 : 2,
    dodgeRegen: 1.7 - jet * 0.22,
    strike: 1 + limbs * 0.25 + (limbs >= 4 ? 0.05 : 0),
    haste: limbs >= 3 ? 1.16 : 1,
    reach: limbs >= 2 ? 1.14 : 1,
    maxHp: 100 + Math.min(mantle, 2) * 30 + (mantle >= 3 ? 40 : 0),
    regen: mantle >= 2 ? 1.7 : 1,
    energyRegen: 1 + well * 0.3,
    energyGain: 1 + well * 0.3,
    chargeSpeed: 1 + Math.min(well, 1) * 0.25,
    ruptureRadius: well >= 2 ? 1.22 : 1,
    rupturePower: well >= 3 ? 1.35 : 1,
    maelstrom: v('maelstrom'),
    gripForce: [950, 1400, 2700, 6200][suck],
    gripLevel: suck,
    gripDrain: [1, 0.72, 0.56, 0.42][suck],
    crush: 1 + suck * 0.3,
    throwPower: suck >= 3 ? 1.4 : 1,
    guardMax: chitin >= 1 ? 140 : 100,
    guardReduce: chitin >= 1 ? 0.88 : 0.8,
    perfect: chitin >= 2 ? 0.38 : 0.27,
    reflectPower: chitin >= 3 ? 2 : 1,
    ram: jet >= 3 ? 1.6 : 1,
    breach: v('leviathan') ? 2 : 1,
    stealth: v('shadow'),
    ambush: v('shadow') ? 2 : 1.6,
    ink: v('ink'),
    devour: v('appetite') ? 2 : 1,
    frenzy: v('frenzy'),
    hearts: 3 + v('heart'),
    mawCap: v('gullet') ? 5 : 3,
    mawCooldown: v('gullet') ? 6 : 9,
    mawReach: v('gullet') ? 21 : 17,
    mawPower: v('gullet') ? 1.4 : 1,
  };
}
