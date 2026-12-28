/** Owns the environment and pushes the current weather into the shared shader uniforms and lights. */
import { DirectionalLight, HemisphereLight, PointLight, Scene, Vector3, type PerspectiveCamera } from 'three';
import { damp, smoothstep, vrng } from '../core/math';
import { U } from '../render/medium';
import type { Pipeline, QualityProfile } from '../render/pipeline';
import { makePatternTexture, makeRippleTexture } from '../render/textures';
import { Ambience } from './ambience';
import { FoamMap } from './foam';
import { Ocean } from './ocean';
import { Props } from './props';
import { Sky } from './sky';
import { Terrain } from './terrain';
import { Wash } from './wash';
import { sea, seaHeight } from './waves';
import { Lightning, Weather } from './weather';

const ETA = 1 / 1.33;

export class World {
  readonly scene = new Scene();
  readonly terrain = new Terrain();
  readonly foam: FoamMap;
  readonly ocean: Ocean;
  readonly sky = new Sky();
  readonly weather = new Weather();
  readonly lightning = new Lightning();
  readonly props: Props;
  readonly ambience: Ambience;
  readonly sun = new DirectionalLight(0xffffff, 3);
  readonly hemi = new HemisphereLight(0xffffff, 0x224455, 1);
  private readonly flashes: { light: PointLight; power: number; decay: number }[] = [];
  /** Whatever is large enough to stir the sea, refreshed every step. */
  private readonly washes = Array.from({ length: 6 }, () => new Wash());
  private stirring = 0;
  camUnder = false;
  /** Where the lens was at the last draw. */
  readonly eye = new Vector3();
  private surge = 0;
  private surgeAt = 0;

  constructor(profile: QualityProfile) {
    U.uPattern.value = makePatternTexture();
    U.uRipple.value = makeRippleTexture();
    this.foam = new FoamMap(profile.name === 'low' ? 512 : 1024);
    this.ocean = new Ocean(this.foam, profile.ocean);
    this.props = new Props(this.terrain, profile.detail);
    this.ambience = new Ambience(this.terrain, profile.detail);
    this.scene.add(this.sky.mesh, this.terrain.mesh, this.props.group, this.ocean.mesh, this.ambience.group);
    this.scene.add(this.sun, this.sun.target, this.hemi);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -78;
    cam.right = cam.top = 78;
    cam.near = 10;
    cam.far = 420;
    this.sun.shadow.mapSize.set(2048, 2048);
    // As wide as the soft edge (three texels), no wider: more, and a man lying on deck loses his shadow.
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.25;
    this.sun.shadow.radius = 2;
    this.sun.castShadow = profile.shadows;
    // A fixed pool: changing the number of lights would force shader recompiles mid-fight.
    for (let i = 0; i < 3; i++) {
      const light = new PointLight(0xffffff, 0, 130, 1.6);
      this.flashes.push({ light, power: 0, decay: 6 });
      this.scene.add(light);
    }
  }

  applyProfile(p: QualityProfile): void {
    this.sun.castShadow = p.shadows;
    this.ocean.setDensity(p.ocean);
  }

  /** Brief dynamic light for muzzle flashes, explosions and the Rupture. */
  flash(pos: Vector3, color: number, power: number, decay = 7): void {
    let best = this.flashes[0];
    for (const f of this.flashes) if (f.power < best.power) best = f;
    if (power < best.power) return;
    best.light.position.copy(pos);
    best.light.color.setHex(color);
    best.power = power;
    best.decay = decay;
  }

  /** Forget last step's currents. */
  still(): void {
    this.stirring = 0;
  }
  /** Something of this girth is moving through the water here. */
  stir(pos: Vector3, vel: Vector3, girth: number): void {
    if (this.stirring < this.washes.length) this.washes[this.stirring++].set(pos, vel, girth);
  }
  /** How fast the water at `p` is being shoved about, m/s. */
  flow(p: Vector3, out: Vector3): Vector3 {
    out.set(0, 0, 0);
    for (let i = 0; i < this.stirring; i++) this.washes[i].add(p, out);
    return out;
  }
  /** The sea as a hull feels it: the swell, and what passes through and under it. */
  surface(x: number, z: number): number {
    return seaHeight(x, z) + this.ocean.disturbance(x, z);
  }

  private adapt = 0;

