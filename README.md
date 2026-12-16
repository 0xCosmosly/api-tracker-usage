# ⚡️ Harness Sync Usage

Paseo plugin for macOS that shows live AI credit balances, burn rate, and runway from Harness Sync, and syncs Paseo's sidebar layout across Macs.

## What it does

- **Live Paseo usage cards:** Displays remaining USD credits, daily token burn rate, and runway for every active [Harness Sync](https://github.com/0xCosmosly/harness-sync) provider.
- **Automatic provider discovery:** Picks up new providers added in Harness Sync and converts their mask icons to clean SVGs automatically.
- **Cross-Mac sidebar sync:** Keeps Paseo project order, collapsed sections, view filters, and pinned usage lines in sync across Macs via iCloud.
- **Zero extra API keys:** Reads Harness Sync's local `balances.json` file directly with no extra accounts or network requests.

## Who it's for

People using **Paseo** and **Harness Sync** on macOS who want live AI credit balances inside Paseo and a consistent sidebar across two Macs.

## Install

```bash
paseo plugin add git:0xCosmosly/harness-sync-usage
```

> This plugin is not currently in the Paseo plugin gallery, so install it directly from GitHub above. Listing it in the gallery may be reconsidered in the future if there is enough adoption.

## How to use

1. Keep **Harness Sync** running so it updates your local `balances.json`.
2. Enable plugins in Paseo and install this plugin.
3. Open Paseo's **Usage** view to inspect or pin balances, burn rate, and runway for `omp`, `opencode`, and `pi` sessions.

## Requirements

- macOS with **Harness Sync** installed and running
- **Paseo** `>=0.21.3` with plugins enabled

## FAQ

**Do I need to configure API keys in Paseo?**
No. All readings come from Harness Sync's local `balances.json` file.

**How does sidebar sync work across two Macs?**
The plugin saves your Paseo sidebar settings into `sync-state/sidebar.json` inside the plugin folder, which Harness Sync mirrors through iCloud.

**Why does a provider show "Stale (>15m)"?**
Harness Sync hasn't written a fresh reading in over 15 minutes, or the provider isn't marked live yet.

## For AI agents

- **What this is:** TypeScript Paseo plugin (`server/` usage sources + icon converter + RPC; `client/` sidebar `localStorage` sync).
- **Typecheck and test:** `npm run typecheck && npm test`
- **Entry points:** `index.server.ts` (daemon plugin) and `index.client.tsx` (app client plugin)
- **Main files:** `server/usage.ts` (reads `balances.json`), `server/icons.ts` (PNG mask → SVG), `server/sidebar-sync.ts` & `client/sidebar-sync.ts` (cross-Mac sidebar sync)
- **Don't change:** `sync-state/sidebar.json` schema (`shared/sidebar-sync.ts`) or `balances.json` field contract from `0xCosmosly/harness-sync`

## License

MIT — see [LICENSE](LICENSE).
