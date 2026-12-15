import fs from "node:fs";
import path from "node:path";
import type { AssetRecord, CapturedRequest, JobRecord, JobStatus } from "@flowbridge/protocol";

export interface StateStore {
  backend: "node:sqlite" | "json-wal";
  insertJob(job: JobRecord): void;
  updateJob(id: string, patch: Partial<JobRecord>): JobRecord | undefined;
  getJob(id: string): JobRecord | undefined;
  listJobs(opts?: { status?: JobStatus; limit?: number }): JobRecord[];
  insertAsset(asset: AssetRecord): void;
  getAsset(id: string): AssetRecord | undefined;
  listAssets(opts?: { query?: string; mode?: "image" | "video"; limit?: number }): AssetRecord[];
  addCapturedRequest(req: CapturedRequest): void;
  listCapturedRequests(limit?: number): CapturedRequest[];
  clearCapturedRequests(): void;
  close(): void;
}

class AtomicJsonStore implements StateStore {
  backend: "json-wal" = "json-wal";
  private filePath: string;
  private state: {
    jobs: Record<string, JobRecord>;
    assets: Record<string, AssetRecord>;
    captures: CapturedRequest[];
  };

  constructor(dbPath: string) {
    this.filePath = dbPath.replace(/\.sqlite$/, ".state.json");
    this.state = { jobs: {}, assets: {}, captures: [] };
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        this.state = {
          jobs: parsed.jobs || {},
          assets: parsed.assets || {},
          captures: parsed.captures || [],
        };
      } catch {
        this.state = { jobs: {}, assets: {}, captures: [] };
      }
    }
  }

  private flush(): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf-8");
    fs.renameSync(tmp, this.filePath);
  }

  insertJob(job: JobRecord): void {
    this.state.jobs[job.id] = job;
    this.flush();
  }

  updateJob(id: string, patch: Partial<JobRecord>): JobRecord | undefined {
    const existing = this.state.jobs[id];
    if (!existing) return undefined;
    const updated: JobRecord = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    this.state.jobs[id] = updated;
    this.flush();
    return updated;
  }

  getJob(id: string): JobRecord | undefined {
    return this.state.jobs[id];
  }

  listJobs(opts?: { status?: JobStatus; limit?: number }): JobRecord[] {
    let items = Object.values(this.state.jobs);
    if (opts?.status) items = items.filter((j) => j.status === opts.status);
    items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return items.slice(0, opts?.limit ?? 50);
  }

  insertAsset(asset: AssetRecord): void {
    this.state.assets[asset.id] = asset;
    this.flush();
  }

  getAsset(id: string): AssetRecord | undefined {
    return this.state.assets[id];
  }

  listAssets(opts?: { query?: string; mode?: "image" | "video"; limit?: number }): AssetRecord[] {
    let items = Object.values(this.state.assets);
    if (opts?.mode) items = items.filter((a) => a.mode === opts.mode);
    if (opts?.query) {
      const q = opts.query.toLowerCase();
      items = items.filter(
        (a) =>
          a.prompt.toLowerCase().includes(q) ||
          a.tags.some((t) => t.toLowerCase().includes(q)) ||
          a.id.toLowerCase().includes(q)
      );
    }
    items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return items.slice(0, opts?.limit ?? 50);
  }

  addCapturedRequest(req: CapturedRequest): void {
    this.state.captures.unshift(req);
    if (this.state.captures.length > 40) this.state.captures.length = 40;
    this.flush();
  }

  listCapturedRequests(limit = 30): CapturedRequest[] {
    return this.state.captures.slice(0, limit);
  }

  clearCapturedRequests(): void {
    this.state.captures = [];
    this.flush();
  }

  close(): void {
    this.flush();
  }
}

class NodeSqliteStore implements StateStore {
  backend: "node:sqlite" = "node:sqlite";
  private db: any;

  constructor(DatabaseSync: any, dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
      CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        created_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at DESC);

