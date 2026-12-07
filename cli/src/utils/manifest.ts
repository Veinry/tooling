import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { v4 as uuidv4, validate as validateUuid } from "uuid";
import { parseJsonc } from "./jsonc.js";
import { logger } from "./logger.js";

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/** Generates a 64x64 Cobalt-accented default pack_icon.png without external image dependencies. */
export function createDefaultPackIconBuffer(): Buffer {
  const size = 64;
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const isBorder = x < 4 || y < 4 || x >= size - 4 || y >= size - 4;
      const isInnerDiamond = Math.abs(x - 31.5) + Math.abs(y - 31.5) < 16;
      const [r, g, b, a] = isBorder
        ? [94, 178, 229, 255]
        : isInnerDiamond
          ? [136, 192, 208, 255]
          : [24, 28, 36, 255];
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface ManifestHeader {
  name: string;
  description: string;
  uuid: string;
  version: [number, number, number];
  min_engine_version?: [number, number, number];
}

export interface ManifestModule {
  type: "data" | "script" | "resources" | "client_data" | string;
  uuid: string;
  version: [number, number, number];
  language?: string;
  entry?: string;
  description?: string;
}

export interface ManifestDependency {
  uuid?: string;
  version?: [number, number, number] | string;
  module_name?: string;
}

export interface BedrockManifest {
  format_version: number;
  header: ManifestHeader;
  modules: ManifestModule[];
  dependencies?: ManifestDependency[];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  manifest?: BedrockManifest;
}

function isTuple3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0)
  );
}

