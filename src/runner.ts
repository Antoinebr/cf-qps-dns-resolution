import dgram from "node:dgram";
import tls from "node:tls";
import fs from "node:fs";
import dnsPacket from "dns-packet";
import type { Config, ResolverConfig, Protocol } from "./config";
import { createRun, finishRun, insertQueries, type QueryRecord } from "./db";

// ─── Helpers ───────────────────────────────────────────────────────────────

function loadDomains(filePath: string): string[] {
  const content = fs.readFileSync(filePath, "utf-8");
  const domains = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (domains.length === 0) throw new Error(`No domains found in ${filePath}`);
  return domains;
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface DnsResult {
  addresses: string[] | null;
  latencyMs: number;
  status: QueryRecord["status"];
  error: string | null;
  nsid: string | null;
  sourcePort: number | null;
}

/** Build a dns-packet query with EDNS0 NSID request */
function buildQuery(domain: string): dnsPacket.Packet {
  return {
    type: "query",
    id: Math.floor(Math.random() * 0xffff),
    flags: dnsPacket.RECURSION_DESIRED,
    questions: [{ type: "A", name: domain }],
    additionals: [
      {
        type: "OPT",
        name: ".",
        udpPayloadSize: 4096,
        flags: 0,
        options: [
          { code: 3 /* NSID */, data: Buffer.alloc(0) } as any,
        ],
      } as any,
    ],
  };
}

/** Extract NSID string from a decoded dns-packet response */
function extractNsid(response: dnsPacket.DecodedPacket): string | null {
  const opt = response.additionals?.find((a) => a.type === "OPT") as any;
  if (!opt?.options) return null;
  const nsidOpt = opt.options.find(
    (o: any) => o.code === 3 || o.type === "NSID"
  );
  if (!nsidOpt?.data || nsidOpt.data.length === 0) return null;
  return nsidOpt.data.toString("ascii");
}

/** Extract A record answers from a decoded response */
function extractAnswers(response: dnsPacket.DecodedPacket): string[] | null {
  const aRecords = response.answers?.filter((a) => a.type === "A") as any[];
  if (!aRecords || aRecords.length === 0) return null;
  return aRecords.map((a: any) => a.data);
}

/** Classify DNS rcode into our status */
function classifyRcode(response: dnsPacket.DecodedPacket): QueryRecord["status"] {
  // rcode is in the lower 4 bits of flags
  const rcode = (response.flags || 0) & 0x0f;
  switch (rcode) {
    case 0: // NOERROR
      return "SUCCESS";
    case 2: // SERVFAIL
      return "SERVFAIL";
    case 3: // NXDOMAIN
      return "NXDOMAIN";
    default:
      return "ERROR";
  }
}

// ─── UDP Transport ─────────────────────────────────────────────────────────

function resolveUdp(
  resolverAddress: string,
  domain: string,
  timeoutMs: number
): Promise<DnsResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const query = buildQuery(domain);
    const buf = dnsPacket.encode(query);
    const socket = dgram.createSocket("udp4");
    let done = false;

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.close();
      resolve({
        addresses: null,
        latencyMs: performance.now() - start,
        status: "TIMEOUT",
        error: `TIMEOUT: query exceeded ${timeoutMs}ms`,
        nsid: null,
        sourcePort: null,
      });
    }, timeoutMs);

    socket.on("message", (msg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const latencyMs = performance.now() - start;
      let sourcePort: number | null = null;
      try {
        sourcePort = socket.address().port;
      } catch {}
      socket.close();

      try {
        const response = dnsPacket.decode(msg);
        const status = classifyRcode(response);
        resolve({
          addresses: status === "SUCCESS" ? extractAnswers(response) : null,
          latencyMs,
          status,
          error: status !== "SUCCESS" ? `RCODE: ${status}` : null,
          nsid: extractNsid(response),
          sourcePort,
        });
      } catch (err: any) {
        resolve({
          addresses: null,
          latencyMs,
          status: "ERROR",
          error: `DECODE: ${err.message}`,
          nsid: null,
          sourcePort,
        });
      }
    });

    socket.on("error", (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      resolve({
        addresses: null,
        latencyMs: performance.now() - start,
        status: "ERROR",
        error: `UDP: ${err.message}`,
        nsid: null,
        sourcePort: null,
      });
    });

    socket.send(buf, 0, buf.length, 53, resolverAddress);
  });
}

// ─── DoH Transport ─────────────────────────────────────────────────────────

async function resolveDoh(
  resolverAddress: string,
  dohUrl: string | undefined,
  domain: string,
  timeoutMs: number
): Promise<DnsResult> {
  const url = dohUrl || `https://${resolverAddress}/dns-query`;
  const start = performance.now();
  const query = buildQuery(domain);
  const buf = dnsPacket.encode(query);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/dns-message",
        Accept: "application/dns-message",
      },
      body: buf,
      signal: controller.signal,
    });

    clearTimeout(timer);
    const latencyMs = performance.now() - start;
    const responseBuffer = Buffer.from(await response.arrayBuffer());
    const decoded = dnsPacket.decode(responseBuffer);
    const status = classifyRcode(decoded);

    return {
      addresses: status === "SUCCESS" ? extractAnswers(decoded) : null,
      latencyMs,
      status,
      error: status !== "SUCCESS" ? `RCODE: ${status}` : null,
      nsid: extractNsid(decoded),
      sourcePort: null, // not applicable for HTTPS
    };
  } catch (err: any) {
    const latencyMs = performance.now() - start;
    if (err.name === "AbortError") {
      return {
        addresses: null,
        latencyMs,
        status: "TIMEOUT",
        error: `TIMEOUT: DoH query exceeded ${timeoutMs}ms`,
        nsid: null,
        sourcePort: null,
      };
    }
    return {
      addresses: null,
      latencyMs,
      status: "ERROR",
      error: `DoH: ${err.message}`,
      nsid: null,
      sourcePort: null,
    };
  }
}

