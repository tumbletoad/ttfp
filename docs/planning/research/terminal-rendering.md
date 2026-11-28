# Terminal rendering

How TTFP gets the best picture at the lowest cost out of the terminals people use in late 2026. Recommendations come first and evidence after.

Each claim is marked. **[read]** means I read it in a primary source: source code, a changelog, release notes, a specification, or a vendor's own benchmark. The link follows. **[recalled]** means I know it but did not check it for this report. Statements without a mark are my own analysis.

## Recommendations

1. **Keep the upper half block as the default and add one higher-resolution mode.** Octants (2x4 per cell) where the terminal draws them itself, else sextants (2x3) where it draws those, else the half block. Use them only where the terminal draws the glyph in code, and not by default in VS Code (see "Which mode to pick"). A font-drawn block leaves seams between cells, and seams show on a dark, glowing picture. Leave out quadrants and braille.
2. **Fit the two colors per cell by sorting on luminance, not by searching every partition.** Fire colors lie close to one curve, from black through red and orange to yellow-white. So the best split is nearly always a luminance threshold. Sort the 6 or 8 pixels, keep prefix sums, and test each split point. That costs about 150 operations per cell. Searching every partition, as notcurses does, costs 10 to 60 times more. Also score the half-block mask. Keep the previous glyph when its error is within a few percent of the best and no more than the half block's. This hysteresis stops edge shimmer and saves bytes.
3. **Send synchronized output on every frame without detecting it.** Terminals that do not know mode 2026 ignore it. Without it, write each frame with a single `write`, top to bottom, with the cursor hidden. The diffing already keeps frames small.
4. **Make 24-bit color the default and fall back on known cases only.** Decide in this order: the user's flag, then `COLORTERM`, then a denylist, which for now is only Apple Terminal before macOS 26. Inside tmux send 24-bit color and let tmux convert it for the outer terminal. The fallback uses only the 6x6x6 cube and the gray ramp, with a fixed ordered dither applied in linear light. The fixed pattern keeps still areas still and the diff small. Never use error diffusion in an animation.
5. **Budget bytes, not cells.** A full 24-bit half-block redraw costs about 35 bytes per cell. That is 5 MB/s at 120x40 and 17 MB/s at 240x67, at 30 frames per second. In kitty's benchmark on one machine, fast terminals parse colored text at 180 to 320 MB/s, WezTerm and xterm at about 42 MB/s, and Alacritty 0.17 behind tmux 3.8 at 33 MB/s. Those are parse rates with painting suppressed, so TTFP's own frame stream must be measured before any claim about CPU use or frame rate. The encoder tricks below cut a typical frame by half or more. Drop a frame when the previous `write` overran its slot.
6. **Learn the cell aspect ratio from `CSI 16 t`, then from `TIOCGWINSZ` pixels, else assume 1:2.** Ask again after every resize. Ignore the answer from Windows Terminal, which reports a fixed virtual size.
7. **Turn autowrap off (`CSI ? 7 l`) while running and redraw everything after a resize.** That makes the last column and the bottom-right cell safe, and it survives ConPTY and tmux reflow.
8. **No pixel protocol.** Not even as an option for now. See "Pixel protocols".

## Glyph sets

### What each set gives

With a 1:2 cell:

| Mode | Pixels per cell | Pixel shape | Glyphs | Code points |
|---|---|---|---|---|
| Half block | 1x2 | square | 2 | `▀` U+2580 and space |
| Quadrants | 2x2 | tall, 1:2 | 16 | U+2596–259F, halves, full, space |
| Sextants | 2x3 | 3:4 | 64 | 60 in U+1FB00–1FB3B, plus space, full, `▌`, `▐` |
| Octants | 2x4 | square | 256 | 230 in U+1CD00–1CDE5, plus 26 existing block glyphs |
| Braille | 2x4 dots | round dots with gaps | 256 | U+2800–28FF, foreground only |

- Octant code points: notcurses' table maps all 256 patterns, using U+1CD00–1CDE5 and existing block elements for the rest. [read](https://github.com/dankamongmen/notcurses/blob/master/src/lib/blit.c)
- Quadrants add horizontal detail only, and fire needs vertical detail most. Braille dots never fill the cell, so a glow becomes a dotted screen. Neither earns a place.

### Who draws them

"Drawn" means the terminal draws the glyph in code, aligned to the cell. "Font" means the glyph comes from the user's font, or from a fallback font if there is one.

