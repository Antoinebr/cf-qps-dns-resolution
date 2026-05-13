import { getDb } from "./db";

export interface StepStats {
  resolver_name: string;
  resolver_address: string;
  protocol: string;
  ramp_step_qps: number;
  total_queries: number;
  success_count: number;
  timeout_count: number;
  nxdomain_count: number;
  servfail_count: number;
  error_count: number;
  success_rate: number;
  latency_avg: number;
  latency_p50: number;
  latency_p95: number;
  latency_p99: number;
  latency_min: number;
  latency_max: number;
  nsid_values: string[];
  source_ports_sample: number[];
}

export interface RunSummary {
  id: number;
  started_at: string;
  finished_at: string | null;
  config_json: string;
  total_queries: number;
}

export function getRuns(): RunSummary[] {
  return getDb()
    .prepare(
      `SELECT r.id, r.started_at, r.finished_at, r.config_json,
              COALESCE(q.cnt, 0) as total_queries
       FROM runs r
       LEFT JOIN (SELECT run_id, COUNT(*) as cnt FROM queries GROUP BY run_id) q ON q.run_id = r.id
       ORDER BY r.id DESC`
    )
    .all() as RunSummary[];
}

export function getStepStats(runId: number): StepStats[] {
  const db = getDb();

  // Get distinct (resolver, protocol, step) combos
  const combos = db
    .prepare(
      `SELECT DISTINCT resolver_name, resolver_address, protocol, ramp_step_qps
       FROM queries WHERE run_id = ?
       ORDER BY ramp_step_qps, protocol, resolver_name`
    )
    .all(runId) as {
    resolver_name: string;
    resolver_address: string;
    protocol: string;
    ramp_step_qps: number;
  }[];

  const results: StepStats[] = [];

  for (const combo of combos) {
    const counts = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) as success,
           SUM(CASE WHEN status = 'TIMEOUT' THEN 1 ELSE 0 END) as timeout,
           SUM(CASE WHEN status = 'NXDOMAIN' THEN 1 ELSE 0 END) as nxdomain,
           SUM(CASE WHEN status = 'SERVFAIL' THEN 1 ELSE 0 END) as servfail,
           SUM(CASE WHEN status = 'ERROR' THEN 1 ELSE 0 END) as error,
           AVG(latency_ms) as avg_lat,
           MIN(latency_ms) as min_lat,
           MAX(latency_ms) as max_lat
         FROM queries
         WHERE run_id = ? AND resolver_name = ? AND protocol = ? AND ramp_step_qps = ?`
      )
      .get(
        runId,
        combo.resolver_name,
        combo.protocol,
        combo.ramp_step_qps
      ) as any;

    // Percentiles via sorted latencies
    const latencies = db
      .prepare(
        `SELECT latency_ms FROM queries
         WHERE run_id = ? AND resolver_name = ? AND protocol = ? AND ramp_step_qps = ?
         ORDER BY latency_ms`
      )
      .all(
        runId,
        combo.resolver_name,
        combo.protocol,
        combo.ramp_step_qps
      ) as { latency_ms: number }[];

    const p = (pct: number) => {
      if (latencies.length === 0) return 0;
      const idx = Math.min(
        Math.floor((pct / 100) * latencies.length),
        latencies.length - 1
      );
      return latencies[idx].latency_ms;
    };

    // Distinct NSIDs observed
    const nsids = db
      .prepare(
        `SELECT DISTINCT nsid FROM queries
         WHERE run_id = ? AND resolver_name = ? AND protocol = ? AND ramp_step_qps = ? AND nsid IS NOT NULL`
      )
      .all(
        runId,
        combo.resolver_name,
        combo.protocol,
        combo.ramp_step_qps
      ) as { nsid: string }[];

    // Sample of source ports (up to 20)
    const ports = db
      .prepare(
        `SELECT DISTINCT source_port FROM queries
         WHERE run_id = ? AND resolver_name = ? AND protocol = ? AND ramp_step_qps = ? AND source_port IS NOT NULL
         LIMIT 20`
      )
      .all(
        runId,
        combo.resolver_name,
        combo.protocol,
        combo.ramp_step_qps
      ) as { source_port: number }[];

    results.push({
      resolver_name: combo.resolver_name,
      resolver_address: combo.resolver_address,
      protocol: combo.protocol,
      ramp_step_qps: combo.ramp_step_qps,
      total_queries: counts.total,
      success_count: counts.success,
      timeout_count: counts.timeout,
      nxdomain_count: counts.nxdomain,
      servfail_count: counts.servfail,
      error_count: counts.error,
      success_rate:
        counts.total > 0 ? (counts.success / counts.total) * 100 : 0,
      latency_avg: counts.avg_lat || 0,
      latency_p50: p(50),
      latency_p95: p(95),
      latency_p99: p(99),
      latency_min: counts.min_lat || 0,
      latency_max: counts.max_lat || 0,
      nsid_values: nsids.map((n) => n.nsid),
      source_ports_sample: ports.map((p) => p.source_port),
    });
  }

  return results;
}

export interface QueryRow {
  id: number;
  timestamp: string;
  resolver_name: string;
  protocol: string;
  domain: string;
  latency_ms: number;
  status: string;
  error_message: string | null;
  ramp_step_qps: number;
  nsid: string | null;
  source_port: number | null;
}

export function getQueries(
  runId: number,
  limit = 500,
  offset = 0
): { rows: QueryRow[]; total: number } {
  const db = getDb();
  const total = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM queries WHERE run_id = ?")
      .get(runId) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      `SELECT id, timestamp, resolver_name, protocol, domain, latency_ms, status, error_message, ramp_step_qps, nsid, source_port
       FROM queries WHERE run_id = ?
       ORDER BY id
       LIMIT ? OFFSET ?`
    )
    .all(runId, limit, offset) as QueryRow[];

  return { rows, total };
}

export function getErrorTimeline(
  runId: number
): {
  timestamp: string;
  resolver_name: string;
  protocol: string;
  status: string;
  latency_ms: number;
  domain: string;
}[] {
  return getDb()
    .prepare(
      `SELECT timestamp, resolver_name, protocol, status, latency_ms, domain
       FROM queries
       WHERE run_id = ? AND status != 'SUCCESS'
       ORDER BY timestamp`
    )
    .all(runId) as any[];
}
