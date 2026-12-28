/** All textures are generated at load; the game ships no image files. */
import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat,
  SRGBColorSpace, UnsignedByteType,
} from 'three';
import { RNG, TAU, saturate, smoothstep } from '../core/math';

function tile(data: Uint8Array, n: number): DataTexture {
  const t = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Tileable ripple normals: a random sea of sines with integer wave vectors. RG = slope, B = height. */
export function makeRippleTexture(n = 256): DataTexture {
  const r = new RNG(71);
  const waves: { kx: number; ky: number; a: number; p: number }[] = [];
  while (waves.length < 46) {
    const kx = r.int(-15, 15), ky = r.int(-15, 15);
    const m = Math.hypot(kx, ky);
    if (m < 2 || m > 16) continue;
    waves.push({ kx, ky, a: Math.pow(m, -1.55) * r.range(0.5, 1), p: r.range(0, TAU) });
  }
  const h = new Float32Array(n * n), gx = new Float32Array(n * n), gy = new Float32Array(n * n);
  for (const w of waves) {
    const fx = (TAU * w.kx) / n, fy = (TAU * w.ky) / n;
    for (let y = 0; y < n; y++) {
      const py = fy * y + w.p;
      for (let x = 0; x < n; x++) {
        const ph = fx * x + py;
        const i = y * n + x;
        const c = Math.cos(ph) * w.a;
        h[i] += Math.sin(ph) * w.a;
        gx[i] += c * w.kx;
        gy[i] += c * w.ky;
      }
    }
  }
  const d = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    d[i * 4] = saturate(gx[i] * 0.16 + 0.5) * 255;
    d[i * 4 + 1] = saturate(gy[i] * 0.16 + 0.5) * 255;
    d[i * 4 + 2] = saturate(h[i] * 0.35 + 0.5) * 255;
    d[i * 4 + 3] = 255;
  }
  return tile(d, n);
}

/** R = caustic web, G = bubbly foam, B = soft tileable noise, A = fine grain. */
export function makePatternTexture(n = 256): DataTexture {
  const r = new RNG(905);
  const cells = (g: number) => {
    const p = new Float32Array(g * g * 2);
    for (let i = 0; i < p.length; i++) p[i] = r.next();
    return (x: number, y: number): [number, number] => {
      const cx = Math.floor(x * g), cy = Math.floor(y * g);
      let f1 = 9, f2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const ix = (cx + i + g) % g, iy = (cy + j + g) % g;
          const k = (iy * g + ix) * 2;
          const dx = cx + i + p[k] - x * g, dy = cy + j + p[k + 1] - y * g;
          const q = Math.sqrt(dx * dx + dy * dy);
          if (q < f1) {
            f2 = f1;
            f1 = q;
          } else if (q < f2) f2 = q;
        }
      }
      return [f1, f2];
    };
  };
  const lattice = (g: number) => {
    const p = new Float32Array(g * g);
    for (let i = 0; i < p.length; i++) p[i] = r.next();
    return (x: number, y: number) => {
      const fx = x * g, fy = y * g;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const u = smoothstep(0, 1, fx - x0), v = smoothstep(0, 1, fy - y0);
      const at = (i: number, j: number) => p[((j + g) % g) * g + ((i + g) % g)];
      return (
        (at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u) * (1 - v) +
        (at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u) * v
      );
    };
  };
  const web = cells(7);
  const f1 = cells(12), f2 = cells(27);
  const n1 = lattice(5), n2 = lattice(11), n3 = lattice(23), n4 = lattice(64);
  const d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n;
      const wu = u + 0.018 * Math.sin(TAU * (2 * v + u)), wv = v + 0.018 * Math.cos(TAU * (2 * u - v));
      const [a, b] = web(((wu % 1) + 1) % 1, ((wv % 1) + 1) % 1);
      const ridge = Math.pow(saturate(1 - (b - a) * 1.15), 5);
      const big = f1(u, v)[0], small = f2(u, v)[0];
      const foam = saturate(1.15 - big * 1.05) * 0.6 + saturate(1.1 - small * 1.1) * 0.4;
      const soft = n1(u, v) * 0.5 + n2(u, v) * 0.32 + n3(u, v) * 0.18;
      const i = (y * n + x) * 4;
      d[i] = saturate(ridge) * 255;
      d[i + 1] = saturate(foam) * 255;
      d[i + 2] = saturate(soft) * 255;
      d[i + 3] = saturate(n4(u, v)) * 255;
    }
  }
  return tile(d, n);
}

