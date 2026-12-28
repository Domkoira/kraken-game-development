import './styles/main.css';
import { Input } from './core/input';
import { rng, vrng } from './core/math';
import { loadSettings } from './core/settings';
import { Game } from './game';
import { Pipeline, PROFILES } from './render/pipeline';
import { Sim } from './sim';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const boot = document.getElementById('boot')!;
const bar = boot.querySelector('i')!;
const note = boot.querySelector('p')!;

/** Let the browser paint between heavy steps, so the bar really moves. */
const breathe = (): Promise<void> => new Promise((r) => setTimeout(r, 16));

async function start(): Promise<void> {
  const progress = (k: number): void => void (bar.style.transform = `scaleX(${k.toFixed(3)})`);
  await breathe();
  const settings = loadSettings();
  const query = new URLSearchParams(location.search);
  const pipe = new Pipeline(canvas);
  pipe.setProfile(PROFILES[settings.quality === 'auto' ? 'high' : settings.quality]);
  progress(0.12);
  await breathe();
  const sim = new Sim(pipe);
  progress(0.42);
  await breathe();
  const input = new Input(canvas);
  const game = new Game(pipe, sim, input, settings, document.getElementById('ui')!);
  const resize = (): void => {
    const w = window.innerWidth, h = window.innerHeight;
    pipe.resize(w, h);
    sim.rig.camera.aspect = w / h;
    sim.rig.camera.updateProjectionMatrix();
    game.resized();
  };
  window.addEventListener('resize', resize);
  resize();
  const quiet = query.has('manual');
  if (!quiet) await game.audio.prepare((k) => progress(0.42 + 0.33 * k));
  game.boot();
  progress(0.8);
  await breathe();
  await game.warm();
  progress(1);
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  boot.classList.add('off');
  setTimeout(() => boot.remove(), 900);

  let last = performance.now();
  const loop = (now: number): void => {
    requestAnimationFrame(loop);
    const dt = (now - last) / 1000;
    last = now;
    game.frame(dt);
  };
  if (!quiet) requestAnimationFrame(loop);
  // Play-test handle: `?manual` stops the clock so a script can drive frames itself.
  if (quiet || query.has('debug')) {
    Object.assign(window, {
      K: {
        game, sim, input, settings, pipe,
        // `shift` runs the same scene with other luck.
        shift: 0,
        seed(n: number) {
          rng.seed(n + this.shift * 1009);
          vrng.seed(n + 500 + this.shift * 7919);
        },
        frame: (dt: number, draw = true) => game.frame(dt, draw),
        run: (s: number, dt = 1 / 60) => {
          for (let t = 0; t < s; t += dt) game.frame(dt, false);
        },
      },
    });
  }
}

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  note.textContent = 'The graphics driver stopped. Reload the page to return; your last wave is saved.';
  boot.classList.remove('off');
  document.body.append(boot);
});

start().catch((e: unknown) => {
  console.error(e);
  bar.parentElement!.remove();
  note.textContent = 'Kraken needs WebGL 2 and could not start it. Try a current version of Chrome, Edge, Firefox or Safari with hardware acceleration switched on.';
});
