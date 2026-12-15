# Changelog

All notable changes to **Harness Sync Usage** are documented in this file.

## [0.1.0] - 2026-12-15

### Added
- **Live provider usage sources:** Reads `balances.json` from Harness Sync to show remaining USD credits, tokens/day burn rate, and runway windows in Paseo.
- **Automatic provider & icon discovery:** Discovers new Harness Sync providers from `balances.json` and app resources, converting `*-mask.png` masks into clean SVG icons.
- **Cross-Mac sidebar sync:** Syncs Paseo sidebar order, collapsed sections, view mode, and pinned usage lines through `sync-state/sidebar.json`.
- **Automated test suite:** Added unit tests for balance parsing, icon mask conversion, atomic sidebar sync writes, and reload safety.

### Fixed
- **Window flicker from self-reloads:** Stopped local sidebar writes from triggering reloads on the same window, and stopped reloading when Paseo merely loses focus while visible.
- **Multi-host and listener leaks:** Prevented duplicate sync loops across connected hosts in one window, cleared reload timers and DOM listeners on teardown, and serialized concurrent `sidebar.json` writes.
- **Server edge cases:** Handled async CLI spawn errors, stopped reload loops on fallback icons, caught malformed PNG zlib payloads, matched provider IDs case-insensitively, clamped overdrawn usage percentages, and formatted `>= 24h` runway without `runwayDays`.
