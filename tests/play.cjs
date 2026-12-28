/**
 * Plays the game in a real browser through real key presses, mouse movement, buttons and clicks,
 * and checks that each of them does what the controls page promises.
 *
 *   npm test                    every suite
 *   npm test -- grab harpoon    only these
 *
 * What the arms can do to the world, and what the world does back, is in scenes.cjs.
 *
 * Needs Playwright with Chromium (npm i --no-save playwright && npx playwright install chromium).
 * It serves the game itself for as long as it runs; KRAKEN_URL points it at another address instead,
 * such as a production preview. The page is opened with ?manual, which stops the game clock so the
 * script can step it: runs are fast and repeatable.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const scenes = require('./scenes.cjs');

let address = process.env.KRAKEN_URL;
const JOBS = Number(process.env.JOBS || 3);
const GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

/** One page with the game in it, driven the way a person drives it. */
class Player {
  constructor(page, log) {
    this.p = page;
    this.log = log;
    this.mx = 400;
    this.my = 225;
  }

  check(name, ok, detail = '') {
    this.log.push({ name, ok: !!ok, detail: String(detail) });
  }

  /** Advance the game by this many seconds without drawing. */
  run(s) {
    return this.p.evaluate((t) => K.run(t), s);
  }

  draw() {
    return this.p.evaluate(() => K.frame(1 / 60));
  }

  eval(fn, arg) {
    return this.p.evaluate(fn, arg);
  }

  down(code) {
    return this.p.keyboard.down(code);
  }

  up(code) {
    return this.p.keyboard.up(code);
  }

  async tap(code) {
    await this.down(code);
    await this.run(1 / 60);
    await this.up(code);
    await this.run(1 / 60);
  }

  async hold(code, s) {
    await this.down(code);
    await this.run(s);
    await this.up(code);
  }

  async press(button = 'left') {
    await this.p.mouse.down({ button });
    await this.run(1 / 60);
  }

  async let(button = 'left') {
    await this.p.mouse.up({ button });
    await this.run(1 / 60);
  }

  async click(button = 'left') {
    await this.press(button);
    await this.let(button);
  }

  /** Relative mouse motion, as pointer lock reports it, spread over so many seconds. */
  async drag(dx, dy, over = 0) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 180), Math.round(over * 60));
    for (let i = 0; i < n; i++) {
      // Keep the virtual cursor inside the window: hop back without the game listening.
      if (this.mx + dx / n < 10 || this.mx + dx / n > 790 || this.my + dy / n < 10 || this.my + dy / n > 440) {
        await this.eval(() => (K.input.capturing = false));
        this.mx = 400;
        this.my = 225;
        await this.p.mouse.move(this.mx, this.my);
        await this.eval(() => (K.input.capturing = true));
      }
      this.mx += dx / n;
      this.my += dy / n;
      await this.p.mouse.move(this.mx, this.my);
      await this.run(1 / 60);
    }
  }

  /** Bring the crosshair onto a world point with the mouse. `target` is evaluated in the page. */
  async aim(target, passes = 5) {
    for (let i = 0; i < passes; i++) {
      const d = await this.eval((src) => {
        const t = (0, eval)(`(${src})`)(), rig = K.sim.rig, c = rig.camera.position;
        const dx = t.x - c.x, dy = t.y - c.y, dz = t.z - c.z;
        let yaw = Math.atan2(dx, dz) - rig.yaw;
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        const k = 0.00225 * K.settings.sensitivity;
        return { x: -yaw / k, y: -(Math.atan2(dy, Math.hypot(dx, dz)) - rig.pitch) / k };
      }, target.toString());
      if (Math.abs(d.x) + Math.abs(d.y) < 3) break;
      await this.drag(d.x, d.y);
      await this.run(0.08);
    }
  }

  /** Start a run from the title and clear the sea, so a suite can stage its own scene. */
  async begin() {
    // SEED=n replays every scene with different luck, to see what only ever passed by chance.
    await this.eval((n) => (K.shift = n), Number(process.env.SEED || 0));
    await this.p.click('.title .menu button.lead');
    await this.run(1.2);
    await this.stage();
  }

  /** Empty water, full strength, nobody else around. */
  async stage(depth = 14) {
    await this.eval((d) => {
      const { sim, game } = K;
      K.seed(1);
      game.director.stop();
      sim.clear();
      sim.guard.reset();
      // The game runs faster than the clock on the wall here, which would turn two separate presses into a double tap.
      K.input.clear();
      // Powder on deck only where a suite puts it.
      sim.tuning.powder = 0;
      sim.place(0, -d, 0, 0);
      sim.vitals.reset(3, sim.stats.maxHp, 100);
      K.count = K.count || {};
      if (!K.counting) {
        K.counting = true;
        const emit = sim.events.emit.bind(sim.events);
        sim.events.emit = (name, e) => {
          K.count[name] = (K.count[name] || 0) + 1;
          (K.last = K.last || {})[name] = e;
          emit(name, e);
        };
      }
      K.count = {};
      K.last = {};
      // A ship that keeps still and holds its fire.
      K.dummy = (id, x, z, yaw = Math.PI / 2) => {
        const s = sim.fleet.spawn(id, x, z, yaw);
        s.vel.set(0, 0, 0);
        sim.fleet.captains.delete(s);
        for (const g of s.guns) g.reload = 1e9;
        return (K.ship = s);
      };
    }, depth);
    await this.run(0.4);
  }

  body() {
    return this.eval(() => {
      const { kraken: { body: b }, rig, world, vitals } = K.sim;
      return {
        x: b.pos.x, y: b.pos.y, z: b.pos.z, speed: b.speed, depth: b.depth, yaw: b.yaw, look: rig.yaw, pitch: rig.pitch,
        fx: rig.flat.x, fz: rig.flat.z, rx: rig.right.x, rz: rig.right.z, dist: rig.camera.position.distanceTo(b.pos),
        under: world.camUnder, hp: vitals.hp, energy: vitals.energy, hearts: vitals.hearts,
      };
    });
  }

  count(name) {
    return this.eval((n) => K.count[n] || 0, name);
  }

  state() {
    return this.eval(() => K.game.state);
  }
}

const f1 = (v) => (+v).toFixed(1);

