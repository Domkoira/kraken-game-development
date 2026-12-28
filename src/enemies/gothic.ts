/**
 * What the pirates have nailed to their ships to be feared by: skulls, ribs, spikes, spires, cages. Every class
 * has its own trophies, so that a sail on the horizon says what is under it before the hull does. The ruthless
 * go further than the rest.
 */
import {
  BufferGeometry, Color, ConeGeometry, CylinderGeometry, ExtrudeGeometry, Matrix4, Shape, SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { lerp, smoothstep, TAU } from '../core/math';
import { box, limb, tint } from './shapes';
import type { ShipClass } from './shipClasses';
import type { HullForm } from './shipGeometry';

const BONE = new Color(0xb3a684), OLD = new Color(0x857a5f), IRON = new Color(0x26282b), RUST = new Color(0x4a2f22), PIT = new Color(0x060405);

const V = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

/** Put a set of parts where they belong. */
const set = (parts: BufferGeometry[], m: Matrix4, into: BufferGeometry[]): void => {
  for (const g of parts) into.push(g.applyMatrix4(m));
};
const place = (at: Vector3, k: number, tilt = 0, yaw = 0): Matrix4 =>
  new Matrix4().makeTranslation(at.x, at.y, at.z).multiply(new Matrix4().makeRotationY(yaw)).multiply(new Matrix4().makeRotationX(tilt)).multiply(new Matrix4().makeScale(k, k, k));

export interface SkullStyle {
  bone?: Color;
  /** Length of the horns, 0 for none. */
  horns?: number;
  /** How far the jaw hangs open, radians. */
  gape?: number;
  crown?: Color;
  /** Colour of whatever burns behind the eyes, and where to put it. */
  fire?: Color;
}

/** A skull two units across that looks along +Z, chin about 1.3 below the middle. */
export function skull(m: Matrix4, st: SkullStyle, into: BufferGeometry[], glow?: BufferGeometry[]): void {
  const parts: BufferGeometry[] = [];
  const bone = st.bone ?? BONE, shade = bone.clone().multiplyScalar(0.62), c = new Color();
  // Stained toward the bottom and the back.
  const worn = (_x: number, y: number, z: number): Color => c.copy(shade).lerp(bone, smoothstep(-0.9, 0.7, y + z * 0.35));
  const add = (g: BufferGeometry, col: Color | typeof worn = worn): void => void parts.push(tint(g, col));
  add(new SphereGeometry(1, 11, 8).scale(0.93, 0.9, 1.06).translate(0, 0.34, -0.14));
  for (const s of [-1, 1]) {
    add(box(0.74, 0.2, 0.36, 0, 0, 0).rotateZ(s * 0.3).translate(s * 0.42, 0.4, 0.78));
    add(new SphereGeometry(0.3, 7, 5).scale(1, 0.78, 1).translate(s * 0.6, -0.22, 0.52));
    add(new SphereGeometry(0.29, 8, 6).scale(1, 1.1, 0.55).translate(s * 0.37, 0.05, 0.86), PIT);
    if (st.fire && glow) glow.push(tint(new SphereGeometry(0.15, 7, 5).translate(s * 0.37, 0.04, 0.99), st.fire).applyMatrix4(m));
  }
  add(new CylinderGeometry(0.47, 0.38, 0.52, 8).scale(1, 1, 0.92).translate(0, -0.48, 0.48));
  add(new ConeGeometry(0.15, 0.36, 3).translate(0, -0.2, 0.93), PIT);
  const teeth = (y: number): void => {
    for (let i = -2; i <= 2; i++) add(box(0.13, 0.25, 0.1, i * 0.155, y, 0.87 - 0.055 * i * i));
  };
  teeth(-0.82);
  const upper = parts.length;
  add(box(0.8, 0.2, 0.66, 0, -1.16, 0.5));
  for (const s of [-1, 1]) add(box(0.15, 0.78, 0.26, s * 0.43, -0.84, 0.12));
  teeth(-0.97);
  // The jaw swings about a point below the ears.
  const jaw = new Matrix4().makeTranslation(0, -0.42, 0).multiply(new Matrix4().makeRotationX(0.06 + (st.gape ?? 0))).multiply(new Matrix4().makeTranslation(0, 0.36, 0));
  for (let i = upper; i < parts.length; i++) parts[i].applyMatrix4(jaw);
  if (st.horns) {
    const h = st.horns, old = OLD.clone().multiplyScalar(0.55);
    for (const s of [-1, 1]) {
      const g = limb([V(s * 0.62, 0.72, -0.1), V(s * (0.62 + 0.62 * h), 0.95 + 0.12 * h, -0.2), V(s * (0.62 + h), 0.95 + 0.7 * h, 0), V(s * (0.62 + 0.8 * h), 0.95 + 1.35 * h, 0.35 * h)], (u) => 0.27 * Math.pow(1 - u, 0.75), 6, 9);
      add(g, old);
    }
  }
  if (st.crown) {
    add(new CylinderGeometry(1, 0.95, 0.3, 11, 1, true).scale(0.95, 1, 1.06).translate(0, 0.86, -0.14), st.crown);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU;
      add(new ConeGeometry(0.16, i % 2 ? 0.6 : 0.85, 4).translate(Math.sin(a) * 0.95, 1.3, Math.cos(a) * 1.02 - 0.14), st.crown);
    }
  }
  set(parts, m, into);
}

