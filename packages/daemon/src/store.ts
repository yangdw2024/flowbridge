import fs from "node:fs";
import path from "node:path";
import type {
  AssetPatch,
  AssetRecord,
  BatchRecord,
  CapturedRequest,
  JobRecord,
  JobStatus,
} from "@flowbridge/protocol";

export interface AssetQueryOptions {
  query?: string;
  mode?: "image" | "video";
  project_name?: string;
  shot_id?: string;
  batch_id?: string;
  hero_only?: boolean;
  include_rejected?: boolean;
  limit?: number;
}

export interface StateStore {
  backend: "node:sqlite" | "json-wal";
  insertJob(job: JobRecord): void;
  updateJob(id: string, patch: Partial<JobRecord>): JobRecord | undefined;
  getJob(id: string): JobRecord | undefined;
  listJobs(opts?: { status?: JobStatus; batch_id?: string; limit?: number }): JobRecord[];
  insertBatch(batch: BatchRecord): void;
  updateBatch(id: string, patch: Partial<BatchRecord>): BatchRecord | undefined;
  getBatch(id: string): BatchRecord | undefined;
  listBatches(limit?: number): BatchRecord[];
  insertAsset(asset: AssetRecord): void;
  updateAsset(id: string, patch: AssetPatch): AssetRecord | undefined;
  getAsset(id: string): AssetRecord | undefined;
  listAssets(opts?: AssetQueryOptions): AssetRecord[];
  addCapturedRequest(req: CapturedRequest): void;
  listCapturedRequests(limit?: number): CapturedRequest[];
  clearCapturedRequests(): void;
  close(): void;
}

function matchesAssetFilters(a: AssetRecord, opts?: AssetQueryOptions): boolean {
  if (opts?.mode && a.mode !== opts.mode) return false;
  if (opts?.project_name && a.project_name !== opts.project_name) return false;
  if (opts?.shot_id && a.shot_id !== opts.shot_id) return false;
  if (opts?.batch_id && a.batch_id !== opts.batch_id) return false;
  if (opts?.hero_only && !a.hero_pick) return false;
  if (opts?.include_rejected === false && a.rejected) return false;
  if (opts?.query) {
    const q = opts.query.toLowerCase();
    const hit =
      a.prompt.toLowerCase().includes(q) ||
      a.tags.some((t) => t.toLowerCase().includes(q)) ||
      a.id.toLowerCase().includes(q) ||
      (a.project_name?.toLowerCase().includes(q) ?? false) ||
      (a.shot_id?.toLowerCase().includes(q) ?? false);
    if (!hit) return false;
  }
  return true;
}

function isSameShotGroup(a: AssetRecord, b: AssetRecord): boolean {
  if (a.id === b.id) return false;
  if (a.project_name && a.shot_id && b.project_name === a.project_name && b.shot_id === a.shot_id) {
    return true;
  }
  return a.job_id === b.job_id;
}

class AtomicJsonStore implements StateStore {
  backend: "json-wal" = "json-wal";
  private filePath: string;
  private state: {
    jobs: Record<string, JobRecord>;
    batches: Record<string, BatchRecord>;
    assets: Record<string, AssetRecord>;
    captures: CapturedRequest[];
  };

