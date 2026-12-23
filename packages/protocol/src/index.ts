import { z } from "zod";

export const GenerateModeSchema = z.enum(["image", "video"]);
export type GenerateMode = z.infer<typeof GenerateModeSchema>;

export const AspectRatioSchema = z.enum(["16:9", "9:16", "1:1"]);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const ModelPresetSchema = z.enum([
  "auto",
  "imagen",
  "nano-banana",
  "nano-banana-3",
  "omni-1.2-flash",
  "veo-3.1-lite",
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

export const ChargedStatusSchema = z.enum(["yes", "no", "maybe"]);
export type ChargedStatus = z.infer<typeof ChargedStatusSchema>;

export const NextActionSchema = z.enum([
  "none",
  "retry",
  "reauth",
  "reconcile",
  "fix_input",
  "calibrate",
]);
export type NextAction = z.infer<typeof NextActionSchema>;

export const FlowGenerateInputSchema = z.object({
  mode: GenerateModeSchema,
  prompt: z.string().min(1, "prompt cannot be empty"),
  model: ModelPresetSchema.default("auto"),
  aspect_ratio: AspectRatioSchema.default("16:9"),
  count: z.number().int().min(1).max(4).default(1),
  project_name: z.string().max(120).optional(),
  shot_id: z.string().max(64).optional(),
  batch_id: z.string().max(64).optional(),
  reference_images: z.array(z.string()).default([]),
  start_frame: z.string().optional(),
  end_frame: z.string().optional(),
  character_refs: z.array(z.string()).default([]),
  extend_from_asset_id: z.string().optional(),
  duration_sec: z.number().int().min(4).max(16).optional(),
  seed: z.number().int().nonnegative().optional(),
  upscale_4k: z.boolean().default(false),
  wait: z.boolean().default(true),
  wait_timeout_sec: z.number().int().min(5).max(600).default(120),
  dry_run: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
});
export type FlowGenerateInput = z.infer<typeof FlowGenerateInputSchema>;

export const BatchShotItemSchema = z.object({
  shot_id: z.string().min(1).max(64),
  mode: GenerateModeSchema.default("image"),
  prompt: z.string().min(1),
  model: ModelPresetSchema.default("auto"),
  aspect_ratio: AspectRatioSchema.default("9:16"),
  count: z.number().int().min(1).max(4).default(4),
  reference_images: z.array(z.string()).default([]),
  start_frame: z.string().optional(),
  end_frame: z.string().optional(),
  character_refs: z.array(z.string()).default([]),
  extend_from_asset_id: z.string().optional(),
  duration_sec: z.number().int().min(4).max(16).optional(),
  upscale_4k: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
});
export type BatchShotItem = z.infer<typeof BatchShotItemSchema>;

export const FlowBatchInputSchema = z.object({
  project_name: z.string().min(1).max(120).default("default-project"),
  shots: z.array(BatchShotItemSchema).min(1).max(50),
  dry_run: z.boolean().default(false),
  confirm_spend: z.boolean().default(false),
  resume_batch_id: z.string().optional(),
});
export type FlowBatchInput = z.infer<typeof FlowBatchInputSchema>;

export const BatchRecordSchema = z.object({
  id: z.string(),
  project_name: z.string(),
  total_shots: z.number().int().nonnegative(),
  total_variants: z.number().int().nonnegative(),
  estimated_credits: z.number().nonnegative(),
  job_ids: z.array(z.string()).default([]),
  shot_job_map: z.record(z.string()).default({}),
  created_at: z.string(),
  updated_at: z.string(),
});
export type BatchRecord = z.infer<typeof BatchRecordSchema>;

export const AssetRecordSchema = z.object({
  id: z.string(),
  job_id: z.string(),
  batch_id: z.string().optional(),
  project_name: z.string().optional(),
  shot_id: z.string().optional(),
  variant_index: z.number().int().nonnegative().default(0),
  hero_pick: z.boolean().default(false),
  rejected: z.boolean().default(false),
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

export const AssetPatchSchema = z.object({
  hero_pick: z.boolean().optional(),
  rejected: z.boolean().optional(),
  project_name: z.string().max(120).optional(),
  shot_id: z.string().max(64).optional(),
  tags: z.array(z.string()).optional(),
});
export type AssetPatch = z.infer<typeof AssetPatchSchema>;

export const JobRecordSchema = z.object({
  id: z.string(),
  batch_id: z.string().optional(),
  project_name: z.string().optional(),
  shot_id: z.string().optional(),
  mode: GenerateModeSchema,
  prompt: z.string(),
  model: z.string(),
  aspect_ratio: AspectRatioSchema,
  count: z.number().int().min(1).max(4).default(1),
  reference_images: z.array(z.string()).default([]),
  start_frame: z.string().optional(),
  end_frame: z.string().optional(),
  character_refs: z.array(z.string()).default([]),
  extend_from_asset_id: z.string().optional(),
  duration_sec: z.number().int().min(4).max(16).optional(),
  seed: z.number().int().nonnegative().optional(),
  upscale_4k: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
  status: JobStatusSchema,
  progress: z.number().min(0).max(100).default(0),
  estimated_credits: z.number().nonnegative().default(0),
  charged: ChargedStatusSchema.default("no"),
  next_action: NextActionSchema.default("none"),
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
  version: z.number().int().default(2),
  name: z.string().default("google-flow-default"),
  configured: z.boolean().default(false),
  drifted: z.boolean().default(false),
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
    "set_capture_mode", "reload_extension",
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

export function estimateCredits(
  mode: GenerateMode,
  model: ModelPreset,
  count = 1,
  upscale4k = false
): number {
  const safeCount = Math.max(1, Math.min(4, Math.trunc(count || 1)));
  if (mode === "image") return 0;
  let perUnit = 20;
  if (model === "veo-3.1-quality") perUnit = 100;
  else if (model === "omni-1.2-flash") perUnit = 60;
  else if (model === "veo-3.1-lite") perUnit = 10;
  const upscaleBonus = upscale4k ? 20 : 0;
  return (perUnit + upscaleBonus) * safeCount;
}
