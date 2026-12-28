/** Sky dome above water; pure water scatter when the camera is submerged. */
import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from 'three';
import { MEDIUM_FUNCS, MEDIUM_PARS, U } from '../render/medium';

export class Sky {
  readonly uniforms = {
    uCloud: { value: 0.45 },
    uCloudDark: { value: 0.3 },
    uStars: { value: 0 },
    uDisc: { value: 1 },
  };
  readonly mesh: Mesh;

  constructor() {
    const mat = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: { ...U, ...this.uniforms },
      vertexShader: /* glsl */ `
        varying vec3 vD;
        void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`,
      fragmentShader: /* glsl */ `
        ${MEDIUM_PARS}
        ${MEDIUM_FUNCS}
        uniform float uCloud, uCloudDark, uStars, uDisc;
        varying vec3 vD;
        float cl(vec2 p) {
          float a = texture2D(uPattern, p).b * 0.54;
          a += texture2D(uPattern, p * 2.3 + 0.31 + uTime * 0.0011).b * 0.27;
          a += texture2D(uPattern, p * 5.7 + 0.77 - uTime * 0.0016).b * 0.13;
          a += texture2D(uPattern, p * 13.1 + 0.13).b * 0.06;
          return clamp((a - 0.5) * 2.6 + 0.5, 0.0, 1.0);
        }
        float h21(vec2 p){ p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
        void main() {
          vec3 rd = normalize(vD);
          if (uUnder > 0.5) { gl_FragColor = vec4(kScatter(rd, min(cameraPosition.y - uCamSurf, 0.0) + rd.y * 27.0), 1.0); return; }
          vec3 col = kSky(rd);
          float y = max(rd.y, 0.0);
          float s = max(dot(rd, uSunDir), 0.0);
          col += uSunColor * smoothstep(0.99955, 0.9998, s) * 14.0 * uDisc;
          if (uStars > 0.01 && rd.y > 0.02) {
            vec2 g = vec2(atan(rd.x, rd.z) * 90.0, asin(min(rd.y, 1.0)) * 110.0);
            vec2 id = floor(g); vec2 f = fract(g) - 0.5;
            float n = h21(id);
            vec2 o = vec2(h21(id + 3.1), h21(id + 7.7)) - 0.5;
            float st = step(0.93, n) * (1.0 - smoothstep(0.0, 0.16, length(f - o * 0.6)));
            col += vec3(0.8, 0.9, 1.0) * st * uStars * smoothstep(0.02, 0.3, rd.y) * (0.6 + 0.4 * sin(uTime * 2.0 + n * 90.0)) * 1.6;
          }
          if (rd.y > 0.004) {
            vec2 p = rd.xz / (rd.y + 0.13) * vec2(0.075, 0.1) + uTime * vec2(0.00055, 0.0003);
            float d = cl(p);
            float cov = mix(0.86, 0.12, uCloud);
            float m = smoothstep(cov, cov + 0.34, d);
            float lit = clamp((d - cl(p + uSunDir.xz * 0.016)) * 2.4 + 0.55, 0.0, 1.0);
            vec3 dark = mix(uFogColor, uSkyTop, 0.5) * mix(0.85, 0.28, uCloudDark);
            vec3 bright = mix(uFogColor * 1.15, uFogSun + uSunColor * 0.25, 0.35 + 0.65 * pow(s, 2.0));
            vec3 cc = mix(dark, bright, lit * mix(1.0, 0.45, uCloudDark));
            cc += uSunColor * pow(s, 14.0) * (1.0 - m) * 0.35;
            cc += vec3(0.7, 0.78, 1.0) * uLightning * (0.35 + d);
            col = mix(col, cc, m * smoothstep(0.004, 0.13, rd.y) * 0.94);
          }
          // Below the horizon the dome is only ever seen through the near sea, and what lies behind that is more water.
          // The changeover hides where the sea is already solid, and well short of where its mesh ends.
          float eye = max(cameraPosition.y - uCamSurf, 0.6);
          col = mix(kScatter(rd, -2.0 + rd.y * 24.0), col, smoothstep(-eye / 400.0, -eye / 1200.0, rd.y));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new Mesh(new SphereGeometry(1, 48, 32), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100;
  }
}
