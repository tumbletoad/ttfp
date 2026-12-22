# TTFP for the browser

Open the fire in a browser with WebGPU. The whole fireplace fits in one file, `index.html`, with no runtime dependencies.

Gas rises through the spaces between the logs in a shallow 3D volume. The wood and coals that feed the flames also block the flow. Each step the renderer looks through twelve layers of gas, stopping at the wood. It keeps two depths where a log cuts across a cell so individual pixels can see the flame in front of the log or behind its edge. Nearby flames cast their color on the bark, floor and back wall. Where the copper salt burns, look for a blue edge on the wood and a green glow higher up.

## Build

Tested with Node.js 22.19.

```
cd web
npm ci
npm run build          # dist/index.html, minified
npm run build:readable # the same, not minified
npm run build:dev      # readable, with GPU timing on
npm run check          # type check
npm test               # unit tests that need no GPU
```

## Run locally

```
npm run serve          # builds, then serves http://localhost:8080/
```

You can also open `dist/index.html` from disk in a browser with WebGPU. It works offline.

## Tend the fire

Move the pointer or tap the hearth to show **Tend the fire**, **Add** and **Settings**. Tab reaches all three. Sweep the mouse through a flame to bend it briefly. With a finger or pen, start in open air and swipe through the flames. The starting point matters. Drag from a log to move it or from bare coals to blow on them.

Open **Tend the fire** and choose **Log**, **Split**, **Twig** or **Cone**, or press **1**, **2**, **3** or **4**. Press anywhere on the hearth to hold the piece there. You can turn it with the wheel before moving it. Release to place it.

To lay several pieces of the same kind, choose **Keep placing** or press the same number twice. Tap each spot or aim with the arrows and press Enter for each piece. If a piece lands badly, press **Z** and try another spot. Tap the × or press Escape to go back to moving the pile.

**Add** remembers your choice, starting with a log. Press **A**, tap **Add** or focus it and press Enter to lay that kind of wood on the pile. Drag from **Add** to place another piece yourself.

Choose **Water** (W), **Fuel** (F), **Blowtorch** (B) or **Copper** (C) from **Tend the fire**. Hold on the hearth and move the pointer or your finger to aim. Water cools the flames and leaves wood damp. Fuel gives a hot patch a short flare. The blowtorch can light cold wood. Copper salt colors the flames that rise through it, blue at the base and green at the tips. A pinch lasts about a minute and changes nothing else about the fire. A piece in front shields the wood behind it.

With the keyboard, choose wood, a tool or **Sweep** and aim with the arrows. Hold Shift for larger steps. Press Enter or Space to place one piece or use the tool. Keep the key down and move with the arrows to spray or sweep a path. Release to stop. If no key event arrives for five seconds, the stream stops in case the keyboard lost the release. Water, fuel, the blowtorch and copper stay selected until you choose another action, press the same shortcut again or press Escape.

With a remote, press an arrow or Enter to focus **Add**. Go left for **Tend the fire** or right for **Settings**. Press Enter to open a menu. In Settings, use Up and Down to move between rows, Left and Right to change a choice and Enter to toggle a switch. Press Up from the tabs or the first row of wood, then Enter to close the menu.

While aiming with the remote, hold Up to reach the top of the fire. Release and press Up again to focus ×. Press Enter to put the tool away or turn off the thermometer, or Down to keep aiming. Escape also backs out.

With **Sweep**, tap OK to remove one piece. Focus moves to ×. Press Down to aim again at the same spot or OK to finish and focus **Add**. Holding OK and moving with the arrows still ends the sweep on release.

Tap the pale ash on the coals to brush a little aside. The powder settles back over time. Hold the pointer or a finger there to blow. The coals glow up, shed their ash and throw a few sparks. Drag along the bed to take the breath with you. On a dying fire this can bring back coals that still glow, enough to light a fresh twig. Coals that have gone out stay cold.

Tap a log to nudge it or drag it to move it. Let go while the log still moves to throw it. Drag near one end to turn it. A heavy piece takes longer to follow your hand. Pull a support sideways and the wood above can tumble into the gap. While you drag a log, **Add** becomes **Remove**. Drop it there to take it out. Press Escape to cancel a drag and restore the pile. Wood that already left the picture stays gone. If you haven't used the wheel, you can also let go where you started.

