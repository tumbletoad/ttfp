# TTFireplace

Open a wood fire in your browser. Leave it burning on its own or build a pile, split a log and watch the coals catch. TTFireplace runs on WebGPU and fits in one HTML file.

## Light the fire

Open `index.html` in a browser with WebGPU. Once you have the file, you can use it offline. Move the pointer or tap the hearth to show the controls. Press `?` for shortcuts or `P` to pause for a photo.

To build the file from source, use Node.js 22 and npm. Start in the repository root.

```sh
cd web
npm ci
npm run build
```

The build writes `web/dist/index.html`. The [Web guide](web/README.md) covers tending the fire, saving a pile, display settings and troubleshooting. See the [Web changelog](web/CHANGELOG.md) for what’s new.

## TTFireplace for Terminal

The [terminal edition](terminal/README.md) draws its own CPU simulation in a terminal window. With stable Rust installed, run these commands from the repository root.

```sh
cd terminal
cargo run --locked --release
```

The command is `ttfp`. Press `?` for settings or `q` to quit. See [terminal changes](terminal/CHANGELOG.md) for this edition’s release history.

## Contributing

The editions share a [vision](VISION.md), [benchmark harness](bench/README.md) and [documentation](docs/planning/PLAN.md). Each has its own [checks and releases](docs/releases.md). The [contributor guide](AGENTS.md) lists the checks to run for each kind of change.

## License

Choose either the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT).
