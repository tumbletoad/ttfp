# TT Fireplace

Open the fire in a browser with WebGPU. The whole fireplace fits in one file, `index.html`, with no runtime dependencies.

Start with the [build instructions](#build) below. See the [Web changelog](CHANGELOG.md) for recent changes and the [release guide](../docs/releases.md) for versioning and packaging. The CPU edition has its own [terminal guide](../terminal/README.md).

Gas rises through the spaces between the logs in a shallow 3D volume. The wood and coals that feed the flames also block the flow. Each step the renderer looks through twelve layers of gas, stopping at the wood. It keeps two depths where a log cuts across a cell so individual pixels can see the flame in front of the log or behind its edge.

## Build

Start at the repository root with Node.js 22 and npm.

```
cd web
npm ci
npm run build          # dist/index.html, minified
npm run build:readable # the same, not minified
npm run build:dev      # readable, with GPU timing on
npm run check          # type check
npm run check:wgsl -- --offline  # validate shaders without a browser
npm test               # unit tests that need no GPU
```

## Run locally

```
npm run serve          # builds, then serves http://localhost:8080/
```

You can also open `dist/index.html` from disk in a browser with WebGPU. It works offline.

Select the version under **Hearth settings** to open the [Web release notes](CHANGELOG.md) on GitHub in a new tab. [Preview](https://tumbletoad.github.io/ttfp/) also shows a short commit ID. A dot on Settings means an update is ready. Choose **Refresh** to load it or **Later** to keep watching. Refreshing starts a new fire and resets settings on Preview.

While visible, the hosted page checks a small `version.txt` on its own site every 15 minutes, or every two minutes on Preview. A downloaded copy makes no update requests.

## Tend the fire

Move the pointer to the top of the window or tap the hearth to show the tiles. **Settings** has its own tile in the corner. A small mark at the top shows where they are. They leave again when you move away or tap the hearth once more. After a touch they stay for eight seconds, and each use starts that time again. With the thermometer or a tool out, a tap on the hearth works there. Then a menu button at the top right brings the tiles. On a phone the wood, water, fuel, blowtorch and fireworks take the lower row, closest to your thumb.

Press **Log**, **Split** or **Twig** and one piece drops on the fire. Press again for the next. Choose a tool with its tile or number key and press again to put it away. The page lists its controls under **Settings → Shortcuts**.

| Key | Action |
|---|---|
| 1, 2, 3 | **Move** a piece without dragging, **Chop** a log in two or **Remove** wood |
| 4, 5, 6 | Choose a **Log**, **Split** or **Twig** to place |
| 7, 8, 9 | Choose **Water**, **Fuel** or the **Blowtorch** |
| C | Choose **Fireworks**. N and Shift+N change the kind |
| 0 | Take the **Thermometer** out, then show its heat map, then put it away |
| T | The same round with only the readings, without the instrument |
| G, K, X, W, F, B | The same as 1, 2, 3, 7, 8 and 9 |
| A | Add a piece of the last kind you chose, or a firework while that tool is out |
| R | Light a fresh fire |
| Shift+R | Switch to the previous pile |
| I | Toggle the heat map |
| U | With the thermometer on, switch °C and °F |
| H, ? | Open or close Settings, or open the shortcuts |
| S, O | Full screen or small window, where the browser offers them |
| M | Toggle the meter |
| V | Turn sound on or off, including in the small window |
| P | Pause for a photo or resume. While paused, press **.** for the next frame |
| Tab | Reach the tiles, then **Settings**. The arrows move between tiles |
| Escape | Close Settings, cancel a placement or a drag, stop sweeping, put away a tool, then the thermometer |

The keys, except I and U, also act while Settings is open.

### Sound

Sound starts on at 50% volume. Some browsers wait for a tap, click or key press before playing. To keep the fire quiet, tap **Mute** when it first appears on a touch screen, choose the speaker or press **V**. The speaker and **V** also turn sound back on.

Set **Volume** in **Settings → Fire**. On a touch screen, tap the slider or drag it sideways and lift your finger to set the level. Swiping up or down scrolls the panel. Zero mutes the fire. Turning sound back on restores your last volume. The page remembers both choices when the browser allows it. A preview starts fresh on reload.

Listen as a twig lands on the coals, a log rolls against another or water strikes hot wood. The sound follows the fire into the small window. It falls silent when you pause or hide the window showing the fire.

### Wood

Fresh wood has to dry and heat up before it flames. A twig catches quickly, a split burns longer and a whole log lasts longest. Place it where the coals or a burning neighbour can heat it.

- **Add.** Click or tap the **Log**, **Split** or **Twig** tile to drop one on the pile, as often as you like. Press A for another of the last kind, a log at first. To choose the spot, drag the piece from its tile. Or press 4, 5 or 6, press anywhere on the hearth, move the piece and release. Press Escape to cancel, or drop a dragged piece back on its tile.
- **Move.** Drag a log, near one end to turn it. Tap it for a nudge. Let go while it moves to throw it. A heavy piece follows your hand more slowly, other logs can block it, and wood that loses its support can tumble.
- **Turn.** While you hold a log, scroll to turn it end over end around the spot you picked. Past the first half turn its ends swing in depth as well. Scroll back to retrace the turn.
- **Closer or farther.** Use the side wheel, or hold Shift and scroll for fine steps. Right or down brings the log closer. From then on a sideways drag no longer turns it.
- **Two fingers.** Hold the wood with one finger and put a second on the hearth. Twist to turn the log, spread to pull it closer or pinch to push it back. With **Remove**, **Chop** or a spray tool, a second finger before the first has acted calls it off and keeps the tool, so you can pinch without losing wood.
- **Move without dragging.** Choose **Move**, tap a piece to lift it, then tap where to set it down. Tap another piece to keep going.
- **Chop.** Choose **Chop** and slide along a log. The gold line shows the cut and stops short of either end. Release to chop, or use the arrows and press Enter. Escape cancels. The two pieces keep the heat and fuel from their part of the log. You can move them separately or chop a long piece again.
- **Remove.** Middle-click a piece, or drop it on the **Remove** tile, which stays in sight while you drag. Passing over the tile does nothing. Drag with the middle button, or choose **Remove** and drag, to clear a path. A finger removes on release or as it drags. A log that you drag, drop or throw more than halfway out of the picture fades away. One that slides on the hearth can go until less than a third remains in view.

**Move**, **Chop** and **Remove** stay selected after each use. The pointer shows the tool beside the spot it will act on. When switching back to the keyboard, press Enter or Space to reveal a hidden sight before using the tool. Choose another tool, press the same tile or key again, or press Escape to put it away. On a touch screen you can also tap **×** beside the tool name.

Escape cancels a drag and restores the pile, except for wood that already left the picture. Letting go where you started does the same if you have not used the wheel. Escape also stops a sweep, but what you swept away stays out.

To build a tower, lay each log across two supports and let it settle before you add the next. As the wood burns through, a long span can snap under the weight above it or break on impact. The pieces keep burning and can split again.

### Water, fuel, blowtorch and air

Choose a tool, hold on the hearth and move to aim. The tool stays selected until you put it away. A piece in front shields the wood behind it.

- **Water** comes in as a hard stream and breaks into a crown of drops where it lands. It throws the flames aside and raises steam from hot wood and coals. Then it runs down the bark and drips onto the wood or coals below. A short press leaves cold wood dark, wet and slow to catch for about 20 seconds. Hot wood dries sooner.
- **Fuel** arrives in a slow lob, spatters and clings. It runs down more slowly than water and drips too. On hot wood it flares as it lands and keeps burning for several seconds. On cold wood it waits for a flame or strong heat close by. Then the fire runs along the trail until the fuel is gone.
- The **blowtorch** drives the flames before it and lights cold wood at a touch. Stay on one spot to heat it white, throw sparks and draw more gas from the wood. The spot cools slowly after you let go.

A tap gives a short burst.

Sweep the mouse through a flame to bend it briefly. With a finger or pen, start in open air and swipe through the flame.

Tap the pale ash on the coals to brush a little aside. Hold there to blow. The coals glow up, shed their ash and throw a few sparks. Drag along the bed to take the breath with you. On a dying fire this can bring back coals that still glow, enough to light a fresh twig. Coals that have gone out stay cold.

### Fireworks

Choose **Fireworks** and press anywhere in the hearth to lay one. Press again for the next. It comes to rest beside the first. Drag to carry it and let go while you move to throw it. The tiles at the bottom show the nine kinds and mark the one in hand. They fade while you leave them alone and still take a press.

| Kind | What it does |
|---|---|
| **Small cracker** | A sharp bang. The paper gives way on one side and throws a ragged spray of orange sparks, a different one every time |
| **Big cracker** | A short white flash and a deep report. It kicks up coals and moves logs two to three times as far as a small one |
| **Cracker string** | Forty small ones that make the string jump, then a last loud one |
| **Spinner** | Winds up, lifts out of the wood and loops over the flames in three colors. Several steer clear of each other |
| **Fountain** | A tall spray that changes color twice and ends in a crackle |
| **Rocket** | Rises on a trail of sparks and opens in a flower |
| **Cake box** | Singles, crossing pairs that crackle, then a row of flowers and three gold willows |
| **Roman candle** | One glowing star after another in changing colors. The last star splits into up to six lights that drift back down |
| **Peacock** | Golden feathers that open like a fan, from one side to the other and back. Then the whole tail at once, with a colored eye on every feather |

- **Lighting.** Every piece lands unlit. Its fuse catches from burning wood, live coals, burning fuel, the blowtorch or another firework, after a second or so in the heat. A cracker lights a dry fuse right beside it at once. The stone in front of the coals is too cool, so a piece waits there for as long as you like. Point the blowtorch at it when you are ready.
- **Water** puts out a burning fuse and leaves it damp for a few seconds. It does not stop a show that has begun.
- **Choosing.** Scroll over the hearth, press N or Shift+N, or pick a kind in the row. The page remembers your last one.
- **Moving and clearing.** With no tool out, drag a waiting piece to another spot. **Remove** takes it away.
- **Flashes.** When several fireworks go off together, the glow changes more gradually and blasts push the flames less. Flashes can still be bright, especially in a narrow window. Take care if you are sensitive to flashing light.
- **Each other.** A small cracker tosses light pieces that lie beside it and only rocks a cake. A big one throws them farther. One you throw knocks others along, farther when it is heavy or fast. One you lay down leaves the rest where they are.
- **The wood.** A blast moves nearby logs a few centimeters. Logs farther away hardly stir. When crackers go off in quick succession, each one after the first gives the wood a gentler push. A long row can still rearrange the pile, and big ones can push a log out of a narrow hearth.

The hearth holds twenty pieces at a time. Unlit ones survive a reload. Their sounds follow the volume, the speaker and pause like the rest of the fire.

### Keyboard and remote

Choose wood, a tool, **Move** or **Remove** and aim with the arrows. Hold Shift for larger steps. Press Enter or Space to place a piece, or to lift one and put it down. A gold ring shows where you can pick up wood. Keep the key down and move to spray or sweep a path. If no key event arrives for five seconds, the stream stops in case the keyboard lost the release. In Settings, the left and right arrows switch tabs when a tab has focus.

On a remote, press an arrow or OK to focus the last tile you used, **Log** at first. Left and Right move along the tiles to **Settings**. Down returns to the fire. In Settings, Up and Down move between rows, Left and Right change a choice and OK toggles a switch. To close Settings, press Up from its tabs, then OK. While you aim, hold Up to reach the top of the fire, then press Up again to focus ×. OK there puts away the tool, and Down returns to aiming. With the thermometer, Up focuses its buttons instead, and once more Up its tile. After sweeping one piece the focus is on × as well. With **Fireworks**, OK lays a piece where you aim. Hold Down past the bottom of the fire to reach the row of kinds, choose with Left and Right, and press OK or Up to aim again.

### Thermometer

Choose the **Thermometer** tile or press 0. Again shows the heat map, and once more puts it away. Aim with the mouse, a finger or the arrows. Click or tap the fire, or press Enter, to hold the spot. Do it again to release it. A finger can also drag the spot along, and it holds where you lift. While you aim, you do not move wood or stir the air.

Hold a spot and you can use the other tools as always. The thermometer keeps measuring there. On your way to a button, the aim goes back to where the mouse last held still.

The keys on the instrument switch °C and °F, toggle the heat map, and put the instrument aside with the arrow. The readings then stay at the bottom of the window. On a touch screen × next to them turns the thermometer off. T goes straight to them, and 0 brings the instrument back with the same view and spot.

Where the spot would lie behind them, the instrument or the readings move aside or up. The spot stays where it is. A window without room for the instrument, such as 320 by 480, shows only the readings. The tile still goes round digits, heat map and off.

- **Log** shows the wood's temperature at that spot, blended along the grain between three sections. The fuel left and the condition describe the section under the dot. Fresh wood is moist until it dries, and spraying water makes the surface wet.
- **Spent log** shows the last temperature of a burned-out piece where it still stands. Where a block has dropped, the probe reads what lies behind it.
- **Embers** estimates the temperature of the coal you point at.
- **Peak gas** is the hottest gas along the line of sight, up to four times a second. Over open air it takes the large digits. Hold still and the display smooths the flicker over about a second. The model assumes room air at 300 K and limits the gas to 1690 K. At a log's edge it can include some gas behind the wood. Dashes mean no reading.

Press I to see the heat across the fire. Cold wood is blue. As it heats, it turns violet, red, orange and then pale yellow. The map shows wood and coals through the flames and elsewhere the hottest gas along the line of sight. Pieces that have burned out leave it right away, also while they still fall apart in the fire. The scale at the left gives the temperature of each color, and its white line marks the large reading.

### Settings

Open **Settings** with H or the sliders tile. **Fire** holds the tending, the flames, a Calm, Gentle or Brisk airflow and the wood. A closed group shows what it is set to. **Display** holds the window, brightness and interface size. The size covers the tiles, hints, readings, meter and settings as one, and leaves the fire as it is. A larger size lays them out as the same zoom in the browser would, and the two multiply. In a small window each part stops growing where it would no longer fit. Its **Quality and frame rate** group folds out those two and the meter. On a touch screen you can also zoom the settings with two fingers. Two fingers on the fire then zoom back, and with no tool out one finger moves the view.

- **Brightness.** Choose **Dim** for a dark room or **Bright** to see into the shadows. **Normal** restores the original light. The choice carries over to photos and later visits. The controls and heat map stay the same.
- **Keep the screen on.** While the fire burns in sight, the page asks the browser to keep the display on. Five minutes after the last flame it lets the display sleep. The browser may decline, for example to save the battery, and the page asks again at your next click or key. Safari waits for your first tap or key.
- **Full screen** (S) fills the screen. Press S again or Escape to return. An iPhone does not offer this to web pages.
- **Small window** (O) floats the fire above your other windows while you use another tab or program. It only shows the fire. To tend it, close the window, press O again or choose **Bring the fire back** in the tab. Chrome and Edge offer this on a computer.

A choice that the browser does not offer is hidden.

Press **P** or choose the pause button at the top of **Settings** to hold the fire still. **Next frame** or the period key advances the fire and its wood timer by 1/60 of a second. **Save photo** downloads the frame as a PNG at the current drawing size without the controls. While paused the screen can sleep. Choose **Resume**, press P again or press Escape to continue.

### Earlier piles and reloads

After starting a new fire, choose **Previous pile** in **Settings → Fire** or press Shift+R to bring the wood and coals back. Each pile keeps its heated area, airflow, chimney, sparks, the kind of wood that A lays, **Automatic** or **Manual** and time left on the timer. Your current **Flames** and other tending choices still apply. Going back also saves that pile's **Automatic** or **Manual** for your next fire. Your other saved choices stay as they are.

The tab saves its pile whenever you leave or hide it. After a reload, a tab the browser put away or a graphics failure, the wood lies as you left it, as burned and as hot as it was, and the flames catch again within seconds. Time away does not count. After a crash you get the pile from the last time you hid the tab, or a fresh fire. Only the active pile survives a reload.

A new tab, a new version of the page or an address with a `seed` starts its own fire. So does every reload where the browser refuses to store data, for example because you block cookies.

The tab recognizes a page by its Web package version and a fingerprint of the built page. A commit that changes only the terminal edition leaves this identity intact. A recording also includes the source commit, marked `-dirty` for local Web changes or `unknown` when Git is unavailable.

### Keeping the fire going

Choose **Automatic** or **Manual** in **Settings → Fire**.

- **Automatic** adds wood as the pile burns down. You can still add, move or remove any piece. It counts how much unburned wood can still catch, so a cold log in a corner counts less than one on the coals, and it waits after you move wood. Open **Wood and timer** to choose the size of the fire and which wood to add. **Clear spent wood** retires nearly spent pieces once they go dim, lie in front of the coals or crowd the pile. A burned-out piece cracks into blocks of glowing charcoal that drop into the coals. When other wood still rests on it, it gives way at once.
- **Manual** leaves tending to you. The coals cool as the fire dies back, the edges first. A small patch in the middle stays hot enough to start again. Start there with a twig, add a split as it catches, then lay on a log and leave room around it for air. In a typical desktop window, two logs every eight minutes or so can keep a small fire going.

**A fire that ends by itself.** Choose a time under **Timer** in **Wood and timer**. The group shows the minutes left, rounded up. When it reads **Timer ended**, no more wood goes on and the fire burns out. That takes up to about 10 minutes at High, 20 at Normal, 60 at Low and two hours at Smoulder. Press R, or switch to Manual and back, for another round. The next visit starts with the timer **Off** again.

**Your own fire.** Under **Manual**, choose **Start with embers** for bare coals. **Twig** is then chosen, so press A to add the first one. Or choose **Start a log cabin** for pairs of splits laid crosswise, with room for flames to rise through the middle. Both replace the pile. Reloading the tab keeps even an empty bed.

**An empty hearth.** Clearing the hearth by hand pauses new deliveries and lets the coals cool. Add a piece, switch from Manual back to Automatic or light a fresh fire to start again. The pause also holds when a wider window shows wood that lay outside the picture.

**Flames** sets how hard the wood burns. **Smoulder** leaves glowing wood and coals with a rare flame. **Low** is a quiet fire of small flames that uses its wood slowly. **High** doubles the gas from the wood, and Automatic lays more to keep up. The change shows within seconds.

In **Fire**, open **Shape and sparks** to change the fire as it burns.

- **Heated area** sets how far the bed heats the wood. It appears when the window has room for extra wood on each side. Choose **Center**, then **Fresh fire** to start on a narrower bed. Narrowing a live fire leaves the wood in place, and hot ends can keep burning beyond the new edges.
- **Chimney opening** changes the pull of the air. A narrow opening draws flames up and in. A wide one lets them rise across the hearth.
- **Sparks** sets how often glowing flecks fly up. A first visit starts with **Few** or **Many**. Choose **Off** to let the last ones die away.

The seed sets airflow, chimney and sparks, and the panel shows the range each one is in. Choose a range, also the one already shown, to keep it for fresh fires and later visits. **Reset flames, air and sparks** restores Normal flames, a spread of 0.9 and this seed's airflow, chimney and sparks. An address with a seed uses that seed's values and the usual spread, but keeps your Flames. An explicit setting in the address wins at startup. The next fresh fire uses your saved choices again.

### Speed and quality

The browser remembers your tending choices, the flames, frame rate, quality, interface size, the meter and whether to keep the screen on.

- **Frame rate.** By default the page draws every frame the browser offers. At 72, 75, 90 or 144 Hz it follows the display. Near 120, 180, 240 Hz or higher multiples of 60 Hz, it draws at 60 fps to save work while keeping an even rhythm. Choose **30 fps** or **60 fps** to set a limit yourself. The solver still steps at 60 Hz and the renderer blends between steps. The panel shows the rate in use. Choose the display's default again to clear your choice.
- **Quality.** **Auto** targets a mean GPU time of 70% of the draw period. On battery it targets 25%, so on a laptop or phone the picture may get softer until you plug it in. That share has not been tried on a real battery yet. Only Chromium browsers tell the page about the battery. **Match display** counts a rate below 60 Hz as 60. Where the browser cannot time the GPU, Auto starts at the best level, keeps it and the panel says so. **High**, **Medium** and **Low** fix the level.
- **What Auto remembers.** It starts one level above the last level it saved. It saves a step down at once, and a better level only after that level has held for a while. So a slower computer does not stutter its way down on every visit, and detail lost to a passing load comes back.
- **Over bare coals** the moving air shows only in the slow drift of their glow, so it is solved and lit every fourth step, which about halves the GPU time. Auto still lowers the quality when it has to, but does not raise it on that saving alone, because the next log needs it.
- **After a graphics failure** the page can reload up to twice at lower quality and stays there for the whole visit, even if you choose a higher setting. After a minute of live fire, the next visit can use your preferred quality again.
- **The meter** shows frames per second, then JavaScript and GPU milliseconds per frame. It leaves out GPU time where the browser cannot measure it. In a narrow window it gives way while the tiles or Settings are open.

### Address

URL parameters, all optional:

| Parameter | Does |
|---|---|
| `seed=N` | starts with the same logs and drawn settings at the same window size |
| `burn`, `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1. Normal flames are a `burn` of 0.6 |
| `grid=ROWS` | rows of the light projection, rounded to a multiple of 64 with a minimum of 128. The page reduces this to fit device limits |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `fps=30`, `fps=60`, `fps=uncapped` | choose 30 fps, 60 fps or Match display for this visit only |
| `quality=Q` | `auto`, `high`, `medium` or `low` for this visit; not stored |
| `brightness=B` | `dim`, `normal` or `bright` for this visit only |
| `meter=on`, `meter=off` | the meter for this visit; not stored. With the meter on, a fixed quality times its passes too |
| `budget=MS` | most GPU milliseconds per frame under Auto, to keep a laptop cool; no effect where the browser cannot time the GPU |
| `timing` | GPU timestamp queries, where the browser has them |
| `profile`, `profile=split` | times every stage of the step and the frame, on the GPU and the CPU, for `record`; see below |
| `stutter=1` | on Preview only: checks for stutter for 30 seconds; see [Check for stutter on a phone](#check-for-stutter-on-a-phone) |

`grid` or `scale` turns off the automatic quality steps.

To compare two fires, match the seed, the five fire parameters, the window size and the saved tending choices. Set `quality`, `fps` and `meter` in the address, with a fixed quality, because Auto can change levels during a run. Keep the pointer off the page. A record tracks changes to tending choices and fire parameters in Settings, but not gestures. It lists any restriction on the requested quality among its errors. `fire.opening` says whether the fire began as `stack`, `embers`, `cabin` or `restored`, and each `relight` event names the new opening, the key and the fire parameters.

## Grids and captures

`ttfp.size` and the states in `ttfp.record(seconds)` report `solver: "3d"`. At 1440 × 900 pixels and high quality the grids have the following dimensions, including room for gas on either side of the picture.

| Field | Size in cells | Contents |
|---|---|---|
| `grid` | 768 × 384 | Light, heat and motion projected toward the viewer |
| `volume` | 384 × 192 × 12 | Heat, fuel, soot and combustion |
| `flow` | 192 × 96 × 12 | Air velocity and pressure |

`slices` counts layers through the depth. The solver advances once per 1/60 second, so the record's `fire.substeps` is 1. `ttfp.size.gas` also gives the dimensions of `volume`. Changing grids carries the gas, flow and wood heat to the new cells at the same physical positions.

For a frame after 12 seconds of fire, open the file with `?seed=17&still=1`, wait for `window.ttfp?.ready`, then call `await ttfp.run(12)` and `await ttfp.capture()`. The capture returns the canvas width, height, RGBA bytes and the tending settings for that frame. Pass a fraction from 0 to 1 to `capture` to see the blend from the preceding step to the latest one.

`readFront()` returns the full projection. Its `gas` holds four half floats for each cell: peak heat, flow to the right, flow up and burning. `lightRows(start, end)` reads visible light from row `start` up to, but excluding, row `end`. Give it at least one row, all within the grid.

Use `?still=1` and keep the view and grid fixed for `flameTop(seconds, every)`. It advances the fire for the requested time and samples every 0.1 s by default. It rounds each reading to the nearest solver step, samples at most once per step and takes the last reading at the end.

## Host

Serve `dist/index.html` over HTTPS on any static host. You can put it at any path. It needs no special headers.

## Check and measure

The build embeds `sound.mp3` in the page. It holds short clips generated with OpenAI Sound, edited and packed into a single mono recording. Web Audio decodes it after the first frame, once the browser allows playback. The mixer in `src/sound.ts` places the clips in stereo from the burning wood, air, collisions and tool contacts. While sound is on, `src/bursts.ts` also reads the spark counts and positions asynchronously. The fire keeps stepping if a read is late.

Opening the fireworks for the first time prepares them while you choose. `src/clips.ts` works out their sounds in a thread of its own, which ends when it is done. A browser without such threads does the same work in between frames. `Fire.rehearse` burns two of every kind out of sight on a copy of the pile, so the browser has learned that code before the first real ones go off. Neither changes the fire. The build puts the code of the thread into the page as text.

Run `npm run build` first. The tools that open the page use headless Chrome or Edge, with no visible window.

After changing a shader, run `npm run check:wgsl` as well as the offline check. Naga can miss a `textureSample` call in a branch that only some pixels take. Open the page to check bindings and device limits.

```
npm run check:wgsl                       # compile every shader, print errors
npm run check:wgsl -- --offline          # validate readable and minified WGSL with Naga, without a browser
npm run check:batching                   # build and compare the fields and a blended frame at one to four steps per draw
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
node tools/capture.mjs --loop 4 --record --seconds 10 --extra "&quality=high"  # the page's own loop first, recorded
node tools/controls.mjs                  # drive the tiles, settings and keys by mouse, touch, keyboard and remote
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/profile-check.mjs --runs 5    # the profiler's stages against the passes they split, in turns
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&draft=0.8"   # repeating patterns in the flames
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` picks the browser, else `CHROME`, else Chrome where it usually is, and on Windows Edge after it, the same order for every tool; `tools/chrome.mjs` holds those places and the flags a system needs to give WebGPU its GPU (on Linux, Vulkan). `local-frames/` is not tracked.

To measure in a real window, use the [benchmark harness](../bench/README.md).

`npm run bench` records the page's own loop at high quality, without a frame rate cap, and prints the short form that `ttfp.bench(seconds)` returns. To measure the page as a user gets it, call `await ttfp.record(seconds)` in the page. It watches the loop from its next frame and changes nothing in it. `src/record.ts` describes every field of the `Recording` it returns. A pause ends a running record with a `pause` event, and makes a running `ttfp.bench` reject the incomplete measurement. GPU times are there when the page times its passes: under Auto, with `budget`, with `timing`, or with the meter on. Chrome rounds them, to 2^16 ns in Chrome 159, unless it runs with `--enable-webgpu-developer-features`; `gpu.quantumNs` says how coarse they were.

A GPU may run passes side by side, so their spans can add up to more than the frame took. A frame's GPU time, `gpuMs`, is the time some pass of it ran. The meter shows it, and the governor judges it. Each pass also has its own time (`own`): every instant of the frame is shared evenly among the passes running at it, so the own times add up to `gpuMs`. An own time is the fairer cost where passes overlap, and still an even share, not a measure of which pass used the GPU.

With `profile` in the address, `record` times each stage of the step and the frame on its own, in `gpu.stages`.

- The volume solver has four stages: fuel supply (`front/feed`), combustion and transport (`front/gas`), air movement (`front/flow`) and the pressure solve (`front/pressure`).
- A change in size, spread, grid or wood shows as an `event/` pass in the next frame, also without `profile`.
- Where the browser can write timestamps between the commands of a pass (`chromium-experimental-timestamp-query-inside-passes`, in Chrome with `--enable-unsafe-webgpu`), the passes stay as they are. Elsewhere, or with `profile=split`, each stage of a compute pass becomes a pass of its own. Render passes stay whole, since ending one and loading it again changes its cost on a tiled GPU. `profile.unavailable` names the draws whose time is then in their pass's.
- `profile.cpu` holds the CPU's stages during the record and `profile.startup` those of the page's start. Where the GPU cannot be timed, `profile.gpuUnavailable` says why.
- Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) so its clock steps 5 µs, not 100. `clock.stepMs` says which.

`tools/profile-check.mjs` checks the profiler: it alternates plain runs and runs under `profile`, and for each number of solver steps compares each pass with the sum of its stages over the fully timed frames, as spans and as own times, and the frame's `gpuMs` on both sides. A number of steps that only one side has is named, not compared.

### Check for stutter on a phone

Preview can time its own frames on the phone. The result stays on the page and is not stored or sent.

1. Open [Preview with `stutter=1`](https://tumbletoad.github.io/ttfp/?stutter=1). The first check starts by itself.
2. Tend the fire or leave it alone for 30 seconds. Keep the page in front, and note when you add wood or use a tool.
3. If a tool or the thermometer is in hand, put it away.
4. Tap **Show stutter check** at the bottom left and take a screenshot.
5. Close the result. When the fire stutters later on, tap **Check again**. **Hide** removes the check until you reload.

A reload lights a fresh fire on Preview. **Check again** measures the fire you have.

A gap is the time between two drawn frames. It is long when it lasts more than 30 ms, or 45 ms at 30 fps, and the browser took over 1.75 times its usual wait to offer a frame in it. Long gaps up to a second apart form a cluster. The result shows the cluster with the most gaps first, then those with the longest gaps, at most three in all. For each it gives the drawn frame before the longest gap and the nearest change of quality level, canvas size, frame rate or fire within a second. Level 0 is the best.

Keep these limits in mind:

- The facts show what happened around a gap, not what caused it. The check does not know when you add wood or use a tool.
- A fire that is slow all the time has few long gaps. Look at the median.
- A short burst can leave the median and the p95 as they were. Look at the clusters.
- **JavaScript** covers the step and the draw of a frame, not other work of the page or the browser.
- The check adds a little work of its own to each frame. Time in a hidden tab is left out.