To move wood without dragging, choose **Move** or press **G**. Tap a piece to lift it, then tap where to set it down. If you drag the piece instead, it follows your hand as usual. With a keyboard or remote, aim with the arrows. A gold ring shows when you can pick up wood. Press Enter to lift it. Move it with the arrows, then press Enter again to let go. Other logs can block the way. Press Escape or choose × to cancel.

While **Move** holds the wood, tap the curved arrows to turn it. The lines inside the arrows show the angle you are aiming for. **Farther** pushes it toward the back and **Nearer** brings it forward. The dot shows the depth you are aiming for. On a keyboard use **[** and **]** to turn, **−** and **+** for depth. On a remote reach × as above, go left or right to a button, then press OK. Press Down to aim again.

Middle-click a piece to take it out at once. Keep the middle button down and drag across more wood to clear a path. You can also open **Tend the fire**, choose **Sweep** and drag with a finger or the main button. Release to finish. Escape stops a sweep and leaves the pieces already removed out of the fire.

Choose **Chop** or press **K** to cut a long log into shorter pieces. Aim along the wood. The gold line shows the cut and stops short of either end. Release your finger or mouse button to chop, or use the arrows and press Enter. Press Escape before letting go to cancel. The two pieces keep the heat and fuel from their part of the log. You can move them separately or chop a long piece again.

Choose **Roast** or press **Y** to hold a marshmallow over the fire. It follows the mouse, stays just above your finger or moves with the arrows. The stick turns by itself. Low over the coals, clear of the flames, it turns golden in about half a minute. In the flames it browns before the middle melts and soon catches fire. A quick swing puts it out, and so does a tap. Tap it or press Enter to eat it. The label says how it turned out, and a fresh one follows. Press Escape or choose × to put it away.

Press **Y** again or choose **Chestnuts** to swap it for an iron pan with seven chestnuts, each with a cross cut in its shell. Hold the pan low over the coals. Move it quickly back and forth, or hold Shift with the arrows, to make them hop and turn over. Left alone they burn on the side that lies on the iron. As they cook, the cuts burst open. Low over the coals they are soft after about a minute and a half, where real ones take a quarter of an hour or more. Higher up takes longer and gives you more time to catch them. Click or press Enter to eat the best one, or tap the one you want with a finger. An empty pan fills again.

Choose **Burn a letter** or press **N** to write a few lines and hold them to the fire. The sheet hangs from your hand and follows the mouse, your finger or the arrows. Low in the flames it scorches, catches and burns upward. When the fire comes near your hand it lets go. Tap the letter or press Enter to toss it onto the wood sooner. Press Escape or choose × to put a fresh letter away. The page never sends what you write and forgets it when you close the sheet or burn it. A photo, a clip or a small preview of the fire shows the letter as long as it is in the picture.

To undo a change you made to the wood, press **Z**, **Ctrl+Z** or **⌘Z**, or choose **Settings → Fire → Undo**. You can step back through the last twelve changes. A whole sweep counts as one change. This restores the wood, fuel and coals from before the change, including any pieces that fell. It also undoes any burning or feeding since then. The flames and moving air continue. Your settings and timer stay in effect.

To put the pile back as it was just before undoing, choose **Redo** or press **Shift+Z**, **Ctrl+Y**, **Ctrl+Shift+Z** or **⌘⇧Z**. The numbers next to Undo and Redo show how many changes you can step through in each direction. Adding, nudging, moving, cutting or removing wood clears Redo. Spraying and blowing leave both lists alone. A new fire or a reload clears both.

While you hold a log with the mouse, scroll up or down to turn it end over end around the spot you picked. Keep scrolling past the first half turn to swing the ends in depth as well. Scroll back to retrace the turn or stop a fast spin.

Use the side wheel to move it in depth, or hold Shift and scroll for finer adjustments. Right or down brings it closer. Left or up pushes it back. Setting the depth also stops sideways drags from turning the log. Other logs can block the move. This also works when dragging a new piece from **Add**.

