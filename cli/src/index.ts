#!/usr/bin/env node

import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { addPackCommand, removePackCommand } from "./commands/packOps.js";
import { validateCommand } from "./commands/validate.js";
import { buildCommand } from "./commands/build.js";
import { devCommand } from "./commands/dev.js";
import { packageCommand } from "./commands/package.js";
import { doctorCommand } from "./commands/doctor.js";
import {
  setConfigCommand,
  getConfigCommand,
  setPathCommand,
} from "./commands/config.js";
import { getVersion } from "./utils/version.js";

const program = new Command();

program
  .name("vein")
  .description("CLI tool for Minecraft: Bedrock Edition resource and behavior pack development")
  .version(getVersion());

program
  .command("init [directory]")
  .description("Scaffold a new Bedrock addon, behavior pack, or resource pack project")
  .option("-n, --name <name>", "Project and pack name")
  .option("-d, --desc <description>", "Pack description")
  .option("-t, --type <type>", "Project type: addon, bp, or rp", "addon")
  .option("-p, --path <path>", "Custom com.mojang path to save in vein.json")
  .option("-i, --instance <name>", "Veinry Launcher instance name to save in vein.json")
  .option("--no-rp", "Shortcut for --type bp when scaffolding")
  .option("--no-script", "Scaffold pure JSON/asset pack without scripting setup")
  .option("--empty", "Skip starter asset/data subfolders")
  .option("--lang <lang>", "Script language: ts or js", "ts")
  .action(async (directory, options) => {
    try {
      await initCommand(directory, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("add <target> [directory]")
  .description("Add a behavior pack (bp) or resource pack (rp) to an existing project")
  .option("-n, --name <name>", "Pack name")
  .option("-d, --desc <description>", "Pack description")
  .option("--no-script", "Add behavior pack without scripting setup")
  .option("--empty", "Skip starter asset/data subfolders")
  .option("--lang <lang>", "Script language when adding bp: ts or js", "ts")
  .action(async (target, directory, options) => {
    try {
      await addPackCommand(target, directory, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("remove <target> [directory]")
  .alias("rm")
  .description("Remove behavior pack (bp) or resource pack (rp) from an existing project")
  .option("-f, --force", "Allow removing even if it is the only pack in the project")
  .option("--purge-scripts", "Also remove src/ and tsconfig.json when removing bp")
  .action(async (target, directory, options) => {
    try {
      await removePackCommand(target, directory, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("validate [directory]")
  .description("Validate manifest.json, cross-pack UUIDs, and all JSON/JSONC pack files")
  .option("--no-script-check", "Skip verifying compiled script entry files exist")
  .action(async (directory, options) => {
    try {
      const ok = await validateCommand(directory, {
        checkScriptEntry: options.scriptCheck !== false,
      });
      if (!ok) process.exit(1);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("build [directory]")
  .description("Sync @minecraft/* dependencies, bundle TypeScript scripts, and validate packs")
  .option("-m, --minify", "Minify bundled JavaScript")
  .option("--no-sourcemap", "Disable sourcemap generation")
  .action(async (directory, options) => {
    try {
      const ok = await buildCommand(directory, options);
      if (!ok) process.exit(1);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("dev [directory]")
  .description("Link packs to com.mojang, start hot-reload WebSocket, and watch for changes")
  .option("-p, --path <path>", "Custom com.mojang directory path")
  .option("-i, --instance <name>", "Target Veinry Launcher instance name")
  .option("-s, --save", "Save custom path or instance to vein.json")
  .option("-P, --port <port>", "WebSocket server port for Minecraft hot reload", "8000")
  .option("--no-ws", "Disable WebSocket hot reload server")
  .option("--no-link", "Skip creating symlinks to development directories")
  .action(async (directory, options) => {
    try {
      await devCommand(directory, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("package [directory]")
  .alias("deploy")
  .description("Build, validate, and export .mcaddon and .mcpack archives")
  .option("-o, --output <dir>", "Output directory for packages", "dist")
  .option("-n, --name <name>", "Package file name prefix")
  .option("--include-sourcemaps", "Include .map files in packaged archives")
  .action(async (directory, options) => {
    try {
      await packageCommand(directory, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("set-path <path>")
  .alias("path")
  .description("Set com.mojang Bedrock path in configuration")
  .option("-g, --global", "Save path globally in ~/.vein/config.json")
  .action(async (pathInput, options) => {
    try {
      await setPathCommand(pathInput, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

const configCmd = program
  .command("config")
  .description("Manage vein configuration");

configCmd
  .command("set <key> <value>")
  .description("Set configuration key (e.g. mojangPath /path/to/com.mojang)")
  .option("-g, --global", "Set globally in ~/.vein/config.json")
  .action(async (key, value, options) => {
    try {
      await setConfigCommand(key, value, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

configCmd
  .command("get [key]")
  .description("Get configuration key or list all")
  .option("-g, --global", "Get from ~/.vein/config.json only")
  .action(async (key, options) => {
    try {
      await getConfigCommand(key, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

configCmd
  .command("path <path>")
  .description("Set com.mojang directory path")
  .option("-g, --global", "Set globally in ~/.vein/config.json")
  .action(async (pathInput, options) => {
    try {
      await setPathCommand(pathInput, options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program
  .command("doctor")
  .description("Verify environment requirements, Veinry Launcher paths, and com.mojang")
  .option("-p, --path <path>", "Custom com.mojang path to check")
  .option("-i, --instance <name>", "Veinry Launcher instance name to check")
  .action(async (options) => {
    try {
      await doctorCommand(options);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  });

program.parse();