/**
 * Particle sprite atlas, 4x2 cells of 128 px. White with alpha; tint comes from the instance.
 * 0 soft disc, 1 smoke puff, 2 bubble, 3 droplet, 4 spark, 5 ring, 6 foam, 7 ink wisp
 */
export function makeParticleAtlas(): CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S * 4;
  c.height = S * 2;
  const g = c.getContext('2d')!;
  const r = new RNG(42);
  const cell = (i: number, draw: () => void) => {
    g.save();
    g.beginPath();
    g.rect((i % 4) * S, Math.floor(i / 4) * S, S, S);
    g.clip();
    g.translate((i % 4) * S + S / 2, Math.floor(i / 4) * S + S / 2);
    draw();
    g.restore();
  };
  const disc = (x: number, y: number, rad: number, a: number, inner = 0) => {
    const q = g.createRadialGradient(x, y, inner, x, y, rad);
    q.addColorStop(0, `rgba(255,255,255,${a})`);
    q.addColorStop(0.45, `rgba(255,255,255,${a * 0.48})`);
    q.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = q;
    g.beginPath();
    g.arc(x, y, rad, 0, TAU);
    g.fill();
  };
  cell(0, () => disc(0, 0, 60, 1));
  cell(1, () => {
    for (let i = 0; i < 26; i++) {
      const a = r.range(0, TAU), q = r.range(0, 30);
      disc(Math.cos(a) * q, Math.sin(a) * q, r.range(14, 30), 0.2);
    }
  });
  cell(2, () => {
    const q = g.createRadialGradient(0, 0, 26, 0, 0, 50);
    q.addColorStop(0, 'rgba(255,255,255,0.06)');
    q.addColorStop(0.72, 'rgba(255,255,255,0.3)');
    q.addColorStop(0.9, 'rgba(255,255,255,0.95)');
    q.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = q;
    g.beginPath();
    g.arc(0, 0, 50, 0, TAU);
    g.fill();
    disc(-17, -19, 13, 1);
  });
  cell(3, () => {
    g.scale(0.5, 1);
    disc(0, 0, 58, 1, 6);
    disc(0, 0, 34, 0.8);
  });
  cell(4, () => {
    g.scale(0.16, 1);
    disc(0, 0, 60, 1, 8);
    g.setTransform(1, 0, 0, 1, S / 2, S + S / 2);
    disc(0, 0, 16, 1);
  });
  cell(5, () => {
    const q = g.createRadialGradient(0, 0, 40, 0, 0, 62);
    q.addColorStop(0, 'rgba(255,255,255,0)');
    q.addColorStop(0.62, 'rgba(255,255,255,0.12)');
    q.addColorStop(0.84, 'rgba(255,255,255,0.9)');
    q.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = q;
    g.fillRect(-64, -64, 128, 128);
  });
  cell(6, () => {
    // Spray, not cotton wool: a loose cluster of droplets that thins toward the rim.
    for (let i = 0; i < 260; i++) {
      const a = r.range(0, TAU), q = Math.pow(r.next(), 0.72) * 54;
      const k = 1 - q / 60;
      disc(Math.cos(a) * q, Math.sin(a) * q, r.range(1.6, 3 + 6 * k), r.range(0.2, 0.35 + 0.45 * k), 0.6);
    }
  });
  cell(7, () => {
    for (let i = 0; i < 9; i++) {
      let x = r.range(-14, 14), y = r.range(-14, 14), a = r.range(0, TAU);
      for (let j = 0; j < 14; j++) {
        disc(x, y, 17 - j * 0.8, 0.16);
        a += r.range(-0.7, 0.7);
        x += Math.cos(a) * 4;
        y += Math.sin(a) * 4;
      }
    }
  });
  const t = new CanvasTexture(c);
  t.colorSpace = NoColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  return t;
}