On a touch screen, hold the wood with one finger. Put a second finger on the hearth and twist to turn the piece around the first finger. Spread your fingers to pull it closer or pinch to push it back. Lift the second finger to keep dragging. Lift the first to let go.

An end can swing out of view while you turn a log in place. You can turn it back or pull it in. If you drag or release it more than halfway out of the picture, the part still in view fades away. The same happens when a log flies or falls past halfway. A log sliding on the hearth can go a little farther, until less than a third remains in view.

Turn on **Thermometer** in Settings or press T. Aim with the mouse, a finger or the arrow keys. Click to pin or release the crosshair. On a touch screen, tap or drag to set its position. You can also use **Pin**, switch °C and °F with U, and close with Escape. While you aim you can inspect a log without moving it or stirring the air.

Choose **Map** or press **I** with the thermometer on to see the heat across the fire. Cold wood is blue. As it heats, it turns violet, red, orange and then pale yellow. The map shows solid wood and coals through the flames, even when the light hides them. Elsewhere it shows the hottest gas along the line of sight. The colors follow the heat immediately, so the gas can change faster than the number at the crosshair. Pieces that have already burned out and are fading away leave the map right away.

Choose **Air** or press **D** to follow the air over the fire or the map. Longer arrows show faster air, up to 2 m/s. Pin a spot to see its direction and speed in meters per second. Like the sparks, the arrows follow a blend of the currents along the line of sight, with more weight on hotter gas. They keep their size when you look closer, so you see finer currents. The reading at the crosshair can differ from an arrow nearby.

On a remote, go to the top, press Up again, move left from × to **Air** or **Map** and press OK. Press Down to aim again. Photos and clips show the view you choose. Turning off the thermometer returns to the ordinary fire.

The coals cool where the fire dies back. With automatic feeding off, the edges go dark first. A small patch in the middle stays hot enough to start again. Move a fresh piece close to it or use **Add**.

The thermometer samples the simulation up to four times a second. **Log** shows the local wood temperature, blended along the grain between three sections. **Fuel** shows how much of the original fuel remains in the third you point at. Check both ends of a log before moving it. Fresh wood starts moist. Look for fine wisps of steam as the exposed wood dries. It reads **burning** when it releases gas. A splash of water makes the surface read **wet** until it dries off.

**Spent log** shows the last temperature of a burned-out piece for the first half of the time it takes to fall apart, then the probe reads what lies behind it. **Embers** estimates the temperature of the coal you point at. **Peak gas** samples the hottest gas along the line of sight. Hold the probe still and the display smooths the flicker over about a second. Moving it gives a fresh reading. At a log edge it can include some gas behind the wood. The model assumes room air at 300 K and limits the gas to 1690 K. A dash means no reading.

Open **Settings** with H, the sliders button or a double-click in open air. In **Fire**, choose how high the flames burn and Calm, Gentle or Brisk airflow, switch on the thermometer, add wood or light a fresh fire. Fresh wood needs time to dry and heat up before it flames. A twig catches quickly, a split burns longer and a whole log lasts longest. A pine cone catches like a twig, flames up almost like a split and is gone in about five minutes. It is too short to chop, and Automatic never adds one. Each section gives off less gas as it runs out of fuel. To grow the fire, place fresh wood where it can catch heat from the coals or a burning neighbour. **Display** holds quality, frame rate, fire speed, fire brightness, interface size, the performance meter and **Keep the screen on**. Interface size changes the controls and meter without resizing the fire. In a narrow window the meter sits below the buttons.

Choose **Display → Fire brightness → Dim** for a dark room or **Bright** to see more detail in the shadows. **Normal** restores the original light. The browser remembers your choice. It changes the exposure of the picture without changing the controls, the heat or the pace of the fire.

To see a spark take flight or a falling log bounce, press **,** for half speed, again for quarter speed and once more to return to normal. You can also choose **Display → Fire speed**. You can tend the fire and save a clip in slow motion. The wood lasts longer and tools act more slowly. A clip still lasts ten seconds and the timer for adding wood keeps real time. The speed lasts for this visit.