| Terminal | Quadrants | Sextants | Octants | Braille | Source |
|---|---|---|---|---|---|
| Windows Terminal | drawn, 1.21+ | drawn, 1.25.2733+ (Oct 2026) | font (Cascadia has them) | font | [read: release notes](https://github.com/microsoft/terminal/releases/tag/v1.25.2733.0), [read: BuiltinGlyphs.cpp](https://github.com/microsoft/terminal/blob/main/src/renderer/atlas/BuiltinGlyphs.cpp) |
| Legacy console (conhost) | font | font | font | font | [recalled] |
| VS Code (xterm.js GPU renderer, default) | drawn | drawn, but contrast-adjusted | font | drawn, 1.108+ | [read: 1.108 notes](https://code.visualstudio.com/updates/v1_108), [read: CustomGlyphDefinitions.ts](https://github.com/xtermjs/xterm.js/blob/master/addons/addon-webgl/src/customGlyphs/CustomGlyphDefinitions.ts) |
| iTerm2 | drawn | drawn, version not checked | font | font | [read: source](https://github.com/gnachman/iTerm2/blob/master/sources/Drawing/iTermBoxDrawingBezierCurveFactory.m) |
| Apple Terminal | font | font | font | font | [recalled] |
| kitty | drawn | drawn | drawn, 0.40.0+ | drawn | [read: decorations.c](https://github.com/kovidgoyal/kitty/blob/master/kitty/decorations.c), [read: changelog](https://sw.kovidgoyal.net/kitty/changelog/) |
| WezTerm | drawn | drawn, 20210814+ | drawn, nightly only | drawn, 20210814+ | [read: changelog](https://github.com/wezterm/wezterm/blob/main/docs/changelog.md) |
| Alacritty | drawn | drawn, 0.13.2+ | font | font | [read: builtin_font.rs](https://github.com/alacritty/alacritty/blob/master/alacritty/src/renderer/text/builtin_font.rs), [read: CHANGELOG](https://github.com/alacritty/alacritty/blob/master/CHANGELOG.md) |
| Ghostty | drawn | drawn, 1.0+ | drawn, 1.2.0+ | drawn | [read: PR #5433](https://github.com/ghostty-org/ghostty/pull/5433), [read: sprite/draw](https://github.com/ghostty-org/ghostty/tree/main/src/font/sprite/draw) |
| VTE (GNOME Terminal, Ptyxis) | drawn | drawn, since 2020 (0.60, recalled) | drawn, 0.78+ | font | [read: minifont.cc](https://gitlab.gnome.org/GNOME/vte/-/blob/master/src/minifont.cc) |
| Konsole | drawn | drawn, 22.04+ | font, renders badly | drawn | [read: LineBlockCharacters.cpp](https://invent.kde.org/utilities/konsole/-/blob/master/src/characters/LineBlockCharacters.cpp), [read: bug 502208](https://bugs.kde.org/show_bug.cgi?id=502208) |
| foot | drawn | drawn | drawn, 1.20.0+ | drawn, 1.9.1+ | [read: CHANGELOG](https://codeberg.org/dnkl/foot/src/branch/master/CHANGELOG.md) |
| tmux | the outer terminal draws | | | | see "Traps" |

Version notes:

- **WezTerm.** The last tagged WezTerm release is 20240203. Octants exist only in nightly builds. [read](https://github.com/wezterm/wezterm/releases)
- **Ghostty.** Native octant drawing landed on 2025-02-13, after 1.1.0 (2025-01-30), so it ships in 1.2.0. [read](https://github.com/ghostty-org/ghostty/pull/5433)
- **VTE.** Octants landed on 2024-08-02, before 0.77.91 and 0.78.0. [read](https://gitlab.gnome.org/GNOME/vte/-/commits/master/src/minifont.cc)
- **Cascadia Code.** Version 2404.23 added all sextants and octants to the font. [read, search excerpt](https://devblogs.microsoft.com/commandline/cascadia-code-2404-23/)

**Octants.** They are drawn natively in kitty 0.40+, Ghostty 1.2+, foot 1.20+, VTE 0.78+, and WezTerm nightly.

**Sextants.** They are drawn natively by all of the above, and by Windows Terminal 1.25.2733+, VS Code (with a caveat below), iTerm2, Alacritty 0.13.2+, Konsole 22.04+ and stable WezTerm.

### Which mode to pick

No escape sequence reports whether a glyph is drawn natively. TTFP has to know the terminal by name:

- `XTVERSION` (`CSI > 0 q`) [recalled: answered by kitty, foot, WezTerm, Ghostty, iTerm2, xterm and tmux].
- `TERM_PROGRAM` and `TERM_PROGRAM_VERSION`, `WT_SESSION`, `VTE_VERSION`, `KONSOLE_VERSION`, and `TERM` values such as `xterm-kitty`, `xterm-ghostty` and `foot` [recalled].

Pick a higher mode only when the name and version match the table, and otherwise use the half block. Give a flag, `--glyphs auto|half|sextant|octant`, so a user can override the choice. Over SSH most of these variables are lost, but an `XTVERSION` reply travels in band and can still name the terminal. Inside tmux, `XTVERSION` returns tmux itself, so tmux stays on the half block.

**VS Code stays on the half block.** VS Code raises the foreground's luminance until a 4.5:1 contrast ratio is met, by default. [read](https://code.visualstudio.com/docs/terminal/appearance#_minimum-contrast-ratio) xterm.js exempts U+2500–259F from that adjustment, but not the sextants at U+1FB00–1FB3B. [read: RendererUtils.ts](https://github.com/xtermjs/xterm.js/blob/master/src/browser/renderer/shared/RendererUtils.ts), [read: TextureAtlas.ts](https://github.com/xtermjs/xterm.js/blob/master/addons/addon-webgl/src/TextureAtlas.ts) So two close ember colors in a sextant become a bright pair, and the swapped-complement trick changes the picture. Sextants stay available by flag for users who set `terminal.integrated.minimumContrastRatio` to 1. No other terminal in these tables is built on xterm.js, and xterm.js itself defaults the ratio to 1. [read](https://github.com/xtermjs/xterm.js/blob/master/src/common/services/OptionsService.ts)

### What a two-color fit gains for fire

- **Edges and sparks.** These are where the gain shows: flame tongues against the dark, tips that tear off, and single sparks. Octants give 4 times the pixels of the half block, and their pixels are square. Sextants give 3 times the pixels, at 3:4.
- **Smooth interiors.** Inside the flame, neighboring pixels are close in color, so two colors per cell lose little. The mean of each part is kept, so the cell average stays correct.
- **Never worse than the half block.** The top-and-bottom split is one octant partition, but a luminance split misses it when the two halves overlap in luminance. So score that mask as one extra candidate, and cap hysteresis at its error. Then an octant fit never has more error than the half block. Sextant rows are thirds, so this holds only nearly for sextants.
- **Where it loses.** A steep vertical ramp inside one cell becomes a step. At 2x4 that step is a quarter of a cell high, which is below what the eye resolves in a glow.

**How the libraries choose the glyph.**

- **notcurses.** It searches all two-part partitions: 32 for sextants and 128 for octants, using complement symmetry. It takes the mean color of each part and keeps the partition with the smallest sum of absolute differences. [read](https://github.com/dankamongmen/notcurses/blob/master/src/lib/blit.c)
- **chafa.** It samples each cell to 8x8 and picks a contrasting color pair. It thresholds the cell to a 64-bit bitmap and finds the candidate symbols nearest by bit distance. Then it scores up to 8 candidates with real colors; `--work` sets how many. At high work it scores every symbol. [read](https://github.com/hpjansson/chafa/blob/master/chafa/internal/chafa-symbol-renderer.c) Its symbol classes include `sextant`, and it offers `din99d` as a perceptual color space. [read](https://hpjansson.org/chafa/man/)

**Cost per cell.**

| Method | Cost per cell | At 120x40, 30 frames per second |
|---|---|---|
| Full octant search | about 128 × 8 × 10 ≈ 10,000 operations | 1.5 G operations/s, far over the CPU budget |
| Full sextant search | about 2,000 operations | 0.3 G operations/s, still too much |
| Luminance split | sort 8 values (19 compare-swaps), prefix sums of RGB and squared RGB, 7 split points plus the half-block mask, with error from those sums; about 160 operations | under 1 ms per frame |

For the luminance split, the error of a part is the sum of squares minus n times the squared mean.

Other costs of the higher modes:

- **Render.** The fire renders 3 or 4 times as many pixels. At 120x40 with octants that is 240x160, which is still small.
- **Encode.** Each glyph is 4 bytes in UTF-8 instead of 3. Finer detail also changes more cells per frame. I expect 10 to 30% more bytes per frame, but I have not measured it.

## Color

### Detecting 24-bit color

| Case | What to check | Mark |
|---|---|---|
| Most terminals | `COLORTERM=truecolor` or `24bit` | [recalled] |
| tmux 3.6+ | tmux sets and checks `COLORTERM` as an RGB hint | [read](https://github.com/tmux/tmux/blob/master/CHANGES) |
| Older tmux | the outer terminal needs `Tc`/`RGB` in terminfo or `terminal-features`. Without it, tmux maps RGB to 256 colors itself, without dithering. | [read: RGB/Tc caps](https://github.com/tmux/tmux/blob/master/CHANGES); the mapping is [recalled] |
| SSH | `TERM` is forwarded. `COLORTERM` is not, unless `SendEnv`/`AcceptEnv` allow it. | [recalled] |
| mosh | true color since 1.4.0 (October 2022) | [read, search excerpt](https://mosh.org/mosh-1.4.0-released.html) |
| Apple Terminal | 24-bit color from macOS 26 Tahoe. Before that, 256 colors only. Identify it by `TERM_PROGRAM=Apple_Terminal`. | announced at WWDC 2025 [secondary](https://www.macrumors.com/2025/06/16/apples-terminal-app-macos-tahoe/); not tested |
| Windows | 24-bit SGR works once `ENABLE_VIRTUAL_TERMINAL_PROCESSING` is set, since Windows 10 1703. Windows Terminal sets no `COLORTERM`; `WT_SESSION` marks it. | [recalled] |
| Probe | Set `CSI 38;2;1;2;3 m`, then ask `DECRQSS` for SGR (`DCS $ q m ST`). The reply shows whether the color was kept. | [recalled] |

A probe adds a round trip and still fails on many terminals. So TTFP should follow recommendation 4: the flag, then `COLORTERM`, then the denylist, else 24-bit color. `TERM=screen*` says nothing either way, because tmux sets it on RGB-capable panes too. Plain `TERM=xterm-256color` with no `COLORTERM`, as over SSH, should still get 24-bit color. The flag covers the rest.

### The 256-color fallback

- **Palette.** Use indices 16–231, a cube with levels 0, 95, 135, 175, 215 and 255, and 232–255, grays from 8 to 238 in steps of 10. [recalled] Avoid 0–15, because themes redefine them.
- **Why dithering is needed.** The cube's first step, from 0 to 95, is huge in the dark reds where embers live. Without dithering, the embers band badly.
- **The dither.** Convert to linear light and find the two nearest palette entries along the error. Choose between them with a fixed 4x4 Bayer or blue-noise threshold tied to the screen position, not to time. A fixed pattern does not crawl, and unchanged areas stay unchanged for the diff.
- **Error diffusion.** It flickers from frame to frame and it defeats diffing. Do not use it.
- **16 colors.** The Linux console (`TERM=linux`) shoehorns 256-color and 24-bit SGR into its 16 foreground and 8 background colors, so a 256-color dither cannot help there. [read](https://man7.org/linux/man-pages/man4/console_codes.4.html) It and other 16-color terminals are a corner TTFP leaves.

## Synchronized output (mode 2026)

| Terminal | Mode 2026 | Mark |
|---|---|---|
| Windows Terminal | 1.24 (August 2025), backported to 1.23.20211 (January 2026) | [read](https://github.com/microsoft/terminal/releases/tag/v1.24.2372.0) |
| Legacy console | unknown; probe | not checked |
| VS Code | 1.108 (January 2026), with DECRQM | [read](https://code.visualstudio.com/updates/v1_108) |
| iTerm2 | yes; commit of 2021-06-26 (first release 3.5, recalled) | [read](https://github.com/gnachman/iTerm2) |
| Apple Terminal | no evidence; assume no | not checked |
| kitty | yes; commit of 2021-06-29 | [read](https://github.com/kovidgoyal/kitty/commit/5768c54c5b5763e4bbb300726b8ff71b40c128f8) |
| WezTerm | 20210814+ | [read](https://github.com/wezterm/wezterm/blob/main/docs/changelog.md) |
| Alacritty | `CSI 2026` since 0.13.0 (a DCS variant since 0.8.0) | [read](https://github.com/alacritty/alacritty/blob/master/CHANGELOG.md) |
| Ghostty | yes, since 1.0 | [read](https://github.com/ghostty-org/ghostty/commit/2cc1e4371651ccd692f3e8e8ba5a5cf731b2e21f) |
| VTE | no; issue #15 still open | [read](https://gitlab.gnome.org/GNOME/vte/-/issues/15) |
| Konsole | 26.04 (commit of January 2026) | [read](https://invent.kde.org/utilities/konsole/-/commit/fae264b56) |
| foot | 1.8.0+ | [read](https://codeberg.org/dnkl/foot/src/branch/master/CHANGELOG.md) |
| tmux | applications can use 2026, and tmux answers DECRQM, in 3.7 (June 2026). tmux has used the outer terminal's sync for its own redraws since 3.2. | [read](https://github.com/tmux/tmux/blob/master/CHANGES) |

- **Detection.** Send `CSI ? 2026 $ p`. A reply of `CSI ? 2026 ; 1 $ y` or `; 2 $ y` means the mode is supported. A reply of 0 or 4, or no reply, means it is not. [read](https://github.com/contour-terminal/vt-extensions/blob/master/synchronized-output.md)
- **Timeouts.** The spec sets no timeout. [read](https://github.com/contour-terminal/vt-extensions/blob/master/synchronized-output.md)
- **Why TTFP needs no detection.** Unknown DEC private modes are ignored [recalled], so TTFP can send `CSI ? 2026 h` and `CSI ? 2026 l` around every frame. Probe only to choose pacing, or for a debug line.
- **Without it.** A terminal may paint part of a frame. Keep each frame in one buffer and one `write`, and keep it small. On fire, a torn frame shows as a faint horizontal seam for one frame, which is acceptable.

## Throughput

### What bounds the frame rate

At 30 frames per second TTFP itself costs little. The limits, in order:

1. The terminal's parser and renderer.
2. tmux or ConPTY in between.
3. SSH bandwidth.

kitty's own benchmark measured these rates at 120x40 on one Linux machine. [read](https://sw.kovidgoyal.net/kitty/performance/) "Colors" is text where every character has a different 24-bit color, which is close to TTFP's output. This is a vendor benchmark. It suppresses painting where the terminal supports synchronized output, so it measures parsing, not CPU use or painted frames. [read](https://github.com/kovidgoyal/kitty/blob/master/docs/performance.rst)

| Terminal | Colors, MB/s | CSI mix, MB/s |
|---|---|---|
| kitty | 282 | 200 |
| foot 1.28 | 318 | 62 |
| alacritty 0.17 | 236 | 76 |
| ghostty 1.4 | 186 | 152 |
| ptyxis 50.1 (VTE) | 146 | 38 |
| konsole 26.08 | 111 | 45 |
| wezterm 20260716 | 44 | 14 |
| xterm 411 | 41 | under 3 |
| alacritty + tmux 3.8 | 33 | 24 |

I found no figures for Windows Terminal, conhost, VS Code, iTerm2 or Apple Terminal.

- **ConPTY.** On Windows every byte passes through ConPTY. Windows Terminal 1.22 replaced its snapshot rendering with direct translation and passthrough, "improved throughput". [read](https://github.com/microsoft/terminal/releases/tag/v1.22.2362.0) Measure it there.
- **What a frame costs.** One 24-bit cell costs about 35 bytes: `ESC[38;2;r;g;b;48;2;r;g;bm` plus a 3-byte glyph. A full redraw at 240x67 and 30 frames per second is 17 MB/s. That is about 40% of WezTerm's measured parse rate, but parse rate does not give CPU use or displayed frame rate. Measure TTFP's own stream before deciding on either.

### Encoding tricks, in order of payoff

1. **Diff against a model of the screen, not against the last frame.** The model holds what the terminal shows, and the encoder sends a cell only when it differs visibly from the model. Use a difference in a perceptual space (OKLab) about one just-noticeable step. Errors cannot build up, because the comparison is always with what is shown. Black areas above the fire cost nothing.
2. **One SGR per cell at most, and only the part that changed.** Combine `38` and `48` in one sequence. Leave out the foreground or background when it equals the current pen. Never send `ESC[0m` mid-frame.
3. **Choose the glyph to fit the current pen.** `▀` with fg=top and bg=bottom shows the same as `▄` with the colors swapped. A sextant or octant shows the same as its complement with the colors swapped. When both pixels are equal, a space (bg only) and `█` (fg only) are both right. Pick whichever needs no color change.
4. **Choose the cheapest way to skip unchanged cells.** Rewrite them when their colors equal the pen (3–4 bytes each). Otherwise use `CUF` (`ESC[nC`, 4–6 bytes) or `CUP` (`ESC[r;cH`, 6–10 bytes). Use `CUP` at each row start. Never rely on line wrap.
5. **Use semicolons in SGR, not colons.** More terminals parse semicolons, conhost among them. [recalled]
6. **Build one buffer per frame and write it once.** Wrap it in synchronized output. Reuse the buffer.
7. **Pace by measured write time.** If writing the last frame took longer than its slot, the PTY is full. Skip the next frame rather than queue it. `PLAN.md` already says this.

How much these save depends on the fire. Estimate: a burning fire changes 30–60% of cells per frame, and tricks 2 and 3 cut each changed cell from about 35 bytes to about 15–20. The 3b step should measure bytes per frame on frame dumps.

## Pixel protocols

| Protocol | Where | Mark |
|---|---|---|
| kitty graphics | kitty, Ghostty, WezTerm (partly), Konsole (partly) | [recalled] |
| Sixel | foot, WezTerm, Windows Terminal 1.22+ and its conhost, xterm, Konsole, iTerm2, VS Code (behind a setting), tmux built with `--enable-sixel` (3.4+); not kitty, Ghostty or Alacritty | WT and tmux [read](https://github.com/microsoft/terminal/releases/tag/v1.22.2362.0), [read](https://github.com/tmux/tmux/blob/master/CHANGES); the rest [recalled] |
| iTerm2 inline images | iTerm2, WezTerm, VS Code | [recalled] |

**Verdict: none earns a place.**

- **Bandwidth.** A 1920x1080 window at 30 frames per second is 190 MB/s of raw RGB. Sixel with a palette is still tens of MB/s, and it has to be encoded every frame.
- **The kitty exception.** kitty's protocol can pass frames through shared memory and skip the PTY [recalled]. But that works only on the local machine and only in two terminals, and it breaks in tmux.
- **The vision.** The owner wants the fire at the cell resolution of the window. Octants already give square pixels at 4 times the half-block density, with no new protocol.

Reopen this only if a user asks for it with a measurement in hand.

## Cell aspect ratio

| Platform | Method | Mark |
|---|---|---|
| Unix terminals | `ioctl(TIOCGWINSZ)` fields `ws_xpixel`/`ws_ypixel`, divided by columns and rows. Zero in some terminals. | [recalled] |
| Any terminal with XTWINOPS | `CSI 16 t` returns the cell size as `CSI 6 ; h ; w t`, and `CSI 14 t` the text area in pixels | Alacritty 0.6+ [read](https://github.com/alacritty/alacritty/blob/master/CHANGELOG.md); others [recalled] |
| Windows Terminal | answers `CSI 14 t` and `CSI 16 t` with the virtual sixel cell size, not the font's cell | [read: adaptDispatch.cpp](https://github.com/microsoft/terminal/blob/main/src/terminal/adapter/adaptDispatch.cpp) |
| Legacy console | `GetCurrentConsoleFontEx` gives the font cell in pixels. Under ConPTY it describes the hidden console, not the real window. | [recalled] |
| SSH | the protocol carries pixel sizes in pty requests and window changes; OpenSSH fills them | [recalled] |
| In-band resize (mode 2048) | reports cells and pixels on every resize: kitty 0.36+, foot 1.18+ | [read](https://sw.kovidgoyal.net/kitty/changelog/), [read](https://codeberg.org/dnkl/foot/src/branch/master/CHANGELOG.md) |

Recipe:

- At start, send the queries (`CSI 16 t`, `CSI > 0 q`, optionally `CSI ? 2026 $ p`) and then `CSI c` (DA1). Nearly every terminal answers DA1 [recalled]. Start drawing with defaults on the DA1 reply or after about 100 ms, whichever comes first. Over SSH the replies can come later, so keep parsing them in the input parser afterward and apply a late identity on the next full redraw. An `XTVERSION` reply is `DCS > | text ST` [read](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html), and its printable text must never reach key handling. Consume every complete, recognized reply, and drop unknown DCS strings whole.
- After each resize, read `TIOCGWINSZ` pixels. The font zoom may have changed.
- Clamp the width-to-height ratio to between 0.3 and 0.8. Use 0.5 when nothing answers, and on Windows.
- The ratio sets the horizontal spacing of the fire's pixels, so the flames keep their proportions.

## Resize, input, and traps

**Unix.**

- On `SIGWINCH`, set a flag, then read `TIOCGWINSZ` once per frame.
- Dragging a window sends many resize signals. Rebuild the grid at most once per frame.

**Windows.**

- `ReadConsoleInputW` with `ENABLE_WINDOW_INPUT` delivers `WINDOW_BUFFER_SIZE_EVENT`. Treat it as a hint only. Read the visible size from `srWindow` in `GetConsoleScreenBufferInfo`, because in conhost the event carries the buffer size. [recalled]
- With `ENABLE_VIRTUAL_TERMINAL_INPUT`, keys arrive as VT bytes in key events. [recalled]

**ConPTY.**

- It may repaint and reflow the screen on a resize. After every resize, clear the screen inside a synchronized block, redraw everything, and reset the screen model. [recalled]
- Since 1.25, it asks for the cursor position after a resize. [read](https://github.com/microsoft/terminal/releases/tag/v1.25.622.0) TTFP's input parser must not mistake that cursor report for a key.

**The last column.**

- With autowrap on, writing the last column sets a pending wrap. Writing the bottom-right cell can scroll the screen on some terminals. [recalled]
- Set `CSI ? 7 l` on entry and `CSI ? 7 h` on exit, and place each row with `CUP`.

**Wide glyph ambiguity.**

- `▀` (U+2580–258F) has East Asian Width "Ambiguous". Sextants, octants, quadrants (U+2596–259F) and braille are "Neutral". [read: Unicode 18 EastAsianWidth.txt](https://www.unicode.org/Public/UCD/latest/ucd/EastAsianWidth.txt)
- A terminal set to draw ambiguous characters wide, a CJK option in VTE and iTerm2 [recalled], draws `▀` over two cells and breaks the picture. There is no neutral-width upper half block.
- Known limit: TTFP does not handle ambiguous-wide mode. A cursor position report after printing one `▀` would detect it if anyone asks.

**tmux.**

- tmux measures character widths with its own tables. On systems whose tables predate Unicode 13 or 16, it may count sextants or octants wrong. [recalled] tmux 3.6 added the `codepoint-widths` option to override widths. [read](https://github.com/tmux/tmux/blob/master/CHANGES)
- tmux before 3.7 drops an application's mode 2026. [read](https://github.com/tmux/tmux/blob/master/CHANGES)
- In the kitty benchmark on one machine, tmux 3.8 cut Alacritty 0.17's Colors rate from 236 to 33 MB/s. [read](https://sw.kovidgoyal.net/kitty/performance/)

## Proposed changes to PLAN.md

1. **Encode.** Add glyph modes `half`, `sextant` and `octant`, chosen by `--glyphs auto` from the terminal's identity and drawn only by terminals that draw them natively. Fit with the luminance split plus the half-block mask, and hysteresis capped at the half block's error. Keep VS Code on the half block. State that quadrants, braille and pixel protocols are out.
2. **Contract.** The `Frame` resolution becomes cells times the glyph mode's subcell grid (1x2, 2x3 or 2x4). The fire also needs the pixel aspect ratio, from the cell size, to keep its proportions. Both touch `src/frame.rs` or `src/params.rs`, so say so in that pull request.
3. **Present.** Always send synchronized output. Probe at start for the cell size and the terminal's identity. Draw with defaults after DA1 or about 100 ms, and keep consuming late replies in the input parser. Turn autowrap off. Redraw everything after a resize.
4. **Color.** Default to 24-bit color. Order: the flag, then `COLORTERM`, then a short denylist. Fall back to 256 colors with a fixed ordered dither in linear light.
5. **Step 3b.** Measure bytes per frame, TTFP's and the terminal's CPU use, and the displayed frame rate with TTFP's own stream. Report bytes per second at 120x40 and at full screen.

## Not verified

- Glyph and sync behavior of the legacy console and Apple Terminal on macOS 26. The DECRQM probe settles sync at run time.
- The first iTerm2 release with mode 2026 and with sextants. The first kitty, foot and VTE releases with sextants.
- Throughput of Windows Terminal, conhost, VS Code, iTerm2 and Apple Terminal.
- The byte savings and the cost per cell above are estimates, not measurements.
