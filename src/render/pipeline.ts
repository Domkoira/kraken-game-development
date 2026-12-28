/**
 * Renderer and post chain: HDR scene -> bloom pyramid -> sun shafts -> graded composite.
 * Hand-rolled so that every full-screen cost is explicit and can be scaled by quality level.
 */
import {
  BufferGeometry, Color, Float32BufferAttribute, HalfFloatType, LinearFilter, Mesh, NoBlending, OrthographicCamera,
  PCFShadowMap, type PerspectiveCamera, RGBAFormat, Scene, ShaderMaterial, SRGBColorSpace, NoToneMapping, type Texture,
  Vector2, Vector3, WebGLRenderer, WebGLRenderTarget, type IUniform,
} from 'three';
import { U } from './medium';

export interface QualityProfile {
  name: 'low' | 'medium' | 'high';
  /** Upper bound on device pixel ratio. */
  dpr: number;
  /** Most pixels the scene is drawn at when quality is automatic; dense screens get the rest by upscaling. */
  pixels: number;
  msaa: number;
  bloom: boolean;
  rays: boolean;
  shadows: boolean;
  /** Ocean mesh density multiplier. */
  ocean: number;
  /** Multiplier on particle budgets and scattered props. */
  detail: number;
}

export const PROFILES: Record<'low' | 'medium' | 'high', QualityProfile> = {
  low: { name: 'low', dpr: 1, pixels: 1.5e6, msaa: 0, bloom: true, rays: false, shadows: false, ocean: 0.65, detail: 0.5 },
  medium: { name: 'medium', dpr: 1.25, pixels: 2.6e6, msaa: 2, bloom: true, rays: true, shadows: true, ocean: 0.85, detail: 0.8 },
  high: { name: 'high', dpr: 2, pixels: 4.6e6, msaa: 4, bloom: true, rays: true, shadows: true, ocean: 1, detail: 1 },
};

/** Screen-wide look, written by weather, camera and combat each frame. */
export class PostState {
  exposure = 1;
  bloom = 0.55;
  rays = 0.5;
  saturation = 1.05;
  contrast = 1.04;
  tint = new Color(1, 1, 1);
  vignette = 0.35;
  under = 0;
  wet = 0;
  damage = 0;
  low = 0;
  chroma = 0;
  radial = 0;
  flash = 0;
  flashColor = new Color(0.7, 1, 0.95);
  fade = 0;
  desat = 0;
  letterbox = 0;
}

const VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const pass = (frag: string, uniforms: Record<string, IUniform>): ShaderMaterial =>
  new ShaderMaterial({ vertexShader: VERT, fragmentShader: `varying vec2 vUv;\n${frag}`, uniforms, blending: NoBlending, depthTest: false, depthWrite: false });

const MIPS = 5;

export class Pipeline {
  readonly renderer: WebGLRenderer;
  readonly post = new PostState();
  profile: QualityProfile = PROFILES.high;
  /** Dynamic resolution factor in (0, 1], steered by the frame-time governor. */
  scale = 1;
  /** Hold the scene to the profile's pixel budget. Off when the player asked for a quality by name. */
  thrifty = true;
  width = 1;
  height = 1;

  private main!: WebGLRenderTarget;
  private down: WebGLRenderTarget[] = [];
  private up: WebGLRenderTarget[] = [];
  private raysRT!: WebGLRenderTarget;
  private readonly fsScene = new Scene();
  private readonly fsCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly tri: Mesh;
  private readonly mDown: ShaderMaterial;
  private readonly mUp: ShaderMaterial;
  private readonly mRays: ShaderMaterial;
  private readonly mFinal: ShaderMaterial;
  private readonly sunNdc = new Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;

    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.tri = new Mesh(geo);
    this.tri.frustumCulled = false;
    this.fsScene.add(this.tri);

    this.mDown = pass(/* glsl */ `
      uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uFirst;
      // Clamped at both ends: one bad pixel must not bloom into a blot.
      vec3 s(vec2 o){ return clamp(texture2D(tSrc, vUv + o * uTexel).rgb, 0.0, 40.0); }
      vec3 karis(vec3 c){ return c / (1.0 + max(c.r, max(c.g, c.b))); }
      void main(){
        vec3 a = s(vec2(-1.0)), b = s(vec2(1.0,-1.0)), c = s(vec2(-1.0,1.0)), d = s(vec2(1.0));
        vec3 e = s(vec2(-2.0,0.0)), f = s(vec2(2.0,0.0)), g = s(vec2(0.0,-2.0)), h = s(vec2(0.0,2.0)), m = s(vec2(0.0));
        vec3 col;
        if (uFirst > 0.5) {
          col = (karis(a)+karis(b)+karis(c)+karis(d)) * 0.125 + (karis(e)+karis(f)+karis(g)+karis(h)) * 0.0625 + karis(m) * 0.25;
          col = col / max(1.0 - max(col.r, max(col.g, col.b)), 0.02);
          float l = max(col.r, max(col.g, col.b));
          col *= smoothstep(0.62, 1.7, l);
        } else {
          col = (a+b+c+d) * 0.125 + (e+f+g+h) * 0.0625 + m * 0.25;
        }
        gl_FragColor = vec4(col, 1.0);
      }`, { tSrc: { value: null }, uTexel: { value: new Vector2() }, uFirst: { value: 0 } });

