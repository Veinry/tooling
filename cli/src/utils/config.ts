import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface VeinConfig {
  name?: string;
  type?: "addon" | "bp" | "rp";
  mojangPath?: string;
  instance?: string;
  [key: string]: unknown;
}

export function getGlobalConfigDir(): string {
  return path.join(os.homedir(), ".vein");
}

export function getGlobalConfigPath(): string {
  return path.join(getGlobalConfigDir(), "config.json");
}

export function getLocalConfigPath(targetDir: string = process.cwd()): string {
  return path.join(path.resolve(targetDir), "vein.json");
}

export function loadGlobalConfig(): VeinConfig {
  try {
    const globalPath = getGlobalConfigPath();
    if (fs.existsSync(globalPath)) {
      const raw = fs.readFileSync(globalPath, "utf-8");
      return JSON.parse(raw) as VeinConfig;
    }
  } catch {
    // Ignore read errors
  }
  return {};
}

export function loadLocalConfig(targetDir: string = process.cwd()): VeinConfig {
  try {
    const localPath = getLocalConfigPath(targetDir);
    if (fs.existsSync(localPath)) {
      const raw = fs.readFileSync(localPath, "utf-8");
      return JSON.parse(raw) as VeinConfig;
    }
  } catch {
    // Ignore read errors
  }
  return {};
}

export function loadMergedConfig(targetDir: string = process.cwd()): VeinConfig {
  const globalConf = loadGlobalConfig();
  const localConf = loadLocalConfig(targetDir);
  return { ...globalConf, ...localConf };
}

export function saveConfig(
  updates: Partial<VeinConfig>,
  opts: { global?: boolean; dir?: string } = {}
): string {
  if (opts.global) {
    const globalDir = getGlobalConfigDir();
    if (!fs.existsSync(globalDir)) {
      fs.mkdirSync(globalDir, { recursive: true });
    }
    const globalPath = getGlobalConfigPath();
    const current = loadGlobalConfig();
    const merged = { ...current, ...updates };
    fs.writeFileSync(globalPath, JSON.stringify(merged, null, 2) + "\n");
    return globalPath;
  }

  const targetDir = opts.dir ? path.resolve(opts.dir) : process.cwd();
  const localPath = getLocalConfigPath(targetDir);
  const current = loadLocalConfig(targetDir);
  const merged = { ...current, ...updates };
  fs.writeFileSync(localPath, JSON.stringify(merged, null, 2) + "\n");
  return localPath;
}