      CREATE TABLE IF NOT EXISTS captures (
        id TEXT PRIMARY KEY,
        captured_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );
    `);
  }

  insertJob(job: JobRecord): void {
    this.db
      .prepare("INSERT INTO jobs (id, status, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?)")
      .run(job.id, job.status, job.created_at, job.updated_at, JSON.stringify(job));
  }

  updateJob(id: string, patch: Partial<JobRecord>): JobRecord | undefined {
    const existing = this.getJob(id);
    if (!existing) return undefined;
    const updated: JobRecord = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    this.db
      .prepare("UPDATE jobs SET status = ?, updated_at = ?, payload = ? WHERE id = ?")
      .run(updated.status, updated.updated_at, JSON.stringify(updated), id);
    return updated;
  }

  getJob(id: string): JobRecord | undefined {
    const row = this.db.prepare("SELECT payload FROM jobs WHERE id = ?").get(id) as
      | { payload: string }
      | undefined;
    return row ? (JSON.parse(row.payload) as JobRecord) : undefined;
  }

  listJobs(opts?: { status?: JobStatus; limit?: number }): JobRecord[] {
    const limit = opts?.limit ?? 50;
    const rows = opts?.status
      ? (this.db
          .prepare("SELECT payload FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?")
          .all(opts.status, limit) as { payload: string }[])
      : (this.db
          .prepare("SELECT payload FROM jobs ORDER BY created_at DESC LIMIT ?")
          .all(limit) as { payload: string }[]);
    return rows.map((r) => JSON.parse(r.payload) as JobRecord);
  }

  insertAsset(asset: AssetRecord): void {
    this.db
      .prepare("INSERT INTO assets (id, job_id, mode, created_at, payload) VALUES (?, ?, ?, ?, ?)")
      .run(asset.id, asset.job_id, asset.mode, asset.created_at, JSON.stringify(asset));
  }

  getAsset(id: string): AssetRecord | undefined {
    const row = this.db.prepare("SELECT payload FROM assets WHERE id = ?").get(id) as
      | { payload: string }
      | undefined;
    return row ? (JSON.parse(row.payload) as AssetRecord) : undefined;
  }

  listAssets(opts?: { query?: string; mode?: "image" | "video"; limit?: number }): AssetRecord[] {
    const rows = opts?.mode
      ? (this.db
          .prepare("SELECT payload FROM assets WHERE mode = ? ORDER BY created_at DESC LIMIT 200")
          .all(opts.mode) as { payload: string }[])
      : (this.db
          .prepare("SELECT payload FROM assets ORDER BY created_at DESC LIMIT 200")
          .all() as { payload: string }[]);
    let items = rows.map((r) => JSON.parse(r.payload) as AssetRecord);
    if (opts?.query) {
      const q = opts.query.toLowerCase();
      items = items.filter(
        (a) =>
          a.prompt.toLowerCase().includes(q) ||
          a.tags.some((t) => t.toLowerCase().includes(q)) ||
          a.id.toLowerCase().includes(q)
      );
    }
    return items.slice(0, opts?.limit ?? 50);
  }

  addCapturedRequest(req: CapturedRequest): void {
    this.db
      .prepare("INSERT OR REPLACE INTO captures (id, captured_at, payload) VALUES (?, ?, ?)")
      .run(req.id, req.captured_at, JSON.stringify(req));
    this.db.exec(`
      DELETE FROM captures WHERE id NOT IN (
        SELECT id FROM captures ORDER BY captured_at DESC LIMIT 40
      );
    `);
  }

  listCapturedRequests(limit = 30): CapturedRequest[] {
    const rows = this.db
      .prepare("SELECT payload FROM captures ORDER BY captured_at DESC LIMIT ?")
      .all(limit) as { payload: string }[];
    return rows.map((r) => JSON.parse(r.payload) as CapturedRequest);
  }

  clearCapturedRequests(): void {
    this.db.exec("DELETE FROM captures;");
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function createStateStore(dbPath: string): Promise<StateStore> {
  try {
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const sqliteMod = req("node:sqlite");
    if (sqliteMod?.DatabaseSync) {
      return new NodeSqliteStore(sqliteMod.DatabaseSync, dbPath);
    }
  } catch {
    try {
      const sqliteMod = await import("node:sqlite" as string);
      if (sqliteMod?.DatabaseSync) {
        return new NodeSqliteStore(sqliteMod.DatabaseSync, dbPath);
      }
    } catch {
      // Fall through to pure-JS atomic JSON store
    }
  }
  return new AtomicJsonStore(dbPath);
}
