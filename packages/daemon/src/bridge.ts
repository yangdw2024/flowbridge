import crypto from "node:crypto";
import type { WebSocket } from "ws";
import {
  BridgeEventSchema,
  BridgeRpcResponseSchema,
  type BridgeRpcRequest,
  type CapturedRequest,
  type ExtensionTabInfo,
} from "@flowbridge/protocol";

interface PendingCall {
  resolve: (value: any) => void;
  reject: (err: Error & { code?: string }) => void;
  timer: NodeJS.Timeout;
}

export class ExtensionBridge {
  private ws: WebSocket | null = null;
  private extensionVersion: string | null = null;
  private connectedAt: string | null = null;
  private lastSeenAt: string | null = null;
  private pending = new Map<string, PendingCall>();
  private onCaptureCallback: ((req: CapturedRequest) => void) | null = null;
  private onStateChangeCallback: (() => void) | null = null;

  onCapture(cb: (req: CapturedRequest) => void): void {
    this.onCaptureCallback = cb;
  }

  onStateChange(cb: () => void): void {
    this.onStateChangeCallback = cb;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === 1;
  }

  getConnectionInfo() {
    return {
      connected: this.isConnected(),
      extensionVersion: this.extensionVersion,
      connectedAt: this.connectedAt,
      lastSeenAt: this.lastSeenAt,
    };
  }

  attachSocket(ws: WebSocket): void {
    if (this.ws && this.ws !== ws) {
      try {
        this.ws.close(1000, "Replaced by new extension connection");
      } catch {
        // ignore close error
      }
    }
    this.ws = ws;
    this.connectedAt = new Date().toISOString();
    this.lastSeenAt = this.connectedAt;
    this.onStateChangeCallback?.();

    ws.on("message", (raw) => {
      this.lastSeenAt = new Date().toISOString();
      let parsed: any;
      try {
        parsed = JSON.parse(raw.toString("utf-8"));
      } catch {
        return;
      }

      if (parsed?.type === "rpc_response") {
        const res = BridgeRpcResponseSchema.safeParse(parsed);
        if (!res.success) return;
        const call = this.pending.get(res.data.id);
        if (!call) return;
        clearTimeout(call.timer);
        this.pending.delete(res.data.id);
        if (res.data.ok) {
          call.resolve(res.data.result);
        } else {
          const err = new Error(res.data.error?.message || "Extension RPC error") as Error & {
            code?: string;
          };
          err.code = res.data.error?.code || "EXTENSION_RPC_ERROR";
          call.reject(err);
        }
        return;
      }

      const evt = BridgeEventSchema.safeParse(parsed);
      if (!evt.success) return;

      switch (evt.data.type) {
        case "hello":
          this.extensionVersion = evt.data.extensionVersion;
          this.onStateChangeCallback?.();
          break;
        case "ping":
          this.sendRaw({ type: "pong", ts: Date.now() });
          break;
        case "captured_request":
          this.onCaptureCallback?.(evt.data.payload);
          break;
      }
    });

    ws.on("close", () => {
      if (this.ws === ws) {
        this.ws = null;
        this.onStateChangeCallback?.();
        for (const [id, call] of this.pending.entries()) {
          clearTimeout(call.timer);
          const err = new Error("Chrome extension disconnected during RPC call") as Error & {
            code?: string;
          };
          err.code = "EXTENSION_DISCONNECTED";
          call.reject(err);
          this.pending.delete(id);
        }
      }
    });
  }

  close(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  private sendRaw(payload: unknown): void {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  async call<T = any>(
    method: BridgeRpcRequest["method"],
    params: Record<string, unknown> = {},
    timeoutMs = 45_000
  ): Promise<T> {
    if (!this.isConnected()) {
      const err = new Error(
        "Chrome extension is not connected. Load packages/extension in Chrome and open flow.google.com."
      ) as Error & { code?: string };
      err.code = "EXTENSION_OFFLINE";
      throw err;
    }

    const id = crypto.randomUUID();
    const request: BridgeRpcRequest = {
      type: "rpc_request",
      id,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const err = new Error(`Extension RPC '${method}' timed out after ${timeoutMs}ms`) as Error & {
          code?: string;
        };
        err.code = "RPC_TIMEOUT";
        reject(err);
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.sendRaw(request);
    });
  }

  async getTabStatus(): Promise<{ tabs: ExtensionTabInfo[]; captureEnabled: boolean }> {
    return this.call("get_status", {}, 8_000);
  }
}
