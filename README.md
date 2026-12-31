# ⚡️ API Tracker Usage

Paseo plugin for macOS that shows live AI credit balances, burn rate, and runway from [API Tracker](https://github.com/0xCosmosly/api-tracker), and syncs Paseo's sidebar layout across Macs.

## What it does

- **Live Paseo usage cards:** Displays remaining USD credits, daily token burn rate, and runway for every active [API Tracker](https://github.com/0xCosmosly/api-tracker) provider, and hides providers disabled in API Tracker.
- **Automatic provider discovery:** Mirrors API Tracker's active provider list from `balances.json`, reloads when providers are added, removed, enabled, or disabled, and copies the ready-to-use SVG icons API Tracker writes alongside it.
- **RouterPlus card:** Shows RouterPlus Pass quota windows from the local numbers-only `~/.paseo/plugin-data/api-tracker-usage/routerplus-pass.json` file: a `Month` window (`monthUsed`/`monthTotal`, reset at `monthResetsAt`) and, while open, a `First day` window (`monthUsed`/`openTotal`, reset at `openEndsAt`), using the official RouterPlus icon in `currentColor`. No plan badge, renewal text, credit, or cost lines; a missing or invalid file shows `No reading yet`.
- **Cross-Mac sidebar sync:** Keeps Paseo project order, collapsed sections, view layout, and pinned usage lines in sync across Macs without requiring Harness Sync. `~/.paseo/sidebar-sync.json` remains the local file; the plugin mirrors it atomically with a configurable **Sync folder** (default `~/Library/Mobile Documents/com~apple~CloudDocs/API Tracker Usage`, any shared folder allowed, or turn mirroring off in **Settings → Sidebar Sync**). Newest `updatedAt` wins, other plugins' keys (such as Magic To-Do's `chat-todos`) and unknown top-level keys are preserved, and undownloaded iCloud placeholders, dataless files, corrupt/partial files, and conflict copies are handled safely.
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
4. For cross-Mac sidebar sync, open the plugin's **Sidebar Sync** settings screen to keep the default iCloud Drive folder (`~/Library/Mobile Documents/com~apple~CloudDocs/API Tracker Usage`), choose any other shared folder, or turn mirroring off.

## Requirements

- macOS with **[API Tracker](https://github.com/0xCosmosly/api-tracker)** installed and running
- iCloud Drive (default) or any shared folder on each Mac for cross-Mac sidebar sync — **Harness Sync** is optional and can coexist safely
- **Paseo** `>=0.21.3` with plugins enabled

## FAQ

**Do I need to configure API keys in Paseo?**
No. All readings come from API Tracker's local `balances.json` file.

**Why is a provider missing from Paseo?**
It is disabled in API Tracker. Paseo mirrors the providers API Tracker currently shows, so disabled providers are not registered as usage sources.

**How does sidebar sync work across two Macs?**
The plugin keeps `~/.paseo/sidebar-sync.json` locally and mirrors it with `sidebar-sync.json` in your configured sync folder (default `~/Library/Mobile Documents/com~apple~CloudDocs/API Tracker Usage`). The newest `updatedAt` wins, writes are atomic, identical states are never rewritten (so it coexists cleanly with Harness Sync), and keys owned by other plugins (such as `chat-todos`) are preserved. Undownloaded iCloud files (`.icloud` placeholders or dataless files) and corrupt/partial files are never overwritten; conflict copies are merged by newest `updatedAt`.

**Why does a provider show "Stale (>15m)"?**
API Tracker hasn't written a fresh reading in over 15 minutes, or the provider isn't marked live yet.

## For AI agents

- **What this is:** TypeScript Paseo plugin (`server/` usage sources + icon manifest consumption + RPC + sidebar sync mirror; `client/` sidebar `localStorage` sync + settings screen).
- **Typecheck and test:** `npm run typecheck && npm test`
- **Entry points:** `index.server.ts` (daemon plugin) and `index.client.tsx` (app client plugin)
- **Main files:** `server/usage.ts` (reads `balances.json` and the exported icon manifest), `server/icons.ts` (copies API Tracker's exported SVGs), `server/routerplus.ts` (RouterPlus Pass windows from the local `routerplus-pass.json` file), `server/sidebar-sync.ts` & `client/sidebar-sync.ts` (cross-Mac sidebar sync mirroring `~/.paseo/sidebar-sync.json` with a configurable sync folder), `client/settings.tsx` (Sidebar Sync settings screen)
- **Don't change:** the `~/.paseo/sidebar-sync.json` schema (`shared/sidebar-sync.ts`) or `balances.json` / icon manifest contracts from [`0xCosmosly/api-tracker`](https://github.com/0xCosmosly/api-tracker)

## License

MIT — see [LICENSE](LICENSE).
