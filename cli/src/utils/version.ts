import fs from "node:fs";

declare const __VEIN_VERSION__: string | undefined;

export function getVersion(): string {
  if (typeof __VEIN_VERSION__ !== "undefined") {
    return __VEIN_VERSION__;
  }

  if (process.env.VEIN_VERSION) {
    return process.env.VEIN_VERSION;
  }

  try {
    const pkgUrl = new URL("../../package.json", import.meta.url);
    if (fs.existsSync(pkgUrl)) {
      const raw = fs.readFileSync(pkgUrl, "utf-8");
      const pkg = JSON.parse(raw) as { version?: string };
      if (pkg.version) {
        return pkg.version;
      }
    }
  } catch {
    // Fallback
  }

  return "0.0.1-dev";
}
