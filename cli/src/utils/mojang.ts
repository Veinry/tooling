import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadMergedConfig } from "./config.js";

export interface MojangLocations {
  root: string;
  devBehaviorPacks: string;
  devResourcePacks: string;
  type:
    | "veinry"
    | "veinry-instance"
    | "retail"
    | "preview"
    | "custom"
    | "wsl"
    | "linux"
    | "config";
}

export interface FindMojangOptions {
  customPath?: string;
  instance?: string;
  projectDir?: string;
  veinryDataDir?: string;
}

export function getDefaultVeinryDataDir(
  platform: NodeJS.Platform = os.platform(),
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
    return path.join(localAppData, "veinry", "Veinry", "data");
  }
  const xdgDataHome = env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
  return path.join(xdgDataHome, "veinry");
}

export function resolveVeinryDataDir(
  platform: NodeJS.Platform = os.platform(),
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const defaultDir = getDefaultVeinryDataDir(platform, homeDir, env);
  const storageCfg = path.join(defaultDir, "storage-config.json");
  if (fs.existsSync(storageCfg)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(storageCfg, "utf-8")) as {
        custom_data_dir?: string | null;
      };
      const custom = parsed.custom_data_dir?.trim();
      if (custom && fs.existsSync(custom)) {
        return custom;
      }
    } catch {
      // Ignore malformed storage-config.json
    }
  }
  return fs.existsSync(defaultDir) ? defaultDir : null;
}

function hasMinecraftpeData(roamingMb: string): boolean {
  const sharedMcpe = path.join(roamingMb, "Users", "Shared", "games", "com.mojang", "minecraftpe");
  if (fs.existsSync(sharedMcpe)) return true;

  const usersDir = path.join(roamingMb, "Users");
  if (!fs.existsSync(usersDir)) return false;
  try {
    for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== "Shared") {
        if (fs.existsSync(path.join(usersDir, entry.name, "games", "com.mojang", "minecraftpe"))) {
          return true;
        }
      }
    }
  } catch {
    // Ignore read errors
  }
  return false;
}