export function validateManifest(
  manifestPath: string,
  opts: { checkScriptEntry?: boolean } = {}
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!fs.existsSync(manifestPath)) {
    return { valid: false, errors: [`File not found: ${manifestPath}`], warnings };
  }

  const content = fs.readFileSync(manifestPath, "utf-8");
  const parsed = parseJsonc<BedrockManifest>(content, {
    allowComments: true,
    allowTrailingComma: false,
  });

  if (!parsed.ok || !parsed.data || typeof parsed.data !== "object") {
    const parseMsgs = parsed.errors.map(
      (e) => `${manifestPath}:${e.line}:${e.column} — ${e.message}`
    );
    return {
      valid: false,
      errors: parseMsgs.length > 0 ? parseMsgs : [`Invalid JSON in ${manifestPath}`],
      warnings,
    };
  }

  const raw = parsed.data;
  if (raw.format_version !== 2) {
    errors.push(`'format_version' should be 2 (found ${raw.format_version})`);
  }

  if (!raw.header || typeof raw.header !== "object") {
    errors.push("Missing 'header' object");
    return { valid: false, errors, warnings };
  }

  if (!raw.header.name || typeof raw.header.name !== "string") {
    errors.push("Missing or invalid 'header.name'");
  }

  if (!raw.header.uuid || !validateUuid(raw.header.uuid)) {
    errors.push(`Invalid 'header.uuid': ${raw.header.uuid}`);
  }

  if (!isTuple3(raw.header.version)) {
    errors.push("'header.version' must be [major, minor, patch] integers");
  }

  if (raw.header.min_engine_version !== undefined && !isTuple3(raw.header.min_engine_version)) {
    errors.push("'header.min_engine_version' must be [major, minor, patch] integers");
  }

  const seenUuids = new Set<string>();
  if (raw.header.uuid) {
    seenUuids.add(raw.header.uuid.toLowerCase());
  }

  const packDir = path.dirname(manifestPath);

  if (!Array.isArray(raw.modules) || raw.modules.length === 0) {
    errors.push("'modules' array must contain at least one module");
  } else {
    raw.modules.forEach((mod, idx) => {
      if (!mod.type) {
        errors.push(`Module[${idx}]: missing 'type'`);
      }
      if (!mod.uuid || !validateUuid(mod.uuid)) {
        errors.push(`Module[${idx}]: invalid 'uuid': ${mod.uuid}`);
      } else {
        const lowerUuid = mod.uuid.toLowerCase();
        if (seenUuids.has(lowerUuid)) {
          errors.push(`Duplicate UUID in manifest: ${mod.uuid}`);
        }
        seenUuids.add(lowerUuid);
      }
      if (!isTuple3(mod.version)) {
        errors.push(`Module[${idx}]: 'version' must be [major, minor, patch]`);
      }
      if (mod.type === "script") {
        if (!mod.entry) {
          errors.push(`Script module[${idx}]: missing 'entry' script path`);
        } else if (opts.checkScriptEntry) {
          const entryPath = path.join(packDir, mod.entry);
          if (!fs.existsSync(entryPath)) {
            errors.push(`Script module[${idx}]: entry file not found (${mod.entry})`);
          }
        }
        if (mod.language && mod.language !== "javascript") {
          errors.push(`Script module[${idx}]: language should be 'javascript'`);
        }
      }
    });
  }

  if (raw.dependencies !== undefined) {
    if (!Array.isArray(raw.dependencies)) {
      errors.push("'dependencies' must be an array");
    } else {
      raw.dependencies.forEach((dep, idx) => {
        if (!dep.uuid && !dep.module_name) {
          errors.push(`Dependency[${idx}]: must specify 'uuid' or 'module_name'`);
        }
        if (dep.uuid && !validateUuid(dep.uuid)) {
          errors.push(`Dependency[${idx}]: invalid 'uuid': ${dep.uuid}`);
        }
        if (dep.uuid && raw.header.uuid && dep.uuid.toLowerCase() === raw.header.uuid.toLowerCase()) {
          errors.push(`Dependency[${idx}]: pack cannot depend on itself (${dep.uuid})`);
        }
        if (
          dep.version !== undefined &&
          !isTuple3(dep.version) &&
          typeof dep.version !== "string"
        ) {
          errors.push(`Dependency[${idx}]: 'version' must be [major, minor, patch] or semver string`);
        }
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    manifest: raw,
  };
}

export function generateManifests(opts: {
  name: string;
  description: string;
  hasBp: boolean;
  hasRp: boolean;
  hasScript: boolean;
  minEngineVersion?: [number, number, number];
  serverVersion?: string;
}): { bpManifest?: BedrockManifest; rpManifest?: BedrockManifest } {
  const minEngineVersion = opts.minEngineVersion || [1, 21, 0];
  const bpHeaderUuid = uuidv4();
  const bpDataModuleUuid = uuidv4();
  const bpScriptModuleUuid = uuidv4();
  const rpHeaderUuid = uuidv4();
  const rpModuleUuid = uuidv4();

  let bpManifest: BedrockManifest | undefined;
  if (opts.hasBp) {
    const bpModules: ManifestModule[] = [
      {
        type: "data",
        uuid: bpDataModuleUuid,
        version: [1, 0, 0],
      },
    ];

    if (opts.hasScript) {
      bpModules.push({
        description: "Script Resources",
        language: "javascript",
        type: "script",
        uuid: bpScriptModuleUuid,
        version: [1, 0, 0],
        entry: "scripts/main.js",
      });
    }

    const bpDependencies: ManifestDependency[] = [];
    if (opts.hasScript) {
      bpDependencies.push({
        module_name: "@minecraft/server",
        version: opts.serverVersion || "2.11.0",
      });
    }
    if (opts.hasRp) {
      bpDependencies.push({
        uuid: rpHeaderUuid,
        version: [1, 0, 0],
      });
    }

    bpManifest = {
      format_version: 2,
      header: {
        name: opts.hasRp ? `${opts.name} (BP)` : opts.name,
        description: opts.description || `${opts.name} Behavior Pack`,
        uuid: bpHeaderUuid,
        version: [1, 0, 0],
        min_engine_version: minEngineVersion,
      },
      modules: bpModules,
      ...(bpDependencies.length > 0 ? { dependencies: bpDependencies } : {}),
    };
  }

  let rpManifest: BedrockManifest | undefined;
  if (opts.hasRp) {
    rpManifest = {
      format_version: 2,
      header: {
        name: opts.hasBp ? `${opts.name} (RP)` : opts.name,
        description: opts.description || `${opts.name} Resource Pack`,
        uuid: rpHeaderUuid,
        version: [1, 0, 0],
        min_engine_version: minEngineVersion,
      },
      modules: [
        {
          description: "Resource Pack Modules",
          type: "resources",
          uuid: rpModuleUuid,
          version: [1, 0, 0],
        },
      ],
    };
  }

  return { bpManifest, rpManifest };
}

export interface AddResourcePackOptions {
  name?: string;
  description?: string;
}

export function addResourcePack(
  rootDir: string,
  options: AddResourcePackOptions = {}
): boolean {
  const bpDir = path.join(rootDir, "behavior_pack");
  const bpManifestPath = path.join(bpDir, "manifest.json");

  if (!fs.existsSync(bpManifestPath)) {
    logger.error(`Behavior pack manifest not found in ${rootDir}. Run 'vein init' first.`);
    return false;
  }

  const rpDir = path.join(rootDir, "resource_pack");
  const rpManifestPath = path.join(rpDir, "manifest.json");

  let bpManifest: BedrockManifest;
  try {
    bpManifest = JSON.parse(fs.readFileSync(bpManifestPath, "utf-8")) as BedrockManifest;
  } catch (err) {
    logger.error(`Failed to parse ${bpManifestPath}: ${(err as Error).message}`);
    return false;
  }

  if (fs.existsSync(rpManifestPath)) {
    try {
      const rpManifest = JSON.parse(fs.readFileSync(rpManifestPath, "utf-8")) as BedrockManifest;
      const rpUuid = rpManifest?.header?.uuid;
      if (rpUuid) {
        if (!Array.isArray(bpManifest.dependencies)) {
          bpManifest.dependencies = [];
        }
        const hasDep = bpManifest.dependencies.some(
          (d) => d.uuid?.toLowerCase() === rpUuid.toLowerCase()
        );
        if (!hasDep) {
          bpManifest.dependencies.push({
            uuid: rpUuid,
            version: rpManifest.header?.version || [1, 0, 0],
          });
          fs.writeFileSync(bpManifestPath, JSON.stringify(bpManifest, null, 2) + "\n");
          logger.success("Linked existing Resource Pack to Behavior Pack manifest.");
          return true;
        }
      }
    } catch {
      // Ignore
    }
    logger.warn("Resource pack already exists in this project.");
    return false;
  }

  let projectName = options.name;
  let projectDesc = options.description;

  const pkgJsonPath = path.join(rootDir, "package.json");
  if ((!projectName || !projectDesc) && fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8")) as {
        name?: string;
        description?: string;
      };
      if (!projectName && pkg.name) projectName = pkg.name;
      if (!projectDesc && pkg.description) projectDesc = pkg.description;
    } catch {
      // Ignore
    }
  }

  if (!projectName) {
    projectName = (bpManifest.header?.name || path.basename(rootDir)).replace(/\s*\(BP\)$/i, "");
  }
  if (!projectDesc) {
    projectDesc = bpManifest.header?.description || `${projectName} Resource Pack`;
  }

  const minEngineVersion = bpManifest.header?.min_engine_version || [1, 21, 0];
  const rpHeaderUuid = uuidv4();
  const rpModuleUuid = uuidv4();

  const rpManifest: BedrockManifest = {
    format_version: 2,
    header: {
      name: `${projectName} (RP)`,
      description: projectDesc,
      uuid: rpHeaderUuid,
      version: [1, 0, 0],
      min_engine_version: minEngineVersion,
    },
    modules: [
      {
        description: "Resource Pack Modules",
        type: "resources",
        uuid: rpModuleUuid,
        version: [1, 0, 0],
      },
    ],
  };

  fs.mkdirSync(rpDir, { recursive: true });
  fs.writeFileSync(rpManifestPath, JSON.stringify(rpManifest, null, 2) + "\n");

  const bpIconPath = path.join(bpDir, "pack_icon.png");
  const rpIconPath = path.join(rpDir, "pack_icon.png");
  if (fs.existsSync(bpIconPath)) {
    fs.copyFileSync(bpIconPath, rpIconPath);
  } else {
    fs.writeFileSync(rpIconPath, createDefaultPackIconBuffer());
  }

  const textsDir = path.join(rpDir, "texts");
  fs.mkdirSync(textsDir, { recursive: true });
  fs.writeFileSync(path.join(textsDir, "languages.json"), JSON.stringify(["en_US"], null, 2) + "\n");
  fs.writeFileSync(
    path.join(textsDir, "en_US.lang"),
    `pack.name=${projectName}\npack.description=${projectDesc}\n`
  );

  if (!Array.isArray(bpManifest.dependencies)) {
    bpManifest.dependencies = [];
  }
  const existingRpIndex = bpManifest.dependencies.findIndex((d) => d.uuid && !d.module_name);
  if (existingRpIndex !== -1) {
    bpManifest.dependencies[existingRpIndex] = {
      uuid: rpHeaderUuid,
      version: [1, 0, 0],
    };
  } else {
    bpManifest.dependencies.push({
      uuid: rpHeaderUuid,
      version: [1, 0, 0],
    });
  }
  fs.writeFileSync(bpManifestPath, JSON.stringify(bpManifest, null, 2) + "\n");

  logger.success(`Resource Pack created and linked to Behavior Pack at ${rpDir}`);
  return true;
}

