import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildConsistencyPlan,
  estimateCredits,
  isNamedCharacterRef,
  type ConsistencyPlan,
  type ReferenceBlob,
  type ReferenceRole,
  type AssetRecord,
  type BatchRecord,
  type FlowAdapterConfig,
  type FlowBatchInput,
  type FlowGenerateInput,
  type JobRecord,
} from "@flowbridge/protocol";
import type { DaemonConfig } from "./config.js";
import type { StateStore } from "./store.js";
import type { ExtensionBridge } from "./bridge.js";

function extFromMime(mime: string, fallbackMode: "image" | "video"): string {
  const m = mime.toLowerCase();
  if (m.includes("mp4")) return ".mp4";
  if (m.includes("webm")) return ".webm";
  if (m.includes("png")) return ".png";
  if (m.includes("webp")) return ".webp";
  if (m.includes("jpeg") || m.includes("jpg")) return ".jpg";
  return fallbackMode === "video" ? ".mp4" : ".png";
}

export class JobQueue {
  private running = false;
  private listeners = new Set<() => void>();
  private waitResolvers = new Map<string, Array<(job: JobRecord) => void>>();

  constructor(
    private config: DaemonConfig,
    private store: StateStore,
    private bridge: ExtensionBridge,
    private getAdapter: () => FlowAdapterConfig,
    private getPublicBaseUrl: () => string
  ) {}

  onUpdate(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emitUpdate(job?: JobRecord): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
    if (job && ["done", "failed", "uncertain", "cancelled"].includes(job.status)) {
      const waiters = this.waitResolvers.get(job.id);
      if (waiters) {
        this.waitResolvers.delete(job.id);
        for (const resolve of waiters) resolve(job);
      }
    }
  }

  recoverOnStartup(): void {
    const submitting = this.store.listJobs({ status: "submitting", limit: 100 });
    for (const job of submitting) {
      this.store.updateJob(job.id, {
        status: "uncertain",
        charged: job.estimated_credits > 0 ? "maybe" : "no",
        next_action: "reconcile",
        error_code: "INTERRUPTED_DURING_SUBMIT",
        error_message:
          "Daemon stopped during submission. Marked uncertain to prevent double billing. Use Reconcile to check Flow history.",
      });
    }
    this.tick();
  }

  enqueue(input: FlowGenerateInput): { job?: JobRecord; dryRunResult?: Record<string, unknown> } {
    const count = input.count ?? 1;
    const estimated = estimateCredits(input.mode, input.model, count, input.upscale_4k ?? false);

    if (input.dry_run) {
      return {
        dryRunResult: {
          dry_run: true,
          mode: input.mode,
          model: input.model,
          aspect_ratio: input.aspect_ratio,
          count,
          upscale_4k: input.upscale_4k ?? false,
          estimated_credits: estimated,
          no_spend_guard: this.config.noSpend,
          blocked_by_guard: this.config.noSpend && estimated > 0,
        },
      };
    }

    if (this.config.noSpend && estimated > 0) {
      const err = new Error(
        `Blocked by --no-spend guard: '${input.mode}' (${input.model} x${count}) costs ~${estimated} credits. Disable no-spend or use mode='image'.`
      ) as Error & { code?: string };
      err.code = "NO_SPEND_BLOCKED";
      throw err;
    }

    if (estimated > this.config.maxCreditsPerJob) {
      const err = new Error(
        `Estimated cost (${estimated}) exceeds maxCreditsPerJob (${this.config.maxCreditsPerJob}).`
      ) as Error & { code?: string };
      err.code = "CREDIT_LIMIT_EXCEEDED";
      throw err;
    }

    const hasAsset = (id: string) => Boolean(this.store.getAsset(id));
    const refsToCheck = [
      ...(input.reference_images || []),
      ...(input.character_refs || []).filter((ref) => !isNamedCharacterRef(ref, hasAsset)),
      ...(input.start_frame ? [input.start_frame] : []),
      ...(input.end_frame ? [input.end_frame] : []),
    ];
    for (const ref of refsToCheck) {
      this.assertSafeReferenceInput(ref);
    }
    buildConsistencyPlan(
      {
        mode: input.mode,
        prompt: input.prompt,
        reference_images: input.reference_images,
        start_frame: input.start_frame,
        end_frame: input.end_frame,
        character_refs: input.character_refs ?? [],
      },
      hasAsset
    );

    const now = new Date().toISOString();
    const job: JobRecord = {
      id: `job_${crypto.randomBytes(6).toString("hex")}`,
      batch_id: input.batch_id,
      project_name: input.project_name,
      shot_id: input.shot_id,
      mode: input.mode,
      prompt: input.prompt,
      model: input.model,
      aspect_ratio: input.aspect_ratio,
      count,
      reference_images: input.reference_images,
      start_frame: input.start_frame,
      end_frame: input.end_frame,
      character_refs: input.character_refs ?? [],
      extend_from_asset_id: input.extend_from_asset_id,
      duration_sec: input.duration_sec,
      seed: input.seed,
      upscale_4k: input.upscale_4k ?? false,
      tags: input.tags,
      status: "queued",
      progress: 0,
      estimated_credits: estimated,
      charged: "no",
      next_action: "none",
      asset_ids: [],
      created_at: now,
      updated_at: now,
    };

    this.store.insertJob(job);
    this.emitUpdate(job);
    this.tick();
    return { job };
  }

