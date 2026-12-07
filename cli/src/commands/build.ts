import fs from "node:fs";
import path from "node:path";
import { runBuild } from "../utils/bundler.js";
import {
  syncManifestDependencies,
  addResourcePack,
} from "../utils/manifest.js";
import { validateCommand } from "./validate.js";
import { logger } from "../utils/logger.js";

export interface BuildOptions {
  minify?: boolean;
  sourcemap?: boolean;
}

export async function buildCommand(
  dirArg?: string,
  options: BuildOptions = {}
): Promise<boolean> {
  const rootDir = path.resolve(dirArg || ".");
  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const bpManifestPath = path.join(bpDir, "manifest.json");
  const rpManifestPath = path.join(rpDir, "manifest.json");

  if (!fs.existsSync(bpManifestPath) && !fs.existsSync(rpManifestPath)) {
    logger.error(`No behavior_pack or resource_pack manifest.json found in ${rootDir}`);
    return false;
  }

  if (fs.existsSync(bpManifestPath)) {
    syncManifestDependencies(rootDir);
  }

  if (fs.existsSync(bpManifestPath) && fs.existsSync(rpDir) && !fs.existsSync(rpManifestPath)) {
    logger.info("Found resource_pack folder without manifest. Initializing Resource Pack...");
    addResourcePack(rootDir);
  }

  const srcDir = path.join(rootDir, "src");
  const hasSrc = fs.existsSync(srcDir);
  const hasBp = fs.existsSync(bpManifestPath);

  // Compile TypeScript scripts only when Behavior Pack exists and src/ is present
  if (hasSrc && !hasBp) {
    logger.info("No behavior_pack/manifest.json found. Skipping script bundling.");
  } else if (hasSrc && hasBp) {
    let entryPoint = "";
    if (fs.existsSync(path.join(srcDir, "main.ts"))) {
      entryPoint = path.join(srcDir, "main.ts");
    } else if (fs.existsSync(path.join(srcDir, "index.ts"))) {
      entryPoint = path.join(srcDir, "index.ts");
    } else {
      const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
      if (files.length > 0) {
        entryPoint = path.join(srcDir, files[0]);
      }
    }

    if (entryPoint) {
      const outDir = path.join(bpDir, "scripts");
      if (!fs.existsSync(outDir)) {
        fs.mkdirSync(outDir, { recursive: true });
      }
      const outFile = path.join(outDir, "main.js");

      const spinner = logger.spinner(
        `Bundling ${path.relative(rootDir, entryPoint)} -> ${path.relative(rootDir, outFile)}...`
      );
      try {
        const startTime = Date.now();
        await runBuild({
          entryPoints: [entryPoint],
          outfile: outFile,
          bundle: true,
          format: "esm",
          target: "es2022",
          platform: "neutral",
          minify: options.minify ?? false,
          sourcemap: options.sourcemap ?? true,
          external: ["@minecraft/*"],
        });
        const duration = Date.now() - startTime;
        spinner.succeed(`Build succeeded in ${duration}ms (${path.relative(rootDir, outFile)})`);
      } catch (err) {
        spinner.fail("Build failed");
        logger.error((err as Error).message);
        return false;
      }
    } else {
      logger.warn("No TypeScript entry point (.ts) found in 'src/'. Skipping bundling.");
    }
  }

  // Validate manifests + JSON/JSONC files + script entry existence
  return validateCommand(rootDir, { checkScriptEntry: true });
}
