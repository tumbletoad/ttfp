# TTFP

A fireplace for your terminal.

TTFP fills your terminal window with a wood fire. The fire is a physical simulation, so it never repeats. Leave it burning in a corner of your screen on a cold evening.

There is also a [browser version](web/README.md).

**Status: in development.** There is no release yet. `VISION.md` describes where it is going and `docs/planning/STATUS.md` shows how far it is.

## Run it from source

You need a stable [Rust toolchain](https://rustup.rs).

```
git clone https://github.com/tumbletoad/ttfp
cd ttfp
cargo run --release
```

## Pick a terminal that draws sextants

TTFP draws the fire in sextants, block characters that split each cell into 2 by 3 pixels. Run it in a terminal that draws sextants itself. A terminal that takes them from the font leaves seams between the cells, or shows no fire at all. These terminals draw them:

- Windows Terminal 1.25.2733 or later
- kitty
- foot
- Ghostty
- WezTerm 20210814 or later
- GNOME Terminal and other VTE terminals, VTE 0.60 or later
- Konsole 22.04 or later
- iTerm2 3.6.7 or later
- Alacritty 0.13.2 or later

The fallback is the half block, 2 pixels to a cell, which every terminal draws. TTFP takes it by itself in VS Code, Apple Terminal, st, urxvt, the legacy Windows console and the Linux console, and in the terminals above when they are older than those versions, except Alacritty, which names no version, so an Alacritty older than 0.13.2 needs `--glyphs half`. Inside tmux or screen the terminal outside decides, as far as TTFP can tell it. If the fire looks garbled in another terminal, run it with `--glyphs half` (`cargo run --release -- --glyphs half` from source), or set glyphs to half in the settings, which `?` opens. The glyphs, the frame rate and the meter you set there are kept for the next run.

## License

Licensed under either of the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT), at your option.