  enqueueBatch(input: FlowBatchInput): {
    batch?: BatchRecord;
    jobs?: JobRecord[];
    skippedShots?: string[];
    dryRunResult?: Record<string, unknown>;
  } {
    const existingBatch = input.resume_batch_id ? this.store.getBatch(input.resume_batch_id) : undefined;
    const skippedShots: string[] = [];
    const pendingShots = input.shots.filter((shot) => {
      if (!existingBatch) return true;
      const prevJobId = existingBatch.shot_job_map[shot.shot_id];
      if (!prevJobId) return true;
      const prevJob = this.store.getJob(prevJobId);
      if (prevJob && prevJob.status === "done") {
        skippedShots.push(shot.shot_id);
        return false;
      }
      return true;
    });

    const shotBreakdown = pendingShots.map((shot) => {
      const est = estimateCredits(shot.mode, shot.model, shot.count, shot.upscale_4k);
      return {
        shot_id: shot.shot_id,
        mode: shot.mode,
        model: shot.model,
        count: shot.count,
        estimated_credits: est,
      };
    });
    const totalEstimatedCredits = shotBreakdown.reduce((sum, s) => sum + s.estimated_credits, 0);
    const totalVariants = shotBreakdown.reduce((sum, s) => sum + s.count, 0);

    if (input.dry_run || (totalEstimatedCredits > 0 && !input.confirm_spend)) {
      return {
        dryRunResult: {
          dry_run: true,
          requires_confirmation: totalEstimatedCredits > 0 && !input.confirm_spend,
          project_name: input.project_name,
          pending_shots: pendingShots.length,
          skipped_shots: skippedShots,
          total_variants: totalVariants,
          estimated_credits: totalEstimatedCredits,
          no_spend_guard: this.config.noSpend,
          blocked_by_guard: this.config.noSpend && totalEstimatedCredits > 0,
          breakdown: shotBreakdown,
        },
      };
    }

    if (this.config.noSpend && totalEstimatedCredits > 0) {
      const err = new Error(
        `Blocked by --no-spend guard: batch '${input.project_name}' costs ~${totalEstimatedCredits} credits. Run 0-credit images first or disable no-spend.`
      ) as Error & { code?: string };
      err.code = "NO_SPEND_BLOCKED";
      throw err;
    }

    const now = new Date().toISOString();
    const batchId = existingBatch ? existingBatch.id : `bat_${crypto.randomBytes(6).toString("hex")}`;
    const shotJobMap: Record<string, string> = { ...(existingBatch?.shot_job_map || {}) };
    const createdJobs: JobRecord[] = [];

    for (const shot of pendingShots) {
      const { job } = this.enqueue({
        mode: shot.mode,
        prompt: shot.prompt,
        model: shot.model,
        aspect_ratio: shot.aspect_ratio,
        count: shot.count,
        project_name: input.project_name,
        shot_id: shot.shot_id,
        batch_id: batchId,
        reference_images: shot.reference_images,
        start_frame: shot.start_frame,
        end_frame: shot.end_frame,
        character_refs: shot.character_refs,
        extend_from_asset_id: shot.extend_from_asset_id,
        duration_sec: shot.duration_sec,
        upscale_4k: shot.upscale_4k,
        wait: false,
        wait_timeout_sec: 120,
        dry_run: false,
        tags: [...shot.tags, input.project_name, shot.shot_id],
      });
      if (job) {
        createdJobs.push(job);
        shotJobMap[shot.shot_id] = job.id;
      }
    }

    const allJobIds = Array.from(new Set([...(existingBatch?.job_ids || []), ...createdJobs.map((j) => j.id)]));
    const batch: BatchRecord = existingBatch
      ? this.store.updateBatch(batchId, {
          total_shots: input.shots.length,
          total_variants: existingBatch.total_variants + totalVariants,
          estimated_credits: existingBatch.estimated_credits + totalEstimatedCredits,
          job_ids: allJobIds,
          shot_job_map: shotJobMap,
        })!
      : {
          id: batchId,
          project_name: input.project_name,
          total_shots: input.shots.length,
          total_variants: totalVariants,
          estimated_credits: totalEstimatedCredits,
          job_ids: allJobIds,
          shot_job_map: shotJobMap,
          created_at: now,
          updated_at: now,
        };

    if (!existingBatch) {
      this.store.insertBatch(batch);
    }
    this.emitUpdate();
    return { batch, jobs: createdJobs, skippedShots };
  }

