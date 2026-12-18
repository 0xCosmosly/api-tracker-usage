import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  type UsageAccount,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import {
  ensureProviderIcon,
  readProviderIconManifest,
  resolveAPITrackerIconsDirs,
  resolvePluginRootDir,
  scanIconProviderIds,
} from "./icons";

/** Swift Date JSON encodes seconds since 2001-01-01T00:00:00Z. */
const APPLE_CFA_EPOCH_OFFSET_SECONDS = 978_307_200;
const STALE_AFTER_MS = 15 * 60_000;
const SAFE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface APITrackerProviderSpec {
  id: string;
  label: string;
  icon: string;
}

export const inputSchema = z.strictObject({
  filePath: z.string().min(1),
  providerId: z.string().min(1),
});

const BalanceEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    baseline: z.number().finite(),
    remaining: z.number().finite(),
    updated: z.union([z.number().finite(), z.string()]).optional(),
    account: z.string().optional(),
    expires: z.string().nullable().optional(),
    live: z.boolean().optional(),
    tokensPerDay: z.number().finite().nullable().optional(),
    runwayDays: z.number().int().nullable().optional(),
    runwayHours: z.number().finite().nullable().optional(),
    cycleBaseline: z.number().finite().nullable().optional(),
    disabled: z.boolean().nullable().optional(),
  })
  .passthrough();

type BalanceEntry = z.infer<typeof BalanceEntrySchema>;

const BalancesFileSchema = z.array(BalanceEntrySchema);

export function resolveBalancesFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.API_TRACKER_BALANCES_PATH?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), "Library", "Application Support", "APITracker", "balances.json");
}

function stableAccountKey(providerId: string): string {
  const sanitized = providerId.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  if (SAFE_KEY_PATTERN.test(sanitized)) return sanitized;
  return hashAccountKey(providerId);
}

function formatKnownAccountLabel(entry: BalanceEntry): string | undefined {
  const account = entry.account?.trim();
  if (!account || account.endsWith(" Account") || account === entry.name) {
    return undefined;
  }
  return account;
}

function formatFallbackAccountLabel(entry: BalanceEntry): string {
  const account = formatKnownAccountLabel(entry);
  return account ? `${entry.name} (${account})` : entry.name;
}

