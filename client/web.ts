// Browser-only helpers. Every export checks for web storage first and is a
// no-op elsewhere (iOS / Android clients have no shared localStorage).

/** Paseo storage keys copied whole. */
const WHOLE_KEYS = [
  "sidebar-project-workspace-order",
  "sidebar-collapsed-sections",
  "sidebar-view",
  "usage-summary-lines",
];
const SIDEBAR_VIEW_KEY = "sidebar-view";
/**
 * Sidebar filters hide hosts/projects on one computer and must never travel to
 * another Mac. Only the layout fields of `sidebar-view` are shared.
 */
const LOCAL_ONLY_SIDEBAR_VIEW_FIELDS = [
  "hostFilters",
  "hostFilter",
  "projectFilters",
  "labelFilter",
] as const;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

/** Copy of `sidebar-view` without per-computer filters, safe to upload. */
export function stripSidebarViewFilters(value: unknown): unknown {
  const record = asObject(value);
  const state = asObject(record?.state);
  if (!record || !state) return value;
  const nextState: JsonObject = { ...state };
  for (const key of LOCAL_ONLY_SIDEBAR_VIEW_FIELDS) delete nextState[key];
  return { ...record, state: nextState };
}

/**
 * Applies incoming sidebar layout fields onto the local `sidebar-view`, while
 * keeping the local filters untouched.
 */
export function mergeSidebarView(current: unknown, incoming: unknown): unknown {
  const incomingRecord = asObject(incoming);
  const incomingState = asObject(incomingRecord?.state);
  if (!incomingRecord || !incomingState) return stripSidebarViewFilters(incoming);
  const currentRecord = asObject(current);
  const currentState = asObject(currentRecord?.state) ?? {};
  const mergedState: JsonObject = { ...currentState };
  for (const [key, fieldValue] of Object.entries(incomingState)) {
    if ((LOCAL_ONLY_SIDEBAR_VIEW_FIELDS as readonly string[]).includes(key)) continue;
    mergedState[key] = fieldValue;
  }
  for (const key of LOCAL_ONLY_SIDEBAR_VIEW_FIELDS) {
    if (key in currentState) mergedState[key] = currentState[key];
  }
  return { ...(currentRecord ?? {}), ...incomingRecord, state: mergedState };
}
/** App settings: only the sidebar fields are shared, not theme, fonts, etc. */
const APP_SETTINGS_KEY = "@paseo:app-settings";
const isSidebarSetting = (field: string) => field.startsWith("sidebar") || field === "usage";

/**
 * Plugin client code runs in its own frame inside Paseo. Focus, input, load
 * time and reload must use Paseo's main window, not that frame.
 */
function appWindow(): Win {
  const self = globalThis as unknown as Win & { top?: Win };
  try {
    const top = self.top;
    if (top && top !== self && top.location) return top;
  } catch {
    // A cross-origin parent: fall back to this frame.
  }
  return self;
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
type Win = {
  document?: { hidden?: boolean; hasFocus?: () => boolean };
  addEventListener?: (t: string, f: () => void) => void;
  removeEventListener?: (t: string, f: () => void) => void;
  location?: { reload(): void };
  performance?: { timeOrigin?: number };
  __apiTrackerSidebarOwner?: symbol;
};

function storage(): Storage | null {
  const s = (globalThis as { localStorage?: Storage }).localStorage;
  return s && typeof s.getItem === "function" ? s : null;
}

export function canSync(): boolean {
  return storage() !== null;
}

function parse(text: string | null): unknown {
  if (text === null) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/** JSON with sorted object keys, so equal settings always compare equal. */
export function stable(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
        : v,
    ) ?? "null"
  );
}

export function readSnapshot(): Record<string, unknown> | null {
  const s = storage();
  if (!s) return null;
  const data: Record<string, unknown> = {};
  for (const key of WHOLE_KEYS) {
    const value = parse(s.getItem(key));
    if (value === undefined) continue;
    data[key] = key === SIDEBAR_VIEW_KEY ? stripSidebarViewFilters(value) : value;
  }
  const settings = parse(s.getItem(APP_SETTINGS_KEY));
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    data[APP_SETTINGS_KEY] = Object.fromEntries(
      Object.entries(settings as Record<string, unknown>).filter(([field]) => isSidebarSetting(field)),
    );
  }
  return data;
}