interface Death {
  horns?: boolean;
  crown?: boolean;
  /** Drawn down one side as if the paint had run. */
  runs?: boolean;
}

/** A skull with a grudge, `r` from its middle to its crown. */
function drawSkull(g: CanvasRenderingContext2D, x: number, y: number, r: number, paint: string, hole: string, d: Death = {}): void {
  const P = (px: number, py: number): [number, number] => [x + px * r, y + py * r];
  g.fillStyle = paint;
  if (d.horns) for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(...P(s * 0.62, -0.78));
    g.bezierCurveTo(...P(s * 1.5, -0.8), ...P(s * 1.75, -1.5), ...P(s * 1.25, -2.05));
    g.bezierCurveTo(...P(s * 1.4, -1.45), ...P(s * 1.15, -1.2), ...P(s * 0.3, -1.02));
    g.fill();
  }
  if (d.crown) {
    g.beginPath();
    g.moveTo(...P(-0.92, -0.72));
    for (let i = 0; i <= 8; i++) g.lineTo(...P(-0.96 + i * 0.24, i % 2 ? -1.72 + Math.abs(i - 4) * 0.05 : -1.16));
    g.lineTo(...P(0.92, -0.72));
    g.fill();
  }
  g.beginPath();
  g.moveTo(...P(-0.52, 0.5));
  g.bezierCurveTo(...P(-1.3, 0.34), ...P(-1.22, -1.06), ...P(0, -1.06));
  g.bezierCurveTo(...P(1.22, -1.06), ...P(1.3, 0.34), ...P(0.52, 0.5));
  g.lineTo(...P(0.42, 0.98));
  g.lineTo(...P(-0.42, 0.98));
  g.fill();
  // The jaw hangs a little crooked.
  g.beginPath();
  g.moveTo(...P(-0.62, 0.62));
  g.quadraticCurveTo(...P(-0.62, 1.5), ...P(0.03, 1.52));
  g.quadraticCurveTo(...P(0.66, 1.48), ...P(0.62, 0.6));
  g.lineTo(...P(0.47, 1.1));
  g.lineTo(...P(-0.46, 1.12));
  g.fill();
  if (d.runs) for (const [px, len] of [[-0.34, 0.95], [-0.08, 0.5], [0.16, 1.25], [0.4, 0.62]]) {
    g.beginPath();
    g.roundRect(x + px * r - 0.045 * r, y + 1.3 * r, 0.09 * r, len * r, 0.05 * r);
    g.fill();
  }
  g.fillStyle = g.strokeStyle = hole;
  for (const s of [-1, 1]) {
    // Sockets cut low toward the nose.
    g.beginPath();
    g.moveTo(...P(s * 0.13, 0.05));
    g.quadraticCurveTo(...P(s * 0.4, -0.2), ...P(s * 0.76, -0.4));
    g.quadraticCurveTo(...P(s * 0.86, 0.22), ...P(s * 0.46, 0.3));
    g.quadraticCurveTo(...P(s * 0.2, 0.3), ...P(s * 0.13, 0.05));
    g.fill();
    g.beginPath();
    g.moveTo(...P(0, 0.26));
    g.lineTo(...P(s * 0.17, 0.56));
    g.lineTo(...P(s * 0.03, 0.52));
    g.fill();
  }
  g.lineWidth = r * 0.055;
  for (let i = -2; i <= 2; i++) {
    g.beginPath();
    g.moveTo(...P(i * 0.17, 0.72));
    g.lineTo(...P(i * 0.17, 1.24));
    g.stroke();
  }
  g.lineWidth = r * 0.05;
  g.beginPath();
  g.moveTo(...P(0.28, -1.02));
  g.lineTo(...P(0.2, -0.78));
  g.lineTo(...P(0.36, -0.62));
  g.lineTo(...P(0.27, -0.44));
  g.stroke();
}

