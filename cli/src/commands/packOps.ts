import fs from "node:fs";
import path from "node:path";
import { loadLocalConfig, saveConfig } from "../utils/config.js";
import { logger } from "../utils/logger.js";
import {
  createDefaultPackIconBuffer,
  generateManifests,
  syncManifestDependencies,
  type BedrockManifest,
} from "../utils/manifest.js";
import { findMojangPath, unlinkPackIfTargetMatches } from "../utils/mojang.js";
import { resolveMinecraftDependencies } from "../utils/npm.js";

export type PackTarget = "bp" | "rp";

export function normalizePackTarget(raw: string): PackTarget {
  const lower = raw.trim().toLowerCase();
  if (lower === "bp" || lower === "behavior" || lower === "behavior_pack" || lower === "behavior-pack") {
    return "bp";
  }
  if (lower === "rp" || lower === "resource" || lower === "resource_pack" || lower === "resource-pack") {
    return "rp";
  }
  throw new Error(`Invalid pack target '${raw}'. Expected 'bp' or 'rp'.`);
}

function updateVeinConfigType(rootDir: string): void {
  const veinPath = path.join(rootDir, "vein.json");
  if (!fs.existsSync(veinPath)) return;
  const hasBp = fs.existsSync(path.join(rootDir, "behavior_pack"));
  const hasRp = fs.existsSync(path.join(rootDir, "resource_pack"));
  if (hasBp && hasRp) {
    saveConfig({ type: "addon" }, { dir: rootDir });
  } else if (hasBp) {
    saveConfig({ type: "bp" }, { dir: rootDir });
  } else if (hasRp) {
    saveConfig({ type: "rp" }, { dir: rootDir });
  }
}

export interface AddPackOptions {
  name?: string;
  desc?: string;
  script?: boolean;
  empty?: boolean;
  lang?: "ts" | "js";
}

