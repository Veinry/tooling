import fs from "node:fs";
import path from "node:path";
import chokidar from "chokidar";
import pc from "picocolors";
import { buildCommand } from "./build.js";
import { validateCommand } from "./validate.js";
import { findMojangPath, linkPack } from "../utils/mojang.js";
import { saveConfig } from "../utils/config.js";
import { BedrockHotReloadServer } from "../utils/wsserver.js";
import { logger } from "../utils/logger.js";
import { getLastManifestSyncTime } from "../utils/manifest.js";

export interface DevOptions {
  path?: string;
  instance?: string;
  link?: boolean;
  save?: boolean;
  port?: number;
  ws?: boolean;
}

export async function devCommand(
  dirArg?: string,
  options: DevOptions = {}
): Promise<void> {
  const rootDir = path.resolve(dirArg || ".");
  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const hasBp = fs.existsSync(path.join(bpDir, "manifest.json"));
  let hasRp = fs.existsSync(path.join(rpDir, "manifest.json"));

  if (!hasBp && !hasRp) {
    logger.error(`No behavior_pack or resource_pack manifest.json found in ${rootDir}. Run 'vein init' first.`);
    process.exit(1);
  }

  const folderName = path.basename(rootDir);

  if (options.save && (options.path || options.instance)) {
    saveConfig(
      {
        ...(options.path ? { mojangPath: path.resolve(options.path) } : {}),
        ...(options.instance ? { instance: options.instance } : {}),
      },
      { dir: rootDir }
    );
    logger.success("Saved target settings to vein.json");
  }

  // 1. Initial build & validation
  logger.info("Executing initial build & validation...");
  const initialBuildOk = await buildCommand(rootDir);
  if (!initialBuildOk) {
    logger.warn("Initial build had validation errors. Continuing dev watcher...");
  }

  // 2. Link packs to com.mojang
  const shouldLink = options.link !== false;
  const mojang = shouldLink
    ? findMojangPath({
        customPath: options.path,
        instance: options.instance,
        projectDir: rootDir,
      })
    : null;

  if (shouldLink) {
    if (!mojang) {
      logger.warn("Minecraft com.mojang directory not found.");
      logger.warn("Tip: Run 'vein set-path <path>', pass '-p <path>', or set VEIN_MOJANG_PATH.");
      logger.warn("Continuing in watch-only mode (without symlinking).");
    } else {
      logger.info(`Found com.mojang (${mojang.type}): ${mojang.root}`);
      if (mojang.type === "veinry-instance") {
        logger.info(
          "Note: Veinry Launcher currently syncs managed packs on Play; runtime Shared/games/com.mojang is used by default when --instance is omitted."
        );
      }

      if (hasBp) {
        const destBp = path.join(mojang.devBehaviorPacks, `${folderName}_BP`);
        try {
          linkPack(bpDir, destBp);
          logger.success(`Linked Behavior Pack -> ${destBp}`);
        } catch (err) {
          logger.error(`Failed to link Behavior Pack: ${(err as Error).message}`);
        }
      }

      if (hasRp) {
        const destRp = path.join(mojang.devResourcePacks, `${folderName}_RP`);
        try {
          linkPack(rpDir, destRp);
          logger.success(`Linked Resource Pack -> ${destRp}`);
        } catch (err) {
          logger.error(`Failed to link Resource Pack: ${(err as Error).message}`);
        }
      }
    }
  }

  // 3. Start WebSocket Hot Reload server (useful whenever BP scripts or functions exist)
  const enableWs = options.ws !== false;
  let hotReloadServer: BedrockHotReloadServer | null = null;
  let wsPort = options.port ? Number(options.port) : 8000;

  if (enableWs) {
    try {
      hotReloadServer = new BedrockHotReloadServer(wsPort);
      wsPort = await hotReloadServer.start();
      console.log();
      logger.info(
        pc.bold(`Hot Reload WebSocket server active on ${pc.cyan(`ws://localhost:${wsPort}`)}`)
      );
      logger.info(
        pc.yellow(`To connect in Minecraft (cheats on): ${pc.bold(`/connect localhost:${wsPort}`)}`)
      );
      console.log();
    } catch (err) {
      logger.error(`Failed to start WebSocket hot reload server: ${(err as Error).message}`);
    }
  }

  // 4. Start file watcher
  const srcDir = path.join(rootDir, "src");
  const watchPaths: string[] = [];
  if (hasBp && fs.existsSync(srcDir)) watchPaths.push(srcDir);
  if (hasBp) watchPaths.push(bpDir);
  if (hasRp) watchPaths.push(rpDir);
  const pkgJsonPath = path.join(rootDir, "package.json");
  if (hasBp && fs.existsSync(pkgJsonPath)) watchPaths.push(pkgJsonPath);

  logger.info(
    `Watching: ${watchPaths.map((p) => path.relative(rootDir, p)).join(", ")}`
  );
  logger.info("Press Ctrl+C to stop.");

  let isRebuilding = false;
  let queuedFilePath: string | null = null;
  let rebuildTimeout: ReturnType<typeof setTimeout> | null = null;
  let lastReloadTime = 0;
  const RELOAD_COOLDOWN_MS = 1200;
  const DEBOUNCE_MS = 350;

  const ignoredPatterns: (RegExp | string)[] = [
    /(^|[/\\])\../,
    /node_modules/,
    /dist/,
  ];

  if (fs.existsSync(srcDir)) {
    ignoredPatterns.push(/(^|[/\\])behavior_pack[/\\]scripts([/\\].*)?$/);
  } else {
    ignoredPatterns.push(/\.map$/);
  }

  const watcher = chokidar.watch(watchPaths, {
    ignored: ignoredPatterns,
    persistent: true,
    ignoreInitial: true,
  });

  const triggerMinecraftReload = async () => {
    if (!hotReloadServer) return;
    if (hotReloadServer.clientCount > 0) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const elapsed = Date.now() - lastReloadTime;
      if (elapsed < RELOAD_COOLDOWN_MS) {
        await new Promise((resolve) => setTimeout(resolve, RELOAD_COOLDOWN_MS - elapsed));
      }
      hotReloadServer.reload();
      lastReloadTime = Date.now();
      logger.success("Sent /reload to Minecraft via WebSocket");
    } else {
      logger.info(
        `Hot reload skipped (run /connect localhost:${wsPort} in game to enable live /reload)`
      );
    }
  };

  const scheduleRebuild = (filePath: string) => {
    queuedFilePath = filePath;
    if (rebuildTimeout) clearTimeout(rebuildTimeout);
    rebuildTimeout = setTimeout(() => {
      rebuildTimeout = null;
      if (!isRebuilding && queuedFilePath) {
        const target = queuedFilePath;
        queuedFilePath = null;
        void runRebuildCycle(target);
      }
    }, DEBOUNCE_MS);
  };

  const runRebuildCycle = async (triggerPath: string) => {
    isRebuilding = true;
    const rel = path.relative(rootDir, triggerPath);
    const isManifestOrPkg =
      triggerPath.endsWith("manifest.json") || triggerPath.endsWith("package.json");
    const isSrcChange = fs.existsSync(srcDir) && triggerPath.startsWith(srcDir);
    const isRpChange = hasRp && triggerPath.startsWith(rpDir);

    try {
      if (!hasRp && fs.existsSync(rpDir)) {
        hasRp = true;
        watcher.add(rpDir);
        logger.info("Detected new Resource Pack. Watching resource_pack...");
        if (shouldLink && mojang) {
          const destRp = path.join(mojang.devResourcePacks, `${folderName}_RP`);
          try {
            linkPack(rpDir, destRp);
            logger.success(`Linked Resource Pack -> ${destRp}`);
          } catch (err) {
            logger.error(`Failed to link Resource Pack: ${(err as Error).message}`);
          }
        }
      }

      if (hasBp && (isSrcChange || triggerPath.endsWith("package.json"))) {
        const buildOk = await buildCommand(rootDir);
        if (buildOk) {
          await triggerMinecraftReload();
        }
      } else {
        const validOk = await validateCommand(rootDir, { checkScriptEntry: false });
        if (validOk && !isManifestOrPkg && !isRpChange) {
          // BP functions/scripts/loot_tables/recipes can benefit from /reload
          await triggerMinecraftReload();
        }
      }

      if (isManifestOrPkg) {
        logger.warn(
          "manifest.json / package.json changed. Re-enter the world in Minecraft to apply manifest changes."
        );
      } else if (isRpChange) {
        logger.info(
          `Resource Pack updated (${rel}). Re-enter the world or reload resources in Minecraft to see visual changes.`
        );
      }
    } catch (err) {
      logger.error(`Error during rebuild: ${(err as Error).message}`);
    } finally {
      isRebuilding = false;
      if (queuedFilePath) {
        const nextTarget = queuedFilePath;
        queuedFilePath = null;
        scheduleRebuild(nextTarget);
      }
    }
  };

  const triggerRebuild = (filePath: string) => {
    if (
      filePath.endsWith("manifest.json") &&
      Date.now() - getLastManifestSyncTime() < 600
    ) {
      return;
    }
    const rel = path.relative(rootDir, filePath);
    logger.info(`Change detected in ${rel}`);

    if (isRebuilding) {
      queuedFilePath = filePath;
      return;
    }
    scheduleRebuild(filePath);
  };

  watcher.on("change", triggerRebuild);
  watcher.on("add", triggerRebuild);
  watcher.on("unlink", triggerRebuild);

  process.on("SIGINT", async () => {
    logger.info("Stopping dev server and watcher...");
    await watcher.close();
    if (hotReloadServer) {
      await hotReloadServer.stop();
    }
    process.exit(0);
  });
}