    this.mUp = pass(/* glsl */ `
      uniform sampler2D tSrc; uniform sampler2D tAdd; uniform vec2 uTexel; uniform float uMix;
      vec3 s(vec2 o){ return texture2D(tSrc, vUv + o * uTexel).rgb; }
      void main(){
        vec3 c = s(vec2(0.0)) * 0.25;
        c += (s(vec2(-1.0,0.0)) + s(vec2(1.0,0.0)) + s(vec2(0.0,-1.0)) + s(vec2(0.0,1.0))) * 0.125;
        c += (s(vec2(-1.0)) + s(vec2(1.0,-1.0)) + s(vec2(-1.0,1.0)) + s(vec2(1.0))) * 0.0625;
        gl_FragColor = vec4(texture2D(tAdd, vUv).rgb + c * uMix, 1.0);
      }`, { tSrc: { value: null }, tAdd: { value: null }, uTexel: { value: new Vector2() }, uMix: { value: 0.85 } });

    this.mRays = pass(/* glsl */ `
      uniform sampler2D tSrc; uniform vec2 uSun; uniform float uReach;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 d = (uSun - vUv) * uReach / 26.0;
        vec2 p = vUv + d * h(gl_FragCoord.xy);
        vec3 a = vec3(0.0); float w = 1.0;
        for (int i = 0; i < 26; i++) {
          p += d;
          vec2 q = abs(p - 0.5);
          a += min(texture2D(tSrc, p).rgb, vec3(3.0)) * w * step(max(q.x, q.y), 0.5);
          w *= 0.955;
        }
        gl_FragColor = vec4(a / 17.0, 1.0);
      }`, { tSrc: { value: null }, uSun: { value: new Vector2() }, uReach: { value: 0.9 } });

