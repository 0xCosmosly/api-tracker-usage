import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startSidebarSync } from "../client/sidebar-sync";
import { applySnapshot, readSnapshot, stable } from "../client/web";
import {
  ensureProviderIcon,
  readProviderIconManifest,
  resolveConfiguredPluginRootDir,
  scanIconProviderIds,
} from "../server/icons";
import {
  ROUTERPLUS_STALE_AFTER_MS,
  discoverRouterPlus,
  fetchRouterPlusUsage,
  formatRouterPlusCheckedTime,
  resolveRouterPlusPassFilePath,
} from "../server/routerplus";
import {
  configureSidebarSync,
  getSidebarState,
  isConflictCopyName,
  putSidebarState,
  syncSidebarMirror,
} from "../server/sidebar-sync";
import {
  discoverFallback,
  discoverProvider,
  fetchUsage,
  resolveProviderIds,
  resolveProviderSpecs,
} from "../server/usage";
import { getSidebarStateRpc, putSidebarStateRpc } from "../shared/sidebar-sync";

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

const TINY_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0h4v4H0z"/></svg>';

test("usage discovery and fetchUsage read balances, burn rate, runway, and clear errors", async () => {
  const dir = makeTempDir("hsu-usage-");
  const balancesPath = path.join(dir, "balances.json");
  const prevBalances = process.env.API_TRACKER_BALANCES_PATH;
  const prevIcons = process.env.API_TRACKER_ICONS_DIR;

  try {
    process.env.API_TRACKER_BALANCES_PATH = balancesPath;
    process.env.API_TRACKER_ICONS_DIR = path.join(dir, "icons");

    const nowSec = Math.floor(Date.now() / 1000);
    writeFileSync(
      balancesPath,
      JSON.stringify([
        {
          id: "refuseless",
          name: "Refuseless",
          baseline: 100,
          remaining: 62.5,
          updated: nowSec,
          live: true,
          tokensPerDay: 2_500_000,
          runwayDays: 5,
          runwayHours: 120,
        },
        {
          id: "custompro",
          name: "Custom Pro",
          baseline: 0,
          remaining: 0,
          live: false,
        },
        {
          id: "disabledone",
          name: "Disabled",
          baseline: 50,
          remaining: 50,
          disabled: true,
        },
      ]),
    );

    const accounts = await discoverProvider({ kind: "global" }, "refuseless");
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0]?.key, "refuseless");
    // Accounts must not carry a Paseo provider hint: API Tracker balances are
    // host-level, and a hint such as "omp" makes Paseo default-hide the card
    // when that harness is disabled.
    assert.equal(accounts[0]?.provider, undefined);

    const sessionMiss = await discoverProvider({ kind: "session", provider: "omp", env: {}, model: "heimdallm/x" }, "refuseless");
    assert.equal(sessionMiss.length, 0);

    const sessionHit = await discoverProvider({ kind: "session", provider: "omp", env: {}, model: "refuseless/deepseek" }, "refuseless");
    assert.equal(sessionHit.length, 1);
    assert.equal(sessionHit[0]?.provider, undefined);

    const fallback = await discoverFallback({ kind: "global" }, new Set(["refuseless"]));
    assert.deepEqual(
      fallback.map((a) => a.key),
      ["custompro"],
    );
    assert.equal(fallback[0]?.provider, undefined);

    const report = await fetchUsage({ filePath: balancesPath, providerId: "refuseless" });
    assert.equal(report.status, "available");
    assert.equal(report.windows.length, 0);
    assert.equal(report.balances?.length, 1);
    assert.equal(report.balances?.[0]?.id, "credits");
    assert.equal(report.balances?.[0]?.remaining, 62.5);
    assert.equal(report.balances?.[0]?.used, undefined);
    assert.equal(report.balances?.[0]?.limit, undefined);
    assert.equal(report.balances?.find((b) => b.id === "burn_rate"), undefined);
    assert.equal(report.balances?.find((b) => b.id === "remaining_pct"), undefined);
    assert.equal(report.details?.find((d) => d.id === "burn_rate")?.value, "2.5M tokens/day");
    assert.equal(report.details?.find((d) => d.id === "runway")?.value, "5 days");

    const waiting = await fetchUsage({ filePath: balancesPath, providerId: "custompro" });
    assert.equal(waiting.status, "unavailable");

    await assert.rejects(
      () => fetchUsage({ filePath: balancesPath, providerId: "disabledone" }),
      /isn't active in balances\.json/,
    );

    // Cents are rounded to two decimals, even below one dollar.
    writeFileSync(
      balancesPath,
      JSON.stringify([
        {
          id: "refuseless",
          name: "Refuseless",
          baseline: 5.08,
          remaining: 0.327508,
          updated: nowSec,
          live: true,
        },
      ]),
    );
    const cents = await fetchUsage({ filePath: balancesPath, providerId: "refuseless" });
    assert.equal(cents.status, "available");
    assert.equal(cents.balances?.[0]?.remaining, 0.33);
    assert.equal(cents.balances?.[0]?.used, undefined);
    assert.equal(cents.balances?.[0]?.limit, undefined);

    // Case-insensitive providerId lookup, runwayHours >= 24 without runwayDays, and negative remaining clamp
    writeFileSync(
      balancesPath,
      JSON.stringify([
        {
          id: "Refuseless",
          name: "Refuseless",
          baseline: 100,
          remaining: -10,
          updated: nowSec,
          live: true,
          runwayHours: 36,
          runwayDays: -1,
        },
      ]),
    );
    const overdrawn = await fetchUsage({ filePath: balancesPath, providerId: "refuseless" });
    assert.equal(overdrawn.status, "available");
    assert.equal(overdrawn.windows.length, 0);
    assert.equal(overdrawn.balances?.length, 1);
    assert.equal(overdrawn.balances?.[0]?.remaining, -10);
    assert.equal(overdrawn.balances?.[0]?.used, undefined);
    assert.equal(overdrawn.balances?.[0]?.limit, undefined);
    assert.equal(overdrawn.details?.find((d) => d.id === "runway")?.value, "2 days");
    assert.equal(overdrawn.details?.find((d) => d.id === "runway")?.tone, undefined);

    rmSync(balancesPath);
    await assert.rejects(
      () => fetchUsage({ filePath: balancesPath, providerId: "refuseless" }),
      /Couldn't find API Tracker balances/,
    );
  } finally {
    if (prevBalances === undefined) delete process.env.API_TRACKER_BALANCES_PATH;
    else process.env.API_TRACKER_BALANCES_PATH = prevBalances;
    if (prevIcons === undefined) delete process.env.API_TRACKER_ICONS_DIR;
    else process.env.API_TRACKER_ICONS_DIR = prevIcons;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("icons consume API Tracker's exported SVG manifest and copy icons into the plugin", () => {
  const dir = makeTempDir("hsu-icons-");
  const pluginRoot = makeTempDir("hsu-plugin-root-");
  try {
    writeFileSync(path.join(dir, "acme.svg"), TINY_SVG);
    writeFileSync(path.join(dir, "ignored.png"), "not an icon");
    writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify([
        { id: "acme", name: "Acme Pro", icon: "acme.svg" },
        { id: "../bad", name: "Bad", icon: "bad.svg" },
      ]),
    );
    assert.deepEqual(readProviderIconManifest([dir]), [{ id: "acme", label: "Acme Pro" }]);
    assert.deepEqual(scanIconProviderIds([dir]), ["acme"]);

    const icon = ensureProviderIcon("acme", pluginRoot, [dir]);
    assert.equal(icon, "icons/acme.svg");
    assert.equal(readFileSync(path.join(pluginRoot, "icons", "acme.svg"), "utf8"), TINY_SVG);
    assert.equal(ensureProviderIcon("missing", pluginRoot, [dir]), "icon.svg");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(pluginRoot, { recursive: true, force: true });
  }
});