  updateWeather(dt: number, onThunder: (near: number) => void): void {
    this.weather.update(dt);
    const w = this.weather.now;
    sea.state = damp(sea.state, w.sea, 0.5, dt);
    // Eyes adapt to foul weather and to depth, but never to the bright side of the surface.
    const down = smoothstep(36, 78, U.uCamSurf.value - this.eye.y);
    this.adapt = damp(this.adapt, this.camUnder ? (1 + w.gloom) * (1 + down * 1.5) - 1 : 0, 1.6, dt);
    this.lightning.update(dt, w.lightning, () => vrng.next(), onThunder);
  }

  /** Copy conditions into uniforms. Call after the camera is final for this frame. `staged`: a composed shot of `focus`. */
  sync(camera: PerspectiveCamera, focus: Vector3, staged: boolean, pipe: Pipeline): void {
    const w = this.weather.now;
    const L = this.weather.sunDir;
    U.uTime.value = sea.time;
    U.uSight.value.set(0, 5, 0).applyQuaternion(camera.quaternion).add(focus);
    U.uVeil.value = staged ? 0 : 1;
    const { pos, vel } = this.washes[0];
    U.uBody.value.copy(pos);
    U.uWash.value.set(vel.x, vel.y, vel.z, this.stirring ? vel.length() : 0);
    U.uSeaState.value = sea.state;
    U.uVortex.value.set(sea.vortexX, sea.vortexZ, sea.vortexDepth, sea.vortexRadius);
    U.uSunDir.value.copy(L);
    U.uSunDirW.value.set(L.x * ETA, 0, L.z * ETA);
    U.uSunDirW.value.y = Math.sqrt(Math.max(0.05, 1 - U.uSunDirW.value.lengthSq()));
    U.uSunColor.value.copy(w.sun).multiplyScalar(w.sunPower / 3);
    U.uSkyTop.value.copy(w.skyTop);
    U.uFogColor.value.copy(w.fog);
    U.uFogSun.value.copy(w.fogSun);
    U.uAirDensity.value = w.airDensity;
    U.uWaterDeep.value.copy(w.deep);
    U.uWaterShallow.value.copy(w.shallow);
    U.uWaterDensity.value = w.waterDensity;
    U.uCausticGain.value = w.caustics;
    U.uLightning.value = this.lightning.level;
    const surf = seaHeight(camera.position.x, camera.position.z);
    this.camUnder = camera.position.y < surf;
    this.eye.copy(camera.position);
    U.uCamSurf.value = surf;
    U.uUnder.value = this.camUnder ? 1 : 0;

    this.sky.uniforms.uCloud.value = w.cloud;
    this.sky.uniforms.uCloudDark.value = w.cloudDark;
    this.sky.uniforms.uStars.value = w.stars;
    this.sky.uniforms.uDisc.value = w.disc;
    this.ocean.glint.value = w.glint;

    this.sun.color.copy(w.sun);
    this.sun.intensity = w.sunPower * (1 + this.lightning.level * 0.6);
    // Keep the shadow frustum glued to texel increments to avoid crawling edges.
    const texel = 156 / 2048;
    const sx = Math.round(focus.x / texel) * texel, sz = Math.round(focus.z / texel) * texel;
    this.sun.target.position.set(sx, 0, sz);
    this.sun.position.set(sx + L.x * 210, L.y * 210, sz + L.z * 210);
    this.hemi.color.copy(w.hemiSky);
    this.hemi.groundColor.copy(w.hemiGround);
    this.hemi.intensity = w.hemiPower * 1.6 + this.lightning.level * 1.5;

    const p = pipe.post;
    p.exposure = w.exposure * (1 + this.adapt);
    p.bloom = w.bloom;
    p.rays = this.camUnder ? w.rays * 2.3 : w.rays;
    p.tint.copy(w.tint);
    p.saturation = w.saturation;
  }

  updateFx(dt: number, camera: PerspectiveCamera): void {
    for (const f of this.flashes) {
      f.power = f.power < 0.5 ? 0 : damp(f.power, 0, f.decay, dt);
      f.light.intensity = f.power;
    }
    this.ocean.update(camera.position.x, camera.position.z);
    // Swell breaking on the stacks keeps a ragged collar of foam around each.
    this.surge += dt * 70;
    const { stacks } = this.props;
    while (this.surge >= 1) {
      this.surge--;
      const s = stacks[this.surgeAt++ % stacks.length];
      if (Math.hypot(s.x - camera.position.x, s.z - camera.position.z) > 260) continue;
      const a = vrng.range(0, Math.PI * 2), r = s.r * vrng.range(0.84, 1.08);
      this.foam.stamp(s.x + Math.cos(a) * r, s.z + Math.sin(a) * r, vrng.range(2, 3.2 + s.r * 0.16), vrng.range(0.25, 0.6));
    }
  }
}
