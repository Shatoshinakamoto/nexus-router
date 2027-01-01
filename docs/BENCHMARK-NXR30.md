# NXR-30 Loopback SSE Load, M/G/1 Tail-Latency & Short-Soak Report

_Generated: 2027-01-01T11:55:32.912Z · Node v24.21.0 (win32/x64) · Seed `20270101`_

> **Scope & Honesty Note:** Automated short-soak loopback harness against in-process nexusHttpProxy/nexusAbuseLimiter/nexusOpsMetrics; multi-hour physical-machine soak remains optional under needs-machine. GC mode: natural V8 GC (no `--expose-gc`).

## Cold Probe (Uncached First Loopback SSE Request)

- Cold total latency: **49.11 ms** · Cold TTFT: **48.824 ms** · HTTP `200`

## M/G/1 Pollaczek-Khinchine & Sub-Knee Concurrent SSE Regimes

| Regime | c | Reqs | λ (req/s) | E[S] (ms) | c_s² | ρ = λE[S]/c | M/G/1 P-K Wait (ms) | M/M/1 Wait (ms) | Obs Wait Mean/p95 (ms) | Client p50/p95/p99 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| M/G/1 calibration | 1 | 36 | 50.28 | 10.55 | 5.991 | 0.5305 | 42 | 12 | 20.034 / 72.318 | 37.7727 / 85.7859 / 86.615 |
| Sub-knee Po2C wave | 4 | 40 | 52.63 | 31.122 | 0.28 | 0.4095 | 3 | 5 | 0.015 / 0.026 | 33.2314 / 82.17 / 94.0279 |

_Note: For `c > 1`, M/G/1 P-K Wait uses pooled effective service time `E[S]/c` with `ρ = λE[S]/c` (unscaled single-server reference: `14 ms`). Finite samples exhibit transient variance vs infinite-horizon Pollaczek-Khinchine steady state._

## Backpressure Burst (`NexusAbuseLimiter`, `429 Retry-After`)

- Limiter window: **20 req / 300 ms**
- Simultaneous burst sent: **52** → `200 OK`: **20** · `429`: **32** (`Retry-After >= 1`: **32/32**)
- Anomaly callbacks emitted: **32** · Raw key leaked: **NO**
- Prometheus reconciliation: **PASS** (`nexus_requests_total=226`, `nexus_rate_limited_total=32`, key leak: **NO**)

## Multi-Wave Short-Soak Memory Drift

| Wave | OK / 429 | Duration (ms) | RSS (MiB) | Heap Used (MiB) | Active Streams | Queue Depth |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 16/0 | 78.71 | 76.531 | 13.593 | 0 | 0 |
| 2 | 16/0 | 64.36 | 77.992 | 15.886 | 0 | 0 |
| 3 | 16/0 | 80 | 79.465 | 12.601 | 0 | 0 |
| 4 | 16/0 | 63.84 | 79.727 | 14.865 | 0 | 0 |
| 5 | 16/0 | 65.23 | 82.004 | 17.118 | 0 | 0 |
| 6 | 16/0 | 48.92 | 83.512 | 14.538 | 0 | 0 |

- Post-warmup RSS drift (Wave 6 − Wave 1): **6.981 MiB** (slope: **1.3487 MiB/wave**) · Total RSS delta: **19.629 MiB**
- Post-warmup Heap drift (Wave 6 − Wave 1): **0.945 MiB** (slope: **0.3053 MiB/wave**) · Total Heap delta: **5.737 MiB**
- SSE frames validated: **193** · Corrupted: **0** · Post-wave recovery: **PASS**

## 4-Corner Square Gate Verdict

**Disposition:** `Default-On`

| Corner | Status | Evidence |
|---|---|---|
| 1. Speed & Saturation Knee | PASS | sub-knee rho=0.4095 (< 0.8), p50=33.2314ms, p95=82.17ms, p99=94.0279ms; M/G/1 c=1 rho=0.5305, P-K wait=42ms vs obs=20.034ms |
| 2. Accuracy & Backpressure | PASS | SSE validated=193, corrupted=0, burst 429=32/52 (Retry-After valid=32), metrics reconciled=true, key leaks=0 |
| 3. Resource Usage & Leak Guard | PASS | post-warmup RSS drift=6.981 MiB (slope=1.3487 MiB/wave), heap drift=0.945 MiB, activeStreams=0, queueDepth=0 |
| 4. Hardware-Floor & Anti-Bloat | PASS | 0 external dependencies; pure Node.js built-ins + open-sse/nexus |

## Reproduce

```bash
node benchmarks/nxr30_mg1_load_soak.mjs --write-doc docs/BENCHMARK-NXR30.md
```
