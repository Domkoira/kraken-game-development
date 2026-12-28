# KRAKEN: Terror of the Deep

A third-person sea-monster brawler for the browser. You are the Kraken. Pirates have found your waters, and they have brought cannons, harpoons and a Mosasaurus on a chain. Ten waves, a flagship, then an endless hunt for as long as your hearts hold out.

Built with TypeScript, Three.js and Vite. Every model, texture, animation, sound and note of music is generated in code when the game loads; the only asset files are three open-licensed typefaces.

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer (20.19 and later releases of version 20 also work), and a desktop browser with WebGL 2, a mouse and a keyboard.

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
| **Left mouse** | Strike. Hurls whatever you hold |
| **Right mouse** | Seize a ship, beast, pirate or loose object; again to let go |
| **Q** (hold) | Raise your arms to block. Raise them just before impact for a perfect block |
| **F** (hold, release) | Charge and release the Abyssal Rupture |
| **G** | Open your maw to swallow incoming shot; again to spit it back at the ship you are facing |
| **E** | Crush a held hull, devour a held pirate, or fight a harpoon rope |
| **R**, Tab or middle mouse | Lock your gaze on a target |
| **Mouse wheel** | Camera distance |
| **H** | Show or hide the controls while playing |
| **Esc** or **P** | Pause |

C is the main dive key because browsers close the tab on Ctrl+W and do not let a page prevent it. In full screen Chrome and Edge hand Ctrl over, so it is safe there. If a browser refuses to capture the mouse, move the pointer to the edge of the window to turn.

## How to survive

- **Hide.** Lookouts lose you when you go deep; the eye beside your hearts closes. The next blow from hiding lands far harder, and the keel is the softest part of any ship.
- **Drown them.** Hold a ship and look down to drag it under. Look up to lift a cutter out of the sea, then throw it at a friend. Crews hack at your grip, so do not dawdle.
- **Take ships apart.** Aim at masts to cripple a ship, at guns to silence it. Rock it, tip it or blow something up on it and the crew go tumbling; whoever slides over the rail is yours. Big ships rolled on their side fight their way back up, unless they were already beaten.
- **Block late.** Holding the guard soaks up most of a volley until it tires. A perfect block sends the ball back, feeds your energy and strengthens your next blow.
- **Swallow their iron.** A G beside a ship's mark means its guns are lit and your throat is ready. Face it and open your maw. It pulls in cannonballs from about 17 metres, mortar shells and sinking kegs too, and holds three. They glow in your belly for as long as you like. Spit them back and they fly fast, bend toward their mark and burst when they land. Then the throat needs nine seconds to cool, or two and a half if you opened it for nothing. While it is open you cannot block, and shots from behind still hurt.
- **Light their powder.** Some ships carry red kegs on deck. A strike, a returned shot, a Rupture or a thrown wreck sets them off, and one sets off the next. Or pluck a keg from the deck and throw it at somebody else. Kegs tear loose and float if you tip the ship far enough.
- **Mind the red line.** It shows where a harpoon is about to fly. If one holds you, swim away hard, dodge, hammer E, or strike along the rope to cut it.
- **Meet the charge.** A Mosasaurus coils before it rushes. Strike it head on or block it perfectly and it floats stunned, ready to be seized.
- **Heal.** Rest unseen in the deep, or eat a pirate. Each cleared wave offers an evolution, or a lost heart back instead. So does defeat: retry the wave that ended your hunt and you choose one more evolution first, for half your score. A boss that beat you comes back only half mended, and never stronger than the time before.

Your hunt is saved at the start of every wave. Difficulty (timid, bold or ruthless), volume, mouse speed, camera distance, screen shake and graphics quality are under Settings. On *Automatic*, graphics quality follows your frame rate.

## Versions

This is the original game, as it was on 27 December 2026. A large overhaul of the creature, its physics and the pirates followed a day later, but its physics misbehave in play. Development therefore goes on from the original. The overhaul is kept whole in [its own commit](https://github.com/Domkoira/kraken-game-development/tree/856be41625fadcd05e3b7bb3c229e45e93a045ff), so that its good parts can be brought back one at a time.

## Project layout

```
src/
  main.ts, game.ts   boot, main loop, game states (title, play, pause, draft, defeat, victory)
  sim.ts             the world of a hunt: owns every system and the order they run in
  player/            tentacle physics and poses, the Kraken's body, model and swimming
  combat/            aiming, strikes, grabbing, guard, maw, Rupture, health and energy
  enemies/           rigid-body ships and their captains, crews and their ragdolls, powder kegs, cannon fire, harpoons, Mosasaurus
  systems/           waves, evolutions, score, tutorial hints
  world/             waves, ocean surface, sky, weather, sea floor, rocks, wrecks, wildlife
  render/            shared water shading, generated textures, post-processing, quality control
  fx/  audio/  ui/   particles and debris, synthesised sound and music, HUD and menus
  camera/  core/     camera rig; input, settings, events, maths
tests/
  play.cjs           plays the game through real key presses and clicks and checks every mechanic
  bot.js             the automated player used for long runs
```

Ships, waves and evolutions are described as data. A ship's size, guns, crew and temperament are an entry in `src/enemies/shipClasses.ts`, from which its hull and rigging are built; the waves are a list in `src/systems/director.ts`; the evolutions are a table in `src/systems/upgrades.ts`.

The waves are one mathematical function shared by the physics and the shaders, so ships float on exactly the water you see. Ships are rigid bodies held up by eight float points that can flood, which is why they list, capsize and go down differently every time.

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

They serve the game themselves, so nothing else has to be running. Name suites to run only those, for example `npm test -- grab harpoon`. The suites are `movement`, `strike`, `grab`, `block`, `swallow`, `powder`, `pirates`, `rupture`, `harpoon`, `mosasaur`, `body`, `menus`, `loop`, `ending` and `soak`. Set `KRAKEN_URL` to test a copy that is already being served, such as the build under `npm run preview`.

Add `?debug` to the address to get the running game as `K` in the browser console. For example, `K.game.jump(7, { limbs: 2 })` goes straight to wave 7.

## Credits

Typefaces, all under the SIL Open Font License (texts in `src/assets/fonts`): Grenze Gotisch, Alegreya Sans and Alegreya Sans SC. Rendering by [Three.js](https://threejs.org) (MIT).
