# TTFireplace for Terminal

`ttfp` fills a terminal window with a wood fire simulated on the CPU. Leave it burning in a corner of your screen. Press `?` for settings or `q` to quit.

For the WebGPU fireplace, see [TT Fireplace](https://github.com/tumbletoad/ttfp#readme). The terminal edition has its own [changelog](CHANGELOG.md) and [release guide](https://github.com/tumbletoad/ttfp/blob/main/docs/releases.md).

## Run it from source

You need a stable [Rust toolchain](https://rustup.rs).

```sh
git clone https://github.com/tumbletoad/ttfp
cd ttfp/terminal
cargo run --locked --release
```

The binary is `target/release/ttfp` in this directory, or `target/release/ttfp.exe` on Windows. Run `ttfp --help` for options.

## Pick a terminal that draws sextants

The fire uses sextants, block characters that split each cell into 2 by 3 pixels. A terminal that takes them from the font can leave seams between cells or show no fire at all. These terminals draw sextants themselves.

- Windows Terminal 1.25.2733 or later
- kitty
- foot
- Ghostty
- WezTerm 20210814 or later
- GNOME Terminal and other VTE terminals, VTE 0.60 or later
- Konsole 22.04 or later
- iTerm2 3.6.7 or later
- Alacritty 0.13.2 or later

The fallback is the half block, 2 pixels to a cell. `ttfp` picks it in VS Code, Apple Terminal, st, urxvt, the legacy Windows console and the Linux console. It also picks it in older versions of the terminals above, except Alacritty, which reports no version. Inside tmux or screen, `ttfp` looks for the outer terminal.

For Alacritty before 0.13.2 or a garbled fire, use `ttfp --glyphs half` (`cargo run --release -- --glyphs half` from source). You can also choose half blocks in settings. The glyphs, frame rate and meter you set there carry over to the next run.

## License

Choose either the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT).
