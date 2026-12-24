import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import {
  AssetPatchSchema,
  FlowAdapterConfigSchema,
  FlowBatchInputSchema,
  FlowGenerateInputSchema,
  type FlowAdapterConfig,
} from "@flowbridge/protocol";
import { loadAdapter, saveAdapter, saveConfigPatch, type DaemonConfig } from "./config.js";
import { createStateStore, type StateStore } from "./store.js";
import { ExtensionBridge } from "./bridge.js";
import { JobQueue } from "./queue.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const DAEMON_VERSION = "0.2.0";

function isSafeAdapterEndpointUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      h.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      req.resume();
      const err = new Error("Request body exceeds 2 MB limit") as Error & { code?: string };
      err.code = "PAYLOAD_TOO_LARGE";
      throw err;
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

function isAllowedLocalOrigin(origin: string | undefined, boundPort: number, allowChromeExt = false): boolean {
  if (!origin) return true;
  if (allowChromeExt && /^chrome-extension:\/\/[a-z]{32}$/i.test(origin)) return true;
  return origin === `http://127.0.0.1:${boundPort}` || origin === `http://localhost:${boundPort}`;
}

function isAllowedLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host);
}

function parseBoundedInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function corsHeadersFor(req: http.IncomingMessage, boundPort: number, allowChromeExt = false): Record<string, string> {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  const headers: Record<string, string> = {
    "access-control-allow-headers": "content-type, x-flowbridge-token",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "x-content-type-options": "nosniff",
  };
  if (origin && isAllowedLocalOrigin(origin, boundPort, allowChromeExt)) {
    headers["access-control-allow-origin"] = origin;
    headers["vary"] = "Origin";
  }
  return headers;
}

function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  data: unknown,
  boundPort: number,
  extraHeaders?: Record<string, string>,
  allowChromeExt = false
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...corsHeadersFor(req, boundPort, allowChromeExt),
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

export interface DaemonHandle {
  server: http.Server;
  port: number;
  baseUrl: string;
  wsExtensionUrl: string;
  store: StateStore;
  bridge: ExtensionBridge;
  queue: JobQueue;
  config: DaemonConfig;
  close(): Promise<void>;
}

interface PendingPairing {
  requestId: string;
  code: string;
  approved: boolean;
  expiresAt: number;
}

