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

/** Jolly Roger variants. `style` picks bones, crossed harpoons or the dread fleet's drowned crown. */
export function makeFlagTexture(style: 0 | 1 | 2): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 160;
  const g = c.getContext('2d')!;
  g.fillStyle = ['#15161c', '#122a35', '#2a070b'][style];
  g.fillRect(0, 0, 256, 160);
  g.strokeStyle = g.fillStyle = ['#e9e4d6', '#d6e6e4', '#e8c8b0'][style];
  g.lineWidth = 11;
  g.lineCap = 'round';
  const x = 128, y = 72;
  for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(x - 54 * s, y + 52);
    g.lineTo(x + 54 * s, y - 22);
    g.stroke();
    if (style === 1) {
      g.beginPath();
      g.moveTo(x + 70 * s, y - 33);
      g.lineTo(x + 40 * s, y - 27);
      g.lineTo(x + 53 * s, y - 8);
      g.fill();
    } else {
      for (const e of [-1, 1]) {
        g.beginPath();
        g.arc(x + (e * 57 - 3) * s, y + (e > 0 ? -24 : 54) + 5, 8, 0, TAU);
        g.arc(x + (e * 57 + 3) * s, y + (e > 0 ? -24 : 54) - 5, 8, 0, TAU);
        g.fill();
      }
    }
  }
  g.beginPath();
  g.arc(x, y - 6, 31, 0, TAU);
  g.fill();
  g.fillRect(x - 17, y + 14, 34, 23);
  if (style === 2) {
    g.beginPath();
    g.moveTo(x - 33, y - 30);
    for (let i = 0; i <= 6; i++) g.lineTo(x - 33 + i * 11, y - (i % 2 ? 62 : 38));
    g.lineTo(x + 33, y - 26);
    g.fill();
  }
  g.fillStyle = ['#15161c', '#122a35', '#2a070b'][style];
  for (const s of [-1, 1]) {
    g.beginPath();
    g.ellipse(x + s * 12, y - 6, 8.5, 9.5, s * 0.25, 0, TAU);
    g.fill();
  }
  g.beginPath();
  g.moveTo(x, y + 6);
  g.lineTo(x - 5, y + 15);
  g.lineTo(x + 5, y + 15);
  g.fill();
  for (let i = -1; i <= 1; i++) g.fillRect(x + i * 9 - 1.5, y + 23, 3, 14);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
