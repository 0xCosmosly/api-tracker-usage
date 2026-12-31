# API Tracker Usage

Works with the **[API Tracker](https://github.com/0xCosmosly/api-tracker)** macOS app (**required**). Shows live AI credit balances, token burn rate, and runway from API Tracker inside Paseo, and syncs Paseo's sidebar layout across Macs.

## How it works

The plugin reads the local `balances.json` file written by the API Tracker macOS app (`~/Library/Application Support/APITracker/balances.json`) and exposes each active provider as a Paseo usage source for `omp`, `opencode`, and `pi`. Providers disabled in API Tracker are skipped so Paseo mirrors the app's active provider list. It also reads API Tracker's exported `icons/manifest.json` and SVG icons next to that file and copies them into the plugin when needed.

When running on desktop or web, a background sync helper keeps Paseo sidebar order, collapsed sections, view mode, and pinned usage lines synchronized across Macs through `~/.paseo/sidebar-sync.json`, mirrored atomically with a configurable **Sync folder** (default `~/Library/Mobile Documents/com~apple~CloudDocs/API Tracker Usage`; any shared folder is allowed, or turn mirroring off in **Settings → Sidebar Sync**). Newest `updatedAt` wins, unknown top-level keys and other plugins' keys are preserved, and `.icloud` placeholders, dataless files, corrupt/partial files, and conflict copies are handled safely. Harness Sync is optional and can coexist without ping-ponging.

## Setup and requirements

- Requires macOS with the **API Tracker** app running and Paseo `>=0.21.3`.
- No API keys or extra accounts are configured in Paseo; all balances come from API Tracker's local `balances.json`.
- If providers are added, removed, enabled, or disabled in API Tracker while Paseo is running, the plugin automatically reloads so its usage sources match the app.

## Capabilities, data, and limits

- **Reads:** `~/Library/Application Support/APITracker/balances.json` and the API Tracker-exported `icons/manifest.json` + SVG icons in `~/Library/Application Support/APITracker/icons`.
- **Writes:** Plugin-local provider SVG icons under `icons/`, sidebar layout state at `~/.paseo/sidebar-sync.json` (mirrored with the configured sync folder when enabled), and Paseo sidebar keys and sync metadata (`api-tracker:sidebar-sync`) in browser `localStorage`.
- **Process and window actions:** Spawns the `paseo` CLI (`paseo plugin reload`) in the background when API Tracker's active provider set changes, and reloads the Paseo window when hidden or idle for 60 seconds after applying a newer sidebar layout from another Mac.
- **Network:** Makes no network requests; only reads/writes local files and communicates with the Paseo daemon over local RPC. No browser cookie or Keychain access.
- **Limitations:** Usage data reflects the freshness of API Tracker's last poll (readings older than 15 minutes are flagged as stale).
