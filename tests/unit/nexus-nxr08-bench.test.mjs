import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatBenchmarkMarkdown,
  percentile,
  runNxr08Benchmark,
  summarizeSamples,
} from "../../benchmarks/nxr08_three_way_bench.mjs";

describe("NXR-08: 3-way cold/warm routing, dedup & moderation benchmark", () => {
  it("computes accurate percentiles and sample summaries", () => {
    assert.equal(percentile([], 50), 0);
    assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
    assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
    const s = summarizeSamples([4, 1, 3, 2, 5]);
    assert.equal(s.count, 5);
    assert.equal(s.min_ms, 1);
    assert.equal(s.max_ms, 5);
    assert.equal(s.p50_ms, 3);
    assert.equal(s.mean_ms, 3);
    assert.ok(s.ops_per_sec > 0);
  });

  it("runs reproducible cold & warm 3-way comparison with exact parity and 4-Corner Square Gate", () => {
    const report = runNxr08Benchmark({
      models: 10,
      peersPerModel: 15,
      blockedCount: 40,
      warmup: 3,
      iterations: 20,
    });
    assert.equal(report.schema, "nexus-router.nxr08-benchmark.v1");
    assert.equal(report.parity.all_match, true);
    assert.equal(report.metadata.total_rows, 150);
    assert.equal(report.candidates["nexus-router"].simulated, false);
    assert.equal(report.candidates["9router-scan-baseline"].simulated, false);
    assert.equal(report.candidates["nexus-runtime-loopback-sim"].simulated, true);

    for (const key of ["nexus-router", "9router-scan-baseline", "nexus-runtime-loopback-sim"]) {
      const c = report.candidates[key];
      assert.ok(c.cold_ms >= 0);
      assert.ok(c.warm.p50_ms <= c.warm.p95_ms);
      assert.ok(c.warm.p95_ms <= c.warm.p99_ms);
      assert.equal(c.warm.count, 20);
    }

    assert.equal(report.square_gate.corners.accuracy_and_parity.pass, true);
    assert.equal(report.square_gate.corners.hardware_floor_anti_bloat.pass, true);

    const md = formatBenchmarkMarkdown(report);
    assert.match(md, /4-Corner Square Gate Verdict/);
    assert.match(md, /in-process JS pre-indexed simulation/);
  });
});
