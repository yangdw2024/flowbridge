import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FlowAdapterConfigSchema, FlowGenerateInputSchema } from "../packages/protocol/src/index.js";
import { loadOrCreateConfig } from "../packages/daemon/src/config.js";
import { createStateStore } from "../packages/daemon/src/store.js";
import { ExtensionBridge } from "../packages/daemon/src/bridge.js";
import { JobQueue } from "../packages/daemon/src/queue.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock on Windows
    }
  }
});

describe("StateStore & JobQueue anti-overspend guarantees", () => {
  it("uses node:sqlite on Node >= 22.5 and recovers interrupted submitting jobs to uncertain without retry", async () => {
    const homeDir = makeTempHome();
    const config = loadOrCreateConfig({ homeDir, port: 0 });
    const store1 = await createStateStore(config.dbPath);

    expect(store1.backend).toBe("node:sqlite");

    const now = new Date().toISOString();
    store1.insertJob({
      id: "job_crash_001",
      mode: "video",
      prompt: "Slow drone flyover above misty mountains",
      model: "veo-3.1-fast",
      aspect_ratio: "16:9",
      reference_images: [],
      tags: [],
      status: "submitting",
      progress: 10,
      estimated_credits: 20,
      asset_ids: [],
      created_at: now,
      updated_at: now,
    });
    store1.close();

    const store2 = await createStateStore(config.dbPath);
    const bridge = new ExtensionBridge();
    const adapter = FlowAdapterConfigSchema.parse({});
    const queue = new JobQueue(config, store2, bridge, () => adapter, () => "http://127.0.0.1:18765");
    queue.recoverOnStartup();

    const recovered = store2.getJob("job_crash_001");
    expect(recovered?.status).toBe("uncertain");
    expect(recovered?.error_code).toBe("INTERRUPTED_DURING_SUBMIT");
    store2.close();
  });

  it("blocks credit-spending video jobs when --no-spend is enabled while allowing dry_run and images", async () => {
    const homeDir = makeTempHome();
    const config = loadOrCreateConfig({ homeDir, port: 0, noSpend: true });
    const store = await createStateStore(config.dbPath);
    const bridge = new ExtensionBridge();
    const adapter = FlowAdapterConfigSchema.parse({});
    const queue = new JobQueue(config, store, bridge, () => adapter, () => "http://127.0.0.1:18765");

    const dry = queue.enqueue(
      FlowGenerateInputSchema.parse({ mode: "video", prompt: "Ocean waves", dry_run: true })
    );
    expect(dry.dryRunResult?.estimated_credits).toBe(20);
    expect(dry.dryRunResult?.blocked_by_guard).toBe(true);
    expect(store.listJobs()).toHaveLength(0);

    expect(() =>
      queue.enqueue(FlowGenerateInputSchema.parse({ mode: "video", prompt: "Ocean waves" }))
    ).toThrow(/no-spend/i);
    expect(store.listJobs()).toHaveLength(0);

    const imgRes = queue.enqueue(FlowGenerateInputSchema.parse({ mode: "image", prompt: "Red apple" }));
    expect(imgRes.job).toBeDefined();
    const waited = await queue.waitForJob(imgRes.job!.id, 5);
    expect(waited.job.status).toBe("failed");
    expect(waited.job.error_code).toBe("NEEDS_CALIBRATION");
    store.close();
  });

  it("enforces maxCreditsPerJob limit", async () => {
    const homeDir = makeTempHome();
    const config = loadOrCreateConfig({ homeDir, port: 0, noSpend: false, maxCreditsPerJob: 50 });
    const store = await createStateStore(config.dbPath);
    const bridge = new ExtensionBridge();
    const queue = new JobQueue(
      config,
      store,
      bridge,
      () => FlowAdapterConfigSchema.parse({}),
      () => "http://127.0.0.1:18765"
    );

    expect(() =>
      queue.enqueue(
        FlowGenerateInputSchema.parse({
          mode: "video",
          model: "veo-3.1-quality",
          prompt: "High cost shot",
        })
      )
    ).toThrow(/exceeds maxCreditsPerJob/i);
    store.close();
  });
});
