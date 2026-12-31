import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  windowFromUsedPct,
  type UsageAccount,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

export const ROUTERPLUS_CACHE_TTL_MS = 60_000;
export const ROUTERPLUS_STALE_AFTER_MS = 90 * 60_000;
const ROUTERPLUS_PASS_RELATIVE_PATH = path.join(
  ".paseo",
  "plugin-data",
  "api-tracker-usage",
  "routerplus-pass.json",
);

export const routerPlusInputSchema = z.strictObject({});

function isValidDateString(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

const DateStringSchema = z
  .string()
  .min(1)
  .refine(isValidDateString, { message: "Expected an ISO date string" });

const RouterPlusPassFileSchema = z.object({
  checkedAt: DateStringSchema,
  monthUsed: z.number().finite().min(0),
  monthTotal: z.number().finite().positive(),
  monthResetsAt: DateStringSchema,
  openTotal: z.number().finite().min(0).nullish(),
  openEndsAt: DateStringSchema.nullish(),
});

function parseDate(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function resolveRouterPlusPassFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.ROUTERPLUS_PASS_PATH?.trim();
  if (custom) return path.resolve(custom);
  const home = env.HOME?.trim() || os.homedir();
  return path.join(home, ROUTERPLUS_PASS_RELATIVE_PATH);
}

function normalizeNowMs(now: number | string | Date | undefined): number {
  if (now === undefined) return Date.now();
  const value = now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(now);
  return Number.isFinite(value) ? value : Date.now();
}

export function formatRouterPlusCheckedTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function noReadingReport(): UsageReport {
  return unavailable({ kind: "no_quota", detail: "No reading yet" });
}

function matchesRouterPlusSession(scope: Extract<UsageScope, { kind: "session" }>): boolean {
  const model = scope.model?.trim().toLowerCase();
  return Boolean(model && model.startsWith("routerplus/"));
}

export async function discoverRouterPlus(
  scope: UsageScope,
  _env: NodeJS.ProcessEnv = process.env,
): Promise<UsageAccount[]> {
  if (scope.kind === "session" && !matchesRouterPlusSession(scope)) {
    return [];
  }
  return [
    {
      key: "routerplus",
      harness: "RouterPlus",
      input: {},
    },
  ];
}

export async function fetchRouterPlusUsage(
  value: unknown,
  deps: {
    filePath?: string;
    env?: NodeJS.ProcessEnv;
    now?: number | string | Date;
  } = {},
): Promise<UsageReport> {
  routerPlusInputSchema.parse(value ?? {});

  const filePath = deps.filePath ?? resolveRouterPlusPassFilePath(deps.env ?? process.env);
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return noReadingReport();
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return noReadingReport();
  }

  const parsed = RouterPlusPassFileSchema.safeParse(json);
  if (!parsed.success) {
    return noReadingReport();
  }

  const data = parsed.data;
  const checkedAt = parseDate(data.checkedAt);
  const monthResetsAt = parseDate(data.monthResetsAt);
  if (!checkedAt || !monthResetsAt) {
    return noReadingReport();
  }

  const nowMs = normalizeNowMs(deps.now);
  const windows: UsageWindow[] = [];

  if (monthResetsAt.getTime() > nowMs) {
    const usedPct = usedPctOf(data.monthUsed, data.monthTotal);
    if (usedPct !== null) {
      windows.push(
        windowFromUsedPct({
          id: "month",
          label: "Month",
          shortLabel: "mo",
          utilizationPct: usedPct,
          resetsAt: data.monthResetsAt,
          tone: toneFromUsedPct(usedPct),
        }),
      );
    }
  }

  const openTotal = data.openTotal ?? null;
  const openEndsAt = data.openEndsAt ? parseDate(data.openEndsAt) : null;
  if (openTotal !== null && openTotal > 0 && openEndsAt && openEndsAt.getTime() > nowMs) {
    const rawPct = usedPctOf(data.monthUsed, openTotal);
    const usedPct = rawPct === null ? 0 : Math.min(100, Math.max(0, rawPct));
    windows.push(
      windowFromUsedPct({
        id: "first_day",
        label: "First day",
        shortLabel: "1d",
        utilizationPct: usedPct,
        resetsAt: data.openEndsAt,
        tone: toneFromUsedPct(usedPct),
      }),
    );
  }

  const details: UsageDetail[] = [];
  if (nowMs - checkedAt.getTime() > ROUTERPLUS_STALE_AFTER_MS) {
    details.push({
      id: "checked",
      label: "Checked",
      value: formatRouterPlusCheckedTime(checkedAt),
    });
  }

  return {
    status: "available",
    windows,
    details,
  };
}
