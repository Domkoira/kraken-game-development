/*
 * A play-testing opponent for the pirates. It plays through the same Input object a person does:
 * it can only press keys and turn its gaze at a human rate, it reacts late, and it aims a little
 * off. Injected into the page by tests/play.cjs.
 */
(() => {
  const { game, sim, input } = K;
  const V = sim.kraken.body.pos.constructor;
  const held = new Set();
  const press = (a, on) => {
    if (on === held.has(a)) return;
    if (on) held.add(a); else held.delete(a);
    input.drive(a, on);
  };
  const tapQ = [];
  const tap = (a) => { input.drive(a, true); tapQ.push(a); };
  const stats = { hits: 0, taps: 0, blocks: 0, perfect: 0, ruptures: 0, grabs: 0, harpooned: 0, bites: 0, gulps: 0, spits: 0, spitHits: 0, kegs: 0, bySource: {}, kills: {} };
  const ev = sim.events;
  ev.on('strikeHit', () => stats.hits++);
  ev.on('strikeSwing', () => stats.taps++);
  ev.on('guardBlock', (e) => { stats.blocks++; if (e.perfect) stats.perfect++; });
  ev.on('rupture', () => stats.ruptures++);
  ev.on('grabLatch', () => stats.grabs++);
  ev.on('gulp', () => stats.gulps++);
  ev.on('spit', () => stats.spits++);
  ev.on('spitHit', () => stats.spitHits++);
  ev.on('kegBlast', () => stats.kegs++);
  ev.on('shipKilled', (e) => { stats.kills[e.method] = (stats.kills[e.method] || 0) + 1; });
  ev.on('harpoonAttach', () => stats.harpooned++);
  ev.on('playerHit', (e) => { stats.bySource[e.source] = (stats.bySource[e.source] || 0) + e.amount; if (e.source === 'bite') stats.bites++; });

  class Bot {
    constructor(o = {}) {
      this.skill = o.skill ?? 0.6; this.depth = o.depth ?? 11; this.pref = o.pref;
      this.t = 0; this.think = 0; this.strikeT = 0; this.goal = new V(); this.aim = new V(); this.noise = new V();
      this.fleeing = false; this.mashT = 0; this.blockT = 0; this.dodgeT = 0; this.mode = ''; this.modes = {}; this.grabT = 0; this.sprintUp = 0;
    }
    turn(dt) {
      const rig = sim.rig, c = rig.camera.position;
      const dx = this.aim.x + this.noise.x - c.x, dy = this.aim.y + this.noise.y - c.y, dz = this.aim.z + this.noise.z - c.z;
      const yaw = Math.atan2(dx, dz), pitch = Math.max(-1.2, Math.min(1.1, Math.atan2(dy, Math.hypot(dx, dz))));
      let e = yaw - rig.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
      const m = (4 + 4 * this.skill) * dt;
      rig.yaw += Math.max(-m, Math.min(m, e * Math.min(1, dt * 10)));
      rig.pitch += Math.max(-m, Math.min(m, (pitch - rig.pitch) * Math.min(1, dt * 10)));
      this.off = Math.hypot(e, pitch - rig.pitch);
    }
    step(dt) {
      while (tapQ.length) input.drive(tapQ.pop(), false);
      const b = sim.kraken.body, v = sim.vitals;
      if (game.state === 'draft') {
        for (const a of [...held]) press(a, false);
        const pref = this.pref ?? ['limbs', 'mantle', 'chitin', 'well', 'suckers', 'jet'];
        const cards = [...document.querySelectorAll('.cards button b')].map((x) => x.textContent);
        const names = { limbs: 'Crushing Limbs', mantle: 'Titan Mantle', chitin: 'Chitin Guard', well: 'Abyssal Wellspring', suckers: 'Iron Suckers', jet: 'Jet Siphon' };
        let i = pref.map((p) => cards.indexOf(names[p])).find((k) => k >= 0) ?? 0;
        if (v.hearts < 2 && document.querySelector('.rest').style.display !== 'none') document.querySelector('.rest').click();
        else document.querySelectorAll('.cards button')[i]?.click();
        return;
      }
      if (game.state !== 'playing' && game.state !== 'cleared') { for (const a of [...held]) press(a, false); return; }
      this.t += dt; this.think -= dt; this.strikeT -= dt; this.mashT -= dt; this.dodgeT -= dt; this.grabT -= dt;
      if (v.dead) { for (const a of [...held]) press(a, false); return; }
      if (this.think <= 0) {
        this.think = 0.22 - 0.1 * this.skill;
        this.noise.set((Math.random() - 0.5) * 4 * (1.2 - this.skill), (Math.random() - 0.5) * 3 * (1.2 - this.skill), (Math.random() - 0.5) * 4 * (1.2 - this.skill));
        this.decide(b, v);
      }
      this.act(dt, b, v);
      this.turn(dt);
      this.modes[this.mode] = (this.modes[this.mode] || 0) + dt;
    }
    decide(b, v) {
      const foes = [...sim.fleet.ships.filter((s) => s.alive), ...sim.mosas.list.filter((m) => m.alive)];
      if (v.hp < v.max * (0.3 + 0.1 * this.skill)) this.fleeing = true;
      if (v.hp > v.max * 0.72) this.fleeing = false;
      let best = null, cost = 1e9;
      for (const f of foes) {
        const mosa = !!f.jaws;
        let c = f.pos.distanceTo(b.pos) + (mosa ? -25 : 0) + (f === this.target ? -25 : 0) + (f.hp / f.maxHp) * 15;
        if (!mosa && f.cls.boss) c += 30;
        if (c < cost) { cost = c; best = f; }
      }
      this.target = best;
      // Incoming fire within a second or so.
      this.danger = 0;
      for (const s of sim.shots.live) if (!s.reflected && s.pos.distanceTo(b.pos) < 34 + 10 * this.skill) this.danger++;
      const { maw } = sim;
      if (this.danger && maw.ready && !this.fleeing && !sim.grab.holding && !sim.rupture.charging && this.off < 0.5 && Math.random() < 0.5 * this.skill) tap('maw');
      else if (this.danger && !maw.busy && Math.random() < 0.25 + 0.6 * this.skill) this.blockT = 0.55;
      if (maw.loaded && !maw.busy && best && !best.jaws && this.off < 0.16 && best.pos.distanceTo(b.pos) < 100) tap('maw');
      for (const h of sim.harpoons.threats()) if ((h.state === 'fly' || (h.state === 'warn' && h.t > 0.95)) && this.dodgeT <= 0 && Math.random() < 0.3 + 0.5 * this.skill) { this.dodgeT = 0.8; tap('dodge'); }
    }
    act(dt, b, v) {
      const t = this.target;
      const near = (r) => sim.fleet.ships.filter((s) => s.alive && s.pos.distanceTo(b.pos) < r).length + sim.mosas.list.filter((m) => m.alive && m.pos.distanceTo(b.pos) < r).length;
      this.blockT -= dt;
      let up = 0, fwd = 0, side = 0, sprint = false;
      if (sim.harpoons.attached && this.mashT <= 0) { this.mashT = 0.16; tap('interact'); fwd = -1; }
      if (this.fleeing) {
        this.mode = 'heal';
        up = b.depth < 26 ? -1 : 0;
        this.goal.set(18, -30, -34);
        this.aim.copy(this.goal);
        fwd = this.goal.distanceTo(b.pos) > 14 ? 1 : 0; sprint = b.depth < 20;
        if (sim.grab.holding) tap('grab');
      } else if (!t) {
        this.mode = 'idle'; this.aim.set(0, -14, 0); up = b.depth > 16 ? 1 : -1; fwd = Math.hypot(b.pos.x, b.pos.z) > 40 ? 1 : 0;
      } else {
        const mosa = !!t.jaws;
        const d = t.pos.distanceTo(b.pos), flat = Math.hypot(t.pos.x - b.pos.x, t.pos.z - b.pos.z);
        this.aim.copy(t.pos); if (!mosa) this.aim.y -= 1;
        // Red kegs first, when there are any in reach.
        if (!mosa && t.kegs.length && flat < 34 && this.skill > 0.4) sim.powder.at(t.kegs[0], this.aim);
        if (sim.grab.holding) {
          const w = sim.grab.what;
          if (w.kind === 'ship' && w.ref.cls.id === 'sloop') { this.mode = 'drown'; up = -1; }
          else if (w.kind === 'ship') { this.mode = 'crush'; if (this.mashT <= 0) { this.mashT = 0.4; tap('interact'); } up = -0; }
          else if (w.kind === 'mosa') { this.mode = 'crush'; if (this.mashT <= 0) { this.mashT = 0.4; tap('interact'); } }
          else if (w.kind === 'crew') { tap('interact'); }
          else { this.mode = 'throw'; if (this.off < 0.12) tap('strike'); }
        } else if (flat > 34) {
          this.mode = 'approach'; fwd = 1; sprint = d > 60;
          up = mosa ? Math.sign(t.pos.y - b.pos.y) * (Math.abs(t.pos.y - b.pos.y) > 6 ? 1 : 0) : b.depth < this.depth + 1 ? -1 : b.depth > this.depth + 7 ? 1 : 0;
        } else {
          this.mode = 'fight';
          const wantDepth = mosa ? sim.kraken.body.seaY - t.pos.y : this.depth;
          up = b.depth < wantDepth - 3 ? -1 : b.depth > wantDepth + 3 ? 1 : 0;
          fwd = flat > 17 ? 1 : flat < 9 ? -1 : 0;
          side = Math.sin(this.t * 0.7) > 0 ? 1 : -1;
          const charge = sim.rupture.charging;
          const crowd = near(36);
          if (!charge && ((v.energy > 60 && crowd >= 2) || (v.energy > 96 && crowd >= 1)) && !sim.grab.busy) press('rupture', true);
          if (charge && (sim.rupture.level > 0.97 || sim.rupture.level >= sim.rupture.ceiling - 0.02 || (this.danger > 2 && sim.rupture.level > 0.35))) press('rupture', false);
          if (!charge && held.has('rupture') && !sim.rupture.ready) press('rupture', false);
          if (!charge && this.off < 0.3) {
            const c = sim.grab.candidate;
            if (this.grabT <= 0 && c && (c.kind === 'ship' ? c.ref.cls.id === 'sloop' || (c.ref.hp < c.ref.maxHp * 0.5 && c.ref.cls.id === 'brig') : c.kind === 'mosa' || (c.kind === 'crew' && v.hp < v.max * 0.7) || (c.kind === 'debris' && c.ref.kind === 'keg'))) { this.grabT = 4; tap('grab'); }
            else if (this.strikeT <= 0 && this.blockT <= 0) {
              const wait = mosa && t.state !== 'windup' && t.state !== 'charge' && t.state !== 'stunned' && d > 26;
              if (!wait) { this.strikeT = 0.34 + 0.2 * (1 - this.skill); tap('strike'); }
            }
          }
        }
      }
      if (this.mode !== 'fight' && held.has('rupture')) press('rupture', false);
      press('block', this.blockT > 0 && !sim.rupture.charging && !sim.grab.holding);
      press('forward', fwd > 0); press('back', fwd < 0); press('right', side > 0); press('left', side < 0);
      press('up', up > 0); press('down', up < 0); press('sprint', sprint);
    }
  }
  K.stats = stats;
  K.bot = (o) => new Bot(o);
  /** Play until the wave ends, the run ends, or `limit` game seconds pass. */
  K.play = (bot, limit, until) => {
    const t0 = performance.now(), dt = 1 / 60;
    let t = 0, worst = 0;
    for (; t < limit; t += dt) {
      bot.step(dt);
      const a = performance.now();
      game.frame(dt, false);
      worst = Math.max(worst, performance.now() - a);
      if (until && until()) break;
      if (performance.now() - t0 > (K.budget ?? 45000)) break;
    }
    return { t: +t.toFixed(1), wall: Math.round(performance.now() - t0), worst: +worst.toFixed(1) };
  };
})();