function parseUpdatedTimestamp(updated: BalanceEntry["updated"]): Date | null {
  if (typeof updated === "string") {
    const parsed = new Date(updated);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof updated !== "number" || !Number.isFinite(updated) || updated <= 0) {
    return null;
  }
  // Swift's JSONEncoder defaults to seconds since 2001-01-01 (~8e8 in 2026).
  const unixMs =
    updated > 1e12
      ? updated
      : updated > 1_200_000_000
        ? updated * 1000
        : (updated + APPLE_CFA_EPOCH_OFFSET_SECONDS) * 1000;
  const parsed = new Date(unixMs);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatTokensPerDay(count: number): string {
  if (!Number.isFinite(count) || count < 0) return "0";
  if (count >= 1_000_000_000) {
    const val = count / 1_000_000_000;
    return val % 1 === 0 ? `${val.toFixed(0)}B` : `${val.toFixed(1)}B`;
  }
  if (count >= 1_000_000) {
    const val = count / 1_000_000;
    return val % 1 === 0 ? `${val.toFixed(0)}M` : `${val.toFixed(1)}M`;
  }
  if (count >= 100_000) {
    return `${Math.round(count / 1_000)}K`;
  }
  if (count >= 10_000) {
    const val = count / 1_000;
    return val % 1 === 0 ? `${val.toFixed(0)}K` : `${val.toFixed(1)}K`;
  }
  return Math.round(count).toLocaleString("en-US");
}

function roundUsd(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatRunway(entry: BalanceEntry): string | null {
  if (typeof entry.runwayHours === "number" && Number.isFinite(entry.runwayHours) && entry.runwayHours >= 0) {
    if (entry.runwayHours < 1) {
      const mins = Math.max(1, Math.round(entry.runwayHours * 60));
      return `${mins} min`;
    }
    if (entry.runwayHours < 24) {
      return `${entry.runwayHours.toFixed(1)} hours`;
    }
    if (typeof entry.runwayDays !== "number" || !Number.isInteger(entry.runwayDays) || entry.runwayDays < 0) {
      const days = Math.round(entry.runwayHours / 24);
      return days === 1 ? "1 day" : `${days} days`;
    }
  }
  if (typeof entry.runwayDays === "number" && Number.isInteger(entry.runwayDays) && entry.runwayDays >= 0) {
    return entry.runwayDays === 1 ? "1 day" : `${entry.runwayDays} days`;
  }
  return null;
}

async function readBalancesFile(filePath: string): Promise<BalanceEntry[] | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return BalancesFileSchema.parse(JSON.parse(raw));
}

function matchesSessionModel(scope: Extract<UsageScope, { kind: "session" }>, providerId: string): boolean {
  if (!["omp", "opencode", "pi"].includes(scope.provider)) return false;
  const model = scope.model?.trim().toLowerCase();
  if (!model) return false;
  return model.startsWith(`${providerId.toLowerCase()}/`);
}

function toUsageAccount(
  entry: BalanceEntry,
  filePath: string,
  label: string | undefined,
  provider = "omp",
): UsageAccount {
  return {
    key: stableAccountKey(entry.id),
    ...(label ? { label } : {}),
    harness: "API Tracker",
    provider,
    input: { filePath, providerId: entry.id },
  };
}

export async function discoverProvider(
  scope: UsageScope,
  providerId: string,
): Promise<UsageAccount[]> {
  const filePath = resolveBalancesFilePath();
  let entries: BalanceEntry[] | null;
  try {
    entries = await readBalancesFile(filePath);
  } catch {
    return [];
  }
  if (!entries) return [];

  const target = providerId.toLowerCase();
  const entry = entries.find(
    (item) => item.id.toLowerCase() === target && item.disabled !== true,
  );
  if (!entry) return [];

  if (scope.kind === "session" && !matchesSessionModel(scope, entry.id)) {
    return [];
  }

  const sessionProvider = scope.kind === "session" ? scope.provider : "omp";
  return [toUsageAccount(entry, filePath, formatKnownAccountLabel(entry), sessionProvider)];
}

export const SAFE_PROVIDER_ID = /^[a-z][a-z0-9._-]{0,63}$/;

export function readBalancesFileSync(filePath = resolveBalancesFilePath()): BalanceEntry[] {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = BalancesFileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/**
 * USD remaining/total pairs that Paseo renders as combined balances. The
 * sidebar preview simplifies these back to the dollar amount remaining.
 */
export function readSidebarPreviewPairs(
  filePath = resolveBalancesFilePath(),
): { remaining: number; total: number }[] {
  const unique = new Map<string, { remaining: number; total: number }>();
  for (const entry of readBalancesFileSync(filePath)) {
    if (entry.disabled === true) continue;
    const cycleTotal =
      typeof entry.cycleBaseline === "number" && entry.cycleBaseline > 0 ? entry.cycleBaseline : entry.baseline;
    const total = roundUsd(cycleTotal);
    if (!(total > 0)) continue;
    const remaining = roundUsd(entry.remaining);
    unique.set(`${remaining}|${total}`, { remaining, total });
  }
  return [...unique.values()];
}

function defaultLabelForId(id: string): string {
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Builds provider metadata from API Tracker's exported icon manifest and
 * `balances.json`, falling back to the plugin's bundled icon set so a fresh
 * install still registers the built-in providers before API Tracker runs.
 */
export function resolveProviderSpecs(): APITrackerProviderSpec[] {
  const iconDirs = resolveAPITrackerIconsDirs();
  const manifest = new Map(readProviderIconManifest(iconDirs).map((spec) => [spec.id, spec]));
  const byId = new Map<string, { id: string; label: string }>();

  for (const spec of manifest.values()) {
    byId.set(spec.id, { id: spec.id, label: spec.label ?? defaultLabelForId(spec.id) });
  }

  const pluginRoot = resolvePluginRootDir();
  const bundledIconsDir = path.join(pluginRoot, "icons");
  // Bundled icons are only a pre-export fallback; once API Tracker writes its
  // manifest, stale plugin-local files must not register removed providers.
  const iconScanDirs = manifest.size > 0 ? iconDirs : [...iconDirs, bundledIconsDir];
  for (const iconId of scanIconProviderIds(iconScanDirs)) {
    const lowerId = iconId.toLowerCase();
    if (!SAFE_PROVIDER_ID.test(lowerId) || byId.has(lowerId)) continue;
    byId.set(lowerId, { id: lowerId, label: defaultLabelForId(lowerId) });
  }

  for (const entry of readBalancesFileSync()) {
    const lowerId = entry.id.trim().toLowerCase();
    if (!SAFE_PROVIDER_ID.test(lowerId)) continue;
    const existing = byId.get(lowerId);
    const label = entry.name.trim() || defaultLabelForId(lowerId);
    if (!existing) {
      byId.set(lowerId, { id: lowerId, label });
    } else if (!manifest.has(lowerId)) {
      existing.label = label;
    }
  }

  return [...byId.values()].map((spec) => ({
    id: spec.id,
    label: spec.label,
    icon: ensureProviderIcon(spec.id, pluginRoot, iconDirs),
  }));
}

export async function discoverFallback(
  scope: UsageScope,
  registeredIds: ReadonlySet<string> = new Set<string>(),
): Promise<UsageAccount[]> {
  const filePath = resolveBalancesFilePath();
  let entries: BalanceEntry[] | null;
  try {
    entries = await readBalancesFile(filePath);
  } catch {
    return [];
  }
  if (!entries) return [];

  const unknown = entries.filter(
    (item) => !registeredIds.has(item.id.toLowerCase()) && item.disabled !== true,
  );
  const matching =
    scope.kind === "session"
      ? unknown.filter((item) => matchesSessionModel(scope, item.id))
      : unknown;

  const sessionProvider = scope.kind === "session" ? scope.provider : "omp";
  return matching.map((entry) =>
    toUsageAccount(entry, filePath, formatFallbackAccountLabel(entry), sessionProvider),
  );
}

export async function fetchUsage(value: unknown): Promise<UsageReport> {
  const { filePath, providerId } = inputSchema.parse(value);
  const entries = await readBalancesFile(filePath);
  if (!entries) {
    throw new Error(`Couldn't find API Tracker balances at ${filePath}. Open API Tracker and wait for a sync.`);
  }

  const target = providerId.toLowerCase();
  const entry = entries.find((item) => item.id.toLowerCase() === target && item.disabled !== true);
  if (!entry) {
    throw new Error(`API Tracker provider "${providerId}" isn't active in balances.json.`);
  }

  if (entry.live !== true && entry.baseline === 0 && entry.remaining === 0) {
    return unavailable({ kind: "no_quota", detail: "Waiting for first API Tracker reading" });
  }

  const tone = balanceToneFromRemaining(entry.remaining);

  const observedAtDate = parseUpdatedTimestamp(entry.updated);
  const isStale =
    entry.live !== true ||
    (observedAtDate !== null && Date.now() - observedAtDate.getTime() > STALE_AFTER_MS);

  const burnRateValue =
    typeof entry.tokensPerDay === "number" && Number.isFinite(entry.tokensPerDay) && entry.tokensPerDay >= 0
      ? `${formatTokensPerDay(entry.tokensPerDay)} tokens/day`
      : "—";

  const runwayHours =
    typeof entry.runwayHours === "number" && Number.isFinite(entry.runwayHours) && entry.runwayHours >= 0
      ? entry.runwayHours
      : typeof entry.runwayDays === "number" && entry.runwayDays >= 0
        ? entry.runwayDays * 24
        : null;
  const runwayValue = formatRunway(entry) ?? "—";
  const runwayLow = runwayHours !== null && runwayHours <= 24;

  const details: UsageDetail[] = [
    {
      id: "burn_rate",
      label: "Burn rate",
      value: burnRateValue,
    },
    {
      id: "runway",
      label: "Runway",
      value: runwayValue,
      ...(runwayLow ? { tone: "warning" as const } : {}),
    },
  ];

  if (entry.expires) {
    details.push({
      id: "expires",
      label: "Expires",
      value: entry.expires,
    });
  }
  if (isStale) {
    details.push({
      id: "freshness",
      label: "Reading",
      value: "Stale (>15m)",
      tone: "warning",
    });
  }

  // Burn rate and runway stay as text details; burn rate doesn't need a
  // second bold balance row. Remaining credits are one balance with a
  // used/limit so Paseo shows "$remaining / $total" with a bar filled to the
  // remaining percentage inside the usage card, but no bar in the sidebar
  // preview (which only renders meters for windows).
  const remainingUsd = roundUsd(entry.remaining);
  const cycleTotal =
    typeof entry.cycleBaseline === "number" && entry.cycleBaseline > 0 ? entry.cycleBaseline : entry.baseline;
  const cycleTotalUsd = roundUsd(cycleTotal);
  const rawUsedPct = cycleTotal > 0 ? usedPctOf(Math.max(0, cycleTotal - entry.remaining), cycleTotal) : null;
  const credits: UsageBalance = {
    id: "credits",
    label: "Remaining",
    shortLabel: "",
    remaining: remainingUsd,
    ...(cycleTotalUsd > 0 ? { used: remainingUsd, limit: cycleTotalUsd } : {}),
    unit: "usd",
    tone: runwayLow ? "warning" : rawUsedPct === null ? tone : toneFromUsedPct(rawUsedPct),
  };
  const balances: UsageBalance[] = [credits];

  return {
    status: "available",
    ...(observedAtDate ? { observedAt: observedAtDate.toISOString() } : {}),
    windows: [],
    balances,
    details,
  };
}
