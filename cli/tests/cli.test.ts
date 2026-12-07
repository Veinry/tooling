import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
} from "node:crypto";
import { WebSocket } from "ws";
import { parseJsonc } from "../src/utils/jsonc.js";
import { Aes256Cfb8, BedrockHotReloadServer } from "../src/utils/wsserver.js";
import { initCommand } from "../src/commands/init.js";
import { addPackCommand, removePackCommand } from "../src/commands/packOps.js";
import { buildCommand } from "../src/commands/build.js";
import { packageCommand } from "../src/commands/package.js";
import { validateProject } from "../src/commands/validate.js";
import {
  findMojangPath,
  linkPack,
  resolveVeinryLinuxComMojang,
} from "../src/utils/mojang.js";
import { syncManifestDependencies } from "../src/utils/manifest.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vein-test-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("vein CLI", () => {
  it("parses valid JSONC with comments and reports exact line/column on syntax errors", () => {
    const valid = parseJsonc<{ format_version: string }>(
      `// Bedrock entity definition\n{\n  /* version */\n  "format_version": "1.21.0"\n}\n`
    );
    expect(valid.ok).toBe(true);
    expect(valid.data?.format_version).toBe("1.21.0");

    const bad = parseJsonc(`{\n  "a": 1,\n}\n`);
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.errors[0].line).toBe(3);
  });

  it("scaffolds addon, rp-only, and minimal no-script bp-only projects", async () => {
    const root = makeTempDir("init");

    const addonDir = path.join(root, "full-addon");
    await initCommand(addonDir, { name: "Frost Addon", type: "addon", lang: "ts" });
    expect(fs.existsSync(path.join(addonDir, "behavior_pack", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(addonDir, "behavior_pack", "entities"))).toBe(true);
    expect(fs.existsSync(path.join(addonDir, "resource_pack", "manifest.json"))).toBe(true);
    expect(
      fs.existsSync(path.join(addonDir, "resource_pack", "textures", "item_texture.json"))
    ).toBe(true);
    expect(fs.existsSync(path.join(addonDir, "src", "main.ts"))).toBe(true);
    expect(fs.existsSync(path.join(addonDir, "vein.json"))).toBe(true);
    // Non-1x1 64x64 PNG header check
    const icon = fs.readFileSync(path.join(addonDir, "behavior_pack", "pack_icon.png"));
    expect(icon.readUInt32BE(16)).toBe(64);
    expect(icon.readUInt32BE(20)).toBe(64);

    const rpDir = path.join(root, "only-rp");
    await initCommand(rpDir, { name: "Clean UI", type: "rp" });
    expect(fs.existsSync(path.join(rpDir, "behavior_pack"))).toBe(false);
    expect(fs.existsSync(path.join(rpDir, "resource_pack", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(rpDir, "package.json"))).toBe(false);

    const bpEmptyDir = path.join(root, "empty-bp");
    await initCommand(bpEmptyDir, {
      name: "Minimal BP",
      type: "bp",
      script: false,
      empty: true,
    });
    expect(fs.existsSync(path.join(bpEmptyDir, "behavior_pack", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(bpEmptyDir, "behavior_pack", "entities"))).toBe(false);
    expect(fs.existsSync(path.join(bpEmptyDir, "src"))).toBe(false);
    expect(fs.existsSync(path.join(bpEmptyDir, "package.json"))).toBe(false);
  });

  it("validates JSONC files, catches syntax errors and duplicate UUIDs across packs", async () => {
    const dir = makeTempDir("validate");
    await initCommand(dir, { name: "Test Pack", type: "addon", script: false });

    // Valid JSONC entity file with comments
    fs.writeFileSync(
      path.join(dir, "behavior_pack", "entities", "custom.json"),
      `// Sample entity\n{\n  "format_version": "1.21.0"\n}\n`
    );
    const okReport = validateProject(dir, { checkScriptEntry: false });
    expect(okReport.valid).toBe(true);
    expect(okReport.jsonFilesChecked).toBeGreaterThanOrEqual(4);

    // Broken JSON file
    fs.writeFileSync(
      path.join(dir, "behavior_pack", "entities", "broken.json"),
      `{\n  "format_version": "1.21.0"\n  "bad": true\n}\n`
    );
    const badJsonReport = validateProject(dir, { checkScriptEntry: false });
    expect(badJsonReport.valid).toBe(false);
    expect(badJsonReport.errors.some((e) => e.includes("broken.json:3:"))).toBe(true);

    // Remove broken.json and inject duplicate UUID across BP & RP
    fs.unlinkSync(path.join(dir, "behavior_pack", "entities", "broken.json"));
    const bpPath = path.join(dir, "behavior_pack", "manifest.json");
    const rpPath = path.join(dir, "resource_pack", "manifest.json");
    const bp = JSON.parse(fs.readFileSync(bpPath, "utf-8"));
    const rp = JSON.parse(fs.readFileSync(rpPath, "utf-8"));
    rp.header.uuid = bp.header.uuid;
    fs.writeFileSync(rpPath, JSON.stringify(rp, null, 2));

    const dupReport = validateProject(dir, { checkScriptEntry: false });
    expect(dupReport.valid).toBe(false);
    expect(dupReport.errors.some((e) => e.includes("Duplicate UUID"))).toBe(true);
  });

  it("syncs @minecraft/* deps, bundles TS scripts, and packages clean .mcpack/.mcaddon without .map files", async () => {
    const dir = makeTempDir("build-pkg");
    await initCommand(dir, { name: "CobaltAddon", type: "addon", lang: "ts" });

    // Add another @minecraft/* dep in package.json and verify sync
    const pkgPath = path.join(dir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    pkg.dependencies["@minecraft/server-ui"] = "^2.4.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    expect(syncManifestDependencies(dir)).toBe(true);

    const bpManifest = JSON.parse(
      fs.readFileSync(path.join(dir, "behavior_pack", "manifest.json"), "utf-8")
    );
    expect(
      bpManifest.dependencies.some(
        (d: { module_name?: string; version?: string }) =>
          d.module_name === "@minecraft/server-ui" && d.version === "2.4.0"
      )
    ).toBe(true);

    const built = await buildCommand(dir, { minify: true, sourcemap: true });
    expect(built).toBe(true);
    expect(fs.existsSync(path.join(dir, "behavior_pack", "scripts", "main.js"))).toBe(true);
    const bundled = fs.readFileSync(
      path.join(dir, "behavior_pack", "scripts", "main.js"),
      "utf-8"
    );
    expect(bundled).toContain("@minecraft/server");

    const packaged = await packageCommand(dir, { name: "cobalt" });
    expect(packaged.length).toBe(3);
    expect(fs.existsSync(path.join(dir, "dist", "cobalt_BP.mcpack"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "dist", "cobalt_RP.mcpack"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "dist", "cobalt.mcaddon"))).toBe(true);

    // Ensure .map files were excluded by default in .mcpack
    const listOut = execFileSync("unzip", ["-l", path.join(dir, "dist", "cobalt_BP.mcpack")], {
      encoding: "utf-8",
    });
    expect(listOut).toContain("scripts/main.js");
    expect(listOut).not.toContain("main.js.map");
  });

  it("detects Veinry Linux Engine runtime com.mojang, instances, and creates idempotent symlinks", () => {
    const fakeDataDir = makeTempDir("veinry-data");
    const runtimeShared = path.join(
      fakeDataDir,
      "linux-engine",
      "compatdata",
      "pfx",
      "drive_c",
      "users",
      "mafly",
      "AppData",
      "Roaming",
      "Minecraft Bedrock",
      "Users",
      "Shared",
      "games",
      "com.mojang"
    );
    fs.mkdirSync(path.join(runtimeShared, "minecraftpe"), { recursive: true });

    const resolvedRuntime = resolveVeinryLinuxComMojang(fakeDataDir, { USER: "mafly" });
    expect(resolvedRuntime).toBe(runtimeShared);

    const instComMojang = path.join(
      fakeDataDir,
      "instances",
      "survival-pack_1a2b3c4d",
      "games",
      "com.mojang"
    );
    fs.mkdirSync(instComMojang, { recursive: true });

    const foundInst = findMojangPath({
      instance: "survival-pack",
      veinryDataDir: fakeDataDir,
    });
    expect(foundInst?.type).toBe("veinry-instance");
    expect(foundInst?.root).toBe(instComMojang);

    const packSrc = makeTempDir("pack-src");
    const linkDest = path.join(runtimeShared, "development_behavior_packs", "Test_BP");
    linkPack(packSrc, linkDest);
    linkPack(packSrc, linkDest); // idempotent
    expect(fs.lstatSync(linkDest).isSymbolicLink()).toBe(true);
  });

  it("adds and removes bp/rp packs cleanly while maintaining manifest links and vein.json", async () => {
    const dir = makeTempDir("add-remove");

    // 1. Start with RP-only project
    await initCommand(dir, { name: "MorphPack", type: "rp" });
    expect(fs.existsSync(path.join(dir, "resource_pack", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "behavior_pack"))).toBe(false);

    // 2. Add BP later -> automatically links RP UUID and updates vein.json to addon
    const addedBp = await addPackCommand("bp", dir, { script: true, lang: "ts" });
    expect(addedBp).toBe(true);
    expect(fs.existsSync(path.join(dir, "behavior_pack", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "src", "main.ts"))).toBe(true);

    const bpManifest = JSON.parse(
      fs.readFileSync(path.join(dir, "behavior_pack", "manifest.json"), "utf-8")
    );
    const rpManifest = JSON.parse(
      fs.readFileSync(path.join(dir, "resource_pack", "manifest.json"), "utf-8")
    );
    expect(
      bpManifest.dependencies.some(
        (d: { uuid?: string }) => d.uuid?.toLowerCase() === rpManifest.header.uuid.toLowerCase()
      )
    ).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "vein.json"), "utf-8")).type).toBe("addon");

    // 3. Remove RP -> unlinks dependency from BP manifest and updates vein.json to bp
    const removedRp = await removePackCommand("rp", dir);
    expect(removedRp).toBe(true);
    expect(fs.existsSync(path.join(dir, "resource_pack"))).toBe(false);
    const bpAfterRemoveRp = JSON.parse(
      fs.readFileSync(path.join(dir, "behavior_pack", "manifest.json"), "utf-8")
    );
    expect(
      (bpAfterRemoveRp.dependencies || []).some((d: { uuid?: string }) => Boolean(d.uuid))
    ).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "vein.json"), "utf-8")).type).toBe("bp");

    // 4. Cannot remove the only remaining pack without --force
    await expect(removePackCommand("bp", dir)).rejects.toThrow(/only pack/i);

    // 5. Re-add RP, then remove BP with --purge-scripts -> updates vein.json back to rp
    await addPackCommand("rp", dir);
    await removePackCommand("bp", dir, { purgeScripts: true });
    expect(fs.existsSync(path.join(dir, "behavior_pack"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "src"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "vein.json"), "utf-8")).type).toBe("rp");
  });

  it("packages RP-only projects cleanly even when src/ exists without behavior_pack/manifest.json", async () => {
    const dir = makeTempDir("rp-with-src");
    await initCommand(dir, { name: "HudPack", type: "addon", lang: "ts" });
    // Remove BP without --purge-scripts (leaves src/ on disk)
    await removePackCommand("bp", dir);
    expect(fs.existsSync(path.join(dir, "behavior_pack"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "src", "main.ts"))).toBe(true);

    // Build and package must NOT recreate behavior_pack/scripts/main.js
    const built = await buildCommand(dir);
    expect(built).toBe(true);
    expect(fs.existsSync(path.join(dir, "behavior_pack"))).toBe(false);

    const packaged = await packageCommand(dir, { name: "hud" });
    expect(packaged.length).toBe(1);
    expect(fs.existsSync(path.join(dir, "dist", "hud_RP.mcpack"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "dist", "hud.mcaddon"))).toBe(false);
  });

  it("completes encrypted Bedrock WebSocket handshake (including padded base64 retry) and delivers /reload", async () => {
    const server = new BedrockHotReloadServer(0);
    const port = await server.start();

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, ["com.microsoft.minecraft.wsencrypt"], {
          skipUTF8Validation: true,
        });
        const clientKeys = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
        let attempt = 0;
        let decrypt: Aes256Cfb8 | null = null;
        let clientEncrypt: Aes256Cfb8 | null = null;

        ws.on("error", reject);
        ws.on("message", (raw) => {
          const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          if (!decrypt) {
            const msg = JSON.parse(buf.toString("utf8")) as {
              header: { requestId: string };
              body: { commandLine: string };
            };
            attempt++;
            if (attempt === 1) {
              // Simulate client rejecting unpadded salt on first attempt
              ws.send(
                JSON.stringify({
                  header: { requestId: msg.header.requestId, messagePurpose: "commandResponse", version: 1 },
                  body: { statusCode: -2147483648, statusMessage: "Invalid salt encoding" },
                })
              );
              return;
            }
            const match = msg.body.commandLine.match(/"([^"]+)"\s+"([^"]+)"/);
            expect(match).not.toBeNull();
            const serverPubDer = Buffer.from(match![1], "base64");
            const salt = Buffer.from(match![2], "base64");
            const serverPubKey = createPublicKey({
              key: serverPubDer,
              format: "der",
              type: "spki",
            });
            const shared = diffieHellman({
              privateKey: clientKeys.privateKey,
              publicKey: serverPubKey,
            });
            const trimmedShared = shared.subarray(shared.findIndex((b) => b !== 0));
            const aesKey = createHash("sha256")
              .update(Buffer.concat([salt, trimmedShared]))
              .digest();
            decrypt = new Aes256Cfb8(aesKey, aesKey.subarray(0, 16));
            clientEncrypt = new Aes256Cfb8(aesKey, aesKey.subarray(0, 16));

            const clientPubBase64 = clientKeys.publicKey
              .export({ type: "spki", format: "der" })
              .toString("base64");
            ws.send(
              JSON.stringify({
                header: { requestId: msg.header.requestId, messagePurpose: "commandResponse", version: 1 },
                body: { statusCode: 0, publicKey: clientPubBase64 },
              })
            );
            setTimeout(() => server.reload(), 20);
            return;
          }

          const plain = decrypt.decrypt(buf).toString("utf8");
          const cmd = JSON.parse(plain) as {
            header: { requestId: string };
            body: { commandLine: string };
          };
          expect(cmd.body.commandLine).toBe("/reload");

          // Verify server also accepts encrypted Text frames sent back from Minecraft
          const ack = Buffer.from(
            JSON.stringify({
              header: {
                requestId: cmd.header.requestId,
                messagePurpose: "commandResponse",
                version: 1,
              },
              body: { statusCode: 0, statusMessage: "Scripts reloaded" },
            })
          );
          ws.send(clientEncrypt!.encrypt(ack), { binary: false });

          setTimeout(() => {
            ws.close();
            resolve();
          }, 20);
        });
      });
    } finally {
      await server.stop();
    }
  });
});
