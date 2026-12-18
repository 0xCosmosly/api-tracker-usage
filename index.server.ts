import { existsSync, watch, type FSWatcher } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveAPITrackerIconsDirs, scanIconProviderIds } from "./server/icons";
import { getSidebarState, putSidebarState } from "./server/sidebar-sync";
import { getSidebarStateRpc, putSidebarStateRpc } from "./shared/sidebar-sync";
import { getSidebarPreviewPairsRpc } from "./shared/sidebar-preview";
import {
  discoverFallback,
  discoverProvider,
  fetchUsage,
  inputSchema,
  readBalancesFileSync,
  readSidebarPreviewPairs,
  resolveBalancesFilePath,
  resolveProviderSpecs,
  SAFE_PROVIDER_ID,
} from "./server/usage";

const API_TRACKER_CACHE_TTL_MS = 30_000;
const RELOAD_DEBOUNCE_MS = 2_000;

function resolvePaseoCli(): string {
  const candidates = [
    process.env.PASEO_CLI_PATH,
    "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    path.join(os.homedir(), ".local", "bin", "paseo"),
    "/opt/homebrew/bin/paseo",
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return "paseo";
}

function watchForNewProviders(
  registeredIds: ReadonlySet<string>,
  iconById: ReadonlyMap<string, string>,
): () => void {
  if (process.env.API_TRACKER_BALANCES_PATH || process.env.API_TRACKER_ICONS_DIR) {
    return () => {};
  }

  let reloadTriggered = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const watchers: FSWatcher[] = [];

  const checkForChanges = () => {
    if (reloadTriggered) return;

    const hasNewBalanceProvider = readBalancesFileSync().some((entry) => {
      const lower = entry.id.trim().toLowerCase();
      return SAFE_PROVIDER_ID.test(lower) && !registeredIds.has(lower);
    });
    const iconIds = scanIconProviderIds();
    const hasNewIcon = iconIds.some((id) => {
      const lower = id.toLowerCase();
      return SAFE_PROVIDER_ID.test(lower) && !registeredIds.has(lower);
    });

    if (!hasNewBalanceProvider && !hasNewIcon) return;

    reloadTriggered = true;
    try {
      const child = spawn(resolvePaseoCli(), ["plugin", "reload", "api-tracker-usage"], {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", (error) => {
        reloadTriggered = false;
        console.error("[api-tracker-usage] auto-reload spawn failed:", error);
      });
      child.unref();
    } catch (error) {
      reloadTriggered = false;
      console.error("[api-tracker-usage] auto-reload failed:", error);
    }
  };

  const scheduleCheck = () => {
    if (reloadTriggered) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      checkForChanges();
    }, RELOAD_DEBOUNCE_MS);
    timer.unref?.();
  };

  const watchDirs = [
    path.dirname(resolveBalancesFilePath()),
    ...resolveAPITrackerIconsDirs(),
  ];

  for (const dir of watchDirs) {
    if (!existsSync(dir)) continue;
    try {
      const watcher = watch(dir, () => scheduleCheck());
      watcher.on("error", () => {});
      watchers.push(watcher);
    } catch {
      // Directory may not be watchable or may not exist yet.
    }
  }

  return () => {
    if (timer) clearTimeout(timer);
    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore close errors.
      }
    }
  };
}

export default function contribute(server: PluginServerContext) {
  server.handle(getSidebarStateRpc, getSidebarState);
  server.handle(putSidebarStateRpc, putSidebarState);
  server.handle(getSidebarPreviewPairsRpc, () => ({ pairs: readSidebarPreviewPairs() }));

  const providers = resolveProviderSpecs();
  const registeredIds = new Set(providers.map((provider) => provider.id.toLowerCase()));
  const iconById = new Map(providers.map((provider) => [provider.id.toLowerCase(), provider.icon]));

  for (const provider of providers) {
    server.registerUsageSource({
      id: `api-tracker-${provider.id}`,
      label: provider.label,
      icon: provider.icon,
      providers: ["omp", "opencode", "pi"],
      cacheTtlMs: API_TRACKER_CACHE_TTL_MS,
      input: inputSchema,
      discover: (scope) => discoverProvider(scope, provider.id),
      fetch: fetchUsage,
    });
  }

  // Fallback source for any custom/future provider added before the next reload.
  server.registerUsageSource({
    id: "api-tracker",
    label: "API Tracker",
    icon: "icon.svg",
    providers: ["omp", "opencode", "pi"],
    cacheTtlMs: API_TRACKER_CACHE_TTL_MS,
    input: inputSchema,
    discover: (scope) => discoverFallback(scope, registeredIds),
    fetch: fetchUsage,
  });

  return watchForNewProviders(registeredIds, iconById);
}