let lastManifestSyncTime = 0;

export function getLastManifestSyncTime(): number {
  return lastManifestSyncTime;
}

export function syncManifestDependencies(rootDir: string): boolean {
  const pkgPath = path.join(rootDir, "package.json");
  const bpManifestPath = path.join(rootDir, "behavior_pack", "manifest.json");

  if (!fs.existsSync(bpManifestPath)) {
    return false;
  }

  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  if (fs.existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    } catch {
      return false;
    }
  }

  let bpManifest: BedrockManifest;
  try {
    bpManifest = JSON.parse(fs.readFileSync(bpManifestPath, "utf-8"));
  } catch {
    return false;
  }

  const targetDeps = new Map<string, string>();
  if (pkg.devDependencies && typeof pkg.devDependencies === "object") {
    for (const [name, ver] of Object.entries(pkg.devDependencies)) {
      if (name.startsWith("@minecraft/") && typeof ver === "string") {
        targetDeps.set(name, ver.replace(/^[~^>=v\s]+/, ""));
      }
    }
  }
  if (pkg.dependencies && typeof pkg.dependencies === "object") {
    for (const [name, ver] of Object.entries(pkg.dependencies)) {
      if (name.startsWith("@minecraft/") && typeof ver === "string") {
        targetDeps.set(name, ver.replace(/^[~^>=v\s]+/, ""));
      }
    }
  }

  if (!Array.isArray(bpManifest.dependencies)) {
    bpManifest.dependencies = [];
  }

  let modified = false;
  const updatedModules: string[] = [];

  if (fs.existsSync(pkgPath)) {
    const toRemoveIndices: number[] = [];
    bpManifest.dependencies.forEach((dep, idx) => {
      if (dep.module_name && dep.module_name.startsWith("@minecraft/")) {
        const targetVer = targetDeps.get(dep.module_name);
        if (targetVer) {
          if (dep.version !== targetVer) {
            dep.version = targetVer;
            modified = true;
            updatedModules.push(`${dep.module_name}@${targetVer}`);
          }
        } else if (dep.module_name !== "@minecraft/server") {
          toRemoveIndices.push(idx);
          modified = true;
          updatedModules.push(`-${dep.module_name}`);
        }
      }
    });

    if (toRemoveIndices.length > 0) {
      bpManifest.dependencies = bpManifest.dependencies.filter(
        (_, idx) => !toRemoveIndices.includes(idx)
      );
    }

    for (const [name, ver] of targetDeps.entries()) {
      const exists = bpManifest.dependencies.some((d) => d.module_name === name);
      if (!exists) {
        bpManifest.dependencies.push({
          module_name: name,
          version: ver,
        });
        modified = true;
        updatedModules.push(`+${name}@${ver}`);
      }
    }
  }

  const rpManifestPath = path.join(rootDir, "resource_pack", "manifest.json");
  if (fs.existsSync(rpManifestPath)) {
    try {
      const rpManifest = JSON.parse(fs.readFileSync(rpManifestPath, "utf-8")) as BedrockManifest;
      const rpUuid = rpManifest?.header?.uuid;
      if (rpUuid) {
        const hasRpDep = bpManifest.dependencies.some(
          (d) => d.uuid && d.uuid.toLowerCase() === rpUuid.toLowerCase()
        );
        if (!hasRpDep) {
          const staleRpIndex = bpManifest.dependencies.findIndex(
            (d) => d.uuid && !d.module_name
          );
          if (staleRpIndex !== -1) {
            bpManifest.dependencies[staleRpIndex] = {
              uuid: rpUuid,
              version: rpManifest.header?.version || [1, 0, 0],
            };
          } else {
            bpManifest.dependencies.push({
              uuid: rpUuid,
              version: rpManifest.header?.version || [1, 0, 0],
            });
          }
          modified = true;
          updatedModules.push(`linked RP (${rpUuid.slice(0, 8)}...)`);
        }
      }
    } catch {
      // Ignore
    }
  }

  if (modified) {
    lastManifestSyncTime = Date.now();
    fs.writeFileSync(bpManifestPath, JSON.stringify(bpManifest, null, 2) + "\n");
    logger.success(`Synchronized manifest.json dependencies: ${updatedModules.join(", ")}`);
    return true;
  }

  return false;
}
