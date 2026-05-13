# cf-qps-dns-resolution

DNS benchmark tool that tests resolver throughput with progressive ramp-up, multi-resolver and multi-protocol comparison, and a real-time stats dashboard.

Built to validate DNS resolver behavior under load — specifically to prove whether query failures (timeouts) originate from the resolver itself or from the network path (e.g. GCP Cloud NAT, conntrack limits, ephemeral port exhaustion).

## How it works

1. Sends DNS queries at increasing QPS rates in configurable ramp steps
2. Supports three transport protocols: **UDP/53**, **DoH** (DNS over HTTPS), and **DoT** (DNS over TLS)
3. Tests multiple resolvers and protocols in parallel for direct comparison
4. Captures **NSID** (Name Server Identifier) from EDNS0 responses to identify which Cloudflare PoP/metal handled each query
5. Logs **source ports** (UDP) to detect port exhaustion or NAT issues
6. Records every query result in a local SQLite database
7. Serves a web dashboard with charts and detailed stats

## Quick start

### Local (Node.js)

```bash
npm install
npm run build
npm start
```

### Local (dev mode with tsx)

```bash
npm install
npm run dev
```

### Docker

```bash
docker compose up --build
```

The dashboard is available at **http://localhost:3000** and auto-refreshes every 5 seconds while the benchmark is running.

## Configuration

All settings are configurable via environment variables:

| Variable | Default | Description |
|---|---|---|
| `RESOLVERS` | `172.64.36.1,1.1.1.1,8.8.8.8` | Comma-separated resolver IPs |
| `PROTOCOLS` | `UDP` | Comma-separated: `UDP`, `DoH`, `DoT` |
| `RAMP_STEPS` | `10,30,50,100,150,200` | QPS targets for each ramp step |
| `STEP_DURATION` | `30` | Duration of each step in seconds |
| `TIMEOUT_MS` | `5000` | Per-query timeout in milliseconds |
| `DOMAINS_FILE` | `data/domains.txt` | Path to the domain list file |
| `DB_PATH` | `data/benchmark.db` | SQLite database path |
| `PORT` | `3000` | Dashboard HTTP port |

### Examples

```bash
# UDP only (default) — matches the client's dig-based setup
npm start

# Test all 3 protocols to compare UDP vs TCP-based transports
PROTOCOLS="UDP,DoH,DoT" npm start

# Test only Gateway DNS and Cloudflare public, ramp to 300 QPS
RESOLVERS="172.64.36.1,1.1.1.1" RAMP_STEPS="10,50,100,200,300" STEP_DURATION=60 npm start

# Docker with all protocols
PROTOCOLS="UDP,DoH,DoT" RAMP_STEPS="10,30,50,100,150,200" STEP_DURATION=30 \
  docker compose up --build
```

## Protocols

| Protocol | Transport | Port | Description |
|---|---|---|---|
| **UDP** | UDP | 53 | Standard DNS (same as `dig`) — default |
| **DoH** | HTTPS | 443 | DNS over HTTPS (RFC 8484) — uses `POST application/dns-message` |
| **DoT** | TLS | 853 | DNS over TLS (RFC 7858) — uses TCP with TLS + 2-byte length prefix |

Testing DoH and DoT alongside UDP helps determine if timeouts are caused by UDP-specific issues in the network path (NAT, firewall, conntrack). If UDP fails but DoH/DoT succeeds at the same QPS, the problem is in the UDP path — not the resolver.

## Default resolvers

| Name | Address | DoH URL | DoT Hostname |
|---|---|---|---|
| Gateway DNS | `172.64.36.1` | `kffqrgnbd1.cloudflare-gateway.com/dns-query` | `kffqrgnbd1.cloudflare-gateway.com` |
| Cloudflare | `1.1.1.1` | `cloudflare-dns.com/dns-query` | `cloudflare-dns.com` |
| Google | `8.8.8.8` | `dns.google/dns-query` | `dns.google` |

Well-known resolvers (1.1.1.1, 8.8.8.8, 9.9.9.9, etc.) automatically get the correct DoH/DoT endpoints when specified via `RESOLVERS`.

> **Note:** The Gateway DNS DoH/DoT endpoints use a team-specific hostname (`kffqrgnbd1.cloudflare-gateway.com`). If you use a different Gateway DNS location, update the URL accordingly. The IP `172.64.36.1` always works for UDP.

## Dashboard

The web UI (Chart.js) provides:

- **Success rate by QPS step** — one line per resolver+protocol combo, shows where degradation begins
- **Latency percentiles (P50/P95/P99)** — per resolver, protocol, and step
- **Error timeline** — scatter plot of all non-success queries over time
- **Detailed stats table** — includes protocol, NSID values, source port samples, and full latency breakdown

Visual cues in charts:
- **Line style**: solid = UDP, dashed = DoH, dotted = DoT
- **Point shape**: circle = UDP, square = DoH, triangle = DoT

## NSID (Name Server Identifier)

Every query includes an EDNS0 NSID request. The response NSID identifies which specific server handled the query:

- **Cloudflare**: returns IDs like `774m12`, `997m19` (metal/machine identifiers)
- **Google**: returns IDs like `gpdns-ams`, `gpdns-grq` (datacenter identifiers)

Different NSIDs across queries confirm that requests are being load-balanced across multiple servers — which rules out a single overloaded backend as a cause.

## Server-only mode

To view results from previous runs without starting a new benchmark:

```bash
npm start server
# or
node dist/index.js server
```

## API endpoints

| Endpoint | Description |
|---|---|
| `GET /api/runs` | List all benchmark runs |
| `GET /api/stats/:runId` | Aggregated stats per step, resolver, and protocol |
| `GET /api/queries/:runId?limit=500&offset=0` | Raw query results (paginated) |
| `GET /api/errors/:runId` | Error timeline (non-success queries only) |

## Custom domain list

The default `data/domains.txt` contains ~415 popular domains. To use your own list, create a text file with one domain per line (lines starting with `#` are ignored) and either:

- Replace `data/domains.txt`
- Set `DOMAINS_FILE=/path/to/your/domains.txt`

## Technical details

- DNS wire format encoding/decoding via `dns-packet` (supports EDNS0 OPT records, NSID, stream framing)
- UDP transport uses raw `dgram` sockets with per-query source port tracking
- DoH uses native `fetch()` with `application/dns-message` (RFC 8484 POST method)
- DoT uses `tls.connect()` with `dns-packet.streamEncode/streamDecode` for TCP framing
- Query timeout enforced via `Promise.race` / `AbortController` (mirrors `dig +time=5 +tries=1`)
- SQLite in WAL mode with batched inserts (no I/O bottleneck during high QPS)
- Queries are paced with sub-millisecond drift correction to maintain target QPS

## Stack

- Node.js 22 + TypeScript
- `dns-packet` (DNS wire format, EDNS0, NSID)
- `dgram` / `tls` / `fetch` (native Node.js transports)
- `better-sqlite3` (synchronous, fast)
- Express (API + static files)
- Chart.js (dashboard)
- Docker + Docker Compose
