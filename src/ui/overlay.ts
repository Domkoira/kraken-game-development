/**
 * Everything on screen that belongs to a place in the world: crosshair, grab bracket, hull plates,
 * off-screen threats, damage arcs and floating points. One transparent canvas, redrawn per frame.
 */
import { Vector3 } from 'three';
import { clamp, damp, easeOutCubic, lerp, saturate, smoothstep, TAU } from '../core/math';
import { lubdub } from '../combat/feast';
import type { Catch } from '../combat/grab';
import { MIN_CHARGE } from '../combat/rupture';
import { REACH } from '../combat/strike';
import type { Ship } from '../enemies/ship';
import type { Sim } from '../sim';

const FOAM = '238,247,244', CORAL = '255,92,78', GLOW = '116,242,220', BONE = '247,228,196', EMBER = '255,162,77';
const SC = '"Alegreya Sans SC", "Alegreya Sans", sans-serif';
const BLACK = '"Grenze Gotisch", "Alegreya Sans SC", serif';

const rgba = (c: string, a: number): string => `rgba(${c},${a.toFixed(3)})`;

interface Spot {
  x: number;
  y: number;
  /** Pixels per metre at that depth. */
  scale: number;
  front: boolean;
  on: boolean;
}
/** left, top, right, bottom */
type Box = [number, number, number, number];
/** Where HUD text stands, for labels out here to stay clear of. */
export interface Taken {
  /** Centred blocks at the top. */
  blocks: { half: number; top: number; low: number }[];
  /** Upper left corner of the control list at the lower right; far away while it is hidden. */
  left: number;
  top: number;
}
interface Pop {
  pos: Vector3;
  /** Repeats of the same deed within a second add up instead of piling up. */
  key: string;
  n: number;
  sum: number;
  tier: number;
  t: number;
  /** Half width at base size, measured once per change of text. */
  half: number;
  /** Eased vertical offset that keeps labels from covering each other. */
  dy: number;
  fresh: boolean;
}
interface Wound {
  from: Vector3;
  t: number;
  k: number;
}

const V = new Vector3();
const W = new Vector3();

const NAME: Record<string, string> = {
  crew: 'pirate', barrel: 'barrel', crate: 'crate', keg: 'powder keg', mast: 'torn mast', timber: 'timber', chunk: 'hull section',
  cannon: 'cannon', anchor: 'anchor', rock: 'boulder', ball: 'cannonball', mortar: 'mortar shell',
};

/** Would a label at this world position be visible right now? */
export function onScreen(sim: Sim, p: Vector3): boolean {
  V.copy(p).project(sim.rig.camera);
  return V.z < 1 && Math.abs(V.x) < 0.96 && Math.abs(V.y) < 0.92;
}

export class Overlay {
  readonly canvas: HTMLCanvasElement;
  /** Hidden parts of the tutorial still draw the crosshair, but menus hide everything. */
  visible = true;
  private readonly g: CanvasRenderingContext2D;
  /** Size of the sheet in its own units, and pixels per unit: in a small window everything on it shrinks a little. */
  private w = 1;
  private h = 1;
  private k = 1;
  private readonly spot: Spot = { x: 0, y: 0, scale: 1, front: true, on: true };
  private pops: Pop[] = [];
  private wounds: Wound[] = [];
  private hitMark = 0;
  private hitHeavy = false;
  private blockMark = 0;
  private perfectMark = 0;
  private warnT = 0;
  private lock = 0;
  private dodgeShow = 0;
  private lowPing = 0;
  private t = 0;
  /** Seconds since each ship last lit its fuses. */
  private readonly volley = new Map<Ship, number>();
  private readonly plate = new Map<object, { shown: number; dy: number }>();
  private readonly slip = new Map<string, { dy: number; at: number }>();
  /** Everything on screen this frame that later labels must not cover. */
  private readonly boxes: Box[] = [];
  taken: Taken = { blocks: [], left: 1e5, top: 1e5 };

