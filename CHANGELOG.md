# Changelog

All notable changes to FlowBridge will be documented in this file.

## [0.1.0] - 2026-12-14
### Added
- Shared `@flowbridge/protocol` Zod schemas for job state machine, WebSocket RPC, and hot-reloadable Flow adapters.
- `@flowbridge/daemon` local HTTP/WS server with native `node:sqlite` (WAL mode) persistence, atomic JSON fallback, crash-safe anti-overspend queue, and built-in Web preview & API calibration panel.
- Zero-build Chrome MV3 extension (`packages/extension`) executing native `fetch` & `grecaptcha` inside the logged-in `flow.google.com` MAIN world with built-in request capture mode.
- `@flowbridge/cli` exposing minimal 4-tool MCP Server (`flow_status`, `flow_generate`, `flow_job`, `flow_assets`) and CLI utilities with Windows-safe detached daemon auto-launch.
- `antigravity-plugin/agy-flowbridge` plugin manifest, skill instructions, and PowerShell installer.
- Automated Vitest verification suite covering protocol, SQLite persistence, anti-overspend guarantees, HTTP/WS bridge roundtrips, CLI config generation, and static hygiene checks.
