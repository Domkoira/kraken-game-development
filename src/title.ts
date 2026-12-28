/** The living title picture: a brig sails home through the last light. Something keeps pace below. */
import { Vector3 } from 'three';
import { clamp, damp, lerp } from './core/math';
import type { Ship } from './enemies/ship';
import type { Sim } from './sim';

const A = new Vector3();

export class TitleScene {
  private ship: Ship | null = null;
  private t = 0;
  private readonly wish = new Vector3();
  private readonly shot = { eye: new Vector3(), look: new Vector3(), fov: 52 };
  private readonly look = new Vector3();

  constructor(private readonly sim: Sim) {}

  enter(): void {
    const { sim } = this;
    sim.reset({});
    sim.controlled = false;
    sim.fleet.calm = true;
    sim.world.weather.set('golden', 0);
    this.ship = sim.fleet.spawn('brig', -30, 60, Math.PI * 0.62);
    this.ship.vel.copy(this.ship.fwd).multiplyScalar(3.4);
    A.copy(this.ship.fwd);
    sim.place(this.ship.pos.x - A.x * 8, -23, this.ship.pos.z - A.z * 8, Math.atan2(A.x, A.z));
    sim.pilot = { wish: this.wish, yaw: sim.kraken.body.yaw };
    sim.rig.shot = this.shot;
    this.t = 0;
    this.frame(0);
  }

  leave(): void {
    const { sim } = this;
    sim.fleet.calm = false;
    sim.pilot = null;
    sim.rig.shot = null;
    sim.controlled = true;
    this.ship = null;
  }

  /** Call before the simulation frame. */
  frame(dt: number): void {
    const { sim, ship, shot } = this;
    if (!ship || !sim.pilot) return;
    this.t += dt;
    const b = sim.kraken.body;
    // Keep station under the keel, breathing up and down.
    A.copy(ship.pos).addScaledVector(ship.fwd, -3);
    A.y = -21 + Math.sin(this.t * 0.23) * 3.2;
    A.sub(b.pos);
    this.wish.copy(A).multiplyScalar(0.085);
    if (this.wish.length() > 0.6) this.wish.setLength(0.6);
    // Long gentle turns keep the pair inside open water for as long as the menu stays up.
    const r = Math.hypot(ship.pos.x, ship.pos.z);
    const home = r > 110 ? Math.sign(ship.fwd.x * -ship.pos.z - ship.fwd.z * -ship.pos.x) * -0.5 : 0;
    ship.rudder = clamp(home + Math.sin(this.t * 0.05) * 0.12, -0.6, 0.6);
    sim.pilot.yaw = Math.atan2(ship.fwd.x, ship.fwd.z) + Math.sin(this.t * 0.11) * 0.25;
    const a = Math.atan2(ship.fwd.x, ship.fwd.z) + 1.15 + Math.sin(this.t * 0.06) * 0.22;
    // On a tall, narrow screen stand further off and look straight at them.
    const wide = clamp((sim.rig.camera.aspect - 0.55) / 0.9, 0, 1);
    const d = lerp(43, 47, 0.5 + 0.5 * Math.sin(this.t * 0.09)) * lerp(1.3, 1, wide);
    shot.eye.set(ship.pos.x + Math.sin(a) * d, -25 + Math.sin(this.t * 0.08) * 2.2, ship.pos.z + Math.cos(a) * d);
    // Aim left of the pair so the picture leaves room for the title.
    const aside = lerp(2.5, 15, wide);
    A.set(ship.pos.x - Math.cos(a) * aside, lerp(-13, -10.5, wide), ship.pos.z + Math.sin(a) * aside);
    if (dt === 0) this.look.copy(A);
    this.look.set(damp(this.look.x, A.x, 2, dt), damp(this.look.y, A.y, 2, dt), damp(this.look.z, A.z, 2, dt));
    shot.look.copy(this.look);
  }
}
