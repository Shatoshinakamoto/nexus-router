import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatNxr30Markdown,
  runNxr30LoadSoak,
} from "../../benchmarks/nxr30_mg1_load_soak.mjs";

describe("NXR-30: loopback SSE M/G/1 load, backpressure & short-soak harness", () => {
  it("measures M/G/1 tail latency, rho < 0.8 knee, 429 backpressure, metrics parity, and bounded RSS drift", async () => {
    const report = await runNxr30LoadSoak({
      seed: 20270101,
      concurrency: 4,
      mg1Requests: 16,
      subKneeRequests: 20,
      abuseMaxRps: 14,
      abuseWindowMs: 250,
      burstCount: 34,
      soakWaves: 4,
      waveConcurrency: 10,
      chunksPerStream: 3,
      shortServiceMs: 0,
      longServiceMs: 48,
      heavyTailProb: 0.15,
    });

    assert.equal(report.schema, "nexus-router.nxr30-load-soak.v1");
    assert.equal(report.cold.status, 200);
    assert.ok(report.cold.total_ms >= 0);
    assert.ok(report.cold.ttft_ms >= 0);

    // M/G/1 calibration regime (c = 1)
    assert.equal(report.mg1_calibration.concurrency, 1);
    assert.equal(report.mg1_calibration.requests, 16);
    assert.ok(report.mg1_calibration.lambda_rps > 0);
    assert.ok(report.mg1_calibration.mean_service_ms > 0);
    assert.ok(report.mg1_calibration.cs2 >= 0);
    assert.equal(report.mg1_calibration.unexpected_429_count, 0);
    assert.ok(
      report.mg1_calibration.observed_client_latency.p50_ms <=
        report.mg1_calibration.observed_client_latency.p95_ms,
    );
    assert.ok(
      report.mg1_calibration.observed_client_latency.p95_ms <=
        report.mg1_calibration.observed_client_latency.p99_ms,
    );

    // Sub-knee concurrent SSE wave (rho < 0.8)
    assert.equal(report.concurrent_sub_knee.concurrency, 4);
    assert.equal(report.concurrent_sub_knee.requests, 20);
    assert.equal(report.concurrent_sub_knee.unexpected_429_count, 0);
    assert.ok(report.concurrent_sub_knee.rho > 0 && report.concurrent_sub_knee.rho < 0.8);
    assert.equal(report.concurrent_sub_knee.stable, true);
    assert.equal(report.concurrent_sub_knee.saturated, false);

    // Backpressure 429 + Retry-After + zero raw-key leakage
    assert.ok(report.backpressure_burst.status_429 > 0);
    assert.equal(
      report.backpressure_burst.retry_after_valid,
      report.backpressure_burst.status_429,
    );
    assert.equal(report.backpressure_burst.key_leaked_in_anomaly, false);

    // SSE integrity + Prometheus reconciliation
    assert.equal(report.verification.total_sse_corrupted, 0);
    assert.ok(report.verification.total_sse_validated > 0);
    assert.equal(report.verification.metrics_reconciled, true);
    assert.equal(report.verification.metrics_key_leaked, false);

    // Multi-wave short-soak memory & recovery
    assert.equal(report.soak.waves.length, 4);
    assert.equal(report.soak.soak_recovery_ok, true);
    assert.equal(report.soak.zero_stuck_streams, true);
    assert.ok(report.soak.rss_drift_post_warmup_mib < 32);
    assert.ok(report.soak.rss_slope_mib_per_wave < 4.0);

    // 4-Corner Square Gate + markdown rendering
    assert.equal(report.square_gate.corners.accuracy_and_backpressure.pass, true);
    assert.equal(report.square_gate.corners.hardware_floor_anti_bloat.pass, true);
    const md = formatNxr30Markdown(report);
    assert.match(md, /NXR-30 Loopback SSE Load/);
    assert.match(md, /4-Corner Square Gate Verdict/);
    assert.match(md, /needs-machine/);
  });
});
