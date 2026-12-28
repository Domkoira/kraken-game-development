/**
 * Keyboard + mouse input. Actions are polled by the simulation; edges are latched per frame so a
 * tap shorter than a frame is never lost.
 *
 * Browser reality: Ctrl+W closes the tab and cannot be intercepted by a page. Ctrl still dives, as
 * players expect, but C is the primary dive key, Keyboard Lock is requested in fullscreen (which
 * does make Ctrl+W safe in Chromium), and a beforeunload prompt guards a run in progress.
 */
import { clamp } from './math';

export type Action =
  | 'forward' | 'back' | 'left' | 'right' | 'up' | 'down'
  | 'sprint' | 'dodge' | 'strike' | 'grab' | 'block' | 'interact' | 'rupture' | 'maw' | 'focus' | 'pause';

const KEYMAP: Record<string, Action> = {
  KeyW: 'forward', ArrowUp: 'forward',
  KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'up',
  KeyC: 'down', ControlLeft: 'down', ControlRight: 'down',
  ShiftLeft: 'sprint', ShiftRight: 'sprint',
  KeyX: 'dodge',
  KeyQ: 'block',
  KeyE: 'interact',
  KeyF: 'rupture',
  KeyG: 'maw',
  KeyR: 'focus', Tab: 'focus',
  Escape: 'pause', KeyP: 'pause',
};

const MOUSEMAP: Record<number, Action> = { 0: 'strike', 1: 'focus', 2: 'grab' };

/** Physical keys that must reach the browser even while playing. */
const PASSTHROUGH = new Set(['F5', 'F11', 'F12']);

const DOUBLE_TAP = 0.26;

export class Input {
  /** True while the game wants raw input (as opposed to menus). */
  capturing = false;
  /** Pointer lock is active. */
  locked = false;
  /** Pointer lock was refused by the browser or frame, so the free-cursor look scheme is used. */
  freeLook = false;

  /** Accumulated look motion in pixels since last read. */
  lookX = 0;
  lookY = 0;
  wheel = 0;
  /** Free-look edge steering in [-1, 1]; zero unless the cursor is near the screen edge. */
  edgeX = 0;
  edgeY = 0;

  onPause: (() => void) | null = null;
  onLockLost: (() => void) | null = null;
  onLockGained: (() => void) | null = null;

  private held = new Map<Action, Set<string>>();
  private pressQ = new Set<Action>();
  private releaseQ = new Set<Action>();
  private pressNow = new Set<Action>();
  private releaseNow = new Set<Action>();
  private lastTap: Partial<Record<Action, number>> = {};
  private lockFailures = 0;
  private lockPending = false;
  /** What the game last asked for. The browser answers later, sometimes after the game has moved on. */
  private wanted = false;
  private releasing = false;

