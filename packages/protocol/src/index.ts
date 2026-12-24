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
    "set_capture_mode",
    "reload_extension",
    "list_project_characters",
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


export const ReferenceRoleSchema = z.enum([
  "start_frame",
  "end_frame",
  "reference_image",
  "character_image",
]);
export type ReferenceRole = z.infer<typeof ReferenceRoleSchema>;

export const ReferenceBlobSchema = z.object({
  role: ReferenceRoleSchema,
  mimeType: z.string(),
  base64: z.string(),
  name: z.string(),
  sourceRef: z.string().optional(),
});
export type ReferenceBlob = z.infer<typeof ReferenceBlobSchema>;

export const ConsistencyModeSchema = z.enum(["t2v", "i2v", "r2v", "t2i", "i2i"]);
export type ConsistencyMode = z.infer<typeof ConsistencyModeSchema>;

export const ConsistencyPlanSchema = z.object({
  mode: ConsistencyModeSchema,
  characterMentions: z.array(z.string()).default([]),
  hasStartFrame: z.boolean().default(false),
  hasEndFrame: z.boolean().default(false),
  referenceImageCount: z.number().int().nonnegative().default(0),
  maxReferenceCap: z.number().int().positive().default(3),
});
export type ConsistencyPlan = z.infer<typeof ConsistencyPlanSchema>;

const LOCAL_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

export function isNamedCharacterRef(
  ref: string,
  hasAsset?: (id: string) => boolean
): boolean {
  const trimmed = String(ref || "").trim();
  if (!trimmed) return false;
  if (hasAsset && hasAsset(trimmed)) return false;
  if (LOCAL_IMAGE_EXT_RE.test(trimmed)) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return false;
  return true;
}

export function extractPromptMentions(prompt: string): string[] {
  const text = String(prompt || "");
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /(?:^|[\s(\[{",;:])@([A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\-\u4e00-\u9fff]{0,63})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const startIdx = m.index + (m[0].length - m[1].length - 1);
    if (startIdx > 0 && text[startIdx - 1] === "@") continue;
    const name = m[1].trim();
    const key = name.toLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export function buildConsistencyPlan(
  input: {
    mode: GenerateMode;
    prompt: string;
    reference_images?: string[];
    start_frame?: string;
    end_frame?: string;
    character_refs?: string[];
  },
  hasAsset?: (id: string) => boolean,
  maxReferenceCap = 3
): ConsistencyPlan {
  const hasStartFrame = Boolean(input.start_frame && input.start_frame.trim());
  const hasEndFrame = Boolean(input.end_frame && input.end_frame.trim());

  const seenChars = new Set<string>();
  const characterMentions: string[] = [];
  let charImageCount = 0;

  const pushMention = (raw: string) => {
    const clean = raw.trim().replace(/^@+/, "");
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenChars.has(key)) {
      seenChars.add(key);
      characterMentions.push(clean);
    }
  };

  for (const ref of input.character_refs || []) {
    if (isNamedCharacterRef(ref, hasAsset)) {
      pushMention(ref);
    } else if (String(ref || "").trim()) {
      charImageCount++;
    }
  }
  for (const m of extractPromptMentions(input.prompt)) {
    pushMention(m);
  }

  const refImgCount = (input.reference_images || []).filter((r) => Boolean(String(r || "").trim())).length;
  const totalIngredientImages = refImgCount + charImageCount;

  if (input.mode === "video" && (hasStartFrame || hasEndFrame) && characterMentions.length > 0) {
    const err = new Error(
      "Google Flow video i2v (start_frame/end_frame) cannot be combined with named @Character references; use image i2i with @Character first, then pass the resulting frame as start_frame."
    ) as Error & { code?: string };
    err.code = "INVALID_CONSISTENCY_COMBO";
    throw err;
  }

  const totalRefs = totalIngredientImages + characterMentions.length;
  if (totalRefs > maxReferenceCap) {
    const err = new Error(
      `Reference count (${totalRefs}) exceeds Flow model cap (${maxReferenceCap}). Reduce reference_images or character_refs.`
    ) as Error & { code?: string };
    err.code = "REFERENCE_CAP_EXCEEDED";
    throw err;
  }

  let mode: ConsistencyMode;
  if (input.mode === "video") {
    if (hasStartFrame || hasEndFrame) mode = "i2v";
    else if (totalIngredientImages > 0 || characterMentions.length > 0) mode = "r2v";
    else mode = "t2v";
  } else {
    if (totalIngredientImages > 0) mode = "i2i";
    else mode = "t2i";
  }

  return {
    mode,
    characterMentions,
    hasStartFrame,
    hasEndFrame,
    referenceImageCount: totalIngredientImages,
    maxReferenceCap,
  };
}