test("bundled plugin resolves local directory root from Paseo config", () => {
  const home = makeTempDir("hsu-plugin-home-");
  const pluginRoot = makeTempDir("hsu-local-plugin-");
  try {
    writeFileSync(
      path.join(pluginRoot, "paseo-plugin.json"),
      JSON.stringify({ id: "api-tracker-usage", requirements: { paseo: ">=0.21.3" } }),
    );
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ plugins: { "api-tracker-usage": { path: pluginRoot, enabled: true } } }),
    );
    assert.equal(resolveConfiguredPluginRootDir(home), realpathSync.native(pluginRoot));
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(pluginRoot, { recursive: true, force: true });
  }
});

test("server sidebar-sync persists and rejects older writes", async () => {
  const home = makeTempDir("hsu-paseo-home-");
  const prevHome = process.env.PASEO_HOME;
  try {
    process.env.PASEO_HOME = home;
    configureSidebarSync({ enabled: false, syncFolder: "" });
    const empty = await getSidebarState();
    assert.equal(empty.state, null);

    const newer = await putSidebarState({
      updatedAt: 2000,
      data: { "sidebar-view": { state: { groupMode: "project" } } },
    });
    assert.equal(newer.stored, true);

    const stale = await putSidebarState({
      updatedAt: 1500,
      data: { "sidebar-view": { state: { groupMode: "flat" } } },
    });
    assert.equal(stale.stored, false);
    assert.equal(stale.state?.updatedAt, 2000);

    const saved = JSON.parse(readFileSync(path.join(home, "sidebar-sync.json"), "utf8")) as { updatedAt: number };
    assert.equal(saved.updatedAt, 2000);

    // Concurrent writes do not collide on temp files and newest updatedAt wins
    const results = await Promise.all([
      putSidebarState({ updatedAt: 2100, data: { a: 1 } }),
      putSidebarState({ updatedAt: 2200, data: { a: 2 } }),
      putSidebarState({ updatedAt: 2150, data: { a: 3 } }),
    ]);
    assert.equal(results[0].stored, true);
    assert.equal(results[1].stored, true);
    assert.equal(results[2].stored, false);
    const latest = await getSidebarState();
    assert.equal(latest.state?.updatedAt, 2200);
  } finally {
    configureSidebarSync({ enabled: true, syncFolder: "" });
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test("client sidebar-sync never self-reloads after local edit or focus loss", async () => {
  const g = globalThis as Record<string, unknown>;
  const origLocalStorage = g.localStorage;
  const origLocation = g.location;
  const origDocument = g.document;
  const origPerformance = g.performance;
  const origAddEventListener = g.addEventListener;

  const store = new Map<string, string>();
  let reloadCount = 0;
  let remoteState: { updatedAt: number; data: Record<string, unknown> } | null = null;
  const loadedAt = Date.now() - 1_000;

  store.set("sidebar-view", JSON.stringify({ state: { groupMode: "project" } }));

  const doc = { hidden: false, hasFocus: () => false };
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  g.location = { reload: () => { reloadCount++; } };
  g.document = doc;
  g.performance = { timeOrigin: loadedAt };
  g.addEventListener = () => {};

  const fakeClient = {
    rpc: async (contract: { name: string }, input: unknown) => {
      if (contract.name === getSidebarStateRpc.name) {
        return { state: remoteState };
      }
      if (contract.name === putSidebarStateRpc.name) {
        const s = input as { updatedAt: number; data: Record<string, unknown> };
        remoteState = s;
        return { stored: true, state: s };
      }
      throw new Error(`Unexpected RPC ${contract.name}`);
    },
  } as unknown as PluginClientContext;

  const stop = startSidebarSync(fakeClient);
  try {
    // Allow initial tick (saves local state) + re-run tick with hidden=true to prove local write never self-reloads
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(remoteState !== null, "initial local snapshot should be saved");
    assert.equal(reloadCount, 0, "saving local state must not trigger reload");

    doc.hidden = true;
    stop();
    const stopCheckLocal = startSidebarSync(fakeClient);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(reloadCount, 0, "next tick after local save must not self-reload even when hidden");
    stopCheckLocal();
    doc.hidden = false;

    // Simulate a genuine remote update from another Mac while visible but unfocused
    remoteState = {
      updatedAt: Date.now() + 5_000,
      data: { "sidebar-view": { state: { groupMode: "flat" } } },
    };

    // Wait past an interval tick; focus loss alone must NOT reload while visible
    const stop2 = startSidebarSync(fakeClient);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(reloadCount, 0, "unfocused visible window must not reload immediately");
    assert.equal(stable(JSON.parse(store.get("sidebar-view")!)), stable({ state: { groupMode: "flat" } }));

    // Simulate a second host mounting in the same window while first is active: second is a no-op
    let secondRpcCalled = false;
    const secondClient = {
      rpc: async () => {
        secondRpcCalled = true;
        return { state: null };
      },
    } as unknown as PluginClientContext;
    const stopSecond = startSidebarSync(secondClient);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(secondRpcCalled, false, "second host must not run duplicate sync on same window");
    stopSecond();

    // Even when hidden, sidebar-sync must apply silently and never reload the live window.
    doc.hidden = true;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(reloadCount, 0, "hidden window must never be force-reloaded after remote sync");
    stop2();
  } finally {
    stop();
    if (origLocalStorage === undefined) delete g.localStorage; else g.localStorage = origLocalStorage;
    if (origLocation === undefined) delete g.location; else g.location = origLocation;
    if (origDocument === undefined) delete g.document; else g.document = origDocument;
    if (origPerformance === undefined) delete g.performance; else g.performance = origPerformance;
    if (origAddEventListener === undefined) delete g.addEventListener; else g.addEventListener = origAddEventListener;
  }
});

test("client sidebar snapshots keep per-computer filters local", () => {
  const g = globalThis as Record<string, unknown>;
  const origLocalStorage = g.localStorage;
  const store = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  try {
    store.set(
      "sidebar-view",
      JSON.stringify({
        state: {
          workspaceSort: "manual",
          groupMode: "project",
          hostFilters: ["srv_main"],
          projectFilters: ["host:srv_main:/Users/example/App"],
          labelFilter: { labels: ["urgent"] },
        },
        version: 8,
      }),
    );

    const uploaded = readSnapshot() as Record<string, unknown>;
    const uploadedView = uploaded["sidebar-view"] as { state: Record<string, unknown> };
    assert.deepEqual(uploadedView.state, { workspaceSort: "manual", groupMode: "project" });

    // A remote layout change must not copy the remote filters or erase local ones.
    applySnapshot({
      "sidebar-view": {
        state: {
          workspaceSort: "lastPrompt",
          groupMode: "status",
          hostFilters: ["srv_server"],
          projectFilters: [],
          labelFilter: { labels: [] },
        },
        version: 8,
      },
    });
    const merged = JSON.parse(store.get("sidebar-view")!) as { state: Record<string, unknown> };
    assert.equal(merged.state.groupMode, "status");
    assert.equal(merged.state.workspaceSort, "lastPrompt");
    assert.deepEqual(merged.state.hostFilters, ["srv_main"]);
    assert.deepEqual(merged.state.projectFilters, ["host:srv_main:/Users/example/App"]);
    assert.deepEqual(merged.state.labelFilter, { labels: ["urgent"] });
  } finally {
    if (origLocalStorage === undefined) delete g.localStorage; else g.localStorage = origLocalStorage;
  }
});

test("resolveProviderSpecs uses the exported icon manifest without balances.json", () => {
  const dir = makeTempDir("hsu-specs-");
  const prevBalances = process.env.API_TRACKER_BALANCES_PATH;
  const prevIcons = process.env.API_TRACKER_ICONS_DIR;
  try {
    const iconsDir = path.join(dir, "icons");
    mkdirSync(iconsDir, { recursive: true });
    writeFileSync(path.join(iconsDir, "acme.svg"), TINY_SVG);
    writeFileSync(path.join(iconsDir, "beta.svg"), TINY_SVG);
    writeFileSync(
      path.join(iconsDir, "manifest.json"),
      JSON.stringify([
        { id: "acme", name: "Acme Pro", icon: "acme.svg" },
        { id: "beta", name: "Beta AI", icon: "beta.svg" },
      ]),
    );
    process.env.API_TRACKER_BALANCES_PATH = path.join(dir, "missing.json");
    process.env.API_TRACKER_ICONS_DIR = iconsDir;
    const specs = resolveProviderSpecs();
    assert.deepEqual(
      specs.slice(0, 2).map((spec) => [spec.id, spec.label, spec.icon]),
      [
        ["acme", "Acme Pro", "icons/acme.svg"],
        ["beta", "Beta AI", "icons/beta.svg"],
      ],
    );
  } finally {
    if (prevBalances === undefined) delete process.env.API_TRACKER_BALANCES_PATH;
    else process.env.API_TRACKER_BALANCES_PATH = prevBalances;
    if (prevIcons === undefined) delete process.env.API_TRACKER_ICONS_DIR;
    else process.env.API_TRACKER_ICONS_DIR = prevIcons;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveProviderSpecs mirrors API Tracker by excluding disabled providers", () => {
  const dir = makeTempDir("hsu-disabled-");
  const prevBalances = process.env.API_TRACKER_BALANCES_PATH;
  const prevIcons = process.env.API_TRACKER_ICONS_DIR;
  try {
    const iconsDir = path.join(dir, "icons");
    const balancesPath = path.join(dir, "balances.json");
    mkdirSync(iconsDir, { recursive: true });
    for (const id of ["acme", "beta", "gamma"]) {
      writeFileSync(path.join(iconsDir, `${id}.svg`), TINY_SVG);
    }
    writeFileSync(
      path.join(iconsDir, "manifest.json"),
      JSON.stringify([
        { id: "acme", name: "Acme Pro", icon: "acme.svg" },
        { id: "beta", name: "Beta AI", icon: "beta.svg" },
        { id: "gamma", name: "Gamma AI", icon: "gamma.svg" },
      ]),
    );
    process.env.API_TRACKER_BALANCES_PATH = balancesPath;
    process.env.API_TRACKER_ICONS_DIR = iconsDir;

    writeFileSync(
      balancesPath,
      JSON.stringify([
        { id: "acme", name: "Acme Pro", baseline: 10, remaining: 5, disabled: false },
        { id: "beta", name: "Beta AI", baseline: 0, remaining: 0, disabled: true },
        { id: "gamma", name: "Gamma AI", baseline: 0, remaining: 0 },
      ]),
    );
    assert.deepEqual(resolveProviderIds(), ["acme", "gamma"]);
    assert.deepEqual(
      resolveProviderSpecs().map((spec) => [spec.id, spec.label, spec.icon]),
      [
        ["acme", "Acme Pro", "icons/acme.svg"],
        ["gamma", "Gamma AI", "icons/gamma.svg"],
      ],
    );

    // Disabling every provider mirrors an empty API Tracker list, not the
    // icon-manifest fallback.
    writeFileSync(
      balancesPath,
      JSON.stringify([{ id: "beta", name: "Beta AI", baseline: 0, remaining: 0, disabled: true }]),
    );
    assert.deepEqual(resolveProviderIds(), []);
    assert.deepEqual(resolveProviderSpecs(), []);
  } finally {
    if (prevBalances === undefined) delete process.env.API_TRACKER_BALANCES_PATH;
    else process.env.API_TRACKER_BALANCES_PATH = prevBalances;
    if (prevIcons === undefined) delete process.env.API_TRACKER_ICONS_DIR;
    else process.env.API_TRACKER_ICONS_DIR = prevIcons;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("routerplus renders Pass windows from the local numbers-only file", async () => {
  const dir = makeTempDir("hsu-rp-pass-");
  const passPath = path.join(dir, "routerplus-pass.json");
  const fixturePath = path.resolve(process.cwd(), "test", "fixtures", "routerplus-pass.json");
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  const freshNow = Date.parse("2026-12-29T08:30:00-08:00");
  try {
    // Discovery does not need an API key or an existing reading; a missing file still renders
    // the "No reading yet" status on the card.
    assert.deepEqual(await discoverRouterPlus({ kind: "global" }), [
      { key: "routerplus", harness: "RouterPlus", input: {} },
    ]);
    const sessionMiss = await discoverRouterPlus({
      kind: "session",
      provider: "goose",
      env: {},
      model: "heimdallm/qwen",
    });
    assert.deepEqual(sessionMiss, []);
    const sessionHit = await discoverRouterPlus({
      kind: "session",
      provider: "goose",
      env: {},
      model: "routerplus/deepseek/deepseek-v4.1-flash-1214",
    });
    assert.equal(sessionHit.length, 1);
    assert.equal(
      resolveRouterPlusPassFilePath({ HOME: "/Users/example" }),
      "/Users/example/.paseo/plugin-data/api-tracker-usage/routerplus-pass.json",
    );
    assert.equal(resolveRouterPlusPassFilePath({ ROUTERPLUS_PASS_PATH: passPath }), passPath);

    const missing = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(missing.status, "unavailable");
    if (missing.status === "unavailable") {
      assert.equal(missing.problem.kind, "no_quota");
      assert.equal(missing.problem.detail, "No reading yet");
    }

    writeFileSync(passPath, JSON.stringify(fixture));
    const report = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(report.status, "available");
    if (report.status !== "available") return;
    assert.equal("planLabel" in report, false);
    assert.equal("balances" in report, false);
    assert.deepEqual(report.details, []);
    assert.equal(report.windows.length, 2);
    const [month, firstDay] = report.windows;
    assert.equal(month?.id, "month");
    assert.equal(month?.label, "Month");
    assert.ok(month && month.usedPct !== null && month.usedPct !== undefined);
    assert.ok(Math.abs(month.usedPct - (12.5 / 200) * 100) < 1e-9);
    assert.ok(Math.abs((month.remainingPct ?? 0) - (100 - (12.5 / 200) * 100)) < 1e-9);
    assert.equal(month.resetsAt, "2027-01-29T00:00:00-08:00");
    assert.equal(month.tone, "ok");
    assert.equal(firstDay?.id, "first_day");
    assert.equal(firstDay?.label, "First day");
    assert.ok(firstDay && firstDay.usedPct !== null && firstDay.usedPct !== undefined);
    assert.ok(Math.abs(firstDay.usedPct - (12.5 / 50) * 100) < 1e-9);
    assert.equal(firstDay.resetsAt, "2026-12-29T16:00:00-08:00");
    assert.equal(firstDay.tone, "ok");

    // First day caps at 100%; Month is not capped by the First day cap.
    writeFileSync(passPath, JSON.stringify({ ...fixture, monthUsed: 80 }));
    const capped = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(capped.status, "available");
    if (capped.status !== "available") return;
    const cappedMonth = capped.windows.find((w) => w.label === "Month");
    const cappedFirstDay = capped.windows.find((w) => w.label === "First day");
    assert.ok(cappedMonth && cappedMonth.usedPct !== null && cappedMonth.usedPct !== undefined);
    assert.ok(Math.abs(cappedMonth.usedPct - (80 / 200) * 100) < 1e-9);
    assert.equal(cappedFirstDay?.usedPct, 100);
    assert.equal(cappedFirstDay?.remainingPct, 0);
    assert.equal(cappedFirstDay?.tone, "danger");

    // First day is omitted when openTotal is absent or openEndsAt has passed.
    writeFileSync(passPath, JSON.stringify({ ...fixture, openTotal: undefined, openEndsAt: undefined }));
    const noOpen = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(noOpen.status, "available");
    if (noOpen.status !== "available") return;
    assert.deepEqual(noOpen.windows.map((w) => w.label), ["Month"]);

    writeFileSync(passPath, JSON.stringify({ ...fixture, openEndsAt: "2026-12-29T08:00:00-08:00" }));
    const closedOpen = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(closedOpen.status, "available");
    if (closedOpen.status !== "available") return;
    assert.deepEqual(closedOpen.windows.map((w) => w.label), ["Month"]);

    // Stale checkedAt adds one local-time detail; exactly 90 minutes is not stale.
    const staleNow = Date.parse(fixture.checkedAt) + ROUTERPLUS_STALE_AFTER_MS + 60_000;
    const stale = await fetchRouterPlusUsage({}, { filePath: passPath, now: staleNow });
    assert.equal(stale.status, "available");
    if (stale.status !== "available") return;
    assert.deepEqual(stale.details, [
      {
        id: "checked",
        label: "Checked",
        value: formatRouterPlusCheckedTime(new Date(fixture.checkedAt)),
      },
    ]);
    const boundary = await fetchRouterPlusUsage(
      {},
      { filePath: passPath, now: Date.parse(fixture.checkedAt) + ROUTERPLUS_STALE_AFTER_MS },
    );
    assert.equal(boundary.status, "available");
    if (boundary.status !== "available") return;
    assert.deepEqual(boundary.details, []);

    // A passed month reset drops the stale Month window; a future First day can still show.
    writeFileSync(passPath, JSON.stringify({ ...fixture, monthResetsAt: "2026-12-29T08:00:00-08:00" }));
    const monthExpired = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(monthExpired.status, "available");
    if (monthExpired.status !== "available") return;
    assert.deepEqual(monthExpired.windows.map((w) => w.label), ["First day"]);

    writeFileSync(
      passPath,
      JSON.stringify({
        ...fixture,
        monthResetsAt: "2026-12-29T08:00:00-08:00",
        openEndsAt: "2026-12-29T08:00:00-08:00",
      }),
    );
    const allExpired = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
    assert.equal(allExpired.status, "available");
    if (allExpired.status !== "available") return;
    assert.deepEqual(allExpired.windows, []);

    // Missing/invalid file -> No reading yet, never invented numbers.
    for (const bad of [
      "{",
      JSON.stringify({ ...fixture, monthTotal: 0 }),
      JSON.stringify({ ...fixture, checkedAt: "not-a-date" }),
      JSON.stringify({ ...fixture, monthUsed: -1 }),
      JSON.stringify({ ...fixture, monthUsed: "12.5" }),
    ]) {
      writeFileSync(passPath, bad);
      const invalid = await fetchRouterPlusUsage({}, { filePath: passPath, now: freshNow });
      assert.equal(invalid.status, "unavailable");
      if (invalid.status === "unavailable") {
        assert.equal(invalid.problem.kind, "no_quota");
        assert.equal(invalid.problem.detail, "No reading yet");
      }
    }

    // Grey icon remains currentColor.
    const icon = readFileSync(path.resolve(process.cwd(), "icons", "routerplus.svg"), "utf8");
    assert.match(icon, /fill="currentColor"/);
    assert.equal(icon.includes("#315CDA"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sidebar-sync mirrors two Macs via sync folder without Harness Sync and avoids ping-pong", async () => {
  const root = makeTempDir("hsu-two-macs-");
  const macAHome = path.join(root, "macA-paseo");
  const macBHome = path.join(root, "macB-paseo");
  const syncFolder = path.join(root, "shared-sync");
  const prevHome = process.env.PASEO_HOME;

  try {
    mkdirSync(macAHome, { recursive: true });
    mkdirSync(macBHome, { recursive: true });
    mkdirSync(syncFolder, { recursive: true });
    configureSidebarSync({ enabled: true, syncFolder });

    // Mac A writes sidebar state + Magic To-Do key + unknown top-level key
    process.env.PASEO_HOME = macAHome;
    writeFileSync(
      path.join(macAHome, "sidebar-sync.json"),
      JSON.stringify({
        updatedAt: 1000,
        customTopLevel: "keep-me",
        data: {
          "sidebar-view": { state: { groupMode: "project" } },
          "chat-todos": { version: 2, todos: [{ id: "t1", title: "Buy milk" }] },
        },
      }),
    );

    // Mirror Mac A -> shared folder
    const aStatus = await syncSidebarMirror();
    assert.equal(aStatus.status, "synced");
    const remotePath = path.join(syncFolder, "sidebar-sync.json");
    const remoteAfterA = JSON.parse(readFileSync(remotePath, "utf8")) as Record<string, unknown>;
    assert.equal(remoteAfterA.updatedAt, 1000);
    assert.equal(remoteAfterA.customTopLevel, "keep-me");
    assert.deepEqual((remoteAfterA.data as Record<string, unknown>)["chat-todos"], {
      version: 2,
      todos: [{ id: "t1", title: "Buy milk" }],
    });

    // Mac B mirrors shared folder -> local
    process.env.PASEO_HOME = macBHome;
    const bStatus = await syncSidebarMirror();
    assert.equal(bStatus.status, "synced");
    const macBData = JSON.parse(readFileSync(path.join(macBHome, "sidebar-sync.json"), "utf8")) as {
      updatedAt: number;
      customTopLevel: string;
      data: Record<string, unknown>;
    };
    assert.equal(macBData.updatedAt, 1000);
    assert.equal(macBData.customTopLevel, "keep-me");
    assert.ok(macBData.data["chat-todos"]);

    // Coexisting with Harness Sync / no-op pass: mtimes must not change when identical
    const localBStat1 = statSync(path.join(macBHome, "sidebar-sync.json"));
    const remoteStat1 = statSync(remotePath);
    await new Promise((r) => setTimeout(r, 20));
    const bNoop = await syncSidebarMirror();
    assert.equal(bNoop.status, "synced");
    assert.equal(bNoop.message, "Up to date");
    assert.equal(statSync(path.join(macBHome, "sidebar-sync.json")).mtimeMs, localBStat1.mtimeMs);
    assert.equal(statSync(remotePath).mtimeMs, remoteStat1.mtimeMs);

    // Mac A writes a newer sidebar-only update via RPC (missing chat-todos); chat-todos MUST survive
    process.env.PASEO_HOME = macAHome;
    const putA = await putSidebarState({
      updatedAt: 2000,
      data: { "sidebar-view": { state: { groupMode: "status" } } },
    });
    assert.equal(putA.stored, true);
    assert.ok(putA.state?.data["chat-todos"], "putSidebarState must keep chat-todos");
    assert.equal(
      (putA.state?.data["sidebar-view"] as { state: { groupMode: string } }).state.groupMode,
      "status",
    );

    // Mac B had an older local file with a different plugin key; Mac B receives newer Mac A AND keeps extra key
    process.env.PASEO_HOME = macBHome;
    writeFileSync(
      path.join(macBHome, "sidebar-sync.json"),
      JSON.stringify({
        updatedAt: 1500,
        data: {
          "sidebar-view": { state: { groupMode: "flat" } },
          "other-plugin": { hello: "world" },
        },
      }),
    );
    await syncSidebarMirror();
    const convergedB = JSON.parse(readFileSync(path.join(macBHome, "sidebar-sync.json"), "utf8")) as {
      updatedAt: number;
      data: Record<string, unknown>;
    };
    assert.equal(convergedB.updatedAt, 2000);
    assert.equal(
      (convergedB.data["sidebar-view"] as { state: { groupMode: string } }).state.groupMode,
      "status",
    );
    assert.ok(convergedB.data["chat-todos"], "chat-todos must be preserved from remote");
    assert.deepEqual(convergedB.data["other-plugin"], { hello: "world" });

    // Turning sync off leaves the sync folder untouched while local writes still work
    configureSidebarSync({ enabled: false, syncFolder });
    const offStatus = await syncSidebarMirror();
    assert.equal(offStatus.status, "disabled");
    await putSidebarState({
      updatedAt: 3000,
      data: { "sidebar-view": { state: { groupMode: "flat" } } },
    });
    const remoteStill2000 = JSON.parse(readFileSync(remotePath, "utf8")) as { updatedAt: number };
    assert.equal(remoteStill2000.updatedAt, 2000);
  } finally {
    configureSidebarSync({ enabled: true, syncFolder: "" });
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("sidebar-sync handles absent iCloud Drive, placeholders, dataless files, corrupt JSON, and conflicts", async () => {
  const root = makeTempDir("hsu-edge-");
  const home = path.join(root, "paseo");
  const missingICloud = path.join(root, "no-icloud");
  const syncFolder = path.join(root, "sync");
  const prevHome = process.env.PASEO_HOME;
  const prevICloud = process.env.API_TRACKER_ICLOUD_DRIVE_ROOT;

  try {
    mkdirSync(home, { recursive: true });
    process.env.PASEO_HOME = home;
    process.env.API_TRACKER_ICLOUD_DRIVE_ROOT = missingICloud;

    writeFileSync(
      path.join(home, "sidebar-sync.json"),
      JSON.stringify({ updatedAt: 1000, data: { "sidebar-view": { state: { groupMode: "project" } } } }),
    );

    // 1. Default iCloud Drive absent -> never create it, report icloud-unavailable
    configureSidebarSync({ enabled: true, syncFolder: "" });
    const unavailable = await syncSidebarMirror();
    assert.equal(unavailable.status, "icloud-unavailable");
    assert.throws(() => statSync(missingICloud));

    // 2. .icloud placeholder -> never overwrite remote as if missing
    mkdirSync(syncFolder, { recursive: true });
    configureSidebarSync({ enabled: true, syncFolder });
    const placeholder = path.join(syncFolder, ".sidebar-sync.json.icloud");
    writeFileSync(placeholder, "placeholder");
    const placeholderRes = await syncSidebarMirror();
    assert.equal(placeholderRes.status, "icloud-placeholder");
    assert.throws(() => statSync(path.join(syncFolder, "sidebar-sync.json")));
    rmSync(placeholder);

    // 3. Dataless remote file -> never overwrite
    const remoteFile = path.join(syncFolder, "sidebar-sync.json");
    writeFileSync(remoteFile, JSON.stringify({ updatedAt: 500, data: { "chat-todos": { kept: true } } }));
    const datalessRes = await syncSidebarMirror({
      isDataless: (p) => p === remoteFile,
    });
    assert.equal(datalessRes.status, "icloud-dataless");
    const untouchedRemote = JSON.parse(readFileSync(remoteFile, "utf8")) as { updatedAt: number };
    assert.equal(untouchedRemote.updatedAt, 500);

    // 4. Corrupt/partial remote file -> never overwrite either side
    writeFileSync(remoteFile, '{"updatedAt": 2000, "data": {');
    const corruptRemoteRes = await syncSidebarMirror();
    assert.equal(corruptRemoteRes.status, "remote-corrupt");
    assert.equal(readFileSync(remoteFile, "utf8"), '{"updatedAt": 2000, "data": {');
    const localAfterCorruptRemote = JSON.parse(readFileSync(path.join(home, "sidebar-sync.json"), "utf8")) as {
      updatedAt: number;
    };
    assert.equal(localAfterCorruptRemote.updatedAt, 1000);

    // 5. Conflict copies (iCloud, Dropbox, Syncthing) -> newest wins and preserves missing keys
    assert.equal(isConflictCopyName("sidebar-sync 2.json"), true);
    assert.equal(isConflictCopyName("sidebar-sync (conflicted copy).json"), true);
    assert.equal(isConflictCopyName("sidebar-sync.sync-conflict-20261230.json"), true);
    assert.equal(isConflictCopyName("sidebar-sync.json"), false);
    assert.equal(isConflictCopyName("sidebar-sync.json.123.tmp"), false);

    writeFileSync(
      remoteFile,
      JSON.stringify({
        updatedAt: 1200,
        data: { "sidebar-view": { state: { groupMode: "project" } }, "chat-todos": { todos: ["a"] } },
      }),
    );
    writeFileSync(
      path.join(syncFolder, "sidebar-sync 2.json"),
      JSON.stringify({
        updatedAt: 2500,
        data: { "sidebar-view": { state: { groupMode: "status" } } },
      }),
    );
    const conflictRes = await syncSidebarMirror();
    assert.equal(conflictRes.status, "conflict-resolved");
    const mergedAfterConflict = JSON.parse(readFileSync(remoteFile, "utf8")) as {
      updatedAt: number;
      data: Record<string, unknown>;
    };
    assert.equal(mergedAfterConflict.updatedAt, 2500);
    assert.equal(
      (mergedAfterConflict.data["sidebar-view"] as { state: { groupMode: string } }).state.groupMode,
      "status",
    );
    assert.deepEqual(mergedAfterConflict.data["chat-todos"], { todos: ["a"] });

    // 6. Corrupt local file -> never clobber, never fall back to legacy pre-0.2 file
    const legacyDir = path.join(home, "plugins", "harness-sync-usage", "sync-state");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      path.join(legacyDir, "sidebar.json"),
      JSON.stringify({ updatedAt: 100, data: { legacy: true } }),
    );
    writeFileSync(path.join(home, "sidebar-sync.json"), "{partial");
    assert.equal((await getSidebarState()).state, null);
    const corruptLocalPut = await putSidebarState({ updatedAt: 9999, data: { x: 1 } });
    assert.equal(corruptLocalPut.stored, false);
    assert.equal(readFileSync(path.join(home, "sidebar-sync.json"), "utf8"), "{partial");
    const corruptLocalMirror = await syncSidebarMirror();
    assert.equal(corruptLocalMirror.status, "local-corrupt");
  } finally {
    configureSidebarSync({ enabled: true, syncFolder: "" });
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    if (prevICloud === undefined) delete process.env.API_TRACKER_ICLOUD_DRIVE_ROOT;
    else process.env.API_TRACKER_ICLOUD_DRIVE_ROOT = prevICloud;
    rmSync(root, { recursive: true, force: true });
  }
});