export async function startDaemonServer(config: DaemonConfig): Promise<DaemonHandle> {
  const store = await createStateStore(config.dbPath);
  let adapter: FlowAdapterConfig = loadAdapter(config.adapterPath);
  let boundPort = config.port;
  let pendingPairing: PendingPairing | null = null;

  const getBaseUrl = () => `http://${config.host}:${boundPort}`;
  const reply = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    data: unknown,
    extraHeaders?: Record<string, string>,
    allowChromeExt = false
  ) => sendJson(req, res, status, data, boundPort, extraHeaders, allowChromeExt);

  const bridge = new ExtensionBridge();
  const queue = new JobQueue(config, store, bridge, () => adapter, getBaseUrl);
  const uiSockets = new Set<WebSocket>();

  const broadcastUi = (event: string, data?: unknown) => {
    const msg = JSON.stringify({ event, data, ts: Date.now() });
    for (const sock of uiSockets) {
      if (sock.readyState === 1) sock.send(msg);
    }
  };

  bridge.onStateChange(() => broadcastUi("bridge_state", bridge.getConnectionInfo()));
  bridge.onCapture((req) => {
    store.addCapturedRequest(req);
    broadcastUi("captured_request", req);
  });
  queue.onUpdate(() => broadcastUi("jobs_updated"));

  const server = http.createServer(async (req, res) => {
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
    if (hostHeader && !isAllowedLocalHost(hostHeader)) {
      reply(req, res, 403, { error: "Forbidden Host header", code: "FORBIDDEN_HOST" });
      return;
    }

    const urlObj = new URL(req.url || "/", getBaseUrl());
    const pathname = urlObj.pathname;

    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (originHeader && !isAllowedLocalOrigin(originHeader, boundPort, pathname.startsWith("/api/pairing/"))) {
      reply(req, res, 403, { error: "Forbidden Origin", code: "FORBIDDEN_ORIGIN" });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeadersFor(req, boundPort, pathname.startsWith("/api/pairing/")));
      res.end();
      return;
    }

    if (["POST", "PUT", "PATCH"].includes(req.method || "")) {
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      const hasBody = Number(req.headers["content-length"] || "0") > 0 || Boolean(req.headers["transfer-encoding"]);
      if (hasBody && ct && !ct.includes("application/json")) {
        reply(req, res, 415, { error: "Content-Type must be application/json", code: "UNSUPPORTED_MEDIA_TYPE" });
        return;
      }
    }

    try {
      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf-8");
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*;",
        });
        res.end(html);
        return;
      }

      const assetFileMatch = pathname.match(/^\/assets\/([^/]+)\/file$/);
      if (req.method === "GET" && assetFileMatch) {
        const asset = store.getAsset(assetFileMatch[1]);
        if (!asset || !fs.existsSync(asset.file_path)) {
          reply(req, res, 404, { error: "Asset file not found" });
          return;
        }
        res.writeHead(200, {
          "content-type": asset.mime_type,
          "cache-control": "public, max-age=31536000",
        });
        fs.createReadStream(asset.file_path).pipe(res);
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        reply(req, res, 200, {
          ok: true,
          version: DAEMON_VERSION,
          storageBackend: store.backend,
          port: boundPort,
          extensionConnected: bridge.isConnected(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/status") {
        let tabStatus: { tabs: any[]; captureEnabled: boolean } = { tabs: [], captureEnabled: false };
        if (bridge.isConnected()) {
          try {
            tabStatus = await bridge.getTabStatus();
          } catch {
            tabStatus = { tabs: [], captureEnabled: false };
          }
        }
        const allJobs = store.listJobs({ limit: 500 });
        const activeJobs = allJobs.filter((j) =>
          ["queued", "submitting", "polling", "downloading"].includes(j.status)
        );
        const uncertainCount = allJobs.filter((j) => j.status === "uncertain").length;
        const activePairing =
          pendingPairing && pendingPairing.expiresAt > Date.now()
            ? { code: pendingPairing.code, approved: pendingPairing.approved }
            : null;

        reply(req, res, 200, {
          daemon: {
            version: DAEMON_VERSION,
            port: boundPort,
            storageBackend: store.backend,
            noSpend: config.noSpend,
            maxCreditsPerJob: config.maxCreditsPerJob,
            homeDir: config.homeDir,
            tokenPreview: `${config.token.slice(0, 6)}...${config.token.slice(-4)}`,
            webUiUrl: getBaseUrl(),
          },
          extension: bridge.getConnectionInfo(),
          pairing: activePairing,
          flowTabs: tabStatus.tabs,
          captureEnabled: tabStatus.captureEnabled,
          adapter: {
            name: adapter.name,
            configured: adapter.configured,
            drifted: adapter.drifted,
            hasImageEndpoint: Boolean(adapter.endpoints.image),
            hasVideoEndpoint: Boolean(adapter.endpoints.video),
            hasPollEndpoint: Boolean(adapter.endpoints.poll),
            hasHistoryEndpoint: Boolean(adapter.endpoints.history),
            updated_at: adapter.updated_at,
          },
          queue: {
            activeCount: activeJobs.length,
            uncertainCount,
            totalJobs: allJobs.length,
            totalBatches: store.listBatches(200).length,
            totalAssets: store.listAssets({ limit: 500 }).length,
          },
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/pairing/request") {
        const requestId = crypto.randomBytes(16).toString("hex");
        const code = crypto.randomBytes(3).toString("hex").toUpperCase();
        pendingPairing = {
          requestId,
          code,
          approved: false,
          expiresAt: Date.now() + 120_000,
        };
        broadcastUi("pairing_requested", { code });
        reply(req, res, 200, { ok: true, requestId, code, expiresInSec: 120 }, undefined, true);
        return;
      }

      if (req.method === "POST" && pathname === "/api/pairing/approve") {
        const body = await readJsonBody(req);
        const code = String(body.code || "").trim().toUpperCase();
        if (!pendingPairing || pendingPairing.expiresAt <= Date.now() || pendingPairing.code !== code) {
          reply(req, res, 400, { error: "Invalid or expired pairing code", code: "INVALID_PAIRING_CODE" });
          return;
        }
        pendingPairing.approved = true;
        broadcastUi("pairing_approved", { code });
        reply(req, res, 200, { ok: true, approved: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/pairing/claim") {
        const body = await readJsonBody(req);
        const requestId = String(body.requestId || "").trim();
        const code = String(body.code || "").trim().toUpperCase();
        if (
          !pendingPairing ||
          pendingPairing.expiresAt <= Date.now() ||
          pendingPairing.requestId !== requestId ||
          pendingPairing.code !== code
        ) {
          reply(req, res, 403, { error: "Invalid or expired pairing claim", code: "INVALID_PAIRING_CLAIM" }, undefined, true);
          return;
        }
        if (!pendingPairing.approved) {
          reply(req, res, 202, { ok: true, approved: false }, undefined, true);
          return;
        }
        pendingPairing = null;
        reply(req, res, 200, { ok: true, approved: true, token: config.token }, undefined, true);
        return;
      }

      if (req.method === "POST" && pathname === "/api/settings") {
        const body = await readJsonBody(req);
        if (typeof body.noSpend === "boolean") {
          config.noSpend = body.noSpend;
          saveConfigPatch(config.homeDir, { noSpend: config.noSpend });
        }
        if (typeof body.maxCreditsPerJob === "number" && body.maxCreditsPerJob >= 0) {
          config.maxCreditsPerJob = body.maxCreditsPerJob;
          saveConfigPatch(config.homeDir, { maxCreditsPerJob: config.maxCreditsPerJob });
        }
        broadcastUi("settings_updated", {
          noSpend: config.noSpend,
          maxCreditsPerJob: config.maxCreditsPerJob,
        });
        reply(req, res, 200, {
          ok: true,
          noSpend: config.noSpend,
          maxCreditsPerJob: config.maxCreditsPerJob,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/generate") {
        const raw = await readJsonBody(req);
        const input = FlowGenerateInputSchema.parse(raw);
        const { job, dryRunResult } = queue.enqueue(input);
        if (dryRunResult) {
          reply(req, res, 200, dryRunResult);
          return;
        }
        if (!job) {
          reply(req, res, 500, { error: "Failed to enqueue job" });
          return;
        }
        if (!input.wait) {
          reply(req, res, 202, {
            job,
            timedOut: false,
            assets: [],
            previewUrl: getBaseUrl(),
          });
          return;
        }
        const waited = await queue.waitForJob(job.id, input.wait_timeout_sec);
        const assets = waited.job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
        reply(req, res, 200, {
          job: waited.job,
          timedOut: waited.timedOut,
          assets,
          previewUrl: getBaseUrl(),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/batches") {
        const raw = await readJsonBody(req);
        const input = FlowBatchInputSchema.parse(raw);
        const result = queue.enqueueBatch(input);
        if (result.dryRunResult) {
          reply(req, res, 200, result.dryRunResult);
          return;
        }
        reply(req, res, 202, {
          batch: result.batch,
          jobs: result.jobs,
          skipped_shots: result.skippedShots || [],
          previewUrl: getBaseUrl(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/batches") {
        const limit = parseBoundedInt(urlObj.searchParams.get("limit"), 50, 1, 200);
        reply(req, res, 200, { batches: store.listBatches(limit) });
        return;
      }

      const batchMatch = pathname.match(/^\/api\/batches\/([^/]+)$/);
      if (req.method === "GET" && batchMatch) {
        const batch = store.getBatch(decodeURIComponent(batchMatch[1]));
        if (!batch) {
          reply(req, res, 404, { error: "Batch not found" });
          return;
        }
        const jobs = store.listJobs({ batch_id: batch.id, limit: 200 });
        const assets = store.listAssets({ batch_id: batch.id, limit: 500 });
        reply(req, res, 200, { batch, jobs, assets });
        return;
      }

      if (req.method === "POST" && pathname === "/api/jobs/reconcile-all") {
        const summary = await queue.reconcileAllUncertain();
        reply(req, res, 200, summary);
        return;
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        const limit = parseBoundedInt(urlObj.searchParams.get("limit"), 50, 1, 500);
        const status = (urlObj.searchParams.get("status") || undefined) as any;
        const batchId = urlObj.searchParams.get("batch_id") || undefined;
        reply(req, res, 200, { jobs: store.listJobs({ status, batch_id: batchId, limit }) });
        return;
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(wait|cancel|reconcile))?$/);
      if (jobMatch) {
        const [, jobId, action] = jobMatch;
        if (req.method === "GET" && !action) {
          const job = store.getJob(jobId);
          if (!job) return reply(req, res, 404, { error: "Job not found" });
          const assets = job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
          return reply(req, res, 200, { job, assets });
        }
        if (req.method === "POST" && action === "wait") {
          const body = await readJsonBody(req);
          const timeoutSec = Math.min(600, Math.max(5, Number(body.timeout_sec || 60)));
          const waited = await queue.waitForJob(jobId, timeoutSec);
          const assets = waited.job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
          return reply(req, res, 200, { job: waited.job, timedOut: waited.timedOut, assets });
        }
        if (req.method === "POST" && action === "cancel") {
          const updated = queue.cancel(jobId);
          if (!updated) return reply(req, res, 404, { error: "Job not found" });
          return reply(req, res, 200, { job: updated });
        }
        if (req.method === "POST" && action === "reconcile") {
          const updated = await queue.reconcileJob(jobId);
          return reply(req, res, 200, { job: updated });
        }
      }

      if (req.method === "GET" && pathname === "/api/characters") {
        if (!bridge.isConnected()) {
          reply(req, res, 503, { error: "Chrome extension not connected" });
          return;
        }
        const data = await bridge.call("list_project_characters", {}, 15_000);
        reply(req, res, 200, { ok: true, ...(data as Record<string, unknown>) });
        return;
      }

      if (req.method === "GET" && pathname === "/api/assets") {
        const query = urlObj.searchParams.get("q") || undefined;
        const mode = (urlObj.searchParams.get("mode") || undefined) as "image" | "video" | undefined;
        const projectName = urlObj.searchParams.get("project") || undefined;
        const shotId = urlObj.searchParams.get("shot") || undefined;
        const batchId = urlObj.searchParams.get("batch_id") || undefined;
        const heroOnly = urlObj.searchParams.get("hero_only") === "true";
        const includeRejected = urlObj.searchParams.get("include_rejected") !== "false";
        const limit = parseBoundedInt(urlObj.searchParams.get("limit"), 100, 1, 500);
        reply(req, res, 200, {
          assets: store.listAssets({
            query,
            mode,
            project_name: projectName,
            shot_id: shotId,
            batch_id: batchId,
            hero_only: heroOnly,
            include_rejected: includeRejected,
            limit,
          }),
        });
        return;
      }

      const assetPatchMatch = pathname.match(/^\/api\/assets\/([^/]+)$/);
      if (req.method === "PATCH" && assetPatchMatch) {
        const assetId = decodeURIComponent(assetPatchMatch[1]);
        const body = await readJsonBody(req);
        const patch = AssetPatchSchema.parse(body);
        const updated = store.updateAsset(assetId, patch);
        if (!updated) {
          reply(req, res, 404, { error: "Asset not found" });
          return;
        }
        broadcastUi("asset_updated", updated);
        reply(req, res, 200, { ok: true, asset: updated });
        return;
      }

      const exportMatch = pathname.match(/^\/api\/projects\/([^/]+)\/export$/);
      if (req.method === "GET" && exportMatch) {
        const projectName = decodeURIComponent(exportMatch[1]);
        const heroOnly = urlObj.searchParams.get("hero_only") !== "false";
        const assets = store
          .listAssets({ project_name: projectName, hero_only: heroOnly, include_rejected: false, limit: 500 })
          .sort((a, b) => (a.shot_id || a.created_at).localeCompare(b.shot_id || b.created_at));
        const concatLines = assets.map((a) => {
          const escaped = a.file_path.replace(/\\/g, "/").replace(/'/g, "'\\''");
          return `file '${escaped}'`;
        });
        reply(req, res, 200, {
          project_name: projectName,
          count: assets.length,
          concat_txt: concatLines.join("\n"),
          assets,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/adapter") {
        reply(req, res, 200, { adapter, captures: store.listCapturedRequests(30) });
        return;
      }

      if (req.method === "PUT" && pathname === "/api/adapter") {
        const body = await readJsonBody(req);
        const parsed = FlowAdapterConfigSchema.parse(body);
        for (const ep of Object.values(parsed.endpoints)) {
          if (ep && !isSafeAdapterEndpointUrl(ep.url)) {
            return reply(req, res, 400, {
              error: "Adapter endpoint URL must be a public HTTPS URL",
              code: "UNSAFE_ADAPTER_URL",
            });
          }
        }
        adapter = saveAdapter(config.adapterPath, { ...parsed, drifted: false });
        broadcastUi("adapter_updated", adapter);
        reply(req, res, 200, { ok: true, adapter });
        return;
      }

      if (req.method === "POST" && pathname === "/api/extension/reload") {
        const result = await bridge.call("reload_extension", {}, 5_000);
        reply(req, res, 200, { ok: true, result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/capture/toggle") {
        const body = await readJsonBody(req);
        const enabled = Boolean(body.enabled);
        const result = await bridge.call("set_capture_mode", { enabled }, 10_000);
        broadcastUi("capture_toggled", { enabled });
        reply(req, res, 200, { ok: true, enabled, result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/capture/clear") {
        store.clearCapturedRequests();
        broadcastUi("captures_cleared");
        reply(req, res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/capture/apply") {
        const body = await readJsonBody(req);
        const { captureId, slot, promptSample } = body as {
          captureId: string;
          slot: "image" | "video" | "poll" | "history";
          promptSample?: string;
        };
        if (!captureId || !["image", "video", "poll", "history"].includes(slot)) {
          return reply(req, res, 400, { error: "Invalid captureId or slot", code: "INVALID_PARAMS" });
        }
        const capture = store.listCapturedRequests(50).find((c) => c.id === captureId);
        if (!capture) return reply(req, res, 404, { error: "Captured request not found" });

        let bodyTemplate = capture.body;
        if (promptSample && bodyTemplate) {
          const serialized = JSON.stringify(bodyTemplate);
          const replaced = serialized.split(JSON.stringify(promptSample).slice(1, -1)).join("{{prompt}}");
          try {
            bodyTemplate = JSON.parse(replaced);
          } catch {
            bodyTemplate = capture.body;
          }
        }

        const nextEndpoints = { ...adapter.endpoints };
        nextEndpoints[slot] = {
          url: capture.url,
          method: capture.method === "GET" ? "GET" : "POST",
          headers: capture.headers || { "content-type": "application/json" },
          bodyTemplate,
          doneStatusValues: ["DONE", "SUCCEEDED", "COMPLETED"],
          failedStatusValues: ["FAILED", "ERROR", "CANCELLED"],
        };
        adapter = saveAdapter(config.adapterPath, {
          ...adapter,
          configured: Boolean(nextEndpoints.image || nextEndpoints.video),
          drifted: false,
          endpoints: nextEndpoints,
        });
        broadcastUi("adapter_updated", adapter);
        reply(req, res, 200, { ok: true, adapter });
        return;
      }

      reply(req, res, 404, { error: `Unknown route: ${req.method} ${pathname}` });
    } catch (err: any) {
      const status =
        err?.code === "PAYLOAD_TOO_LARGE"
          ? 413
          : err?.code === "NO_SPEND_BLOCKED" || err?.code === "CREDIT_LIMIT_EXCEEDED"
            ? 403
            : err?.name === "ZodError" || err instanceof SyntaxError || err?.code === "INVALID_REFERENCE_PATH"
              ? 400
              : 500;
      const extraHeaders = status === 413 ? { connection: "close" } : undefined;
      reply(
        req,
        res,
        status,
        {
          error: err?.message || "Internal server error",
          code: err?.code || err?.name || "INTERNAL_ERROR",
        },
        extraHeaders
      );
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const urlObj = new URL(req.url || "/", getBaseUrl());
    if (urlObj.pathname === "/ws/extension") {
      const token = urlObj.searchParams.get("token");
      if (token !== config.token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        bridge.attachSocket(ws);
      });
      return;
    }

    if (urlObj.pathname === "/ws/ui") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      if (origin && !isAllowedLocalOrigin(origin, boundPort, false)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        uiSockets.add(ws);
        ws.on("close", () => uiSockets.delete(ws));
      });
      return;
    }

    socket.destroy();
  });

  queue.recoverOnStartup();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  return {
    server,
    port: boundPort,
    baseUrl: getBaseUrl(),
    wsExtensionUrl: `ws://${config.host}:${boundPort}/ws/extension`,
    store,
    bridge,
    queue,
    config,
    async close() {
      bridge.close();
      for (const s of uiSockets) {
        try {
          s.terminate();
        } catch {
          // ignore close error
        }
      }
      wss.close();
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
