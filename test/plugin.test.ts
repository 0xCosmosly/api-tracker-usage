import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startSidebarSync } from "../client/sidebar-sync";
import { stable } from "../client/web";
import { pngMaskBufferToSvg, scanResourceProviderIds } from "../server/icons";
import { getSidebarState, putSidebarState } from "../server/sidebar-sync";
import { discoverFallback, discoverProvider, fetchUsage, resolveProviderSpecs } from "../server/usage";
import { getSidebarStateRpc, putSidebarStateRpc } from "../shared/sidebar-sync";

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTinyPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter 0
    for (let x = 0; x < width; x++) {
      const off = y * stride + 1 + x * 4;
      raw[off] = 0;
      raw[off + 1] = 0;
      raw[off + 2] = 0;
      raw[off + 3] = 255;
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("usage discovery and fetchUsage read balances, burn rate, runway, and clear errors", async () => {
  const dir = makeTempDir("hsu-usage-");
  const balancesPath = path.join(dir, "balances.json");
  const prevBalances = process.env.HARNESS_SYNC_BALANCES_PATH;
  const prevRes = process.env.HARNESS_SYNC_RESOURCES_DIR;

  try {
    process.env.HARNESS_SYNC_BALANCES_PATH = balancesPath;
    process.env.HARNESS_SYNC_RESOURCES_DIR = dir;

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

    const sessionMiss = await discoverProvider({ kind: "session", provider: "omp", env: {}, model: "heimdallm/x" }, "refuseless");
    assert.equal(sessionMiss.length, 0);

    const sessionHit = await discoverProvider({ kind: "session", provider: "omp", env: {}, model: "refuseless/deepseek" }, "refuseless");
    assert.equal(sessionHit.length, 1);

    const fallback = await discoverFallback({ kind: "global" });
    assert.deepEqual(
      fallback.map((a) => a.key),
      ["custompro"],
    );

    const report = await fetchUsage({ filePath: balancesPath, providerId: "refuseless" });
    assert.equal(report.status, "available");
    assert.equal(report.balances?.[0]?.remaining, 62.5);
    assert.equal(report.balances?.[1]?.remaining, 2_500_000);
    assert.equal(report.details?.find((d) => d.id === "burn_rate")?.value, "2.5M tokens/day");
    assert.equal(report.details?.find((d) => d.id === "runway")?.value, "5 days");

    const waiting = await fetchUsage({ filePath: balancesPath, providerId: "custompro" });
    assert.equal(waiting.status, "unavailable");

    await assert.rejects(
      () => fetchUsage({ filePath: balancesPath, providerId: "disabledone" }),
      /isn't active in balances\.json/,
    );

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
    assert.equal(overdrawn.windows[0]?.usedPct, 100);
    assert.equal(overdrawn.windows[0]?.remainingPct, 0);
    assert.equal(overdrawn.details?.find((d) => d.id === "runway")?.value, "2 days");
    assert.equal(overdrawn.details?.find((d) => d.id === "runway")?.tone, undefined);

    rmSync(balancesPath);
    await assert.rejects(
      () => fetchUsage({ filePath: balancesPath, providerId: "refuseless" }),
      /Couldn't find Harness Sync balances/,
    );
  } finally {
    if (prevBalances === undefined) delete process.env.HARNESS_SYNC_BALANCES_PATH;
    else process.env.HARNESS_SYNC_BALANCES_PATH = prevBalances;
    if (prevRes === undefined) delete process.env.HARNESS_SYNC_RESOURCES_DIR;
    else process.env.HARNESS_SYNC_RESOURCES_DIR = prevRes;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("icons converts PNG mask to valid SVG and scans resource provider IDs", () => {
  const dir = makeTempDir("hsu-icons-");
  try {
    writeFileSync(path.join(dir, "acme-mask.png"), makeTinyPng(4, 4));
    writeFileSync(path.join(dir, "beta.svg"), "<svg></svg>");
    const ids = scanResourceProviderIds([dir]).sort();
    assert.deepEqual(ids, ["acme", "beta"]);

    const svg = pngMaskBufferToSvg(makeTinyPng(4, 4));
    assert.ok(svg && svg.includes("<svg") && svg.includes("viewBox=\"0 0 4 4\""));

    // Corrupted zlib IDAT payload returns null instead of throwing
    const good = makeTinyPng(4, 4);
    const idatPos = good.indexOf(Buffer.from("IDAT"));
    if (idatPos >= 0) {
      good[idatPos + 6] ^= 0xff;
      assert.equal(pngMaskBufferToSvg(good), null);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

    const saved = JSON.parse(
      readFileSync(path.join(home, "plugins", "harness-sync-usage", "sync-state", "sidebar.json"), "utf8"),
    ) as { updatedAt: number };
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

test("resolveProviderSpecs works cleanly without balances.json", () => {
  const dir = makeTempDir("hsu-specs-");
  const prevBalances = process.env.HARNESS_SYNC_BALANCES_PATH;
  const prevRes = process.env.HARNESS_SYNC_RESOURCES_DIR;
  try {
    process.env.HARNESS_SYNC_BALANCES_PATH = path.join(dir, "missing.json");
    process.env.HARNESS_SYNC_RESOURCES_DIR = dir;
    mkdirSync(dir, { recursive: true });
    const specs = resolveProviderSpecs();
    assert.ok(specs.length >= 11);
  } finally {
    if (prevBalances === undefined) delete process.env.HARNESS_SYNC_BALANCES_PATH;
    else process.env.HARNESS_SYNC_BALANCES_PATH = prevBalances;
    if (prevRes === undefined) delete process.env.HARNESS_SYNC_RESOURCES_DIR;
    else process.env.HARNESS_SYNC_RESOURCES_DIR = prevRes;
    rmSync(dir, { recursive: true, force: true });
  }
});
