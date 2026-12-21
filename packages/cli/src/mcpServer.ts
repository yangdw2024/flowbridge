import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { daemonFetch, ensureDaemonRunning } from "./daemonClient.js";

const MODEL_ENUM = z.enum([
  "auto",
  "imagen",
  "nano-banana",
  "nano-banana-3",
  "omni-1.2-flash",
  "veo-3.1-lite",
  "veo-3.1-fast",
  "veo-3.1-quality",
]);

export async function runMcpServer(opts: { noSpend?: boolean }): Promise<void> {
  await ensureDaemonRunning({ noSpend: opts.noSpend });

  if (opts.noSpend) {
    await daemonFetch("/api/settings", {
      method: "POST",
      body: JSON.stringify({ noSpend: true }),
    });
  }

  const server = new McpServer({
    name: "flowbridge",
    version: "0.2.0",
  });

  server.tool(
    "flow_status",
    "Read-only check of FlowBridge daemon, connected Chrome extension, logged-in Google Flow tab, adapter readiness/drift, no-spend guard, and queue/uncertain counts.",
    {},
    async () => {
      const data = await daemonFetch("/api/status");
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  server.tool(
    "flow_generate",
    "Generate 1 to 4 variants of an image or video via Google Flow (text-to-image, text-to-video, image-to-video with start/end frames, or video extend). Images cost 0 credits; videos spend credits unless dry_run=true.",
    {
      mode: z.enum(["image", "video"]).describe("Whether to generate an image (0 credits) or video (spends credits)."),
      prompt: z.string().min(1).describe("Detailed visual prompt describing the scene, subject, lighting, and camera motion."),
      model: MODEL_ENUM.default("auto").describe("Model preset (e.g. nano-banana-3, omni-1.2-flash, veo-3.1-fast)."),
      aspect_ratio: z.enum(["16:9", "9:16", "1:1"]).default("16:9").describe("Output aspect ratio."),
      count: z.number().int().min(1).max(4).default(1).describe("Number of gacha variants to generate (1-4)."),
      project_name: z.string().optional().describe("Optional project name to group storyboard shots."),
      shot_id: z.string().optional().describe("Optional shot identifier (e.g. shot-01)."),
      reference_images: z
        .array(z.string())
        .default([])
        .describe("Optional local file paths or FlowBridge asset_ids for style/reference."),
      start_frame: z.string().optional().describe("Optional start frame local path or asset_id for I2V."),
      end_frame: z.string().optional().describe("Optional end frame local path or asset_id for I2V."),
      character_refs: z.array(z.string()).default([]).describe("Optional character reference paths or asset_ids."),
      extend_from_asset_id: z.string().optional().describe("Optional existing video asset_id to extend."),
      duration_sec: z.number().int().min(4).max(16).optional().describe("Optional clip duration in seconds (4-16)."),
      upscale_4k: z.boolean().default(false).describe("Request 4K upscaling when supported."),
      wait: z
        .boolean()
        .default(true)
        .describe("Wait for completion up to wait_timeout_sec; if video takes longer, returns job_id for flow_job polling."),
      wait_timeout_sec: z
        .number()
        .int()
        .min(5)
        .max(300)
        .default(90)
        .describe("Max seconds to wait before returning background job_id."),
      dry_run: z
        .boolean()
        .default(false)
        .describe("If true, estimates credit cost and checks guard rules without calling Google Flow."),
      tags: z.array(z.string()).default([]).describe("Optional tags to organize the generated asset locally."),
    },
    async (args) => {
      const data = await daemonFetch("/api/generate", {
        method: "POST",
        body: JSON.stringify(args),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  server.tool(
    "flow_batch",
    "Submit or resume a multi-shot storyboard batch (up to 50 shots, 1-4 variants each). Always returns a dry-run credit budget preview first when estimated_credits > 0 unless confirm_spend=true.",
    {
      project_name: z.string().min(1).default("default-project").describe("Project name for grouping all shots."),
      shots: z
        .array(
          z.object({
            shot_id: z.string().min(1),
            mode: z.enum(["image", "video"]).default("image"),
            prompt: z.string().min(1),
            model: MODEL_ENUM.default("auto"),
            aspect_ratio: z.enum(["16:9", "9:16", "1:1"]).default("9:16"),
            count: z.number().int().min(1).max(4).default(4),
            start_frame: z.string().optional(),
            end_frame: z.string().optional(),
            reference_images: z.array(z.string()).default([]),
            upscale_4k: z.boolean().default(false),
            tags: z.array(z.string()).default([]),
          })
        )
        .min(1)
        .max(50),
      dry_run: z.boolean().default(false).describe("Preview credit breakdown without enqueueing."),
      confirm_spend: z
        .boolean()
        .default(false)
        .describe("Must be true to submit batches with estimated_credits > 0."),
      resume_batch_id: z
        .string()
        .optional()
        .describe("Optional previous batch_id; skips already completed shots and queues only remaining ones."),
    },
    async (args) => {
      const data = await daemonFetch("/api/batches", {
        method: "POST",
        body: JSON.stringify(args),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  server.tool(
    "flow_job",
    "Manage background FlowBridge generation jobs and batches: get status, wait for completion, list recent jobs, cancel queued/polling jobs, or inspect a batch.",
    {
      action: z.enum(["get", "wait", "list", "cancel", "batch_get"]),
      job_id: z.string().optional().describe("Required for get, wait, cancel."),
      batch_id: z.string().optional().describe("Required for batch_get; optional filter for list."),
      timeout_sec: z.number().int().min(5).max(300).default(60).describe("Used when action='wait'."),
      limit: z.number().int().min(1).max(50).default(20).describe("Used when action='list'."),
    },
    async ({ action, job_id, batch_id, timeout_sec, limit }) => {
      let data: unknown;
      if (action === "list") {
        const qs = new URLSearchParams({ limit: String(limit) });
        if (batch_id) qs.set("batch_id", batch_id);
        data = await daemonFetch(`/api/jobs?${qs.toString()}`);
      } else if (action === "batch_get") {
        if (!batch_id) throw new Error("batch_id is required for action='batch_get'");
        data = await daemonFetch(`/api/batches/${encodeURIComponent(batch_id)}`);
      } else {
        if (!job_id) throw new Error(`job_id is required for action='${action}'`);
        if (action === "get") {
          data = await daemonFetch(`/api/jobs/${encodeURIComponent(job_id)}`);
        } else if (action === "wait") {
          data = await daemonFetch(`/api/jobs/${encodeURIComponent(job_id)}/wait`, {
            method: "POST",
            body: JSON.stringify({ timeout_sec }),
          });
        } else if (action === "cancel") {
          data = await daemonFetch(`/api/jobs/${encodeURIComponent(job_id)}/cancel`, {
            method: "POST",
          });
        }
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  server.tool(
    "flow_assets",
    "Search local assets, mark/unmark Hero Picks or rejected variants, or export an ordered FFmpeg concat.txt manifest for a project.",
    {
      action: z.enum(["list", "mark_hero", "mark_rejected", "export_concat"]).default("list"),
      asset_id: z.string().optional().describe("Required for mark_hero or mark_rejected."),
      project_name: z.string().optional().describe("Filter by project or required for export_concat."),
      shot_id: z.string().optional().describe("Optional filter by shot_id."),
      query: z.string().optional().describe("Optional keyword matching prompt, tag, or asset_id."),
      mode: z.enum(["image", "video"]).optional().describe("Optional filter by media type."),
      hero_only: z.boolean().default(false).describe("Return only Hero Pick assets."),
      limit: z.number().int().min(1).max(100).default(20),
    },
    async ({ action, asset_id, project_name, shot_id, query, mode, hero_only, limit }) => {
      let data: unknown;
      if (action === "mark_hero") {
        if (!asset_id) throw new Error("asset_id is required for action='mark_hero'");
        data = await daemonFetch(`/api/assets/${encodeURIComponent(asset_id)}`, {
          method: "PATCH",
          body: JSON.stringify({ hero_pick: true }),
        });
      } else if (action === "mark_rejected") {
        if (!asset_id) throw new Error("asset_id is required for action='mark_rejected'");
        data = await daemonFetch(`/api/assets/${encodeURIComponent(asset_id)}`, {
          method: "PATCH",
          body: JSON.stringify({ rejected: true }),
        });
      } else if (action === "export_concat") {
        if (!project_name) throw new Error("project_name is required for action='export_concat'");
        data = await daemonFetch(
          `/api/projects/${encodeURIComponent(project_name)}/export?hero_only=${hero_only ? "true" : "false"}`
        );
      } else {
        const qs = new URLSearchParams();
        if (query) qs.set("q", query);
        if (mode) qs.set("mode", mode);
        if (project_name) qs.set("project", project_name);
        if (shot_id) qs.set("shot", shot_id);
        if (hero_only) qs.set("hero_only", "true");
        qs.set("limit", String(limit));
        data = await daemonFetch(`/api/assets?${qs.toString()}`);
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  server.tool(
    "flow_reconcile",
    "Read-only reconciliation against Google Flow history for one uncertain job_id or all uncertain jobs. Recovers completed assets without risking double-billing.",
    {
      job_id: z.string().optional().describe("Specific uncertain job_id to reconcile; omit to reconcile all uncertain jobs."),
    },
    async ({ job_id }) => {
      const data = job_id
        ? await daemonFetch(`/api/jobs/${encodeURIComponent(job_id)}/reconcile`, { method: "POST" })
        : await daemonFetch("/api/jobs/reconcile-all", { method: "POST" });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