Scroll over the fire, pinch on a trackpad or press **+** to look closer, up to three times. The spot under the pointer stays where it is. The page draws the bark, the cracks and the veins in the coals anew at that size, so they stay sharp. On a touch screen put two fingers down together and spread them. Move both to slide along. Scroll sideways or hold Shift and scroll to do that with a mouse. You can tend the fire as usual from there. When you aim with the arrows, the picture follows. Scroll back, press **−** or press Escape to see the whole hearth again. **Settings → Display → View** has the same choice. While paused you can scroll or press **+** and **−** to frame your photo. A photo, a clip and the small window show what you see. The picture is drawn with at most the pixels of a 4K screen, so in a very large window a close look is softer.

Press **P** or choose **Pause for a photo** in Settings → Fire. The fire stops moving and burning wood. The timer for adding wood keeps counting. Tap **Next frame** or press **.** to advance by one sixtieth of a second. Hold either for slow motion. Let go to prepare a new photo of the moment you stopped on. You can only go forward.

**Save photo** downloads the picture as `hearth.png` at the current rendering resolution, without the controls, meter or thermometer. Choose **Resume**, press **P** again or press Escape to continue from that moment. The photo also holds its fire, the wood, the coals and the seed, in a part of the PNG that image viewers skip. Drop it on the page, choose **Light the fire in a photo** in Settings → Fire or **Open photo** while paused, and the same pile burns on. If the picture holds no fire or a damaged one, a message says so and your own fire stays. Programs that shrink or convert pictures remove that part. A photo keeps working in later versions of the page until the way a fire is saved changes. A pause ends a running `ttfp.record` with a `pause` event.

Press **V** or choose **Save a clip** in Settings → Fire for ten seconds of your fire as a video. The fire burns on meanwhile. The end melts into the moment before the start, so a player that repeats the clip shows no jump. Film a steady fire. If yours is still growing or dying down, each round starts back where the clip began. It holds the bare fire without the controls or sound, at thirty frames a second and up to 1920 by 1080 pixels. The file is `hearth.mp4`, about 10 MB. The button is missing in a browser that cannot encode H.264. Pausing, hiding the page or changing the shape of the window stops the clip.

While the fire burns in sight, the page asks the browser to keep the display from dimming or locking, as a video does. The lock ends when you pause, hide the tab, minimize the window or let the fire burn out. Turn off **Keep the screen on** to let the display sleep as usual. Safari waits for your first tap or key.

On a phone or tablet, switch on **Flames follow the tilt** in Settings → Fire. Turn the device a little and the flames and sparks keep rising to the real ceiling, up to about 34 degrees from the top of the picture. The wood stays put. Lay the device flat and the flames stand straight again. The page reads the motion sensor only while the switch is on, uses it for nothing else and sends it nowhere. An iPhone asks for your permission. If no angles arrive, the switch goes off again and a line below it says why. The switch needs a secure address, `https` or `localhost`.

Press **S** or tap the corners beside the × in Settings to fill the whole screen. Do it again or press Escape to return. An iPhone does not offer this to web pages, so the button is hidden there.

Press **O** or tap the small window beside it to float the fire above your other windows. Put it in a corner, drag it to the size you like and work on. The fire keeps burning there while you use another tab or program. Close the small window or press **O** again to bring the fire back. The small window only shows the fire. You tend it in the tab. Chrome and Edge offer this on a computer. Where a browser does not, the button is hidden.

**Shortcuts** lists the keys and the mouse and touch controls. Use the left and right arrow keys to switch tabs when a tab has focus.

| Key | Action |
|---|---|
| ? | Show the shortcuts |
| H | Open Settings |
| Escape | Close a menu, cancel placement, stop sweeping or see the whole hearth |
| 1, 2, 3, 4 | Choose a log, split, twig or pine cone to place |
| W, F, B, C | Choose water, fuel, the blowtorch or copper |
| X | Sweep wood away |
| K | Chop a log in two |
| G | Move a piece without dragging |
| Y | Roast a marshmallow, or chestnuts when you press it again |
| L | Light the pile after **Build before lighting** |
| N | Burn a letter |
| A | Add the selected kind of wood |
| R | Light a fresh fire |
| Shift + R | Switch back to the previous fire |
| P | Pause for a photo or resume |
| . | While paused, advance one frame or hold for slow motion |
| , | Cycle through half, quarter and normal speed while burning |
| V | Save a clip |
| M | Toggle the meter |
| +, − | Look closer or back away |
| S | Fill the screen or return to the window |
| T | Toggle the thermometer |
| Tab | Reach **Tend the fire**, **Add** and **Settings** |

