import fs from "node:fs";
import path from "node:path";
import {
  generateManifests,
  createDefaultPackIconBuffer,
} from "../utils/manifest.js";
import { addPackCommand } from "./packOps.js";
import { saveConfig } from "../utils/config.js";
import { resolveMinecraftDependencies } from "../utils/npm.js";
import { logger } from "../utils/logger.js";

export type ProjectTypeOption = "addon" | "bp" | "rp";

export interface InitOptions {
  name?: string;
  desc?: string;
  type?: ProjectTypeOption;
  rp?: boolean;
  script?: boolean;
  empty?: boolean;
  lang?: "ts" | "js";
  path?: string;
  instance?: string;
}

export async function initCommand(
  targetDirArg: string | undefined,
  options: InitOptions
): Promise<void> {
  const targetDir = path.resolve(targetDirArg || ".");
  const projectName = options.name || path.basename(targetDir) || "my-bedrock-addon";
  const projectDesc = options.desc || `${projectName} - Bedrock Addon created with vein`;

  let projectType: ProjectTypeOption = options.type || "addon";
  if (!["addon", "bp", "rp"].includes(projectType)) {
    throw new Error(`Invalid --type '${projectType}'. Expected 'addon', 'bp', or 'rp'.`);
  }
  if (options.rp === false && projectType === "addon") {
    projectType = "bp";
  }

  const hasBp = projectType === "addon" || projectType === "bp";
  const hasRp = projectType === "addon" || projectType === "rp";
  const hasScript = hasBp && options.script !== false;
  const isTs = hasScript && options.lang !== "js";
  const isEmpty = options.empty === true;

  const existingBpManifest = path.join(targetDir, "behavior_pack", "manifest.json");
  const existingRpManifest = path.join(targetDir, "resource_pack", "manifest.json");

  if (fs.existsSync(existingBpManifest) || fs.existsSync(existingRpManifest)) {
    if (fs.existsSync(existingBpManifest) && hasRp && !fs.existsSync(existingRpManifest)) {
      logger.info("Existing Behavior Pack project detected without Resource Pack.");
      await addPackCommand("rp", targetDir, {
        name: projectName,
        desc: projectDesc,
        empty: isEmpty,
      });
      return;
    }
    if (fs.existsSync(existingRpManifest) && hasBp && !fs.existsSync(existingBpManifest)) {
      logger.info("Existing Resource Pack project detected without Behavior Pack.");
      await addPackCommand("bp", targetDir, {
        name: projectName,
        desc: projectDesc,
        script: options.script,
        empty: isEmpty,
        lang: options.lang,
      });
      return;
    }
    logger.warn("Project is already initialized in this directory.");
    return;
  }

  logger.info(`Scaffolding Bedrock ${projectType} project: ${projectName}`);
  logger.info(`Directory: ${targetDir}`);
  logger.info(
    `Packs: ${[hasBp ? "BP" : null, hasRp ? "RP" : null].filter(Boolean).join("+")} | Scripting: ${
      hasScript ? (isTs ? "TypeScript" : "JavaScript") : "Disabled"
    }${isEmpty ? " | Layout: Minimal" : ""}`
  );

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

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

  const { bpManifest, rpManifest } = generateManifests({
    name: projectName,
    description: projectDesc,
    hasBp,
    hasRp,
    hasScript,
    minEngineVersion: [1, 21, 0],
    serverVersion,
  });

  const defaultIcon = createDefaultPackIconBuffer();

  // 1. Behavior Pack
  if (hasBp && bpManifest) {
    const bpDir = path.join(targetDir, "behavior_pack");
    fs.mkdirSync(bpDir, { recursive: true });
    fs.writeFileSync(
      path.join(bpDir, "manifest.json"),
      JSON.stringify(bpManifest, null, 2) + "\n"
    );
    fs.writeFileSync(path.join(bpDir, "pack_icon.png"), defaultIcon);

    if (!isEmpty) {
      for (const sub of ["entities", "items", "recipes", "loot_tables"]) {
        fs.mkdirSync(path.join(bpDir, sub), { recursive: true });
      }
    }
  }

  // 2. Resource Pack
  if (hasRp && rpManifest) {
    const rpDir = path.join(targetDir, "resource_pack");
    fs.mkdirSync(rpDir, { recursive: true });
    fs.writeFileSync(
      path.join(rpDir, "manifest.json"),
      JSON.stringify(rpManifest, null, 2) + "\n"
    );
    fs.writeFileSync(path.join(rpDir, "pack_icon.png"), defaultIcon);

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
          {
            resource_pack_name: cleanId,
            texture_name: "atlas.items",
            texture_data: {},
          },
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
  }

  // 3. Scripts / Source code (if enabled)
  if (hasScript) {
    const starterCodeTs = `import { world, type Player } from "@minecraft/server";

world.afterEvents.playerSpawn.subscribe((e) => {
  const player: Player = e.player;
  player.sendMessage("Welcome!");
});
`;
    const starterCodeJs = `import { world } from "@minecraft/server";

world.afterEvents.playerSpawn.subscribe((e) => {
  const player = e.player;
  player.sendMessage("Welcome!");
});
`;

    if (isTs) {
      const srcDir = path.join(targetDir, "src");
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, "main.ts"), starterCodeTs);

      const tsconfig = {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      };
      fs.writeFileSync(
        path.join(targetDir, "tsconfig.json"),
        JSON.stringify(tsconfig, null, 2) + "\n"
      );
    } else {
      const scriptsDir = path.join(targetDir, "behavior_pack", "scripts");
      fs.mkdirSync(scriptsDir, { recursive: true });
      fs.writeFileSync(path.join(scriptsDir, "main.js"), starterCodeJs);
    }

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
    fs.writeFileSync(
      path.join(targetDir, "package.json"),
      JSON.stringify(pkgJson, null, 2) + "\n"
    );
  }

  // 4. vein.json config
  saveConfig(
    {
      name: projectName,
      type: projectType,
      mojangPath: options.path ? path.resolve(options.path) : undefined,
      instance: options.instance || undefined,
    },
    { dir: targetDir }
  );

  // 5. .gitignore
  const gitignoreLines = ["# Dependencies", "node_modules/", "", "# Build outputs", "dist/"];
  if (isTs) {
    gitignoreLines.push("behavior_pack/scripts/");
  }
  gitignoreLines.push(
    "",
    "# vein cache & local overrides",
    ".vein/",
    "*.local.json",
    "",
    "# Logs & OS",
    "*.log",
    ".DS_Store",
    "Thumbs.db",
    ".vscode/",
    ".idea/"
  );
  fs.writeFileSync(path.join(targetDir, ".gitignore"), gitignoreLines.join("\n") + "\n");

  // 6. README.md
  const readmeContent = `# ${projectName}

${projectDesc}

## Development

Link packs to Minecraft Bedrock and start live watcher${hasScript ? " + hot reload" : ""}:
\`\`\`bash
vein dev
\`\`\`

${
  hasScript
    ? `In your Minecraft world (cheats enabled), connect to hot reload:
\`\`\`
/connect localhost:8000
\`\`\`
`
    : ""
}Validate manifests and JSON/JSONC files:
\`\`\`bash
vein validate
\`\`\`

Build and package into \`.mcaddon\` / \`.mcpack\`:
\`\`\`bash
vein build
vein package
\`\`\`
`;
  fs.writeFileSync(path.join(targetDir, "README.md"), readmeContent);

  logger.success(`Project initialized successfully at ${targetDir}`);
  if (options.path) {
    logger.success(`Configured com.mojang path: ${path.resolve(options.path)}`);
  }
  logger.info(`Run: cd ${targetDirArg || "."} && vein dev`);
}
