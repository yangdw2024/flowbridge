---
name: flowbridge-media
description: Generate images, videos, and multi-shot storyboards via the local FlowBridge v0.2.0 MCP server (Google Flow via logged-in Chrome MV3 extension) with anti-overspend discipline.
---

# FlowBridge Media Generation Playbook (`v0.2.0`)

## 6-Tool Workflow Discipline

1. **Always check readiness first**: Call `flow_status` before generating to verify `extension.connected === true`, a logged-in `flowTabs` entry exists, and `adapter.configured === true`.
2. **Respect credits (Anti-Overspend)**:
   - Images (`mode: "image"`, e.g. `nano-banana-3`) cost `0` credits.
   - Videos (`mode: "video"`, e.g. `omni-1.2-flash`, `veo-3.1-lite`) spend Flow credits. When unsure or when `noSpend` might be active, run `flow_generate(..., dry_run: true)` first.
   - For multi-shot storyboards, call `flow_batch` first without `confirm_spend` to inspect the dry-run credit breakdown, then re-call with `confirm_spend: true` after approval. Use `resume_batch_id` to skip already completed shots.
   - If any video job enters `status: "uncertain"`, **NEVER blindly call `flow_generate` again**. Call `flow_reconcile` (or `flow_job(action: "reconcile", job_id: ...)`) to check status safely.
3. **Chain 4-Up Gacha & Start/End Frames cleanly**:
   - Step 1: `flow_generate(mode: "image", model: "nano-banana-3", count: 4, project_name: "...", shot_id: "shot-01", prompt: "...")` -> inspect returned 4 variants and mark the winner via `flow_assets(action: "mark_hero", asset_id: "...")`.
   - Step 2: `flow_generate(mode: "video", model: "omni-1.2-flash", start_frame: hero_asset_id, end_frame: next_hero_asset_id, prompt: "...")`.
   - Use `flow_assets(action: "list", project_name: "...", hero_only: true)` or `flow_assets(action: "export_concat", project_name: "...")` to recall winners and export `FFmpeg concat.txt`.
4. **Long-running video jobs**: If `flow_generate` returns `timedOut: true` with `job.status === "polling"`, call `flow_job(action: "wait", job_id: job.id, timeout_sec: 120)` rather than re-submitting.