export async function addPackCommand(
  targetArg: string,
  dirArg?: string,
  options: AddPackOptions = {}
): Promise<boolean> {
  const target = normalizePackTarget(targetArg);
  const rootDir = path.resolve(dirArg || ".");
  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const bpManifestPath = path.join(bpDir, "manifest.json");
  const rpManifestPath = path.join(rpDir, "manifest.json");

  if (!fs.existsSync(bpManifestPath) && !fs.existsSync(rpManifestPath)) {
    throw new Error(`No vein addon project found in ${rootDir}. Run 'vein init' first.`);
  }

  const localConf = loadLocalConfig(rootDir);
  const pkgPath = path.join(rootDir, "package.json");
  let pkgName: string | undefined;
  let pkgDesc: string | undefined;
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
        name?: string;
        description?: string;
      };
      pkgName = pkg.name;
      pkgDesc = pkg.description;
    } catch {
      // Ignore
    }
  }

  let existingHeaderName: string | undefined;
  let existingHeaderDesc: string | undefined;
  let minEngineVersion: [number, number, number] = [1, 21, 0];
  const refManifestPath = fs.existsSync(bpManifestPath) ? bpManifestPath : rpManifestPath;
  try {
    const refManifest = JSON.parse(fs.readFileSync(refManifestPath, "utf-8")) as BedrockManifest;
    existingHeaderName = refManifest.header?.name?.replace(/\s*\((BP|RP)\)$/i, "");
    existingHeaderDesc = refManifest.header?.description;
    if (Array.isArray(refManifest.header?.min_engine_version)) {
      minEngineVersion = refManifest.header.min_engine_version;
    }
  } catch {
    // Ignore
  }

  const projectName =
    options.name ||
    (typeof localConf.name === "string" ? localConf.name : undefined) ||
    existingHeaderName ||
    pkgName ||
    path.basename(rootDir);
  const projectDesc =
    options.desc ||
    existingHeaderDesc ||
    pkgDesc ||
    `${projectName} - Bedrock Addon created with vein`;

  const isEmpty = options.empty === true;
  const defaultIcon = createDefaultPackIconBuffer();

  if (target === "rp") {
    if (fs.existsSync(rpManifestPath)) {
      const linked = fs.existsSync(bpManifestPath) ? syncManifestDependencies(rootDir) : false;
      if (!linked) {
        logger.warn("Resource pack already exists in this project.");
      }
      updateVeinConfigType(rootDir);
      return false;
    }

    const { rpManifest } = generateManifests({
      name: projectName,
      description: projectDesc,
      hasBp: fs.existsSync(bpManifestPath),
      hasRp: true,
      hasScript: false,
      minEngineVersion,
    });

    if (!rpManifest) return false;

    fs.mkdirSync(rpDir, { recursive: true });
    fs.writeFileSync(rpManifestPath, JSON.stringify(rpManifest, null, 2) + "\n");

    const bpIconPath = path.join(bpDir, "pack_icon.png");
    const rpIconPath = path.join(rpDir, "pack_icon.png");
    if (fs.existsSync(bpIconPath)) {
      fs.copyFileSync(bpIconPath, rpIconPath);
    } else {
      fs.writeFileSync(rpIconPath, defaultIcon);
    }

    const textsDir = path.join(rpDir, "texts");
    fs.mkdirSync(textsDir, { recursive: true });
    fs.writeFileSync(
      path.join(textsDir, "languages.json"),
      JSON.stringify(["en_US"], null, 2) + "\n"
    );
    fs.writeFileSync(
      path.join(textsDir, "en_US.lang"),
      `pack.name=${projectName}\npack.description=${projectDesc}\n`
    );

    if (!isEmpty) {
      const texturesDir = path.join(rpDir, "textures");
      fs.mkdirSync(path.join(texturesDir, "items"), { recursive: true });
      fs.mkdirSync(path.join(texturesDir, "blocks"), { recursive: true });
      fs.mkdirSync(path.join(rpDir, "models", "entity"), { recursive: true });

      const cleanId = projectName.toLowerCase().replace(/[^a-z0-9_]/g, "_") || "vein_addon";
      fs.writeFileSync(
        path.join(texturesDir, "item_texture.json"),
        JSON.stringify(
          { resource_pack_name: cleanId, texture_name: "atlas.items", texture_data: {} },
          null,
          2
        ) + "\n"
      );
      fs.writeFileSync(
        path.join(texturesDir, "terrain_texture.json"),
        JSON.stringify(
          {
            resource_pack_name: cleanId,
            texture_name: "atlas.terrain",
            padding: 8,
            num_mip_levels: 4,
            texture_data: {},
          },
          null,
          2
        ) + "\n"
      );
    }

    if (fs.existsSync(bpManifestPath)) {
      syncManifestDependencies(rootDir);
    }
    updateVeinConfigType(rootDir);
    logger.success(`Added Resource Pack at ${rpDir}`);
    return true;
  }

  // target === "bp"
  if (fs.existsSync(bpManifestPath)) {
    logger.warn("Behavior pack already exists in this project.");
    if (fs.existsSync(rpManifestPath)) {
      syncManifestDependencies(rootDir);
    }
    updateVeinConfigType(rootDir);
    return false;
  }

  const hasScript = options.script !== false;
  const isTs = hasScript && options.lang !== "js";

  let serverVersion = "2.11.0";
  let serverUiVersion = "2.3.0";
  if (hasScript) {
    const spinner = logger.spinner("Fetching latest @minecraft/* versions from npm...");
    const mcVersions = await resolveMinecraftDependencies([
      "@minecraft/server",
      "@minecraft/server-ui",
    ]);
    serverVersion = mcVersions["@minecraft/server"] || "2.11.0";
    serverUiVersion = mcVersions["@minecraft/server-ui"] || "2.3.0";
    spinner.succeed(
      `Resolved dependencies: @minecraft/server@${serverVersion}, @minecraft/server-ui@${serverUiVersion}`
    );
  }

  const { bpManifest } = generateManifests({
    name: projectName,
    description: projectDesc,
    hasBp: true,
    hasRp: false,
    hasScript,
    minEngineVersion,
    serverVersion,
  });

  if (!bpManifest) return false;

  fs.mkdirSync(bpDir, { recursive: true });
  fs.writeFileSync(bpManifestPath, JSON.stringify(bpManifest, null, 2) + "\n");

  const rpIconPath = path.join(rpDir, "pack_icon.png");
  const bpIconPath = path.join(bpDir, "pack_icon.png");
  if (fs.existsSync(rpIconPath)) {
    fs.copyFileSync(rpIconPath, bpIconPath);
  } else {
    fs.writeFileSync(bpIconPath, defaultIcon);
  }

  if (!isEmpty) {
    for (const sub of ["entities", "items", "recipes", "loot_tables"]) {
      fs.mkdirSync(path.join(bpDir, sub), { recursive: true });
    }
  }

  if (hasScript) {
    if (isTs) {
      const srcDir = path.join(rootDir, "src");
      if (!fs.existsSync(srcDir)) {
        fs.mkdirSync(srcDir, { recursive: true });
        fs.writeFileSync(
          path.join(srcDir, "main.ts"),
          `import { world, type Player } from "@minecraft/server";\n\nworld.afterEvents.playerSpawn.subscribe((e) => {\n  const player: Player = e.player;\n  player.sendMessage("Welcome!");\n});\n`
        );
      }
      const tsconfigPath = path.join(rootDir, "tsconfig.json");
      if (!fs.existsSync(tsconfigPath)) {
        fs.writeFileSync(
          tsconfigPath,
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "Bundler",
                strict: true,
                skipLibCheck: true,
                noEmit: true,
              },
              include: ["src/**/*"],
            },
            null,
            2
          ) + "\n"
        );
      }
    } else {
      const scriptsDir = path.join(bpDir, "scripts");
      fs.mkdirSync(scriptsDir, { recursive: true });
      fs.writeFileSync(
        path.join(scriptsDir, "main.js"),
        `import { world } from "@minecraft/server";\n\nworld.afterEvents.playerSpawn.subscribe((e) => {\n  const player = e.player;\n  player.sendMessage("Welcome!");\n});\n`
      );
    }

    if (!fs.existsSync(pkgPath)) {
      const pkgJson: Record<string, unknown> = {
        name: projectName.toLowerCase().replace(/[^a-z0-9-_]/g, "-"),
        version: "1.0.0",
        description: projectDesc,
        type: "module",
        scripts: {
          build: "vein build",
          dev: "vein dev",
          validate: "vein validate",
          package: "vein package",
        },
        dependencies: {
          "@minecraft/server": serverVersion,
          "@minecraft/server-ui": serverUiVersion,
        },
      };
      if (isTs) {
        pkgJson.devDependencies = {
          "@types/node": "^22.0.0",
          typescript: "^5.0.0",
        };
      }
      fs.writeFileSync(pkgPath, JSON.stringify(pkgJson, null, 2) + "\n");
    }
  }

  if (fs.existsSync(rpManifestPath)) {
    syncManifestDependencies(rootDir);
  }
  updateVeinConfigType(rootDir);
  logger.success(`Added Behavior Pack at ${bpDir}`);
  return true;
}

