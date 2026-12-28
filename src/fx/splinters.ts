/** Instanced chunks of broken ship: they fly, splash, bob on the swell, then sink. */
import { BoxGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { inMedium } from '../render/medium';
import { vrng } from '../core/math';
import { seaHeight } from '../world/waves';

const MAX = 340;

interface Chip {
  p: Vector3;
  v: Vector3;
  q: Quaternion;
  w: Vector3;
  s: Vector3;
  age: number;
  life: number;
  wet: boolean;
}

/** A snapped plank: torn to points along the grain at both ends. */
function shard(): BoxGeometry {
  const g = new BoxGeometry(1, 1, 1, 2, 1, 2);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    if (Math.abs(z) < 0.4) continue;
    const tooth = z > 0 ? (x > 0.2 ? -0.24 : x < -0.2 ? 0.05 : 0.16) : x > 0.2 ? -0.1 : x < -0.2 ? 0.2 : 0.02;
    p.setZ(i, z + tooth);
    p.setX(i, x * 0.86);
  }
  g.computeVertexNormals();
  return g;
}

export class Splinters {
  readonly mesh: InstancedMesh;
  private readonly chips: Chip[] = [];
  private readonly free: Chip[] = [];
  private static readonly m = new Matrix4();
  private static readonly dq = new Quaternion();
  private static readonly s = new Vector3();
  private readonly tint = new Color();

  constructor() {
    const mat = inMedium(new MeshStandardMaterial({ roughness: 0.9 }), { key: 'plain' });
    this.mesh = new InstancedMesh(shard(), mat, MAX);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    for (let i = 0; i < MAX; i++) this.mesh.setColorAt(i, this.tint.setHex(0x8a6a48));
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    for (let i = 0; i < MAX; i++) {
      this.free.push({ p: new Vector3(), v: new Vector3(), q: new Quaternion(), w: new Vector3(), s: new Vector3(), age: 0, life: 1, wet: false });
    }
  }

  burst(pos: Vector3, dir: Vector3, n: number, speed: number, size: number, spread = 0.8): void {
    for (let i = 0; i < n; i++) {
      const c = this.free.pop() ?? this.chips.shift();
      if (!c) return;
      c.p.copy(pos).add(vrng.dir(Splinters.s).multiplyScalar(size * 0.9));
      vrng.dir(c.v).multiplyScalar(spread).add(dir).normalize().multiplyScalar(speed * vrng.range(0.35, 1.15));
      c.v.y += speed * 0.22;
      vrng.dir(c.w).multiplyScalar(vrng.range(3, 14));
      c.q.set(vrng.range(-1, 1), vrng.range(-1, 1), vrng.range(-1, 1), vrng.range(-1, 1)).normalize();
      const long = size * vrng.range(0.5, 1.7);
      c.s.set(size * vrng.range(0.09, 0.26), size * vrng.range(0.05, 0.13), long);
      c.age = 0;
      c.life = vrng.range(5, 11);
      c.wet = pos.y < seaHeight(pos.x, pos.z);
      this.chips.push(c);
    }
  }

  clear(): void {
    this.free.push(...this.chips.splice(0));
    this.mesh.count = 0;
  }

  update(dt: number, onSplash: (p: Vector3) => void): void {
    const { m, dq, s } = Splinters;
    let n = 0;
    for (let i = this.chips.length - 1; i >= 0; i--) {
      const c = this.chips[i];
      c.age += dt;
      if (c.age >= c.life) {
        this.free.push(c);
        this.chips[i] = this.chips[this.chips.length - 1];
        this.chips.pop();
        continue;
      }
      const surf = seaHeight(c.p.x, c.p.z);
      const depth = surf - c.p.y;
      const sinking = c.age > c.life - 2.4;
      if (depth > 0) {
        if (!c.wet) {
          c.wet = true;
          if (c.v.y < -7) onSplash(c.p);
        }
        c.v.multiplyScalar(Math.exp(-2.6 * dt));
        c.w.multiplyScalar(Math.exp(-2.2 * dt));
        c.v.y += (sinking ? -2.2 : Math.min(depth, 2) * 9 - 1.5) * dt;
      } else {
        c.v.y -= 15 * dt;
      }
      c.p.addScaledVector(c.v, dt);
      dq.set(c.w.x * dt * 0.5, c.w.y * dt * 0.5, c.w.z * dt * 0.5, 1).normalize();
      c.q.premultiply(dq);
    }
    for (const c of this.chips) {
      const k = Math.min(1, (c.life - c.age) / 1.2);
      this.mesh.setMatrixAt(n++, m.compose(c.p, c.q, s.copy(c.s).multiplyScalar(k)));
    }
    this.mesh.count = n;
    if (n) this.mesh.instanceMatrix.needsUpdate = true;
  }
}
