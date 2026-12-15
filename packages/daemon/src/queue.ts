import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  estimateCredits,
  type AssetRecord,
  type FlowAdapterConfig,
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
        error_code: "INTERRUPTED_DURING_SUBMIT",
        error_message:
          "Daemon stopped during submission. Marked uncertain to prevent double billing. Use Reconcile to check Flow history.",
      });
    }
    this.tick();
  }

  enqueue(input: FlowGenerateInput): { job?: JobRecord; dryRunResult?: Record<string, unknown> } {
    const estimated = estimateCredits(input.mode, input.model);

    if (input.dry_run) {
      return {
        dryRunResult: {
          dry_run: true,
          mode: input.mode,
          model: input.model,
          aspect_ratio: input.aspect_ratio,
          estimated_credits: estimated,
          no_spend_guard: this.config.noSpend,
          blocked_by_guard: this.config.noSpend && estimated > 0,
        },
      };
    }

    if (this.config.noSpend && estimated > 0) {
      const err = new Error(
        `Blocked by --no-spend guard: '${input.mode}' (${input.model}) costs ~${estimated} credits. Disable no-spend or use mode='image'.`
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

    const now = new Date().toISOString();
    const job: JobRecord = {
      id: `job_${crypto.randomBytes(6).toString("hex")}`,
      mode: input.mode,
      prompt: input.prompt,
      model: input.model,
      aspect_ratio: input.aspect_ratio,
      reference_images: input.reference_images,
      tags: input.tags,
      status: "queued",
      progress: 0,
      estimated_credits: estimated,
      asset_ids: [],
      created_at: now,
      updated_at: now,
    };

    this.store.insertJob(job);
    this.emitUpdate(job);
    this.tick();
    return { job };
  }

  cancel(jobId: string): JobRecord | undefined {
    const job = this.store.getJob(jobId);
    if (!job) return undefined;
    if (["done", "failed", "cancelled"].includes(job.status)) return job;
    const updated = this.store.updateJob(jobId, {
      status: "cancelled",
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
        error_code: undefined,
        error_message: undefined,
      })!;
      this.emitUpdate(updated);
      this.tick();
      return updated;
    }
    return job;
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
            error_code: err?.code || "WORKER_ERROR",
            error_message: err?.message || String(err),
          });
          this.emitUpdate(updated);
        }
      }
    }
  }

  private resolveReferenceImages(
    refs: string[]
  ): Array<{ mimeType: string; base64: string; name: string }> {
    const out: Array<{ mimeType: string; base64: string; name: string }> = [];
    for (const ref of refs) {
      let filePath = ref;
      const asset = this.store.getAsset(ref);
      if (asset) filePath = asset.file_path;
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
        mimeType,
        base64: buf.toString("base64"),
        name: path.basename(filePath),
      });
    }
    return out;
  }

  private async runSubmission(job: JobRecord): Promise<void> {
    const adapter = this.getAdapter();
    const endpoint = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
    if (adapter.driverMode !== "dom" && (!adapter.configured || !endpoint)) {
      const updated = this.store.updateJob(job.id, {
        status: "failed",
        error_code: "NEEDS_CALIBRATION",
        error_message: `No '${job.mode}' endpoint calibrated yet. Open flow.google.com, start capture in the FlowBridge extension popup, trigger one ${job.mode} generation manually, then click Apply Adapter in ${this.getPublicBaseUrl()}.`,
      });
      this.emitUpdate(updated);
      return;
    }

    const referenceBlobs = this.resolveReferenceImages(job.reference_images);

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
        },
        60_000
      );
    } catch (err: any) {
      const ambiguous =
        job.estimated_credits > 0 &&
        (err?.code === "RPC_TIMEOUT" || err?.code === "EXTENSION_DISCONNECTED");
      const updated = this.store.updateJob(job.id, {
        status: ambiguous ? "uncertain" : "failed",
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
        remote_job_id: result.remoteJobId,
        remote_project_id: result.remoteProjectId,
      })!;
      this.emitUpdate(polling);
      await this.runPolling(polling);
      return;
    }

    const failed = this.store.updateJob(job.id, {
      status: "failed",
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
        await this.downloadMediaList(current, pollRes.mediaUrls);
        return;
      }

      if (pollRes.state === "failed") {
        const failed = this.store.updateJob(job.id, {
          status: "failed",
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
    for (const item of items) {
      const assetId = `ast_${crypto.randomBytes(6).toString("hex")}`;
      const ext = extFromMime(item.mimeType, job.mode);
      const filePath = path.join(this.config.assetsDir, `${assetId}${ext}`);
      const partPath = `${filePath}.part`;

      fs.writeFileSync(partPath, Buffer.from(item.base64, "base64"));
      fs.renameSync(partPath, filePath);

      const asset: AssetRecord = {
        id: assetId,
        job_id: job.id,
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
      asset_ids: assetIds,
    });
    this.emitUpdate(done);
  }

  private async downloadMediaList(job: JobRecord, urls: string[]): Promise<void> {
    const downloading = this.store.updateJob(job.id, { status: "downloading", progress: 92 })!;
    this.emitUpdate(downloading);

    const assetIds: string[] = [];
    for (const url of urls) {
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
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`Failed to download media (${resp.status}) from ${url}`);
        mimeType = resp.headers.get("content-type") || (job.mode === "video" ? "video/mp4" : "image/png");
        buffer = Buffer.from(await resp.arrayBuffer());
      }

      const ext = extFromMime(mimeType, job.mode);
      const filePath = path.join(this.config.assetsDir, `${assetId}${ext}`);
      const partPath = `${filePath}.part`;
      fs.writeFileSync(partPath, buffer);
      fs.renameSync(partPath, filePath);

      const asset: AssetRecord = {
        id: assetId,
        job_id: job.id,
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
      asset_ids: assetIds,
    });
    this.emitUpdate(done);
  }
}
