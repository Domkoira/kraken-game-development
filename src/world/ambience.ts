/** Living detail around the camera: marine snow, light shafts, fish, gulls, rain. */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, ConeGeometry, CustomBlending, DoubleSide, Float32BufferAttribute, Group,
  InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, OneFactor,
  OneMinusSrcAlphaFactor, Points, Quaternion, ShaderMaterial, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RNG, TAU, UP, basisFromForwardUp, clamp, damp } from '../core/math';
import { inMedium, MEDIUM_PARS, U, WASH_GLSL } from '../render/medium';
import type { Terrain } from './terrain';

interface School {
  c: Vector3;
  phase: number;
  speed: number;
  radius: number;
  depth: number;
  cx: number;
  cz: number;
  orbit: number;
}

interface Fish {
  p: Vector3;
  v: Vector3;
  off: Vector3;
  s: School;
  size: number;
  scare: number;
}

export class Ambience {
  readonly group = new Group();
  private readonly rng = new RNG(5150);
  private readonly fish: Fish[] = [];
  private readonly schools: School[] = [];
  private readonly fishMesh: InstancedMesh;
  private readonly gullMesh: InstancedMesh;
  private readonly rainMesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly shaftMat: ShaderMaterial;
  private readonly snowMat: ShaderMaterial;
  private t = 0;

  constructor(private readonly terrain: Terrain, detail: number) {
    this.snowMat = this.snow(Math.round(1100 * detail));
    this.shaftMat = this.shafts(Math.round(30 * detail));
    this.fishMesh = this.makeFish(Math.round(190 * detail));
    this.gullMesh = this.makeGulls(11);
    this.rainMesh = this.makeRain(Math.round(1500 * detail));
  }

