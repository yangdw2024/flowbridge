import { describe, expect, it } from "vitest";
import {
  BridgeEventSchema,
  FlowAdapterConfigSchema,
  FlowGenerateInputSchema,
  estimateCredits,
} from "../packages/protocol/src/index.js";

describe("protocol schemas & credit estimation", () => {
  it("applies defaults for minimal FlowGenerateInput", () => {
    const parsed = FlowGenerateInputSchema.parse({
      mode: "image",
      prompt: "A minimalist ceramic teapot on oak wood",
    });
    expect(parsed.model).toBe("auto");
    expect(parsed.aspect_ratio).toBe("16:9");
    expect(parsed.wait).toBe(true);
    expect(parsed.dry_run).toBe(false);
    expect(parsed.reference_images).toEqual([]);
  });

  it("rejects empty prompt and invalid aspect ratio", () => {
    expect(() => FlowGenerateInputSchema.parse({ mode: "image", prompt: "" })).toThrow();
    expect(() =>
      FlowGenerateInputSchema.parse({ mode: "video", prompt: "ok", aspect_ratio: "4:3" })
    ).toThrow();
  });

  it("estimates 0 credits for images and positive credits for video models", () => {
    expect(estimateCredits("image", "auto")).toBe(0);
    expect(estimateCredits("image", "imagen")).toBe(0);
    expect(estimateCredits("video", "auto")).toBe(20);
    expect(estimateCredits("video", "veo-3.1-fast")).toBe(20);
    expect(estimateCredits("video", "veo-3.1-quality")).toBe(100);
  });

  it("validates default FlowAdapterConfig and bridge events", () => {
    const adapter = FlowAdapterConfigSchema.parse({});
    expect(adapter.configured).toBe(false);
    expect(adapter.recaptchaAction).toBe("VIDEO_GENERATION");

    const hello = BridgeEventSchema.parse({ type: "hello", extensionVersion: "0.1.0" });
    expect(hello.type).toBe("hello");
  });
});
