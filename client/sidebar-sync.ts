import type { PluginClientContext } from "@getpaseo/plugin/client";
import { getSidebarStateRpc, putSidebarStateRpc } from "../shared/sidebar-sync";
import {
  applySnapshot,
  canSync,
  claimSidebarSyncOwner,
  readMeta,
  readSnapshot,
  releaseSidebarSyncOwner,
  reloadWhenIdle,
  stable,
  startIdleTracking,
  stopInputTracking,
  stopReload,
  windowLoadedAt,
  writeMeta,
} from "./web";

const INTERVAL_MS = 5_000;

/**
 * Keeps Paseo's sidebar settings (project and workspace order, collapsed
 * sections, sort and grouping, row items, usage footer) the same on every
 * Mac. The newest change wins: a local edit is saved to the shared file, and a
 * newer file from the other Mac (carried by Harness Sync) is applied here.
 */
export function startSidebarSync(client: PluginClientContext): () => void {
  if (!canSync()) return () => {};
  const ownerToken = claimSidebarSyncOwner();
  if (!ownerToken) return () => {};
  startIdleTracking();
  let stopped = false;
  let busy = false;

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      const local = readSnapshot();
      if (!local) return;
      const localHash = stable(local);
      const meta = readMeta();
      const { state: remote } = await client.rpc(getSidebarStateRpc, {});

      // Settings from another Mac were written to localStorage after Paseo's
      // window loaded, so it still shows the old ones: reload it first.
      // Never fall back to lastSeen here, because local writes update lastSeen
      // after windowLoadedAt() and would otherwise reload our own window.
      const appliedAt = meta?.appliedAt ?? 0;
      if (meta && appliedAt > 0 && windowLoadedAt() > 0 && windowLoadedAt() <= appliedAt) {
        reloadWhenIdle();
        return;
      }

      // After that reload Paseo may tidy the settings. Take that as the new
      // baseline instead of a local edit, so the Macs never ping-pong.
      if (meta?.normalizeNext) {
        writeMeta({ lastSeen: meta.lastSeen, lastHash: localHash });
        return;
      }

      const remoteIsNew = remote !== null && remote.updatedAt > (meta?.lastSeen ?? 0);
      const editedHere = meta !== null && meta.lastHash !== localHash;

      // A newer change from the other Mac, and nothing changed here: apply it.
      // (On first run there is no history, so an existing shared file wins.)
      if (remote && remoteIsNew && !editedHere) {
        if (stable(remote.data) !== localHash) {
          applySnapshot(remote.data);
          writeMeta({ lastSeen: remote.updatedAt, lastHash: stable(readSnapshot()), normalizeNext: true, appliedAt: Date.now() });
          reloadWhenIdle();
        } else {
          writeMeta({ lastSeen: remote.updatedAt, lastHash: localHash });
        }
        return;
      }

      // Changed here (newest edit wins), or first run with no shared file yet.
      if (editedHere || meta === null) {
        const updatedAt = Date.now();
        const { stored, state } = await client.rpc(putSidebarStateRpc, { updatedAt, data: local });
        if (stored) {
          writeMeta({ lastSeen: updatedAt, lastHash: localHash });
        } else if (state && stable(state.data) !== localHash) {
          applySnapshot(state.data);
          writeMeta({ lastSeen: state.updatedAt, lastHash: stable(readSnapshot()), normalizeNext: true, appliedAt: Date.now() });
          reloadWhenIdle();
        } else if (state) {
          writeMeta({ lastSeen: state.updatedAt, lastHash: localHash });
        }
      }
    } catch {
      // The daemon may be restarting; try again on the next tick.
    } finally {
      busy = false;
    }
  }

  void tick();
  const timer = setInterval(() => void tick(), INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    stopReload();
    stopInputTracking();
    releaseSidebarSyncOwner(ownerToken);
  };
}
