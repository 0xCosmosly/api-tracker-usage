import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import {
  DEFAULT_SYNC_FOLDER_NAME,
  sidebarStateSchema,
  type SidebarState,
  type SidebarSyncSettings,
  type SidebarSyncStatus,
  type putSidebarStateRpc,
} from "../shared/sidebar-sync";

const SYNC_FILENAME = "sidebar-sync.json";
const DEFAULT_POLL_MS = 10_000;
const TRANSIENT_READ_CODES = new Set(["EAGAIN", "EBUSY", "ECANCELED", "EDEADLK", "ETIMEDOUT", "ENOTCONN"]);

export function paseoHome(): string {
  return process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
}

/**
 * Local file shared with other Paseo plugins (e.g. chat-todos) and optionally
 * carried by Harness Sync. The server mirrors this file with the configured
 * sync folder so cross-Mac sidebar sync works with or without Harness Sync.
 */
export function sidebarStatePath(): string {
  return path.join(paseoHome(), SYNC_FILENAME);
}

/** Pre-0.2 (and pre-rename) installed builds kept the snapshot inside the plugin folder. */
function legacySidebarStatePath(): string {
  return path.join(paseoHome(), "plugins", "harness-sync-usage", "sync-state", "sidebar.json");
}

export function defaultICloudDriveRoot(): string {
  return (
    process.env.API_TRACKER_ICLOUD_DRIVE_ROOT ||
    path.join(os.homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs")
  );
}

export function defaultSyncFolderPath(): string {
  return path.join(defaultICloudDriveRoot(), DEFAULT_SYNC_FOLDER_NAME);
}

export function expandHomePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

export function resolveSyncFolder(settings: Pick<SidebarSyncSettings, "syncFolder">): {
  folder: string;
  usingDefaultICloud: boolean;
} {
  const trimmed = settings.syncFolder.trim();
  if (!trimmed) {
    return { folder: defaultSyncFolderPath(), usingDefaultICloud: true };
  }
  return { folder: path.resolve(expandHomePath(trimmed)), usingDefaultICloud: false };
}

/** Stable JSON serialization with sorted object keys for change deduplication. */
export function stableJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
        : v,
    ) ?? "null"
  );
}

type StateRecord = {
  state: SidebarState;
  raw: Record<string, unknown>;
  canonical: string;
};

export type ReadStateResult =
  | { status: "missing" }
  | { status: "placeholder" }
  | { status: "dataless" }
  | { status: "corrupt"; error: string }
  | { status: "unreadable"; error: string }
  | { status: "ok"; record: StateRecord };

export type MirrorOptions = {
  /** Override for tests simulating iCloud dataless files. */
  isDataless?: (filePath: string, stats: { size: number; blocks: number }) => boolean;
};