export interface RemovePackOptions {
  force?: boolean;
  purgeScripts?: boolean;
}

export async function removePackCommand(
  targetArg: string,
  dirArg?: string,
  options: RemovePackOptions = {}
): Promise<boolean> {
  const target = normalizePackTarget(targetArg);
  const rootDir = path.resolve(dirArg || ".");
  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const hasBp = fs.existsSync(bpDir);
  const hasRp = fs.existsSync(rpDir);

  if (target === "rp") {
    if (!hasRp) {
      throw new Error(`No resource_pack found in ${rootDir}.`);
    }
    if (!hasBp && !options.force) {
      throw new Error(
        "Cannot remove resource_pack when it is the only pack in the project (pass --force to override)."
      );
    }

    let removedRpUuid: string | undefined;
    const rpManifestPath = path.join(rpDir, "manifest.json");
    if (fs.existsSync(rpManifestPath)) {
      try {
        const rpManifest = JSON.parse(fs.readFileSync(rpManifestPath, "utf-8")) as BedrockManifest;
        removedRpUuid = rpManifest.header?.uuid?.toLowerCase();
      } catch {
        // Ignore
      }
    }

    const mojang = findMojangPath({ projectDir: rootDir });
    if (mojang) {
      const linkDest = path.join(mojang.devResourcePacks, `${path.basename(rootDir)}_RP`);
      if (unlinkPackIfTargetMatches(rpDir, linkDest)) {
        logger.info(`Unlinked symlink ${linkDest}`);
      }
    }

    fs.rmSync(rpDir, { recursive: true, force: true });
    logger.success("Removed resource_pack directory.");

    const bpManifestPath = path.join(bpDir, "manifest.json");
    if (fs.existsSync(bpManifestPath)) {
      try {
        const bpManifest = JSON.parse(fs.readFileSync(bpManifestPath, "utf-8")) as BedrockManifest;
        if (Array.isArray(bpManifest.dependencies)) {
          const nextDeps = bpManifest.dependencies.filter((d) => {
            if (d.module_name) return true;
            if (removedRpUuid && d.uuid?.toLowerCase() === removedRpUuid) return false;
            return !d.uuid;
          });
          if (nextDeps.length !== bpManifest.dependencies.length) {
            if (nextDeps.length > 0) {
              bpManifest.dependencies = nextDeps;
            } else {
              delete bpManifest.dependencies;
            }
            fs.writeFileSync(bpManifestPath, JSON.stringify(bpManifest, null, 2) + "\n");
            logger.info("Removed Resource Pack dependency from behavior_pack/manifest.json.");
          }
        }
      } catch {
        // Ignore
      }
    }

    updateVeinConfigType(rootDir);
    return true;
  }

  // target === "bp"
  if (!hasBp) {
    throw new Error(`No behavior_pack found in ${rootDir}.`);
  }
  if (!hasRp && !options.force) {
    throw new Error(
      "Cannot remove behavior_pack when it is the only pack in the project (pass --force to override)."
    );
  }

  const mojang = findMojangPath({ projectDir: rootDir });
  if (mojang) {
    const linkDest = path.join(mojang.devBehaviorPacks, `${path.basename(rootDir)}_BP`);
    if (unlinkPackIfTargetMatches(bpDir, linkDest)) {
      logger.info(`Unlinked symlink ${linkDest}`);
    }
  }

  fs.rmSync(bpDir, { recursive: true, force: true });
  logger.success("Removed behavior_pack directory.");

  if (options.purgeScripts) {
    const srcDir = path.join(rootDir, "src");
    const tsconfigPath = path.join(rootDir, "tsconfig.json");
    if (fs.existsSync(srcDir)) {
      fs.rmSync(srcDir, { recursive: true, force: true });
      logger.info("Removed src/ directory (--purge-scripts).");
    }
    if (fs.existsSync(tsconfigPath)) {
      fs.rmSync(tsconfigPath, { force: true });
      logger.info("Removed tsconfig.json (--purge-scripts).");
    }
  } else if (fs.existsSync(path.join(rootDir, "src"))) {
    logger.info("Kept src/ directory (pass --purge-scripts to remove TypeScript sources too).");
  }

  updateVeinConfigType(rootDir);
  return true;
}
