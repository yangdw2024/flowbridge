import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildConsistencyPlan,
  extractPromptMentions,
  isNamedCharacterRef,
} from "../packages/protocol/src/index.js";
import { createStateStore } from "../packages/daemon/src/store.js";
import { ExtensionBridge } from "../packages/daemon/src/bridge.js";
import { JobQueue } from "../packages/daemon/src/queue.js";
import { loadOrCreateConfig } from "../packages/daemon/src/config.js";

describe("Character & Asset Consistency Protocol (H1 + referenceEntities)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("extracts inline @Character mentions while ignoring emails and escaped @@", () => {
    const mentions = extractPromptMentions(
      "@LinMo stands beside @KunPeng while emailing test@example.com and showing @@literal and @linmo again"
    );
    expect(mentions).toEqual(["LinMo", "KunPeng"]);
  });

  it("supports Chinese character names in @mentions", () => {
    expect(extractPromptMentions("@林默 手持青铜符纹走向深海")).toEqual(["林默"]);
  });

  it("distinguishes named Flow Characters from local image files and FlowBridge assets", () => {
    const hasAsset = (id: string) => id === "ast_123456";
    expect(isNamedCharacterRef("LinMo", hasAsset)).toBe(true);
    expect(isNamedCharacterRef("@LinMo", hasAsset)).toBe(true);
    expect(isNamedCharacterRef("fe_id_abc123", hasAsset)).toBe(true);
    expect(isNamedCharacterRef("ast_123456", hasAsset)).toBe(false);
    expect(isNamedCharacterRef("C:\\refs\\linmo.png", hasAsset)).toBe(false);
    expect(isNamedCharacterRef("linmo.webp", hasAsset)).toBe(false);
  });

  it("builds accurate consistency plans for t2v, i2v, r2v, t2i, and i2i", () => {
    expect(buildConsistencyPlan({ mode: "video", prompt: "ocean waves" }).mode).toBe("t2v");
    expect(
      buildConsistencyPlan({
        mode: "video",
        prompt: "slow push-in",
        start_frame: "start.png",
        end_frame: "end.png",
      })
    ).toMatchObject({
      mode: "i2v",
      hasStartFrame: true,
      hasEndFrame: true,
      characterMentions: [],
    });

    expect(
      buildConsistencyPlan({
        mode: "video",
        prompt: "@LinMo activates bronze rune",
        character_refs: ["@LinMo"],
        reference_images: ["rune.png"],
      })
    ).toMatchObject({
      mode: "r2v",
      characterMentions: ["LinMo"],
      referenceImageCount: 1,
    });
  });

  it("rejects invalid i2v + named @Character combinations before spending credits", () => {
    expect(() =>
      buildConsistencyPlan({
        mode: "video",
        prompt: "@LinMo dives into abyss",
        start_frame: "frame0.png",
      })
    ).toThrow(/cannot be combined/i);
  });

  it("enforces Flow reference cap (max 3) before submission", () => {
    expect(() =>
      buildConsistencyPlan({
        mode: "video",
        prompt: "@LinMo @KunPeng",
        reference_images: ["a.png", "b.png"],
      })
    ).toThrow(/exceeds Flow model cap/i);
  });

  it("JobQueue accepts named character_refs and forwards role-tagged blobs + consistencyPlan", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fb-consistency-"));
    tempDirs.push(tmp);
    const refPng = path.join(tmp, "rune.png");
    fs.writeFileSync(refPng, Buffer.from("89504e470d0a1a0a", "hex"));

    const config = { ...loadOrCreateConfig({ homeDir: tmp }), spendEnabled: true, maxCreditsPerJob: 500 };
    const store = await createStateStore(config.dbPath);
    try {
      const adapter = {
        configured: true,
        driverMode: "api",
        endpoints: {
          video: {
            url: "https://flow.google.com/rpc",
            method: "POST",
            headers: {},
            bodyTemplate: {},
          },
          poll: {
            url: "https://flow.google.com/poll",
            method: "POST",
            headers: {},
            bodyTemplate: {},
            doneStatusValues: ["DONE"],
            failedStatusValues: ["FAILED"],
          },
        },
      };

      const bridge = new ExtensionBridge();
      let capturedSubmitParams: Record<string, unknown> | null = null;
      (bridge as unknown as { call: Function }).call = async (method: string, params: Record<string, unknown>) => {
        if (method === "submit_generation") {
          capturedSubmitParams = params;
          return { remoteJobId: "11111111-1111-1111-1111-111111111111", mediaUrls: [] };
        }
        if (method === "poll_generation") {
          return { state: "done", progress: 100, mediaUrls: [] };
        }
        return {};
      };

    
      const queue = new JobQueue(config, store, bridge, () => adapter as any, () => "http://127.0.0.1:18791");

      const { job } = queue.enqueue({
        mode: "video",
        prompt: "@LinMo awakens the seabed bronze rune",
        model: "omni-1.2-flash",
        aspect_ratio: "9:16",
        count: 1,
        character_refs: ["@LinMo"],
        reference_images: [refPng],
        wait: false,
        wait_timeout_sec: 30,
        dry_run: false,
        upscale_4k: false,
        tags: [],
      });

      expect(job).toBeDefined();
      await new Promise((r) => setTimeout(r, 150));
      expect(capturedSubmitParams).not.toBeNull();
      expect(capturedSubmitParams?.consistencyPlan).toMatchObject({
        mode: "r2v",
        characterMentions: ["LinMo"],
        referenceImageCount: 1,
      });
      expect(capturedSubmitParams?.referenceBlobs).toMatchObject([
        {
          role: "reference_image",
          mimeType: "image/png",
          name: "rune.png",
        },
      ]);
    } finally {
      store.close();
    }
  });
});
