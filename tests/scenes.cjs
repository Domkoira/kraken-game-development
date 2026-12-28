/**
 * What the Kraken can do to the world, and what the world does back: a steered arm; ships thrown, hauled over, dismasted
 * and sunk; boulders; shot and harpoons caught in flight; a Mosasaurus wrestled, swung about and eaten; men in the sea;
 * the skin that hides; and what the animal does when nobody tells it anything. Suites for play.cjs, driven by the same
 * keys and the same mouse.
 */
const f1 = (v) => (+v).toFixed(1);
const pct = (v) => `${Math.round(v * 100)}%`;

/** Start a hunt and put the staging these scenes share into the page. */
async function begin(g) {
  await g.begin();
  await g.eval(() => {
    const { sim } = K;
    K.V = sim.kraken.body.pos.constructor;
    /** A ship that stays where she is and leaves you alone. */
    K.still = (id, x, z, yaw) => {
      const s = K.dummy(id, x, z, yaw);
      s.throttle = 0;
      return s;
    };
    /** A Mosasaurus stretched out in the water with its head at (x, y, z), swimming toward +x. */
    K.lay = (alpha, x, y, z, speed = 0) => {
      const m = sim.mosas.spawn(alpha, 0);
      for (let i = 0; i < 16; i++) {
        m.p.set([x - i * 1.24 * m.scale, y, z], i * 3);
        m.v.set([speed, 0, 0], i * 3);
      }
      m.o.set(m.p);
      m.pos.set(x, y, z);
      m.dir.set(1, 0, 0);
      return (K.beast = m);
    };
    K.hull = (s) => Math.max(0, s.hp / s.maxHp);
    K.crew = (s) => sim.crew.all.filter((p) => p.ship === s && !p.dead).length;
  });
}

/** An empty sea, this deep, with these evolutions. */
async function stage(g, depth, levels = {}) {
  await g.eval((lv) => K.sim.setLevels(lv), levels);
  await g.stage(depth);
}

/** Look at the ship called K.ship, take hold of her, and give the arms time to close. */
async function seize(g, wait = 1.2) {
  await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 1, z: K.ship.pos.z }));
  await g.click('right');
  await g.run(wait);
  return g.eval(() => K.sim.grab.holdingShip);
}

