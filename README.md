# Veinry Tooling

Developer and creator tooling for **Veinry** and Minecraft: Bedrock Edition add-on workflows.

> **Disclaimer:** Veinry is an independent project. It is not an official Minecraft product and is not approved by or associated with Mojang AB or Microsoft.

## Packages

- [`cli/`](./cli) (`@veinry/cli` — `vein`): CLI for scaffolding (`init`), validating (`validate`), bundling (`build`), live hot-reloading (`dev`), and packaging (`.mcpack` / `.mcaddon`) Bedrock resource and behavior packs.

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
