import type { PluginClientContext } from "@getpaseo/plugin/client";
import { getSidebarStateRpc, putSidebarStateRpc } from "../shared/sidebar-sync";
import {
  applySnapshot,
  canSync,
  claimSidebarSyncOwner,
  pickSidebarData,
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

      // Apply incoming sidebar settings silently without forcing a reload.
      // (Clear any legacy appliedAt flag from older versions so it never loops.)
      const appliedAt = meta?.appliedAt ?? 0;
      if (meta && appliedAt > 0 && windowLoadedAt() > 0 && windowLoadedAt() <= appliedAt) {
        writeMeta({ lastSeen: meta.lastSeen, lastHash: meta.lastHash, ...(meta.normalizeNext ? { normalizeNext: true } : {}) });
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
      // Compare only keys this plugin owns; other plugins (e.g. chat-todos)
      // store unrelated data in the same shared file and must never reload Paseo.
      if (remote && remoteIsNew && !editedHere) {
        if (stable(pickSidebarData(remote.data)) !== localHash) {
          applySnapshot(remote.data);
          writeMeta({ lastSeen: remote.updatedAt, lastHash: stable(readSnapshot()), normalizeNext: true });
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
        } else if (state && stable(pickSidebarData(state.data)) !== localHash) {
          applySnapshot(state.data);
          writeMeta({ lastSeen: state.updatedAt, lastHash: stable(readSnapshot()), normalizeNext: true });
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
