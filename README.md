# ⚡️ API Tracker Usage

Paseo plugin for macOS that shows live AI credit balances, burn rate, and runway from [API Tracker](https://github.com/0xCosmosly/api-tracker), and syncs Paseo's sidebar layout across Macs.

## What it does

- **Live Paseo usage cards:** Displays remaining USD credits, daily token burn rate, and runway for every active [API Tracker](https://github.com/0xCosmosly/api-tracker) provider, and hides providers disabled in API Tracker.
- **Automatic provider discovery:** Mirrors API Tracker's active provider list from `balances.json`, reloads when providers are added, removed, enabled, or disabled, and copies the ready-to-use SVG icons API Tracker writes alongside it.
- **Cross-Mac sidebar sync:** Keeps Paseo project order, collapsed sections, view filters, and pinned usage lines in sync across Macs through `~/.paseo/sidebar-sync.json`; Harness Sync carries that file through iCloud.
- **Zero extra API keys:** Reads API Tracker's local `balances.json` file directly with no extra accounts or network requests.

## Who it's for

People using **Paseo** and **[API Tracker](https://github.com/0xCosmosly/api-tracker)** on macOS who want live AI credit balances inside Paseo and a consistent sidebar across two Macs.

## Install

From the [Paseo plugin gallery](https://paseo.sh/plugins/0xcosmosly/api-tracker-usage):

```bash
paseo plugin add 0xcosmosly/api-tracker-usage
```

Or directly from GitHub:

```bash
paseo plugin add git:0xCosmosly/api-tracker-usage
```

## How to use

1. Keep **[API Tracker](https://github.com/0xCosmosly/api-tracker)** running so it updates your local `balances.json`.
2. Enable plugins in Paseo and install this plugin.
3. Open Paseo's **Usage** view to see remaining balances, burn rate, and runway for `omp`, `opencode`, and `pi` sessions. You can pin a balance to the sidebar.

## Requirements

- macOS with **[API Tracker](https://github.com/0xCosmosly/api-tracker)** installed and running
- **Harness Sync** on each Mac if you want cross-Mac sidebar sync
- **Paseo** `>=0.21.3` with plugins enabled

## FAQ

**Do I need to configure API keys in Paseo?**
No. All readings come from API Tracker's local `balances.json` file.

**Why is a provider missing from Paseo?**
It is disabled in API Tracker. Paseo mirrors the providers API Tracker currently shows, so disabled providers are not registered as usage sources.

**How does sidebar sync work across two Macs?**
The plugin saves your Paseo sidebar settings into `~/.paseo/sidebar-sync.json`; Harness Sync syncs that file through iCloud as part of its Paseo folder sync.

**Why does a provider show "Stale (>15m)"?**
API Tracker hasn't written a fresh reading in over 15 minutes, or the provider isn't marked live yet.

## For AI agents

- **What this is:** TypeScript Paseo plugin (`server/` usage sources + icon manifest consumption + RPC; `client/` sidebar `localStorage` sync).
- **Typecheck and test:** `npm run typecheck && npm test`
- **Entry points:** `index.server.ts` (daemon plugin) and `index.client.tsx` (app client plugin)
- **Main files:** `server/usage.ts` (reads `balances.json` and the exported icon manifest), `server/icons.ts` (copies API Tracker's exported SVGs), `server/sidebar-sync.ts` & `client/sidebar-sync.ts` (cross-Mac sidebar sync backed by `~/.paseo/sidebar-sync.json`)
- **Don't change:** the `~/.paseo/sidebar-sync.json` schema (`shared/sidebar-sync.ts`) or `balances.json` / icon manifest contracts from [`0xCosmosly/api-tracker`](https://github.com/0xCosmosly/api-tracker)

## License

MIT — see [LICENSE](LICENSE).