const suites = {
  /** Swimming in every direction, dodging, sprinting, breaching, looking around. */
  async movement(g) {
    await g.begin();
    const go = async (keys, s = 1.2) => {
      await g.stage(24);
      const a = await g.body();
      for (const k of keys) await g.down(k);
      await g.run(s);
      const b = await g.body();
      for (const k of keys) await g.up(k);
      const dx = b.x - a.x, dz = b.z - a.z;
      return { ahead: dx * a.fx + dz * a.fz, right: dx * a.rx + dz * a.rz, up: b.y - a.y, speed: b.speed };
    };
    const w = await go(['KeyW']);
    g.check('W swims forward', w.ahead > 8 && Math.abs(w.right) < 2, `${f1(w.ahead)} m ahead`);
    const s = await go(['KeyS']);
    g.check('S swims back', s.ahead < -6, `${f1(s.ahead)} m`);
    const a = await go(['KeyA']);
    g.check('A strafes left', a.right < -6 && Math.abs(a.ahead) < 3, `${f1(a.right)} m`);
    const d = await go(['KeyD']);
    g.check('D strafes right', d.right > 6 && Math.abs(d.ahead) < 3, `${f1(d.right)} m`);
    const u = await go(['Space']);
    g.check('Space ascends', u.up > 5, `${f1(u.up)} m`);
    const c = await go(['KeyC']);
    g.check('C dives', c.up < -5, `${f1(c.up)} m`);
    const l = await go(['ControlLeft']);
    g.check('Ctrl dives', l.up < -5, `${f1(l.up)} m`);
    const q = await go(['KeyW', 'KeyD', 'Space']);
    g.check('Directions combine', q.ahead > 3 && q.right > 3 && q.up > 3, `${f1(q.ahead)} / ${f1(q.right)} / ${f1(q.up)} m`);
    const sp = await go(['ShiftLeft', 'KeyW']);
    g.check('Shift sprints', sp.speed > w.speed * 1.25, `${f1(w.speed)} to ${f1(sp.speed)} m/s`);

    // Momentum: quick to answer, never instant.
    await g.stage(24);
    await g.down('KeyW');
    await g.run(0.12);
    const early = (await g.body()).speed;
    await g.run(1.2);
    const full = (await g.body()).speed;
    await g.up('KeyW');
    await g.run(0.2);
    const coast = (await g.body()).speed;
    await g.run(2.6);
    const rest = (await g.body()).speed;
    g.check('Accelerates smoothly', early > 1 && early < full * 0.7, `${f1(early)} then ${f1(full)} m/s`);
    g.check('Coasts, then settles', coast > full * 0.4 && rest < full * 0.2, `${f1(coast)} then ${f1(rest)} m/s`);

    for (const [name, act] of [['X dodges', async () => g.tap('KeyX')], ['Double tap dodges', async () => { await g.p.keyboard.press('KeyD'); await g.p.keyboard.down('KeyD'); await g.run(1 / 60); }]]) {
      await g.stage(24);
      await act();
      await g.run(0.15);
      const v = (await g.body()).speed;
      await g.up('KeyD');
      g.check(name, (await g.count('dodge')) === 1 && v > 24, `${f1(v)} m/s`);
    }
    // The page freezes for a second. Two presses made half a second apart meanwhile arrive together.
    await g.stage(24);
    const frozen = g.eval(() => { for (const t = performance.now(); performance.now() - t < 1000;); });
    const keys = [];
    for (const [edge, wait] of [['down', 150], ['up', 60], ['down', 450]]) {
      await new Promise((r) => setTimeout(r, wait));
      keys.push(g.p.keyboard[edge]('KeyD'));
    }
    await Promise.all([frozen, ...keys]);
    await g.run(0.3);
    await g.up('KeyD');
    g.check('Two presses held up by a stutter are not a double tap', (await g.count('dodge')) === 0);

    // Up through the surface and back down again.
    await g.stage(15);
    g.check('Starts with the lens under water', (await g.body()).under);
    await g.hold('Space', 2.6);
    const top = await g.body();
    g.check('Surfaces, and the camera follows', !top.under && top.depth < 3, `depth ${f1(top.depth)} m`);
    await g.stage(30);
    await g.drag(0, -260);
    await g.down('ShiftLeft');
    await g.down('KeyW');
    let peak = -99;
    for (let i = 0; i < 26; i++) {
      await g.run(0.1);
      peak = Math.max(peak, -(await g.body()).depth);
    }
    await g.up('KeyW');
    await g.up('ShiftLeft');
    await g.run(2);
    g.check('Breaches into the air', peak > 3 && (await g.count('breachLeap')) > 0, `${f1(peak)} m up`);
    g.check('Falls back with a slam', (await g.count('breachSlam')) > 0);
    await g.hold('KeyC', 3);
    g.check('Dives back under, camera too', (await g.body()).under);

    // The look is free of the body.
    await g.stage(20);
    g.check('Pointer is captured', await g.eval(() => K.input.locked || K.input.freeLook), await g.eval(() => (K.input.locked ? 'locked' : 'free look')));
    let b0 = await g.body();
    await g.drag(300, 0);
    let b1 = await g.body();
    g.check('Mouse right looks right', b1.look < b0.look - 0.4, `${f1(((b0.look - b1.look) * 180) / Math.PI)} degrees`);
    g.check('Looking does not turn a resting body', Math.abs(b1.yaw - b0.yaw) < 0.05);
    await g.drag(0, 150);
    const b2 = await g.body();
    g.check('Mouse down looks down', b2.pitch < b1.pitch - 0.2);
    await g.eval(() => (K.settings.invertY = true));
    await g.drag(0, 150);
    g.check('Inverted look works', (await g.body()).pitch > b2.pitch + 0.2);
    await g.eval(() => (K.settings.invertY = false));
    await g.stage(24);
    b0 = await g.body();
    await g.p.mouse.wheel(0, 300);
    await g.p.mouse.wheel(0, 300);
    await g.p.mouse.wheel(0, 300);
    await g.run(1.6);
    b1 = await g.body();
    g.check('Wheel zooms out', b1.dist > b0.dist + 3, `${f1(b0.dist)} to ${f1(b1.dist)} m`);
  },

  /** Left mouse: arms swing where you look and break what they meet. */
  async strike(g) {
    await g.begin();
    await g.stage(7);
    await g.eval(() => K.dummy('brig', 0, 25));
    await g.run(0.5);
    await g.aim(() => K.ship.pos);
    const hp = await g.eval(() => K.ship.hp);
    await g.click();
    await g.run(0.7);
    const hp1 = await g.eval(() => K.ship.hp);
    g.check('Left click strikes the ship under the crosshair', hp1 < hp && (await g.count('strikeHit')) > 0, `${f1(hp)} to ${f1(hp1)}`);
    const tilt = await g.eval(() => K.ship.tilt);
    g.check('The ship reels from the blow', tilt > 0.02, `${f1((tilt * 180) / Math.PI)} degrees`);

    await g.stage(7);
    await g.aim(() => ({ x: 0, y: -4, z: 60 }));
    await g.click();
    await g.run(0.8);
    g.check('A miss is a miss', (await g.count('strikeSwing')) === 1 && (await g.count('strikeHit')) === 0);

    // Sweep the deck and the rigging from the surface.
    await g.stage(2);
    await g.eval(() => K.dummy('brig', 0, 22));
    await g.run(0.6);
    for (let i = 0; i < 14; i++) {
      await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 5.5, z: K.ship.pos.z }), 2);
      await g.click();
      await g.run(0.42);
      if (await g.eval(() => !K.ship.alive)) break;
    }
    g.check('Strikes throw pirates overboard', (await g.count('crewOverboard')) > 0, `${await g.count('crewOverboard')} times`);
    g.check('Strikes smash cannons', (await g.count('cannonBreak')) > 0, `${await g.count('cannonBreak')} guns`);

    await g.stage(2);
    await g.eval(() => K.dummy('brig', 0, 21));
    await g.run(0.6);
    for (let i = 0; i < 14 && !(await g.count('mastBreak')); i++) {
      await g.aim(() => K.ship.pieces[0].world(K.ship.pos.clone().set(0, K.ship.parts.masts[1].base + 6, K.ship.parts.masts[1].z), K.ship.pos.clone()), 2);
      await g.click();
      await g.run(0.42);
    }
    g.check('Strikes at the rigging bring down a mast', (await g.count('mastBreak')) > 0);

    await g.stage(7);
    await g.eval(() => K.dummy('sloop', 0, 23));
    await g.run(0.4);
    for (let i = 0; i < 12 && (await g.eval(() => K.ship.alive)); i++) {
      await g.aim(() => K.ship.pos, 2);
      await g.click();
      await g.run(0.45);
    }
    g.check('Enough strikes sink a cutter', (await g.count('shipKilled')) === 1);
    const before = await g.eval(() => K.ship.pos.y);
    await g.run(9);
    const after = await g.eval(() => K.ship.pos.y);
    g.check('It sinks', after < before - 8, `${f1(before)} to ${f1(after)} m`);

    // From hiding the same blow lands harder.
    const blow = async (seen) => {
      await g.stage(12);
      await g.eval((s) => { K.dummy('warship', 0, 24); if (s) K.sim.awareness.reveal(20); }, seen);
      await g.run(0.5);
      await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y - 3.2, z: K.ship.pos.z }));
      const h = await g.eval(() => K.ship.hp);
      await g.click();
      await g.run(0.6);
      return h - (await g.eval(() => K.ship.hp));
    };
    const open = await blow(true), hidden = await blow(false);
    g.check('An ambush hits harder', hidden > open * 1.4, `${f1(open)} seen, ${f1(hidden)} unseen`);
  },

  /** Right mouse: seize, lift, drown, crush, throw, devour. */
  async grab(g) {
    await g.begin();
    const seize = async (id, dist = 20) => {
      await g.stage(8);
      await g.eval(([i, d]) => {
        const s = K.dummy(i, 0, d);
        // Taken by surprise, so nobody hacks at the arms while the test looks around.
        s.hands = 0;
        for (const p of K.sim.crew.all) if (p.ship === s) p.dead = true;
      }, [id, dist]);
      await g.run(0.5);
      await g.aim(() => K.ship.pos);
      await g.click('right');
      await g.run(0.9);
      return g.eval(() => K.sim.grab.holdingShip);
    };
    g.check('Right click seizes a ship', await seize('sloop'));
    const y0 = await g.eval(() => K.ship.pos.y);
    await g.drag(0, -330);
    await g.run(2.4);
    const y1 = await g.eval(() => K.ship.pos.y);
    g.check('Looking up lifts it out of the sea', y1 > y0 + 4, `${f1(y0)} to ${f1(y1)} m`);
    await g.click('left');
    // Forty tonnes are swung back before they are let go.
    await g.run(0.55);
    const v = await g.eval(() => ({ held: K.sim.grab.busy, v: K.ship.vel.length(), thrown: K.ship.thrown }));
    g.check('Left click hurls it', !v.held && v.v > 14, `${f1(v.v)} m/s`);

    g.check('Seized again', await seize('sloop'));
    await g.click('right');
    await g.run(0.3);
    g.check('Right click lets go', !(await g.eval(() => K.sim.grab.busy)) && (await g.eval(() => K.ship.held === 0)));

    g.check('Seizes a brigantine', await seize('brig', 23));
    const hp = await g.eval(() => K.ship.hp);
    await g.tap('KeyE');
    await g.run(0.6);
    g.check('E crushes the hull', (await g.eval(() => K.ship.hp)) < hp && (await g.count('crush')) > 0, `${f1(hp)} to ${f1(await g.eval(() => K.ship.hp))}`);

    g.check('Seized to be drowned', await seize('sloop'));
    const top = await g.eval(() => K.ship.pos.y);
    await g.down('KeyC');
    await g.drag(0, 260);
    await g.run(4.5);
    await g.up('KeyC');
    const low = await g.eval(() => ({ y: K.ship.pos.y, alive: K.ship.alive, how: K.last.shipKilled && K.last.shipKilled.method }));
    g.check('Diving drags it under', low.y < top - 6 || !low.alive, `${f1(top)} to ${f1(low.y)} m${low.alive ? '' : `, sunk by ${low.how}`}`);

    // Small things ride at the tip of one arm.
    await g.stage(5);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor;
      K.item = K.sim.debris.toss('barrel', new V(0, 0, 17), new V());
      K.dummy('sloop', 0, 52);
    });
    await g.run(0.8);
    await g.aim(() => K.item.pos);
    await g.click('right');
    await g.run(0.8);
    g.check('Grabs a floating barrel', await g.eval(() => K.item.held && K.sim.grab.holding));
    await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 1.5, z: K.ship.pos.z }));
    const s0 = await g.eval(() => K.ship.hp);
    await g.click('left');
    await g.run(2.2);
    const s1 = await g.eval(() => K.ship.hp);
    g.check('Throws it at a ship', s1 < s0, `${f1(s0)} to ${f1(s1)}`);

    await g.stage(5);
    await g.eval(() => {
      const s = K.dummy('sloop', 0, 24);
      const p = K.sim.crew.all.find((q) => q.ship === s);
      const V = K.sim.kraken.body.pos.constructor;
      K.sim.crew.eject(p, new V(0, 5, -9));
      K.man = p;
      // He may glance off the rigging on his way. Wait for the splash.
      for (let i = 0; i < 16 && K.man.state !== 'swim'; i++) K.run(0.5);
      K.run(0.6);
      K.sim.vitals.hp = 60;
    });
    await g.aim(() => ({ x: K.man.pos.x, y: K.man.pos.y + 1, z: K.man.pos.z }));
    await g.click('right');
    await g.run(0.8);
    g.check('Picks a single pirate out of the water', await g.eval(() => K.man.state === 'held'), await g.eval(() => K.man.state));
    await g.tap('KeyE');
    await g.run(1.4);
    g.check('E devours him and heals', (await g.count('devour')) === 1 && (await g.eval(() => K.sim.vitals.hp)) > 64, `hp 60 to ${f1(await g.eval(() => K.sim.vitals.hp))}`);

    // A cannonball in the air is never something to grab.
    await g.stage(8);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor;
      const s = K.dummy('sloop', 0, 80);
      K.sim.shots.ball(new V(0, 6, 40), new V(0, 2, -30), 7, s);
    });
    await g.run(0.2);
    await g.aim(() => K.sim.shots.live[0]?.pos ?? { x: 0, y: 0, z: 30 }, 1);
    g.check('Never offers to grab a cannonball', await g.eval(() => K.sim.grab.candidate === null));
  },

  /** The men on deck: walking, knocked flying, sliding, getting up again, dangling from an arm. */
  async pirates(g) {
    await g.begin();
    await g.stage(7);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor, d = new V();
      K.dummy('brig', 0, 25);
      K.men = K.sim.crew.all.filter((p) => p.ship === K.ship);
      // Worst seen so far: stretch of a bone, depth below the planks for longer than an eye would miss, and who did what.
      K.watch = { strain: 0, below: 0, nan: 0, flew: new Set(), fell: new Set(), rose: new Set() };
      const deep = new Map();
      K.look = (s) => {
        for (let t = 0; t < s; t += 1 / 30) {
          K.run(1 / 30);
          for (const p of K.men) {
            if (p.state === 'air') K.watch.flew.add(p);
            if (p.state === 'down') K.watch.fell.add(p);
            if (p.state === 'rise') K.watch.rose.add(p);
            if (!p.doll || p.dead) continue;
            const x = p.doll.x;
            K.watch.strain = Math.max(K.watch.strain, p.doll.strain());
            for (let i = 0; i < 39; i++) if (!Number.isFinite(x[i])) K.watch.nan++;
            if (p.state !== 'down') { deep.delete(p); continue; }
            let low = 0;
            for (let i = 0; i < 39; i += 3) {
              K.ship.pieceAt(p.local.z).local(d.set(x[i], x[i + 1], x[i + 2]), d);
              // A foot against the bulkhead under a raised deck is not a foot below that deck.
              const floor = Math.min(K.ship.plan.floor(d.z - 0.35), K.ship.plan.floor(d.z + 0.35));
              K.ship.plan.at(d.z);
              if (Math.abs(d.x) < K.ship.plan.wall && Math.abs(d.z) < K.ship.cls.length * 0.48) low = Math.max(low, floor - d.y);
            }
            // The least of the last six frames.
            const six = deep.get(p) ?? [];
            six.push(low);
            if (six.length > 6) six.shift();
            deep.set(p, six);
            if (six.length === 6) K.watch.below = Math.max(K.watch.below, Math.min(...six));
          }
        }
      };
      K.tilt = (deg, s) => {
        const b = K.ship.body;
        for (let t = 0; t < s; t += 1 / 60) {
          const roll = Math.atan2(K.ship.right.y, K.ship.up.y), ax = K.ship.fwd.clone().negate();
          b.addTorque(ax.multiplyScalar(b.inertia.z * (((deg * Math.PI) / 180 - roll) * 80 - b.ang.dot(ax) * 20)));
          K.look(1 / 60);
        }
      };
    });
    await g.run(1.5);
    const walk = await g.eval(() => ({ n: K.men.length, up: K.men.filter((p) => p.state === 'deck').length, inside: K.men.every((p) => (K.ship.plan.at(p.local.z), Math.abs(p.local.x) < K.ship.plan.wall)) }));
    g.check('The crew stand and walk about the deck', walk.up === walk.n && walk.n >= 10 && walk.inside, `${walk.up} of ${walk.n}`);

    await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 2.5, z: K.ship.pos.z }));
    for (let i = 0; i < 3; i++) {
      await g.click();
      await g.eval(() => K.look(0.4));
    }
    const hit = await g.eval(() => ({ flew: K.watch.flew.size, fell: K.watch.fell.size }));
    g.check('Blows send some flying and knock others flat', hit.flew > 0 && hit.fell > 0, `${hit.flew} flew, ${hit.fell} fell`);
    await g.eval(() => K.look(7));
    const after = await g.eval(() => ({ rose: K.watch.rose.size, down: K.men.filter((p) => p.state === 'down' || p.state === 'rise').length, up: K.men.filter((p) => p.state === 'deck' && !p.dead).length, sea: K.men.filter((p) => p.state === 'swim').length }));
    g.check('Whoever is still aboard gets up again', after.rose > 0 && after.down <= 1 && after.up > 0, `${after.rose} got up, ${after.up} on deck, ${after.sea} in the sea`);
    g.check('Those thrown clear splash down', (await g.count('crewOverboard')) > 0 === after.sea > 0, `${await g.count('crewOverboard')} splashes`);

    await g.stage(40);
    await g.eval(() => {
      K.dummy('brig', 0, 60);
      K.men = K.sim.crew.all.filter((p) => p.ship === K.ship);
      K.run(0.5);
      K.x0 = K.men.map((p) => p.local.x);
      K.tilt(38, 2.4);
    });
    const slid = await g.eval(() => {
      const low = K.ship.right.y > 0 ? 1 : -1;
      const moved = K.men.map((p, i) => (p.ship ? (p.local.x - K.x0[i]) * low : 3)).filter((d) => d > 1).length;
      return { moved, down: K.watch.fell.size, tilt: K.ship.tilt * 57.3, n: K.men.length };
    });
    g.check('A steep deck slides them down to the low rail', slid.moved >= slid.n * 0.5, `${slid.moved} of ${slid.n} slid at ${f1(slid.tilt)} degrees`);
    await g.eval(() => K.tilt(80, 2.2));
    const over = await g.eval(() => K.men.filter((p) => p.ship !== K.ship).length);
    g.check('On her beam ends she sheds them into the sea', over >= slid.n * 0.6, `${over} of ${slid.n}`);

    await g.stage(5);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor;
      K.dummy('sloop', 0, 32);
      K.men = K.sim.crew.all.filter((q) => q.ship === K.ship);
      K.man = K.men[0];
      K.sim.crew.eject(K.man, new V(0, 6, -14));
      K.look(2.2);
    });
    await g.aim(() => ({ x: K.man.pos.x, y: K.man.pos.y + 1, z: K.man.pos.z }));
    await g.click('right');
    await g.eval(() => K.look(1));
    await g.drag(0, -260);
    await g.eval(() => K.look(1.6));
    const hang = await g.eval(() => {
      const x = K.man.doll?.x, V = K.sim.kraken.body.pos.constructor;
      if (!x) return null;
      const tip = K.sim.grab.at, near = Math.min(...Array.from({ length: 13 }, (_, i) => new V(x[i * 3], x[i * 3 + 1], x[i * 3 + 2]).distanceTo(tip)));
      return { state: K.man.state, near };
    });
    g.check('A seized man dangles from the arm', hang?.state === 'held' && hang.near < 1.6, hang ? `${f1(hang.near)} m from the tip` : 'no body');

    // Every ship has a master, at her wheel. Take him, and nobody is in charge for a while.
    await g.stage(5);
    const led = await g.eval(() => {
      const { sim } = K;
      K.dummy('brig', 0, 24);
      K.run(2);
      const s = K.ship, m = s.master, l = m.local.distanceTo(s.parts.helm);
      K.count = {};
      return { aft: l, tall: m.scale, only: sim.crew.all.filter((p) => p.ship === s && p.captain).length };
    });
    await g.eval(() => { K.man = K.ship.master; });
    for (let i = 0; i < 5 && (await g.eval(() => K.ship.master === K.man)); i++) {
      await g.aim(() => ({ x: K.man.pos.x, y: K.man.pos.y + 1.5, z: K.man.pos.z }));
      await g.click();
      await g.run(1.7);
    }
    const lost = await g.eval(() => ({ gone: K.man.ship !== K.ship, master: !!K.ship.master, astray: K.ship.astray, quiet: K.ship.startled, panic: K.sim.crew.all.filter((p) => p.ship === K.ship && p.panic > 0.3).length, said: K.count.captainLost ?? 0, blows: K.count.strikeHit ?? 0, state: K.man.state }));
    g.check('A captain stands at the wheel', led.only === 1 && led.aft < 1.6 && led.tall > 1.35, `${f1(led.aft)} m from it`);
    g.check('Knock him off it and the ship is leaderless', lost.gone && !lost.master && lost.astray > 8 && lost.said === 1, `${f1(lost.astray)} s adrift, ${lost.panic} men in a panic; he: ${lost.state} after ${lost.blows} hits, taken ${lost.said} times`);
    const w = await g.eval(() => ({ strain: K.watch.strain, below: K.watch.below, nan: K.watch.nan }));
    g.check('Bodies keep their shape and never fall through the planks', w.strain < 0.6 && w.below < 0.3 && !w.nan, `stretch ${Math.round(w.strain * 100)}%, ${f1(w.below)} m below`);
  },

  /** Powder kegs on deck: aimed at, struck, chained, plucked, thrown, ruptured, shot, shaken loose. */
  async powder(g) {
    await g.begin();
    await g.stage(40);
    const share = await g.eval(() => {
      const { sim } = K, out = {};
      sim.powder.reset();
      out.first = 0;
      for (const id of ['sloop', 'brig', 'whaler', 'warship']) {
        let n = 0, kegs = 0;
        sim.tuning.powder = 1;
        for (let i = 0; i < 80; i++) {
          const s = sim.fleet.spawn(id, 0, 90, 0);
          if (s.kegs.length) n++;
          kegs = Math.max(kegs, s.kegs.length);
          sim.fleet.clear();
          sim.crew.clear();
        }
        out[id] = [n / 80, kegs];
      }
      sim.tuning.powder = 0;
      const s = sim.fleet.spawn('warship', 0, 90, 0);
      out.none = s.kegs.length;
      return out;
    });
    g.check('Some ships carry powder on deck, most small ones do not', share.sloop[0] > 0.04 && share.sloop[0] < 0.4 && share.brig[0] > 0.15 && share.brig[0] < 0.65 && share.warship[0] > 0.35 && share.none === 0,
      Object.entries(share).filter(([k]) => k !== 'first' && k !== 'none').map(([k, v]) => `${k} ${Math.round(v[0] * 100)}%`).join(', '));

    const laden = async (id, n, depth = 2, z = 22) => {
      await g.stage(depth);
      await g.eval(([i, k, d]) => {
        const V = K.sim.kraken.body.pos.constructor;
        const s = K.dummy(i, 0, d);
        K.seed(7);
        // One by the near rail first, where an arm can get at it, with a gun beside it.
        const fits = (q) => K.sim.powder.at(q, new V()).z < s.pos.z - 1 && s.guns.some((o) => Math.hypot(o.mount.x - q.x, o.mount.z - q.z) < 3.4);
        for (let t = 0; t < 80 && !s.kegs.some(fits); t++) {
          s.kegs.length = 0;
          K.sim.powder.stow(s, k);
        }
        s.kegs.sort((a, b) => K.sim.powder.at(a, new V()).z - K.sim.powder.at(b, new V()).z);
        K.keg = s.kegs[0];
        K.where = () => K.sim.powder.at(K.keg, new V());
      }, [id, n, z]);
      await g.run(0.6);
      return g.eval(() => K.ship.kegs.length);
    };
    await laden('brig', 1);
    const men = await g.eval(() => Math.min(...K.sim.crew.all.map((p) => Math.hypot(p.local.x - K.keg.x, p.local.z - K.keg.z) - K.keg.r)));
    g.check('The crew keep off it', men > -0.05, `nearest ${f1(men)} m`);
    await g.aim(() => K.where(), 14);
    g.check('The crosshair picks out a keg on deck', await g.eval(() => K.sim.grab.aim.hit.kind === 'keg'), await g.eval(() => K.sim.grab.aim.hit.kind));
    const h0 = await g.eval(() => K.ship.hp);
    await g.click();
    await g.run(1.3);
    const h1 = await g.eval(() => K.ship.hp);
    g.check('One blow sets it off', (await g.count('kegBlast')) === 1 && h1 < h0 - 80, `${f1(h0)} to ${f1(h1)}`);
    g.check('It throws men and breaks guns', (await g.count('crewFlung')) > 0 && (await g.count('cannonBreak')) > 0, `${await g.count('cannonBreak')} guns`);

    const n = await laden('warship', 4, 2, 24);
    await g.aim(() => K.where(), 14);
    await g.click();
    await g.run(3);
    g.check('One keg sets off the next', (await g.count('kegBlast')) >= 2, `${await g.count('kegBlast')} of ${n}`);

    await laden('brig', 1);
    // Held fire: a shot into the keg you are holding would set it off as well.
    await g.eval(() => K.sim.fleet.captains.delete(K.sim.fleet.spawn('whaler', -46, 8, -0.4)));
    await g.aim(() => K.where(), 14);
    g.check('The brackets offer to seize it', await g.eval(() => K.sim.grab.candidate?.kind === 'powder'), await g.eval(() => K.sim.grab.candidate?.kind));
    await g.click('right');
    await g.run(0.8);
    const took = await g.eval(() => ({ left: K.ship.kegs.length, held: K.sim.grab.holding && K.sim.grab.what?.ref.kind }));
    g.check('Right click plucks it off the deck', took.left === 0 && took.held === 'keg', `${took.left} left, holding ${took.held}`);
    await g.eval(() => (K.other = K.sim.fleet.ships[1]));
    await g.aim(() => ({ x: K.other.pos.x, y: K.other.pos.y + 2, z: K.other.pos.z }), 14);
    const o0 = await g.eval(() => K.other.hp);
    await g.click();
    await g.run(2.4);
    const o1 = await g.eval(() => K.other.hp);
    g.check('Thrown at another ship, it blows up there', o1 < o0 - 50, `${f1(o0)} to ${f1(o1)}`);

    await laden('warship', 3, 9, 26);
    await g.hold('KeyF', 2.5);
    await g.run(2.5);
    g.check('The Rupture sets them off', (await g.count('kegBlast')) >= 2, `${await g.count('kegBlast')} blasts`);

    await laden('brig', 1, 30, 50);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor, at = K.where();
      const s = K.sim.shots.ball(new V(at.x, at.y + 9, at.z - 24), new V(0, -4, 60), 7, K.ship);
      K.sim.shots.reflect(s ?? K.sim.shots.live.at(-1), 1);
      const b = s ?? K.sim.shots.live.at(-1);
      const far = at.distanceTo(b.pos);
      b.vel.copy(at).sub(b.pos).normalize().multiplyScalar(88);
      // It drops a little on the way.
      b.vel.y += (13 * far) / 176;
    });
    await g.run(1.5);
    g.check('So does a cannonball sent back', (await g.count('kegBlast')) === 1);

    await laden('brig', 2, 40, 60);
    await g.eval(() => {
      const b = K.ship.body;
      for (let t = 0; t < 3; t += 1 / 60) {
        const roll = Math.atan2(K.ship.right.y, K.ship.up.y), ax = K.ship.fwd.clone().negate();
        b.addTorque(ax.multiplyScalar(b.inertia.z * ((1.25 - roll) * 80 - b.ang.dot(ax) * 20)));
        K.run(1 / 60);
      }
    });
    await g.run(3);
    const loose = await g.eval(() => ({ deck: K.ship.kegs.length, sea: K.sim.debris.items.filter((d) => d.kind === 'keg').map((d) => d.pos.y) }));
    g.check('Rolled far enough, they tear loose and float', loose.deck === 0 && loose.sea.length === 2 && loose.sea.every((y) => y > -4), loose.sea.map(f1).join(' and '));
  },

  /** G: open the maw in front of a volley, keep the iron, send it home. */
  async swallow(g) {
    await g.begin();
    const maw = () => g.eval(() => {
      const { maw: m, kraken: { body: b }, rig } = K.sim;
      return { state: m.state, n: m.belly.length, cd: m.cooldown, faces: -b.axis.dot(rig.dir), hp: K.sim.vitals.hp };
    });
    const gauge = () => g.eval(() => ({ say: document.querySelector('.maw .say').textContent, lit: document.querySelectorAll('.maw .iron i.in').length, of: document.querySelectorAll('.maw .iron i').length }));
    /** Balls as gunners aim them: arcing down onto the head from `from`. */
    const shoot = (n, from = 'K.ship.pos') => g.eval(([k, src]) => {
      const V = K.sim.kraken.body.pos.constructor, c = K.sim.kraken.center(new V()), o = (0, eval)(src);
      for (let i = 0; i < k; i++) {
        const at = new V(o.x + (i - (k - 1) / 2) * 3, 5, o.z - 4), d = new V().subVectors(c, at), t = Math.hypot(d.x, d.z) / 58;
        K.sim.shots.ball(at, new V(d.x / t, d.y / t + 6.5 * t, d.z / t), 8, K.ship);
      }
    }, [n, from]);
    const face = async (id, z, depth = 3) => {
      await g.stage(depth);
      await g.eval(() => K.sim.maw.reset());
      await g.eval(([i, d]) => K.dummy(i, 0, d), [id, z]);
      await g.run(0.2);
      await g.aim(() => ({ x: 0, y: 2.5, z: K.ship.pos.z }), 8);
    };

    await face('brig', 60);
    await shoot(3);
    await g.run(0.4);
    await g.tap('KeyG');
    await g.run(0.24);
    const open = await maw();
    g.check('G opens the maw toward the crosshair', open.state === 'open' && open.faces > 0.88, `${Math.round(Math.acos(Math.min(1, open.faces)) * 57.3)} degrees off`);
    await g.run(1);
    await g.draw();
    const full = await maw(), shown = await gauge();
    g.check('It swallows the whole volley and takes no harm', full.n === 3 && full.hp >= open.hp && (await g.count('playerHit')) === 0, `${full.n} swallowed, ${await g.count('playerHit')} hits taken`);
    g.check('The gauge shows it', /spit/i.test(shown.say) && shown.lit === 3, `"${shown.say}", ${shown.lit} of ${shown.of} lit`);
    await g.run(4);
    g.check('It keeps the iron until you want it gone', (await maw()).n === 3);
    await g.aim(() => ({ x: K.ship.pos.x, y: 2.5, z: K.ship.pos.z }), 8);
    await g.tap('KeyG');
    await g.run(2.2);
    const hit = await g.eval(() => K.ship.hp / K.ship.maxHp);
    g.check('G again spits it all back at the ship', (await g.count('spit')) === 3 && (await g.count('spitHit')) === 3 && hit < 0.65, `${await g.count('spitHit')} of 3 hit, ship at ${Math.round(hit * 100)}%`);
    g.check('Men are thrown about', (await g.count('crewFlung')) > 0);
    await g.draw();
    const cool = await maw(), wait = await gauge();
    await g.tap('KeyG');
    g.check('Then the throat has to cool', cool.cd > 5 && /cooling/i.test(wait.say) && (await maw()).state === 'shut' && (await g.count('mawBusy')) === 1, wait.say);
    await g.run(cool.cd + 0.1);
    await g.tap('KeyG');
    g.check('Cooled, it opens again', (await maw()).state === 'open');
    await g.run(2);
    const miss = await maw();
    g.check('Opened for nothing, it shuts and rests briefly', miss.state === 'shut' && miss.cd > 0 && miss.cd < 2.6 && (await g.count('mawMiss')) === 1, `${f1(miss.cd)} s`);

    await face('brig', 60);
    await g.tap('KeyG');
    await g.run(0.2);
    await shoot(3, '({ x: 0, z: -46 })');
    await g.run(1.2);
    g.check('Shots from behind still hurt', (await g.count('playerHit')) > 0 && (await maw()).n < 3, `${await g.count('playerHit')} hits`);

    await face('sloop', 48);
    await shoot(3);
    await g.run(0.2);
    await g.tap('KeyG');
    await g.run(1);
    const n = (await maw()).n;
    await g.tap('KeyG');
    await g.run(2);
    g.check('Its own volley sinks a cutter', n === 3 && !(await g.eval(() => K.ship.alive)) && (await g.eval(() => K.last.shipKilled?.method)) === 'spit', `${n} swallowed, ${await g.count('spitHit')} hit, ${await g.eval(() => K.last.shipKilled?.method || `afloat with ${Math.round((100 * K.ship.hp) / K.ship.maxHp)}%`)}`);

    await face('warship', 70);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor, c = K.sim.kraken.center(new V());
      K.sim.shots.mortar(new V(0, 8, K.ship.pos.z - 6), new V(c.x, 0, c.z + 7), 1.6, 26, K.ship);
    });
    await g.run(0.9);
    await g.tap('KeyG');
    await g.run(1.4);
    g.check('A mortar shell goes down too', (await maw()).n === 1 && (await g.count('playerHit')) === 0, `${(await maw()).n} swallowed`);

    // A depth charge of a keg, sinking just ahead.
    await face('warship', 70, 14);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor, b = K.sim.kraken.body, r = K.sim.rig;
      K.sim.debris.dropKeg(K.ship, new V().copy(b.pos).addScaledVector(r.flat, 13).setY(b.pos.y + 5), new V(0, -4, 0), 3);
    });
    await g.run(0.1);
    await g.tap('KeyG');
    await g.run(1.6);
    g.check('So does a sinking keg', (await maw()).n === 1 && (await g.count('playerHit')) === 0, `${(await maw()).n} swallowed`);

    await g.stage(12);
    await g.eval(() => {
      K.sim.maw.reset();
      K.beast = K.sim.mosas.spawn(false, 0);
      K.beast.pos.set(4, -11, 42);
    });
    await g.run(0.1);
    await g.aim(() => K.beast.pos, 6);
    const well = await g.eval(() => K.beast.hp);
    await g.eval(() => K.sim.maw.belly.push(1, 1, 1));
    await g.tap('KeyG');
    await g.run(1.2);
    g.check('Beasts can be spat at too', (await g.eval(() => K.beast.hp)) < well - 40, `${f1(well - (await g.eval(() => K.beast.hp)))} damage`);

    await face('brig', 46, 16);
    await g.eval(() => K.sim.maw.belly.push(1, 1));
    await g.tap('KeyG');
    await g.run(2);
    g.check('Spat from the deep, it leaves the sea and strikes', (await g.count('spitHit')) === 2, `${await g.count('spitHit')} of 2 from 16 m down`);

    await face('brig', 60);
    await g.eval(() => K.ship.vel.set(9, 0, 0));
    await g.eval(() => K.sim.maw.belly.push(1, 1, 1));
    await g.tap('KeyG');
    await g.run(1.8);
    g.check('A moving ship is still hit', (await g.count('spitHit')) >= 2, `${await g.count('spitHit')} of 3`);

    await face('brig', 60);
    await g.down('KeyQ');
    await g.run(0.4);
    const up = await g.eval(() => K.sim.guard.up);
    await g.tap('KeyG');
    await g.run(0.2);
    g.check('Opening it drops the guard', up && !(await g.eval(() => K.sim.guard.up)));
    await g.up('KeyQ');

    await face('brig', 60);
    await g.run(1.6);
    await g.eval(() => {
      K.sim.maw.belly.push(1, 1);
      // The first blow can only bring a healthy Kraken to its knees.
      for (let i = 0; i < 3; i++) K.sim.vitals.damage(9999, K.sim.kraken.body.pos.clone(), 'cannon');
    });
    await g.run(0.2);
    const dead = await g.eval(() => ({ dead: K.sim.vitals.dead, n: K.sim.maw.belly.length }));
    g.check('Dying loses the iron', dead.dead && dead.n === 0);
    // Let it wake in the Maw before anything else is staged.
    await g.run(6);

    await g.stage(3);
    await g.eval(() => K.sim.setLevels({ gullet: 1 }));
    await g.eval(() => K.sim.maw.reset());
    await g.eval(() => K.dummy('brig', 0, 60));
    await g.run(0.2);
    await g.aim(() => ({ x: 0, y: 2.5, z: K.ship.pos.z }), 8);
    await shoot(5);
    await g.run(0.45);
    await g.tap('KeyG');
    await g.run(1.2);
    g.check('Furnace Gullet holds five', (await maw()).n === 5, `${(await maw()).n} swallowed`);
    await g.eval(() => K.sim.setLevels({}));

    // Now with gunners who mean it: wait for the cue on the gauge, react as a person would, open wide.
    let caught = 0, tries = 0, cues = 0;
    const cued = () => g.eval(() => document.querySelector('.maw').classList.contains('now'));
    for (let k = 0; k < 3; k++) {
      await g.stage(3);
      await g.eval(() => {
        K.sim.maw.reset();
        document.querySelector('.maw').classList.remove('now');
        const s = K.sim.fleet.spawn('brig', 0, 58, Math.PI / 2);
        K.ship = s;
        K.sim.awareness.reveal(20);
      });
      for (let i = 0; i < 90; i++) {
        if (i % 3 === 0) await g.aim(() => ({ x: K.ship.pos.x, y: 2.5, z: K.ship.pos.z }), 2);
        await g.run(0.1);
        if ((await g.count('volleyWarn')) > 0) break;
      }
      if (!(await g.count('volleyWarn'))) continue;
      tries++;
      if (await cued()) cues++;
      await g.run(0.35);
      await g.tap('KeyG');
      await g.run(2);
      caught += (await maw()).n;
    }
    g.check('A cue comes before each volley', tries === 3 && cues === 3, `${cues} cues`);
    g.check('It works on a crew that is really shooting', tries === 3 && caught >= 3, `${caught} shots from ${tries} volleys`);
    await g.eval(() => {
      K.sim.maw.reset();
      K.sim.maw.cooldown = 5;
      document.querySelector('.maw').classList.remove('now');
      K.sim.events.emit('volleyWarn', { pos: K.ship.pos.clone(), big: false });
    });
    g.check('No cue while the throat is cooling', !(await cued()));
  },

  /** Q: the raised arms take the hit, and send it back when the timing is right. */
  async block(g) {
    await g.begin();
    const volley = async (n, before, during) => {
      await g.stage(3);
      await g.eval(() => K.dummy('brig', 0, 70));
      await g.run(0.2);
      await g.aim(() => ({ x: 0, y: K.sim.rig.camera.position.y, z: 60 }), 3);
      if (before) await before();
      // A fresh life starts with a moment's grace, which is not what is being measured.
      await g.eval(() => (K.sim.vitals.invuln = 0));
      const hp = await g.eval(() => K.sim.vitals.hp);
      await g.eval((k) => {
        const V = K.sim.kraken.body.pos.constructor, c = K.sim.kraken.center(new V());
        for (let i = 0; i < k; i++) {
          // From a gun deck, down through the surface.
          const from = new V(i - (k - 1) / 2, 5, c.z + 30);
          K.sim.shots.ball(from, new V().subVectors(c, from).normalize().multiplyScalar(62), 8, K.ship);
        }
      }, n);
      if (during) await during();
      await g.run(1.2);
      return hp - (await g.eval(() => K.sim.vitals.hp));
    };
    const bare = await volley(3);
    g.check('Cannonballs hurt an open body', bare > 8, `${f1(bare)} damage`);
    const held = await volley(3, async () => { await g.down('KeyQ'); await g.run(0.8); });
    g.check('Holding Q blocks', (await g.count('guardBlock')) > 0 && held < bare * 0.45, `${f1(held)} damage, ${await g.count('guardBlock')} blocked`);
    g.check('The stance is held', await g.eval(() => K.sim.guard.up));
    await g.up('KeyQ');
    await g.run(0.3);
    g.check('Releasing Q lowers the arms', !(await g.eval(() => K.sim.guard.up)));
    const timed = await volley(1, null, async () => { await g.run(0.32); await g.down('KeyQ'); });
    await g.up('KeyQ');
    const perfect = await g.eval(() => K.last.guardBlock?.perfect);
    g.check('A late raise is a perfect block', perfect && timed <= 0, `${f1(timed)} damage`);
    await g.run(2);
    g.check('The shot goes home', (await g.eval(() => K.ship.hp < K.ship.maxHp)), `ship at ${f1(await g.eval(() => (100 * K.ship.hp) / K.ship.maxHp))}%`);
  },

  /** F: gather the sea, let it go. */
  async rupture(g) {
    await g.begin();
    await g.stage(9);
    await g.eval(() => {
      K.near = [K.dummy('sloop', 16, 14), K.dummy('brig', -20, 16), K.dummy('sloop', 2, -26)];
      const V = K.sim.kraken.body.pos.constructor;
      K.beast = K.sim.mosas.spawn(false, 0);
      K.beast.pos.set(14, -10, -8);
    });
    await g.run(0.3);
    await g.down('KeyF');
    const seen = new Set();
    let level = 0;
    for (let i = 0; i < 26; i++) {
      await g.run(0.1);
      const r = await g.eval(() => ({ c: K.sim.rupture.charging, l: K.sim.rupture.level, s: K.sim.rupture.stage, d: K.sim.kraken.arms.filter((a) => a.task === 'charge').length }));
      if (r.c) seen.add(r.s);
      level = Math.max(level, r.l);
      if (i === 3) g.check('Charging pulls every arm in', r.d === 8, `${r.d} arms`);
    }
    g.check('Holding F fills the meter in stages', level > 0.98 && seen.size >= 3, `level ${level.toFixed(2)}, stages ${[...seen].join(' ')}`);
    await g.eval(() => {
      const V = K.sim.kraken.body.pos.constructor;
      for (let i = 0; i < 4; i++) K.sim.shots.ball(new V(i * 4 - 6, 3, 34), new V(0, 0, -30), 8, K.near[1]);
    });
    await g.run(0.35);
    const e0 = (await g.body()).energy;
    const hp = await g.eval(() => K.near.map((s) => s.hp / s.maxHp));
    await g.up('KeyF');
    await g.run(1.2);
    const after = await g.eval(() => K.near.map((s) => (s.alive ? s.hp / s.maxHp : 0)));
    g.check('Letting go releases it', (await g.count('rupture')) === 1);
    g.check('Every ship around is hit hard', after.every((v, i) => v < hp[i] - 0.3), after.map((v) => `${Math.round(v * 100)}%`).join(' '));
    g.check('It costs energy', (await g.body()).energy < e0 - 40, `${f1(e0)} to ${f1((await g.body()).energy)}`);
    g.check('Shot in flight is swept away', await g.eval(() => K.sim.shots.live.every((s) => s.vel.z > -5)));
    g.check('Beasts are stunned', await g.eval(() => !K.beast.alive || K.beast.state === 'stunned'), await g.eval(() => K.beast.state));
    await g.run(2.6);
    g.check('Pirates are thrown into the sea', (await g.count('crewOverboard')) > 0, `${await g.count('crewOverboard')} of them`);

    await g.stage(9);
    await g.down('KeyF');
    await g.run(1.05);
    const part = await g.eval(() => K.sim.rupture.level);
    await g.up('KeyF');
    await g.run(0.2);
    g.check('A part charge works too', part > 0.3 && part < 0.8 && (await g.count('rupture')) === 1, `level ${part.toFixed(2)}`);
    await g.stage(9);
    await g.eval(() => (K.sim.vitals.energy = 12));
    await g.hold('KeyF', 0.6);
    g.check('Without energy nothing happens, and it says so', (await g.count('rupture')) === 0 && (await g.count('lowEnergy')) > 0);
  },

  /** The whaler's rope: warned, blocked, broken by swimming, by E and by the arm. */
  async harpoon(g) {
    await g.begin();
    const shoot = async (depth = 7) => {
      await g.stage(depth);
      await g.eval(() => {
        const s = K.sim.fleet.spawn('whaler', 0, 46, Math.PI);
        K.sim.fleet.captains.delete(s);
        K.ship = s;
        K.gun = K.sim.harpoons.all.find((h) => h.ship === s);
        K.sim.awareness.reveal(30);
        K.gun.cd = 0;
      });
      await g.run(0.1);
    };
    const until = async (want, max = 4) => {
      for (let t = 0; t < max; t += 0.05) {
        if (await g.eval((w) => K.gun.state === w, want)) return t;
        await g.run(0.05);
      }
      return -1;
    };
    await shoot();
    g.check('A warning comes first', (await until('warn')) >= 0 && (await g.count('harpoonWarn')) > 0);
    const lead = await until('fly');
    g.check('With time to react', lead > 0.7, `${lead.toFixed(2)} s`);
    g.check('It bites', (await until('stuck')) >= 0);
    const slow = await g.eval(() => K.sim.harpoons.slow);
    g.check('The rope slows you', slow < 0.8, `to ${Math.round(slow * 100)}%`);
    await g.run(0.3);
    const free = async (label, act, max) => {
      const t0 = await g.eval(() => K.sim.clock);
      for (let i = 0; i < max && (await g.eval(() => K.gun.state === 'stuck')); i++) await act(i);
      const t = (await g.eval(() => K.sim.clock)) - t0;
      g.check(label, (await g.count('harpoonBreak')) > 0, `${t.toFixed(1)} s`);
    };
    await free('Hammering E frees you', async () => { await g.tap('KeyE'); await g.run(0.08); }, 14);
    await shoot();
    await until('stuck');
    await g.aim(() => ({ x: K.sim.kraken.body.pos.x, y: K.sim.kraken.body.pos.y, z: -60 }), 6);
    await g.down('ShiftLeft');
    await g.down('KeyW');
    await free('Swimming away tears it out', async () => g.run(0.2), 40);
    await g.up('KeyW');
    await g.up('ShiftLeft');
    await shoot();
    await until('stuck');
    await free('Dodging tears it out', async () => { await g.tap('KeyX'); await g.run(0.9); }, 6);
    await shoot();
    await until('stuck');
    await free('A strike cuts the rope', async (i) => { await g.aim(() => K.gun.base, 2); await g.click(); await g.run(0.4); void i; }, 12);
    await shoot();
    await g.down('KeyQ');
    await g.aim(() => K.gun.base, 3);
    await until('fly');
    await g.run(1.2);
    await g.up('KeyQ');
    g.check('Q stops a harpoon', (await g.count('guardBlock')) > 0 && (await g.count('harpoonAttach')) === 0);
    await shoot();
    await until('warn');
    await g.run(1.05);
    await g.down('KeyD');
    await g.tap('KeyX');
    await g.run(1.4);
    await g.up('KeyD');
    g.check('A dodge at the right moment avoids it', (await g.count('harpoonFire')) > 0 && (await g.count('harpoonAttach')) === 0);
  },

  /** The beast: finds you, winds up, charges; punish it and it is yours. */
  async mosasaur(g) {
    await g.begin();
    await g.stage(20);
    await g.eval(() => {
      K.beast = K.sim.mosas.spawn(false, 0.4);
      K.path = new Set();
      K.tick = () => { K.run(0.05); K.path.add(K.beast.state); };
    });
    const start = await g.eval(() => K.beast.pos.distanceTo(K.sim.kraken.body.pos));
    let hit = false;
    for (let i = 0; i < 60 && !hit; i++) {
      await g.eval(() => { for (let k = 0; k < 10; k++) K.tick(); });
      hit = (await g.count('mosaBite')) > 0;
    }
    const states = await g.eval(() => [...K.path]);
    g.check('Hunts you down from afar', start > 60 && (await g.count('mosaBite')) > 0, `from ${f1(start)} m`);
    g.check('Shows its charge before it comes', (await g.count('mosaTelegraph')) > 0, states.join(', '));
    for (let i = 0; i < 12; i++) await g.eval(() => { for (let k = 0; k < 10; k++) K.tick(); });
    g.check('Pulls away and comes again', await g.eval(() => K.path.size >= 4), await g.eval(() => [...K.path].join(', ')));
    g.check('Its bite hurts', await g.eval(() => K.last.playerHit?.source === 'bite' || K.count.playerHit > 0));

    // From all four sides, in three parts of the sea. Once it has begun a charge, she is what ends it, not the map.
    const rush = await g.eval(() => {
      const { sim } = K, out = { n: 0, bites: 0, far: 0 };
      for (const [x, z] of [[0, 0], [130, 0], [0, -130]]) for (let q = 0; q < 4; q++) {
        sim.mosas.clear();
        sim.place(x, -22, z, 0);
        K.run(0.1);
        sim.vitals.invuln = 0;
        sim.vitals.hp = sim.vitals.max;
        const m = sim.mosas.spawn(false, 0), dx = Math.sin((q * Math.PI) / 2), dz = Math.cos((q * Math.PI) / 2);
        for (let i = 0; i < 16; i++) {
          const r = 46 + i * 1.24 * m.scale;
          m.p.set([x + dx * r, -20, z + dz * r], i * 3);
          m.v.set([-dx * 40, 0, -dz * 40], i * 3);
        }
        m.o.set(m.p);
        m.pos.set(x + dx * 46, -20, z + dz * 46);
        m.dir.set(-dx, 0, -dz);
        m.speed = 40;
        m.bitten = false;
        m.go('charge');
        let near = 1e9;
        const bites = K.count.mosaBite ?? 0;
        for (let t = 0; t < 2 && m.state === 'charge'; t += 1 / 60) {
          K.run(1 / 60);
          near = Math.min(near, m.pos.distanceTo(sim.kraken.body.pos));
        }
        out.n++;
        out.far = Math.max(out.far, near);
        if ((K.count.mosaBite ?? 0) > bites) out.bites++;
      }
      sim.mosas.clear();
      return out;
    });
    g.check('Carries every charge through, wherever she is', rush.bites >= rush.n - 1, `${rush.bites} of ${rush.n} bite home, none ends further than ${f1(rush.far)} m away`);

    await g.stage(20);
    await g.eval(() => {
      K.beast = K.sim.mosas.spawn(false, 0);
      K.beast.pos.set(0, -16, 17);
    });
    for (let i = 0; i < 16 && (await g.eval(() => K.beast.alive && K.beast.state !== 'stunned')); i++) {
      await g.aim(() => K.beast.node(3, K.beast.pos.clone()), 2);
      await g.click();
      await g.run(0.36);
    }
    g.check('Strikes wound and stun it', (await g.count('mosaHurt')) > 0 && (await g.count('mosaStun')) > 0, `state ${await g.eval(() => K.beast.state)}`);
    await g.eval(() => { if (K.beast.state !== 'stunned') K.beast.stun(false); });
    await g.run(0.3);
    await g.aim(() => K.beast.node(4, K.beast.pos.clone()), 4);
    await g.click('right');
    await g.run(0.8);
    g.check('Stunned, it can be seized', await g.eval(() => K.beast.state === 'held'), await g.eval(() => K.beast.state));
    const hp = await g.eval(() => K.beast.hp);
    await g.tap('KeyE');
    await g.run(0.5);
    g.check('And crushed', await g.eval((h) => K.beast.hp < h || !K.beast.alive, hp), `${f1(hp)} to ${f1(await g.eval(() => K.beast.hp))}`);
  },

  ...scenes,

  /** Health, energy, recovery and target lock. */
  async body(g) {
    await g.begin();
    await g.stage(30);
    await g.eval(() => (K.sim.vitals.hp = 70));
    await g.run(9);
    const hp = (await g.body()).hp;
    g.check('Wounds close in the deep', hp > 74, `70 to ${f1(hp)}`);
    await g.eval(() => (K.sim.vitals.energy = 20));
    await g.run(4);
    g.check('Energy returns', (await g.body()).energy > 24, `20 to ${f1((await g.body()).energy)}`);

    await g.stage(10);
    await g.eval(() => K.dummy('brig', 40, 40));
    await g.run(0.2);
    for (const [name, on] of [['R', () => g.tap('KeyR')], ['Tab', () => g.tap('Tab')], ['Middle click', () => g.click('middle')]]) {
      await g.eval(() => { K.sim.rig.yaw = 0; });
      await on();
      const active = await g.eval(() => K.sim.focus.active);
      await g.run(1.2);
      const off = await g.eval(() => { const r = K.sim.rig, c = r.camera.position; let e = Math.atan2(K.ship.pos.x - c.x, K.ship.pos.z - c.z) - r.yaw; e = Math.atan2(Math.sin(e), Math.cos(e)); return Math.abs(e); });
      await on();
      const free = !(await g.eval(() => K.sim.focus.active));
      g.check(`${name} locks on, and lets go`, active && free && off < 0.12, `${f1((off * 180) / Math.PI)} degrees off`);
    }
    const shown = await g.eval(() => K.game.hud.guide.classList.contains('on'));
    await g.tap('KeyH');
    const now = await g.eval(() => K.game.hud.guide.classList.contains('on'));
    g.check('H toggles the control list', shown !== now, `${shown} to ${now}`);
  },

  /** Every page and every button outside the fight. */
  async menus(g) {
    const { p } = g;
    const on = () => g.eval(() => K.game.menus.current);
    const text = () => g.eval(() => document.activeElement?.textContent ?? '');
    const press = async (label) => { await p.click(`.screen.on >> text="${label}"`); await g.run(0.1); };
    g.check('Title is up with its first button ready', (await on()) === 'title' && (await text()).startsWith('Rise'), await text());
    await p.keyboard.press('ArrowDown');
    g.check('Arrow keys move between buttons', (await text()) === 'How to play', await text());
    await p.keyboard.press('Enter');
    g.check('How to play opens', (await on()) === 'help');
    await p.keyboard.press('Escape');
    g.check('Esc goes back', (await on()) === 'title');
    await press('Settings');
    g.check('Settings opens', (await on()) === 'settings');

    await p.focus('#set-master');
    for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowLeft');
    await p.focus('#set-sensitivity');
    for (let i = 0; i < 6; i++) await p.keyboard.press('ArrowRight');
    await press('Ruthless');
    await press('Inverted');
    await press('Low');
    const live = await g.eval(() => ({ ...K.settings, prof: K.pipe.profile.name }));
    g.check('Sliders and choices take effect at once', live.master < 0.65 && live.sensitivity > 1.2 && live.nerve === 'ruthless' && live.invertY && live.prof === 'low', JSON.stringify({ v: live.master, s: live.sensitivity, n: live.nerve, q: live.prof }));
    await press('Off');
    const fs0 = await g.eval(() => document.querySelector('.menus .toast').textContent);
    await p.click('.screen.on [aria-label="Full screen"] >> text="On"');
    await p.waitForTimeout(300);
    const full = await g.eval(() => ({ on: !!document.fullscreenElement, toast: document.querySelector('.menus .toast').textContent }));
    g.check('Full screen works or says why not', full.on || full.toast !== fs0, full.on ? 'on' : full.toast);
    if (full.on) await g.eval(() => document.exitFullscreen());
    await press('Back');
    g.check('Back returns to the title', (await on()) === 'title');

    await p.reload();
    await ready(p);
    const kept = await g.eval(() => ({ ...K.settings }));
    g.check('Settings survive a reload', kept.nerve === 'ruthless' && kept.master < 0.65 && kept.invertY === true, JSON.stringify({ n: kept.nerve, v: kept.master }));
    await g.eval(() => { K.settings.invertY = false; K.settings.sensitivity = 1; });

    await p.click('.title .menu button.lead');
    await g.run(1.2);
    g.check('Rise starts the hunt', (await g.state()) === 'playing');
    await p.keyboard.press('Escape');
    g.check('Esc pauses', (await g.state()) === 'paused' && (await on()) === 'pause');
    const c0 = await g.eval(() => K.sim.clock);
    await g.run(1);
    g.check('The world waits', (await g.eval(() => K.sim.clock)) === c0);
    await press('Settings');
    const hard = await g.eval(() => ({ ...K.sim.tuning }));
    await press('Timid');
    const easy = await g.eval(() => ({ ...K.sim.tuning }));
    g.check('Difficulty changes the pirates mid-run', easy.damage < hard.damage * 0.6 && easy.reload > hard.reload, `damage ${easy.damage.toFixed(2)} against ${hard.damage.toFixed(2)}`);
    await press('Bold');
    await press('Back');
    g.check('Settings open from the pause and return to it', (await on()) === 'pause');
    await press('Resume');
    await g.run(0.5);
    g.check('Resume resumes', (await g.state()) === 'playing' && (await g.eval(() => K.sim.clock)) > c0);
    await p.keyboard.press('KeyP');
    g.check('P pauses as well', (await g.state()) === 'paused');
    await p.keyboard.press('Escape');
    g.check('Esc resumes', (await g.state()) === 'playing');
    await g.eval(() => K.input.onLockLost());
    g.check('Losing the pointer pauses', (await g.state()) === 'paused');
    await p.click('.screen.on >> text="Start over"');
    g.check('Starting over asks first', (await g.state()) === 'paused' && (await g.eval(() => document.querySelector('.screen.on .warn')?.textContent)) === 'Lose this run?');
    await p.click('.screen.on .warn');
    await g.run(1.4);
    g.check('Then starts over', (await g.state()) === 'playing' && (await g.eval(() => K.game.director.wave)) === 1);

    for (const [w, h] of [[1280, 540], [700, 900], [800, 450]]) {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(120);
      await g.draw();
      const r = await g.eval(() => ({ a: K.sim.rig.camera.aspect, w: K.pipe.renderer.domElement.clientWidth, h: K.pipe.renderer.domElement.clientHeight, o: K.game.overlay.canvas.clientWidth }));
      g.check(`Resizes to ${w} by ${h}`, Math.abs(r.a - w / h) < 0.01 && r.w === w && r.h === h && r.o === w);
    }
  },

  /** The whole loop: waves, evolutions, hearts, defeat, retry, continue. */
  async loop(g) {
    const { p } = g;
    const press = async (label) => { await p.click(`.screen.on >> text="${label}"`); await g.run(1.6); };
    const clear = () => g.eval(() => {
      for (let i = 0; i < 200 && K.game.state === 'playing'; i++) {
        for (const s of K.sim.fleet.ships) if (s.alive) s.kill('strike');
        for (const m of K.sim.mosas.list) if (m.alive) m.damage(9999, m.pos.clone(), m.pos.clone().set(0, 0, 1), 'strike', 0);
        K.run(0.5);
      }
    });
    const die = () => g.eval(() => {
      const at = K.sim.kraken.body.pos.clone();
      K.run(3.4);
      // The last sliver of a full bar is spared once, so it takes two blows.
      for (let i = 0; i < 3; i++) { K.sim.vitals.damage(9999, at, 'cannon'); }
      K.run(4.6);
    });
    await g.eval(() => K.seed(2));
    await p.click('.title .menu button.lead');
    await g.run(3);
    const seen = await g.eval(() => ({ n: K.sim.fleet.alive, w: K.game.director.wave }));
    g.check('Wave 1 sends ships', seen.n >= 2 && seen.w === 1, `${seen.n} ships`);
    await g.eval(() => {
      const { x, z } = K.sim.fleet.ships[0].pos;
      K.sim.place(x + 45, -14, z, 0);
      K.run(0.1);
    });
    await clear();
    g.check('Clearing it ends the wave', (await g.state()) === 'cleared');
    const lull = await g.eval(() => {
      const near = () => K.sim.fleet.ships.some((s) => !s.sunk && s.pos.distanceTo(K.sim.kraken.body.pos) < 150);
      let t = 0;
      for (; K.game.state === 'cleared' && t < 14; t += 0.1) K.run(0.1);
      return { t, left: near() };
    });
    g.check('An evolution is offered', (await g.state()) === 'draft' && (await g.eval(() => document.querySelectorAll('.cards button').length)) === 3);
    g.check('But not before the last wreck has gone down', lull.t > 2.5 && lull.t < 11 && !lull.left, `${f1(lull.t)} s later`);
    await p.click('.cards button:nth-child(2)');
    await g.run(2);
    const w2 = await g.eval(() => ({ s: K.game.state, w: K.game.director.wave, l: Object.values(K.game.levels) }));
    g.check('A click takes it and wave 2 begins', w2.s === 'playing' && w2.w === 2 && w2.l.length === 1 && w2.l[0] === 1);
    await clear();
    await g.eval(() => { for (let t = 0; K.game.state === 'cleared' && t < 14; t += 0.1) K.run(0.1); });
    await p.keyboard.press('Digit3');
    await g.run(2);
    g.check('So does a number key', (await g.state()) === 'playing' && (await g.eval(() => K.game.director.wave)) === 3);
    const score = await g.eval(() => K.game.score.total);
    g.check('Kills have scored', score > 500, score);

    await die();
    g.check('A heart is lost, not the run', (await g.state()) === 'playing' && (await g.eval(() => K.sim.vitals.hearts)) === 2);
    await p.keyboard.press('Escape');
    await press('Resume');
    await g.eval(() => {
      K.sim.vitals.invuln = 0;
      K.sim.kraken.body.iframes = 0;
      for (let i = 0; i < 3; i++) K.sim.vitals.damage(9999, K.sim.kraken.body.pos.clone(), 'cannon');
    });
    await g.run(0.6);
    const sinking = await g.state();
    await p.keyboard.press('Escape');
    await g.run(5);
    const woke = await g.eval(() => ({ s: K.game.state, screen: K.game.menus.current, h: K.sim.vitals.hearts, dead: K.sim.vitals.dead }));
    g.check('Esc while a heart stops pauses the game on waking', sinking === 'dying' && woke.s === 'paused' && woke.screen === 'pause' && woke.h === 1 && !woke.dead, `${sinking}, then ${JSON.stringify(woke)}`);
    await press('Leave to title');
    const label = await g.eval(() => document.querySelector('.title .lead')?.textContent ?? '');
    g.check('The title offers to continue', (await g.state()) === 'title' && label.startsWith('Continue'), label);
    await p.reload();
    await ready(p);
    await p.click('.title .menu button.lead');
    await g.run(1.6);
    const back = await g.eval(() => ({ w: K.game.director.wave, l: Object.keys(K.game.levels).length, s: K.game.score.total }));
    g.check('Continue works after closing the page', back.w === 3 && back.l >= 1 && back.s > 0, JSON.stringify(back));

    for (let i = 0; i < 4 && (await g.state()) === 'playing'; i++) await die();
    await g.run(1);
    g.check('The last heart ends the run', (await g.state()) === 'over' && (await g.eval(() => K.game.menus.current)) === 'over');
    const sum = () => g.eval(() => ({ s: K.game.state, w: K.game.director.wave, h: K.sim.vitals.hearts, n: Object.values(K.game.levels).reduce((a, b) => a + b, 0), foes: K.sim.fleet.alive + K.sim.mosas.alive, cards: document.querySelectorAll('.screen.on .cards button').length }));
    const was = await sum();
    await press('Retry wave 3');
    const lesson = await sum();
    g.check('Retrying first offers one more evolution', lesson.s === 'draft' && lesson.cards === 3 && lesson.foes === 0, JSON.stringify(lesson));
    await p.reload();
    await ready(p);
    await p.click('.title .menu button.lead');
    await g.run(1.6);
    g.check('It is still owed after closing the page', (await g.state()) === 'draft');
    await p.click('.cards button:nth-child(1)');
    await g.run(3);
    const again = await sum();
    g.check('Then the same wave, stronger, with all hearts', again.s === 'playing' && again.w === 3 && again.h >= 3 && again.n === was.n + 1 && again.foes > 0, JSON.stringify(again));
    await p.keyboard.press('Escape');
    await press('Retry this wave');
    g.check('Restarting a wave by choice gives nothing extra', (await g.state()) === 'playing' && (await sum()).n === again.n);
  },

  /** The flagship, the ending and what comes after. */
  async ending(g) {
    const { p } = g;
    await g.eval(() => { K.seed(4); K.game.jump(10, { limbs: 2, mantle: 2 }); K.run(4); });
    const boss = await g.eval(() => ({ alive: !!K.sim.fleet.boss, bar: document.querySelector('.boss').classList.contains('on'), name: document.querySelector('.boss').textContent }));
    g.check('The flagship arrives with its own bar', boss.alive && boss.bar, boss.name);
    await g.eval(() => { K.sim.fleet.boss.kill('strike'); K.run(1); });
    g.check('Sinking it wins the hunt', (await g.state()) === 'won');
    const sank = await g.eval(() => {
      const boss = K.sim.fleet.ships.find((s) => s.cls.boss);
      let t = 0, down = -1;
      for (; K.game.state === 'won' && t < 20; t += 0.1) {
        K.run(0.1);
        if (down < 0 && boss.sunk) down = t;
      }
      return { t, down };
    });
    g.check('Victory is shown', (await g.state()) === 'victory' && (await g.eval(() => K.game.menus.current)) === 'victory');
    g.check('Once the water has closed over the flagship', sank.down > 0 && sank.t > sank.down && sank.t < 16, `under after ${f1(sank.down)} s, shown after ${f1(sank.t)} s`);
    await p.click('.screen.on >> text="Hunt without end"');
    await g.run(2);
    g.check('Endless begins with an evolution', (await g.state()) === 'draft');
    await p.keyboard.press('Digit1');
    await g.run(6);
    const w = await g.eval(() => ({ w: K.game.director.wave, n: K.sim.fleet.alive + K.sim.mosas.alive }));
    g.check('And wave 11 follows', w.w === 11 && w.n > 0, `${w.n} enemies`);

    // Losing to her is not for nothing.
    await g.eval(() => {
      K.seed(4);
      K.game.jump(10, { limbs: 2 });
      K.run(4);
      const b = K.sim.fleet.boss;
      b.hp = b.maxHp * 0.2;
      for (let n = 0; n < 4 && K.game.state !== 'over'; n++) {
        K.run(3.4);
        for (let i = 0; i < 3; i++) K.sim.vitals.damage(9999, K.sim.kraken.body.pos.clone(), 'cannon');
        K.run(4.6);
      }
      K.run(1);
    });
    const left = await g.eval(() => ({ hull: K.sim.fleet.boss.hp / K.sim.fleet.boss.maxHp, says: document.querySelector('.screen.on .lede')?.textContent ?? '' }));
    g.check('Defeat tells what is left of her', (await g.state()) === 'over' && left.says.includes(`${Math.round(left.hull * 100)}%`), left.says);
    await p.click('.screen.on >> text="Retry wave 10"');
    await g.run(1.6);
    await p.keyboard.press('Digit1');
    await g.run(3);
    const back = await g.eval(() => ({ hull: K.sim.fleet.boss.hp / K.sim.fleet.boss.maxHp, holes: K.sim.fleet.boss.holes.filter((h) => h.w > 0).length }));
    g.check('She comes back half mended', Math.abs(back.hull - (1 + left.hull) / 2) < 0.03 && back.holes >= 3, `${Math.round(back.hull * 100)}% hull, ${back.holes} holes`);

    // The other boss, and a second try that goes worse than the first.
    const lose = (hurt) => g.eval((hurt) => {
      const m = K.sim.mosas.boss;
      if (hurt) m.hp = m.maxHp * hurt;
      for (let n = 0; n < 4 && K.game.state !== 'over'; n++) {
        K.run(3.4);
        for (let i = 0; i < 3; i++) K.sim.vitals.damage(9999, K.sim.kraken.body.pos.clone(), 'cannon');
        K.run(4.6);
      }
      K.run(1);
      return { hp: m.hp / m.maxHp, says: document.querySelector('.screen.on .lede')?.textContent ?? '' };
    }, hurt);
    const retry = async () => {
      await p.click('.screen.on >> text="Retry wave 9"');
      await g.run(1.6);
      await p.keyboard.press('Digit1');
      await g.run(3);
      return g.eval(() => K.sim.mosas.boss.hp / K.sim.mosas.boss.maxHp);
    };
    await g.eval(() => {
      K.seed(6);
      K.game.jump(9, { limbs: 2 });
      K.run(4);
    });
    const one = await lose(0.3), second = await retry();
    g.check('The Matriarch comes back half healed', one.says.includes('Matriarch') && Math.abs(second - (1 + one.hp) / 2) < 0.04, `${Math.round(one.hp * 100)}% left, back with ${Math.round(second * 100)}%`);
    await lose(0);
    const third = await retry();
    g.check('Ground won against her is never lost', third < second + 0.01, `${Math.round(second * 100)}%, then ${Math.round(third * 100)}%`);

    // Dying at the very moment something ends must not strand the hunt.
    const slain = () => {
      const { vitals, kraken } = K.sim;
      vitals.invuln = Math.min(vitals.invuln, vitals.invuln > 1.5 ? 0 : vitals.invuln);
      for (let i = 0; i < 3; i++) vitals.damage(9999, kraken.body.pos.clone(), 'keg');
      return vitals.dead;
    };
    await g.eval(() => {
      K.seed(2);
      K.game.jump(2, {});
      K.run(3);
      for (let n = 0; n < 80 && K.game.state === 'playing'; n++) {
        for (const s of K.sim.fleet.ships) s.kill('strike');
        K.run(0.25);
      }
    });
    const quiet = await g.state();
    const hit = await g.eval(slain);
    await g.run(11);
    g.check('Burning powder cannot kill you once the wave is won', quiet === 'cleared' && !hit && (await g.state()) === 'draft', `${quiet}, ${hit ? 'killed' : 'unhurt'}, then ${await g.state()}`);

    await g.eval(() => {
      K.seed(4);
      K.game.jump(10, { limbs: 2 });
      K.run(4);
      K.sim.vitals.hearts = 1;
    });
    const gone = await g.eval(slain);
    await g.run(0.4);
    await g.eval(() => K.sim.fleet.boss.kill('keg'));
    await g.run(12);
    g.check('Take her down with you and the hunt is won', gone && (await g.state()) === 'victory', await g.state());

    // The sea goes on behind the victory page, with whatever is left of her escort.
    await g.run(75);
    const alive = await g.eval(() => !K.sim.vitals.dead);
    g.check('Lingering on the victory page is safe', alive, `${await g.eval(() => K.sim.fleet.alive)} ships about`);
  },

  /** A bot plays three real waves, start to finish, through the same input. */
  async soak(g) {
    await g.eval(fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8'));
    const r = await g.eval(() => {
      K.seed(77);
      K.game.jump(1, {});
      const bot = K.bot({ skill: 0.6, depth: 8 });
      const t0 = performance.now();
      let worst = 0, t = 0;
      while (t < 400 && performance.now() - t0 < 60000 && K.game.director.wave < 4 && K.game.state !== 'over') {
        bot.step(1 / 60);
        const a = performance.now();
        K.game.frame(1 / 60, false);
        worst = Math.max(worst, performance.now() - a);
        if (K.game.state === 'draft') document.querySelector('.cards button')?.click();
        t += 1 / 60;
      }
      const b = K.sim.kraken.body.pos;
      return { wave: K.game.director.wave, state: K.game.state, t, worst, score: K.game.score.total, sane: [b.x, b.y, b.z].every(Number.isFinite) };
    });
    g.check('A bot clears three waves', r.wave >= 4 && r.state !== 'over', `${Math.round(r.t)} s of play, score ${r.score}`);
    g.check('Nothing blew up', r.sane, `slowest step ${r.worst.toFixed(1)} ms`);
  },

  /**
   * All ten waves on a graphics card that takes the shading language at its word (see strict.js): no sum that the
   * language leaves without an answer may ever reach the picture, and nothing may be darker than black.
   */
  async card(g) {
    const n = await g.eval(() => window.strict);
    g.check('Every shader runs under the strict rules', n.shaders > 100 && n.missed === 0, `${n.shaders} of them`);
    /** Draw a frame and count the values in it that no light could give: far too bright, below nothing, or no number at all. */
    const glare = () => g.eval(() => {
      K.frame(1 / 120, true);
      const { renderer, main } = K.pipe, size = main.width * main.height * 4;
      if (K.px?.length !== size) K.px = new Uint16Array(size);
      renderer.readRenderTargetPixels(main, 0, 0, main.width, main.height, K.px);
      let bad = 0;
      // Half floats: above 1024, infinite or not a number; or with a minus sign and more than a rounding error.
      for (let i = 0; i < size; i++) if (i % 4 < 3 && ((K.px[i] & 0x7fff) > 0x6400 || K.px[i] > 0x9000)) bad++;
      return bad;
    });
    g.check('The title screen is sound', (await glare()) === 0);

    const moves = [['KeyW'], ['KeyF'], ['KeyG', 'KeyW'], ['Space', 'ShiftLeft', 'KeyW'], ['ControlLeft']];
    const hurt = [];
    let frames = 0;
    for (let wave = 1; wave <= 10; wave++) {
      await g.eval((w) => {
        K.seed(w);
        K.game.jump(w, {});
        K.sim.vitals.immortal = true;
        K.run(2.5);
      }, wave);
      for (const [i, keys] of moves.entries()) {
        const button = i % 2 ? 'right' : 'left';
        await g.eval(() => (K.sim.vitals.energy = 100));
        for (const k of keys) await g.down(k);
        await g.press(button);
        await g.run(0.45);
        const bad = await glare();
        frames++;
        if (bad) hurt.push(`wave ${wave}, ${keys[0]}: ${bad}`);
        await g.let(button);
        for (const k of keys) await g.up(k);
        await g.run(0.2);
      }
    }
    g.check('So is every wave, with the Kraken at work in it', hurt.length === 0, hurt.length ? hurt.join('; ') : `${frames} frames`);

    // And the net has no holes: one such sum put back into the sky is caught.
    await g.eval(() => {
      const { sim } = K, V = sim.kraken.body.pos.constructor, m = sim.world.sky.mesh.material;
      m.fragmentShader = m.fragmentShader.replace('pow(s, 2.0)', 'pow(s - 2.0, 2.0)');
      m.needsUpdate = true;
      sim.rig.shot = { eye: new V(0, 12, 0), look: new V(0, 40, 90), fov: 60 };
      K.run(0.1);
    });
    const caught = await glare();
    g.check('One bad sum in the sky would have been caught', caught > 1000, `${caught} values`);
  },
};

