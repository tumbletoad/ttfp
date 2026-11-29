# TTFP

A fireplace for your terminal.

TTFP fills your terminal window with a wood fire. The fire is a physical simulation, so it never repeats. Leave it burning in a corner of your screen on a cold evening.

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
- WezTerm
- GNOME Terminal and other VTE terminals
- Konsole 22.04 or later
- iTerm2 3.6.7 or later
- Alacritty 0.13.2 or later

The fallback is the half block, 2 pixels to a cell, which every terminal draws. TTFP takes it by itself in tmux, screen, VS Code, Apple Terminal, the legacy Windows console and the Linux console, and in Windows Terminal, Konsole and iTerm2 older than the versions above. If the fire looks garbled in another terminal, run it with `--glyphs half` (`cargo run --release -- --glyphs half` from source), or set glyphs to half in the settings, which `?` opens. The settings are kept for the next run.

## License

Licensed under either of the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT), at your option.