/** Two of something, crossed behind the skull. */
function drawCrossed(g: CanvasRenderingContext2D, x: number, y: number, r: number, kind: 'blades' | 'bones' | 'harpoons', paint: string): void {
  g.fillStyle = g.strokeStyle = paint;
  g.lineCap = 'round';
  for (const s of [-1, 1]) {
    g.save();
    g.translate(x, y);
    g.scale(s, 1);
    g.rotate(-0.86);
    if (kind === 'bones') {
      g.lineWidth = r * 0.24;
      g.beginPath();
      g.moveTo(-1.75 * r, 0);
      g.lineTo(1.75 * r, 0);
      g.stroke();
      for (const e of [-1, 1]) for (const q of [-1, 1]) {
        g.beginPath();
        g.arc(e * 1.82 * r, q * 0.17 * r, 0.21 * r, 0, TAU);
        g.fill();
      }
    } else if (kind === 'blades') {
      // Cutlass: a curved blade, a guard, a grip.
      g.beginPath();
      g.moveTo(-1.35 * r, -0.12 * r);
      g.quadraticCurveTo(0.6 * r, -0.62 * r, 2.05 * r, 0.12 * r);
      g.quadraticCurveTo(0.6 * r, -0.2 * r, -1.35 * r, 0.12 * r);
      g.fill();
      g.lineWidth = r * 0.13;
      g.beginPath();
      g.arc(-1.62 * r, 0.02 * r, 0.32 * r, -1.2, 2.6);
      g.stroke();
      g.fillRect(-1.95 * r, -0.08 * r, 0.62 * r, 0.17 * r);
    } else {
      g.lineWidth = r * 0.13;
      g.beginPath();
      g.moveTo(-1.95 * r, 0);
      g.lineTo(1.6 * r, 0);
      g.stroke();
      g.beginPath();
      g.moveTo(2.15 * r, 0);
      g.lineTo(1.45 * r, -0.34 * r);
      g.lineTo(1.62 * r, 0);
      g.lineTo(1.45 * r, 0.34 * r);
      g.fill();
    }
    g.restore();
  }
}

/**
 * The sign attributed to Blackbeard: a horned skeleton that lifts an hourglass to your health with one hand and
 * puts a spear through a bleeding heart with the other.
 */
