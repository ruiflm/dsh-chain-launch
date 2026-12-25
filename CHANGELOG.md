# Changelog

All notable changes to Chain Launch are documented here. Format follows Keep a Changelog; versions follow SemVer.

## [Unreleased]

### Changed
- **Read-only dashboard plugin updated to `1.17.0-beta.1`**: grouped situation overview, on-demand session detail dialogs, self-registration and multi-project membership, capability bindings, Host-native execution evidence, receipts, and read-only ledger-seal segments.
- Plugin package now supports DSH `>=0.3.0-rc.1 <0.5.0-0` and Node.js 24+.

## [0.2.0-alpha] - 2026-12-17

### Added
- **Experimental Host-native executor** (`plugin-host-executor/`, `0.1.0-alpha.1`): creates a fresh temporary Agent through DSH Host services with a target-bound capability envelope (`schema_version: 2`, `runtime.kind: dsh-host-bound`), preset/model/permission preflight, restricted read-only tools, loopback HMAC bridge, structured attestation and disposable lifecycle cleanup.
- **Host-bound router branch** and Python control-plane helpers: `host_bridge_client.py`, `host_dispatch_adapter.py`, `router_host_dispatch.py`, `host_bound_receipts.py`, `host_bound_dispatch_service.py`, `host_bound_status.py`.
- **Independent host-bound receipts DB** (`host_bound_dispatches.db`) and receipt files; historical failures are preserved; a verified lifecycle returns `verified=true`, `disposed=true`, `queuedAfterDispose=0`.
- **Group orchestration MVP** (`orchestrator/`): manual immutable DAG validation, fixed approval, capability admission per node, leases, retry/escalation, status and summary; nodes execute only through the router.
- **Read-only status/dashboard plugin 1.8.1**: local dashboard, capability binding status, collaboration groups (board governance metadata only), privacy-preserving overview.
- **User-mode read hardening prototype** in host executor: bigint dev/ino/nlink checks, post-open fstat identity, same-fd reads, size/mtime rechecks, directory stability checks and path/content policy errors.

### Changed
- Legacy generic headless adapter is no longer the recommended production dispatch path; `scheduler.py` is retired and fails closed with `LEGACY_SCHEDULER_RETIRED`.
- Docs updated for Host-native execution, explicit worker profiles, DSH rc.2/rc.3 compatibility and the alpha security boundary.

### Security / compatibility notes
- **Not kernel-level TOCTOU/no-reparse safe**: read tools use user-mode mitigations only; use only in controlled trusted workspaces.
- DSH `0.3.0-rc.3` enables `ui-cua` by default. Its `cua_run_code` can bypass ordinary `tools.restrict`; target-bound worker profiles must disable `ui-cua` (or use a CUA-free composition) before strict attestation can pass.
- `cancel` does not drop pending inbox; cleanup requires explicit queue removal/lifecycle handling and verification.
- Loopback HTTP bridge remains alpha; worker start/stop is manual; automatic worker-control scripts were removed after failing validation.
- Real-host validation was limited to minimal harmless dispatch (`LAB_OK` on rc.2 and `RC3_PROD_OK` on rc.3); this is not a broad production security certification.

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