/** One for a spike: small, rough, and there are many of them. */
function head(m: Matrix4, into: BufferGeometry[]): void {
  const parts = [
    tint(new SphereGeometry(0.2, 6, 5).scale(0.92, 0.95, 1.05), BONE), tint(box(0.2, 0.15, 0.2, 0, -0.19, 0.09), OLD),
    tint(box(0.1, 0.09, 0.08, 0.075, 0, 0.17), PIT), tint(box(0.1, 0.09, 0.08, -0.075, 0, 0.17), PIT),
  ];
  set(parts, m, into);
}

/** A gothic pinnacle: a buttress, a steep four-sided spire and a ball on top. */
function pinnacle(at: Vector3, h: number, r: number, col: Color, into: BufferGeometry[]): void {
  into.push(
    tint(box(r * 2, h * 0.34, r * 2, at.x, at.y + h * 0.17, at.z), col),
    tint(box(r * 2.5, h * 0.05, r * 2.5, at.x, at.y + h * 0.36, at.z), OLD),
    tint(new ConeGeometry(r * 1.35, h * 0.62, 4).rotateY(Math.PI / 4).translate(at.x, at.y + h * 0.69, at.z), col),
    tint(new SphereGeometry(r * 0.34, 5, 4).translate(at.x, at.y + h * 1.01, at.z), OLD),
  );
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) into.push(tint(new ConeGeometry(r * 0.3, h * 0.17, 4).translate(at.x + x * r * 0.92, at.y + h * 0.46, at.z + z * r * 0.92), OLD));
}

/** The outline of a pointed arch, standing on the origin. */
function arch(w: number, h: number): Shape {
  const s = new Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h * 0.52);
  s.quadraticCurveTo(w * 0.47, h * 0.84, 0, h);
  s.quadraticCurveTo(-w * 0.47, h * 0.84, -w / 2, h * 0.52);
  return s;
}

/** A pointed window, centred on x and y, its face on z and its thickness toward the bow. */
export const lancet = (w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry =>
  new ExtrudeGeometry(arch(w, h), { depth: d, bevelEnabled: false, curveSegments: 4 }).translate(x, y - h / 2, z);

/** An iron cage on a chain, and what is left of somebody. Hangs from `at`. */
export function gibbet(at: Vector3, into: BufferGeometry[]): void {
  const top = at.y - 1.1, x = at.x, z = at.z;
  into.push(tint(box(0.06, 1.15, 0.06, x, at.y - 0.55, z), IRON));
  into.push(tint(new ConeGeometry(0.46, 0.42, 6, 1, true).translate(x, top - 0.12, z), IRON));
  for (const y of [-0.32, -1.1, -2]) into.push(tint(new TorusGeometry(0.47, 0.045, 4, 9).rotateX(Math.PI / 2).translate(x, top + y, z), IRON));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    into.push(tint(box(0.05, 1.72, 0.05, x + Math.sin(a) * 0.47, top - 1.16, z + Math.cos(a) * 0.47), IRON));
  }
  head(place(V(x + 0.05, top - 0.72, z + 0.06), 1.05, 0.5, 0.6), into);
  into.push(tint(box(0.3, 0.42, 0.2, x, top - 1.2, z), OLD), tint(box(0.09, 0.62, 0.09, x + 0.12, top - 1.66, z + 0.1), BONE), tint(box(0.09, 0.62, 0.09, x - 0.1, top - 1.66, z + 0.05), BONE));
}

