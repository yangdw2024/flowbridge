import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateConfig } from "../packages/daemon/src/config.js";
import { startDaemonServer, type DaemonHandle } from "../packages/daemon/src/server.js";

const handles: DaemonHandle[] = [];
const tempDirs: string[] = [];

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

afterEach(async () => {
  while (handles.length) {
    await handles.pop()!.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup race
    }
  }
});

describe("Daemon HTTP & WebSocket Bridge E2E", () => {
  it("rejects unauthorized extension WebSocket connections with 401", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-e2e-"));
    tempDirs.push(homeDir);
    const config = loadOrCreateConfig({ homeDir, port: 0 });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${daemon.wsExtensionUrl}?token=wrong-token`);
      ws.on("unexpected-response", (_req, res) => {
        resolve(res.statusCode === 401);
      });
      ws.on("open", () => {
        ws.close();
        resolve(false);
      });
      ws.on("error", () => {
        // handled by unexpected-response
      });
    });

    expect(rejected).toBe(true);
  });

  it("runs full calibration -> image generation -> local asset persistence -> HTTP preview, and marks video uncertain on mid-flight disconnect", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-e2e-"));
    tempDirs.push(homeDir);
    const config = loadOrCreateConfig({ homeDir, port: 0 });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const extWs = new WebSocket(`${daemon.wsExtensionUrl}?token=${encodeURIComponent(config.token)}`);
    await new Promise<void>((resolve, reject) => {
      extWs.once("open", () => resolve());
      extWs.once("error", reject);
    });

    extWs.send(JSON.stringify({ type: "hello", extensionVersion: "0.1.0", browser: "chrome" }));

    let dropNextVideoSubmit = false;
    extWs.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf-8"));
      if (msg.type !== "rpc_request") return;

      if (msg.method === "get_status") {
        extWs.send(
          JSON.stringify({
            type: "rpc_response",
            id: msg.id,
            ok: true,
            result: {
              captureEnabled: true,
              tabs: [{ tabId: 42, url: "https://flow.google.com/project/demo", loggedIn: true, hasRecaptcha: true }],
            },
          })
        );
        return;
      }

      if (msg.method === "submit_generation") {
        if (msg.params.job.mode === "video" && dropNextVideoSubmit) {
          extWs.terminate();
          return;
        }
        extWs.send(
          JSON.stringify({
            type: "rpc_response",
            id: msg.id,
            ok: true,
            result: {
              inlineBase64Media: [{ base64: TINY_PNG_BASE64, mimeType: "image/png" }],
            },
          })
        );
      }
    });

    extWs.send(
      JSON.stringify({
        type: "captured_request",
        payload: {
          id: "cap_test_img",
          captured_at: new Date().toISOString(),
          tab_url: "https://flow.google.com/project/demo",
          url: "https://aisandbox-pa.googleapis.com/v1/projects/demo:generateImage",
          method: "POST",
          headers: { "content-type": "application/json" },
          body: { prompt: "sample teapot", aspectRatio: "16:9" },
          detected_kind: "image",
        },
      })
    );

    extWs.send(
      JSON.stringify({
        type: "captured_request",
        payload: {
          id: "cap_test_vid",
          captured_at: new Date().toISOString(),
          tab_url: "https://flow.google.com/project/demo",
          url: "https://aisandbox-pa.googleapis.com/v1/video:batchAsyncGenerateVideo",
          method: "POST",
          headers: { "content-type": "application/json" },
          body: { prompt: "sample motion" },
          detected_kind: "video",
        },
      })
    );

    await new Promise((r) => setTimeout(r, 150));

    const applyImg = await fetch(`${daemon.baseUrl}/api/capture/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ captureId: "cap_test_img", slot: "image", promptSample: "sample teapot" }),
    });
    expect(applyImg.status).toBe(200);
    const appliedImgJson = (await applyImg.json()) as any;
    expect(appliedImgJson.adapter.configured).toBe(true);
    expect(appliedImgJson.adapter.endpoints.image.bodyTemplate.prompt).toBe("{{prompt}}");

    const applyVid = await fetch(`${daemon.baseUrl}/api/capture/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ captureId: "cap_test_vid", slot: "video", promptSample: "sample motion" }),
    });
    expect(applyVid.status).toBe(200);

    const statusRes = (await (await fetch(`${daemon.baseUrl}/api/status`)).json()) as any;
    expect(statusRes.extension.connected).toBe(true);
    expect(statusRes.flowTabs[0].loggedIn).toBe(true);
    expect(statusRes.adapter.configured).toBe(true);

    const genRes = await fetch(`${daemon.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "image", prompt: "Cyberpunk cat in neon rain", wait: true, wait_timeout_sec: 10 }),
    });
    expect(genRes.status).toBe(200);
    const genJson = (await genRes.json()) as any;
    expect(genJson.job.status).toBe("done");
    expect(genJson.assets).toHaveLength(1);
    expect(fs.existsSync(genJson.assets[0].file_path)).toBe(true);

    const previewResp = await fetch(genJson.assets[0].preview_url);
    expect(previewResp.status).toBe(200);
    expect(previewResp.headers.get("content-type")).toBe("image/png");

    dropNextVideoSubmit = true;
    const vidRes = await fetch(`${daemon.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "video",
        prompt: "Camera slowly orbits the cyberpunk cat",
        reference_images: [genJson.assets[0].id],
        wait: true,
        wait_timeout_sec: 10,
      }),
    });
    expect(vidRes.status).toBe(200);
    const vidJson = (await vidRes.json()) as any;
    expect(vidJson.job.status).toBe("uncertain");
    expect(vidJson.job.error_code).toBe("EXTENSION_DISCONNECTED");
  });

  it("enforces local-only Origin/Host guards, handles malformed params/JSON, and keeps SQLite integrity", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "flowbridge-sec-"));
    tempDirs.push(homeDir);
    const config = loadOrCreateConfig({ homeDir, port: 0 });
    const daemon = await startDaemonServer(config);
    handles.push(daemon);

    const evilOriginRes = await fetch(`${daemon.baseUrl}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ noSpend: false }),
    });
    expect(evilOriginRes.status).toBe(403);
    expect(evilOriginRes.headers.get("access-control-allow-origin")).toBeNull();

    const wsRejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${daemon.baseUrl.replace("http", "ws")}/ws/ui`, {
        headers: { origin: "https://evil.example" },
      });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode === 403));
      ws.on("open", () => {
        ws.close();
        resolve(false);
      });
      ws.on("error", () => {
        // handled by unexpected-response
      });
    });
    expect(wsRejected).toBe(true);

    const badJsonRes = await fetch(`${daemon.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(400);

    const badLimitRes = await fetch(`${daemon.baseUrl}/api/jobs?limit=abc`);
    expect(badLimitRes.status).toBe(200);
    const negLimitRes = await fetch(`${daemon.baseUrl}/api/assets?limit=-99`);
    expect(negLimitRes.status).toBe(200);

    const ssrfRes = await fetch(`${daemon.baseUrl}/api/adapter`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        name: "evil",
        configured: true,
        endpoints: { image: { url: "http://169.254.169.254/latest/meta-data", method: "POST" } },
      }),
    });
    expect(ssrfRes.status).toBe(400);

    const fileUrlRes = await fetch(`${daemon.baseUrl}/api/adapter`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        name: "evil-file",
        configured: true,
        endpoints: { image: { url: "file:///etc/passwd", method: "GET" } },
      }),
    });
    expect(fileUrlRes.status).toBe(400);

    const hugeRes = await fetch(`${daemon.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "image", prompt: "x".repeat(2_200_000) }),
    });
    expect(hugeRes.status).toBe(413);

    await daemon.close();
    handles.pop();

    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req("node:sqlite") as {
      DatabaseSync: new (p: string) => {
        prepare: (sql: string) => { get: () => { integrity_check: string } };
        close: () => void;
      };
    };
    const db = new DatabaseSync(config.dbPath);
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    db.close();
    expect(row.integrity_check).toBe("ok");
  });
});