The keys also act while Settings is open. With the thermometer open and the fire in focus, Enter or Space pins the crosshair.

To build a tower, lay each log across two supports and let it settle before adding the next. Logs can slide, tip and roll. Friction helps them stay put. As the wood burns through, a long span can snap under the weight above it or break on impact. The pieces keep burning and can split again.

### Bring back the previous fire

If you light a fresh fire by mistake, press **Shift + R** or choose **Settings → Fire → Previous fire**. This also works after starting with embers, a cabin or an unlit pile, or opening a saved fire or photo. Switch again to return to the fire you just left.

The wood, coals and fire settings come back as you left them. The flames build up again. Each fire keeps its own time to stop adding wood. The timer keeps counting while the pile waits. Your tending preferences still apply. Switching clears Undo and Redo. Only the last fire you left is kept, until you reload or close the tab.

### Save a fire for another evening

Open **Settings → Fire → Saved fires**, choose an empty place and select **Save this fire**. You can light other fires or close the tab. Pick a picture to see the piece count and the time you saved it. **Return to saved fire** brings back the wood, its remaining fuel, the hot coals and the flame and airflow settings. The flames build up again. Moving wood settles into place. The current tending choices and stop time stay in effect.

This browser keeps up to three fires for this site. It asks before you replace or forget one. Clearing site data removes them all. A private window may refuse storage or discard it when you leave. A recording marks a return with a `restore` event.

To come back to a favorite each evening, pick its picture and turn on **Start new visits with this fire**. The picture now says **Start**. Turning it on for another fire moves the choice. Turn it off, replace the picture or forget that fire to go back to a fresh stack. The saved fire stays as you left it, even as the copy burns.

### After a reload

The tab remembers its pile. After a reload, a tab the browser put away or a graphics failure, the wood lies where you left it, as burned and as hot as it was, and the flames catch again within seconds. Time away does not count. A returning tab takes priority over your chosen starting fire. A new tab or a new version uses your choice if it is still available. An address with `seed` or `still` skips both. Press **R** for a fresh stack without changing your choice.

### Keeping the fire going

Choose **Automatic** or **Manual** in **Settings → Fire**. The browser remembers the mode and the wood supply settings.

- **Automatic** adds wood as the pile burns down. You can still add, move or remove any piece. Open **Wood supply** to choose the size of the fire and which wood to add. The tender counts how much unburned wood can still catch, so a cold log in a corner counts less than one on the coals. It waits after you move wood. Enable **Clear spent wood** to retire nearly spent pieces once they go dim, lie in front of the coals or crowd the pile. A burned-out piece cracks into blocks of glowing charcoal that drop into the coals. When other wood still rests on it, it gives way at once. For a fire that ends by itself, choose a time under **Stop adding wood**. Nothing new goes on after that, the last logs burn down over about 10 to 20 minutes at normal speed and the coals go dark. Allow longer on Smoulder or in slow motion. The time goes with this fire, also through a reload. Choose **Never** or light a fresh fire to start feeding again.
- **Manual** leaves tending to you. The coals cool as the fire dies back. Start with a twig over the warm center, add a split as it catches, then lay on a log. As the flames dwindle, try adding a pair of logs over the center. Leave room around them for air. In a typical desktop window, two logs every eight minutes or so can keep a small fire going.

To build your own fire, choose **Manual**, then **Start with embers**. This replaces the pile with a fresh bed of glowing coals. Place the first twig yourself or press **3**, then **A**. Press **R** for a fresh stack of burning wood. The browser remembers Manual. A new visit starts with a stack unless you chose a saved fire or the tab resumes its last one.

