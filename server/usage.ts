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
  type UsageWindow,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { ensureProviderIcon, scanResourceProviderIds } from "./icons";

/** Swift Date JSON encodes seconds since 2001-01-01T00:00:00Z. */
const APPLE_CFA_EPOCH_OFFSET_SECONDS = 978_307_200;
const STALE_AFTER_MS = 15 * 60_000;
const SAFE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface HarnessSyncProviderSpec {
  id: string;
  label: string;
  icon: string;
}

export const HARNESS_SYNC_PROVIDERS: readonly HarnessSyncProviderSpec[] = [
  { id: "heimdallm", label: "Heimdallm", icon: "icons/heimdallm.svg" },
  { id: "refuseless", label: "Refuseless", icon: "icons/refuseless.svg" },
  { id: "vertex", label: "Vertex AI", icon: "icons/vertex.svg" },
  { id: "fireworks", label: "Fireworks", icon: "icons/fireworks.svg" },
  { id: "crowbot", label: "Crowbot", icon: "icons/crowbot.svg" },
  { id: "aistudio", label: "Google AI Studio", icon: "icons/aistudio.svg" },
  { id: "cerebras", label: "Cerebras", icon: "icons/cerebras.svg" },
  { id: "lutheos", label: "Lutheos", icon: "icons/lutheos.svg" },
  { id: "yeta", label: "Yeta", icon: "icons/yeta.svg" },
  { id: "unaligned", label: "Unaligned", icon: "icons/unaligned.svg" },
  { id: "venice", label: "Venice", icon: "icons/venice.svg" },
];

const KNOWN_PROVIDER_IDS = new Set(HARNESS_SYNC_PROVIDERS.map((p) => p.id));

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
  const custom = env.HARNESS_SYNC_BALANCES_PATH?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), "Library", "Application Support", "HarnessSync", "balances.json");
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
    harness: "Harness Sync",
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

function defaultLabelForId(id: string): string {
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Combines built-in Harness Sync provider metadata with any newly added providers found in
 * `balances.json` or Harness Sync's app Resources, ensuring each has a valid local SVG icon.
 */
export function resolveProviderSpecs(): HarnessSyncProviderSpec[] {
  const byId = new Map<string, { id: string; label: string }>();

  for (const spec of HARNESS_SYNC_PROVIDERS) {
    byId.set(spec.id.toLowerCase(), { id: spec.id.toLowerCase(), label: spec.label });
  }

  for (const entry of readBalancesFileSync()) {
    const lowerId = entry.id.trim().toLowerCase();
    if (!SAFE_PROVIDER_ID.test(lowerId)) continue;
    const existing = byId.get(lowerId);
    const label = entry.name.trim() || defaultLabelForId(lowerId);
    if (!existing) {
      byId.set(lowerId, { id: lowerId, label });
    } else if (!KNOWN_PROVIDER_IDS.has(lowerId)) {
      existing.label = label;
    }
  }

  for (const resourceId of scanResourceProviderIds()) {
    const lowerId = resourceId.toLowerCase();
    if (!SAFE_PROVIDER_ID.test(lowerId) || byId.has(lowerId)) continue;
    byId.set(lowerId, { id: lowerId, label: defaultLabelForId(lowerId) });
  }

  return [...byId.values()].map((spec) => ({
    id: spec.id,
    label: spec.label,
    icon: ensureProviderIcon(spec.id),
  }));
}

export async function discoverFallback(
  scope: UsageScope,
  registeredIds: ReadonlySet<string> = KNOWN_PROVIDER_IDS,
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
    throw new Error(`Couldn't find Harness Sync balances at ${filePath}. Open Harness Sync and wait for a sync.`);
  }

  const target = providerId.toLowerCase();
  const entry = entries.find((item) => item.id.toLowerCase() === target && item.disabled !== true);
  if (!entry) {
    throw new Error(`Harness Sync provider "${providerId}" isn't active in balances.json.`);
  }

  if (entry.live !== true && entry.baseline === 0 && entry.remaining === 0) {
    return unavailable({ kind: "no_quota", detail: "Waiting for first Harness Sync reading" });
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

  // Paseo renders `details` only as text inside the Usage Details card; they never appear on
  // cards' summaries or the sidebar. Report burn rate and runway as a balance and a window too,
  // so they show alongside the credit balance and can be pinned.
  const balances: UsageBalance[] = [
    {
      id: "credits",
      label: "Remaining",
      shortLabel: "",
      remaining: entry.remaining,
      unit: "usd",
      tone,
    },
  ];
  if (typeof entry.tokensPerDay === "number" && Number.isFinite(entry.tokensPerDay) && entry.tokensPerDay >= 0) {
    balances.push({
      id: "burn_rate",
      label: "Burn rate (tokens/day)",
      shortLabel: "/day",
      remaining: Math.round(entry.tokensPerDay),
      unit: "tokens",
    });
  }

  const windows: UsageWindow[] = [];
  if (runwayHours !== null) {
    const cycleTotal =
      typeof entry.cycleBaseline === "number" && entry.cycleBaseline > 0 ? entry.cycleBaseline : entry.baseline;
    const rawUsedPct = cycleTotal > 0 ? usedPctOf(Math.max(0, cycleTotal - entry.remaining), cycleTotal) : null;
    const usedPct = rawUsedPct === null ? null : Math.min(100, rawUsedPct);
    const from = observedAtDate?.getTime() ?? Date.now();
    windows.push({
      id: "runway",
      label: `Runway · ${runwayValue}`,
      shortLabel: "run",
      summary: true,
      usedPct,
      remainingPct: usedPct === null ? null : Math.max(0, 100 - usedPct),
      runsOutAt: new Date(from + runwayHours * 3_600_000).toISOString(),
      tone: runwayLow ? "warning" : toneFromUsedPct(usedPct),
    });
  }

  return {
    status: "available",
    ...(observedAtDate ? { observedAt: observedAtDate.toISOString() } : {}),
    windows,
    balances,
    details,
  };
}
