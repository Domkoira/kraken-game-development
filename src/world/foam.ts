/**
 * Persistent foam. A top-down texture covering the arena accumulates soft stamps (wakes, splashes,
 * blast rings, blood) and slowly dissolves, so every action leaves a readable trace on the sea.
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, DynamicDrawUsage, HalfFloatType, LinearFilter, Mesh, NoBlending,
  OrthographicCamera, RepeatWrapping, RGBAFormat, Scene, ShaderMaterial, Vector2, WebGLRenderTarget, type WebGLRenderer,
  InstancedBufferAttribute, InstancedBufferGeometry,
} from 'three';

export const FOAM_EXTENT = 340;
const MAX_STAMPS = 320;

export class FoamMap {
  readonly uniforms = { uFoamMap: { value: null as WebGLRenderTarget['texture'] | null } };
  private a: WebGLRenderTarget;
  private b: WebGLRenderTarget;
  private readonly fade: ShaderMaterial;
  private readonly fadeScene = new Scene();
  private readonly stampScene = new Scene();
  private readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly stamps: InstancedBufferAttribute;
  private readonly kinds: InstancedBufferAttribute;
  private readonly geo: InstancedBufferGeometry;
  private count = 0;
  private acc = 0;

  constructor(size = 1024) {
    const make = () =>
      new WebGLRenderTarget(size, size, {
        type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter,
        wrapS: RepeatWrapping, wrapT: RepeatWrapping, depthBuffer: false, generateMipmaps: false,
      });
    this.a = make();
    this.b = make();
    this.fade = new ShaderMaterial({
      blending: NoBlending, depthTest: false, depthWrite: false,
      uniforms: { tPrev: { value: null }, uDt: { value: 0 }, uTexel: { value: new Vector2(1 / size, 1 / size) } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform sampler2D tPrev; uniform float uDt; uniform vec2 uTexel;
        void main(){
          vec4 c = texture2D(tPrev, vUv);
          vec4 n = (texture2D(tPrev, vUv + vec2(uTexel.x, 0.0)) + texture2D(tPrev, vUv - vec2(uTexel.x, 0.0))
                  + texture2D(tPrev, vUv + vec2(0.0, uTexel.y)) + texture2D(tPrev, vUv - vec2(0.0, uTexel.y))) * 0.25;
          c = mix(c, n, clamp(uDt * 2.2, 0.0, 0.5));
          c.r = max(c.r * exp(-uDt * 0.34) - uDt * 0.028, 0.0);
          c.g = max(c.g * exp(-uDt * 0.2) - uDt * 0.02, 0.0);
          gl_FragColor = vec4(min(c.rg, vec2(1.6)), 0.0, 1.0);
        }`,
    });
    const tri = new BufferGeometry();
    tri.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const m = new Mesh(tri, this.fade);
    m.frustumCulled = false;
    this.fadeScene.add(m);

    this.geo = new InstancedBufferGeometry();
    this.geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.stamps = new InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.kinds = new InstancedBufferAttribute(new Float32Array(MAX_STAMPS), 1);
    this.stamps.setUsage(DynamicDrawUsage);
    this.kinds.setUsage(DynamicDrawUsage);
    this.geo.setAttribute('aStamp', this.stamps);
    this.geo.setAttribute('aKind', this.kinds);
    const sm = new Mesh(
      this.geo,
      new ShaderMaterial({
        blending: AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
        vertexShader: /* glsl */ `
          attribute vec4 aStamp; attribute float aKind; varying vec2 vP; varying float vA; varying float vK;
          void main(){ vP = position.xy; vA = aStamp.w; vK = aKind;
            gl_Position = vec4((aStamp.xy + position.xy * aStamp.z) / ${FOAM_EXTENT.toFixed(1)}, 0.0, 1.0); }`,
        fragmentShader: /* glsl */ `
          varying vec2 vP; varying float vA; varying float vK;
          void main(){
            // Ragged edges: real foam never draws a clean circle.
            float th = atan(vP.y, vP.x + 1e-6);
            float r = length(vP) * (1.0 + 0.09 * sin(th * 5.0 + vA * 17.0) + 0.06 * sin(th * 11.0 - vA * 31.0) + 0.035 * sin(th * 23.0));
            if (r > 1.0) discard;
            float disc = pow(1.0 - r, 1.4);
            float ring = smoothstep(0.5, 0.84, r) * (1.0 - smoothstep(0.84, 1.0, r)) * (0.72 + 0.28 * sin(th * 7.0 + vA * 9.0));
            float v = (vK > 1.5 ? ring : disc) * vA;
            gl_FragColor = vK > 0.5 && vK < 1.5 ? vec4(0.0, v, 0.0, 1.0) : vec4(v, 0.0, 0.0, 1.0);
          }`,
      }),
    );
    sm.frustumCulled = false;
    this.stampScene.add(sm);
    this.uniforms.uFoamMap.value = this.a.texture;
  }

  /** kind: 0 foam disc, 1 blood/ink stain, 2 foam ring. */
  stamp(x: number, z: number, radius: number, strength: number, kind: 0 | 1 | 2 = 0): void {
    if (this.count >= MAX_STAMPS || Math.abs(x) > FOAM_EXTENT || Math.abs(z) > FOAM_EXTENT) return;
    this.stamps.setXYZW(this.count, x, z, radius, strength);
    this.kinds.setX(this.count, kind);
    this.count++;
  }

  clear(renderer: WebGLRenderer): void {
    for (const t of [this.a, this.b]) {
      renderer.setRenderTarget(t);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
    }
    renderer.setRenderTarget(null);
  }

  update(renderer: WebGLRenderer, dt: number): void {
    this.acc += dt;
    if (this.count === 0 && this.acc < 1 / 45) return;
    this.fade.uniforms.tPrev.value = this.a.texture;
    this.fade.uniforms.uDt.value = Math.min(this.acc, 0.1);
    this.acc = 0;
    renderer.setRenderTarget(this.b);
    renderer.render(this.fadeScene, this.cam);
    if (this.count > 0) {
      this.geo.instanceCount = this.count;
      this.stamps.addUpdateRange(0, this.count * 4);
      this.kinds.addUpdateRange(0, this.count);
      this.stamps.needsUpdate = true;
      this.kinds.needsUpdate = true;
      renderer.render(this.stampScene, this.cam);
      this.stamps.clearUpdateRanges();
      this.kinds.clearUpdateRanges();
    }
    this.count = 0;
    renderer.setRenderTarget(null);
    [this.a, this.b] = [this.b, this.a];
    this.uniforms.uFoamMap.value = this.a.texture;
  }
}