module.exports = {
  /** Left mouse, held: the arm goes where you look, and does what its speed says. */
  async steer(g) {
    await begin(g);
    await stage(g, 6);
    await g.eval(() => K.still('brig', 0, 21));
    await g.run(0.4);
    await g.aim(() => ({ x: K.ship.pos.x, y: 1.2, z: K.ship.pos.z }));
    await g.press();
    await g.run(0.5);
    const look = () => g.eval(() => {
      const a = K.sim.sweep.arm;
      return { arm: a && a.tip(new K.V()).toArray(), hull: K.hull(K.ship), z: K.ship.pos.z, men: K.crew(K.ship), hit: K.count.crewFlung || 0 };
    });
    const a = await look();
    g.check('Keep the button down and an arm stays out for you', !!a.arm);
    let heel = 0;
    for (let i = 0; i < 12; i++) {
      await g.run(0.25);
      heel = Math.max(heel, await g.eval(() => K.ship.tilt * 57.3));
    }
    const b = await look();
    g.check('Leaned on a hull, it shoves her off and hardly marks her', b.z - a.z > 2.5 && a.hull - b.hull < 0.05, `${f1(b.z - a.z)} m, heeling ${f1(heel)} degrees, hull ${pct(a.hull)} to ${pct(b.hull)}`);
    await g.let();
    await stage(g, 6);
    await g.eval(() => K.still('brig', 0, 20, 1.3));
    await g.run(0.4);
    await g.aim(() => ({ x: K.ship.pos.x, y: 3, z: K.ship.pos.z }));
    await g.press();
    await g.run(0.5);
    const c = await look(), xs = [];
    for (let i = 0; i < 5; i++) {
      await g.drag(i % 2 ? -430 : 430, 0, 0.16);
      await g.run(0.25);
      xs.push((await look()).arm?.[0]);
    }
    const d = await look();
    g.check('It goes where you look', Math.max(...xs) - Math.min(...xs) > 8, `${f1(Math.max(...xs) - Math.min(...xs))} m from side to side`);
    g.check('Whipped across her, it breaks her up and sweeps men off their feet', c.hull - d.hull > 0.08 && d.hit > c.hit, `hull ${pct(c.hull)} to ${pct(d.hull)}, ${d.hit - c.hit} men hit, ${d.men} of ${c.men} left aboard`);
    await g.let();
    await g.run(0.3);
    g.check('Let go and it comes home', !(await g.eval(() => K.sim.sweep.active)));
  },

  /** Ships as things: thrown, rolled over, stripped of a mast, driven together, thrown on a rock, and how they go down. */
  async ships(g) {
    await begin(g);
    await stage(g, 9);
    await g.eval(() => {
      K.other = K.still('whaler', 0, 78, 0.6);
      K.still('sloop', 0, 23);
    });
    await g.run(0.5);
    await seize(g);
    await g.drag(0, -330, 0.4);
    await g.run(2);
    const up = await g.eval(() => K.ship.pos.y);
    await g.aim(() => ({ x: K.other.pos.x, y: K.other.pos.y + 6, z: K.other.pos.z }));
    await g.drag(0, -70, 0.2);
    await g.run(0.4);
    await g.click();
    let fast = 0;
    for (let i = 0; i < 18; i++) {
      await g.run(0.15);
      fast = Math.max(fast, await g.eval(() => K.ship.body.vel.length()));
    }
    const t = await g.eval(() => ({ a: K.hull(K.ship), b: K.hull(K.other), met: K.count.shipCollision || 0 }));
    g.check('A cutter lifted and hurled at a whaler wrecks them both', up > 3 && t.b < 0.85 && t.a < 0.5, `held at ${f1(up)} m, flew at ${f1(fast)} m/s; cutter ${pct(t.a)}, whaler ${pct(t.b)}`);

    // Haul on her near rail from below until she goes over.
    await stage(g, 9, { suckers: 1 });
    await g.eval(() => K.still('brig', 0, 24, Math.PI / 2 + 0.3));
    await g.run(0.3);
    await seize(g, 1.1);
    await g.drag(0, 260, 0.4);
    await g.down('KeyS');
    await g.down('KeyC');
    let roll = 0, over = 0;
    for (; over < 9 && roll < 75; over += 0.2) {
      await g.run(0.2);
      roll = Math.max(roll, await g.eval(() => K.ship.tilt * 57.3));
    }
    await g.up('KeyS');
    await g.up('KeyC');
    g.check('Hauled down by the rail, a brigantine rolls over', roll >= 75, `${f1(roll)} degrees after ${f1(over)} s`);
    await g.run(1.5);
    const wet = await g.eval(() => ({ aboard: K.crew(K.ship), alive: K.ship.alive, how: K.last.shipKilled?.method }));
    g.check('Which is the end of her', !wet.alive || wet.aboard < 4, wet.alive ? `${wet.aboard} men left aboard` : wet.how);

    // A mast, looked at and asked for with E.
    await stage(g, 8, { suckers: 2 });
    await g.eval(() => {
      K.other = K.still('sloop', 22, 60, 0.4);
      K.still('brig', 0, 24);
    });
    await g.run(0.2);
    await seize(g, 1.3);
    await g.aim(() => {
      const m = K.ship.masts[0];
      return K.ship.pieceAt(m.parts.z).world(new K.V(0, m.parts.base + m.parts.h * 0.4, m.parts.z), new K.V());
    }, 8);
    await g.tap('KeyE');
    let out = 0;
    for (; out < 3 && !(await g.count('uproot')); out += 0.1) await g.run(0.1);
    await g.run(0.5);
    const mast = await g.eval(() => ({ gone: K.ship.masts.filter((m) => m.state !== 'up').length, held: K.sim.grab.all.map((h) => h.what.ref.kind ?? h.what.kind) }));
    g.check('E tears a mast out of the ship you hold', (await g.count('uproot')) > 0 && mast.gone > 0 && mast.held.includes('mast'), `after ${f1(out)} s, in her arms: ${mast.held.join(', ')}`);
    const before = await g.eval(() => K.hull(K.other));
    await g.aim(() => ({ x: K.other.pos.x, y: K.other.pos.y + 3, z: K.other.pos.z }));
    await g.run(0.3);
    await g.click();
    await g.run(2);
    const after = await g.eval(() => K.hull(K.other));
    g.check('And it can be thrown like a spear', after < before - 0.05, `the ship it hit: ${pct(before)} to ${pct(after)}`);

    // One in each embrace.
    await stage(g, 8, { suckers: 2 });
    await g.eval(() => {
      K.a = K.still('sloop', -12, 22, 0.2);
      K.b = K.still('sloop', 14, 24, 0.2);
    });
    await g.run(0.2);
    for (const n of ['a', 'b']) {
      await g.eval((k) => (K.ship = K[k]), n);
      await seize(g, 1.05);
    }
    const two = await g.eval(() => K.sim.grab.all.length);
    await g.tap('KeyE');
    await g.run(1.6);
    const both = await g.eval(() => [K.hull(K.a), K.hull(K.b)]);
    g.check('Two ships at once, driven into each other', two === 2 && both[0] < 0.75 && both[1] < 0.75, `${two} held, hulls ${both.map(pct).join(' and ')}`);

    // On the rocks.
    await stage(g, 8, { suckers: 1 });
    await g.eval(() => {
      const rock = K.sim.world.props.solids.filter((o) => o.c.y + o.r > 6 && o.r > 7).sort((p, q) => p.c.length() - q.c.length())[0];
      const l = Math.hypot(rock.c.x, rock.c.z), x = -rock.c.x / l, z = -rock.c.z / l;
      K.rock = rock;
      K.sim.place(rock.c.x + x * (rock.r + 46), -8, rock.c.z + z * (rock.r + 46), Math.atan2(-x, -z));
      K.still('sloop', rock.c.x + x * (rock.r + 23), rock.c.z + z * (rock.r + 23), Math.atan2(z, -x) + 0.4);
    });
    await g.run(0.3);
    await seize(g);
    await g.aim(() => ({ x: K.rock.c.x, y: 6, z: K.rock.c.z }));
    await g.click();
    await g.run(3);
    g.check('Thrown on a rock, she breaks', await g.eval(() => K.hull(K.ship) < 0.45 || !K.ship.alive), `hull ${pct(await g.eval(() => K.hull(K.ship)))}`);

    // How they go down.
    const rows = [];
    for (const id of ['sloop', 'whaler', 'brig', 'warship']) {
      await stage(g, 40);
      rows.push(await g.eval((i) => {
        const s = K.still(i, 0, 70, 0.3);
        K.run(0.8);
        K.count = {};
        s.kill('strike', new K.V(1, 0, 0));
        // Struck and splintering, holed, filling, settling, listing under; then she comes apart, and then she is gone.
        const saw = [s.stage];
        let t = 0, tilt = 0;
        for (; !s.sunk && t < 16; t += 0.05) {
          K.run(0.05);
          tilt = Math.max(tilt, s.tilt * 57.3);
          if (s.stage > Math.max(...saw)) saw.push(s.stage);
          if (K.count.shipCollapse && !saw.includes(6)) saw.push(6);
        }
        if (K.count.shipSunkFully) saw.push(7);
        return { i, t, tilt, saw, left: K.sim.debris.items.filter((d) => !d.dead && !d.sinks && d.kind !== 'keg').length };
      }, id));
    }
    const line = rows.map((r) => `${r.i} ${f1(r.t)} s`).join(', ');
    g.check('A lost ship goes down in stages', rows.every((r) => r.saw.join() === '1,2,3,4,5,6,7'), rows.map((r) => r.saw.join('')).join(' '));
    g.check('In four to nine seconds, the big ones slower', rows.every((r) => r.t > 3.4 && r.t < 9.5) && rows[3].t > rows[0].t + 1, line);
    g.check('Listing as she goes, and leaving wreckage afloat', rows.every((r) => r.tilt > 12 && r.left > 0), rows.map((r) => `${r.tilt.toFixed(0)} degrees, ${r.left} pieces`).join('; '));

    // Three ships in company, all firing. A broadside makes a hull heel. It does not send her across the sea.
    await stage(g, 3);
    const guns = await g.eval(() => {
      const { sim } = K, all = [['warship', 60, 10, 0], ['brig', -58, 30, 3], ['warship', 20, -66, 1.5]].map(([c, x, z, yaw]) => sim.fleet.spawn(c, x, z, yaw));
      let kick = 0, top = 0;
      K.count = {};
      for (let i = 0; i < 1500; i++) {
        sim.vitals.invuln = 9;
        const was = all.map((s) => s.body.vel.clone()), shots = K.count.cannonFire ?? 0;
        K.run(1 / 60);
        all.forEach((s, k) => {
          top = Math.max(top, s.body.vel.length());
          if ((K.count.cannonFire ?? 0) > shots) kick = Math.max(kick, s.body.vel.distanceTo(was[k]));
        });
      }
      return { kick, top, shots: K.count.cannonFire ?? 0 };
    });
    g.check('Her own guns do not throw her about', guns.shots > 20 && guns.kick < 1 && guns.top < 16, `${guns.shots} shots, at most ${guns.kick.toFixed(2)} m/s each, never above ${f1(guns.top)} m/s`);
  },

  /** What lies on the sea bed: torn up, carried, thrown, held up as a shield. */
  async floor(g) {
    await begin(g);
    await stage(g, 16);
    const bed = await g.eval(() => {
      const { sim } = K;
      sim.debris.furnish();
      const all = sim.debris.items.filter((d) => !d.dead), n = {};
      for (const d of all) n[d.kind] = (n[d.kind] || 0) + 1;
      const far = (d) => Math.hypot(d.pos.x, d.pos.z);
      const r = (K.rock = all.filter((d) => d.kind === 'rock' && d.mass > 3 && d.mass < 9).sort((a, b) => far(a) - far(b))[0]);
      sim.place(r.pos.x, r.pos.y + 11, r.pos.z - 17, 0);
      K.still('brig', r.pos.x + 5, r.pos.z + 36);
      return { n, mass: r.mass, depth: -r.pos.y };
    });
    g.check('There are things to find on the sea bed', bed.n.rock >= 8 && (bed.n.cannon || 0) + (bed.n.anchor || 0) >= 3, Object.entries(bed.n).map(([k, v]) => `${v} ${k}`).join(', '));
    await g.run(0.5);
    await g.aim(() => K.rock.pos);
    await g.click('right');
    await g.run(1);
    const y = await g.eval(() => ({ held: K.rock.held, up: K.rock.pos.y }));
    await g.drag(0, -120, 0.3);
    await g.run(0.8);
    const lift = (await g.eval(() => K.rock.pos.y)) + bed.depth;
    g.check('A boulder comes up in an arm', y.held && lift > 2, `${f1(bed.mass)} t from ${f1(bed.depth)} m down, raised ${f1(lift)} m`);
    await g.aim(() => K.ship.pos);
    await g.run(0.7);
    const h0 = await g.eval(() => K.hull(K.ship));
    await g.click();
    await g.run(1.8);
    const h1 = await g.eval(() => K.hull(K.ship));
    g.check('Thrown up from below, it goes through her bottom', h1 < h0 - 0.05, `hull ${pct(h0)} to ${pct(h1)}`);

    // The same throw above and below the surface; and a light and a heavy thing swung by the same turn of the head.
    const drag = await g.eval(() => {
      const { sim } = K, d = sim.debris;
      const fly = (h) => {
        const r = d.toss('rock', new K.V(-60, h, -60), new K.V(40, 0, 0), 1.2);
        K.run(0.7);
        const v = Math.hypot(r.vel.x, r.vel.z);
        r.dead = true;
        return v;
      };
      return { air: fly(60), sea: fly(-18) };
    });
    g.check('Water takes the speed out of a throw, air does not', drag.air > 34 && drag.sea < drag.air * 0.7, `from 40 m/s to ${f1(drag.air)} in air and ${f1(drag.sea)} in water`);
    const swing = async (kind, scale) => {
      await stage(g, 18);
      await g.eval(([k, s]) => (K.item = K.sim.debris.toss(k, new K.V(0, -17, 16), new K.V(), s)), [kind, scale]);
      await g.run(0.05);
      await g.aim(() => K.item.pos, 2);
      await g.click('right');
      await g.run(1);
      const from = await g.eval(() => ({ held: K.item.held, x: K.item.pos.x, m: K.item.mass }));
      await g.drag(-500, 0, 0.3);
      return { ...from, moved: Math.abs((await g.eval(() => K.item.pos.x)) - from.x) };
    };
    const light = await swing('barrel', 1), heavy = await swing('rock', 2.6);
    g.check('The heavier a thing, the longer it takes to swing', light.held && heavy.held && light.moved > heavy.moved * 1.15, `${f1(light.m)} t moved ${f1(light.moved)} m, ${f1(heavy.m)} t ${f1(heavy.moved)} m in the same turn`);

    // A volley against a boulder held up in front.
    const hurt = [];
    for (const shield of [false, true]) {
      await stage(g, 2, { suckers: 3 });
      await g.eval((on) => {
        K.still('brig', 0, 70);
        if (on) K.item = K.sim.debris.toss('rock', new K.V(0, -2, 16), new K.V(), 2.6);
      }, shield);
      await g.run(0.05);
      if (shield) {
        await g.aim(() => K.item.pos, 2);
        await g.click('right');
        await g.run(1);
      }
      await g.aim(() => ({ x: 0, y: 4, z: 60 }), 3);
      await g.run(0.8);
      await g.eval(() => {
        const { sim } = K;
        sim.vitals.invuln = 0;
        K.hp = sim.vitals.hp;
        for (let i = 0; i < 4; i++) {
          const c = sim.kraken.center(new K.V()), from = c.clone().addScaledVector(sim.rig.flat, 30).setY(5.5);
          sim.shots.ball(from, c.clone().sub(from).normalize().multiplyScalar(60), 8, K.ship);
          K.run(0.5);
        }
        K.run(0.5);
      });
      hurt.push(await g.eval(() => K.hp - K.sim.vitals.hp));
    }
    g.check('Held up before her, it stops shot', hurt[0] > 12 && hurt[1] < hurt[0] * 0.35, `lost ${f1(hurt[0])} without it, ${f1(hurt[1])} behind it`);
  },

  /** Right mouse at the right moment: what they fire is yours. */
  async catching(g) {
    await begin(g);
    const setup = async (id = 'whaler') => {
      await stage(g, 5);
      await g.eval((i) => {
        K.still(i, 0, 60);
        for (const h of K.sim.harpoons.all) h.timer = 1e9;
      }, id);
      await g.run(0.3);
      await g.aim(() => ({ x: K.ship.pos.x, y: 2, z: K.ship.pos.z }));
      await g.eval(() => (K.sim.vitals.invuln = 0));
    };
    const fire = (kind) => g.eval((k) => {
      const { sim } = K, b = sim.kraken.center(new K.V());
      if (k === 'rope') {
        const h = (K.h = sim.harpoons.all[0]);
        h.state = 'warn';
        h.t = 0;
        return;
      }
      const from = K.ship.pos.clone().setY(4).add(new K.V(0, 0, -5));
      if (k === 'mortar') return void sim.shots.mortar(from.setY(6), b, 2.1, 30, K.ship);
      const T = 1.25, v = b.clone().sub(from).multiplyScalar(1 / T);
      v.y += 0.5 * 14 * T;
      sim.shots.ball(from, v, 12, K.ship);
    }, kind);
    /** Press this many seconds before it arrives, or never. True if an arm took it out of the air. */
    const press = async (lead) => {
      let cue = false, done = false;
      for (let i = 0; i < 260; i++) {
        await g.run(1 / 60);
        const n = await g.eval(() => K.sim.grab.incoming && { t: K.sim.grab.incoming.t, ready: K.sim.grab.incoming.ready });
        cue ||= !!n?.ready;
        if (n && !done && n.t <= lead) {
          await g.click('right');
          done = true;
          i = Math.max(i, 215);
        }
        if (await g.count('catchShot')) return { cue, caught: true };
        if ((await g.count('playerHit')) || (await g.count('harpoonAttach'))) break;
      }
      return { cue, caught: false };
    };
    await setup();
    await fire('ball');
    const idle = await press(-1);
    g.check('A ring turns bright round a ball about to land', idle.cue);
    g.check('Do nothing and it hits', !idle.caught && (await g.count('playerHit')) > 0);
    await setup();
    await fire('ball');
    g.check('Press too soon and the arm closes on nothing', !(await press(0.95)).caught);
    await setup();
    await fire('ball');
    const got = await press(0.3);
    g.check('Press as the ring turns bright and the arm has it', got.caught, await g.eval(() => K.sim.grab.what?.kind ?? 'nothing'));
    await g.run(0.4);
    await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 2.5, z: K.ship.pos.z }));
    const h0 = await g.eval(() => K.hull(K.ship));
    await g.click();
    await g.run(1.6);
    const h1 = await g.eval(() => K.hull(K.ship));
    g.check('Thrown back, it holes the ship that fired it', h1 < h0 - 0.04, `hull ${pct(h0)} to ${pct(h1)}`);

    await setup();
    await fire('rope');
    const rope = await press(0.3);
    g.check('A harpoon can be snatched too', rope.caught && (await g.count('harpoonAttach')) === 0);
    await g.run(0.4);
    const t0 = await g.eval(() => K.ship.tilt * 57.3);
    await g.tap('KeyE');
    let heel = 0;
    for (let i = 0; i < 12; i++) {
      await g.run(0.1);
      heel = Math.max(heel, (await g.eval(() => K.ship.tilt * 57.3)) - t0);
    }
    g.check('Haul on its line and the ship heels toward you', heel > 12, `${f1(heel)} degrees`);

    await setup('warship');
    await fire('mortar');
    const shell = await press(0.3);
    await g.run(0.3);
    await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 3, z: K.ship.pos.z }));
    const m0 = await g.eval(() => K.hull(K.ship));
    await g.click();
    await g.run(2);
    const m1 = await g.eval(() => K.hull(K.ship));
    g.check('A mortar shell goes home and bursts there', shell.caught && m1 < m0 - 0.05, `man-o'-war ${pct(m0)} to ${pct(m1)}`);
  },

  /** Arms against jaws: seized awake, torn loose, swung into things, killed, eaten. */
  async wrestle(g) {
    await begin(g);
    const grip = async (depth, levels, setup) => {
      await stage(g, depth, levels);
      await g.eval(setup);
      await g.run(0.05);
      await g.aim(() => K.beast.node(4, new K.V()), 3);
      await g.click('right');
      for (let i = 0; i < 12 && (await g.eval(() => K.beast.state)) !== 'held'; i++) await g.run(0.1);
      await g.run(0.9);
      return g.eval(() => ({ held: K.beast.state === 'held', on: K.sim.grab.main?.on ?? 0 }));
    };
    const a = await grip(20, {}, () => K.lay(false, 14, -20, 24, 6));
    g.check('Seized awake, several arms close round it', a.held && a.on >= 3, `${a.on} arms`);
    let kept = 1;
    for (; kept < 20 && (await g.eval(() => K.beast.state === 'held')); kept += 0.25) await g.run(0.25);
    g.check('It wrenches arms off, bites, and is gone in the end', (await g.count('armTorn')) > 0 && kept > 5 && kept < 19, `free after ${f1(kept)} s, ${await g.count('armTorn')} arms torn off, ${await g.count('mosaBite')} bites`);

    await grip(16, { suckers: 1 }, () => {
      K.lay(false, 14, -16, 24, 6);
      K.still('whaler', 0, 74);
    });
    await g.aim(() => ({ x: K.ship.pos.x, y: K.ship.pos.y + 1, z: K.ship.pos.z }), 4);
    await g.run(0.25);
    const w0 = await g.eval(() => ({ ship: K.hull(K.ship), beast: K.beast.hp / K.beast.maxHp }));
    await g.click();
    await g.run(3);
    const w1 = await g.eval(() => ({ ship: K.hull(K.ship), beast: Math.max(0, K.beast.hp / K.beast.maxHp) }));
    g.check('Swung and let go, it goes into a ship and both suffer', w1.ship < w0.ship - 0.08 && w1.beast < w0.beast - 0.05, `ship ${pct(w0.ship)} to ${pct(w1.ship)}, beast ${pct(w0.beast)} to ${pct(w1.beast)}`);

    // Against a rock.
    await grip(18, { suckers: 1 }, () => {
      const { sim } = K, rock = (K.rock = sim.world.props.solids.filter((o) => !o.wood && o.r > 7 && o.c.y + o.r > -10).sort((p, q) => p.c.length() - q.c.length())[0]);
      const l = Math.hypot(rock.c.x, rock.c.z), x = -rock.c.x / l, z = -rock.c.z / l, y = Math.max(-18, rock.c.y);
      const at = [rock.c.x + x * (rock.r + 52), rock.c.z + z * (rock.r + 52)];
      sim.place(at[0], y, at[1], Math.atan2(-x, -z));
      K.lay(false, at[0] - x * 22 + 8, y, at[1] - z * 22, 4);
      K.y = y;
    });
    await g.aim(() => ({ x: K.rock.c.x, y: K.rock.c.y, z: K.rock.c.z }), 4);
    await g.run(0.2);
    const r0 = await g.eval(() => K.beast.hp / K.beast.maxHp);
    await g.click();
    await g.run(2.4);
    const r1 = await g.eval(() => Math.max(0, K.beast.hp / K.beast.maxHp));
    g.check('Thrown on a rock, it is broken there', r1 < r0 - 0.08, `${pct(r0)} to ${pct(r1)}`);

    // Killed with E, and its heart torn out with E.
    await grip(20, {}, () => {
      K.lay(false, 12, -20, 22, 3);
      K.beast.hp = K.beast.maxHp * 0.3;
      K.sim.vitals.hearts = 1;
      K.sim.vitals.hp = 35;
    });
    let n = 0;
    for (; n < 14 && (await g.eval(() => K.beast.alive && K.beast.state === 'held')); n++) {
      await g.tap('KeyE');
      await g.run(0.45);
    }
    g.check('E crushes the life out of it', (await g.count('mosaKilled')) > 0, `${n} times`);
    for (let i = 0; i < 20 && !(await g.eval(() => !!K.sim.feast.offer)); i++) await g.run(0.1);
    const offered = await g.eval(() => !!K.sim.feast.offer);
    await g.tap('KeyE');
    await g.run(3.6);
    const v = await g.eval(() => ({ hearts: K.sim.vitals.hearts, hp: K.sim.vitals.hp, eaten: K.count.heartEaten || 0, torn: K.count.heartTorn || 0 }));
    g.check('Its heart, torn out and eaten, mends one of yours', offered && v.torn === 1 && v.eaten === 1 && v.hearts === 2, `hearts 1 to ${v.hearts}, health 35 to ${f1(v.hp)}`);

    // The last enemy of its wave, and it dies a good way off. The wave is over, but there is time to swim there and eat.
    await g.eval(() => {
      const { sim, game } = K;
      K.seed(6);
      game.jump(4, {});
      K.run(2);
      game.director.queue.length = 0;
      sim.fleet.clear();
      sim.mosas.clear();
      const b = sim.kraken.body.pos;
      K.lay(false, b.x + 9, b.y + 2, b.z + 62, 0);
      K.beast.damage(9999, K.beast.pos.clone(), new K.V(0, 0, 1), 'strike', 0);
      sim.vitals.hearts = 1;
      K.count = {};
      K.run(0.2);
    });
    const won = await g.state();
    await g.p.keyboard.down('KeyW');
    let t = 0;
    for (; t < 12 && !(await g.eval(() => !!K.sim.feast.offer)); t += 0.3) {
      await g.aim(() => K.beast.pos, 1);
      await g.run(0.3);
    }
    await g.p.keyboard.up('KeyW');
    const still = await g.state();
    await g.tap('KeyE');
    await g.run(3.2);
    const ate = await g.eval(() => ({ hearts: K.sim.vitals.hearts, eaten: K.count.heartEaten || 0 }));
    await g.run(4);
    const then = await g.state();
    g.check('The wave does not move on while a heart still beats', won === 'cleared' && still === 'cleared' && ate.eaten === 1 && ate.hearts === 2 && then === 'draft', `${won}, reached after ${f1(t)} s, ${ate.eaten} eaten, then ${then}`);
  },

  /** The men: hanging on, going over, swimming, climbing back, pulled under, going down with the ship. */
  async sea(g) {
    await begin(g);
    await stage(g, 40);
    await g.eval(() => {
      K.tally = () => {
        const c = { deck: 0, cling: 0, air: 0, swim: 0, drown: 0, held: 0, down: 0, rise: 0, dead: 0, raft: 0, under: 0 };
        for (const p of K.men) {
          c[p.dead ? 'dead' : p.state]++;
          if (p.aboardRaft) c.raft++;
          if (p.under) c.under++;
        }
        return c;
      };
      K.tilt = (deg, s) => {
        const b = K.ship.body;
        for (let t = 0; t < s; t += 1 / 60) {
          const roll = Math.atan2(K.ship.right.y, K.ship.up.y), ax = K.ship.fwd.clone().negate();
          b.addTorque(ax.multiplyScalar(b.inertia.z * (((deg * Math.PI) / 180 - roll) * 80 - b.ang.dot(ax) * 20)));
          K.run(1 / 60);
          const c = K.tally();
          K.most = Math.max(K.most, c.cling);
        }
      };
      K.still('brig', 0, 60);
      K.men = K.sim.crew.all.filter((p) => p.ship === K.ship);
      K.most = 0;
      K.run(0.5);
      K.tilt(34, 1.6);
      K.tilt(62, 1.5);
    });
    const hang = await g.eval(() => ({ most: K.most, n: K.men.length }));
    g.check('When the deck drops away, some catch hold of the rail', hang.most >= 2, `${hang.most} of ${hang.n} at once`);
    await g.eval(() => K.tilt(95, 3.4));
    const spilt = await g.eval(() => K.tally());
    g.check('And lose it when she goes right over', spilt.swim + spilt.air >= hang.n * 0.6, `${spilt.swim} in the water`);
    await g.eval(() => K.tilt(4, 2.5));
    let back = 0;
    for (let i = 0; i < 24; i++) {
      await g.run(1);
      back = Math.max(back, await g.eval(() => K.men.filter((p) => !p.dead && p.ship === K.ship && p.state === 'deck').length));
    }
    g.check('Swimmers climb back aboard a ship that rights herself', back >= 3, `${back} back on deck`);

    // Wreckage to hold on to, and no ship.
    await stage(g, 45);
    await g.eval(() => {
      K.still('sloop', 0, 60);
      K.men = K.sim.crew.all.filter((p) => p.ship === K.ship);
      K.men.forEach((p, i) => K.sim.crew.eject(p, new K.V((i % 5) - 2, 8, -9)));
      K.ship.pos.x += 220;
      K.ship.body.pos.x += 220;
      ['barrel', 'crate', 'timber', 'barrel'].forEach((k, i) => K.sim.debris.toss(k, new K.V(-6 + i * 5, 0.5, 48), new K.V()));
    });
    await g.run(14);
    const raft = await g.eval(() => K.tally());
    g.check('With no ship near, they cling to what floats', raft.raft > 0, `${raft.raft} holding on, ${raft.swim} afloat, ${await g.count('crewVoice')} cries`);

    // Taken off the water and carried down: let go in the deep, or held there.
    const drag = async (deep) => {
      await stage(g, 5);
      await g.eval(() => {
        K.still('sloop', 45, 30);
        K.man = K.sim.crew.all.find((p) => p.ship === K.ship && !p.captain);
        for (let i = 0; i < 60 && !(K.man.state === 'swim' && !K.man.doll); i++) {
          if (K.man.state === 'deck') K.sim.crew.eject(K.man, new K.V(-14, 8, 0));
          K.run(0.25);
        }
        // Swimming in front of her, and no ship near to climb back to.
        K.ship.place(230, 0, 0);
        K.man.pos.x = 0;
        K.man.pos.z = 21;
      });
      for (let i = 0; i < 4 && !(await g.eval(() => K.man.state === 'held')); i++) {
        await g.aim(() => ({ x: K.man.pos.x, y: K.man.pos.y + 1, z: K.man.pos.z }));
        await g.click('right');
        await g.run(0.8);
      }
      const held = await g.eval(() => K.man.state === 'held');
      await g.drag(0, 320, 0.4);
      await g.hold('KeyC', deep);
      return held;
    };
    /** Open the grip. The slipstream has him for a moment before he can do anything. */
    const release = async () => {
      await g.click('right');
      for (let i = 0; i < 12 && !(await g.eval(() => K.man.under || K.man.state === 'drown' || K.man.dead)); i++) await g.run(0.25);
    };
    const fate = async (max) => {
      let t = 0;
      for (; t < max && (await g.eval(() => (K.man.under || !!K.man.doll) && K.man.state === 'swim' && !K.man.dead)); t += 0.25) await g.run(0.25);
      return { t, end: await g.eval(() => (K.man.state === 'drown' || K.man.dead ? 'drowned' : K.man.state === 'swim' ? 'reached the air' : K.man.state)) };
    };
    const held = await drag(0.4);
    const down = await g.eval(() => ({ y: K.man.pos.y, air: K.man.breath }));
    await release();
    await g.run(0.6);
    const loose = await g.eval(() => ({ s: K.man.state, under: K.man.under, up: K.man.vel.y }));
    const first = await fate(30);
    g.check('A man dragged under and let go in time claws his way up to the air', held && down.y < -9 && loose.s === 'swim' && loose.under && loose.up > 0.5 && first.end === 'reached the air', `from ${f1(-down.y)} m down with ${f1(down.air)} s of air: ${first.end} after ${f1(first.t + 1)} s`);
    await drag(2.6);
    const deep = await g.eval(() => K.man.pos.y);
    await release();
    const second = await fate(30);
    g.check('Let go too deep, he never gets there', deep < -30 && second.end === 'drowned', `from ${f1(-deep)} m: ${second.end} after ${f1(second.t)} s`);
    await drag(1.1);
    let air = 1;
    for (let i = 0; i < 40 && air > 0; i++) {
      await g.run(0.5);
      air = await g.eval(() => K.man.breath);
    }
    const limp = await g.eval(() => K.man.state);
    await release();
    const third = await fate(3);
    g.check('Held under until his air is gone, he is finished', limp === 'held' && air === 0 && third.end === 'drowned', third.end);

    // One man picked off a crowded deck: the one who matters.
    await stage(g, 4);
    await g.eval(() => {
      K.still('brig', 0, 22, Math.PI / 2);
      K.run(0.6);
      K.man = K.sim.crew.all.find((p) => p.ship === K.ship && p.captain);
    });
    await g.aim(() => ({ x: K.man.pos.x, y: K.man.pos.y + 1, z: K.man.pos.z }));
    await g.run(0.1);
    const offer = await g.eval(() => K.sim.grab.candidate?.kind);
    await g.click('right');
    await g.run(0.8);
    const taken = await g.eval(() => ({ s: K.man.state, astray: K.ship.astray, ship: K.sim.grab.holdingShip }));
    g.check('Look straight at her captain and he is the one you take', taken.s === 'held' && !taken.ship && taken.astray > 9, `offered: ${offer}; ${taken.s}, his ship adrift for ${f1(taken.astray)} s`);

    // Going down with the ship.
    await stage(g, 40);
    await g.eval(() => {
      K.still('brig', 0, 60);
      K.men = K.sim.crew.all.filter((p) => p.ship === K.ship);
      K.run(0.5);
      K.count = {};
      K.ship.kill('strike', new K.V(0, 0, 1));
    });
    let panic = 0, leapt = 0;
    for (let i = 0; i < 14; i++) {
      await g.run(0.5);
      panic = Math.max(panic, await g.eval(() => K.men.filter((p) => p.panic > 0.5).length));
      leapt = Math.max(leapt, await g.eval(() => K.men.filter((p) => p.state === 'swim' || p.state === 'air').length));
    }
    g.check('As she founders they panic and go over the side', panic >= 6 && leapt >= 6, `${panic} in a panic, ${leapt} in the water, ${await g.count('crewVoice')} cries`);
    const said = await g.eval(() => new Set(K.sim.crew.all.map((p) => p.voice.toFixed(2))).size);
    g.check('No two of them sound alike', said >= 6, `${said} voices`);
  },

  /** The skin: against sand, stone, dark rock and old timber; who is fooled by it, and what gives her away. */
  async veil(g) {
    await begin(g);
    const spots = await g.eval(() => {
      const { sim } = K, { terrain, props } = sim.world, cover = sim.awareness.cover, found = {};
      const p = new K.V();
      for (let r = 20; r < 215; r += 12) {
        for (let a = 0; a < 6.28; a += 12 / r) {
          p.set(Math.cos(a) * r, 0, Math.sin(a) * r);
          p.y = terrain.height(p.x, p.z) + 5.2;
          if (props.solids.some((o) => o.c.distanceTo(p) < o.r + 6)) continue;
          cover.look(p);
          const share = { sand: cover.mix.x, rock: cover.mix.y, dark: cover.mix.z, wreck: cover.mix.w }[cover.kind];
          if (cover.near > 0.95 && share > (found[cover.kind]?.share ?? 0.4)) found[cover.kind] = { share, at: p.toArray() };
        }
      }
      return found;
    });
    g.check('Sand, rock, dark stone and wrecks all offer cover', ['sand', 'rock', 'dark', 'wreck'].every((k) => spots[k]), Object.entries(spots).map(([k, s]) => `${k} ${s.at.map((v) => v.toFixed(0)).join('/')}`).join(', '));
    const skins = [];
    for (const kind of Object.keys(spots)) {
      await stage(g, 14);
      await g.eval((at) => {
        K.sim.place(at[0], at[1], at[2], 0);
        K.sim.awareness.reset(K.sim.kraken.body.pos);
      }, spots[kind].at);
      await g.run(0.3);
      const first = await g.eval(() => K.sim.awareness.cloak);
      await g.run(3.2);
      const r = await g.eval(() => {
        const a = K.sim.awareness;
        return { cloak: a.cloak, kind: a.cover.kind, hue: a.cover.hide.getHexString(), sight: a.sight };
      });
      skins.push(r.hue);
      g.check(`Lying still against ${kind}, she takes its colour`, first < 0.6 && r.cloak > 0.85 && r.kind === kind, `${pct(first)} at once, ${pct(r.cloak)} after 3 s, #${r.hue}, lookouts see ${f1(r.sight)} m down`);
    }
    g.check('A different colour in each place', new Set(skins).size === skins.length, skins.map((s) => `#${s}`).join(' '));
    await g.down('ShiftLeft');
    await g.down('KeyW');
    await g.run(1.2);
    const fled = await g.eval(() => K.sim.awareness.cloak);
    await g.up('KeyW');
    await g.up('ShiftLeft');
    g.check('Moving fast gives it up', fled < 0.2, pct(fled));

    // A beast on patrol goes by thirty metres off, five times in the open and five times past a hidden one.
    const seen = [];
    for (const hide of [false, true]) {
      let n = 0;
      for (let k = 0; k < 4; k++) {
        await stage(g, 14);
        n += await g.eval(({ hide, k, at }) => {
          const { sim } = K, x = at[0], y = at[1], z = at[2], a = k * 1.25, dx = Math.cos(a), dz = Math.sin(a);
          K.seed(40 + k);
          sim.place(x, y, z, 0);
          sim.awareness.reset(sim.kraken.body.pos);
          K.run(3.2);
          // The same creature in the same place, with its colours or without them.
          if (!hide) Object.defineProperty(sim.awareness, 'cloak', { get: () => 0, set() {}, configurable: true });
          const m = sim.mosas.spawn(false, 0);
          m.wander.set(x - dx * 90 + dz * 30, y + 9, z - dz * 90 - dx * 30);
          m.pos.set(x + dx * 80 + dz * 30, y + 12, z + dz * 80 - dx * 30);
          m.dir.subVectors(m.wander, m.pos).normalize();
          for (let i = 0; i < 16; i++) m.p.set([m.pos.x - m.dir.x * i * 1.24 * m.scale, m.pos.y - m.dir.y * i * 1.24 * m.scale, m.pos.z - m.dir.z * i * 1.24 * m.scale], i * 3);
          m.o.set(m.p);
          m.v.fill(0);
          m.state = 'patrol';
          m.t = 0;
          m.lost = 99;
          m.mark.copy(m.wander);
          let found = 0;
          for (let i = 0; i < 90 && !found; i++) {
            K.run(0.15);
            if (m.lost < 0.2) found = 1;
          }
          if (!hide) {
            delete sim.awareness.cloak;
            sim.awareness.cloak = 0;
          }
          return found;
        }, { hide, k, at: spots.sand.at });
      }
      seen.push(n);
    }
    g.check('A passing Mosasaurus finds her in the open and misses her when she hides', seen[0] >= 3 && seen[1] <= 1, `noticed ${seen[0]} times of 4 in view, ${seen[1]} of 4 hidden`);

    // And what it is for.
    const blow = [];
    for (const mode of ['seen', 'hiding']) {
      await stage(g, 9);
      await g.eval(() => K.still('brig', 0, 25));
      await g.run(0.3);
      await g.aim(() => ({ x: K.ship.pos.x, y: -1, z: K.ship.pos.z }));
      await g.eval((m) => {
        const a = K.sim.awareness;
        a.revealT = 0;
        a.guise = m === 'hiding' ? 0.95 : 0;
        a.hidden = m === 'seen' ? 0 : 3;
        if (m === 'seen') {
          a.level = 1;
          a.revealT = 2;
        }
        K.h0 = K.ship.hp;
      }, mode);
      await g.click();
      await g.run(0.8);
      blow.push(await g.eval(() => K.h0 - K.ship.hp));
    }
    g.check('The first blow out of hiding lands far harder', blow[1] > blow[0] * 1.6, `${f1(blow[0])} seen, ${f1(blow[1])} from hiding`);
  },

  /** Nobody at the controls: eyes, arms, nerves. */
  async alive(g) {
    await begin(g);
    await stage(g, 18);
    await g.eval(() => {
      const b = K.sim.kraken.body;
      K.sim.vitals.immortal = true;
      K.lay(false, b.pos.x + 40, b.pos.y, b.pos.z + 30, 3);
      K.yaw = b.yaw;
    });
    let on = 0, off = 0, near = 0;
    for (let i = 0; i < 16; i++) {
      await g.run(0.5);
      const o = await g.eval(() => {
        const { instinct: n, kraken } = K.sim, c = kraken.center(new K.V());
        return { on: n.interest, far: K.beast.pos.distanceTo(c), deg: n.gaze.clone().sub(c).angleTo(K.beast.pos.clone().sub(c)) * 57.3 };
      });
      // Some stalk in a circle wide enough to be lost in the murk.
      if (o.far > 100) continue;
      near++;
      if (o.on === 'beast') {
        on++;
        off += o.deg;
      }
    }
    g.check('Her eyes stay on a hunter that circles her', near > 5 && on >= near * 0.8 && off / on < 12, `${on} of ${near} looks, ${f1(off / Math.max(1, on))} degrees off`);

    // Beside a rock, with nothing to do.
    await stage(g, 16);
    await g.eval(() => {
      const { world, vitals } = K.sim;
      vitals.immortal = false;
      const far = (o) => Math.hypot(o.c.x, o.c.z);
      const o = world.props.solids.filter((q) => !q.wood && q.r > 4 && q.r < 9 && far(q) < 200).sort((a, b) => far(a) - far(b))[0];
      const z = o.c.z + o.r + 9;
      K.sim.place(o.c.x, Math.max(world.terrain.height(o.c.x, z) + 7, o.c.y + 2), z, Math.PI);
      K.yaw = K.sim.kraken.body.yaw;
      K.at = K.sim.kraken.body.pos.clone();
    });
    let felt = 0;
    for (let i = 0; i < 26; i++) {
      await g.run(0.5);
      if (await g.eval(() => K.sim.instinct.feelers.some((f) => f.arm && f.touched))) felt++;
    }
    const drift = await g.eval(() => ({ yaw: Math.abs(K.sim.kraken.body.yaw - K.yaw), m: K.sim.kraken.body.pos.distanceTo(K.at) }));
    g.check('Idle arms go and feel what is near', felt >= 9, `on a surface in ${felt} of 26 looks`);
    g.check('But she does not move or turn unasked', drift.yaw < 0.12 && drift.m < 4, `${f1(drift.yaw * 57.3)} degrees, ${f1(drift.m)} m`);
    await g.eval(() => K.still('brig', K.sim.kraken.body.pos.x, K.sim.kraken.body.pos.z - 90));
    await g.click();
    await g.run(1 / 30);
    g.check('An order takes the arm back at once', await g.eval(() => K.sim.kraken.arms.some((a) => a.task === 'strike')));

    await stage(g, 6);
    await g.eval(() => K.still('sloop', 0, 80));
    await g.run(0.4);
    const flinch = await g.eval(() => {
      const { sim } = K, c = sim.kraken.center(new K.V()), from = new K.V(0, 5, 60), T = 1.3;
      const v = c.clone().sub(from).multiplyScalar(1 / T);
      v.y += 0.5 * 14 * T;
      sim.shots.ball(from, v, 8, K.ship);
      let most = 0;
      for (let t = 0; t < 1.5; t += 1 / 60) {
        K.run(1 / 60);
        most = Math.max(most, sim.instinct.flinch);
      }
      return most;
    });
    g.check('She shies from a shot about to land', flinch > 0.4, pct(flinch));
    await stage(g, 14);
    const mood = [];
    for (const hp of [1, 0.2]) {
      await g.eval((k) => (K.sim.vitals.hp = K.sim.vitals.max * k), hp);
      await g.run(1.5);
      mood.push(await g.eval(() => K.sim.instinct.wary));
    }
    g.check('Badly hurt, she carries herself differently', mood[1] > mood[0] + 0.3, `${pct(mood[0])} to ${pct(mood[1])} wary`);
  },
};