  constructor(private readonly sim: Sim) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'overlay';
    this.g = this.canvas.getContext('2d')!;
    const { events } = sim;
    events.on('score', (e) => {
      if (!e.pos || !onScreen(sim, e.pos)) return;
      const many = /^(\d+) overboard$/.exec(e.label);
      const n = many ? Number(many[1]) : 1;
      const key = many ? 'Overboard' : e.label;
      const same = this.pops.find((o) => o.key === key && o.t < 1);
      if (same) {
        same.n += n;
        same.sum += e.amount;
        same.t = Math.min(same.t, 0.05);
        same.pos.lerp(e.pos, 0.5);
        same.half = 0;
        return;
      }
      if (this.pops.length > 6) {
        const i = this.pops.findIndex((o) => o.tier <= e.tier);
        if (i < 0) return;
        this.pops.splice(i, 1);
      }
      this.pops.push({ pos: e.pos, key, n, sum: e.amount, tier: e.tier, t: 0, half: 0, dy: 0, fresh: true });
    });
    events.on('strikeHit', (e) => {
      if (e.kind === 'crew' || e.kind === 'debris') return;
      this.hitMark = 1;
      this.hitHeavy = e.heavy;
    });
    events.on('spitHit', () => {
      this.hitMark = 1;
      this.hitHeavy = true;
    });
    events.on('guardBlock', (e) => {
      this.blockMark = 1;
      if (e.perfect) this.perfectMark = 1;
    });
    events.on('playerHit', (e) => {
      if (e.blocked || this.wounds.length > 7) return;
      this.wounds.push({ from: e.from, t: 0, k: clamp(e.amount / 12, 0.25, 1) });
    });
    events.on('volleyWarn', (e) => {
      const s = sim.fleet.nearest(e.pos, 6);
      if (s) this.volley.set(s, 0);
    });
    events.on('dodge', () => (this.dodgeShow = 2));
    events.on('lowEnergy', () => (this.lowPing = 1));
  }

  resize(w: number, h: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const k = (this.k = clamp(Math.min(h / 600, w / 1000), 0.66, 1));
    this.w = w / k;
    this.h = h / k;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.g.setTransform(dpr * k, 0, 0, dpr * k, 0, 0);
  }

  clear(): void {
    this.pops = [];
    this.wounds = [];
    this.volley.clear();
    this.plate.clear();
    this.g.clearRect(0, 0, this.w, this.h);
  }

  /** Project a world point. For points behind the lens, x and y still give a usable direction. */
  private project(p: Vector3): Spot {
    const cam = this.sim.rig.camera, s = this.spot;
    V.copy(p).applyMatrix4(cam.matrixWorldInverse);
    const f = this.h * 0.5 * cam.projectionMatrix.elements[5];
    const d = -V.z;
    s.front = d > 0.5;
    const k = f / Math.max(Math.abs(d), 0.5);
    s.scale = k;
    s.x = this.w / 2 + V.x * k;
    s.y = this.h / 2 - V.y * k;
    if (!s.front) {
      s.x = this.w / 2 + V.x * 1e3;
      s.y = this.h / 2 + Math.abs(V.y) * 1e2 + 400;
    }
    s.on = s.front && s.x > 0 && s.x < this.w && s.y > 0 && s.y < this.h;
    return s;
  }

  draw(dt: number): void {
    const { g, w, h } = this;
    g.clearRect(0, 0, w, h);
    if (!this.visible) return;
    this.t += dt;
    const q = (v: number, r: number): number => Math.max(0, v - dt * r);
    this.hitMark = q(this.hitMark, 4.5);
    this.blockMark = q(this.blockMark, 3.5);
    this.perfectMark = q(this.perfectMark, 1.6);
    this.dodgeShow = q(this.dodgeShow, 1);
    this.lowPing = q(this.lowPing, 1.6);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    this.boxes.length = 0;
    const { k } = this;
    for (const b of this.taken.blocks) this.boxes.push([w / 2 - b.half / k - 8, b.top / k - 4, w / 2 + b.half / k + 8, b.low / k + 6]);
    this.enemies(dt);
    this.kegs();
    this.arcs(dt);
    if (!this.sim.vitals.dead) {
      if (!this.sim.feast.staged) {
        this.hearts();
        this.grabbing();
        this.cross(dt);
      }
      this.mawing();
    }
    this.harpoons(dt);
    // Last, so that points give way to everything the player steers by.
    this.points(dt);
  }

  /** The nearest free height at or below y for a label of this half size. */
  private below(x: number, y: number, hw: number, hh: number, reserve = true): number {
    for (let pass = 0; pass < 8; pass++) {
      const hit = this.boxes.find((b) => x - hw < b[2] && x + hw > b[0] && y - hh < b[3] && y + hh > b[1]);
      if (!hit) break;
      y = hit[3] + hh + 1;
    }
    if (reserve) this.boxes.push([x - hw, y - hh, x + hw, y + hh]);
    return y;
  }

  /** A line under the crosshair, at y or just below whatever already stands there. */
  private caption(s: string, y: number, size: number, col: string, a: number): number {
    this.g.font = `700 ${size}px ${SC}`;
    const free = this.below(this.w / 2, y, this.g.measureText(s).width / 2 + 6, size * 0.62);
    const o = this.slip.get(s) ?? { dy: 0, at: -1 };
    o.dy = this.t - o.at > 0.1 ? free - y : o.dy + (free - y - o.dy) * 0.3;
    o.at = this.t;
    this.slip.set(s, o);
    this.text(s, this.w / 2, y + o.dy, size, col, a);
    return y + o.dy;
  }

  /** Text with a soft dark edge, legible over foam and over the abyss. */
  private text(s: string, x: number, y: number, size: number, col: string, a: number, align: CanvasTextAlign = 'center', font = SC, weight = 700): void {
    const { g } = this;
    if (a <= 0.01) return;
    g.font = `${weight} ${size}px ${font}`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineWidth = Math.max(2.5, size * 0.2);
    g.strokeStyle = `rgba(2,18,26,${(a * 0.55).toFixed(3)})`;
    g.strokeText(s, x, y);
    g.fillStyle = rgba(col, a);
    g.fillText(s, x, y);
  }

  // ---------------------------------------------------------------- enemies

  private enemies(dt: number): void {
    const { sim } = this;
    const aim = sim.grab.aim.hit;
    for (const s of sim.fleet.ships) {
      if (!s.alive) continue;
      const lit = (this.volley.get(s) ?? 9) + dt;
      this.volley.set(s, lit);
      W.copy(s.pos).setY(s.pos.y + s.cls.masts[0].h * 0.72 + 4);
      const near = s.pos.distanceTo(sim.kraken.body.pos);
      const want = (s.sinceHit < 4 || aim.ship === s || sim.focus.ship === s) && near < 150 && !sim.grab.has(s) && !s.cls.boss;
      // Opening the maw between the warning and the last ball would catch something: say so while it is true.
      const cue = lit < 1.5 && sim.maw.tempted(near);
      this.mark(s, W, s.pos, FOAM, near, Math.max(0, 1 - lit * 1.4), want ? s.cls.name : '', s.hp / s.maxHp, dt, sim.focus.ship === s, cue);
    }
    for (const m of sim.mosas.list) {
      if (!m.alive) continue;
      m.node(5, W);
      W.y += 3.5 * m.scale;
      const near = m.pos.distanceTo(sim.kraken.body.pos);
      const threat = m.state === 'windup' ? 0.6 + 0.4 * Math.sin(this.t * 22) : m.state === 'charge' ? 1 : 0;
      const want = (m.hitFlash > 0 || m.hp < m.maxHp || aim.mosa === m || sim.focus.mosa === m) && near < 90 && !sim.grab.has(m) && !m.alpha;
      this.mark(m, W, m.pos, BONE, near, threat, want ? (m.state === 'stunned' ? 'Stunned' : 'Mosasaurus') : '', m.hp / m.maxHp, dt, sim.focus.mosa === m);
    }
  }

  private mark(key: object, top: Vector3, at: Vector3, col: string, dist: number, threat: number, name: string, hp: number, dt: number, focused: boolean, cue = false): void {
    const { g, w, h } = this;
    const p = this.project(top);
    const m = 46;
    const inside = p.front && p.x > m && p.x < w - m && p.y > -h * 0.3 && p.y < h - m;
    let o = this.plate.get(key);
    if (!o) this.plate.set(key, (o = { shown: 0, dy: 0 }));
    const shown = (o.shown = damp(o.shown, name && inside ? 1 : 0, 10, dt));
    const c = threat > 0.05 ? CORAL : col;
    if (inside) {
      const x = p.x, top = Math.max(p.y, 74), plated = shown > 0.02 && !!name;
      const free = plated ? this.below(x, top - 18, 47, 24) + 18 : this.below(x, top, 9, 9, false);
      o.dy = damp(o.dy, free - top, 14, dt);
      const y = top + o.dy;
      const a = clamp(0.35 + dist / 160, 0.35, 0.85) * (threat ? 1 : 0.8);
      // Downward pip: where to look when hulls are lost in haze or on the far side of the surface.
      g.fillStyle = rgba(c, a);
      g.strokeStyle = 'rgba(2,18,26,.45)';
      g.lineWidth = 2;
      const r = 5 + threat * 3;
      g.beginPath();
      g.moveTo(x - r, y - r);
      g.lineTo(x + r, y - r);
      g.lineTo(x, y + r * 0.7);
      g.closePath();
      g.stroke();
      g.fill();
      if (focused) {
        g.strokeStyle = rgba(FOAM, 0.9);
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(x, y - 1, 13, 0, TAU);
        g.stroke();
      }
      if (plated) {
        const bw = 78, by = y - 20;
        this.text(name, x, by - 12, 15, threat && name === 'Stunned' ? GLOW : c, shown);
        g.fillStyle = `rgba(2,18,26,${0.6 * shown})`;
        g.fillRect(x - bw / 2 - 1, by - 3, bw + 2, 6);
        g.fillStyle = rgba(hp < 0.34 ? CORAL : FOAM, shown);
        g.fillRect(x - bw / 2, by - 2, bw * clamp(hp, 0, 1), 4);
      }
      if (cue) this.bid(x, y - (plated ? 58 : 27));
      return;
    }
    // Off screen: a chevron on an ellipse just inside the frame.
    const q = this.project(at);
    let dx = q.x - w / 2, dy = q.y - h / 2;
    if (!q.front) dy = Math.abs(dy) * 0.6 + 60;
    const a = Math.atan2(dy, dx);
    const rx = w / 2 - 54, ry = h / 2 - 64;
    const ex = w / 2 + Math.cos(a) * rx, ey = h / 2 + Math.sin(a) * ry;
    const near = clamp(1.25 - dist / 220, 0.35, 1);
    const size = (9 + 6 * near) * (1 + threat * 0.35);
    g.save();
    g.translate(ex, ey);
    g.rotate(a);
    g.beginPath();
    g.moveTo(size, 0);
    g.lineTo(-size * 0.6, -size * 0.78);
    g.lineTo(-size * 0.22, 0);
    g.lineTo(-size * 0.6, size * 0.78);
    g.closePath();
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(2,18,26,.5)';
    g.stroke();
    g.fillStyle = rgba(c, 0.45 + 0.5 * near);
    g.fill();
    g.restore();
    if (cue) this.bid(ex - Math.cos(a) * 36, ey - Math.sin(a) * 30);
  }

  /** "Now": the key that opens the maw, in the colour of what it is about to swallow. */
  private bid(x: number, y: number): void {
    const { g } = this;
    g.strokeStyle = rgba(EMBER, 0.55 + 0.45 * Math.sin(this.t * 16));
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(x - 16, y - 15, 32, 30, 8);
    g.stroke();
    this.keycap('G', x, y);
  }

  /** Powder on deck, and fuses burning near you. */
  private kegs(): void {
    const { g, sim } = this;
    for (const s of sim.fleet.ships) {
      if (!s.solid) continue;
      for (const o of s.kegs) {
        const dist = sim.powder.at(o, W, 2 * o.scale).distanceTo(sim.kraken.body.pos);
        const a = clamp((125 - dist) / 40, 0, 1);
        if (a <= 0) continue;
        const p = this.project(W);
        if (!p.on) continue;
        const lit = o.fuse >= 0, beat = lit ? 0.6 + 0.4 * Math.sin(this.t * 34) : 1;
        const r = clamp(p.scale * 0.34, 5, 9) * (lit ? 1.25 : 1);
        this.barrel(p.x, p.y - r, r, a * beat);
        if (lit) {
          g.lineWidth = 2.4;
          g.strokeStyle = rgba(CORAL, 0.9 * beat);
          g.beginPath();
          g.arc(p.x, p.y - r, r * 2.1, 0, TAU);
          g.stroke();
        }
      }
    }
    for (const d of sim.debris.items) {
      if (d.kind !== 'keg' || d.fuse < 0 || d.dead) continue;
      const dist = d.pos.distanceTo(sim.kraken.body.pos);
      if (dist > 46) continue;
      const p = this.project(d.pos);
      if (!p.on) continue;
      const r = clamp(p.scale * 1.6, 12, 40), k = clamp(d.fuse / 4, 0, 1);
      const beat = 0.6 + 0.4 * Math.sin(this.t * (10 + (1 - k) * 26));
      g.lineWidth = 3;
      g.strokeStyle = rgba(CORAL, 0.9 * beat);
      g.beginPath();
      g.arc(p.x, p.y, r, -TAU / 4, -TAU / 4 + TAU * k);
      g.stroke();
    }
  }

  /** A keg in miniature: two hoops and a spark. */
  private barrel(x: number, y: number, r: number, a: number): void {
    const { g } = this;
    const path = (): void => {
      g.beginPath();
      g.moveTo(x - r * 0.62, y - r);
      g.lineTo(x + r * 0.62, y - r);
      g.quadraticCurveTo(x + r * 1.05, y, x + r * 0.62, y + r);
      g.lineTo(x - r * 0.62, y + r);
      g.quadraticCurveTo(x - r * 1.05, y, x - r * 0.62, y - r);
      g.closePath();
    };
    path();
    g.lineWidth = 3.4;
    g.strokeStyle = `rgba(2,18,26,${(a * 0.6).toFixed(3)})`;
    g.stroke();
    g.fillStyle = rgba(CORAL, a);
    g.fill();
    g.lineWidth = Math.max(1, r * 0.2);
    g.strokeStyle = `rgba(2,18,26,${(a * 0.75).toFixed(3)})`;
    for (const k of [-0.36, 0.36]) {
      g.beginPath();
      g.moveTo(x - r * 0.8, y + r * k);
      g.lineTo(x + r * 0.8, y + r * k);
      g.stroke();
    }
    g.fillStyle = rgba(GLOW, a);
    g.beginPath();
    g.arc(x, y - r * 1.45, r * 0.3, 0, TAU);
    g.fill();
  }

  private harpoons(dt: number): void {
    const { g, w, h, sim } = this;
    let warn = 0;
    for (const o of sim.harpoons.threats()) {
      if (o.state !== 'warn' && o.state !== 'fly') continue;
      const k = o.state === 'fly' ? 1 : clamp(o.t / 1.2, 0, 1);
      warn = Math.max(warn, k);
      const p = this.project(o.state === 'fly' ? o.head : o.base);
      if (!p.on) continue;
      // Four ticks closing on the muzzle: fires when they meet.
      const r = 13 + (1 - k) * 34;
      g.strokeStyle = rgba(CORAL, 0.95);
      g.lineWidth = 2.5;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU + TAU / 8 + (1 - k) * 1.2;
        g.beginPath();
        g.moveTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
        g.lineTo(p.x + Math.cos(a) * (r + 10), p.y + Math.sin(a) * (r + 10));
        g.stroke();
      }
    }
    this.warnT = damp(this.warnT, warn > 0 ? 1 : 0, 14, dt);
    if (this.warnT > 0.03) this.caption('Harpoon', h / 2 + 62, 20, CORAL, this.warnT * (0.7 + 0.3 * Math.sin(this.t * 18)));
    if (sim.harpoons.attached > 0) {
      let hold = 0;
      for (const o of sim.harpoons.threats()) if (o.state === 'stuck') hold = Math.max(hold, o.hold);
      // With something in your arms, E and the left button work on that instead.
      const full = sim.grab.phase === 'hold', bw = 132;
      const y = this.caption(full ? 'Harpooned: swim away or dodge to tear free' : 'Harpooned: swim away, dodge or slash the rope', h / 2 + 92, 17, FOAM, 0.95);
      this.below(w / 2, y + 25, bw / 2 + 34, 12);
      if (!full) this.keycap('E', w / 2 - bw / 2 - 18, y + 24);
      g.fillStyle = 'rgba(2,18,26,.6)';
      g.fillRect(w / 2 - bw / 2 - 1, y + 20, bw + 2, 8);
      g.fillStyle = rgba(CORAL, 0.95);
      g.fillRect(w / 2 - bw / 2, y + 21, bw * clamp(hold, 0, 1), 6);
    }
  }

  // ---------------------------------------------------------------- crosshair and hands

  private cross(dt: number): void {
    const { g, sim } = this;
    const x = this.w / 2, y = this.h / 2;
    const { grab, guard, rupture, kraken, stats, strike, vitals } = sim;
    const room = rupture.charging ? 54 : 22;
    this.boxes.push([x - room, y - room, x + room, y + room]);
    const hit = grab.aim.hit;
    const inReach = hit.kind !== 'none' && hit.dist < REACH * stats.reach + 4;
    this.lock = damp(this.lock, inReach ? 1 : 0, 16, dt);
    const c = this.lock > 0.5 ? CORAL : FOAM;
    const r = 7 + this.lock * 3 + (strike.active ? 3 : 0);
    g.lineWidth = 3.6;
    g.strokeStyle = 'rgba(2,18,26,.38)';
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.stroke();
    g.lineWidth = 1.8;
    g.strokeStyle = rgba(c, 0.92);
    g.stroke();
    g.fillStyle = rgba(c, 0.95);
    g.beginPath();
    g.arc(x, y, 1.5, 0, TAU);
    g.fill();
    if (this.lock > 0.05) {
      // Barbs grow inward when a blow would land.
      g.lineWidth = 2.2;
      for (let i = 0; i < 3; i++) {
        const a = -TAU / 4 + (i / 3) * TAU, r0 = r + 9 - this.lock * 3;
        g.beginPath();
        g.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
        g.lineTo(x + Math.cos(a) * (r0 + 6), y + Math.sin(a) * (r0 + 6));
        g.strokeStyle = rgba(c, this.lock * 0.9);
        g.stroke();
      }
    }
    if (this.hitMark > 0) {
      const k = this.hitMark, d = 13 + (1 - k) * 10, l = this.hitHeavy ? 13 : 8;
      g.lineWidth = this.hitHeavy ? 3.6 : 2.4;
      g.strokeStyle = rgba(this.hitHeavy ? CORAL : FOAM, k);
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        g.beginPath();
        g.moveTo(x + sx * d, y + sy * d);
        g.lineTo(x + sx * (d + l * 0.72), y + sy * (d + l * 0.72));
        g.stroke();
      }
    }
    // Rupture: a ring that fills clockwise, notched where each stage begins.
    if (rupture.charging) {
      const R = 48, a0 = -TAU / 4;
      g.lineWidth = 8;
      g.strokeStyle = 'rgba(2,18,26,.5)';
      g.beginPath();
      g.arc(x, y, R, 0, TAU);
      g.stroke();
      if (rupture.ceiling < 0.999) {
        g.lineWidth = 2;
        g.strokeStyle = rgba(FOAM, 0.35);
        g.beginPath();
        g.arc(x, y, R, a0, a0 + TAU * rupture.ceiling);
        g.stroke();
      }
      const full = rupture.level > 0.999;
      g.lineWidth = 5 + (full ? 1.5 + Math.sin(this.t * 26) * 1.5 : 0);
      g.strokeStyle = rupture.level < MIN_CHARGE ? rgba(FOAM, 0.65) : rgba(GLOW, 1);
      g.beginPath();
      g.arc(x, y, R, a0, a0 + TAU * rupture.level);
      g.stroke();
      for (const s of [MIN_CHARGE, 0.66]) {
        const a = a0 + TAU * s;
        g.lineWidth = 2.4;
        g.strokeStyle = rgba(FOAM, 0.95);
        g.beginPath();
        g.moveTo(x + Math.cos(a) * (R - 6), y + Math.sin(a) * (R - 6));
        g.lineTo(x + Math.cos(a) * (R + 6), y + Math.sin(a) * (R + 6));
        g.stroke();
      }
      const label = rupture.level < MIN_CHARGE ? 'Hold' : full ? 'Release!' : 'Release or hold';
      this.caption(label, y + R + 24, 18, full ? GLOW : FOAM, 0.95);
    }
    // Guard stamina, left of the crosshair.
    const worn = guard.fraction < 0.995 || guard.up;
    if (worn) {
      const R = 34, a0 = TAU * 0.36, span = TAU * 0.28;
      g.lineWidth = 6;
      g.strokeStyle = 'rgba(2,18,26,.45)';
      g.beginPath();
      g.arc(x, y, R, a0, a0 + span);
      g.stroke();
      const broke = guard.broken > 0;
      g.lineWidth = 3.4 + this.blockMark * 2.5;
      g.strokeStyle = broke ? rgba(CORAL, 0.6 + 0.4 * Math.sin(this.t * 20)) : rgba(FOAM, guard.up ? 1 : 0.55);
      g.beginPath();
      g.arc(x, y, R, a0, a0 + span * (broke ? 1 : guard.fraction));
      g.stroke();
      if (broke) this.caption('Guard broken', y + 44, 17, CORAL, 0.95);
    }
    if (this.perfectMark > 0) {
      const k = this.perfectMark;
      g.lineWidth = 3 * k;
      g.strokeStyle = rgba(GLOW, k);
      g.beginPath();
      g.arc(x, y, 30 + (1 - k) * 70, 0, TAU);
      g.stroke();
      this.text('Perfect', x, y - 58 - (1 - k) * 12, 24, GLOW, Math.min(1, k * 1.6), 'center', BLACK, 600);
      this.boxes.push([x - 44, y - 84, x + 44, y - 44]);
    }
    // Dodge charges, only when they matter.
    const max = stats.dodgeCharges;
    if (this.dodgeShow > 0 || kraken.body.dodges < max) {
      const a = Math.max(0.35, saturate(this.dodgeShow));
      for (let i = 0; i < max; i++) {
        const px = x + (i - (max - 1) / 2) * 15;
        g.beginPath();
        g.ellipse(px, y + 28, 4.6, 2.6, -0.5, 0, TAU);
        g.fillStyle = i < kraken.body.dodges ? rgba(FOAM, a) : 'rgba(2,18,26,.5)';
        g.fill();
        g.lineWidth = 1.2;
        g.strokeStyle = rgba(FOAM, a * 0.8);
        g.stroke();
      }
    }
    if (this.lowPing > 0) this.caption(vitals.energy < MIN_CHARGE * 100 ? 'Not enough energy' : 'Recovering', y + 62, 17, GLOW, Math.min(1, this.lowPing * 2));
  }

  private label(c: Catch): string {
    switch (c.kind) {
      case 'ship': return !c.ref.alive ? 'the wreck' : c.ref.cls.boss ? 'the Sovereign' : c.ref.cls.name.toLowerCase();
      case 'mosa': return c.ref.alive ? 'Mosasaurus' : 'the carcass';
      case 'crew': return c.ref.captain ? 'the captain' : NAME.crew;
      case 'powder': return NAME.keg;
      case 'mast': return 'the mast';
      case 'rope': return 'harpoon';
      case 'shot': return NAME[c.ref.kind] ?? 'cannonball';
      default: return NAME[c.ref.kind] ?? 'wreckage';
    }
  }

  /** The middle of something that can be taken hold of. */
  private middle(c: Catch, out: Vector3): Vector3 {
    switch (c.kind) {
      case 'ship': return out.copy(c.ref.pos).setY(c.ref.pos.y + 1);
      case 'mosa': return c.ref.node(4, out);
      case 'powder': return this.sim.powder.at(c.ref, out);
      case 'mast': return c.ship.pieceAt(c.ref.parts.z).world(out.set(0, c.ref.parts.base + c.ref.parts.h * 0.5, c.ref.parts.z), out);
      case 'rope': return out.copy(c.ref.head);
      case 'crew': return out.copy(c.ref.pos).setY(c.ref.pos.y + 1.1);
      default: return out.copy(c.ref.pos);
    }
  }

  /** Iron on its way: a ring that closes as it comes, and turns bright in the moment it can be snatched. */
  private catching(): void {
    const { g, sim } = this, n = sim.grab.incoming;
    if (!n || n.t > 1.05 || sim.maw.state === 'open' || sim.rupture.charging) return;
    const p = this.project(W.copy(n.pos));
    if (!p.on) return;
    const col = n.ready ? GLOW : FOAM, a = n.ready ? 0.98 : 0.6 * saturate((1.05 - n.t) * 5);
    const base = clamp(p.scale * 1.1, 11, 30), r = base + Math.max(0, n.t - 0.1) * 74;
    for (const [w, c, k] of [[6, '2,18,26', 0.4 * a], [n.ready ? 3.4 : 2.2, col, a]] as [number, string, number][]) {
      g.lineWidth = w;
      g.strokeStyle = rgba(c, k);
      g.beginPath();
      g.arc(p.x, p.y, r, 0, TAU);
      g.stroke();
    }
    if (!n.ready) return;
    const y = clamp(p.y + r + 20, 40, this.h - 60);
    this.keycap('RMB', p.x - 32, y);
    this.text('Catch', p.x + 20, y, 18, GLOW, 1);
  }

  /** The maw: an iris closing on the crosshair while it drinks, and the mark a salvo would seek once it is full. */
  private mawing(): void {
    const { g, sim } = this, { maw } = sim;
    const x = this.w / 2, y = this.h / 2;
    if (maw.state === 'open') {
      const pull = (this.t * 1.9) % 1;
      this.boxes.push([x - 66, y - 66, x + 66, y + 66]);
      g.lineWidth = 3;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + TAU / 16, c = Math.cos(a), s = Math.sin(a);
        for (const k of [pull, (pull + 0.5) % 1]) {
          const r = 66 - k * 24, e = 5 - k * 1.5;
          g.strokeStyle = rgba(EMBER, Math.sin(k * Math.PI) * 0.95);
          g.beginPath();
          g.moveTo(x + c * (r + e) - s * e, y + s * (r + e) + c * e);
          g.lineTo(x + c * r, y + s * r);
          g.lineTo(x + c * (r + e) + s * e, y + s * (r + e) - c * e);
          g.stroke();
        }
      }
      g.lineWidth = 6;
      g.strokeStyle = 'rgba(2,18,26,.4)';
      g.beginPath();
      g.arc(x, y, 34, 0, TAU);
      g.stroke();
      g.lineWidth = 3;
      g.strokeStyle = rgba(EMBER, 0.95);
      g.beginPath();
      g.arc(x, y, 34, -TAU / 4, -TAU / 4 + TAU * maw.left);
      g.stroke();
    }
    const n = maw.belly.length;
    for (let i = 0; i < n; i++) {
      const px = x + (i - (n - 1) / 2) * 14;
      g.beginPath();
      g.arc(px, y - 27, 4.6, 0, TAU);
      g.lineWidth = 2.4;
      g.strokeStyle = 'rgba(2,18,26,.5)';
      g.stroke();
      g.fillStyle = rgba(EMBER, 0.95);
      g.fill();
    }
    const q = maw.quarry;
    if (!n || !q || maw.state === 'open') return;
    q.pieces[0].world(W.copy(maw.spot), W);
    const p = this.project(W);
    if (!p.on) return;
    const r = clamp(p.scale * 2.4, 15, 44);
    this.bracket(p.x, p.y, r, r, EMBER, 0.95);
    if (Math.hypot(p.x - x, p.y - y) < 46) return;
    this.keycap('G', p.x - 24, p.y + r + 16);
    this.text('Spit', p.x + 12, p.y + r + 16, 16, EMBER, 0.95);
  }

  private grabbing(): void {
    const { g, sim } = this;
    const { grab } = sim;
    const c = sim.rupture.charging || grab.incoming?.ready ? null : grab.candidate;
    this.catching();
    if (c) {
      const p = this.project(this.middle(c, W));
      if (p.on) {
        const size = c.kind === 'mosa' ? 2.6 * c.ref.scale : c.kind === 'mast' ? c.ref.parts.h * 0.3 : c.kind === 'debris' ? Math.max(1.7, c.ref.radius * 1.25, c.ref.half * 0.7) : 1.7;
        const r = c.kind === 'ship' ? clamp(p.scale * c.ref.cls.length * 0.32, 40, 190) : clamp(p.scale * size, 16, 130) * (c.kind === 'mast' ? 0.4 : 1);
        const ry = c.kind === 'ship' ? r * 0.42 : c.kind === 'mast' ? r / 0.4 : r;
        this.bracket(p.x, p.y, r, ry, FOAM, 0.9);
        const y = clamp(p.y + ry + 20, 40, this.h - 60);
        const s = `Seize ${this.label(c)}`;
        g.font = `700 17px ${SC}`;
        const half = g.measureText(s).width / 2;
        this.boxes.push([p.x - half - 48, y - 13, p.x + half + 18, y + 13]);
        this.keycap('RMB', p.x - half - 26, y);
        this.text(s, p.x + 14, y, 17, FOAM, 0.95);
      }
    }
    const main = grab.main;
    if (!main?.held) return;
    const { what } = main;
    const p = this.project(grab.at);
    const x = clamp(p.x, 130, this.w - 130), y = clamp(p.y, 110, this.h - 190);
    if (((what.kind === 'ship' || what.kind === 'mosa') && what.ref.alive) || what.kind === 'rope') {
      const R = clamp(p.scale * (what.kind === 'ship' ? what.ref.cls.beam * 0.9 : what.kind === 'mosa' ? 5 : 2), 36, 100);
      g.lineWidth = 7;
      g.strokeStyle = 'rgba(2,18,26,.45)';
      g.beginPath();
      g.arc(x, y, R, -TAU * 0.4, -TAU * 0.1);
      g.stroke();
      g.lineWidth = 4;
      g.strokeStyle = rgba(grab.grip < 0.3 ? CORAL : FOAM, 0.95);
      g.beginPath();
      g.arc(x, y, R, -TAU * 0.4, -TAU * 0.4 + TAU * 0.3 * clamp(grab.grip, 0, 1));
      g.stroke();
      this.text(what.kind === 'rope' ? 'Rope' : grab.grip < 0.3 ? 'Slipping' : 'Grip', x, y - R - 16, 15, grab.grip < 0.3 ? CORAL : FOAM, 0.9);
      const half = Math.max(R * 0.81, 34);
      this.boxes.push([x - half, y - R - 26, x + half, y - R * 0.55]);
    }
    if (grab.phase !== 'hold') return;
    const tips: [string, string][] = [];
    const slam = !!grab.anvil(main);
    if (grab.canHurl) tips.push(['LMB', what.kind === 'ship' || what.kind === 'mosa' ? 'Hurl' : what.kind === 'shot' || what.kind === 'rope' ? 'Hurl back' : 'Throw']);
    if (what.kind === 'ship') tips.push(['E', grab.ownMast() ? 'Rip out mast' : slam ? 'Slam together' : 'Crush'], ['C', 'Drag under']);
    else if (slam) tips.push(['E', 'Slam together']);
    else if (what.kind === 'mosa') {
      if (what.ref.alive) tips.push(['E', 'Crush']);
    } else if (what.kind === 'crew') tips.push(['E', 'Devour']);
    else if (what.kind === 'mast') tips.push(['E', 'Wrench out']);
    else if (what.kind === 'rope') tips.push(['E', 'Yank']);
    else if (what.kind === 'shot') {
      if (sim.maw.hungry) tips.push(['E', 'Swallow']);
    } else if (what.kind === 'debris' && what.ref.kind !== 'keg' && what.ref.kind !== 'cannon' && what.ref.kind !== 'anchor') tips.push(['E', 'Crush']);
    if (!grab.candidate) tips.push(['RMB', what.kind === 'ship' || what.kind === 'mosa' || what.kind === 'mast' ? 'Let go' : 'Drop']);
    let total = 0;
    g.font = `700 17px ${SC}`;
    const widths = tips.map(([k, s]) => {
      const n = this.capWidth(k) + 8 + g.measureText(s).width + 22;
      g.font = `700 17px ${SC}`;
      total += n;
      return n;
    });
    let cx = this.w / 2 - total / 2;
    const cy = this.h / 2 + 96;
    this.boxes.push([cx - 6, cy - 14, cx + total - 14, cy + 14]);
    tips.forEach(([k, s], i) => {
      const cw = this.capWidth(k);
      this.keycap(k, cx + cw / 2, cy);
      this.text(s, cx + cw + 8, cy, 17, FOAM, 0.95, 'left');
      cx += widths[i];
    });
  }

  /** Every heart still beating in the water, and the offer to take the one within reach. */
  private hearts(): void {
    const { g, sim } = this, { feast, mosas } = sim;
    if (feast.active) return;
    const beat = lubdub(feast.pulse);
    for (const m of mosas.list) {
      if (!m.heart || m.gone) continue;
      const d = m.chest(W).distanceTo(sim.kraken.body.pos), a = clamp((130 - d) / 40, 0, 1);
      if (a <= 0) continue;
      const near = feast.offer === m, p = this.project(W);
      if (!p.on && !(near && p.front)) continue;
      const r = (near ? clamp(p.scale * 0.95, 12, 24) : 8.5) * (1 + beat * 0.2);
      const x = near ? clamp(p.x, 130, this.w - 130) : p.x, y = near ? clamp(p.y, 90, this.h - 190) : p.y;
      g.beginPath();
      g.moveTo(x, y + r);
      g.bezierCurveTo(x - r * 1.75, y - r * 0.1, x - r * 0.95, y - r * 1.25, x, y - r * 0.42);
      g.bezierCurveTo(x + r * 0.95, y - r * 1.25, x + r * 1.75, y - r * 0.1, x, y + r);
      g.closePath();
      g.lineWidth = 3.4;
      g.strokeStyle = `rgba(2,18,26,${(a * 0.6).toFixed(3)})`;
      g.stroke();
      g.fillStyle = rgba(CORAL, a * (0.72 + beat * 0.28));
      g.fill();
      if (!near) {
        this.text(`${Math.round(d)} m`, x, y + r + 11, 13, FOAM, a * 0.8);
        continue;
      }
      const s = 'Tear out the heart', ty = y - r - 22;
      g.font = `700 18px ${SC}`;
      const half = g.measureText(s).width / 2, cw = this.capWidth('E');
      this.boxes.push([x - half - cw - 4, ty - 14, x + half + 20, ty + 14]);
      this.keycap('E', x - half - 6, ty);
      this.text(s, x + cw / 2 + 2, ty, 18, EMBER, 1);
    }
  }

  private capWidth(k: string): number {
    const { g } = this;
    g.font = `700 14px ${SC}`;
    const w = Math.max(24, g.measureText(k).width + 14);
    g.font = `700 17px ${SC}`;
    return w;
  }

  private keycap(k: string, x: number, y: number): void {
    const { g } = this;
    const w = this.capWidth(k), h = 23;
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, 5);
    g.fillStyle = 'rgba(4,30,42,.78)';
    g.fill();
    g.lineWidth = 1.4;
    g.strokeStyle = rgba(FOAM, 0.75);
    g.stroke();
    g.font = `700 14px ${SC}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = rgba(FOAM, 1);
    g.fillText(k, x, y + 0.5);
    g.font = `700 17px ${SC}`;
  }

  private bracket(x: number, y: number, rx: number, ry: number, c: string, a: number): void {
    const { g } = this;
    const l = Math.min(rx, ry) * 0.38;
    for (const [w, s] of [[4.4, 'rgba(2,18,26,.4)'], [2, rgba(c, a)]] as const) {
      g.lineWidth = w;
      g.strokeStyle = s;
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        g.beginPath();
        g.moveTo(x + sx * (rx - l), y + sy * ry);
        g.quadraticCurveTo(x + sx * rx, y + sy * ry, x + sx * rx, y + sy * (ry - l));
        g.stroke();
      }
    }
  }

  // ---------------------------------------------------------------- feedback

  private arcs(dt: number): void {
    const { g, w, h, sim } = this;
    for (let i = this.wounds.length - 1; i >= 0; i--) {
      const o = this.wounds[i];
      o.t += dt;
      const k = 1 - o.t / 1.3;
      if (k <= 0) {
        this.wounds.splice(i, 1);
        continue;
      }
      const b = sim.rig.bearing(o.from);
      const a = b.yaw - TAU / 4;
      const R = Math.min(w, h) * 0.2;
      const span = 0.16 + o.k * 0.26;
      g.lineWidth = 4 + o.k * 7;
      g.strokeStyle = rgba(CORAL, k * (0.35 + 0.6 * o.k));
      g.beginPath();
      g.arc(w / 2, h / 2, R, a - span, a + span);
      g.stroke();
    }
  }

  private points(dt: number): void {
    const { g, boxes } = this;
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const o = this.pops[i];
      o.t += dt;
      const life = 1.1 + o.tier * 0.6;
      const k = o.t / life;
      if (k >= 1) {
        this.pops.splice(i, 1);
        continue;
      }
      W.copy(o.pos).setY(o.pos.y + 3 + o.tier * 2);
      const p = this.project(W);
      if (!p.front) continue;
      const a = smoothstep(0, 0.08, k) * (1 - smoothstep(0.7, 1, k)) * (this.sim.feast.staged ? 0.12 : 1);
      const rise = easeOutCubic(k) * (26 + o.tier * 22);
      const big = o.tier === 2;
      const deed = o.key === 'Overboard' ? (o.n > 1 ? `${o.n} overboard` : 'Overboard') : o.n > 1 ? `${o.key} \u00d7${o.n}` : o.key;
      const text = big ? deed : `${deed}  +${o.sum}`;
      const size = big ? 38 : o.tier ? 19 : 15;
      if (!o.half) {
        g.font = big ? `600 ${size}px ${BLACK}` : `700 ${size}px ${SC}`;
        o.half = g.measureText(text).width / 2 + 6;
      }
      const up = big ? 21 : 11, down = big ? 44 : 11;
      const left = this.taken.left / this.k, top = this.taken.top / this.k;
      const edge = lerp(this.w - 16, Math.min(left - 12, this.w - 16), smoothstep(top - 50, top, p.y - rise + down));
      const x = clamp(p.x, o.half + 16, Math.max(edge - o.half, o.half + 16));
      const floor = x - o.half < 330 ? this.h - 275 : this.h - 130;
      const base = clamp(p.y - rise, 110, floor);
      // Instruments and newer labels keep their place; this one climbs over them, or drops below when there is no sky left.
      let y = base, dir = -1;
      for (let pass = 0; pass < 14; pass++) {
        const hit = boxes.find((b) => x - o.half < b[2] && x + o.half > b[0] && y - up < b[3] && y + down > b[1]);
        if (!hit) break;
        y = dir < 0 ? hit[1] - down - 2 : hit[3] + up + 2;
        if (y < 100) {
          dir = 1;
          y = base;
        }
      }
      boxes.push([x - o.half, y - up, x + o.half, y + down]);
      o.dy = o.fresh ? y - base : damp(o.dy, y - base, 16, dt);
      o.fresh = false;
      y = base + o.dy;
      const pop = 1 + 0.35 * (1 - smoothstep(0, 0.12, k));
      if (big) {
        this.text(text, x, y, size * pop, FOAM, a, 'center', BLACK, 600);
        this.text(`+${o.sum}`, x, y + 30, 23, CORAL, a);
      } else {
        this.text(text, x, y, size * pop, o.tier ? FOAM : BONE, a * (o.tier ? 1 : 0.85));
      }
    }
  }
}
