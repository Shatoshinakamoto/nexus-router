import assert from "node:assert/strict";
import { test } from "node:test";
import {
  estimateEnergyPerToken,
  estimateErasureStorage,
  evaluateRoofline,
  rankPeersByEfficiency,
} from "../../open-sse/nexus/nexusStorageRouter.js";

test("RS(8,4) matches Black-Hole Whitepaper v2 worked example", () => {
  const res = estimateErasureStorage({
    baseGB: 510,
    deltasCount: 9,
    deltaGB: 2,
    kvSessions: 100,
    kvPerSessionGB: 11,
    kvDedupEta: 0.6,
    dataShards: 8,
    parityShards: 4,
    peerCount: 1000,
  });
  assert.equal(res.logical_gb, 1188);
  assert.equal(res.repl3_network_gb, 3564);
  assert.equal(res.rs_network_gb, 1782);
  assert.equal(res.rs_gb_per_peer, 1.782);
  assert.ok(res.reduction_vs_monolithic > 2800);
});

test("roofline classifies decode memory-bound vs prefill compute-bound", () => {
  const decode = evaluateRoofline({
    peakGflops: 50000,
    memBandwidthGBs: 360,
    arithmeticIntensity: 2,
    activeBytesGB: 2.2,
  });
  assert.equal(decode.bottleneck, "memory_bandwidth");
  assert.ok(decode.decode_tok_s_ceiling > 160 && decode.decode_tok_s_ceiling < 170);
  const prefill = evaluateRoofline({
    peakGflops: 50000,
    memBandwidthGBs: 360,
    arithmeticIntensity: 300,
    activeBytesGB: 2.2,
  });
  assert.equal(prefill.bottleneck, "compute");
});

test("energy estimator and peer ranker respect exclusions and pickle refusal", () => {
  const e = estimateEnergyPerToken({ pue: 1.2, computeWatts: 250, dramWatts: 30, tokensPerSec: 60 });
  assert.equal(e.joules_per_token, 5.6);
  const ranked = rankPeersByEfficiency(
    [
      { peer_id: "p1", tokens_per_sec: 80, joules_per_token: 4, abs_gamma: 0.1 },
      { peer_id: "p2", tokens_per_sec: 120, joules_per_token: 2, abs_gamma: 0.1 },
      { peer_id: "p3", tokens_per_sec: 500, joules_per_token: 1, abs_gamma: 0.0, serialization_safety: "pickle" },
    ],
    { excludePeerIds: ["p2"] },
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].peer_id, "p1");
});
