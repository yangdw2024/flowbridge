import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  estimateCredits,
  FlowBatchInputSchema,
  FlowGenerateInputSchema,
} from "../packages/protocol/src/index.js";
import { loadOrCreateConfig } from "../packages/daemon/src/config.js";
import { startDaemonServer, type DaemonHandle } from "../packages/daemon/src/server.js";

const handles: DaemonHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop();
    if (h) await h.close();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("FlowBridge v0.2.0 upgrade verification", () => {
  it("estimates credits accurately for 4-up gacha, omni-1.2-flash, nano-banana-3, and 4K upscale", () => {
    expect(estimateCredits("image", "nano-banana-3", 4, false)).toBe(0);
    expect(estimateCredits("video", "omni-1.2-flash", 4, false)).toBe(240);
    expect(estimateCredits("video", "omni-1.2-flash", 2, true)).toBe(160);
    expect(estimateCredits("video", "veo-3.1-lite", 4, false)).toBe(40);

    const parsedGen = FlowGenerateInputSchema.parse({
      mode: "video",
      prompt: "Kunpeng breaches stormy ocean",
      model: "omni-1.2-flash",
      aspect_ratio: "9:16",
      count: 4,
      project_name: "shanhai_pv",
      shot_id: "shot-02",
      start_frame: "ast_001",
      end_frame: "ast_002",
    });
    expect(parsedGen.count).toBe(4);
    expect(parsedGen.start_frame).toBe("ast_001");
    expect(parsedGen.end_frame).toBe("ast_002");

    const parsedBatch = FlowBatchInputSchema.parse({
      project_name: "shanhai_pv",
      shots: [{ shot_id: "shot-01", mode: "image", prompt: "Seabed chains", model: "nano-banana-3", count: 4 }],
    });
    expect(parsedBatch.shots[0].count).toBe(4);
  });

  it("enforces batch budget confirmation gate, supports 0-credit batch & resume, Hero Pick single-winner, FFmpeg concat export, and 3-step secure pairing", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-v020-"));
    tempDirs.push(homeDir);
    const config = loadOrCreateConfig({ homeDir, port: 0, maxCreditsPerJob: 500 });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const gatedRes = await fetch(`${daemon.baseUrl}/api/batches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_name: "shanhai_pv",
        shots: [
          { shot_id: "shot-01", mode: "video", model: "omni-1.2-flash", count: 4, prompt: "Chains snap" },
        ],
      }),
    });
    expect(gatedRes.status).toBe(200);
    const gatedJson = (await gatedRes.json()) as any;
    expect(gatedJson.dry_run).toBe(true);
    expect(gatedJson.requires_confirmation).toBe(true);
    expect(gatedJson.estimated_credits).toBe(240);

    const freeBatchRes = await fetch(`${daemon.baseUrl}/api/batches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_name: "shanhai_pv",
        shots: [
          { shot_id: "shot-01", mode: "image", model: "nano-banana-3", count: 4, prompt: "Chains snap" },
          { shot_id: "shot-02", mode: "image", model: "nano-banana-3", count: 4, prompt: "Kunpeng breaches" },
        ],
      }),
    });
    expect(freeBatchRes.status).toBe(202);
    const freeBatchJson = (await freeBatchRes.json()) as any;
    expect(freeBatchJson.batch.total_shots).toBe(2);
    expect(freeBatchJson.batch.total_variants).toBe(8);

    const shot1JobId = freeBatchJson.batch.shot_job_map["shot-01"];
    daemon.store.updateJob(shot1JobId, { status: "done", progress: 100 });
    const resumeRes = await fetch(`${daemon.baseUrl}/api/batches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_name: "shanhai_pv",
        resume_batch_id: freeBatchJson.batch.id,
        shots: [
          { shot_id: "shot-01", mode: "image", model: "nano-banana-3", count: 4, prompt: "Chains snap" },
          { shot_id: "shot-02", mode: "image", model: "nano-banana-3", count: 4, prompt: "Kunpeng breaches" },
        ],
      }),
    });
    expect(resumeRes.status).toBe(202);
    const resumeJson = (await resumeRes.json()) as any;
    expect(resumeJson.skipped_shots).toEqual(["shot-01"]);
    expect(resumeJson.jobs).toHaveLength(1);

    const now = new Date().toISOString();
    const f1 = path.join(config.assetsDir, "ast_v1.png");
    const f2 = path.join(config.assetsDir, "ast_v2.png");
    fs.writeFileSync(f1, "png1");
    fs.writeFileSync(f2, "png2");
    daemon.store.insertAsset({
      id: "ast_v1",
      job_id: shot1JobId,
      project_name: "shanhai_pv",
      shot_id: "shot-01",
      variant_index: 0,
      hero_pick: false,
      rejected: false,
      mode: "image",
      prompt: "Chains snap",
      model: "nano-banana-3",
      aspect_ratio: "9:16",
      mime_type: "image/png",
      file_path: f1,
      preview_url: `${daemon.baseUrl}/assets/ast_v1/file`,
      tags: [],
      created_at: now,
    });
    daemon.store.insertAsset({
      id: "ast_v2",
      job_id: shot1JobId,
      project_name: "shanhai_pv",
      shot_id: "shot-01",
      variant_index: 1,
      hero_pick: false,
      rejected: false,
      mode: "image",
      prompt: "Chains snap",
      model: "nano-banana-3",
      aspect_ratio: "9:16",
      mime_type: "image/png",
      file_path: f2,
      preview_url: `${daemon.baseUrl}/assets/ast_v2/file`,
      tags: [],
      created_at: now,
    });

    await fetch(`${daemon.baseUrl}/api/assets/ast_v1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hero_pick: true }),
    });
    await fetch(`${daemon.baseUrl}/api/assets/ast_v2`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hero_pick: true }),
    });
    expect(daemon.store.getAsset("ast_v1")?.hero_pick).toBe(false);
    expect(daemon.store.getAsset("ast_v2")?.hero_pick).toBe(true);

    const exportRes = await fetch(`${daemon.baseUrl}/api/projects/shanhai_pv/export?hero_only=true`);
    expect(exportRes.status).toBe(200);
    const exportJson = (await exportRes.json()) as any;
    expect(exportJson.count).toBe(1);
    expect(exportJson.concat_txt).toContain("ast_v2.png");

    const pairReq = await fetch(`${daemon.baseUrl}/api/pairing/request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(pairReq.status).toBe(200);
    const { requestId, code } = (await pairReq.json()) as { requestId: string; code: string };
    expect(code).toHaveLength(6);
    expect(requestId).toHaveLength(32);

    const preClaim = await fetch(`${daemon.baseUrl}/api/pairing/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, code }),
    });
    expect(preClaim.status).toBe(202);
    const preClaimJson = (await preClaim.json()) as any;
    expect(preClaimJson.approved).toBe(false);
    expect(preClaimJson.token).toBeUndefined();

    const badApprove = await fetch(`${daemon.baseUrl}/api/pairing/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "000000" }),
    });
    expect(badApprove.status).toBe(400);

    const okApprove = await fetch(`${daemon.baseUrl}/api/pairing/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(okApprove.status).toBe(200);
    const okApproveJson = (await okApprove.json()) as any;
    expect(okApproveJson.approved).toBe(true);
    expect(okApproveJson.token).toBeUndefined();

    const badClaim = await fetch(`${daemon.baseUrl}/api/pairing/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "wrong-id", code }),
    });
    expect(badClaim.status).toBe(403);

    const okClaim = await fetch(`${daemon.baseUrl}/api/pairing/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, code }),
    });
    expect(okClaim.status).toBe(200);
    const okClaimJson = (await okClaim.json()) as { token: string };
    expect(okClaimJson.token).toBe(config.token);

    const replayClaim = await fetch(`${daemon.baseUrl}/api/pairing/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, code }),
    });
    expect(replayClaim.status).toBe(403);
  });
});