export function pickSidebarData(data: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of WHOLE_KEYS) {
    if (!(key in data)) continue;
    picked[key] = key === SIDEBAR_VIEW_KEY ? stripSidebarViewFilters(data[key]) : data[key];
  }
  const incoming = data[APP_SETTINGS_KEY];
  if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
    picked[APP_SETTINGS_KEY] = Object.fromEntries(
      Object.entries(incoming as Record<string, unknown>).filter(([field]) => isSidebarSetting(field)),
    );
  }
  return picked;
}

export function applySnapshot(data: Record<string, unknown>): void {
  const s = storage();
  if (!s) return;
  for (const key of WHOLE_KEYS) {
    if (!(key in data)) continue;
    const value = key === SIDEBAR_VIEW_KEY
      ? mergeSidebarView(parse(s.getItem(key)), data[key])
      : data[key];
    s.setItem(key, JSON.stringify(value));
  }
  const incoming = data[APP_SETTINGS_KEY];
  if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
    const current = parse(s.getItem(APP_SETTINGS_KEY));
    const base = current && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
    s.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...base, ...(incoming as Record<string, unknown>) }));
  }
}

const META_KEY = "api-tracker:sidebar-sync";
export type SyncMeta = { lastSeen: number; lastHash: string | null; normalizeNext?: boolean; appliedAt?: number };

export function readMeta(): SyncMeta | null {
  const value = parse(storage()?.getItem(META_KEY) ?? null);
  return value && typeof value === "object" ? (value as SyncMeta) : null;
}

export function writeMeta(meta: SyncMeta): void {
  storage()?.setItem(META_KEY, JSON.stringify(meta));
}

const IDLE_MS = 60_000;
const INPUT_EVENTS = ["keydown", "pointerdown", "mousedown", "mousemove", "wheel", "touchstart"] as const;
let lastInput = Date.now();
let inputWatchedWin: Win | null = null;
const markInput = () => { lastInput = Date.now(); };

function watchInput(w: Win): void {
  if (inputWatchedWin === w) return;
  stopInputTracking();
  inputWatchedWin = w;
  for (const type of INPUT_EVENTS) {
    w.addEventListener?.(type, markInput);
  }
}

/** Call early so idle time is measured from real user input. */
export function startIdleTracking(): void {
  watchInput(appWindow());
}

export function stopInputTracking(): void {
  if (!inputWatchedWin) return;
  for (const type of INPUT_EVENTS) {
    inputWatchedWin.removeEventListener?.(type, markInput);
  }
  inputWatchedWin = null;
}

export function claimSidebarSyncOwner(): symbol | null {
  const w = appWindow();
  if (w.__apiTrackerSidebarOwner) return null;
  const token = Symbol("api-tracker-sidebar-owner");
  w.__apiTrackerSidebarOwner = token;
  return token;
}

export function releaseSidebarSyncOwner(token: symbol | null): void {
  if (!token) return;
  const w = appWindow();
  if (w.__apiTrackerSidebarOwner === token) {
    delete w.__apiTrackerSidebarOwner;
  }
}

let reloadTimer: ReturnType<typeof setInterval> | null = null;
/**
 * Paseo reads these settings at startup, so applying them needs a window
 * reload. Reload when the window is in the background, or once nobody has
 * typed, clicked or moved the mouse in it for a minute, so a reload never
 * interrupts work.
 */
export function stopReload(): void {
  if (reloadTimer) {
    clearInterval(reloadTimer);
    reloadTimer = null;
  }
}

export function reloadWhenIdle(): void {
  // Never force-reload the live Paseo desktop window — doing so flickers
  // the app and interrupts active sessions. Synced sidebar settings are
  // already written to localStorage and apply on the next normal reload.
  stopReload();
}

/** When Paseo's main window loaded (ms since 1970), or 0 when unknown. */
export function windowLoadedAt(): number {
  const origin = appWindow().performance?.timeOrigin;
  return typeof origin === "number" ? origin : 0;
}