  constructor(private readonly el: HTMLElement) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.clear());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clear();
    });
    el.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    el.addEventListener('wheel', (e) => {
      if (!this.capturing) return;
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Middle click must not start auto-scroll or paste.
    el.addEventListener('auxclick', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      const now = document.pointerLockElement === this.el;
      if (this.releasing) {
        if (now) return;
        // The exit the game itself asked for. If play has resumed in the meantime, take the mouse back.
        this.releasing = false;
        if (this.wanted) this.requestLock();
        return;
      }
      this.lockPending = false;
      if (now && !this.wanted) {
        // Granted after a menu had already opened: hand it straight back.
        this.releasing = true;
        document.exitPointerLock();
        return;
      }
      if (now === this.locked) return;
      this.locked = now;
      if (now) {
        this.lockFailures = 0;
        this.freeLook = false;
        this.edgeX = this.edgeY = 0;
        this.onLockGained?.();
      } else {
        this.onLockLost?.();
      }
    });
    document.addEventListener('pointerlockerror', () => this.lockFailed());
  }

  /** Must be called from a user gesture. Safe to call when the lock is unavailable. */
  requestLock(): void {
    this.wanted = true;
    if (this.releasing && !document.pointerLockElement) this.releasing = false;
    if (this.locked || this.lockPending || this.releasing) return;
    if (!this.el.requestPointerLock) {
      this.freeLook = true;
      return;
    }
    this.lockPending = true;
    try {
      const r = this.el.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => this.lockFailed());
    } catch {
      this.lockFailed();
    }
  }

  releaseLock(): void {
    this.lockPending = false;
    this.wanted = false;
    if (!document.pointerLockElement) return;
    this.releasing = true;
    this.locked = false;
    document.exitPointerLock();
  }

  /**
   * Chrome refuses re-locking for about a second after Esc, which looks identical to a permanent
   * refusal. Fall back to free look at once so play never stalls, and keep retrying on later clicks.
   */
  private lockFailed(): void {
    if (!this.lockPending) return;
    this.lockPending = false;
    this.lockFailures++;
    this.freeLook = true;
    if (this.lockFailures > 2) return;
    // The click that resumed play still counts as a gesture for a few seconds.
    setTimeout(() => {
      if (this.capturing && !this.locked) this.requestLock();
    }, 1400);
  }

  get lockRefused(): boolean {
    return this.lockFailures >= 3;
  }

  isHeld(a: Action): boolean {
    const s = this.held.get(a);
    return !!s && s.size > 0;
  }
  pressed(a: Action): boolean {
    return this.pressNow.has(a);
  }
  released(a: Action): boolean {
    return this.releaseNow.has(a);
  }

  /** Latch edges gathered since the previous frame. Call once per rendered frame. */
  beginFrame(): void {
    this.pressNow.clear();
    this.releaseNow.clear();
    for (const a of this.pressQ) this.pressNow.add(a);
    for (const a of this.releaseQ) this.releaseNow.add(a);
    this.pressQ.clear();
    this.releaseQ.clear();
  }
  /** After the first sub-step has seen the edges, later sub-steps must not. */
  consumeEdges(): void {
    this.pressNow.clear();
    this.releaseNow.clear();
  }

  clear(): void {
    for (const [a, s] of this.held) if (s.size) this.releaseQ.add(a);
    this.held.clear();
    this.pressQ.clear();
    this.lastTap = {};
    this.lookX = this.lookY = 0;
    this.edgeX = this.edgeY = 0;
  }

  /** Press or release an action from code (automated play-tests). */
  drive(a: Action, down: boolean): void {
    if (down) this.press(a, 'virtual');
    else this.release(a, 'virtual');
  }

  /** `at` is when the key went down, which after a stutter can be well before we hear of it. */
  private press(a: Action, src: string, at = performance.now()): void {
    let s = this.held.get(a);
    if (!s) this.held.set(a, (s = new Set()));
    const fresh = s.size === 0;
    s.add(src);
    if (!fresh) return;
    this.pressQ.add(a);
    if (a === 'forward' || a === 'back' || a === 'left' || a === 'right') {
      const now = at / 1000;
      if (now - (this.lastTap[a] ?? -9) < DOUBLE_TAP) {
        this.pressQ.add('dodge');
        this.lastTap[a] = -9;
      } else {
        this.lastTap[a] = now;
      }
    }
  }

  private release(a: Action, src: string): void {
    const s = this.held.get(a);
    if (!s || !s.delete(src)) return;
    if (s.size === 0) this.releaseQ.add(a);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (PASSTHROUGH.has(e.code) || e.metaKey) return;
    const a = KEYMAP[e.code];
    if (a === 'pause') {
      if (!e.repeat) this.onPause?.();
      if (this.capturing) e.preventDefault();
      return;
    }
    if (!this.capturing) return;
    // Stop Ctrl+S / Ctrl+D / Ctrl+F / Space-scroll / Tab-focus and friends while playing.
    e.preventDefault();
    if (e.repeat || !a) return;
    this.press(a, e.code, e.timeStamp);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    // macOS swallows keyup for other keys while Cmd is held; drop everything to avoid stuck keys.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.clear();
    const a = KEYMAP[e.code];
    if (a) this.release(a, e.code);
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (!this.capturing) return;
    e.preventDefault();
    if (!this.locked) this.requestLock();
    const a = MOUSEMAP[e.button];
    if (a) this.press(a, `m${e.button}`);
  };

  private onMouseUp = (e: MouseEvent): void => {
    const a = MOUSEMAP[e.button];
    if (a) this.release(a, `m${e.button}`);
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.capturing) return;
    // Some browsers emit a huge bogus delta right after locking; discard those.
    if (Math.abs(e.movementX) > 500 || Math.abs(e.movementY) > 500) return;
    if (this.locked || this.freeLook) {
      this.lookX += e.movementX;
      this.lookY += e.movementY;
    }
    if (!this.locked && this.freeLook) {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      const edge = (v: number) => Math.sign(v) * clamp((Math.abs(v) - 0.72) / 0.28, 0, 1);
      this.edgeX = edge(nx);
      this.edgeY = edge(ny);
    }
  };
}