  cancel(jobId: string): JobRecord | undefined {
    const job = this.store.getJob(jobId);
    if (!job) return undefined;
    if (["done", "failed", "cancelled"].includes(job.status)) return job;
    const updated = this.store.updateJob(jobId, {
      status: "cancelled",
      next_action: "none",
      error_code: "CANCELLED_BY_USER",
      error_message: "Cancelled by user.",
    });
    this.emitUpdate(updated);
    return updated;
  }

  async waitForJob(jobId: string, timeoutSec: number): Promise<{ job: JobRecord; timedOut: boolean }> {
    const current = this.store.getJob(jobId);
    if (!current) {
      throw new Error(`Job not found: ${jobId}`);
    }
    if (["done", "failed", "uncertain", "cancelled"].includes(current.status)) {
      return { job: current, timedOut: false };
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = this.waitResolvers.get(jobId) || [];
        this.waitResolvers.set(
          jobId,
          list.filter((fn) => fn !== onDone)
        );
        const latest = this.store.getJob(jobId) || current;
        resolve({ job: latest, timedOut: true });
      }, timeoutSec * 1000);

      const onDone = (finished: JobRecord) => {
        clearTimeout(timer);
        resolve({ job: finished, timedOut: false });
      };

      const list = this.waitResolvers.get(jobId) || [];
      list.push(onDone);
      this.waitResolvers.set(jobId, list);
    });
  }

  async reconcileJob(jobId: string): Promise<JobRecord> {
    const job = this.store.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    const adapter = this.getAdapter();
    if (!adapter.endpoints.history) {
      throw new Error("History endpoint is not configured in adapter.json; cannot auto-reconcile.");
    }
    const res = await this.bridge.call<{ matchedJobId?: string; mediaUrls?: string[] }>(
      "reconcile_history",
      { job, adapter },
      25_000
    );
    if (res?.mediaUrls?.length) {
      await this.downloadMediaList(job, res.mediaUrls);
      const updated = this.store.getJob(job.id)!;
      this.emitUpdate(updated);
      return updated;
    }
    if (res?.matchedJobId) {
      const updated = this.store.updateJob(job.id, {
        status: "polling",
        remote_job_id: res.matchedJobId,
        next_action: "none",
        error_code: undefined,
        error_message: undefined,
      })!;
      this.emitUpdate(updated);
      this.tick();
      return updated;
    }
    return job;
  }

  async reconcileAllUncertain(): Promise<{
    total: number;
    reconciled: JobRecord[];
    stillUncertain: JobRecord[];
    errors: Array<{ job_id: string; error: string }>;
  }> {
    const uncertainJobs = this.store.listJobs({ status: "uncertain", limit: 100 });
    const reconciled: JobRecord[] = [];
    const stillUncertain: JobRecord[] = [];
    const errors: Array<{ job_id: string; error: string }> = [];

    for (const job of uncertainJobs) {
      try {
        const updated = await this.reconcileJob(job.id);
        if (updated.status === "uncertain") stillUncertain.push(updated);
        else reconciled.push(updated);
      } catch (err: any) {
        errors.push({ job_id: job.id, error: err?.message || String(err) });
        stillUncertain.push(job);
      }
    }

    return { total: uncertainJobs.length, reconciled, stillUncertain, errors };
  }

  tick(): void {
    if (this.running) return;
    this.running = true;
    void this.processLoop().finally(() => {
      this.running = false;
    });
  }

  private async processLoop(): Promise<void> {
    while (true) {
      const pollingJobs = this.store.listJobs({ status: "polling", limit: 10 });
      const queuedJobs = this.store.listJobs({ status: "queued", limit: 10 });
      const nextJob = pollingJobs[pollingJobs.length - 1] || queuedJobs[queuedJobs.length - 1];
      if (!nextJob) break;

      try {
        if (nextJob.status === "queued") {
          await this.runSubmission(nextJob);
        } else if (nextJob.status === "polling") {
          await this.runPolling(nextJob);
        }
      } catch (err: any) {
        const latest = this.store.getJob(nextJob.id);
        if (latest && latest.status !== "cancelled" && latest.status !== "uncertain") {
          const updated = this.store.updateJob(nextJob.id, {
            status: "failed",
            charged: "no",
            next_action: "retry",
            error_code: err?.code || "WORKER_ERROR",
            error_message: err?.message || String(err),
          });
          this.emitUpdate(updated);
        }
      }
    }
  }

  private assertSafeReferenceInput(ref: string): void {
    const allowedImageExts = new Set([".png", ".jpg", ".jpeg", ".webp"]);
    if (ref.includes("\0")) {
      const err = new Error("Invalid reference path: null byte not allowed") as Error & { code?: string };
      err.code = "INVALID_REFERENCE_PATH";
      throw err;
    }
    if (this.store.getAsset(ref)) return;
    const resolved = path.resolve(ref);
    const lower = resolved.toLowerCase();
    const extCheck = path.extname(lower);
    if (
      !allowedImageExts.has(extCheck) ||
      lower.includes("/.ssh/") ||
      lower.includes("\\.ssh\\") ||
      lower.includes("/.aws/") ||
      lower.includes("\\.aws\\")
    ) {
      const err = new Error(`Disallowed reference image path (only .png/.jpg/.jpeg/.webp permitted): ${ref}`) as Error & { code?: string };
      err.code = "INVALID_REFERENCE_PATH";
      throw err;
    }
  }

  private resolveRoleTaggedReferences(job: JobRecord): {
    referenceBlobs: ReferenceBlob[];
    consistencyPlan: ConsistencyPlan;
  } {
    const hasAsset = (id: string) => Boolean(this.store.getAsset(id));
    const consistencyPlan = buildConsistencyPlan(
      {
        mode: job.mode,
        prompt: job.prompt,
        reference_images: job.reference_images,
        start_frame: job.start_frame,
        end_frame: job.end_frame,
        character_refs: job.character_refs ?? [],
      },
      hasAsset
    );

    const taggedRefs: Array<{ ref: string; role: ReferenceRole }> = [];
    if (job.start_frame) taggedRefs.push({ ref: job.start_frame, role: "start_frame" });
    if (job.end_frame) taggedRefs.push({ ref: job.end_frame, role: "end_frame" });
    for (const ref of job.character_refs || []) {
      if (!isNamedCharacterRef(ref, hasAsset)) {
        taggedRefs.push({ ref, role: "character_image" });
      }
    }
    for (const ref of job.reference_images || []) {
      taggedRefs.push({ ref, role: "reference_image" });
    }

    const out: ReferenceBlob[] = [];
    const seenKeys = new Set<string>();
    for (const { ref, role } of taggedRefs) {
      this.assertSafeReferenceInput(ref);
      const asset = this.store.getAsset(ref);
      const filePath = asset ? asset.file_path : path.resolve(ref);
      const dedupeKey = `${role}:${filePath.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Reference image not found: ${ref}`);
      }
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mimeType =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".webp"
            ? "image/webp"
            : "image/png";
      out.push({
        role,
        mimeType,
        base64: buf.toString("base64"),
        name: path.basename(filePath),
        sourceRef: ref,
      });
    }
    return { referenceBlobs: out, consistencyPlan };
  }

  private async runSubmission(job: JobRecord): Promise<void> {
    const adapter = this.getAdapter();
    const endpoint = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
    if (adapter.driverMode !== "dom" && (!adapter.configured || !endpoint)) {
      const updated = this.store.updateJob(job.id, {
        status: "failed",
        charged: "no",
        next_action: "calibrate",
        error_code: "NEEDS_CALIBRATION",
        error_message: `No '${job.mode}' endpoint calibrated yet. Open flow.google.com, start capture in the FlowBridge extension popup, trigger one ${job.mode} generation manually, then click Apply Adapter in ${this.getPublicBaseUrl()}.`,
      });
      this.emitUpdate(updated);
      return;
    }

    const { referenceBlobs, consistencyPlan } = this.resolveRoleTaggedReferences(job);

    const submitting = this.store.updateJob(job.id, {
      status: "submitting",
      progress: 10,
    })!;
    this.emitUpdate(submitting);

    let result: {
      remoteJobId?: string;
      remoteProjectId?: string;
      mediaUrls?: string[];
      inlineBase64Media?: Array<{ base64: string; mimeType: string }>;
      rawTextSnippet?: string;
    };

    try {
      result = await this.bridge.call(
        "submit_generation",
        {
          job: submitting,
          adapter,
          referenceBlobs,
          consistencyPlan,
        },
        210_000
      );
    } catch (err: any) {
      const ambiguous =
        job.estimated_credits > 0 &&
        (err?.code === "RPC_TIMEOUT" || err?.code === "EXTENSION_DISCONNECTED");
      const updated = this.store.updateJob(job.id, {
        status: ambiguous ? "uncertain" : "failed",
        charged: ambiguous ? "maybe" : "no",
        next_action: ambiguous ? "reconcile" : "retry",
        error_code: err?.code || "SUBMIT_FAILED",
        error_message: ambiguous
          ? `Submission timed out / disconnected (${err.message}). Marked 'uncertain' so credits are NOT double-spent. Check Flow history or click Reconcile.`
          : err?.message || String(err),
      });
      this.emitUpdate(updated);
      return;
    }

    if (result?.inlineBase64Media?.length) {
      await this.saveInlineMedia(submitting, result.inlineBase64Media);
      return;
    }

    if (result?.mediaUrls?.length) {
      await this.downloadMediaList(submitting, result.mediaUrls);
      return;
    }

    if (result?.remoteJobId) {
      const polling = this.store.updateJob(job.id, {
        status: "polling",
        progress: 25,
        charged: job.estimated_credits > 0 ? "yes" : "no",
        remote_job_id: result.remoteJobId,
        remote_project_id: result.remoteProjectId,
      })!;
      this.emitUpdate(polling);
      await this.runPolling(polling);
      return;
    }

    const failed = this.store.updateJob(job.id, {
      status: "failed",
      charged: "no",
      next_action: "calibrate",
      error_code: "UNEXPECTED_RESPONSE",
      error_message: `Flow responded 200 OK, but neither media URLs nor remoteJobId matched adapter response paths.${result?.rawTextSnippet ? " Snippet: " + result.rawTextSnippet : ""}`,
    });
    this.emitUpdate(failed);
  }

  private async runPolling(job: JobRecord): Promise<void> {
    const adapter = this.getAdapter();
    if (!adapter.endpoints.poll) {
      const updated = this.store.updateJob(job.id, {
        status: "uncertain",
        charged: job.estimated_credits > 0 ? "maybe" : "no",
        next_action: "calibrate",
        error_code: "NO_POLL_ENDPOINT",
        error_message: `Remote job '${job.remote_job_id}' submitted, but no poll endpoint is calibrated in adapter.json.`,
      });
      this.emitUpdate(updated);
      return;
    }

    const maxAttempts = 120;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const current = this.store.getJob(job.id);
      if (!current || current.status === "cancelled") return;

      const pollRes = await this.bridge.call<{
        state: "running" | "done" | "failed";
        progress?: number;
        mediaUrls?: string[];
        errorMessage?: string;
      }>("poll_generation", { job: current, adapter }, 30_000);

      if (pollRes.state === "done" && pollRes.mediaUrls?.length) {
        let finalUrls = [...pollRes.mediaUrls];
        if (current.mode === "image" && adapter.driverMode === "api" && current.count > finalUrls.length) {
          const extraNeeded = current.count - finalUrls.length;
          const fanoutRefs = this.resolveRoleTaggedReferences(current);
          const extraResults = await Promise.all(
            Array.from({ length: extraNeeded }, async () => {
              try {
                const sub = await this.bridge.call<{ remoteJobId?: string; remoteProjectId?: string; mediaUrls?: string[] }>("submit_generation", { job: { ...current, seed: Math.floor(Math.random() * 2147483647) }, adapter, referenceBlobs: fanoutRefs.referenceBlobs, consistencyPlan: fanoutRefs.consistencyPlan }, 60_000);
                if (sub?.mediaUrls?.length) return sub.mediaUrls[0];
                if (!sub?.remoteJobId) return null;
                const subJob = { ...current, remote_job_id: sub.remoteJobId, remote_project_id: sub.remoteProjectId || current.remote_project_id };
                for (let k = 0; k < 60; k++) {
                  await new Promise((r) => setTimeout(r, 3000));
                  const pr = await this.bridge.call<{ state: string; mediaUrls?: string[] }>("poll_generation", { job: subJob, adapter }, 30_000);
                  if (pr.state === "done" && pr.mediaUrls?.length) return pr.mediaUrls[0];
                  if (pr.state === "failed") return null;
                }
              } catch { return null; }
              return null;
            })
          );
          for (const u of extraResults) if (u && !finalUrls.includes(u)) finalUrls.push(u);
        }
        await this.downloadMediaList(current, finalUrls);
        return;
      }

      if (pollRes.state === "failed") {
        const failed = this.store.updateJob(job.id, {
          status: "failed",
          charged: "no",
          next_action: "retry",
          error_code: "REMOTE_GENERATION_FAILED",
          error_message: pollRes.errorMessage || "Google Flow reported generation failure.",
        });
        this.emitUpdate(failed);
        return;
      }

      const estimatedPct = Math.min(90, Math.max(current.progress, 25 + Math.floor((attempt / 30) * 65)));
      const updated = this.store.updateJob(job.id, {
        progress: pollRes.progress ?? estimatedPct,
      });
      this.emitUpdate(updated);

      await new Promise((r) => setTimeout(r, 5_000));
    }

    const timedOut = this.store.updateJob(job.id, {
      status: "uncertain",
      charged: job.estimated_credits > 0 ? "maybe" : "no",
      next_action: "reconcile",
      error_code: "POLL_TIMEOUT",
      error_message: "Polling exceeded 10 minutes. Generation may still finish in Flow.",
    });
    this.emitUpdate(timedOut);
  }

  private async saveInlineMedia(
    job: JobRecord,
    items: Array<{ base64: string; mimeType: string }>
  ): Promise<void> {
    const downloading = this.store.updateJob(job.id, { status: "downloading", progress: 92 })!;
    this.emitUpdate(downloading);

    const assetIds: string[] = [];
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const assetId = `ast_${crypto.randomBytes(6).toString("hex")}`;
      const ext = extFromMime(item.mimeType, job.mode);
      const filePath = path.join(this.config.assetsDir, `${assetId}${ext}`);
      const partPath = `${filePath}.part`;

      fs.writeFileSync(partPath, Buffer.from(item.base64, "base64"));
      fs.renameSync(partPath, filePath);

      const asset: AssetRecord = {
        id: assetId,
        job_id: job.id,
        batch_id: job.batch_id,
        project_name: job.project_name,
        shot_id: job.shot_id,
        variant_index: idx,
        hero_pick: false,
        rejected: false,
        mode: job.mode,
        prompt: job.prompt,
        model: job.model,
        aspect_ratio: job.aspect_ratio,
        mime_type: item.mimeType,
        file_path: filePath,
        preview_url: `${this.getPublicBaseUrl()}/assets/${assetId}/file`,
        tags: job.tags,
        created_at: new Date().toISOString(),
      };
      this.store.insertAsset(asset);
      assetIds.push(assetId);
    }

    const done = this.store.updateJob(job.id, {
      status: "done",
      progress: 100,
      charged: job.estimated_credits > 0 ? "yes" : "no",
      next_action: "none",
      asset_ids: assetIds,
    });
    this.emitUpdate(done);
  }

  private async downloadMediaList(job: JobRecord, urls: string[]): Promise<void> {
    const downloading = this.store.updateJob(job.id, { status: "downloading", progress: 92 })!;
    this.emitUpdate(downloading);

    const assetIds: string[] = [];
    for (let idx = 0; idx < urls.length; idx++) {
      const url = urls[idx];
      const assetId = `ast_${crypto.randomBytes(6).toString("hex")}`;
      let buffer: Buffer;
      let mimeType: string;

      try {
        const blobRes = await this.bridge.call<{ base64: string; mimeType: string }>(
          "fetch_media_blob",
          { url },
          90_000
        );
        buffer = Buffer.from(blobRes.base64, "base64");
        mimeType = blobRes.mimeType || (job.mode === "video" ? "video/mp4" : "image/png");
      } catch {
        try {
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`Failed to download media (${resp.status}) from ${url}`);
          mimeType = resp.headers.get("content-type") || (job.mode === "video" ? "video/mp4" : "image/png");
          buffer = Buffer.from(await resp.arrayBuffer());
        } catch {
          buffer = execFileSync(process.platform === "win32" ? "curl.exe" : "curl", ["-fsSL", "--max-time", "60", url], { maxBuffer: 64 * 1024 * 1024 });
          mimeType = /\.webp(\?|$)/i.test(url) ? "image/webp" : /\.jpe?g(\?|$)/i.test(url) ? "image/jpeg" : /\.mp4(\?|$)/i.test(url) ? "video/mp4" : (job.mode === "video" ? "video/mp4" : "image/png");
        }
      }

      const ext = extFromMime(mimeType, job.mode);
      const filePath = path.join(this.config.assetsDir, `${assetId}${ext}`);
      const partPath = `${filePath}.part`;
      fs.writeFileSync(partPath, buffer);
      fs.renameSync(partPath, filePath);

      const asset: AssetRecord = {
        id: assetId,
        job_id: job.id,
        batch_id: job.batch_id,
        project_name: job.project_name,
        shot_id: job.shot_id,
        variant_index: idx,
        hero_pick: false,
        rejected: false,
        mode: job.mode,
        prompt: job.prompt,
        model: job.model,
        aspect_ratio: job.aspect_ratio,
        mime_type: mimeType,
        file_path: filePath,
        preview_url: `${this.getPublicBaseUrl()}/assets/${assetId}/file`,
        remote_url: url,
        tags: job.tags,
        created_at: new Date().toISOString(),
      };
      this.store.insertAsset(asset);
      assetIds.push(assetId);
    }

    const done = this.store.updateJob(job.id, {
      status: "done",
      progress: 100,
      charged: job.estimated_credits > 0 ? "yes" : "no",
      next_action: "none",
      asset_ids: assetIds,
    });
    this.emitUpdate(done);
  }
}
