# Harness Sync Usage

Shows live AI credit balances, token burn rate, and runway from Harness Sync inside Paseo, and syncs Paseo's sidebar layout across Macs.

## How it works

The plugin reads the local `balances.json` file written by the Harness Sync macOS app (`~/Library/Application Support/HarnessSync/balances.json`) and exposes each active provider as a Paseo usage source for `omp`, `opencode`, and `pi`. It also discovers provider icons from Harness Sync's app resources and generates local SVG masks when needed.

When running on desktop or web, a background sync helper keeps Paseo sidebar order, collapsed sections, view mode, and pinned usage lines synchronized across Macs through `sync-state/sidebar.json` (which Harness Sync mirrors via iCloud).

## Setup and requirements

- Requires macOS with the **Harness Sync** app running and Paseo `>=0.21.3`.
- No API keys or extra accounts are configured in Paseo; all balances come from Harness Sync's local `balances.json`.
- If a new provider is added to Harness Sync while Paseo is running, the plugin automatically reloads to register it.

## Capabilities, data, and limits

- **Reads:** `~/Library/Application Support/HarnessSync/balances.json` and icon assets from `/Applications/Harness Sync.app/Contents/Resources` (or `~/Applications/Harness Sync.app/Contents/Resources`).
- **Writes:** Generated provider SVG icons under `icons/` and sidebar layout state under `sync-state/sidebar.json` inside the plugin directory, plus Paseo sidebar keys and sync metadata (`harness-sync:sidebar-sync`) in browser `localStorage`.
- **Process and window actions:** Spawns the `paseo` CLI (`paseo plugin reload`) in the background when a new provider or icon is detected, and reloads the Paseo window when hidden or idle for 60 seconds after applying a newer sidebar layout from another Mac.
- **Network:** Does not make external network requests; only reads local files and communicates with the Paseo daemon over local RPC.
- **Limitations:** Usage data reflects the freshness of Harness Sync's last poll (readings older than 15 minutes are flagged as stale).