/** A basket of fire on a post. */
function brazier(at: Vector3, fire: Color, into: BufferGeometry[], glow: BufferGeometry[]): void {
  into.push(tint(new CylinderGeometry(0.07, 0.1, 1.5, 5).translate(at.x, at.y + 0.75, at.z), IRON), tint(new CylinderGeometry(0.5, 0.2, 0.5, 7, 1, true).translate(at.x, at.y + 1.7, at.z), IRON));
  for (const [r, h, x, z] of [[0.34, 1.35, 0, 0], [0.2, 0.9, 0.16, 0.1], [0.18, 0.75, -0.15, -0.08]]) glow.push(tint(new ConeGeometry(r, h, 5).translate(at.x + x, at.y + 1.6 + h / 2, at.z + z), fire));
}

export interface Dressing {
  stern: BufferGeometry[];
  bow: BufferGeometry[];
  glow: BufferGeometry[];
}

/** `side` gives the half-breadth of the planking at a station and height. `castle` is the quarterdeck: where it ends and how high it is. */
export function dress(c: ShipClass, f: HullForm, side: (t: number, y: number) => number, castle: { t: number; h: number }, grim: boolean, out: Dressing): void {
  const big = c.length > 40, small = c.length < 20;
  const cTrim = new Color(c.pal.trim), cHull = new Color(c.pal.hull), fire = new Color(grim && c.id !== 'whaler' && c.id !== 'dread' ? 0xff3a12 : c.pal.glow);
  const rail = (t: number): number => f.deck(t) + f.bulwark + 0.05;
  const half = (t: number): BufferGeometry[] => (t < 0.5 ? out.stern : out.bow);

  /** Iron along the rail, leaning out: nothing climbs aboard here. Every so often one has a head on it. */
  const spikes = (t0: number, t1: number, gap: number, len: number, heads: number): void => {
    const n = Math.max(1, Math.round(((t1 - t0) * c.length) / gap));
    for (const s of [-1, 1]) for (let i = 0; i <= n; i++) {
      const t = lerp(t0, t1, i / n), y = rail(t), x = s * (side(t, y - 0.05) + 0.04), z = f.z(t);
      if (Math.abs(t - 0.5) < 0.02) continue;
      half(t).push(tint(new ConeGeometry(0.075, len, 4).translate(0, len / 2, 0).rotateZ(-s * 0.5).translate(x, y - 0.06, z), i % 3 ? IRON : RUST));
      if (heads && i % heads === (s > 0 ? 1 : 3) % heads) head(place(V(x + s * Math.sin(0.5) * len * 0.8, y + Math.cos(0.5) * len * 0.82, z), 1.15, 0.1, s * 1.3), half(t));
    }
  };
  /** Ribs of something very large, bolted to the topsides. */
  const ribs = (ts: number[], low: number, up: number, lean: number, r: number, col: Color): void => {
    for (const s of [-1, 1]) for (const t of ts) {
      // Swept aft as they rise, the way they grew.
      const y0 = low, y1 = rail(t), b0 = side(t, y0), b1 = side(t, y1), z = f.z(t) + up * 0.3, m = (y0 + y1) / 2;
      const path = [V(s * (b0 + 0.1), y0, z - up * 0.42), V(s * (side(t, m) + r * 1.4), m, z), V(s * (b1 + r * 2), y1, z - up * 0.02), V(s * (b1 + r * 2 - lean * 0.25), y1 + up * 0.55, z - up * 0.34), V(s * (b1 - lean), y1 + up, z - up * 0.92)];
      half(t).push(tint(limb(path, (u) => r * (0.72 + 0.5 * Math.sin(u * Math.PI * 0.8)) * (1 - 0.9 * u * u * u), 6, 14), col));
    }
  };
  const nose = V(0, f.deck(1) - 0.1, f.z(1) + c.height * 0.36);

  switch (c.id) {
    case 'sloop':
      // Too poor for anything but one skull. It is a real one.
      skull(place(nose.setZ(nose.z + 0.25), 0.55, 0.2), { gape: grim ? 0.35 : 0.1, fire: grim ? fire : undefined }, out.bow, out.glow);
      if (grim) spikes(0.28, 0.8, 1.7, 0.8, 4);
      break;

    case 'whaler': {
      // Whalebone: a gate of jaws over the bow and an arcade of ribs down either side.
      const t = 0.79, y = f.deck(t);
      for (const s of [-1, 1]) {
        const b = side(t, y);
        out.bow.push(tint(limb([V(s * (b + 0.05), y - 0.9, f.z(t)), V(s * (b + 0.75), y + 2.2, f.z(t) + 0.5), V(s * (b * 0.72), y + 5.2, f.z(t) + 1.1), V(s * -0.12, y + 7.2, f.z(t) + 1.7)], (u) => 0.36 * (1 - 0.62 * u), 6, 12), BONE));
      }
      ribs([0.33, 0.41, 0.49, 0.57, 0.65], -0.2, 2.7, 1.1, 0.2, BONE);
      skull(place(nose, 0.72, 0.22), { gape: 0.3, fire: grim ? fire : undefined }, out.bow, out.glow);
      if (grim) spikes(0.08, 0.3, 1.1, 0.95, 3);
      break;
    }

    case 'brig': {
      // A blade: iron ram, iron rails.
      const g = limb([V(0, 0.5, f.z(0.93)), V(0, 0.15, f.z(1) + 1.6), V(0, 0.55, f.z(1) + 4.1)], (u) => 0.62 * Math.pow(1 - u, 0.8), 6, 8);
      out.bow.push(tint(g, IRON));
      skull(place(nose, 0.82, 0.18), { horns: 1.15, gape: 0.25, fire: grim ? fire : undefined }, out.bow, out.glow);
      spikes(0.3, 0.8, 1.25, 1.05, grim ? 4 : 0);
      for (const s of [-1, 1]) pinnacle(V(s * f.beam(0.02) * 0.9, f.deck(0) + castle.h, f.z(0.02)), 2.6, 0.26, cHull, out.stern);
      break;
    }

    case 'warship': {
      // A fortress with a chapel on the back of it.
      skull(place(nose, 1.15, 0.15), { crown: new Color(c.pal.band), gape: 0.2, fire }, out.bow, out.glow);
      spikes(0.3, 0.78, 2.1, 1.15, grim ? 3 : 0);
      const top = f.deck(0.02) + castle.h * 1.85;
      for (const s of [-1, 1]) {
        pinnacle(V(s * (f.beam(0.01) * 0.95 - 0.35), top, f.z(0.012)), 4.6, 0.42, cHull, out.stern);
        pinnacle(V(s * (f.beam(0.15) * 0.95 - 0.35), top, f.z(0.15)), 3.2, 0.34, cHull, out.stern);
      }
      gable(top, 3.4);
      break;
    }

    case 'dread': {
      // Not so much built as grown over: a cathedral in a ribcage, behind a horned skull.
      skull(place(nose.setZ(nose.z + 0.8).setY(nose.y - 0.4), 2, 0.12), { horns: 1.5, gape: 0.5, fire }, out.bow, out.glow);
      ribs([0.24, 0.31, 0.38, 0.45, 0.55, 0.62, 0.69, 0.76], -c.draft * 0.2, 2.4, 0.9, 0.34, OLD);
      spikes(0.29, 0.79, 3.3, 1.3, 1);
      const top = f.deck(0.02) + castle.h * 1.85;
      for (const s of [-1, 1]) {
        pinnacle(V(s * (f.beam(0.01) * 0.95 - 0.4), top, f.z(0.012)), 7.2, 0.55, cHull, out.stern);
        pinnacle(V(s * (f.beam(0.08) * 0.95 - 0.4), top, f.z(0.08)), 5, 0.42, cHull, out.stern);
        pinnacle(V(s * (f.beam(0.15) * 0.95 - 0.4), top, f.z(0.15)), 5.8, 0.48, cHull, out.stern);
        for (const t of [0.29, 0.84]) brazier(V(s * (f.beam(t) * 0.9 - 0.25), f.deck(t) + (t > 0.8 ? castle.h * 0.62 : 0), f.z(t)), fire, half(t), out.glow);
      }
      gable(top, 5.6);
      break;
    }
  }
  if (big && c.gunDecks === 2) {
    // Whatever they burn on the gun deck shows through the ports.
    const n = Math.ceil(c.guns / 2), red = fire.clone().multiplyScalar(0.34);
    for (const s of [-1, 1]) for (let i = 0; i < n; i++) {
      const t = lerp(0.2, 0.75, i / (n - 1)), y = f.deck(t) - c.height * 0.27;
      out.glow.push(tint(box(0.5, 0.72, 0.86, s * (side(t, y) - 0.145), y, f.z(t)), red));
    }
  }
  if (!small) {
    // Buttresses between the windows of the stern.
    const zt = f.z(0) - 0.3;
    for (const k of [-0.98, 0.98]) out.stern.push(tint(box(0.3, castle.h * 1.5, 0.34, k * f.beam(0) * 0.86, f.deck(0) + castle.h * 0.1, zt), cTrim));
  }

  /** The stern rises to a point, with a round window alight in it. */
  function gable(top: number, h: number): void {
    const w = f.beam(0.01) * 1.55, z = f.z(0.006);
    const s = new Shape();
    s.moveTo(-w / 2, 0);
    s.lineTo(w / 2, 0);
    s.quadraticCurveTo(w * 0.2, h * 0.38, 0, h);
    s.quadraticCurveTo(-w * 0.2, h * 0.38, -w / 2, 0);
    out.stern.push(tint(new ExtrudeGeometry(s, { depth: 0.4, bevelEnabled: false, curveSegments: 5 }).translate(0, top, z), cHull));
    const r = h * 0.17, y = top + h * 0.33;
    out.stern.push(tint(new TorusGeometry(r * 1.12, r * 0.16, 5, 14).translate(0, y, z - 0.02), OLD));
    out.glow.push(tint(new CylinderGeometry(r, r, 0.5, 14).rotateX(Math.PI / 2).translate(0, y, z + 0.2), fire));
    for (let i = 0; i < 4; i++) out.stern.push(tint(box(r * 2.1, r * 0.13, 0.12, 0, 0, 0).rotateZ((i / 4) * Math.PI).translate(0, y, z - 0.09), IRON), tint(box(r * 2.1, r * 0.13, 0.12, 0, 0, 0).rotateZ((i / 4) * Math.PI).translate(0, y, z + 0.49), IRON));
    head(place(V(0, top + h + 0.12, z + 0.2), 2.2, 0, 0), out.stern);
  }
}

/** What goes up a mast: cages at the yardarms, and on the flagship's highest a skull that looks ahead. */
export function hoist(c: ShipClass, index: number, h: number, yardY: number, yardHalf: number, wood: BufferGeometry[], grim: boolean): void {
  const boss = c.id === 'dread';
  if ((c.id === 'warship' && index !== 1) || boss || (grim && c.id === 'brig' && index === 0)) for (const s of [-1, 1]) gibbet(V(s * yardHalf, yardY, 0.1), wood);
  if (boss && index === 1) skull(place(V(0, h + 0.9, 0), 0.95, 0.1), { horns: 0.9, gape: 0.2 }, wood);
}
