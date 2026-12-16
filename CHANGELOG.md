# Changelog

All notable changes to Chain Launch are documented here. Format follows Keep a Changelog; versions follow SemVer.

## [0.1.1] - 2026-12-16

### Security
- Rewrote public history to remove accidentally committed Python bytecode containing machine-specific paths; release history now starts from a clean snapshot.
- `chain_launch overview` redacts task/result text by default; text previews require explicit `includeDetails=true`.
- `overview` now applies `project` to recent requests, recent receipts and their summary counts, preventing cross-project snippet leakage.
- Concurrency notices no longer persist raw task text (only length and a SHA-256 prefix).

### Fixed
- Router timeout/spawn/exit-code failures now finalize `failed` receipts (`.md` + fail-open `.json`), DB state and ledger RECEIPT instead of leaving pending rows.
- Receipt `.md` and `.json` writes never overwrite existing files; JSON creation is atomic via exclusive hard link.
- Stale warning no longer misses open `pending/running` rows older than 24 hours; stale rows still never block or count toward quota.
- Concurrent check+insert and quotas are serialized with an immediate SQLite transaction; notice filenames are exclusive.
- `router.py list` and `--dry-run` use a read-only SQLite connection and do not create/modify the DB.
- Dispatcher forwards opt-in concurrency/stale/quota flags.
- Ledger helper shared by router/scheduler/mini PowerShell: named mutex, escaping, UTF-8 without BOM, identical-row idempotence and fsync.

### Changed
- Public package/plugin version 0.1.1; local DSH plugin 1.4.1.
- CI now runs plugin privacy tests and Python regression tests in addition to syntax checks.

### Removed
- WorkBuddy connector project content is no longer part of the active repository; only the standalone WorkBuddy skill source remains under `workbuddy/chain-launch/`.

## [0.1.0] - 2026-12-16

### Added
- Initial public alpha of Chain Launch for DeepSeek Harness (DSH).
- Read-only DSH status plugin (`chain_launch`: `overview`, `projects`, `roles`, `route`).
- Portable router/dispatcher/request queue scripts with SQLite dispatch log.
- Structured receipt JSON (`.md` + additive `.json`, fail-open) and derived states (`returned_unverified`, `stale_pending`, etc.).
- Stale-dispatch watchdog fields (`age_seconds`, `stale`, `staleCount`, `staleSeconds`).
- Opt-in concurrency policy (`warn` / `block_same_target`), inflight quotas (`--max-inflight-total`, `--max-inflight-per-source`), and concurrency notice artifacts.
- Hardened append-only ledger helper (escaping, UTF-8 validation, idempotent identical-row skip, retry).
- Scheduler using SQLite with DSH headless adapter; Windows/PowerShell-first.
- Documentation: architecture, security boundaries, interop contract v1, prior art/credits, contributing guide and MIT license.

### Known limitations
- Early alpha; Windows-first, cross-platform untested.
- No package published to npm yet; install via local plugin directory.
- `router.db` / dispatch files are internal runtime state, not part of interop contract v1.
- No multi-tenant isolation or remote authentication; intended for controlled local use.