/** Suites that need the page prepared before the game loads. */
const before = { card: path.join(__dirname, 'strict.js') };

async function ready(p) {
  await p.waitForFunction(() => window.K && (!document.getElementById('boot') || document.getElementById('boot').classList.contains('off')), null, { timeout: 90000 });
  await p.evaluate(() => document.getElementById('boot')?.remove());
}

async function play(name) {
  const log = [], errors = [];
  const t0 = Date.now();
  const browser = await chromium.launch({ args: GL });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
    page.setDefaultTimeout(15000);
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') {
        const t = m.text();
        // Software rendering chatter, not the game's doing.
        if (!/GPU stall|GL Driver Message|swiftshader/i.test(t)) errors.push(t.slice(0, 400));
      }
    });
    page.on('pageerror', (e) => errors.push((e.stack || e.message).slice(0, 600)));
    if (before[name]) await page.addInitScript({ path: before[name] });
    await page.goto(`${address}?manual`, { waitUntil: 'load' });
    await ready(page);
    const player = new Player(page, log);
    await page.mouse.move(player.mx, player.my);
    await suites[name](player);
  } catch (e) {
    log.push({ name: 'suite ran to the end', ok: false, detail: e.message.split('\n').slice(0, 4).join(' ') });
  } finally {
    await browser.close();
  }
  log.push({ name: 'no console errors or warnings', ok: errors.length === 0, detail: [...new Set(errors)].slice(0, 4).join('\n        ') });
  return { name, log, seconds: (Date.now() - t0) / 1000 };
}

