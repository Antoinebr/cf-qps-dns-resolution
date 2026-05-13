import dns from "node:dns";
import fs from "node:fs";
import type { Config } from "./config";
import { createRun, finishRun, insertQueries, type QueryRecord } from "./db";

function loadDomains(filePath: string): string[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const domains = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (domains.length === 0) {
    throw new Error(`No domains found in ${filePath}`);
  }
  return domains;
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function classifyError(err: NodeJS.ErrnoException): QueryRecord["status"] {
  switch (err.code) {
    case "ETIMEOUT":
    case "TIMEOUT":
    case "EAI_AGAIN":
      return "TIMEOUT";
    case "ENOTFOUND":
    case "ENODATA":
      return "NXDOMAIN";
    case "ESERVFAIL":
      return "SERVFAIL";
    default:
      return "ERROR";
  }
}

function resolveSingle(
  resolver: dns.Resolver,
  domain: string,
  timeoutMs: number
): Promise<{ addresses: string[] | null; latencyMs: number; status: QueryRecord["status"]; error: string | null }> {
  const start = performance.now();

  const dnsPromise = new Promise<{ addresses: string[] | null; latencyMs: number; status: QueryRecord["status"]; error: string | null }>((resolve) => {
    resolver.resolve4(domain, (err, addresses) => {
      const latencyMs = performance.now() - start;
      if (err) {
        resolve({
          addresses: null,
          latencyMs,
          status: classifyError(err),
          error: `${err.code}: ${err.message}`,
        });
      } else {
        resolve({
          addresses,
          latencyMs,
          status: "SUCCESS",
          error: null,
        });
      }
    });
  });

  const timeoutPromise = new Promise<{ addresses: string[] | null; latencyMs: number; status: QueryRecord["status"]; error: string | null }>((resolve) => {
    setTimeout(() => {
      resolve({
        addresses: null,
        latencyMs: performance.now() - start,
        status: "TIMEOUT",
        error: `TIMEOUT: query exceeded ${timeoutMs}ms`,
      });
    }, timeoutMs);
  });

  return Promise.race([dnsPromise, timeoutPromise]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function runBenchmark(config: Config): Promise<number> {
  const domains = loadDomains(config.domainsFile);
  const runId = createRun(config);

  console.log(`\n=== Benchmark run #${runId} started ===`);
  console.log(
    `Resolvers: ${config.resolvers.map((r) => `${r.name} (${r.address})`).join(", ")}`
  );
  console.log(`Ramp steps: ${config.rampSteps.join(", ")} QPS`);
  console.log(`Step duration: ${config.stepDurationSec}s`);
  console.log(`Timeout: ${config.timeoutMs}ms`);
  console.log(`Domains loaded: ${domains.length}`);
  console.log("");

  for (const targetQps of config.rampSteps) {
    console.log(`--- Step: ${targetQps} QPS (${config.stepDurationSec}s) ---`);

    // Per-resolver QPS = targetQps (each resolver gets the full rate)
    for (const resolverCfg of config.resolvers) {
      const resolver = new dns.Resolver({ timeout: config.timeoutMs, tries: 1 });
      resolver.setServers([resolverCfg.address]);

      const intervalMs = 1000 / targetQps;
      const totalQueries = targetQps * config.stepDurationSec;
      const buffer: QueryRecord[] = [];
      const pending: Promise<void>[] = [];

      let sent = 0;
      const stepStart = performance.now();

      for (let i = 0; i < totalQueries; i++) {
        const domain = pickRandom(domains);
        const queryTimestamp = new Date().toISOString();

        const p = resolveSingle(resolver, domain, config.timeoutMs).then((result) => {
          buffer.push({
            run_id: runId,
            timestamp: queryTimestamp,
            resolver_name: resolverCfg.name,
            resolver_address: resolverCfg.address,
            domain,
            latency_ms: result.latencyMs,
            status: result.status,
            error_message: result.error,
            ramp_step_qps: targetQps,
            answers: result.addresses ? result.addresses.join(",") : null,
          });
        });
        pending.push(p);
        sent++;

        // Flush buffer periodically
        if (buffer.length >= 200) {
          insertQueries(buffer.splice(0));
        }

        // Pace the queries
        const elapsed = performance.now() - stepStart;
        const expectedElapsed = sent * intervalMs;
        const drift = expectedElapsed - elapsed;
        if (drift > 1) {
          await sleep(drift);
        }
      }

      // Wait for all in-flight queries
      await Promise.all(pending);

      // Flush remaining
      if (buffer.length > 0) {
        insertQueries(buffer.splice(0));
      }

      // Quick stats for this step+resolver
      const successCount = buffer.length; // already flushed, query DB
      const stepElapsed = ((performance.now() - stepStart) / 1000).toFixed(1);
      console.log(
        `  ${resolverCfg.name}: sent ${sent} queries in ${stepElapsed}s`
      );
    }
  }

  finishRun(runId);
  console.log(`\n=== Benchmark run #${runId} finished ===\n`);
  return runId;
}
