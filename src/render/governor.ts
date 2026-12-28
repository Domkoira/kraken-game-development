/**
 * Keeps the frame rate honest. Resolution bends first because it is the cheapest thing to lose;
 * only when that is not enough does the quality profile step down. Fixed quality settings still
 * get resolution scaling, just less of it.
 */
import type { Settings } from '../core/settings';
import type { World } from '../world/world';
import { type Pipeline, PROFILES } from './pipeline';

const ORDER = ['low', 'medium', 'high'] as const;
const WINDOW = 40;

export class Governor {
  /** Smoothed frames per second, for the debug readout. */
  fps = 60;
  private level = 2;
  private readonly times: number[] = [];
  private span = 0;
  private cool = 1.5;
  private good = 0;
  private asked = '';
  /** Some browsers hold every page to 30 frames a second to save power. Lowering quality cannot help. */
  private capped = false;

  constructor(private readonly pipe: Pipeline, private readonly world: World, private readonly settings: Settings) {}

  apply(): void {
    const q = this.settings.quality;
    if (q === this.asked) return;
    this.asked = q;
    this.capped = false;
    this.use(q === 'auto' ? 2 : ORDER.indexOf(q));
    this.pipe.setScale(1);
  }

  private use(level: number): void {
    this.level = level;
    const p = PROFILES[ORDER[level]];
    this.pipe.thrifty = this.settings.quality === 'auto';
    this.pipe.setProfile(p);
    this.world.applyProfile(p);
    this.cool = 1.5;
    this.times.length = this.span = 0;
  }

  frame(dt: number): void {
    // Tab switches and debugger stops are not slowness.
    if (dt > 0.4) return;
    this.cool -= dt;
    this.times.push(dt);
    this.span += dt;
    // A slow machine must not have to suffer through a full window before it is helped.
    if (this.times.length < WINDOW && (this.span < 1.1 || this.times.length < 8)) return;
    const sorted = [...this.times].sort((a, b) => a - b);
    const mid = sorted[sorted.length >> 1];
    this.times.length = this.span = 0;
    this.fps += (1 / mid - this.fps) * 0.5;
    if (this.cool > 0) return;
    const s = this.pipe.scale;
    const floor = this.settings.quality === 'auto' ? 0.72 : 0.55;
    if (mid > (this.capped ? 1 / 25 : 1 / 48)) {
      this.good = 0;
      if (mid > 1 / 24 && !this.capped && this.settings.quality === 'auto' && this.level > 0) {
        // Far off the mark: trimming pixels would take too many steps.
        this.use(this.level - 1);
        this.pipe.setScale(Math.min(s, 0.9));
      } else if (s > floor + 0.01) this.pipe.setScale(Math.max(floor, s * Math.max(0.8, Math.sqrt(1 / 55 / mid))));
      else if (this.settings.quality === 'auto' && this.level > 0) {
        this.use(this.level - 1);
        this.pipe.setScale(0.9);
      } else if (this.level === 0 && s > 0.5) this.pipe.setScale(Math.max(0.5, s * 0.88));
      else if (!this.capped && mid > 1 / 31 && mid < 1 / 29) {
        // Everything is at its lowest and the clock has not moved: give the picture back.
        this.capped = true;
        this.use(this.settings.quality === 'auto' ? 2 : ORDER.indexOf(this.settings.quality));
        this.pipe.setScale(1);
      }
      this.cool = 0.8;
    } else if (mid < (this.capped ? 1 / 28 : 1 / 57) && s < 1) {
      // Climb slowly, so a quiet moment does not cause a stutter in the next fight.
      if (++this.good >= 5) {
        this.good = 0;
        this.pipe.setScale(Math.min(1, s * 1.07));
      }
    } else this.good = 0;
  }
}
