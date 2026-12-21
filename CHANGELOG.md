# Changelog

## [0.2.0] - 2026-12-21
### Added
- **Protocol v2**: Added `nano-banana-3`, `omni-1.2-flash`, `veo-3.1-lite`, `count` (1–4 gacha variants), `start_frame` / `end_frame`, `character_refs`, `extend_from_asset_id`, `upscale_4k`, `project_name`, `shot_id`, and structured `charged` / `next_action` fields.
- **Batch Orchestration & Budget Gate**: Added SQLite `batches` persistence, `POST /api/batches`, `resume_batch_id` (skips completed shots), and mandatory `confirm_spend` dry-run budget confirmation gate when `estimated_credits > 0`.
- **6 Orthogonal MCP Tools**: Expanded MCP surface cleanly to `flow_status`, `flow_generate`, `flow_batch`, `flow_job`, `flow_assets`, and `flow_reconcile`.
- **FlowBridge Studio v0.2 UI/UX**: Rebuilt `packages/daemon/public/index.html` into a 3-pane cinema dark-mode director workbench featuring a 2×2 synchronized 4-up Gacha Grid, keyboard shortcuts (`1-4`, `X`, `R`, `Space`, `←/→`), one-click Start/End/Ref frame chaining, Hero Pick single-winner toggle, FFmpeg `concat.txt` export, and 1-click pairing code banner.
- **3-Step Secure Pairing API**: Added `/api/pairing/request`, `/api/pairing/approve`, and `/api/pairing/claim` one-time short-code handshake.

### Fixed
- Fixed HTTP `413 PAYLOAD_TOO_LARGE` keep-alive socket hang and `daemon.close()` teardown on Node 22+ (`Connection: close` + `server.closeAllConnections()`).
- Hardened localhost Origin/Host/Content-Type/CSP checks and local reference image path allowlist.


All notable changes to FlowBridge will be documented in this file.

## [0.1.0] - 2026-12-14
### Added
- Shared `@flowbridge/protocol` Zod schemas for job state machine, WebSocket RPC, and hot-reloadable Flow adapters.
- `@flowbridge/daemon` local HTTP/WS server with native `node:sqlite` (WAL mode) persistence, atomic JSON fallback, crash-safe anti-overspend queue, and built-in Web preview & API calibration panel.
- Zero-build Chrome MV3 extension (`packages/extension`) executing native `fetch` & `grecaptcha` inside the logged-in `flow.google.com` MAIN world with built-in request capture mode.
- `@flowbridge/cli` exposing minimal 4-tool MCP Server (`flow_status`, `flow_generate`, `flow_job`, `flow_assets`) and CLI utilities with Windows-safe detached daemon auto-launch.
- `antigravity-plugin/agy-flowbridge` plugin manifest, skill instructions, and PowerShell installer.
- Automated Vitest verification suite covering protocol, SQLite persistence, anti-overspend guarantees, HTTP/WS bridge roundtrips, CLI config generation, and static hygiene checks.
