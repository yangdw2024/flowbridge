---
name: flowbridge-media
description: Generate images and videos via the local FlowBridge MCP server (Google Flow via logged-in Chrome MV3 extension) with anti-overspend discipline.
---

# FlowBridge Media Generation Playbook

## 4-Tool Workflow Discipline

1. **Always check readiness first**: Call `flow_status` before generating to verify `extension.connected === true`, a logged-in `flowTabs` entry exists, and `adapter.configured === true`.
2. **Respect credits (Anti-Overspend)**:
   - Images (`mode: "image"`) cost `0` credits.
   - Videos (`mode: "video"`) spend Flow credits. When unsure or when `noSpend` might be active, run `flow_generate(..., dry_run: true)` first.
   - If a video job enters `status: "uncertain"`, **NEVER blindly call `flow_generate` again**. Call `flow_job(action: "reconcile", job_id: ...)` or inform the user to inspect Flow history.
3. **Chain Image-to-Video cleanly**:
   - Step 1: `flow_generate(mode: "image", prompt: "...")` -> inspect returned `assets[0].id` and `file_path`.
   - Step 2: `flow_generate(mode: "video", prompt: "...", reference_images: [asset_id])`.
   - Use `flow_assets` to recall previously generated `asset_id`s without asking the user for paths.
4. **Long-running video jobs**: If `flow_generate` returns `timedOut: true` with `job.status === "polling"`, call `flow_job(action: "wait", job_id: job.id, timeout_sec: 120)` rather than re-submitting.
