# Veinry CLI (`vein`)

CLI tool for developing, validating, hot-reloading, and packaging Minecraft: Bedrock Edition behavior and resource packs.

## Prerequisites

- [Bun](https://bun.sh/) (`>= 1.2`) or Node.js (`>= 20`)

## Development & Build

```bash
bun install

# Run directly from source
bun run dev -- --help

# Typecheck & run tests
bun run typecheck
bun run test

# Compile standalone binary (./vein)
bun run build

# Compile npm dist/ output
bun run build:npm
```

## Commands

| Command | Description |
| --- | --- |
| `vein init [dir]` | Scaffold a new `addon`, `bp`, or `rp` project (`--type`, `--no-script`, `--empty`, `--lang ts\|js`) |
| `vein add <bp\|rp> [dir]` | Add a behavior pack or resource pack to an existing project and link manifests |
| `vein remove <bp\|rp> [dir]` | Remove `behavior_pack` or `resource_pack` (alias `rm`, `--purge-scripts`, `--force`) |
| `vein validate [dir]` | Validate `manifest.json`, cross-pack UUIDs, and all `.json`/`.jsonc` files |
| `vein build [dir]` | Sync `@minecraft/*` dependencies, bundle scripts via `esbuild`, and validate packs |
| `vein dev [dir]` | Symlink packs to `com.mojang`, watch for changes, and run encrypted WebSocket `/reload` |
| `vein package [dir]` | Build, validate, and export `.mcpack` and `.mcaddon` archives into `dist/` |
| `vein set-path <path>` | Save a custom `com.mojang` path in `vein.json` or `~/.vein/config.json` (`-g`) |
| `vein config <get\|set\|path>` | Read or update local/global `vein` configuration |
| `vein doctor` | Inspect runtime environment, Veinry Launcher paths, and `com.mojang` detection |

## License

Licensed under the **MIT License**. See [LICENSE](./LICENSE).