function defaultIsDataless(_filePath: string, stats: { size: number; blocks: number }): boolean {
  // On APFS/macOS, evicted iCloud Drive files report size > 0 and blocks === 0.
  return stats.size > 0 && stats.blocks === 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorCode(err: unknown): string | undefined {
  return err && typeof err === "object" && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;
}

function iCloudPlaceholderPath(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.icloud`);
}

export function isConflictCopyName(name: string, baseFilename = SYNC_FILENAME): boolean {
  if (!name || name === baseFilename || name.startsWith(".") || name.endsWith(".tmp")) return false;
  const ext = path.extname(baseFilename);
  const stem = path.basename(baseFilename, ext);
  if (!name.startsWith(stem) || !name.endsWith(ext)) return false;
  const middle = name.slice(stem.length, name.length - ext.length);
  // iCloud Drive: "sidebar-sync 2.json"
  if (/^\s+\d+$/.test(middle)) return true;
  // Dropbox / Drive / OneDrive: "sidebar-sync (conflicted copy ...).json"
  if (/^\s+\(.+\)$/.test(middle)) return true;
  // Syncthing: "sidebar-sync.sync-conflict-....json"
  if (/^\.sync-conflict-.+$/.test(middle)) return true;
  // Generic: "sidebar-sync-conflict....json" or "sidebar-sync conflict....json"
  if (/^[- ]conflict/i.test(middle)) return true;
  return false;
}

export async function readStateFileDetail(file: string, options?: MirrorOptions): Promise<ReadStateResult> {
  let stats: { size: number; blocks: number };
  try {
    stats = await stat(file);
  } catch (err) {
    if (errorCode(err) === "ENOENT") {
      return existsSync(iCloudPlaceholderPath(file)) ? { status: "placeholder" } : { status: "missing" };
    }
    const code = errorCode(err);
    if (code && TRANSIENT_READ_CODES.has(code)) return { status: "dataless" };
    return { status: "unreadable", error: err instanceof Error ? err.message : String(err) };
  }

  const checkDataless = options?.isDataless ?? defaultIsDataless;
  if (checkDataless(file, stats)) {
    return { status: "dataless" };
  }

  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT") {
      return existsSync(iCloudPlaceholderPath(file)) ? { status: "placeholder" } : { status: "missing" };
    }
    if (code && TRANSIENT_READ_CODES.has(code)) return { status: "dataless" };
    return { status: "unreadable", error: err instanceof Error ? err.message : String(err) };
  }

  if (!text.trim()) {
    return { status: "corrupt", error: "File is empty" };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (err) {
    return { status: "corrupt", error: err instanceof Error ? err.message : "Invalid JSON" };
  }

  if (!isObject(parsedJson)) {
    return { status: "corrupt", error: "Root JSON value must be an object" };
  }

  const parsed = sidebarStateSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { status: "corrupt", error: "JSON does not match sidebar-sync schema" };
  }

  const raw: Record<string, unknown> = { ...parsedJson, updatedAt: parsed.data.updatedAt, data: parsed.data.data };
  return {
    status: "ok",
    record: {
      state: parsed.data,
      raw,
      canonical: stableJson(raw),
    },
  };
}

/**
 * Merges two valid sidebar-sync records.
 * The record with the newer `updatedAt` wins for conflicting keys.
 * Unknown top-level keys and `data` keys owned by other plugins (such as
 * `chat-todos` from Magic To-Do) that are missing from the winner are preserved.
 */
export function mergeStateRecords(winner: StateRecord, loser: StateRecord): StateRecord {
  const mergedData: Record<string, unknown> = {
    ...loser.state.data,
    ...winner.state.data,
  };
  const mergedRaw: Record<string, unknown> = {
    ...loser.raw,
    ...winner.raw,
    updatedAt: winner.state.updatedAt,
    data: mergedData,
  };
  return {
    state: {
      updatedAt: winner.state.updatedAt,
      data: mergedData,
    },
    raw: mergedRaw,
    canonical: stableJson(mergedRaw),
  };
}

function mergeWithExistingData(base: StateRecord, incoming: SidebarState): StateRecord {
  const mergedData: Record<string, unknown> = {
    ...base.state.data,
    ...incoming.data,
  };
  const mergedRaw: Record<string, unknown> = {
    ...base.raw,
    updatedAt: incoming.updatedAt,
    data: mergedData,
  };
  return {
    state: {
      updatedAt: incoming.updatedAt,
      data: mergedData,
    },
    raw: mergedRaw,
    canonical: stableJson(mergedRaw),
  };
}

async function writeAtomicJson(file: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const temp = `${file}.${suffix}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
    await rename(temp, file);
  } catch (err) {
    try {
      await unlink(temp);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

async function hasAnyICloudPlaceholder(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir);
    return entries.some((name) => {
      if (!name.startsWith(".") || !name.endsWith(".icloud")) return false;
      const inner = name.slice(1, -".icloud".length);
      return inner === SYNC_FILENAME || isConflictCopyName(inner, SYNC_FILENAME);
    });
  } catch {
    return false;
  }
}

async function findConflictCopies(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries
      .filter((name) => isConflictCopyName(name, SYNC_FILENAME))
      .sort()
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

let activeSettings: SidebarSyncSettings = { enabled: true, syncFolder: "" };
let lastStatus: SidebarSyncStatus = {
  enabled: true,
  effectiveFolder: null,
  usingDefaultICloud: true,
  status: "idle",
  message: "Waiting for first sync",
  lastSyncedAt: null,
};
let writeChain: Promise<unknown> = Promise.resolve();

function setStatus(next: SidebarSyncStatus): SidebarSyncStatus {
  lastStatus = next;
  return next;
}

export function getSidebarSyncStatus(): SidebarSyncStatus {
  return { ...lastStatus };
}

export function configureSidebarSync(settings: Partial<SidebarSyncSettings>): void {
  activeSettings = {
    enabled: settings.enabled ?? true,
    syncFolder: typeof settings.syncFolder === "string" ? settings.syncFolder : "",
  };
  const { folder, usingDefaultICloud } = resolveSyncFolder(activeSettings);
  if (!activeSettings.enabled) {
    setStatus({
      enabled: false,
      effectiveFolder: null,
      usingDefaultICloud,
      status: "disabled",
      message: "Sync folder mirroring is turned off",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  } else {
    setStatus({
      ...lastStatus,
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
    });
  }
}

export async function readSidebarState(): Promise<SidebarState | null> {
  const current = await readStateFileDetail(sidebarStatePath());
  if (current.status === "ok") return current.record.state;
  // Only fall back to pre-0.2 legacy path when the current file does not exist at all.
  if (current.status !== "missing") return null;
  const legacy = await readStateFileDetail(legacySidebarStatePath());
  return legacy.status === "ok" ? legacy.record.state : null;
}

export async function getSidebarState() {
  return { state: await readSidebarState() };
}

async function mirrorOnceLocked(options?: MirrorOptions): Promise<SidebarSyncStatus> {
  const { folder, usingDefaultICloud } = resolveSyncFolder(activeSettings);
  if (!activeSettings.enabled) {
    return setStatus({
      enabled: false,
      effectiveFolder: null,
      usingDefaultICloud,
      status: "disabled",
      message: "Sync folder mirroring is turned off",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  if (usingDefaultICloud && !existsSync(defaultICloudDriveRoot())) {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud: true,
      status: "icloud-unavailable",
      message: "iCloud Drive is not available on this Mac; using local file only",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  const localFile = sidebarStatePath();
  const remoteFile = path.join(folder, SYNC_FILENAME);

  const localRes = await readStateFileDetail(localFile, options);
  if (localRes.status === "corrupt" || localRes.status === "unreadable") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "local-corrupt",
      message: `Skipped mirror: local sidebar-sync.json is unreadable (${localRes.error})`,
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }
  if (localRes.status === "dataless" || localRes.status === "placeholder") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "icloud-dataless",
      message: "Skipped mirror: local sidebar-sync.json is not fully downloaded",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  const remoteRes = await readStateFileDetail(remoteFile, options);
  if (remoteRes.status === "placeholder") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "icloud-placeholder",
      message: "Waiting for iCloud to download sidebar-sync.json",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }
  if (remoteRes.status === "dataless") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "icloud-dataless",
      message: "Waiting for iCloud to finish downloading sidebar-sync.json",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }
  if (remoteRes.status === "corrupt") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "remote-corrupt",
      message: `Skipped mirror: sync folder file is corrupt or partial (${remoteRes.error})`,
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }
  if (remoteRes.status === "unreadable") {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "remote-unreadable",
      message: `Skipped mirror: sync folder file is unreadable (${remoteRes.error})`,
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  // If remote file appears missing, double-check for any `.icloud` placeholder before creating it.
  if (remoteRes.status === "missing" && (await hasAnyICloudPlaceholder(folder))) {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "icloud-placeholder",
      message: "Waiting for iCloud to download sidebar-sync.json",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  // Collect all valid records: local (or legacy if missing), canonical remote, and any valid conflict copies.
  const candidates: StateRecord[] = [];
  if (localRes.status === "ok") {
    candidates.push(localRes.record);
  }
  if (remoteRes.status === "ok") {
    candidates.push(remoteRes.record);
  }

  const conflictFiles = await findConflictCopies(folder);
  let sawNewerConflict = false;
  let sawUnreadableConflict = false;
  for (const conflictFile of conflictFiles) {
    const cRes = await readStateFileDetail(conflictFile, options);
    if (cRes.status === "ok") {
      candidates.push(cRes.record);
      if (
        (remoteRes.status !== "ok" || cRes.record.state.updatedAt > remoteRes.record.state.updatedAt) &&
        (localRes.status !== "ok" || cRes.record.state.updatedAt > localRes.record.state.updatedAt)
      ) {
        sawNewerConflict = true;
      }
    } else if (cRes.status === "placeholder" || cRes.status === "dataless") {
      sawUnreadableConflict = true;
    }
  }

  // If no valid record exists anywhere yet, do nothing.
  if (candidates.length === 0) {
    if (sawUnreadableConflict) {
      return setStatus({
        enabled: true,
        effectiveFolder: folder,
        usingDefaultICloud,
        status: "icloud-placeholder",
        message: "Waiting for iCloud to download conflict copy",
        lastSyncedAt: lastStatus.lastSyncedAt,
      });
    }
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "idle",
      message: "No sidebar-sync.json yet",
      lastSyncedAt: lastStatus.lastSyncedAt,
    });
  }

  // Fold candidates newest-first so winner's updatedAt & conflicting keys win,
  // while preserving missing keys from older copies (e.g. chat-todos).
  candidates.sort((a, b) => b.state.updatedAt - a.state.updatedAt);
  let merged = candidates[0]!;
  for (let i = 1; i < candidates.length; i++) {
    merged = mergeStateRecords(merged, candidates[i]!);
  }

  const needsLocalWrite = localRes.status !== "ok" || localRes.record.canonical !== merged.canonical;
  const needsRemoteWrite = remoteRes.status !== "ok" || remoteRes.record.canonical !== merged.canonical;

  if (needsLocalWrite) {
    await writeAtomicJson(localFile, merged.raw);
  }
  if (needsRemoteWrite) {
    await writeAtomicJson(remoteFile, merged.raw);
  }

  const now = Date.now();
  if (sawNewerConflict) {
    return setStatus({
      enabled: true,
      effectiveFolder: folder,
      usingDefaultICloud,
      status: "conflict-resolved",
      message: "Merged conflict copy into sidebar-sync.json",
      lastSyncedAt: now,
    });
  }

  return setStatus({
    enabled: true,
    effectiveFolder: folder,
    usingDefaultICloud,
    status: "synced",
    message: needsLocalWrite || needsRemoteWrite ? "Synced sidebar-sync.json" : "Up to date",
    lastSyncedAt: needsLocalWrite || needsRemoteWrite ? now : (lastStatus.lastSyncedAt ?? now),
  });
}

/** Runs one serialized mirror pass between `~/.paseo/sidebar-sync.json` and the configured sync folder. */
export function syncSidebarMirror(options?: MirrorOptions): Promise<SidebarSyncStatus> {
  const run = writeChain.then(async () => {
    try {
      return await mirrorOnceLocked(options);
    } catch (err) {
      const { folder, usingDefaultICloud } = resolveSyncFolder(activeSettings);
      return setStatus({
        enabled: activeSettings.enabled,
        effectiveFolder: activeSettings.enabled ? folder : null,
        usingDefaultICloud,
        status: "error",
        message: err instanceof Error ? err.message : String(err),
        lastSyncedAt: lastStatus.lastSyncedAt,
      });
    }
  });
  writeChain = run.catch(() => {});
  return run;
}

export function putSidebarState(input: RpcInput<typeof putSidebarStateRpc>, options?: MirrorOptions) {
  const run = writeChain.then(async () => {
    const localFile = sidebarStatePath();
    const localRes = await readStateFileDetail(localFile, options);

    // Never silently clobber a corrupt or unreadable local file (could be mid-write or hold other plugin keys).
    if (localRes.status === "corrupt" || localRes.status === "unreadable") {
      return { stored: false, state: null };
    }

    let base: StateRecord | null = localRes.status === "ok" ? localRes.record : null;
    if (!base && localRes.status === "missing") {
      const legacy = await readStateFileDetail(legacySidebarStatePath(), options);
      if (legacy.status === "ok") base = legacy.record;
    }

    if (base && base.state.updatedAt >= input.updatedAt) {
      return { stored: false, state: base.state };
    }

    // Preserve keys owned by other plugins sharing sidebar-sync.json (e.g. chat-todos)
    // and any unknown top-level keys.
    const merged: StateRecord = base
      ? mergeWithExistingData(base, input)
      : {
          state: input,
          raw: { updatedAt: input.updatedAt, data: input.data },
          canonical: stableJson({ updatedAt: input.updatedAt, data: input.data }),
        };

    await writeAtomicJson(localFile, merged.raw);

    // Mirror immediately to the configured sync folder if enabled and safe.
    if (activeSettings.enabled) {
      try {
        await mirrorOnceLocked(options);
      } catch (err) {
        const { folder, usingDefaultICloud } = resolveSyncFolder(activeSettings);
        setStatus({
          enabled: true,
          effectiveFolder: folder,
          usingDefaultICloud,
          status: "error",
          message: err instanceof Error ? err.message : String(err),
          lastSyncedAt: lastStatus.lastSyncedAt,
        });
      }
    }

    // Return the final local state (which may include newer/merged keys from the mirror).
    const finalRes = await readStateFileDetail(localFile, options);
    return {
      stored: true,
      state: finalRes.status === "ok" ? finalRes.record.state : merged.state,
    };
  });
  writeChain = run.catch(() => {});
  return run;
}

export function startSidebarMirrorLoop(pollMs = DEFAULT_POLL_MS): () => void {
  void syncSidebarMirror();
  const timer = setInterval(() => {
    void syncSidebarMirror();
  }, pollMs);
  timer.unref?.();
  return () => {
    clearInterval(timer);
  };
}