To finish the pile before it starts burning, choose **Manual → Build before lighting**. This clears the hearth. The coals stay bright and the wood stays cool while you arrange it. The pieces still fall, roll and split. Put a twig near the center, stack wood over it and choose **Light the fire** or press **L**. The wood warms gradually. A thick log takes longer than a twig. Switching to Automatic or spraying Fuel or Blowtorch also starts heating the pile.

Save a photo or a favorite before lighting to try the same arrangement again. An unlit pile reopens in Manual. Reloading the tab keeps the pile unlit, or keeps it in Manual if you have since lit it by hand. Press **R** to return to a fresh stack with your usual feeding choice. Lighting clears both Undo and Redo.

For a square stack, choose **Manual → Start a log cabin fire**. Each pair of splits rests across the two below, leaving the middle open for the rising flames. The stack stays in the center if you widen the window. Remove a support to see the pieces above tip and settle.

A recording identifies the opening as `stack`, `embers`, `cabin` or `unlit` in `fire.opening` and in each `relight` event. The event also gives the fire parameters in `params`, including any choices kept from the previous fire. Lighting an `unlit` pile records `kindle` and the pile then burns on as `embers`.

Clearing the hearth by hand pauses new deliveries and lets the coals cool from the edges in. A few hot coals remain in the center. Add a piece, switch from Manual back to Automatic or light a fresh fire to start again.

**Flames** in **Fire** sets how hard the wood burns. **Smoulder** leaves glowing wood and coals with a rare flame, and a fire you build from embers does not grow into flames there. **Low** is a quiet fire of small flames that uses its wood slowly. **High** doubles the gas from the wood, and Automatic lays more to keep up.

Open **Flames and sparks** to change the rest of the fire as it burns.

- **Heated area** sets how far the bed heats the wood. Choose Center and light a fresh fire to start with a smaller pile. Narrowing the heat on a live fire leaves the logs in place. Hot wood can keep burning beyond the new edges.
- **Chimney opening** changes how the air draws the flames up. A narrow opening pulls them in toward the middle. A wide one lets them rise more freely across the hearth.
- **Cross draft** carries the flames and sparks to the left or right, as if you had opened a door beside the fire. Try Soft for a gentle lean or Strong for a steady pull. The logs stay put. Choose Off to leave the usual gusts alone.
- **Sparks** sets how often glowing flecks fly up. Off lets the last ones die away.

A fresh fire keeps your flame setting and uses your chosen heated area, or the usual width if you have no preference. A restored fire uses its own settings until you change them or light a fresh fire. The seed sets airflow, chimney and sparks unless you change them. Opening the panel shows each range and leaves exact values alone. The choices you change stay for the next fire and the next visit. **Reset flames and airflow** clears these choices and restores the usual width and this fire's own draw.

An address with a seed starts from that seed and the usual spread of 0.9, ignoring remembered fire controls. An explicit setting in the address always wins at startup. The address itself never changes your saved choices.

The browser remembers frame rate, quality, interface size, the meter and whether to keep the screen on. A reload resumes the pile with its own fire settings unless the address overrides them. Auto starts at the best level unless the browser is recovering from a graphics failure.

The meter shows frames per second, then JavaScript and GPU milliseconds per frame. It leaves out GPU time where the browser cannot measure it.

By default the page draws every frame the browser offers. When the measured refresh rate is close to a multiple of 60 Hz, such as 120 or 240 Hz, it caps at 60 to save work. At 75, 90 or 144 Hz it keeps the even rhythm of the display. The panel shows the rate in use. Choose **30 fps** to draw fewer frames. At any frame rate, the solver takes 60 steps per second of fire when the device can keep up. Half speed spreads these steps over two seconds and quarter speed over four. At 30 fps that usually means two steps per draw. At higher rates the renderer can blend between steps. The browser remembers your choice. Choosing the display's default again clears that override.

Quality "Auto" targets a mean GPU time of 70% of the draw period. At 30 fps it allows twice as much time per draw as at 60 fps, so it can keep more detail. When matching the display it counts rates below 60 Hz as 60 Hz. The page measures intervals between callbacks before applying the cap and keeps the shortest median until a resize or pause, so missed callbacks cannot raise the budget. Where the browser cannot time the GPU, Auto keeps the level it starts at and the panel says so. High, medium and low fix the level.

