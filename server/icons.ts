import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findSvgIconProblem } from "@getpaseo/plugin";

export const SAFE_PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const PLUGIN_ID = "api-tracker-usage";

export interface ProviderIconSpec {
  id: string;
  label?: string;
}

/**
 * Local directory installations live outside `~/.paseo/plugins`, so the
 * fallback path must come from Paseo's config instead of assuming a managed
 * install. Paseo validates usage-source icons against that configured source
 * directory, so copying icons anywhere else makes plugin startup fail.
 */
export function resolveConfiguredPluginRootDir(home: string): string | null {
  try {
    const raw = readFileSync(path.join(home, "config.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || !("plugins" in parsed)) return null;
    const plugins = (parsed as { plugins?: unknown }).plugins;
    if (!plugins || typeof plugins !== "object") return null;
    for (const entry of Object.values(plugins as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = (entry as { path?: unknown }).path;
      if (typeof candidate !== "string" || !candidate.trim()) continue;
      let resolved: string;
      try {
        resolved = realpathSync.native(path.resolve(candidate));
      } catch {
        continue;
      }
      try {
        const manifest = JSON.parse(readFileSync(path.join(resolved, "paseo-plugin.json"), "utf8")) as unknown;
        if (manifest && typeof manifest === "object" && (manifest as { id?: unknown }).id === PLUGIN_ID) {
          return resolved;
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Fall through to the managed-install location.
  }
  return null;
}

export function resolvePluginRootDir(
  env: NodeJS.ProcessEnv = process.env,
  moduleDir: string | undefined = import.meta.dirname,
): string {
  // server/icons.ts sits directly under <pluginRoot>/server/.
  // The plugin runtime loads the bundled server inside plugin-process, where
  // import.meta.dirname is unavailable, so resolve the directory via config.
  const here =
    moduleDir ??
    (import.meta.url?.startsWith("file:") ? path.dirname(fileURLToPath(import.meta.url)) : undefined);
  if (here && path.basename(here) === "server") return path.resolve(here, "..");
  const home = env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  return resolveConfiguredPluginRootDir(home) ?? path.join(home, "plugins", PLUGIN_ID);
}

/**
 * API Tracker exports ready-to-use provider SVGs and manifest.json here
 * alongside balances.json. The plugin consumes those files instead of tracing
 * the app's mask PNGs itself.
 */
export function resolveAPITrackerIconsDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const custom = env.API_TRACKER_ICONS_DIR?.trim();
  if (custom) dirs.push(path.resolve(custom));
  dirs.push(path.join(os.homedir(), "Library", "Application Support", "APITracker", "icons"));
  return [...new Set(dirs)];
}

export function readProviderIconManifest(
  iconDirs = resolveAPITrackerIconsDirs(),
): ProviderIconSpec[] {
  const byId = new Map<string, ProviderIconSpec>();
  for (const dir of iconDirs) {
    let raw: string;
    try {
      raw = readFileSync(path.join(dir, "manifest.json"), "utf8");
    } catch {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
      if (!SAFE_PROVIDER_ID.test(id) || byId.has(id)) continue;
      const label = typeof record.name === "string" && record.name.trim() ? record.name.trim() : undefined;
      byId.set(id, label ? { id, label } : { id });
    }
  }
  return [...byId.values()];
}

/**
 * Discovers provider IDs from API Tracker's exported manifest and SVG files
 * (plus any directory passed in, such as the plugin's bundled fallback icons).
 */
export function scanIconProviderIds(iconDirs = resolveAPITrackerIconsDirs()): string[] {
  const ids = new Set<string>();
  for (const spec of readProviderIconManifest(iconDirs)) ids.add(spec.id);
  for (const dir of iconDirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const lower = name.toLowerCase();
      if (!lower.endsWith(".svg")) continue;
      const id = lower.slice(0, -".svg".length);
      if (SAFE_PROVIDER_ID.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Copies `icons/<id>.svg` into the plugin directory when API Tracker exported
 * an SVG for the provider. Falls back to the plugin's bundled icon or generic logo.
 */
export function ensureProviderIcon(
  id: string,
  pluginRootDir = resolvePluginRootDir(),
  sourceDirs = resolveAPITrackerIconsDirs(),
): string {
  const safeId = id.trim().toLowerCase();
  if (!SAFE_PROVIDER_ID.test(safeId)) return "icon.svg";

  const iconsDir = path.join(pluginRootDir, "icons");
  const relPath = `icons/${safeId}.svg`;
  const destPath = path.join(iconsDir, `${safeId}.svg`);

  for (const dir of sourceDirs) {
    const sourcePath = path.join(dir, `${safeId}.svg`);
    let raw: string;
    try {
      raw = readFileSync(sourcePath, "utf8");
    } catch {
      continue;
    }
    if (findSvgIconProblem(raw) !== null) continue;
    try {
      let existing: string | null = null;
      try {
        existing = readFileSync(destPath, "utf8");
      } catch {
        // Missing destination -> write it below.
      }
      if (existing !== raw) {
        mkdirSync(iconsDir, { recursive: true });
        writeFileSync(destPath, raw, "utf8");
      }
    } catch (error) {
      console.error(`[api-tracker-usage] failed to copy icon for ${safeId}:`, error);
    }
    break;
  }

  try {
    const content = readFileSync(destPath, "utf8");
    if (findSvgIconProblem(content) === null) return relPath;
  } catch {
    // Fall back to the plugin's main icon.
  }
  return "icon.svg";
}