function drawDeath(g: CanvasRenderingContext2D, x: number, y: number, k: number, paint: string, hole: string, blood: string): void {
  drawSkull(g, x, y - 58 * k, 15 * k, paint, hole, { horns: true });
  g.strokeStyle = g.fillStyle = paint;
  g.lineCap = g.lineJoin = 'round';
  const line = (w: number, ...pts: number[]): void => {
    g.lineWidth = w * k;
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) g.lineTo(x + pts[i] * k, y + pts[i + 1] * k);
    g.stroke();
  };
  line(5, 0, -34, 0, 22);
  for (let i = 0; i < 4; i++) {
    g.lineWidth = 3.6 * k;
    g.beginPath();
    g.ellipse(x, y + (-28 + i * 9) * k, (17 - i * 1.7) * k, 5 * k, 0, 0.15, Math.PI - 0.15);
    g.stroke();
  }
  line(4.6, -19, -30, 19, -30);
  line(7, -11, 24, 11, 24);
  line(4.6, -8, 26, -17, 48, -12, 72, -21, 74);
  line(4.6, 8, 26, 19, 46, 15, 72, 24, 73);
  // One arm up with the glass, one out with the spear.
  line(4.4, -19, -30, -34, -12, -44, -34);
  line(4.4, 19, -30, 33, -10, 47, -20);
  g.beginPath();
  g.moveTo(x - 53 * k, y - 62 * k);
  g.lineTo(x - 35 * k, y - 62 * k);
  g.lineTo(x - 53 * k, y - 36 * k);
  g.lineTo(x - 35 * k, y - 36 * k);
  g.fill();
  line(4, -56, -63, -32, -63);
  line(4, -56, -35, -32, -35);
  line(3.6, 30, -62, 66, 26);
  g.beginPath();
  g.moveTo(x + 72 * k, y + 41 * k);
  g.lineTo(x + 58 * k, y + 28 * k);
  g.lineTo(x + 74 * k, y + 22 * k);
  g.fill();
  g.fillStyle = blood;
  const hx = x + 82 * k, hy = y + 44 * k, r = 9.5 * k;
  g.beginPath();
  g.moveTo(hx, hy + r * 1.7);
  g.bezierCurveTo(hx - r * 2.6, hy - r * 0.2, hx - r * 1.1, hy - r * 1.8, hx, hy - r * 0.5);
  g.bezierCurveTo(hx + r * 1.1, hy - r * 1.8, hx + r * 2.6, hy - r * 0.2, hx, hy + r * 1.7);
  g.fill();
  for (const [dx, dy] of [[-0.9, 2.3], [0.2, 2.9], [1.1, 2.2]]) {
    g.beginPath();
    g.ellipse(hx + dx * r, hy + dy * r, r * 0.2, r * 0.34, 0, 0, TAU);
    g.fill();
  }
}

export type Sign = 'sloop' | 'whaler' | 'brig' | 'warship' | 'dread';

/** What is painted on the sails. Red is the paint, green whatever is painted in blood. */
export function makeEmblemTexture(sign: Sign): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  const paint = '#f00', hole = '#000';
  if (sign === 'dread') drawDeath(g, 116, 124, 1.38, paint, hole, '#0f0');
  else {
    if (sign !== 'warship') drawCrossed(g, 128, 142, 58, sign === 'whaler' ? 'harpoons' : sign === 'sloop' ? 'blades' : 'bones', paint);
    // A moat of bare cloth keeps the skull clear of what is crossed behind it.
    const r = sign === 'warship' ? 82 : 50, y = sign === 'warship' ? 112 : 116;
    g.fillStyle = hole;
    g.beginPath();
    g.ellipse(128, y + r * 0.2, r * 1.16, r * 1.5, 0, 0, TAU);
    if (sign !== 'warship') g.fill();
    drawSkull(g, 128, y, r, paint, hole, { horns: sign === 'brig', crown: sign === 'warship', runs: sign === 'brig' || sign === 'warship' });
  }
  const t = new CanvasTexture(c);
  t.colorSpace = NoColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Black flags. `style` picks crossed blades, crossed harpoons, or the sign the flagship sails under. */
export function makeFlagTexture(style: 0 | 1 | 2): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 240;
  const g = c.getContext('2d')!;
  const cloth = ['#100e12', '#0d1417', '#0c090d'][style], paint = ['#d9d0ba', '#cfdad6', '#ded6c4'][style];
  // Years of wind have eaten the fly.
  g.fillStyle = cloth;
  g.beginPath();
  g.moveTo(0, 0);
  const tears = [372, 340, 380, 318, 366, 352, 384, 330, 372, 346, 378, 322, 370];
  tears.forEach((x, i) => g.lineTo(x, (i / (tears.length - 1)) * 240));
  g.lineTo(0, 240);
  g.fill();
  g.globalCompositeOperation = 'source-atop';
  if (style === 2) drawDeath(g, 168, 116, 1.42, paint, cloth, '#a3121a');
  else {
    drawCrossed(g, 172, 128, 52, style ? 'harpoons' : 'blades', paint);
    g.fillStyle = cloth;
    g.beginPath();
    g.ellipse(172, 112, 53, 68, 0, 0, TAU);
    g.fill();
    drawSkull(g, 172, 100, 46, paint, cloth);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