// ─── DoT Transport ─────────────────────────────────────────────────────────

function resolveDot(
  resolverAddress: string,
  dotHostname: string | undefined,
  domain: string,
  timeoutMs: number
): Promise<DnsResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const query = buildQuery(domain);
    const buf = dnsPacket.streamEncode(query);
    let done = false;

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({
        addresses: null,
        latencyMs: performance.now() - start,
        status: "TIMEOUT",
        error: `TIMEOUT: DoT query exceeded ${timeoutMs}ms`,
        nsid: null,
        sourcePort: null,
      });
    }, timeoutMs);

    const socket = tls.connect(
      853,
      resolverAddress,
      {
        servername: dotHostname || resolverAddress,
        rejectUnauthorized: true,
      },
      () => {
        socket.write(buf);
      }
    );

    let data = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      if (done) return;
      data = Buffer.concat([data, chunk]);
      if (data.length < 2) return;
      const msgLen = data.readUInt16BE(0);
      if (data.length >= msgLen + 2) {
        done = true;
        clearTimeout(timer);
        const latencyMs = performance.now() - start;
        let sourcePort: number | null = null;
        try {
          sourcePort = (socket as any).localPort || null;
        } catch {}
        socket.destroy();

        try {
          const decoded = dnsPacket.streamDecode(data);
          const status = classifyRcode(decoded as dnsPacket.DecodedPacket);
          resolve({
            addresses:
              status === "SUCCESS"
                ? extractAnswers(decoded as dnsPacket.DecodedPacket)
                : null,
            latencyMs,
            status,
            error: status !== "SUCCESS" ? `RCODE: ${status}` : null,
            nsid: extractNsid(decoded as dnsPacket.DecodedPacket),
            sourcePort,
          });
        } catch (err: any) {
          resolve({
            addresses: null,
            latencyMs,
            status: "ERROR",
            error: `DECODE: ${err.message}`,
            nsid: null,
            sourcePort,
          });
        }
      }
    });

    socket.on("error", (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({
        addresses: null,
        latencyMs: performance.now() - start,
        status: "ERROR",
        error: `DoT: ${err.message}`,
        nsid: null,
        sourcePort: null,
      });
    });
  });
}

// ─── Dispatch ──────────────────────────────────────────────────────────────

function resolveSingle(
  protocol: Protocol,
  resolverCfg: ResolverConfig,
  domain: string,
  timeoutMs: number
): Promise<DnsResult> {
  switch (protocol) {
    case "UDP":
      return resolveUdp(resolverCfg.address, domain, timeoutMs);
    case "DoH":
      return resolveDoh(
        resolverCfg.address,
        resolverCfg.dohUrl,
        domain,
        timeoutMs
      );
    case "DoT":
      return resolveDot(
        resolverCfg.address,
        resolverCfg.dotHostname,
        domain,
        timeoutMs
      );
  }
}

// ─── Benchmark Runner ──────────────────────────────────────────────────────

export async function runBenchmark(config: Config): Promise<number> {
  const domains = loadDomains(config.domainsFile);
  const runId = createRun(config);

  console.log(`\n=== Benchmark run #${runId} started ===`);
  console.log(
    `Resolvers: ${config.resolvers.map((r) => `${r.name} (${r.address})`).join(", ")}`
  );
  console.log(`Protocols: ${config.protocols.join(", ")}`);
  console.log(`Ramp steps: ${config.rampSteps.join(", ")} QPS`);
  console.log(`Step duration: ${config.stepDurationSec}s`);
  console.log(`Timeout: ${config.timeoutMs}ms`);
  console.log(`Domains loaded: ${domains.length}`);
  console.log("");

  for (const targetQps of config.rampSteps) {
    console.log(
      `--- Step: ${targetQps} QPS (${config.stepDurationSec}s) ---`
    );

    for (const protocol of config.protocols) {
      for (const resolverCfg of config.resolvers) {
        const intervalMs = 1000 / targetQps;
        const totalQueries = targetQps * config.stepDurationSec;
        const buffer: QueryRecord[] = [];
        const pending: Promise<void>[] = [];

        let sent = 0;
        const stepStart = performance.now();

        for (let i = 0; i < totalQueries; i++) {
          const domain = pickRandom(domains);
          const queryTimestamp = new Date().toISOString();

          const p = resolveSingle(
            protocol,
            resolverCfg,
            domain,
            config.timeoutMs
          ).then((result) => {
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
              answers: result.addresses
                ? result.addresses.join(",")
                : null,
              nsid: result.nsid,
              source_port: result.sourcePort,
              protocol,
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

        const stepElapsed = (
          (performance.now() - stepStart) /
          1000
        ).toFixed(1);
        console.log(
          `  [${protocol}] ${resolverCfg.name}: sent ${sent} queries in ${stepElapsed}s`
        );
      }
    }
  }

  finishRun(runId);
  console.log(`\n=== Benchmark run #${runId} finished ===\n`);
  return runId;
}
