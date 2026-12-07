import fs from "node:fs";
import path from "node:path";
import { parseJsonc } from "../utils/jsonc.js";
import { logger } from "../utils/logger.js";
import { validateManifest, type BedrockManifest } from "../utils/manifest.js";

export interface ValidateOptions {
  checkScriptEntry?: boolean;
  quiet?: boolean;
}

export interface ProjectValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  jsonFilesChecked: number;
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      out.push(...collectFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function collectPackUuids(manifest: BedrockManifest): string[] {
  const ids: string[] = [];
  if (manifest.header?.uuid) ids.push(manifest.header.uuid.toLowerCase());
  for (const mod of manifest.modules || []) {
    if (mod.uuid) ids.push(mod.uuid.toLowerCase());
  }
  return ids;
}

function validateTextureAtlasJson(
  rpDir: string,
  atlasRelPath: string,
  warnings: string[]
): void {
  const atlasPath = path.join(rpDir, atlasRelPath);
  if (!fs.existsSync(atlasPath)) return;
  const parsed = parseJsonc<{
    texture_data?: Record<string, { textures?: string | string[] | Array<{ path?: string }> }>;
  }>(fs.readFileSync(atlasPath, "utf-8"));
  if (!parsed.ok || !parsed.data?.texture_data) return;

  for (const [key, entry] of Object.entries(parsed.data.texture_data)) {
    const rawTextures = entry?.textures;
    const candidates: string[] = [];
    if (typeof rawTextures === "string") {
      candidates.push(rawTextures);
    } else if (Array.isArray(rawTextures)) {
      for (const item of rawTextures) {
        if (typeof item === "string") candidates.push(item);
        else if (item && typeof item.path === "string") candidates.push(item.path);
      }
    }
    for (const texRel of candidates) {
      const cleanRel = texRel.replace(/\.(png|tga)$/i, "");
      const hasPng = fs.existsSync(path.join(rpDir, `${cleanRel}.png`));
      const hasTga = fs.existsSync(path.join(rpDir, `${cleanRel}.tga`));
      if (!hasPng && !hasTga) {
        warnings.push(`${atlasRelPath}: texture '${key}' references missing file '${texRel}'`);
      }
    }
  }
}

export function validateProject(
  rootDir: string,
  opts: ValidateOptions = {}
): ProjectValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  let jsonFilesChecked = 0;

  const bpDir = path.join(rootDir, "behavior_pack");
  const rpDir = path.join(rootDir, "resource_pack");
  const bpManifestPath = path.join(bpDir, "manifest.json");
  const rpManifestPath = path.join(rpDir, "manifest.json");
  const hasBp = fs.existsSync(bpManifestPath);
  const hasRp = fs.existsSync(rpManifestPath);

  if (!hasBp && !hasRp) {
    return {
      valid: false,
      errors: [`No behavior_pack or resource_pack manifest.json found in ${rootDir}`],
      warnings,
      jsonFilesChecked: 0,
    };
  }

  let bpManifest: BedrockManifest | undefined;
  let rpManifest: BedrockManifest | undefined;

  if (hasBp) {
    const bpRes = validateManifest(bpManifestPath, {
      checkScriptEntry: opts.checkScriptEntry,
    });
    errors.push(...bpRes.errors);
    warnings.push(...bpRes.warnings);
    bpManifest = bpRes.manifest;
  } else if (fs.existsSync(bpDir)) {
    warnings.push("Found behavior_pack/ directory without manifest.json; skipping it.");
  }

  if (hasRp) {
    const rpRes = validateManifest(rpManifestPath, {
      checkScriptEntry: opts.checkScriptEntry,
    });
    errors.push(...rpRes.errors);
    warnings.push(...rpRes.warnings);
    rpManifest = rpRes.manifest;
  } else if (fs.existsSync(rpDir)) {
    warnings.push("Found resource_pack/ directory without manifest.json; skipping it.");
  }

  // Cross-pack checks
  if (bpManifest && rpManifest) {
    const bpIds = new Set(collectPackUuids(bpManifest));
    for (const rpId of collectPackUuids(rpManifest)) {
      if (bpIds.has(rpId)) {
        errors.push(`Duplicate UUID shared between behavior_pack and resource_pack: ${rpId}`);
      }
    }

    const rpHeaderUuid = rpManifest.header?.uuid?.toLowerCase();
    const uuidDeps = (bpManifest.dependencies || []).filter((d) => d.uuid && !d.module_name);
    if (rpHeaderUuid && uuidDeps.length === 0) {
      warnings.push(
        "behavior_pack/manifest.json has no dependency link to resource_pack header UUID."
      );
    } else if (rpHeaderUuid && uuidDeps.length > 0) {
      const matchesRp = uuidDeps.some((d) => d.uuid?.toLowerCase() === rpHeaderUuid);
      if (!matchesRp) {
        warnings.push(
          `behavior_pack/manifest.json dependency UUID does not match resource_pack header UUID (${rpManifest.header.uuid}).`
        );
      }
    }
  }

  // Validate all JSON / JSONC files inside active behavior_pack and resource_pack
  const activePackDirs = [hasBp ? bpDir : null, hasRp ? rpDir : null].filter(
    (d): d is string => Boolean(d)
  );
  for (const packDir of activePackDirs) {
    for (const filePath of collectFilesRecursive(packDir)) {
      const lower = filePath.toLowerCase();
      if (!lower.endsWith(".json") && !lower.endsWith(".jsonc")) continue;
      if (path.basename(filePath) === "manifest.json") {
        jsonFilesChecked++;
        continue;
      }
      jsonFilesChecked++;
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = parseJsonc(raw, {
        allowComments: true,
        allowTrailingComma: false,
      });
      if (!parsed.ok) {
        const rel = path.relative(rootDir, filePath);
        for (const err of parsed.errors) {
          errors.push(`${rel}:${err.line}:${err.column} — ${err.message}`);
        }
      }
    }
  }

  // Validate Resource Pack texts & texture atlases
  if (hasRp) {
    const langsPath = path.join(rpDir, "texts", "languages.json");
    if (fs.existsSync(langsPath)) {
      const parsed = parseJsonc<string[]>(fs.readFileSync(langsPath, "utf-8"));
      if (parsed.ok && Array.isArray(parsed.data)) {
        for (const lang of parsed.data) {
          if (typeof lang === "string" && !fs.existsSync(path.join(rpDir, "texts", `${lang}.lang`))) {
            warnings.push(`resource_pack/texts/languages.json lists '${lang}', but ${lang}.lang is missing.`);
          }
        }
      }
    }
    validateTextureAtlasJson(rpDir, path.join("textures", "terrain_texture.json"), warnings);
    validateTextureAtlasJson(rpDir, path.join("textures", "item_texture.json"), warnings);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    jsonFilesChecked,
  };
}

export async function validateCommand(
  dirArg?: string,
  opts: ValidateOptions = {}
): Promise<boolean> {
  const rootDir = path.resolve(dirArg || ".");
  const report = validateProject(rootDir, opts);

  if (!opts.quiet) {
    for (const warn of report.warnings) {
      logger.warn(warn);
    }
    if (!report.valid) {
      logger.error(`Validation failed (${report.errors.length} error(s)):`);
      for (const err of report.errors) {
        console.error(`  - ${err}`);
      }
    } else {
      logger.success(
        `Validation passed (${report.jsonFilesChecked} JSON/JSONC file(s) checked).`
      );
    }
  }

  return report.valid;
}
