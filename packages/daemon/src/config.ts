import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { FlowAdapterConfigSchema, type FlowAdapterConfig } from "@flowbridge/protocol";

export interface DaemonConfig {
  port: number;
  host: string;
  token: string;
  noSpend: boolean;
  maxCreditsPerJob: number;
  homeDir: string;
  assetsDir: string;
  dbPath: string;
  adapterPath: string;
}

export function getHomeDir(overrideHome?: string): string {
  const dir = overrideHome || process.env.FLOWBRIDGE_HOME || path.join(os.homedir(), ".flowbridge");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadOrCreateConfig(cliOverrides?: {
  port?: number;
  noSpend?: boolean;
  homeDir?: string;
  maxCreditsPerJob?: number;
}): DaemonConfig {
  const homeDir = getHomeDir(cliOverrides?.homeDir);
  const assetsDir = path.join(homeDir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  const configPath = path.join(homeDir, "config.json");
  let persisted: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      persisted = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch {
      persisted = {};
    }
  }

  const token =
    process.env.FLOWBRIDGE_TOKEN ||
    (typeof persisted.token === "string" && persisted.token.length >= 16
      ? persisted.token
      : crypto.randomBytes(24).toString("hex"));

  const port =
    cliOverrides?.port !== undefined
      ? cliOverrides.port
      : process.env.FLOWBRIDGE_PORT
        ? Number(process.env.FLOWBRIDGE_PORT)
        : typeof persisted.port === "number"
          ? persisted.port
          : 18765;

  const noSpend =
    cliOverrides?.noSpend ??
    (process.env.FLOWBRIDGE_NO_SPEND === "1" || process.env.FLOWBRIDGE_NO_SPEND === "true"
      ? true
      : typeof persisted.noSpend === "boolean"
        ? persisted.noSpend
        : false);

  const maxCreditsPerJob =
    cliOverrides?.maxCreditsPerJob ??
    (typeof persisted.maxCreditsPerJob === "number" ? persisted.maxCreditsPerJob : 200);

  const toSave = { token, port, noSpend, maxCreditsPerJob };
  fs.writeFileSync(configPath, JSON.stringify(toSave, null, 2), "utf-8");

  return {
    port,
    host: "127.0.0.1",
    token,
    noSpend,
    maxCreditsPerJob,
    homeDir,
    assetsDir,
    dbPath: path.join(homeDir, "flowbridge.sqlite"),
    adapterPath: path.join(homeDir, "adapter.json"),
  };
}

export function saveConfigPatch(
  homeDir: string,
  patch: Partial<{ noSpend: boolean; maxCreditsPerJob: number }>
): void {
  const configPath = path.join(homeDir, "config.json");
  let current: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    try {
      current = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch {
      current = {};
    }
  }
  const merged = { ...current, ...patch };
  fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), "utf-8");
}

export function loadAdapter(adapterPath: string): FlowAdapterConfig {
  if (fs.existsSync(adapterPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(adapterPath, "utf-8"));
      return FlowAdapterConfigSchema.parse(raw);
    } catch {
      // Fall back to default uncalibrated adapter
    }
  }
  const defaultAdapter = FlowAdapterConfigSchema.parse({
    version: 1,
    name: "google-flow-default",
    configured: false,
    recaptchaAction: "VIDEO_GENERATION",
    endpoints: {},
  });
  fs.writeFileSync(adapterPath, JSON.stringify(defaultAdapter, null, 2), "utf-8");
  return defaultAdapter;
}

export function saveAdapter(adapterPath: string, adapter: FlowAdapterConfig): FlowAdapterConfig {
  const validated = FlowAdapterConfigSchema.parse({
    ...adapter,
    updated_at: new Date().toISOString(),
  });
  fs.writeFileSync(adapterPath, JSON.stringify(validated, null, 2), "utf-8");
  return validated;
}