URL parameters, all optional:

| Parameter | Does |
|---|---|
| `seed=N` | starts with the same logs and drawn settings at the same window size |
| `burn`, `spread`, `draft`, `chimney`, `sparks` | start values, 0 to 1. Normal flames are a `burn` of 0.6 |
| `breeze` | 0 and 1 draw strongly left and right, 0.25 and 0.75 gently, 0.5 is off by default |
| `grid=ROWS` | rows of the light projection, rounded to a multiple of 64 with a minimum of 128. The page reduces this to fit device limits |
| `scale=S` | render scale of the canvas, 0.25 to 1 |
| `speed=0.25`, `speed=0.5`, `speed=1` | watch and tend the fire at quarter, half or normal speed |
| `fps=30`, `fps=60`, `fps=uncapped` | choose 30 fps, 60 fps or Match display for this visit only |
| `brightness=dim`, `brightness=normal`, `brightness=bright` | exposure for this visit only |
| `quality=Q` | `auto`, `high`, `medium` or `low` for this visit; not stored |
| `meter=on`, `meter=off` | the meter for this visit; not stored. With the meter on, a fixed quality times its passes too |
| `budget=MS` | most GPU milliseconds per frame under Auto, to keep a laptop cool; no effect where the browser cannot time the GPU |
| `timing` | GPU timestamp queries, where the browser has them |
| `profile`, `profile=split` | times every stage of the step and the frame, on the GPU and the CPU, for `record`; see below |

`grid` or `scale` turns off the automatic quality steps. Match the seed, the fire parameters, the quality, the window size and the saved tending choices when comparing fires. To compare runs, set `quality`, `fps` and `meter` in the address. Use a fixed quality because Auto can change levels during a run. Keep the pointer off the page. The record tracks changes to tending choices and fire parameters in Settings. It omits gestures. If the graphics device stops, the page can reload up to twice at lower quality. The limit stays in place for the whole visit, even if you choose a higher setting. After a minute of live fire, the next visit can use your preferred quality again. A `record` lists any restriction on the requested quality among its errors.

## Grids and captures

`ttfp.size` and the states in `ttfp.record(seconds)` report `solver: "3d"`. At 1440 × 900 pixels and high quality the grids have the following dimensions, including room for gas on either side of the picture.

| Field | Size in cells | Contents |
|---|---|---|
| `grid` | 768 × 384 | Light, heat and motion projected toward the viewer |
| `volume` | 384 × 192 × 12 | Heat, fuel, soot and combustion |
| `flow` | 192 × 96 × 12 | Air velocity and pressure |

`slices` counts layers through the depth. The solver advances once per 1/60 second, so the record's `fire.substeps` is 1. `ttfp.size.gas` also gives the dimensions of `volume`. Changing grids carries the gas, flow and wood heat to the new cells at the same physical positions.

For a frame after 12 seconds of fire, open the file with `?seed=17&still=1`, wait for `window.ttfp?.ready`, then call `await ttfp.run(12)` and `await ttfp.capture()`. The capture returns the canvas width, height, RGBA bytes and the tending settings for that frame. Pass a fraction from 0 to 1 to `capture` to see the blend from the preceding step to the latest one. `readFront()`, `lightRows()` and `flameTop()` measure the projection.

## Host

Serve `dist/index.html` over HTTPS on any static host. You can put it at any path. It needs no special headers.

## Check and measure

Run `npm run build` first. The tools that open the page use headless Chrome or Edge, with no visible window.

```
npm run check:wgsl                       # compile every shader, print errors
npm run check:batching                   # builds, then: the same steps give the same fire one, two or three to a frame
node tools/capture.mjs --size 2560x1440 --seconds 14 --frames 6 --every 1 --out local-frames/run
node tools/capture.mjs --loop 4 --record --seconds 10 --extra "&quality=high"  # the page's own loop first, recorded
npm run bench                            # 60 s at 2560x1440: GPU and CPU time per frame and per pass
node tools/profile-check.mjs --runs 5    # the profiler's stages against the passes they split, in turns
node tools/repetition.mjs --seed 1 --seconds 60 --extra "&draft=0.8"   # repeating patterns in the flames
node tools/sheet.mjs --out sheet.png a.png b.png ...   # contact sheet of frames
node tools/crop.mjs in.png out.png X Y W H              # 1:1 crop
```