export function resolveVeinryLinuxComMojang(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const usersDir = path.join(
    dataDir,
    "linux-engine",
    "compatdata",
    "pfx",
    "drive_c",
    "users"
  );
  if (!fs.existsSync(usersDir)) {
    return null;
  }

  const currentUser = env.USER?.trim();
  const pickShared = (userFolder: string) =>
    path.join(
      usersDir,
      userFolder,
      "AppData",
      "Roaming",
      "Minecraft Bedrock",
      "Users",
      "Shared",
      "games",
      "com.mojang"
    );

  // 1. Active Linux user with real minecraftpe data
  if (currentUser && currentUser !== "root") {
    const mb = path.join(usersDir, currentUser, "AppData", "Roaming", "Minecraft Bedrock");
    if (hasMinecraftpeData(mb)) {
      return pickShared(currentUser);
    }
  }

  // 2. Any Wine profile with real minecraftpe data
  try {
    const entries = fs
      .readdirSync(usersDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== "Public")
      .map((e) => e.name)
      .sort();
    for (const name of entries) {
      const mb = path.join(usersDir, name, "AppData", "Roaming", "Minecraft Bedrock");
      if (hasMinecraftpeData(mb)) {
        return pickShared(name);
      }
    }
    // 3. Fallback to current user or first existing profile's com.mojang
    if (currentUser && currentUser !== "root") {
      const candidate = pickShared(currentUser);
      if (fs.existsSync(candidate) || fs.existsSync(path.join(usersDir, currentUser))) {
        return candidate;
      }
    }
    for (const name of entries) {
      const candidate = pickShared(name);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Ignore read errors
  }

  return null;
}

export function listVeinryInstances(dataDir: string): Array<{ id: string; comMojang: string }> {
  const instancesDir = path.join(dataDir, "instances");
  if (!fs.existsSync(instancesDir)) return [];
  try {
    return fs
      .readdirSync(instancesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({
        id: e.name,
        comMojang: path.join(instancesDir, e.name, "games", "com.mojang"),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

export function resolveVeinryInstanceComMojang(
  dataDir: string,
  instanceQuery: string
): string | null {
  const q = instanceQuery.trim().toLowerCase();
  if (!q) return null;
  const instances = listVeinryInstances(dataDir);
  const exact = instances.find((i) => i.id.toLowerCase() === q);
  if (exact) return exact.comMojang;

  const normalizedQ = q.replace(/[^a-z0-9]+/g, "-");
  const prefixMatch = instances.find((i) => i.id.toLowerCase().startsWith(normalizedQ));
  if (prefixMatch) return prefixMatch.comMojang;

  const partialMatch = instances.find((i) => i.id.toLowerCase().includes(normalizedQ));
  return partialMatch ? partialMatch.comMojang : null;
}

export function findMojangPath(
  opts: FindMojangOptions | string = {},
  legacyProjectDir: string = process.cwd()
): MojangLocations | null {
  const normalizedOpts: FindMojangOptions =
    typeof opts === "string"
      ? { customPath: opts, projectDir: legacyProjectDir }
      : opts;

  const projectDir = normalizedOpts.projectDir ?? process.cwd();
  const config = loadMergedConfig(projectDir);

  // 1. Direct custom CLI path
  if (normalizedOpts.customPath) {
    const resolved = path.resolve(normalizedOpts.customPath);
    if (fs.existsSync(resolved)) {
      return makeLocations(resolved, "custom");
    }
    return null;
  }

  // 2. Explicit Veinry instance (--instance or vein.json instance)
  const targetInstance =
    normalizedOpts.instance ??
    (typeof config.instance === "string" ? config.instance : undefined);
  const veinryDataDir = normalizedOpts.veinryDataDir ?? resolveVeinryDataDir();

  if (targetInstance && veinryDataDir) {
    const instComMojang = resolveVeinryInstanceComMojang(veinryDataDir, targetInstance);
    if (instComMojang) {
      return makeLocations(instComMojang, "veinry-instance", false);
    }
    return null;
  }

  // 3. Config file mojangPath
  if (config.mojangPath && typeof config.mojangPath === "string") {
    const confPath = path.resolve(config.mojangPath);
    if (fs.existsSync(confPath)) {
      return makeLocations(confPath, "config");
    }
  }

  // 4. Environment variables
  const envCustom = process.env.VEIN_MOJANG_PATH || process.env.BEDROCK_MOJANG_PATH;
  if (envCustom) {
    const envPath = path.resolve(envCustom);
    if (fs.existsSync(envPath)) {
      return makeLocations(envPath, "custom");
    }
  }

  const platform = os.platform();

  if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

    const gdkShared = path.join(
      appData,
      "Minecraft Bedrock",
      "Users",
      "Shared",
      "games",
      "com.mojang"
    );
    if (fs.existsSync(gdkShared)) {
      return makeLocations(gdkShared, "retail");
    }

    const gdkPreviewShared = path.join(
      appData,
      "Minecraft Bedrock Preview",
      "Users",
      "Shared",
      "games",
      "com.mojang"
    );
    if (fs.existsSync(gdkPreviewShared)) {
      return makeLocations(gdkPreviewShared, "preview");
    }

    const retail = path.join(
      localAppData,
      "Packages",
      "Microsoft.MinecraftUWP_8wekyb3d8bbwe",
      "LocalState",
      "games",
      "com.mojang"
    );
    if (fs.existsSync(retail)) {
      return makeLocations(retail, "retail");
    }

    const preview = path.join(
      localAppData,
      "Packages",
      "Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe",
      "LocalState",
      "games",
      "com.mojang"
    );
    if (fs.existsSync(preview)) {
      return makeLocations(preview, "preview");
    }
  }

  if (platform === "linux") {
    // 1. Veinry Launcher Linux Engine runtime com.mojang
    if (veinryDataDir) {
      const veinryComMojang = resolveVeinryLinuxComMojang(veinryDataDir);
      if (veinryComMojang) {
        return makeLocations(veinryComMojang, "veinry");
      }
    }

    // 2. BedrockOnLinux
    const bolBase = path.join(os.homedir(), ".local", "share", "bedrock-on-linux");
    if (fs.existsSync(bolBase)) {
      const profilesDir = path.join(bolBase, "profiles");
      if (fs.existsSync(profilesDir)) {
        try {
          for (const prof of fs.readdirSync(profilesDir)) {
            const sharedPfx = path.join(
              profilesDir,
              prof,
              "compatdata",
              "pfx",
              "drive_c",
              "users",
              "steamuser",
              "AppData",
              "Roaming",
              "Minecraft Bedrock",
              "Users",
              "Shared",
              "games",
              "com.mojang"
            );
            if (fs.existsSync(sharedPfx)) {
              return makeLocations(sharedPfx, "linux");
            }
          }
        } catch {
          // Ignore
        }
      }

      const defaultShared = path.join(
        bolBase,
        "compatdata",
        "pfx",
        "drive_c",
        "users",
        "steamuser",
        "AppData",
        "Roaming",
        "Minecraft Bedrock",
        "Users",
        "Shared",
        "games",
        "com.mojang"
      );
      if (fs.existsSync(defaultShared)) {
        return makeLocations(defaultShared, "linux");
      }
    }

    // 3. WSL
    try {
      const isWsl =
        Boolean(process.env.WSL_DISTRO_NAME) ||
        fs.readFileSync("/proc/version", "utf-8").toLowerCase().includes("microsoft");
      if (isWsl) {
        const mntCUsers = "/mnt/c/Users";
        if (fs.existsSync(mntCUsers)) {
          for (const u of fs.readdirSync(mntCUsers)) {
            const gdk = path.join(
              mntCUsers,
              u,
              "AppData",
              "Roaming",
              "Minecraft Bedrock",
              "Users",
              "Shared",
              "games",
              "com.mojang"
            );
            if (fs.existsSync(gdk)) {
              return makeLocations(gdk, "wsl");
            }
            const retail = path.join(
              mntCUsers,
              u,
              "AppData",
              "Local",
              "Packages",
              "Microsoft.MinecraftUWP_8wekyb3d8bbwe",
              "LocalState",
              "games",
              "com.mojang"
            );
            if (fs.existsSync(retail)) {
              return makeLocations(retail, "wsl");
            }
          }
        }
      }
    } catch {
      // Ignore
    }

    // 4. Native mcpelauncher
    const linuxMcpelauncherPaths = [
      path.join(
        os.homedir(),
        ".var",
        "app",
        "io.mrarm.mcpelauncher",
        "data",
        "mcpelauncher",
        "games",
        "com.mojang"
      ),
      path.join(os.homedir(), ".local", "share", "mcpelauncher", "games", "com.mojang"),
    ];
    for (const p of linuxMcpelauncherPaths) {
      if (fs.existsSync(p)) {
        return makeLocations(p, "linux");
      }
    }
  }

  return null;
}

function makeLocations(
  root: string,
  type: MojangLocations["type"],
  normalizeShared: boolean = true
): MojangLocations {
  let packsRoot = root;
  if (normalizeShared) {
    try {
      const sharedCandidate = path.resolve(root, "..", "..", "..", "Shared", "games", "com.mojang");
      if (fs.existsSync(sharedCandidate)) {
        packsRoot = sharedCandidate;
      }
    } catch {
      // Ignore
    }
  }

  return {
    root: packsRoot,
    devBehaviorPacks: path.join(packsRoot, "development_behavior_packs"),
    devResourcePacks: path.join(packsRoot, "development_resource_packs"),
    type,
  };
}

export function linkPack(sourceDir: string, destDir: string): void {
  const resolvedSource = path.resolve(sourceDir);
  const resolvedDest = path.resolve(destDir);

  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Source pack directory not found: ${resolvedSource}`);
  }

  const parent = path.dirname(resolvedDest);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }

  if (fs.existsSync(resolvedDest) || isSymlink(resolvedDest)) {
    const stat = fs.lstatSync(resolvedDest);
    if (stat.isSymbolicLink()) {
      const currentTarget = path.resolve(
        path.dirname(resolvedDest),
        fs.readlinkSync(resolvedDest)
      );
      if (currentTarget === resolvedSource) {
        return;
      }
      fs.unlinkSync(resolvedDest);
    } else {
      throw new Error(
        `Destination path exists and is not a symlink: ${resolvedDest}. Remove or rename it manually.`
      );
    }
  }

  const symlinkType = os.platform() === "win32" ? "junction" : "dir";
  fs.symlinkSync(resolvedSource, resolvedDest, symlinkType);
}

export function unlinkPackIfTargetMatches(sourceDir: string, destDir: string): boolean {
  const resolvedSource = path.resolve(sourceDir);
  const resolvedDest = path.resolve(destDir);
  if (!isSymlink(resolvedDest)) {
    return false;
  }
  try {
    const currentTarget = path.resolve(
      path.dirname(resolvedDest),
      fs.readlinkSync(resolvedDest)
    );
    if (currentTarget === resolvedSource) {
      fs.unlinkSync(resolvedDest);
      return true;
    }
  } catch {
    // Ignore symlink read/unlink errors
  }
  return false;
}

function isSymlink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}
