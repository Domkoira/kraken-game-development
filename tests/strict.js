/**
 * Runs in the page before the game does. The shading language leaves some sums without an answer: a power of a negative
 * number, a smoothstep with its edges the wrong way round, the direction of nothing. One graphics card returns something
 * sensible and the next one garbage. This rewrites every shader on its way to the card, three.js's own included, so that
 * such a sum comes out as a number no light could give, on any card, where the `card` suite can find it.
 */
(() => {
  const GLARE = '7.0e6';
  const xyzw = 'xyzw', wide = [2, 3, 4];
  const each = (n, f) => Array.from({ length: n }, (_, i) => f(xyzw[i])).join(', ');
  /** The same rule for vectors, part by part. */
  const parts = (name, args) => wide.map((n) => `vec${n} ${name}(${args.map((a) => `vec${n} ${a}`).join(', ')}) { return vec${n}(${each(n, (c) => `${name}(${args.map((a) => `${a}.${c}`).join(', ')})`)}); }`);
  const rules = [
    `float kx_pow(float x, float y) { return x < 0.0 || (x == 0.0 && y <= 0.0) ? ${GLARE} : pow(x, y); }`,
    ...parts('kx_pow', ['x', 'y']),
    `float kx_smoothstep(float a, float b, float x) { return a >= b ? ${GLARE} : smoothstep(a, b, x); }`,
    ...parts('kx_smoothstep', ['a', 'b', 'x']),
    ...wide.map((n) => `vec${n} kx_smoothstep(float a, float b, vec${n} x) { return vec${n}(${each(n, (c) => `kx_smoothstep(a, b, x.${c})`)}); }`),
    ...wide.map((n) => `vec${n} kx_normalize(vec${n} v) { return dot(v, v) <= 0.0 ? vec${n}(${GLARE}) : normalize(v); }`),
    `float kx_atan(float y, float x) { return x == 0.0 && y == 0.0 ? ${GLARE} : atan(y, x); }`,
    'float kx_atan(float x) { return atan(x); }',
    ...['asin', 'acos'].map((f) => `float kx_${f}(float x) { return abs(x) > 1.0 ? ${GLARE} : ${f}(x); }`),
    `float kx_sqrt(float x) { return x < 0.0 ? ${GLARE} : sqrt(x); }`,
    ...parts('kx_sqrt', ['x']),
    ...['inversesqrt', 'log', 'log2'].map((f) => `float kx_${f}(float x) { return x <= 0.0 ? ${GLARE} : ${f}(x); }`),
  ].join('\n');
  const risky = /\b(pow|smoothstep|normalize|atan|asin|acos|sqrt|inversesqrt|log|log2)\s*\(/g;
  const gl = WebGL2RenderingContext.prototype, hand = gl.shaderSource;
  window.strict = { shaders: 0, missed: 0 };
  gl.shaderSource = function (shader, source) {
    // The rules go in below the last statement about precision, which has to come before any sum.
    let at = -1;
    for (const m of source.matchAll(/precision\s+\w+\s+\w+\s*;/g)) at = m.index + m[0].length;
    if (at < 0) {
      window.strict.missed++;
      return hand.call(this, shader, source);
    }
    window.strict.shaders++;
    return hand.call(this, shader, `${source.slice(0, at)}\n${rules}\n${source.slice(at).replace(risky, 'kx_$1(')}`);
  };
})();
