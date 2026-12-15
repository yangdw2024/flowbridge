import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import {
  FlowAdapterConfigSchema,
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
      const err = new Error("Request body exceeds 2 MB limit") as Error & { code?: string };
      err.code = "PAYLOAD_TOO_LARGE";
      throw err;
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

function isAllowedLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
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

function corsHeadersFor(req: http.IncomingMessage): Record<string, string> {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  const headers: Record<string, string> = {
    "access-control-allow-headers": "content-type, x-flowbridge-token",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  };
  if (origin && isAllowedLocalOrigin(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["vary"] = "Origin";
  }
  return headers;
}

function sendJson(req: http.IncomingMessage, res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...corsHeadersFor(req),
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

export async function startDaemonServer(config: DaemonConfig): Promise<DaemonHandle> {
  const store = await createStateStore(config.dbPath);
  let adapter: FlowAdapterConfig = loadAdapter(config.adapterPath);
  let boundPort = config.port;

  const getBaseUrl = () => `http://${config.host}:${boundPort}`;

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
      sendJson(req, res, 403, { error: "Forbidden Host header", code: "FORBIDDEN_HOST" });
      return;
    }

    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (originHeader && !isAllowedLocalOrigin(originHeader)) {
      sendJson(req, res, 403, { error: "Forbidden Origin", code: "FORBIDDEN_ORIGIN" });
      return;
    }

    const urlObj = new URL(req.url || "/", getBaseUrl());
    const pathname = urlObj.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeadersFor(req));
      res.end();
      return;
    }

    try {
      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf-8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      const assetFileMatch = pathname.match(/^\/assets\/([^/]+)\/file$/);
      if (req.method === "GET" && assetFileMatch) {
        const asset = store.getAsset(assetFileMatch[1]);
        if (!asset || !fs.existsSync(asset.file_path)) {
          sendJson(req, res, 404, { error: "Asset file not found" });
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
        sendJson(req, res, 200, {
          ok: true,
          version: "0.1.2",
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
        const activeJobs = store
          .listJobs({ limit: 100 })
          .filter((j) => ["queued", "submitting", "polling", "downloading"].includes(j.status));
        sendJson(req, res, 200, {
          daemon: {
            version: "0.1.2",
            port: boundPort,
            storageBackend: store.backend,
            noSpend: config.noSpend,
            maxCreditsPerJob: config.maxCreditsPerJob,
            homeDir: config.homeDir,
            tokenPreview: `${config.token.slice(0, 6)}...${config.token.slice(-4)}`,
            webUiUrl: getBaseUrl(),
          },
          extension: bridge.getConnectionInfo(),
          flowTabs: tabStatus.tabs,
          captureEnabled: tabStatus.captureEnabled,
          adapter: {
            name: adapter.name,
            configured: adapter.configured,
            hasImageEndpoint: Boolean(adapter.endpoints.image),
            hasVideoEndpoint: Boolean(adapter.endpoints.video),
            hasPollEndpoint: Boolean(adapter.endpoints.poll),
            hasHistoryEndpoint: Boolean(adapter.endpoints.history),
            updated_at: adapter.updated_at,
          },
          queue: {
            activeCount: activeJobs.length,
            totalJobs: store.listJobs({ limit: 500 }).length,
            totalAssets: store.listAssets({ limit: 500 }).length,
          },
        });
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
        sendJson(req, res, 200, {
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
          sendJson(req, res, 200, dryRunResult);
          return;
        }
        if (!job) {
          sendJson(req, res, 500, { error: "Failed to enqueue job" });
          return;
        }
        if (!input.wait) {
          sendJson(req, res, 202, {
            job,
            timedOut: false,
            assets: [],
            previewUrl: getBaseUrl(),
          });
          return;
        }
        const waited = await queue.waitForJob(job.id, input.wait_timeout_sec);
        const assets = waited.job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
        sendJson(req, res, 200, {
          job: waited.job,
          timedOut: waited.timedOut,
          assets,
          previewUrl: getBaseUrl(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        const limit = parseBoundedInt(urlObj.searchParams.get("limit"), 50, 1, 500);
        const status = (urlObj.searchParams.get("status") || undefined) as any;
        sendJson(req, res, 200, { jobs: store.listJobs({ status, limit }) });
        return;
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(wait|cancel|reconcile))?$/);
      if (jobMatch) {
        const [, jobId, action] = jobMatch;
        if (req.method === "GET" && !action) {
          const job = store.getJob(jobId);
          if (!job) return sendJson(req, res, 404, { error: "Job not found" });
          const assets = job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
          return sendJson(req, res, 200, { job, assets });
        }
        if (req.method === "POST" && action === "wait") {
          const body = await readJsonBody(req);
          const timeoutSec = Math.min(600, Math.max(5, Number(body.timeout_sec || 60)));
          const waited = await queue.waitForJob(jobId, timeoutSec);
          const assets = waited.job.asset_ids.map((id) => store.getAsset(id)).filter(Boolean);
          return sendJson(req, res, 200, { job: waited.job, timedOut: waited.timedOut, assets });
        }
        if (req.method === "POST" && action === "cancel") {
          const updated = queue.cancel(jobId);
          if (!updated) return sendJson(req, res, 404, { error: "Job not found" });
          return sendJson(req, res, 200, { job: updated });
        }
        if (req.method === "POST" && action === "reconcile") {
          const updated = await queue.reconcileJob(jobId);
          return sendJson(req, res, 200, { job: updated });
        }
      }

      if (req.method === "GET" && pathname === "/api/assets") {
        const query = urlObj.searchParams.get("q") || undefined;
        const mode = (urlObj.searchParams.get("mode") || undefined) as "image" | "video" | undefined;
        const limit = parseBoundedInt(urlObj.searchParams.get("limit"), 50, 1, 500);
        sendJson(req, res, 200, { assets: store.listAssets({ query, mode, limit }) });
        return;
      }

      if (req.method === "GET" && pathname === "/api/adapter") {
        sendJson(req, res, 200, { adapter, captures: store.listCapturedRequests(30) });
        return;
      }

      if (req.method === "PUT" && pathname === "/api/adapter") {
        const body = await readJsonBody(req);
        const parsed = FlowAdapterConfigSchema.parse(body);
        for (const ep of Object.values(parsed.endpoints)) {
          if (ep && !isSafeAdapterEndpointUrl(ep.url)) {
            return sendJson(req, res, 400, {
              error: "Adapter endpoint URL must be a public HTTPS URL",
              code: "UNSAFE_ADAPTER_URL",
            });
          }
        }
        adapter = saveAdapter(config.adapterPath, parsed);
        broadcastUi("adapter_updated", adapter);
        sendJson(req, res, 200, { ok: true, adapter });
        return;
      }

      if (req.method === "POST" && pathname === "/api/capture/toggle") {
        const body = await readJsonBody(req);
        const enabled = Boolean(body.enabled);
        const result = await bridge.call("set_capture_mode", { enabled }, 10_000);
        broadcastUi("capture_toggled", { enabled });
        sendJson(req, res, 200, { ok: true, enabled, result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/capture/clear") {
        store.clearCapturedRequests();
        broadcastUi("captures_cleared");
        sendJson(req, res, 200, { ok: true });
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
          return sendJson(req, res, 400, { error: "Invalid captureId or slot", code: "INVALID_PARAMS" });
        }
        const capture = store.listCapturedRequests(50).find((c) => c.id === captureId);
        if (!capture) return sendJson(req, res, 404, { error: "Captured request not found" });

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
          endpoints: nextEndpoints,
        });
        broadcastUi("adapter_updated", adapter);
        sendJson(req, res, 200, { ok: true, adapter });
        return;
      }

      sendJson(req, res, 404, { error: `Unknown route: ${req.method} ${pathname}` });
    } catch (err: any) {
      const status =
        err?.code === "PAYLOAD_TOO_LARGE"
          ? 413
          : err?.code === "NO_SPEND_BLOCKED" || err?.code === "CREDIT_LIMIT_EXCEEDED"
            ? 403
            : err?.name === "ZodError" || err instanceof SyntaxError
              ? 400
              : 500;
      sendJson(req, res, status, {
        error: err?.message || "Internal server error",
        code: err?.code || err?.name || "INTERNAL_ERROR",
      });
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
      if (origin && !isAllowedLocalOrigin(origin)) {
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
          s.close();
        } catch {
          // ignore close error
        }
      }
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
