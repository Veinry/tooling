import fs from "node:fs";
import path from "node:path";
import archiver from "archiver";
import { buildCommand } from "./build.js";
import { logger } from "../utils/logger.js";

export interface PackageOptions {
  output?: string;
  name?: string;
  includeSourcemaps?: boolean;
}

function addFilteredDirectory(
  archive: archiver.Archiver,
  sourceDir: string,
  destPrefix: string | false,
  includeSourcemaps: boolean
): void {
  archive.glob(
    "**/*",
    {
      cwd: sourceDir,
      dot: false,
      ignore: includeSourcemaps ? [] : ["**/*.map"],
    },
    destPrefix ? { prefix: destPrefix } : undefined
  );
}

function archiveDirectory(
  sourceDir: string,
  destZipPath: string,
  includeSourcemaps: boolean
): Promise<number> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destZipPath);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", () => resolve(archive.pointer()));
    archive.on("error", (err) => reject(err));
    archive.pipe(output);

    addFilteredDirectory(archive, sourceDir, false, includeSourcemaps);
    void archive.finalize();
  });
}

function archiveMultiple(
  entries: Array<{ dir: string; prefix: string }>,
  destZipPath: string,
  includeSourcemaps: boolean
): Promise<number> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destZipPath);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", () => resolve(archive.pointer()));
    archive.on("error", (err) => reject(err));
    archive.pipe(output);

    for (const entry of entries) {
      addFilteredDirectory(archive, entry.dir, entry.prefix, includeSourcemaps);
    }

    void archive.finalize();
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function packageCommand(
  dirArg?: string,
  options: PackageOptions = {}
): Promise<string[]> {
  const rootDir = path.resolve(dirArg || ".");
  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const hasBp = fs.existsSync(path.join(bpDir, "manifest.json"));
  const hasRp = fs.existsSync(path.join(rpDir, "manifest.json"));

  if (!hasBp && !hasRp) {
    throw new Error(`No behavior_pack or resource_pack manifest.json found in ${rootDir}.`);
  }

  const includeSourcemaps = options.includeSourcemaps ?? false;
  logger.info("Building & validating project before packaging...");
  const buildOk = await buildCommand(rootDir, {
    sourcemap: includeSourcemaps,
  });
  if (!buildOk) {
    throw new Error("Build or validation failed. Aborting package.");
  }

  const outDir = options.output
    ? path.resolve(rootDir, options.output)
    : path.join(rootDir, "dist");
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const baseName = options.name || path.basename(rootDir);
  const spinner = logger.spinner("Packaging Bedrock Addon...");

  try {
    const generatedFiles: Array<{ path: string; size: number }> = [];

    if (hasBp) {
      const bpZipPath = path.join(outDir, `${baseName}_BP.mcpack`);
      const size = await archiveDirectory(bpDir, bpZipPath, includeSourcemaps);
      generatedFiles.push({ path: bpZipPath, size });
    }

    if (hasRp) {
      const rpZipPath = path.join(outDir, `${baseName}_RP.mcpack`);
      const size = await archiveDirectory(rpDir, rpZipPath, includeSourcemaps);
      generatedFiles.push({ path: rpZipPath, size });
    }

    if (hasBp && hasRp) {
      const mcaddonPath = path.join(outDir, `${baseName}.mcaddon`);
      const size = await archiveMultiple(
        [
          { dir: bpDir, prefix: `${baseName}_BP` },
          { dir: rpDir, prefix: `${baseName}_RP` },
        ],
        mcaddonPath,
        includeSourcemaps
      );
      generatedFiles.push({ path: mcaddonPath, size });
    }

    spinner.succeed("Packaging complete!");
    logger.info("Generated distribution packages:");
    for (const f of generatedFiles) {
      logger.success(`  ${path.relative(rootDir, f.path)} (${formatBytes(f.size)})`);
    }
    return generatedFiles.map((f) => f.path);
  } catch (err) {
    spinner.fail("Packaging failed");
    throw err;
  }
}
