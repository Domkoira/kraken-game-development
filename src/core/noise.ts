/** Deterministic value/gradient noise used for terrain, props and procedural textures. */

function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/** Value noise in [-1, 1]. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const u = fade(x - xi), v = fade(y - yi), w = fade(z - zi);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const x00 = l(hash(xi, yi, zi), hash(xi + 1, yi, zi), u);
  const x10 = l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u);
  const x01 = l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u);
  const x11 = l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u);
  return l(l(x00, x10, v), l(x01, x11, v), w) * 2 - 1;
}

export function fbm3(x: number, y: number, z: number, octaves = 4, gain = 0.5, lac = 2.03): number {
  let a = 1, f = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) {
    s += a * noise3(x * f, y * f, z * f);
    n += a;
    a *= gain;
    f *= lac;
  }
  return s / n;
}

/** Ridged fbm in [0, 1], good for rock crests and trenches. */
export function ridged3(x: number, y: number, z: number, octaves = 4): number {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) {
    const v = 1 - Math.abs(noise3(x * f, y * f, z * f));
    s += a * v * v;
    n += a;
    a *= 0.5;
    f *= 2.07;
  }
  return s / n;
}
