/** Persisted player settings, high score and run checkpoint. Storage may be unavailable; never throw. */

export type Quality = 'auto' | 'low' | 'medium' | 'high';
export type Nerve = 'timid' | 'bold' | 'ruthless';

export interface Settings {
  master: number;
  sfx: number;
  music: number;
  sensitivity: number;
  invertY: boolean;
  shake: number;
  cameraDistance: number;
  quality: Quality;
  hints: boolean;
  /** Difficulty: how hard the pirates hit and how much punishment they take. */
  nerve: Nerve;
}

/** The system asks for less motion: start with a much steadier lens. Players can still turn it up. */
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const DEFAULT_SETTINGS: Settings = {
  master: 0.8,
  sfx: 0.9,
  music: 0.6,
  sensitivity: 1,
  invertY: false,
  shake: CALM ? 0.3 : 1,
  cameraDistance: 1,
  quality: 'auto',
  hints: true,
  nerve: 'bold',
};

export interface BestRun {
  score: number;
  wave: number;
  victory: boolean;
}

/** Everything needed to resume a run at the start of a wave. */
export interface Checkpoint {
  wave: number;
  score: number;
  hearts: number;
  health: number;
  energy: number;
  upgrades: Record<string, number>;
  endless: boolean;
  stats: Record<string, number>;
  /** The last try at this wave ended the run. One more evolution is due before the next. */
  owed?: boolean;
  /** Share of its strength this wave's boss has got back since it last beat you. */
  scar?: number;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or sandboxed frame: play on without persistence */
  }
}

const K_SETTINGS = 'kraken.settings.v1';
const K_BEST = 'kraken.best.v1';
const K_RUN = 'kraken.run.v1';

export const loadSettings = (): Settings => ({ ...DEFAULT_SETTINGS, ...(read<Partial<Settings>>(K_SETTINGS) ?? {}) });
export const saveSettings = (s: Settings): void => write(K_SETTINGS, s);
export const loadBest = (): BestRun | null => read<BestRun>(K_BEST);
export const saveBest = (b: BestRun): void => write(K_BEST, b);
export const loadCheckpoint = (): Checkpoint | null => read<Checkpoint>(K_RUN);
export const saveCheckpoint = (c: Checkpoint | null): void => write(K_RUN, c);
