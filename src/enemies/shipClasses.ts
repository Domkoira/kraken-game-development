/** Data for every hull in the pirate fleet. Behaviour differences come from numbers, not subclasses. */

export type ShipClassId = 'sloop' | 'brig' | 'whaler' | 'warship' | 'dread';

export interface ShipPalette {
  bottom: number;
  hull: number;
  band: number;
  trim: number;
  deck: number;
  sail: number;
  sail2: number;
  glow: number;
  coat: number[];
}

export interface ShipClass {
  id: ShipClassId;
  name: string;
  length: number;
  beam: number;
  /** Keel to deck. */
  height: number;
  draft: number;
  mass: number;
  hp: number;
  /** Fraction of hull damage ignored above the waterline. Blows to the keel bypass it. */
  armor: number;
  speed: number;
  accel: number;
  /** Maximum yaw rate, rad/s. */
  turn: number;
  guns: number;
  gunDecks: number;
  crew: number;
  /** Hands below decks who replace the lost. */
  below: number;
  masts: { t: number; h: number }[];
  harpoons: ('bow' | 'stern')[];
  /** Size of the powder charge rolled onto anything lurking below. 0 for none. */
  kegs: number;
  mortar: boolean;
  range: number;
  /** Distance the captain tries to hold. */
  standoff: number;
  reload: number;
  spread: number;
  shot: number;
  score: number;
  /** How hard the crew fights a grapple: grip lost per second. */
  resist: number;
  boss: boolean;
  flag: 0 | 1 | 2;
  pal: ShipPalette;
}

export const SHIPS: Record<ShipClassId, ShipClass> = {
  /** Fast, fragile, everywhere. */
  sloop: {
    id: 'sloop', name: 'Cutter', length: 17, beam: 5.8, height: 3.5, draft: 1.55, mass: 40, hp: 105, armor: 0,
    speed: 11, accel: 4.2, turn: 0.85, guns: 2, gunDecks: 1, crew: 6, below: 0, masts: [{ t: 0.56, h: 14.5 }], harpoons: [],
    kegs: 0.6, mortar: false, range: 96, standoff: 38, reload: 3.7, spread: 0.075, shot: 7, score: 100, resist: 36,
    boss: false, flag: 0,
    pal: { bottom: 0x3c4a4a, hull: 0xa8763f, band: 0xd9b878, trim: 0x5a3a20, deck: 0xc9a672, sail: 0xf1e6cb, sail2: 0xe3d2ac, glow: 0xffb45c, coat: [0xb5463c, 0x3f6d8c, 0xd8cfae, 0x6b7a3a] },
  },
  /** The honest workhorse: balanced speed and broadside. */
  brig: {
    id: 'brig', name: 'Brigantine', length: 28, beam: 8.6, height: 5.4, draft: 2.45, mass: 135, hp: 360, armor: 0.1,
    speed: 8.2, accel: 2.6, turn: 0.46, guns: 4, gunDecks: 1, crew: 11, below: 4, masts: [{ t: 0.3, h: 19 }, { t: 0.67, h: 21 }], harpoons: [],
    kegs: 1, mortar: false, range: 112, standoff: 46, reload: 4.5, spread: 0.055, shot: 7.5, score: 250, resist: 30,
    boss: false, flag: 0,
    pal: { bottom: 0x4a2620, hull: 0x7a4226, band: 0xe0a83e, trim: 0x2c1a14, deck: 0xb58d5e, sail: 0xf0e2c4, sail2: 0xb8392f, glow: 0xffa84a, coat: [0x9c2f2a, 0x2f4a6b, 0xe0c878, 0x3a3a3a] },
  },
  /** Built to hunt leviathans. Few guns, one very large harpoon. */
  whaler: {
    id: 'whaler', name: 'Whaler', length: 25, beam: 7.8, height: 5.1, draft: 2.3, mass: 112, hp: 310, armor: 0.05,
    speed: 9, accel: 3, turn: 0.56, guns: 2, gunDecks: 1, crew: 9, below: 4, masts: [{ t: 0.32, h: 18 }, { t: 0.62, h: 19 }], harpoons: ['bow'],
    kegs: 0.6, mortar: false, range: 104, standoff: 44, reload: 4.6, spread: 0.06, shot: 7, score: 300, resist: 28,
    boss: false, flag: 1,
    pal: { bottom: 0x1f3238, hull: 0x46626a, band: 0xd8dccf, trim: 0x1b2a30, deck: 0x9aa08e, sail: 0x3f7f86, sail2: 0x2d646c, glow: 0x9fe8d8, coat: [0x2f5a63, 0xe4e0d0, 0x6a4a3a, 0x24363c] },
  },
  /** Floating fortress. */
  warship: {
    id: 'warship', name: "Man-o'-War", length: 44, beam: 12.4, height: 8.4, draft: 4, mass: 420, hp: 1200, armor: 0.32,
    speed: 5.8, accel: 1.4, turn: 0.22, guns: 9, gunDecks: 2, crew: 18, below: 14, masts: [{ t: 0.2, h: 23 }, { t: 0.5, h: 29 }, { t: 0.77, h: 25 }],
    harpoons: ['bow'], kegs: 1, mortar: false, range: 132, standoff: 54, reload: 5.4, spread: 0.05, shot: 7, score: 800, resist: 38,
    boss: false, flag: 0,
    pal: { bottom: 0x2a1a18, hull: 0x2e2622, band: 0xd8a53a, trim: 0x8c1f1c, deck: 0xa27c50, sail: 0xa5241f, sail2: 0x84181a, glow: 0xffb347, coat: [0x8c1f1c, 0x1f2a44, 0xd8a53a, 0x2a2a2a] },
  },
  /** The dread fleet's flagship. */
  dread: {
    id: 'dread', name: 'The Dread Sovereign', length: 58, beam: 15.4, height: 10.8, draft: 5, mass: 900, hp: 3300, armor: 0.38,
    speed: 5, accel: 1.1, turn: 0.17, guns: 11, gunDecks: 2, crew: 26, below: 48, masts: [{ t: 0.19, h: 28 }, { t: 0.49, h: 36 }, { t: 0.76, h: 31 }],
    harpoons: ['bow', 'stern'], kegs: 1.15, mortar: true, range: 145, standoff: 58, reload: 5.2, spread: 0.045, shot: 8, score: 5000, resist: 44,
    boss: true, flag: 2,
    pal: { bottom: 0x1c0d10, hull: 0x191416, band: 0x7a1418, trim: 0xb08a3a, deck: 0x6e5a48, sail: 0x17131a, sail2: 0x5e0d14, glow: 0x7dffc0, coat: [0x5e0d14, 0x1a1a22, 0x7a6a4a, 0x2a1a2a] },
  },
};