`--chrome PATH` picks the browser, else `CHROME`, else Chrome where it usually is, and on Windows Edge after it, the same order for every tool; `tools/chrome.mjs` holds those places and the flags a system needs to give WebGPU its GPU (on Linux, Vulkan). `local-frames/` is not tracked.

To measure in a real window, use the [benchmark harness](../bench/README.md).

`npm run bench` replaces the page's loop: it draws every frame the browser offers, without a frame rate cap or the quality steps. To measure the page as a user gets it, call `await ttfp.record(seconds)` in the page instead. It watches the loop from its next frame and changes nothing in it. It returns one object, shaped as `Recording` in `src/record.ts`: each display frame's time, whether it was drawn or skipped for the cap, its solver steps, its JavaScript milliseconds and its GPU milliseconds (`gpuMs`, below); the frame rate, fire speed, quality, canvas, viewport and grids at the start and end and at every change; each level the governor moved to; the fire's seed and knobs; with each change the index of the first frame that runs with it; how coarse the clocks were; errors; and the build. GPU times are there when the page times its passes: under Auto, with `budget`, with `timing`, or with the meter on. Chrome rounds them, to 2^16 ns in Chrome 159, unless it runs with `--enable-webgpu-developer-features`; `gpu.quantumNs` says how coarse they were.

A GPU may run a pass beside the one before it, where the second does not wait on the first, and a render pass may stamp its begin while the work ahead of it still runs, as the Apple M6 does. Each pass's span, from its begin to its end, then holds work that ran beside it, and the spans add up to more than the frame took. So a frame's GPU time, `gpuMs`, is the union of its spans: the time some pass of it ran. The meter shows it, and the governor judges it. `gpuSumMs` is the sum of the spans, and `gpu.frame` gives both as means and their difference, the time passes ran side by side. Each pass, and with `profile` each stage, has its span as before and its own time beside it (`own`): every instant of the frame is shared evenly among the passes running at it, so the own times add up to `gpuMs`. An own time is the fairer cost where passes overlap, and still an even share, not a measure of which pass used the GPU.

With `profile` in the address, `record` times each stage on its own. `gpu.stages` lists the eddies and gusts, then the volume solver's fuel supply (`front/feed`), combustion and transport (`front/gas`), air movement (`front/flow`) and pressure solve (`front/pressure`). Light and sparks follow each step. Each draw blends the last two steps, lights the hearth and applies bloom and the tone curve. Both ordinary and profiled recordings include `event/` passes for changes in size, spread, grid and wood in the next frame. Where the browser can write timestamps between the commands of a pass (`chromium-experimental-timestamp-query-inside-passes`, in Chrome with `--enable-unsafe-webgpu`), the passes stay as they are. Elsewhere, or with `profile=split`, each stage of a compute pass becomes a pass of its own; render passes stay whole, since ending one and loading it again changes its cost on a tiled GPU, and `profile.unavailable` names the draws whose time is then in their pass's. Each stage says which (`method`), and in how many frames every run of it, some, or none was timed (`frames`); its times come from the first only. A frame with any time missing has no `gpuMs`, and `gpu.bySteps` sums each stage over the fully timed frames with the same number of solver steps. `profile.cpu` holds the CPU's stages during the record, in the loop and at changes (the frame, stepping, drawing and its parts, layout, the draft, the hearth's surfaces, a rebuild for a new size or level), each with the stages inside it, and `profile.startup` the page's start, the pipeline builds among it. Where the GPU cannot be timed, `profile.gpuUnavailable` says why and the CPU's stages are still there. Without `profile` the page runs the same passes as before. Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) so its clock steps 5 µs, not 100; `clock.stepMs` says which.

`tools/profile-check.mjs` checks the profiler: it alternates plain runs and runs under `profile`, and for each number of solver steps compares each pass with the sum of its stages over the fully timed frames, as spans and as own times, and the frame's `gpuMs` on both sides. A number of steps that only one side has is named, not compared.
