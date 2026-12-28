/** Soft luminous ribbons that trace a tentacle's arc, so a swing reads as a shape and not a blur. */
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, Sphere, Vector3, Vector2, type Scene } from 'three';
import { MEDIUM_PARS, U } from '../render/medium';

const N = 20;
const LIFE = 0.26;

export class Ribbon {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly pos = new Float32Array(N * 6);
  /** When each sample was taken, on the ribbon's own clock. Several can fall within one frame. */
  private readonly born = new Float32Array(N);
  private taken = 0;
  private now = 0;
  private head = 0;
  owner: unknown = null;
  live = 0;

  constructor() {
    const g = new BufferGeometry();
    const p = new BufferAttribute(new Float32Array(N * 6), 3), a = new BufferAttribute(new Float32Array(N * 2), 1), e = new Float32Array(N * 2);
    p.setUsage(DynamicDrawUsage);
    a.setUsage(DynamicDrawUsage);
    for (let i = 0; i < N * 2; i++) e[i] = i % 2;
    g.setAttribute('position', p);
    g.setAttribute('aAge', a);
    g.setAttribute('aEdge', new BufferAttribute(e, 1));
    const idx: number[] = [];
    for (let i = 0; i < N - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    g.setIndex(idx);
    g.boundingSphere = new Sphere(new Vector3(), 1e4);
    this.mesh = new Mesh(g, new ShaderMaterial({
      transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending,
      uniforms: { ...U, uCol: { value: new Color(0xbfeff5) }, uGain: { value: 1 }, uSpan: { value: new Vector2() }, uSeed: { value: 0 } },
      vertexShader: 'attribute float aAge; attribute float aEdge; varying float vA; varying float vE; varying vec3 vW; void main(){ vA = aAge; vE = aEdge; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
      fragmentShader: `${MEDIUM_PARS} varying float vA; varying float vE; varying vec3 vW; uniform vec3 uCol; uniform float uGain, uSeed; uniform vec2 uSpan;
        void main(){ float f = max(1.0 - vA / ${LIFE.toFixed(2)}, 0.0);
          // Soft at both ends: a swing starts from nothing, and an arm that rebounds leaves its ribbon behind.
          float q = (vA - uSpan.x) / max(uSpan.y - uSpan.x, 0.001);
          f *= smoothstep(0.0, 0.16, q) * (1.0 - smoothstep(0.7, 1.0, q));
          // Streaks run along the arc, each the path of one stretch of the arm.
          float n = texture2D(uPattern, vec2(vE * 0.8 + uSeed, vA * 0.3 + uSeed * 3.7)).b;
          float a = f * f * smoothstep(0.0, 0.55, vE) * (1.0 - smoothstep(0.8, 1.0, vE)) * (0.42 + 1.1 * smoothstep(0.4, 0.62, n));
          gl_FragColor = vec4(uCol * a * uGain, 1.0); }`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
  }

  begin(owner: unknown, color: number, gain: number): void {
    this.owner = owner;
    this.head = this.taken = this.now = 0;
    this.live = LIFE;
    this.mesh.material.uniforms.uCol.value.setHex(color);
    this.mesh.material.uniforms.uGain.value = gain;
    this.mesh.material.uniforms.uSeed.value = Math.random();
    this.mesh.visible = false;
  }

  push(inner: Vector3, tip: Vector3, dt: number): void {
    const i = this.head % N;
    // The clock has been running since the wind-up.
    if (!this.head) this.taken = this.now;
    this.pos.set([inner.x, inner.y, inner.z, tip.x, tip.y, tip.z], i * 6);
    this.born[i] = this.taken += dt;
    this.head++;
    this.live = LIFE;
  }

  update(dt: number): void {
    if (this.live <= 0) return;
    this.now = Math.max(this.now + dt, this.taken);
    this.live -= dt;
    if (this.live <= 0) {
      this.mesh.visible = false;
      this.owner = null;
      return;
    }
    // A ribbon needs two samples before it has a shape to draw.
    this.mesh.visible = this.head > 1;
    if (!this.mesh.visible) return;
    const g = this.mesh.geometry;
    const p = g.getAttribute('position').array as Float32Array, a = g.getAttribute('aAge').array as Float32Array;
    const n = Math.min(this.head, N);
    let last = 0;
    for (let k = 0; k < N; k++) {
      // Oldest to newest, padding the strip with its final sample.
      const j = k < n ? (this.head - n + k) % N : last;
      last = j;
      for (let c = 0; c < 6; c++) p[k * 6 + c] = this.pos[j * 6 + c];
      a[k * 2] = a[k * 2 + 1] = this.now - this.born[j];
    }
    this.mesh.material.uniforms.uSpan.value.set(this.now - this.born[last], a[0]);
    g.getAttribute('position').needsUpdate = true;
    g.getAttribute('aAge').needsUpdate = true;
  }
}

export class Trails {
  private readonly pool = Array.from({ length: 6 }, () => new Ribbon());
  constructor(scene: Scene) {
    for (const r of this.pool) scene.add(r.mesh);
  }
  take(owner: unknown, color: number, gain: number): Ribbon {
    const r = this.pool.find((q) => !q.owner) ?? this.pool.reduce((a, b) => (a.live < b.live ? a : b));
    r.begin(owner, color, gain);
    return r;
  }
  update(dt: number): void {
    for (const r of this.pool) r.update(dt);
  }
}
