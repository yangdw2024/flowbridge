import { z } from "zod";

export const GenerateModeSchema = z.enum(["image", "video"]);
export type GenerateMode = z.infer<typeof GenerateModeSchema>;

export const AspectRatioSchema = z.enum(["16:9", "9:16", "1:1"]);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const ModelPresetSchema = z.enum([
  "auto",
  "imagen",
  "nano-banana",
  "veo-3.1-fast",
  "veo-3.1-quality",
]);
export type ModelPreset = z.infer<typeof ModelPresetSchema>;

export const JobStatusSchema = z.enum([
  "queued",
  "submitting",
  "polling",
  "downloading",
  "done",
  "failed",
  "uncertain",
  "cancelled",
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const FlowGenerateInputSchema = z.object({
  mode: GenerateModeSchema,
  prompt: z.string().min(1, "prompt cannot be empty"),
  model: ModelPresetSchema.default("auto"),
  aspect_ratio: AspectRatioSchema.default("16:9"),
  reference_images: z.array(z.string()).default([]),
  wait: z.boolean().default(true),
  wait_timeout_sec: z.number().int().min(5).max(600).default(120),
  dry_run: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
});
export type FlowGenerateInput = z.infer<typeof FlowGenerateInputSchema>;

export const AssetRecordSchema = z.object({
  id: z.string(),
  job_id: z.string(),
  mode: GenerateModeSchema,
  prompt: z.string(),
  model: z.string(),
  aspect_ratio: z.string(),
  mime_type: z.string(),
  file_path: z.string(),
  preview_url: z.string(),
  remote_url: z.string().optional(),
  tags: z.array(z.string()).default([]),
  created_at: z.string(),
});
export type AssetRecord = z.infer<typeof AssetRecordSchema>;

export const JobRecordSchema = z.object({
  id: z.string(),
  mode: GenerateModeSchema,
  prompt: z.string(),
  model: z.string(),
  aspect_ratio: AspectRatioSchema,
  reference_images: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  status: JobStatusSchema,
  progress: z.number().min(0).max(100).default(0),
  estimated_credits: z.number().nonnegative().default(0),
  remote_job_id: z.string().optional(),
  remote_project_id: z.string().optional(),
  error_code: z.string().optional(),
  error_message: z.string().optional(),
  asset_ids: z.array(z.string()).default([]),
  created_at: z.string(),
  updated_at: z.string(),
});
export type JobRecord = z.infer<typeof JobRecordSchema>;

export const EndpointTemplateSchema = z.object({
  url: z.string().min(1),
  method: z.enum(["GET", "POST"]).default("POST"),
  headers: z.record(z.string()).default({
    "content-type": "application/json",
  }),
  bodyTemplate: z.unknown().optional(),
  responseJobIdPath: z.string().optional(),
  responseMediaUrlsPath: z.string().optional(),
  responseStatusPath: z.string().optional(),
  doneStatusValues: z.array(z.string()).default(["DONE", "SUCCEEDED", "COMPLETED"]),
  failedStatusValues: z.array(z.string()).default(["FAILED", "ERROR", "CANCELLED"]),
});
export type EndpointTemplate = z.infer<typeof EndpointTemplateSchema>;

export const FlowAdapterConfigSchema = z.object({
  version: z.number().int().default(1),
  name: z.string().default("google-flow-default"),
  configured: z.boolean().default(false),
  driverMode: z.enum(["auto", "api", "dom"]).default("auto"),
  updated_at: z.string().optional(),
  recaptchaSiteKey: z.string().optional(),
  recaptchaAction: z.string().default("VIDEO_GENERATION"),
  endpoints: z
    .object({
      image: EndpointTemplateSchema.optional(),
      video: EndpointTemplateSchema.optional(),
      poll: EndpointTemplateSchema.optional(),
      history: EndpointTemplateSchema.optional(),
    })
    .default({}),
});
export type FlowAdapterConfig = z.infer<typeof FlowAdapterConfigSchema>;

export const CapturedRequestSchema = z.object({
  id: z.string(),
  captured_at: z.string(),
  tab_url: z.string(),
  url: z.string(),
  method: z.string(),
  headers: z.record(z.string()).default({}),
  body: z.unknown().optional(),
  response_status: z.number().optional(),
  response_preview: z.unknown().optional(),
  detected_kind: z.enum(["image", "video", "poll", "history", "unknown"]).default("unknown"),
});
export type CapturedRequest = z.infer<typeof CapturedRequestSchema>;

export const ExtensionTabInfoSchema = z.object({
  tabId: z.number(),
  url: z.string(),
  loggedIn: z.boolean(),
  projectId: z.string().optional(),
  hasRecaptcha: z.boolean().default(false),
  creditsHint: z.string().optional(),
});
export type ExtensionTabInfo = z.infer<typeof ExtensionTabInfoSchema>;

export const BridgeRpcRequestSchema = z.object({
  type: z.literal("rpc_request"),
  id: z.string(),
  method: z.enum([
    "get_status",
    "submit_generation",
    "poll_generation",
    "reconcile_history",
    "fetch_media_blob",
    "set_capture_mode",
  ]),
  params: z.record(z.unknown()).default({}),
});
export type BridgeRpcRequest = z.infer<typeof BridgeRpcRequestSchema>;

export const BridgeRpcResponseSchema = z.object({
  type: z.literal("rpc_response"),
  id: z.string(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
    })
    .optional(),
});
export type BridgeRpcResponse = z.infer<typeof BridgeRpcResponseSchema>;

export const BridgeEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    extensionVersion: z.string(),
    browser: z.string().default("chrome"),
  }),
  z.object({
    type: z.literal("ping"),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("pong"),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("captured_request"),
    payload: CapturedRequestSchema,
  }),
]);
export type BridgeEvent = z.infer<typeof BridgeEventSchema>;

export function estimateCredits(mode: GenerateMode, model: ModelPreset): number {
  if (mode === "image") return 0;
  if (model === "veo-3.1-quality") return 100;
  return 20;
}
