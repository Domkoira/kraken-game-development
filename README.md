# KRAKEN: Terror of the Deep

You are the Kraken: eight arms, thirty metres of reach, and the weight of two ships. Pirates have found your waters, and they have brought cannons, harpoons and something older than either. Ten waves, a flagship, then an endless hunt for as long as your hearts hold out.

It is a third-person action game for the browser, built around what a body like that can do to things. There are few attacks and many ways to use them. Your arms are physical objects: a slow push shoves a hull aside and a fast one staves it in, whatever you seize has weight, and almost anything can be thrown at almost anything else.

Built with TypeScript, Three.js and Vite. Every model, texture, animation, sound and note of music is generated in code when the game loads; the only asset files are three open-licensed typefaces.

## Run it

Just want to play? The zip comes with a finished build: double-click `dist/index.html`.

To run it from source you need [Node.js](https://nodejs.org) 22.12 or newer (20.19 and later releases of version 20 also work), and a desktop browser with WebGL 2, a mouse and a keyboard.

```bash
npm install
npm run dev
```

Then open <http://localhost:5173>.

To make the finished version:

```bash
npm run build
```

This writes a single file, `dist/index.html`, with everything inside it. Open it from disk or put it on any web host. Nothing else needs to go with it, and it makes no network requests.

## Controls

| Input | Action |
| --- | --- |
| **Mouse** | Look and aim. The camera turns freely of the body |
| **W A S D** | Swim. Forward follows your gaze, so look down to dive |
| **Space** / **C** (or Ctrl) | Rise / dive. Leave the water fast enough and you breach |
| **Shift** | Surge |
| **X**, or double-tap a direction | Dodge, with a moment of safety |
| **Left mouse** | Strike. With something in your arms: throw it |
| **Left mouse, held** | Steer an arm with your gaze: push, sweep, whip |
| **Right mouse** | Seize what the brackets mark, or snatch a shot out of the air. Aimed at nothing: let go |
| **E** | With something in your arms: crush it, rip out a mast, drive two things together, devour. On a harpoon rope: break free. Beside a slain Mosasaurus: tear out its heart |
| **Q** (hold) | Raise your arms to block. Raise them just before impact for a perfect block |
| **F** (hold, release) | Charge and release the Abyssal Rupture |
| **G** | Open your maw to swallow incoming shot; again to spit it back at the ship you are facing |
| **R**, Tab or middle mouse | Lock your gaze on a target |
| **Mouse wheel** | Camera distance |
| **H** | Show or hide the controls while playing |
| **Esc** or **P** | Pause |

C is the main dive key because browsers close the tab on Ctrl+W and do not let a page prevent it. In full screen Chrome and Edge hand Ctrl over, so it is safe there. If a browser refuses to capture the mouse, move the pointer to the edge of the window to turn.

## How to hunt

**Be where they are not looking.** Lookouts only see so far down; the eye beside your hearts closes when they lose you. Better still, lie still against sand, rock or a wreck: your skin takes on its colours and pattern within a couple of seconds, and nothing that hunts by eye, Mosasaurs included, finds you until it is almost on top of you. The disguise lasts a few seconds after you leave, long enough to come up under a keel. The first blow from hiding lands far harder, and the keel is the softest part of any ship.

**Use your arms as arms.** Keep the left button down after a strike and that arm goes where you look. Swing it hard across a deck and it sweeps the crew into the sea; lean it against a hull and it pushes. How hard it hits depends on nothing but how fast it is moving and what it meets.

**Seize things.** Ships, Mosasaurs, pirates, masts, cannons and powder kegs still aboard, barrels, wreckage, and the boulders, anchors and old guns that lie on the sea bed. You have arms for several at once. What you hold swings after your gaze with all its weight, stops shot that hits it, and can be thrown. Water slows a throw; air does not.

**Take ships apart.**
- Look up to lift a light ship out of the sea, then hurl it at a friend, or slam it against a rock. Cutters are light enough from the start; bigger ones need stronger suckers.
- Look down, or dive, and you haul her over by the rail until she capsizes or goes under.
- Look at a mast of the ship you hold and press E to tear it out. It makes a fine club. Or hold two ships and drive one into the other.
- Aim at masts to cripple a ship and at guns to silence it. Crews hack at your grip, so do not dawdle.
- A ship that is lost breaks open, floods, lists, comes apart and goes under in four to nine seconds, the bigger the slower. Leave it, or use it.

**Take her captain.** Every ship has one, the tall figure at the wheel. Strike him down or pluck him off the deck, and she drifts with nobody in charge until he climbs back aboard. If he does not, she never sails as well again.

**Turn their iron.**
- Holding the guard soaks up most of a volley until it tires. A perfect block sends the ball back, feeds your energy and strengthens your next blow.
- Or snatch it: as a shot or harpoon comes in, a ring closes round it. Press the right button when the ring turns bright and an arm takes it out of the air, yours to throw. Pull on a caught harpoon and the ship at the other end comes with it.
- Or swallow it. A G beside a ship's mark means its guns are lit and your throat is ready. Face it and open your maw. It pulls in cannonballs from about 17 metres, mortar shells and sinking kegs too, and holds three. Spit them back and they fly fast, bend toward their mark and burst when they land. Then the throat needs nine seconds to cool, or two and a half if you opened it for nothing. While it is open you cannot block, and shots from behind still hurt.

**Light their powder.** Some ships carry red kegs on deck. A strike, a returned shot, a Rupture or a thrown wreck sets them off, and one sets off the next. Or pluck a keg from the deck and throw it at somebody else. Kegs tear loose and float if you tip the ship far enough.

**Mind the red line.** It shows where a harpoon is about to fly. If one holds you, swim away hard, dodge, hammer E, or strike along the rope to cut it.

**Hunt the hunter.** A Mosasaurus patrols, stalks you, circles, hides below and charges. It coils before it rushes: strike it head on or block it perfectly and it floats stunned. Seize it and your arms close round it one after another while it tears them off again. Crush it, or swing it into a hull or a rock before it is free. Then tear out its heart and eat it: that mends one of yours. If it was the last to fall, the wave waits for you while the heart still beats.

**Heal.** Rest unseen in the deep, or eat a pirate. Each cleared wave offers an evolution, or a lost heart back instead. So does defeat: retry the wave that ended your hunt and you choose one more evolution first, for half your score. A boss that beat you comes back only half mended, and never stronger than the time before.

Your hunt is saved at the start of every wave. Set how the pirates are (timid, bold or ruthless) under Settings. Ruthless crews are harder, and look it: black hulls, torn sails, bone and iron. Volume, mouse speed, camera distance, screen shake and graphics quality are there too. On *Automatic*, graphics quality follows your frame rate.

## Project layout

```
src/
  main.ts, game.ts   boot, main loop, game states (title, play, pause, draft, defeat, victory)
  sim.ts             the world of a hunt: owns every system and the order they run in
  player/            tentacle physics and poses, the Kraken's body, model, swimming and instincts
  combat/            aiming, strikes, the steered arm, everything that can be held, guard, maw, Rupture, health
  enemies/           rigid-body ships and their captains, crews and their ragdolls, what lookouts know, cannon fire, harpoons, wreckage, Mosasaurus
  systems/           waves, evolutions, score, tutorial hints
  world/             waves, ocean surface, sky, weather, sea floor, rocks, wrecks, wildlife, camouflage
  render/            shared water shading, generated textures, post-processing, quality control
  fx/  audio/  ui/   particles and debris, synthesised sound and music, HUD and menus
  camera/  core/     camera rig; input, settings, events, maths
tests/
  play.cjs           plays the game through real key presses and clicks and checks every mechanic
  scenes.cjs         staged scenes for it: ships thrown, rolled and sunk, boulders, caught shot, wrestling, men in the sea, camouflage, instincts
  bot.js             the automated player used for long runs
  strict.js          makes every sum that graphics cards may disagree about show up in the picture, for the `card` suite
```

Ships, waves and evolutions are described as data. A ship's size, guns, crew and temperament are an entry in `src/enemies/shipClasses.ts`, from which its hull and rigging are built; the waves are a list in `src/systems/director.ts`; the evolutions are a table in `src/systems/upgrades.ts`.

The waves are one mathematical function shared by the physics and the shaders, so ships float on exactly the water you see. Ships are rigid bodies held up by eight float points that can flood, which is why they list, capsize and go down differently every time. A hull that breaks becomes two bodies.

One set of rules decides what a blow does (`src/core/impact.ts`): the speed of whatever arrives, its mass, the angle, and what it hits. An arm, a thrown boulder, a swung Mosasaurus and a ship dropped on another ship all go through it. Each arm is a chain of its own with a state of its own (idle, reaching, holding, wrapping, dragging, swinging, throwing, blocking and so on), and bends round hulls and rocks instead of passing through them (`src/combat/contact.ts`).

Left alone, the Kraken behaves like an animal (`src/player/instinct.ts`): the eyes follow whatever matters most, idle arms feel their way over rocks, hulls and swimmers, it flinches from what is about to hit it, and its posture shows whether it is hunting, hiding or hurt. None of that ever takes an arm or a turn away from you.

Pirates are ragdolls: thirteen points joined by bones with limits at every joint, solved in the space of the deck they are on, so a man thrown against a rail, mast or gun on a rolling ship comes to rest against it and gets up again if he can. The code is in `src/enemies/ragdoll.ts`, the decks they fall about on in `src/enemies/deckPlan.ts`.

## Tests

The play-tests need Playwright, which is not installed by default:

```bash
npm install --no-save playwright
```

```bash
npx playwright install chromium
```

```bash
npm test
```

They serve the game themselves, so nothing else has to be running. Name suites to run only those, for example `npm test -- grab harpoon`. The suites are `movement`, `strike`, `grab`, `block`, `swallow`, `powder`, `pirates`, `rupture`, `harpoon`, `mosasaur`, `steer`, `ships`, `floor`, `catching`, `wrestle`, `sea`, `veil`, `alive`, `body`, `menus`, `loop`, `ending`, `soak` and `card`. Every run rolls the same dice; set `SEED` to a number for different ones. Set `KRAKEN_URL` to test a copy that is already being served, such as the build under `npm run preview`.

Add `?debug` to the address to get the running game as `K` in the browser console. For example, `K.game.jump(7, { limbs: 2 })` goes straight to wave 7.

## Credits

Typefaces, all under the SIL Open Font License (texts in `src/assets/fonts`): Grenze Gotisch, Alegreya Sans and Alegreya Sans SC. Rendering by [Three.js](https://threejs.org) (MIT).
