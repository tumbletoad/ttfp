# Vision

This is the experience TTFP is building toward, not a claim that every part exists today.

## The promise

TTFP is a fireplace for your terminal. You start it, it fills the window, and you leave it burning while you do something else.

It is made for a cold evening and for the Christmas days. A terminal window in the corner of the screen becomes a hearth. There is nothing to read and nothing to do. The fire moves, the embers glow, and the room on your screen is a little warmer.

## What you see

A dark hearth that fills the window from edge to edge, with no border around it. Charred logs lie across a bed of embers along the bottom of the window. Flames rise from many places along the bed: the gaps between the logs, the log ends, and the hottest embers. By default they span the window's full width, also on an ultrawide screen. There is no single central flame. In front of the bed the hearth floor runs toward you, down to the bottom edge, and catches the glow less and less the farther it lies from the fire. Above the flames the light fades into the dark, and sparks rise through it.

**The flames.** Each source burns as its own group of tongues. Neighbouring tongues lean together, merge for a moment, and part again, and the sources take turns being the tallest. They are brightest low down, where they leave the wood, in a yellow that is almost white. Higher up they turn orange, then a deep red where they thin out. The tips tear off, drift up, and vanish. Flames are partly transparent. You see the logs and the dark through the thin parts. Close to the wood there is sometimes a thin blue edge.

**The embers.** They glow orange and red under a crust of dark ash. Bright veins run through the cracks. The glow breathes slowly with the draft, brighter when the fire pulls air and dimmer when it rests.

**The logs.** They are black where they have charred, with a cracked surface and edges that glow. The flames light the logs from above. The logs are solid. Flames go around them, not through them.

**The sparks.** A few at a time, they keep rising from the fire, and they are a pleasure to follow with the eye. A spark leaves the fire fast, rides and curls with the moving air, flickers as it tumbles, cools from yellow-white through orange to a deep red, and goes out. Some climb high, most die young. Now and then a log pops and throws a handful at once.

**The light.** The fire is the only source of light. It lights the logs, the hearth floor, and faintly the back wall, and that light moves with the flames. It falls off with distance from the fire, without a hard edge anywhere, into darkness where it no longer reaches. The fire looks bright because its surroundings are dark, so that darkness is part of the picture and stays. A black band or frame around the scene is not.

**The smoke.** A faint warm haze above the flames, at the edge of what you notice. No gray clouds.

## How it moves

The fire follows physics. Hot gas rises, pulls air in from the sides, rolls into vortices, and breaks up. That gives the flames their rhythm: a slow puffing at the base, tongues that lean and split, and tips that detach. The rhythm comes out of the simulation, never from a clock laid over it. No animation is recorded and nothing loops. Two moments of the fire are never the same, and two runs are never the same.

The fire also changes over minutes. It settles, a log shifts and it flares up, then it calms down. You can leave it for an evening and it stays a fire that someone is tending, not a clip on repeat.

The motion is calm. This is a fire in a hearth, not an explosion and not a candle. Nothing flashes across the whole window. You can keep it at the edge of your sight for hours.

## What it should feel like

**Real before spectacular.** It looks like a fire that someone watched closely, not like a fire effect. Rare events stay rare. Where realism and drama pull apart, realism wins.

**Nothing but the fire.** No border, no title, no status line, no text. A key opens the settings, larger and framed in brick like a small fireplace of their own, and they fade when you leave them.

**It fits any window.** The fire uses every character cell of the window and follows each resize at once. In a small pane it is a single flame on a few embers. In a full-screen window it is a wide hearth with more logs, from the left edge to the right. The flames keep their natural proportions. A wider window gets a wider fire, never a stretched one.

**A few controls that matter.** You can change how much fire there is, from smouldering wood with a rare flame to a roaring fire, how wide it spreads, how restless the air is, how wide the chimney draws, and how many sparks fly. It burns wood. Each control changes the physics, so every setting still looks like a real fire. The defaults are the fire most people want, and your own settings stay for the next evening. One key lights a fresh fire with new random settings across the full width.

**An opening.** Every fresh fire, at start and after that key, opens like the first shot of a film. The flames catch across the wood within a few seconds, while the heat builds more slowly from smouldering embers to its setting. From then on the fire stays at its settings.

**Light on the machine.** One small file with nothing to install beside it. It starts at once and uses little of one processor core. A fireplace that makes the laptop fan spin has failed.

**At home in every terminal.** It works in the common terminals on Windows, macOS, and Linux, over SSH, and inside tmux. It uses full color where the terminal has it, and it still looks like a fire where the terminal has less.

**Overengineered where you can see it.** The effort goes into the physics of the fire and the quality of its light. The rest of the program stays small and plain.

## What it is not

- It is not a screensaver collection. There is one scene, the hearth.
- It has no sound, because a terminal has none.
- It has no decorations by default. The fire suits Christmas without a tree or stockings. Anything playful is opt-in and never changes the default fire.
- It is not a dashboard. By default it shows no clock, no system load, and no messages. A small meter in red segment digits is opt-in: one line in a top corner with the power the machine draws, which is the real heat the fireplace gives off, and if you ask for it a second line in the other corner with the frame rate and TTFP's own load.
