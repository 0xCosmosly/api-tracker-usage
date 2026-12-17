# API Tracker Usage

Shows live AI credit balances, token burn rate, and runway from API Tracker inside Paseo, and syncs Paseo's sidebar layout across Macs.

## How it works

The plugin reads the local `balances.json` file written by the API Tracker macOS app (`~/Library/Application Support/APITracker/balances.json`) and exposes each active provider as a Paseo usage source for `omp`, `opencode`, and `pi`. It also reads API Tracker's exported `icons/manifest.json` and SVG icons next to that file and copies them into the plugin when needed.

When running on desktop or web, a background sync helper keeps Paseo sidebar order, collapsed sections, view mode, and pinned usage lines synchronized across Macs through `~/.paseo/sidebar-sync.json`, which Harness Sync syncs via iCloud.

## Setup and requirements

- Requires macOS with the **API Tracker** app running and Paseo `>=0.21.3`.
- No API keys or extra accounts are configured in Paseo; all balances come from API Tracker's local `balances.json`.
- If a new provider is added to API Tracker while Paseo is running, the plugin automatically reloads to register it.

## Capabilities, data, and limits

- **Reads:** `~/Library/Application Support/APITracker/balances.json` and the API Tracker-exported `icons/manifest.json` + SVG icons in `~/Library/Application Support/APITracker/icons`.
- **Writes:** Plugin-local provider SVG icons under `icons/`, sidebar layout state at `~/.paseo/sidebar-sync.json`, and Paseo sidebar keys and sync metadata (`api-tracker:sidebar-sync`) in browser `localStorage`.
- **Process and window actions:** Spawns the `paseo` CLI (`paseo plugin reload`) in the background when a new provider or icon is detected, and reloads the Paseo window when hidden or idle for 60 seconds after applying a newer sidebar layout from another Mac.
- **Network:** Does not make external network requests; only reads local files and communicates with the Paseo daemon over local RPC.
- **Limitations:** Usage data reflects the freshness of API Tracker's last poll (readings older than 15 minutes are flagged as stale).