  constructor(dbPath: string) {
    this.filePath = dbPath.replace(/\.sqlite$/, ".state.json");
    this.state = { jobs: {}, batches: {}, assets: {}, captures: [] };
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        this.state = {
          jobs: parsed.jobs || {},
          batches: parsed.batches || {},
          assets: parsed.assets || {},
          captures: parsed.captures || [],
        };
      } catch {
        this.state = { jobs: {}, batches: {}, assets: {}, captures: [] };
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

  listJobs(opts?: { status?: JobStatus; batch_id?: string; limit?: number }): JobRecord[] {
    let items = Object.values(this.state.jobs);
    if (opts?.status) items = items.filter((j) => j.status === opts.status);
    if (opts?.batch_id) items = items.filter((j) => j.batch_id === opts.batch_id);
    items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return items.slice(0, opts?.limit ?? 50);
  }

  insertBatch(batch: BatchRecord): void {
    this.state.batches[batch.id] = batch;
    this.flush();
  }

  updateBatch(id: string, patch: Partial<BatchRecord>): BatchRecord | undefined {
    const existing = this.state.batches[id];
    if (!existing) return undefined;
    const updated: BatchRecord = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    this.state.batches[id] = updated;
    this.flush();
    return updated;
  }

  getBatch(id: string): BatchRecord | undefined {
    return this.state.batches[id];
  }

  listBatches(limit = 50): BatchRecord[] {
    return Object.values(this.state.batches)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }

  insertAsset(asset: AssetRecord): void {
    this.state.assets[asset.id] = asset;
    this.flush();
  }

  updateAsset(id: string, patch: AssetPatch): AssetRecord | undefined {
    const existing = this.state.assets[id];
    if (!existing) return undefined;
    const updated: AssetRecord = {
      ...existing,
      ...patch,
    };
    if (patch.hero_pick === true) {
      updated.rejected = false;
      for (const other of Object.values(this.state.assets)) {
        if (isSameShotGroup(updated, other) && other.hero_pick) {
          this.state.assets[other.id] = { ...other, hero_pick: false };
        }
      }
    } else if (patch.rejected === true) {
      updated.hero_pick = false;
    }
    this.state.assets[id] = updated;
    this.flush();
    return updated;
  }

  getAsset(id: string): AssetRecord | undefined {
    return this.state.assets[id];
  }

  listAssets(opts?: AssetQueryOptions): AssetRecord[] {
    const items = Object.values(this.state.assets)
      .filter((a) => matchesAssetFilters(a, opts))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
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

      CREATE TABLE IF NOT EXISTS batches (
        id TEXT PRIMARY KEY,
        project_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_batches_created ON batches(created_at DESC);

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

  listJobs(opts?: { status?: JobStatus; batch_id?: string; limit?: number }): JobRecord[] {
    const limit = opts?.limit ?? 50;
    const fetchLimit = opts?.batch_id ? 500 : limit;
    const rows = opts?.status
      ? (this.db
          .prepare("SELECT payload FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?")
          .all(opts.status, fetchLimit) as { payload: string }[])
      : (this.db
          .prepare("SELECT payload FROM jobs ORDER BY created_at DESC LIMIT ?")
          .all(fetchLimit) as { payload: string }[]);
    let items = rows.map((r) => JSON.parse(r.payload) as JobRecord);
    if (opts?.batch_id) {
      items = items.filter((j) => j.batch_id === opts.batch_id);
    }
    return items.slice(0, limit);
  }

  insertBatch(batch: BatchRecord): void {
    this.db
      .prepare("INSERT INTO batches (id, project_name, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?)")
      .run(batch.id, batch.project_name, batch.created_at, batch.updated_at, JSON.stringify(batch));
  }

  updateBatch(id: string, patch: Partial<BatchRecord>): BatchRecord | undefined {
    const existing = this.getBatch(id);
    if (!existing) return undefined;
    const updated: BatchRecord = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    this.db
      .prepare("UPDATE batches SET project_name = ?, updated_at = ?, payload = ? WHERE id = ?")
      .run(updated.project_name, updated.updated_at, JSON.stringify(updated), id);
    return updated;
  }

  getBatch(id: string): BatchRecord | undefined {
    const row = this.db.prepare("SELECT payload FROM batches WHERE id = ?").get(id) as
      | { payload: string }
      | undefined;
    return row ? (JSON.parse(row.payload) as BatchRecord) : undefined;
  }

  listBatches(limit = 50): BatchRecord[] {
    const rows = this.db
      .prepare("SELECT payload FROM batches ORDER BY created_at DESC LIMIT ?")
      .all(limit) as { payload: string }[];
    return rows.map((r) => JSON.parse(r.payload) as BatchRecord);
  }

  insertAsset(asset: AssetRecord): void {
    this.db
      .prepare("INSERT INTO assets (id, job_id, mode, created_at, payload) VALUES (?, ?, ?, ?, ?)")
      .run(asset.id, asset.job_id, asset.mode, asset.created_at, JSON.stringify(asset));
  }

  updateAsset(id: string, patch: AssetPatch): AssetRecord | undefined {
    const existing = this.getAsset(id);
    if (!existing) return undefined;
    const updated: AssetRecord = {
      ...existing,
      ...patch,
    };
    if (patch.hero_pick === true) {
      updated.rejected = false;
      const allRows = this.db
        .prepare("SELECT payload FROM assets ORDER BY created_at DESC LIMIT 500")
        .all() as { payload: string }[];
      const updateStmt = this.db.prepare("UPDATE assets SET payload = ? WHERE id = ?");
      for (const row of allRows) {
        const other = JSON.parse(row.payload) as AssetRecord;
        if (isSameShotGroup(updated, other) && other.hero_pick) {
          updateStmt.run(JSON.stringify({ ...other, hero_pick: false }), other.id);
        }
      }
    } else if (patch.rejected === true) {
      updated.hero_pick = false;
    }
    this.db.prepare("UPDATE assets SET payload = ? WHERE id = ?").run(JSON.stringify(updated), id);
    return updated;
  }

  getAsset(id: string): AssetRecord | undefined {
    const row = this.db.prepare("SELECT payload FROM assets WHERE id = ?").get(id) as
      | { payload: string }
      | undefined;
    return row ? (JSON.parse(row.payload) as AssetRecord) : undefined;
  }

  listAssets(opts?: AssetQueryOptions): AssetRecord[] {
    const rows = opts?.mode
      ? (this.db
          .prepare("SELECT payload FROM assets WHERE mode = ? ORDER BY created_at DESC LIMIT 500")
          .all(opts.mode) as { payload: string }[])
      : (this.db
          .prepare("SELECT payload FROM assets ORDER BY created_at DESC LIMIT 500")
          .all() as { payload: string }[]);
    const items = rows
      .map((r) => JSON.parse(r.payload) as AssetRecord)
      .filter((a) => matchesAssetFilters(a, opts));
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
