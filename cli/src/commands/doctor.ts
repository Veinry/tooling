import { execSync } from "node:child_process";
import os from "node:os";
import pc from "picocolors";
import {
  findMojangPath,
  listVeinryInstances,
  resolveVeinryDataDir,
} from "../utils/mojang.js";
import { logger } from "../utils/logger.js";

interface CheckItem {
  name: string;
  ok: boolean;
  details: string;
}

function checkCommand(cmd: string): string | null {
  try {
    const out = execSync(cmd, { stdio: ["pipe", "pipe", "pipe"], encoding: "utf-8" });
    return out.trim();
  } catch {
    return null;
  }
}

export async function doctorCommand(opts: { path?: string; instance?: string } = {}): Promise<void> {
  console.log(pc.bold("\n Veinry CLI (vein) Environment Doctor\n"));

  const checks: CheckItem[] = [];

  const platform = os.platform();
  const release = os.release();
  checks.push({
    name: "Operating System",
    ok: true,
    details: `${platform} (${release})`,
  });

  const bunVersion =
    (typeof Bun !== "undefined" ? Bun.version : null) || checkCommand("bun --version");
  checks.push({
    name: "Bun Runtime",
    ok: Boolean(bunVersion),
    details: bunVersion ? `v${bunVersion}` : "Not found in PATH",
  });

  const nodeVersion = process.version;
  checks.push({
    name: "Node.js Runtime",
    ok: Boolean(nodeVersion),
    details: nodeVersion || "Not found",
  });

  const npmVersion = checkCommand("npm --version");
  checks.push({
    name: "npm Package Manager",
    ok: Boolean(npmVersion),
    details: npmVersion ? `v${npmVersion}` : "Not found in PATH",
  });

  const veinryDataDir = resolveVeinryDataDir();
  if (veinryDataDir) {
    const instances = listVeinryInstances(veinryDataDir);
    checks.push({
      name: "Veinry Launcher Data",
      ok: true,
      details: `${veinryDataDir} (${instances.length} instance(s))`,
    });
  } else {
    checks.push({
      name: "Veinry Launcher Data",
      ok: false,
      details: "Not detected (optional if using custom com.mojang path)",
    });
  }

  const mojang = findMojangPath({
    customPath: opts.path,
    instance: opts.instance,
  });
  if (mojang) {
    checks.push({
      name: "Minecraft (com.mojang)",
      ok: true,
      details: `Found (${mojang.type}): ${mojang.root}`,
    });
  } else {
    checks.push({
      name: "Minecraft (com.mojang)",
      ok: false,
      details:
        "Directory not found. Use 'vein set-path <path>' or export VEIN_MOJANG_PATH.",
    });
  }

  let coreReady = true;
  for (const item of checks) {
    const symbol = item.ok ? pc.green("✔") : pc.red("✖");
    const nameStr = pc.bold(item.name.padEnd(28));
    console.log(`  ${symbol} ${nameStr} ${item.details}`);
    if (
      !item.ok &&
      item.name !== "Minecraft (com.mojang)" &&
      item.name !== "Veinry Launcher Data"
    ) {
      coreReady = false;
    }
  }

  console.log();
  if (!mojang) {
    logger.warn(
      "com.mojang was not detected automatically. Set it via 'vein set-path \"/path/to/com.mojang\"' or VEIN_MOJANG_PATH."
    );
  }
  if (coreReady) {
    logger.success("Development environment is ready.");
  } else {
    logger.warn("Some runtime checks failed. Review items marked with ✖ above.");
  }
  console.log();
}
