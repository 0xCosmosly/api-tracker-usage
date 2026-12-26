import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { getSidebarState, putSidebarState } from "../server/sidebar-sync";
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

    // Now mark document hidden -> reloadWhenIdle fires
    doc.hidden = true;
    await new Promise((r) => setTimeout(r, 2_200));
    assert.equal(reloadCount, 1, "hidden window should reload once after remote sync");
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
