import { existsSync, watch, type FSWatcher } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveAPITrackerIconsDirs } from "./server/icons";
import {
  configureSidebarSync,
  getSidebarState,
  getSidebarSyncStatus,
  putSidebarState,
  startSidebarMirrorLoop,
  syncSidebarMirror,
} from "./server/sidebar-sync";
import {
  getSidebarStateRpc,
  getSidebarSyncStatusRpc,
  putSidebarStateRpc,
  sidebarSyncSettings,
} from "./shared/sidebar-sync";
import {
  ROUTERPLUS_CACHE_TTL_MS,
  discoverRouterPlus,
  fetchRouterPlusUsage,
  routerPlusInputSchema,
} from "./server/routerplus";
import {
  discoverFallback,
  discoverProvider,
  fetchUsage,
  inputSchema,
  resolveBalancesFilePath,
  resolveProviderIds,
  resolveProviderSpecs,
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

function watchForProviderChanges(registeredIds: ReadonlySet<string>): () => void {
  if (process.env.API_TRACKER_BALANCES_PATH || process.env.API_TRACKER_ICONS_DIR) {
    return () => {};
  }

  let reloadTriggered = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const watchers: FSWatcher[] = [];

  const checkForChanges = () => {
    if (reloadTriggered) return;

    // Reload when API Tracker's active provider set changes (add, remove,
    // enable, or disable) so Paseo's usage sources mirror the app.
    const currentIds = resolveProviderIds();
    const providerSetChanged =
      currentIds.length !== registeredIds.size ||
      currentIds.some((id) => !registeredIds.has(id));

    if (!providerSetChanged) return;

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
  const settingsHandle = server.registerSettings(sidebarSyncSettings);
  void settingsHandle
    .read()
    .then((state) => {
      if (state.status === "ready") {
        configureSidebarSync(state.values);
        void syncSidebarMirror();
      }
    })
    .catch(() => {});
  const stopSettingsSub = settingsHandle.subscribe((state) => {
    if (state.status === "ready") {
      configureSidebarSync(state.values);
      void syncSidebarMirror();
    }
  });
  const stopMirrorLoop = startSidebarMirrorLoop();

  server.handle(getSidebarStateRpc, getSidebarState);
  server.handle(putSidebarStateRpc, (input) => putSidebarState(input));
  server.handle(getSidebarSyncStatusRpc, () => getSidebarSyncStatus());

  const providers = resolveProviderSpecs();
  const registeredIds = new Set(providers.map((provider) => provider.id.toLowerCase()));

  for (const provider of providers) {
    server.registerUsageSource({
      id: `api-tracker-${provider.id}`,
      label: provider.label,
      icon: provider.icon,
      // API Tracker balances are host-level and independent of Paseo's own
      // provider logins. Declaring provider hints here makes Paseo default-hide
      // the card whenever those harnesses are disabled or unavailable.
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
    cacheTtlMs: API_TRACKER_CACHE_TTL_MS,
    input: inputSchema,
    discover: (scope) => discoverFallback(scope, registeredIds),
    fetch: fetchUsage,
  });

  // RouterPlus Pass windows from the local numbers-only routerplus-pass.json file.
  server.registerUsageSource({
    id: "routerplus",
    label: "RouterPlus",
    icon: "icons/routerplus.svg",
    cacheTtlMs: ROUTERPLUS_CACHE_TTL_MS,
    input: routerPlusInputSchema,
    discover: (scope) => discoverRouterPlus(scope),
    fetch: (input) => fetchRouterPlusUsage(input),
  });

  const stopWatcher = watchForProviderChanges(registeredIds);
  return () => {
    stopWatcher();
    stopMirrorLoop();
    stopSettingsSub();
  };
}
