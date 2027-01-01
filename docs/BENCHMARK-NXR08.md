# NXR-08 Three-Way Routing, Deduplication & Moderation Benchmark

_Generated: 2027-01-01T11:34:02.308Z · Node v24.21.0 (win32/x64)_

> **Honesty Note:** nexus-runtime-loopback-sim is an in-process JS pre-indexed simulation, NOT a live Rust nexus-engine binary timing. Live Rust `nexus-engine` binary measurements remain tracked separately on target hardware per `ADR 0002`.

## Workload Configuration

- Models: **20** · Peers/model: **25** · Total peer-model rows: **500**
- Consumer blocked peers: **64** (capped to 64 hashed `peer-<24-hex>` IDs in `X-P2P-Exclude-Peers`)
- Warmup iterations: **15** · Measured warm iterations: **120**
- Memory deltas: RSS **3.785 MiB** · Heap **1.061 MiB**

## Cold & Warm Latency Results (ms)

| Candidate | Cold (ms) | Warm p50 (ms) | Warm p95 (ms) | Warm p99 (ms) | Mean (ms) | Ops/sec |
|---|---:|---:|---:|---:|---:|---:|
| nexus-router | 1.6429 | 0.1484 | 0.3092 | 0.4284 | 0.1749 | 5718 |
| 9router-scan-baseline | 1.2425 | 0.2215 | 0.2775 | 0.3456 | 0.2306 | 4336 |
| nexus-runtime-loopback-sim *(simulated)* | 0.0748 | 0.0003 | 0.0024 | 0.0158 | 0.0012 | 868936 |

## Exact Parity Check

- All 3 paths agree: **PASS**
- Deduplicated models: `20` · Range-combo matches: `20`
- First model eligible/blocked: `21` / `4`
- Route resolved: `model=auto`, `X-P2P-Cluster=apex`
- `X-P2P-Exclude-Peers` header bytes: `1919`

## 4-Corner Square Gate Verdict

**Disposition:** `Default-On` (`nexus-router` warm p50 speedup vs `9router-scan-baseline`: **1.49×**)

| Corner | Status | Evidence |
|---|---|---|
| 1. Speed & Tail Latency | PASS | warm p50=0.1484ms vs 9router=0.2215ms (1.49x); p95=0.3092ms |
| 2. Accuracy & Parity | PASS | exact count/filter/header/route parity across all 3 paths |
| 3. Resource Usage | PASS | RSS delta=3.785 MiB, heap delta=1.061 MiB |
| 4. Hardware-Floor & Anti-Bloat | PASS | 0 external dependencies; pure Node.js built-ins + open-sse/nexus |

## Reproduce

```bash
node benchmarks/nxr08_three_way_bench.mjs --write-doc docs/BENCHMARK-NXR08.md
```
