# Changelog

All notable changes to **API Tracker Usage** are documented in this file.

## [0.2.0] - 2026-12-17

### Fixed
- **Duplicate burn-rate line:** Removed the redundant bold tokens/day balance line; burn rate remains in the details row.
- **Single remaining balance:** Combined remaining credits and percentage into one `$remaining / $total` balance; its progress bar is filled to the remaining percentage inside the usage card, with no bar in the sidebar preview.
- **Sidebar preview amount:** The built-in Usage sidebar preview now shows only the remaining dollar amount for API Tracker balances while the usage card keeps the combined amount and progress bar.
- **Credit rounding:** USD balances round to two decimals, including amounts under one dollar.
- **Local directory installs:** Resolve the plugin folder from Paseo's config when running bundled, so API Tracker's exported provider icons are copied to the configured plugin directory and Paseo startup validation succeeds.

### Changed
- **Renamed to API Tracker Usage:** The plugin now belongs to the new API Tracker app, with plugin ID `api-tracker-usage` and display name **API Tracker Usage**.
- **New app data paths:** Reads `~/Library/Application Support/APITracker/balances.json` and `icons/` (overrides `API_TRACKER_BALANCES_PATH` and `API_TRACKER_ICONS_DIR`).
- **New source IDs:** Usage sources are now `api-tracker-<provider>` plus a fallback `api-tracker` source; sidebar sync metadata uses `api-tracker:sidebar-sync`.
- **Sidebar transport:** Harness Sync still carries `~/.paseo/sidebar-sync.json` across Macs as part of its Paseo folder sync.

## [0.1.0] - 2026-12-15

### Added
- **Live provider usage sources:** Reads `balances.json` from API Tracker to show remaining USD credits, tokens/day burn rate, and runway windows in Paseo.
- **Automatic provider & icon discovery:** Discovers new API Tracker providers from `balances.json` and app resources, converting `*-mask.png` masks into clean SVG icons.
- **Cross-Mac sidebar sync:** Syncs Paseo sidebar order, collapsed sections, view mode, and pinned usage lines through `sync-state/sidebar.json`.
- **Automated test suite:** Added unit tests for balance parsing, icon mask conversion, atomic sidebar sync writes, and reload safety.

### Fixed
- **Window flicker from self-reloads:** Stopped local sidebar writes from triggering reloads on the same window, and stopped reloading when Paseo merely loses focus while visible.
- **Multi-host and listener leaks:** Prevented duplicate sync loops across connected hosts in one window, cleared reload timers and DOM listeners on teardown, and serialized concurrent `sidebar.json` writes.
- **Server edge cases:** Handled async CLI spawn errors, stopped reload loops on fallback icons, caught malformed PNG zlib payloads, matched provider IDs case-insensitively, clamped overdrawn usage percentages, and formatted `>= 24h` runway without `runwayDays`.
