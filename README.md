# Veinry Tooling

Developer and creator tools for **Veinry** and Minecraft: Bedrock Edition add-on workflows.

> **Disclaimer:** Veinry is an independent project. It is not an official Minecraft product and is not approved by or associated with Mojang AB or Microsoft.

## Available Tools

### [`cli/`](./cli) (`@veinry/cli` / `vein`) — Ready to use

Command-line tool for local Bedrock behavior pack (`bp`), resource pack (`rp`), and combined `addon` development:

- **Scaffolding & pack management**: `vein init`, `vein add <bp|rp>`, `vein remove <bp|rp>` (supports `--type addon|bp|rp`, `--no-script`, `--empty`, TypeScript/JavaScript)
- **Validation & bundling**: `vein validate` (JSON/JSONC syntax, `manifest.json` structure, cross-pack UUID/version checks) and `vein build` (`@minecraft/*` dependency sync + `esbuild` bundling)
- **Live development & packaging**: `vein dev` (symlinks to Bedrock `development_*_packs`, Veinry Linux Engine detection, encrypted WebSocket `/reload`), `vein package` (`.mcpack` / `.mcaddon` export), `vein config`, `vein set-path`, and `vein doctor`

Install from npm or run from source:

```bash
npm install -g @veinry/cli
vein --help
```

See [`cli/README.md`](./cli/README.md) for all commands and options.

## Planned

Items not implemented yet:

- **Veinry Hub CLI publishing (`vein auth`, `vein publish`)**: Authenticate with Veinry API tokens and upload `.mcaddon` / `.mcpack` releases from a terminal or CI workflow.
- **Texture, PBR & skin asset checks**: Local CLI validation for Bedrock texture atlas references, Vibrant Visuals / Deferred PBR texture sets, and skin PNG dimensions.
- **Additional Script API starter presets**: Extra project presets and basic test scaffolding for `@minecraft/server` and `@minecraft/server-ui`.

## Development

```bash
cd cli
bun install
bun run typecheck
bun run test
bun run build:npm
```

## License & Security

- Licensed under the **MIT License**. See [LICENSE](./LICENSE).
- [Security Policy](./SECURITY.md)