    this.mFinal = pass(/* glsl */ `
      uniform sampler2D tScene, tBloom, tRays, uPattern;
      uniform float uTime, uAspect;
      uniform float uExposure, uBloom, uRays, uSat, uContrast, uVignette, uUnderFx, uWet, uDamage, uLow, uChroma, uRadial, uFlash, uFade, uDesat, uLetterbox;
      uniform vec3 uTint, uFlashColor;
      vec3 aces(vec3 v){
        v = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777) * v;
        vec3 a = v * (v + 0.0245786) - 0.000090537;
        vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
        v = a / b;
        return clamp(mat3(1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602) * v, 0.0, 1.0);
      }
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 uv = vUv;
        vec2 c = uv - 0.5;
        if (uUnderFx > 0.001) {
          vec2 w = vec2(sin(uv.y * 17.0 + uTime * 1.3) + sin(uv.y * 31.0 - uTime * 1.9) * 0.5, cos(uv.x * 15.0 + uTime * 1.1) + cos(uv.x * 27.0 - uTime * 1.6) * 0.5);
          uv += w * 0.00085 * uUnderFx * (1.0 - smoothstep(0.35, 0.5, max(abs(c.x), abs(c.y))));
        }
        if (uWet > 0.001) {
          vec2 q = vec2(uv.x * uAspect, uv.y) * 0.85;
          float run = texture2D(uPattern, vec2(q.x * 2.3, q.y * 0.55 + uTime * 0.16)).b;
          float blob = texture2D(uPattern, q * 1.6 + vec2(0.0, uTime * 0.05)).b;
          float m = smoothstep(0.52, 0.8, run * 0.6 + blob * 0.55) * uWet;
          uv += vec2(run - 0.5, blob - 0.5) * 0.09 * m;
        }
        vec3 col;
        if (uRadial > 0.001) {
          vec3 acc = vec3(0.0); vec2 st = c * uRadial * 0.022; float j = h(gl_FragCoord.xy);
          for (int i = 0; i < 7; i++) acc += texture2D(tScene, uv - st * (float(i) + j)).rgb;
          col = acc / 7.0;
        } else {
          col = texture2D(tScene, uv).rgb;
        }
        if (uChroma > 0.001) {
          vec2 o = c * dot(c, c) * uChroma * 0.032;
          col.r = texture2D(tScene, uv - o).r;
          col.b = texture2D(tScene, uv + o).b;
        }
        col += texture2D(tBloom, uv).rgb * uBloom;
        if (uRays > 0.0) {
          // The ray pass is quarter-size and dithered: blur the grain out while upsampling.
          vec2 rt = 1.4 / vec2(textureSize(tRays, 0));
          vec3 ry = texture2D(tRays, uv).rgb * 0.28;
          ry += (texture2D(tRays, uv + vec2(rt.x, 0.0)).rgb + texture2D(tRays, uv - vec2(rt.x, 0.0)).rgb + texture2D(tRays, uv + vec2(0.0, rt.y)).rgb + texture2D(tRays, uv - vec2(0.0, rt.y)).rgb) * 0.11;
          ry += (texture2D(tRays, uv + rt).rgb + texture2D(tRays, uv - rt).rgb + texture2D(tRays, uv + vec2(rt.x, -rt.y)).rgb + texture2D(tRays, uv + vec2(-rt.x, rt.y)).rgb) * 0.07;
          col += ry * uRays;
        }
        col *= uExposure * uTint;
        col = mix(col, uFlashColor * 2.4, clamp(uFlash, 0.0, 1.0) * 0.8);
        col = aces(col * 1.35);
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col = mix(vec3(l), col, uSat * (1.0 - uDesat));
        col = mix(vec3(0.5), col, uContrast);
        float r2 = dot(c * vec2(1.0, 0.86), c * vec2(1.0, 0.86));
        float edge = smoothstep(0.08, 0.52, r2);
        col *= 1.0 - edge * uVignette;
        float veins = texture2D(uPattern, vUv * vec2(uAspect, 1.0) * 1.3).r;
        float beat = 0.55 + 0.45 * pow(max(sin(uTime * 5.2), 0.0), 3.0);
        float hurt = clamp(uDamage + uLow * beat * 0.75, 0.0, 1.4) * smoothstep(0.03, 0.42, r2) * (0.8 + veins * 0.9);
        col = mix(col, vec3(0.46, 0.012, 0.028) * (0.35 + l), clamp(hurt, 0.0, 0.92));
        col *= 1.0 - uFade;
        float bar = uLetterbox * 0.105;
        col *= smoothstep(bar - 0.0015, bar + 0.0015, vUv.y) * smoothstep(bar - 0.0015, bar + 0.0015, 1.0 - vUv.y);
        col = clamp(col, 0.0, 1.0);
        col = mix(col * 12.92, 1.055 * pow(col, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));
        col += (h(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) / 210.0;
        gl_FragColor = vec4(col, 1.0);
      }`, {
      tScene: { value: null }, tBloom: { value: null }, tRays: { value: null }, uPattern: U.uPattern,
      uTime: { value: 0 }, uAspect: { value: 1 },
      uExposure: { value: 1 }, uBloom: { value: 0 }, uRays: { value: 0 }, uSat: { value: 1 }, uContrast: { value: 1 },
      uVignette: { value: 0 }, uUnderFx: { value: 0 }, uWet: { value: 0 }, uDamage: { value: 0 }, uLow: { value: 0 },
      uChroma: { value: 0 }, uRadial: { value: 0 }, uFlash: { value: 0 }, uFade: { value: 0 }, uDesat: { value: 0 },
      uLetterbox: { value: 0 }, uTint: { value: new Color(1, 1, 1) }, uFlashColor: { value: new Color(1, 1, 1) },
    });
    this.allocate();
  }

  setProfile(p: QualityProfile): void {
    this.profile = p;
    this.renderer.shadowMap.enabled = p.shadows;
    this.resize(this.width, this.height);
  }

  resize(w: number, h: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    const dpr = Math.min(window.devicePixelRatio || 1, this.profile.dpr);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.allocate();
  }

  setScale(s: number): void {
    if (Math.abs(s - this.scale) < 0.01) return;
    this.scale = s;
    this.allocate();
  }

  private allocate(): void {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const fit = this.thrifty ? Math.min(1, Math.sqrt(this.profile.pixels / (size.x * size.y))) : 1;
    const k = this.scale * fit;
    const w = Math.max(2, Math.round(size.x * k)), h = Math.max(2, Math.round(size.y * k));
    this.main?.dispose();
    this.raysRT?.dispose();
    for (const t of [...this.down, ...this.up]) t.dispose();
    this.down = [];
    this.up = [];
    const opts = { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false } as const;
    this.main = new WebGLRenderTarget(w, h, { ...opts, depthBuffer: true, samples: this.profile.msaa });
    for (let i = 0; i < MIPS; i++) {
      const mw = Math.max(2, w >> (i + 1)), mh = Math.max(2, h >> (i + 1));
      this.down.push(new WebGLRenderTarget(mw, mh, { ...opts, depthBuffer: false }));
      if (i < MIPS - 1) this.up.push(new WebGLRenderTarget(mw, mh, { ...opts, depthBuffer: false }));
    }
    this.raysRT = new WebGLRenderTarget(Math.max(2, w >> 2), Math.max(2, h >> 2), { ...opts, depthBuffer: false });
  }

  /**
   * Build every shader a scene needs, for the target it is drawn into: one built for the screen is a different program,
   * and the right one would then be built in the middle of a fight, the first time its thing comes into view.
   */
  async compile(scene: Scene, camera: PerspectiveCamera): Promise<void> {
    const r = this.renderer;
    r.setRenderTarget(this.main);
    const wait = r.extensions.has('KHR_parallel_shader_compile') ? r.compileAsync(scene, camera) : void r.compile(scene, camera);
    for (const pass of [this.mDown, this.mUp, this.mRays, this.mFinal]) {
      this.tri.material = pass;
      r.setRenderTarget(pass === this.mFinal ? null : this.main);
      r.compile(this.fsScene, this.fsCam);
    }
    r.setRenderTarget(null);
    await wait?.catch(() => {});
  }

  private blit(mat: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.tri.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.fsScene, this.fsCam);
  }

  render(scene: Scene, camera: PerspectiveCamera, realTime: number): void {
    const r = this.renderer;
    r.info.reset();
    r.setRenderTarget(this.main);
    r.clear(true, true, false);
    r.render(scene, camera);

    const p = this.post;
    const f = this.mFinal.uniforms;
    const useBloom = this.profile.bloom;
    let bloomTex: Texture | null = null;
    if (useBloom) {
      let src: WebGLRenderTarget = this.main;
      for (let i = 0; i < MIPS; i++) {
        this.mDown.uniforms.tSrc.value = src.texture;
        this.mDown.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        this.mDown.uniforms.uFirst.value = i === 0 ? 1 : 0;
        this.blit(this.mDown, this.down[i]);
        src = this.down[i];
      }
      for (let i = MIPS - 2; i >= 0; i--) {
        this.mUp.uniforms.tSrc.value = src.texture;
        this.mUp.uniforms.tAdd.value = this.down[i].texture;
        this.mUp.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        this.blit(this.mUp, this.up[i]);
        src = this.up[i];
      }
      bloomTex = src.texture;
    }

    let rays = 0;
    if (useBloom && this.profile.rays && p.rays > 0.01) {
      const under = U.uUnder.value > 0.5;
      const dir = under ? U.uSunDirW.value : U.uSunDir.value;
      this.sunNdc.copy(camera.position).addScaledVector(dir, 900).project(camera);
      const facing = this.sunNdc.z < 1 && this.sunNdc.z > -1;
      if (facing) {
        const off = Math.max(Math.abs(this.sunNdc.x), Math.abs(this.sunNdc.y));
        rays = p.rays * Math.max(0, 1 - Math.max(0, off - 0.9) / 1.1);
        if (rays > 0.01) {
          this.mRays.uniforms.tSrc.value = this.down[1].texture;
          this.mRays.uniforms.uSun.value.set(this.sunNdc.x * 0.5 + 0.5, this.sunNdc.y * 0.5 + 0.5);
          this.blit(this.mRays, this.raysRT);
        }
      }
    }

    f.tScene.value = this.main.texture;
    f.tBloom.value = bloomTex;
    f.tRays.value = this.raysRT.texture;
    f.uTime.value = realTime;
    f.uAspect.value = this.width / this.height;
    f.uExposure.value = p.exposure;
    f.uBloom.value = useBloom ? p.bloom : 0;
    f.uRays.value = rays > 0.01 ? rays : 0;
    f.uSat.value = p.saturation;
    f.uContrast.value = p.contrast;
    f.uTint.value.copy(p.tint);
    f.uVignette.value = p.vignette;
    f.uUnderFx.value = p.under;
    f.uWet.value = p.wet;
    f.uDamage.value = p.damage;
    f.uLow.value = p.low;
    f.uChroma.value = p.chroma;
    f.uRadial.value = p.radial;
    f.uFlash.value = p.flash;
    f.uFlashColor.value.copy(p.flashColor);
    f.uFade.value = p.fade;
    f.uDesat.value = p.desat;
    f.uLetterbox.value = p.letterbox;
    this.blit(this.mFinal, null);
  }
}