  private snow(n: number): ShaderMaterial {
    const g = new BufferGeometry();
    const p = new Float32Array(n * 3);
    for (let i = 0; i < p.length; i++) p[i] = this.rng.next();
    g.setAttribute('position', new BufferAttribute(p, 3));
    const m = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { ...U, uPx: { value: 1 } },
      vertexShader: /* glsl */ `
        ${MEDIUM_PARS}
        ${WASH_GLSL}
        uniform float uPx;
        varying float vA;
        void main() {
          const float B = 84.0;
          vec3 s = position;
          vec3 p = s * B + vec3(sin(uTime * 0.23 + s.y * 44.0) * 1.6, -uTime * (0.25 + s.x * 0.5), cos(uTime * 0.19 + s.x * 37.0) * 1.6);
          vec3 rel = mod(p - cameraPosition + B * 0.5, B) - B * 0.5;
          vec3 w = cameraPosition + rel;
          w += kWash(w);
          vec4 mv = viewMatrix * vec4(w, 1.0);
          gl_Position = projectionMatrix * mv;
          float d = -mv.z;
          gl_PointSize = clamp((0.6 + s.z * 1.5) * 95.0 * uPx / max(d, 1.0), 1.0, 9.0 * uPx);
          vA = (1.0 - smoothstep(14.0, 42.0, length(rel))) * smoothstep(1.0, 5.0, d) * (0.25 + s.z * 0.5);
          if (uUnder < 0.5 || w.y > uCamSurf - 0.4) gl_Position = vec4(3.0, 3.0, 3.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${MEDIUM_PARS}
        varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5);
          float a = (1.0 - smoothstep(0.1, 0.5, r)) * vA;
          gl_FragColor = vec4((uWaterShallow * 0.75 + 0.1) * a, 1.0);
        }`,
    });
    const pts = new Points(g, m);
    pts.frustumCulled = false;
    pts.renderOrder = 14;
    this.group.add(pts);
    return m;
  }

  private shafts(n: number): ShaderMaterial {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const s = new Float32Array(n * 4);
    for (let i = 0; i < s.length; i++) s[i] = this.rng.next();
    g.setAttribute('aSeed', new InstancedBufferAttribute(s, 4));
    g.instanceCount = n;
    const m = new ShaderMaterial({
      transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending,
      uniforms: { ...U, uGain: { value: 1 } },
      vertexShader: /* glsl */ `
        ${MEDIUM_PARS}
        attribute vec4 aSeed;
        varying vec2 vQ; varying float vA; varying float vS;
        void main() {
          const float B = 190.0;
          vec2 a = aSeed.xy * B + uTime * vec2(0.5, 0.3);
          vec2 rel = mod(a - cameraPosition.xz + B * 0.5, B) - B * 0.5;
          vec3 top = vec3(cameraPosition.x + rel.x, uCamSurf + 0.5, cameraPosition.z + rel.y);
          vec3 dir = -uSunDirW;
          vec3 toCam = normalize(cameraPosition - top);
          vec3 side = normalize(cross(dir, toCam));
          // Broad and soft: a narrow one reads as a stray line, not as light.
          float w = 9.0 + aSeed.z * 13.0;
          vec3 p = top + dir * position.y * 86.0 + side * position.x * w * (0.65 + position.y * 0.9);
          vQ = vec2(position.x + 0.5, position.y);
          vS = aSeed.w;
          float r = length(rel);
          vA = (1.0 - smoothstep(B * 0.24, B * 0.5, r)) * smoothstep(6.0, 30.0, r) * step(0.5, uUnder);
          vA *= 0.55 + 0.45 * sin(uTime * (0.35 + aSeed.z * 0.5) + aSeed.w * 40.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${MEDIUM_PARS}
        uniform float uGain;
        varying vec2 vQ; varying float vA; varying float vS;
        void main() {
          float e = sin(vQ.x * 3.14159);
          float st = texture2D(uPattern, vec2(vQ.x * 0.2 + vS * 7.0 + uTime * 0.004, vS + uTime * 0.01)).b;
          float a = e * e * smoothstep(0.1, 1.0, st) * pow(clamp(1.0 - vQ.y, 0.0, 1.0), 1.7) * smoothstep(0.0, 0.14, vQ.y);
          gl_FragColor = vec4(uSunColor * (uWaterShallow + 0.05) * a * vA * uGain * 0.78, 1.0);
        }`,
    });
    const mesh = new Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 13;
    this.group.add(mesh);
    return m;
  }

  private makeFish(n: number): InstancedMesh {
    const body = new ConeGeometry(0.3, 1.3, 6, 3);
    body.rotateX(Math.PI / 2);
    body.scale(0.45, 1, 1);
    body.translate(0, 0, 0.15);
    const back = new ConeGeometry(0.3, 0.7, 6, 1);
    back.rotateX(-Math.PI / 2);
    back.scale(0.45, 1, 1);
    back.translate(0, 0, -0.85);
    const tail = new BufferGeometry();
    tail.setAttribute('position', new Float32BufferAttribute([0, 0, -1, 0, 0.42, -1.65, 0, -0.42, -1.65], 3));
    tail.setAttribute('normal', new Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
    tail.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    const geo = mergeGeometries([body.toNonIndexed(), back.toNonIndexed(), tail]);
    const mat = inMedium(new MeshStandardMaterial({ roughness: 0.35, metalness: 0.35, side: DoubleSide }), {
      key: 'fish',
      vPos: /* glsl */ `
        #ifdef USE_INSTANCING
          transformed.x += sin(uTime * 11.0 + instanceMatrix[3].x * 2.0 + transformed.z * 2.6) * 0.16 * (1.0 - smoothstep(-1.6, 0.5, transformed.z));
        #endif`,
      fEmissive: `totalEmissiveRadiance += diffuseColor.rgb * 0.12;`,
    });
    const im = new InstancedMesh(geo, mat, n);
    im.frustumCulled = false;
    const tints = [0xffc65c, 0xbfe8f0, 0xff8f6b, 0x9fd6ff, 0xe8f0d0];
    const per = Math.ceil(n / 5);
    const c = new Color();
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + 0.4;
      this.schools.push({
        c: new Vector3(), phase: this.rng.range(0, TAU), speed: this.rng.range(0.028, 0.05), radius: this.rng.range(5, 10),
        depth: this.rng.range(-13, -36), cx: Math.cos(a) * 92, cz: Math.sin(a) * 92, orbit: this.rng.range(30, 62),
      });
    }
    for (let i = 0; i < n; i++) {
      const s = this.schools[Math.min(4, Math.floor(i / per))];
      const off = this.rng.dir(new Vector3()).multiplyScalar(s.radius * Math.cbrt(this.rng.next()));
      off.y *= 0.55;
      const size = this.rng.range(0.55, 1.15);
      this.fish.push({ p: new Vector3(s.cx, s.depth, s.cz).add(off), v: new Vector3(0, 0, 1), off, s, size, scare: 0 });
      im.setColorAt(i, c.setHex(tints[this.schools.indexOf(s)]));
    }
    this.group.add(im);
    return im;
  }

  private makeGulls(n: number): InstancedMesh {
    const g = new BufferGeometry();
    const p: number[] = [];
    for (const s of [-1, 1]) {
      p.push(0, 0, 0.35, s * 1.1, 0.18, 0.12, 0, 0, -0.3);
      p.push(s * 1.1, 0.18, 0.12, s * 2.3, 0.02, -0.35, s * 0.95, 0.14, -0.3);
      p.push(0, 0, -0.3, s * 1.1, 0.18, 0.12, s * 0.95, 0.14, -0.3);
    }
    p.push(-0.13, 0, 0.7, 0.13, 0, 0.7, 0, 0, -0.85);
    g.setAttribute('position', new Float32BufferAttribute(p, 3));
    g.computeVertexNormals();
    const mat = inMedium(new MeshStandardMaterial({ color: 0xf2f4f2, roughness: 0.9, side: DoubleSide }), {
      key: 'gull',
      vPos: /* glsl */ `
        #ifdef USE_INSTANCING
          transformed.y += abs(transformed.x) * sin(uTime * 5.5 + instanceMatrix[3].x * 0.4) * 0.34;
        #endif`,
      fEmissive: `totalEmissiveRadiance += uFogColor * 0.22;`,
    });
    const im = new InstancedMesh(g, mat, n);
    im.frustumCulled = false;
    this.group.add(im);
    return im;
  }

  private makeRain(n: number): Mesh<InstancedBufferGeometry, ShaderMaterial> {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const s = new Float32Array(n * 3);
    for (let i = 0; i < s.length; i++) s[i] = this.rng.next();
    g.setAttribute('aSeed', new InstancedBufferAttribute(s, 3));
    g.instanceCount = n;
    const m = new ShaderMaterial({
      transparent: true, depthWrite: false, side: DoubleSide,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...U, uRain: { value: 0 } },
      vertexShader: /* glsl */ `
        ${MEDIUM_PARS}
        attribute vec3 aSeed; uniform float uRain; varying float vA;
        void main() {
          const vec3 B = vec3(84.0, 46.0, 84.0);
          vec3 fall = vec3(7.0, -47.0 - aSeed.x * 9.0, 4.0);
          vec3 p = aSeed * B + fall * uTime;
          vec3 rel = mod(p - cameraPosition + B * 0.5, B) - B * 0.5;
          vec3 w = cameraPosition + rel;
          vec3 d = normalize(fall);
          vec3 side = normalize(cross(d, w - cameraPosition));
          float len = 1.5;
          // A drop against the lens would be a bar across the picture: none is ever drawn wider than those farther off.
          float far = length(w + d * len * 0.5 - cameraPosition);
          vec3 q = w + d * position.y * len + side * position.x * min(0.035, far * 0.0035);
          vA = uRain * 0.34 * (1.0 - smoothstep(12.0, 42.0, far)) * smoothstep(2.0, 7.0, far) * step(aSeed.z, uRain);
          gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
          if (uUnder > 0.5 || w.y < uCamSurf - 20.0) gl_Position = vec4(3.0, 3.0, 3.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${MEDIUM_PARS}
        varying float vA;
        void main(){ gl_FragColor = vec4((uFogColor * 0.9 + 0.22) * vA, vA * 0.5); }`,
    });
    const mesh = new Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 16;
    mesh.visible = false;
    this.group.add(mesh);
    return mesh;
  }

  private static readonly m = new Matrix4();
  private static readonly q = new Quaternion();
  private static readonly s = new Vector3();
  private static readonly a = new Vector3();
  private static readonly b = new Vector3();

  update(dt: number, kraken: Vector3, krakenSpeed: number, camUnder: boolean, rain: number, rays: number, px: number): void {
    this.t += dt;
    this.snowMat.uniforms.uPx.value = px;
    this.shaftMat.uniforms.uGain.value = rays;
    this.rainMesh.visible = rain > 0.02 && !camUnder;
    this.rainMesh.material.uniforms.uRain.value = rain;
    const { m, q, s, a, b } = Ambience;

    for (const sc of this.schools) {
      const th = this.t * sc.speed + sc.phase;
      sc.c.set(sc.cx + Math.cos(th) * sc.orbit, sc.depth + Math.sin(th * 2.3) * 5, sc.cz + Math.sin(th * 1.3) * sc.orbit);
      sc.c.y = Math.max(sc.c.y, this.terrain.height(sc.c.x, sc.c.z) + 7);
    }
    const fear = 17 + krakenSpeed * 0.35;
    for (let i = 0; i < this.fish.length; i++) {
      const f = this.fish[i];
      a.copy(f.s.c).add(f.off).sub(f.p);
      a.multiplyScalar(0.5);
      if (a.lengthSq() > 49) a.setLength(7);
      b.subVectors(f.p, kraken);
      const d = b.length();
      f.scare = damp(f.scare, d < fear ? 1 : 0, d < fear ? 9 : 0.8, dt);
      if (f.scare > 0.02) {
        b.normalize().multiplyScalar(24 * f.scare);
        b.y *= 0.4;
        a.add(b);
      }
      f.v.lerp(a, 1 - Math.exp(-(2 + f.scare * 5) * dt));
      if (f.v.lengthSq() < 0.4) f.v.setLength(0.65);
      f.p.addScaledVector(f.v, dt);
      f.p.y = clamp(f.p.y, this.terrain.height(f.p.x, f.p.z) + 1, -2.5);
      a.copy(f.v).setY(f.v.y * 0.6);
      basisFromForwardUp(a, UP, q);
      this.fishMesh.setMatrixAt(i, m.compose(f.p, q, s.setScalar(f.size)));
    }
    this.fishMesh.instanceMatrix.needsUpdate = true;

    this.gullMesh.visible = !camUnder && rain < 0.5;
    if (this.gullMesh.visible) {
      for (let i = 0; i < this.gullMesh.count; i++) {
        const th = this.t * (0.1 + (i % 3) * 0.017) + i * 1.9;
        const R = 36 + (i % 4) * 21;
        const cx = (i % 3 - 1) * 76, cz = ((i * 7) % 5 - 2) * 38;
        a.set(cx + Math.cos(th) * R, 31 + (i % 5) * 7 + Math.sin(th * 3) * 3, cz + Math.sin(th) * R);
        b.set(-Math.sin(th), Math.cos(th * 3) * 0.15, Math.cos(th));
        basisFromForwardUp(b, s.set(-Math.cos(th) * 0.45, 1, -Math.sin(th) * 0.45), q);
        this.gullMesh.setMatrixAt(i, m.compose(a, q, s.setScalar(0.85)));
      }
      this.gullMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