(async () => {
  const asked = process.argv.slice(2);
  const unknown = asked.filter((n) => !suites[n]);
  if (unknown.length) {
    console.error(`No suite called ${unknown.join(', ')}. There are: ${Object.keys(suites).join(', ')}.`);
    process.exit(2);
  }
  if (!address) {
    // A server of its own, on a port of its own: nothing has to be running, and nothing that is gets in the way.
    const { createServer } = await import('vite');
    const server = await createServer({ root: path.join(__dirname, '..'), logLevel: 'error', server: { port: 5190, hmr: false, watch: null } });
    await server.listen();
    address = server.resolvedUrls.local[0];
  }
  const queue = asked.length ? asked : Object.keys(suites);
  let failed = 0, total = 0;
  const worker = async () => {
    for (let n = queue.shift(); n; n = queue.shift()) {
      const r = await play(n);
      const bad = r.log.filter((c) => !c.ok);
      failed += bad.length;
      total += r.log.length;
      console.log(`\n${n}  ${r.log.length - bad.length}/${r.log.length}  ${r.seconds.toFixed(0)} s`);
      for (const c of r.log) console.log(`  ${c.ok ? 'pass' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, worker));
  console.log(`\n${total - failed} of ${total} checks passed`);
  process.exit(failed ? 1 : 0);
})();
