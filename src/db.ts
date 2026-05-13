import Database from "better-sqlite3";
import type { Config, Protocol } from "./config";

export interface QueryRecord {
  run_id: number;
  timestamp: string;
  resolver_name: string;
  resolver_address: string;
  domain: string;
  latency_ms: number;
  status: "SUCCESS" | "TIMEOUT" | "NXDOMAIN" | "SERVFAIL" | "ERROR";
  error_message: string | null;
  ramp_step_qps: number;
  answers: string | null;
  nsid: string | null;
  source_port: number | null;
  protocol: Protocol;
}

let db: Database.Database;

export function initDb(config: Config): Database.Database {
  db = new Database(config.dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      config_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      resolver_name TEXT NOT NULL,
      resolver_address TEXT NOT NULL,
      domain TEXT NOT NULL,
      latency_ms REAL NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      ramp_step_qps INTEGER NOT NULL,
      answers TEXT,
      nsid TEXT,
      source_port INTEGER,
      protocol TEXT NOT NULL DEFAULT 'UDP',
      FOREIGN KEY (run_id) REFERENCES runs(id)
    );

    CREATE INDEX IF NOT EXISTS idx_queries_run_id ON queries(run_id);
    CREATE INDEX IF NOT EXISTS idx_queries_run_step ON queries(run_id, ramp_step_qps);
    CREATE INDEX IF NOT EXISTS idx_queries_status ON queries(run_id, status);
    CREATE INDEX IF NOT EXISTS idx_queries_protocol ON queries(run_id, protocol);
  `);

  return db;
}

export function getDb(): Database.Database {
  if (!db) throw new Error("Database not initialized. Call initDb() first.");
  return db;
}

export function createRun(config: Config): number {
  const stmt = getDb().prepare(
    "INSERT INTO runs (started_at, config_json) VALUES (?, ?)"
  );
  const result = stmt.run(new Date().toISOString(), JSON.stringify(config));
  return result.lastInsertRowid as number;
}

export function finishRun(runId: number): void {
  getDb()
    .prepare("UPDATE runs SET finished_at = ? WHERE id = ?")
    .run(new Date().toISOString(), runId);
}

export function insertQueries(records: QueryRecord[]): void {
  const stmt = getDb().prepare(`
    INSERT INTO queries (run_id, timestamp, resolver_name, resolver_address, domain, latency_ms, status, error_message, ramp_step_qps, answers, nsid, source_port, protocol)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = getDb().transaction((rows: QueryRecord[]) => {
    for (const r of rows) {
      stmt.run(
        r.run_id,
        r.timestamp,
        r.resolver_name,
        r.resolver_address,
        r.domain,
        r.latency_ms,
        r.status,
        r.error_message,
        r.ramp_step_qps,
        r.answers,
        r.nsid,
        r.source_port,
        r.protocol
      );
    }
  });

  tx(records);
}
