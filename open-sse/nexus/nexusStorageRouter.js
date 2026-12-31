/**
 * nexusStorageRouter.js — NXR-13 Black-Hole Whitepaper v2 analytical helpers:
 *   1. Reed-Solomon RS(k, m) erasure-coded network storage vs. 3x vs. monolithic.
 *   2. CPU/PU roofline effective throughput & decode tok/s ceiling.
 *   3. Energy-per-token (J/tok) estimator for idle-friendly scheduling (CCR-5).
 *   4. Efficiency-aware peer ranker (respecting exclude list & safe tensor flag).
 *
 * Security controls: pure bounded numeric validation (CWE-20), zero network/shell calls.
 */

export function estimateErasureStorage({
  baseGB,
  deltasCount = 0,
  deltaGB = 0,
  kvSessions = 0,
  kvPerSessionGB = 0,
  kvDedupEta = 1.0,
  dataShards = 8,
  parityShards = 4,
  peerCount = 1,
}) {
  if (!Number.isFinite(baseGB) || baseGB <= 0) throw new RangeError("baseGB must be > 0");
  if (!Number.isInteger(dataShards) || dataShards < 1 || dataShards > 64) {
    throw new RangeError("dataShards must be integer in 1..64");
  }
  if (!Number.isInteger(parityShards) || parityShards < 0 || parityShards > 64) {
    throw new RangeError("parityShards must be integer in 0..64");
  }
  if (!Number.isInteger(peerCount) || peerCount < 1) throw new RangeError("peerCount must be >= 1");
  if (!Number.isFinite(kvDedupEta) || kvDedupEta < 0.05 || kvDedupEta > 1.0) {
    throw new RangeError("kvDedupEta must be in [0.05, 1.0]");
  }
  const logicalGB = baseGB + deltasCount * deltaGB + kvDedupEta * kvSessions * kvPerSessionGB;
  const monolithicGB = peerCount * ((1 + deltasCount) * baseGB + kvSessions * kvPerSessionGB);
  const rsFactor = (dataShards + parityShards) / dataShards;
  const rsNetworkGB = rsFactor * logicalGB;
  const repl3NetworkGB = 3.0 * logicalGB;
  return {
    logical_gb: round3(logicalGB),
    monolithic_gb: round3(monolithicGB),
    repl3_network_gb: round3(repl3NetworkGB),
    rs_network_gb: round3(rsNetworkGB),
    rs_overhead_factor: round3(rsFactor),
    rs_gb_per_peer: round3(rsNetworkGB / peerCount),
    reduction_vs_monolithic: round3(monolithicGB / rsNetworkGB),
  };
}

export function evaluateRoofline({
  peakGflops,
  memBandwidthGBs,
  arithmeticIntensity,
  activeBytesGB,
}) {
  for (const [k, v] of Object.entries({ peakGflops, memBandwidthGBs, arithmeticIntensity, activeBytesGB })) {
    if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${k} must be finite > 0`);
  }
  const ridgePoint = peakGflops / memBandwidthGBs;
  const memBoundGflops = arithmeticIntensity * memBandwidthGBs;
  const effectiveGflops = Math.min(peakGflops, memBoundGflops);
  return {
    ridge_intensity: round3(ridgePoint),
    effective_gflops: round3(effectiveGflops),
    bottleneck: memBoundGflops < peakGflops ? "memory_bandwidth" : "compute",
    decode_tok_s_ceiling: round3(memBandwidthGBs / activeBytesGB),
  };
}

export function estimateEnergyPerToken({
  pue = 1.0,
  computeWatts,
  dramWatts = 0,
  nvmeWatts = 0,
  netWatts = 0,
  tokensPerSec,
}) {
  if (!Number.isFinite(pue) || pue < 1.0 || pue > 5.0) throw new RangeError("pue must be in [1.0, 5.0]");
  if (!Number.isFinite(tokensPerSec) || tokensPerSec <= 0) throw new RangeError("tokensPerSec must be > 0");
  for (const [k, v] of Object.entries({ computeWatts, dramWatts, nvmeWatts, netWatts })) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`${k} must be finite >= 0`);
  }
  const totalWatts = pue * (computeWatts + dramWatts + nvmeWatts + netWatts);
  return { total_watts: round3(totalWatts), joules_per_token: round3(totalWatts / tokensPerSec) };
}

export function rankPeersByEfficiency(peers, { excludePeerIds = [] } = {}) {
  const excluded = new Set(excludePeerIds.map((x) => String(x)));
  return peers
    .filter((p) => p && !excluded.has(String(p.peer_id)) && p.serialization_safety !== "pickle")
    .map((p) => {
      const tps = Number(p.tokens_per_sec) || 1;
      const jpt = Number(p.joules_per_token) || 100;
      const absG = Number.isFinite(p.abs_gamma) ? Math.min(1, Math.max(0, p.abs_gamma)) : 0.5;
      const score = round3((tps * (1 - 0.5 * absG)) / Math.sqrt(Math.max(0.1, jpt)));
      return { ...p, efficiency_score: score };
    })
    .sort((a, b) => b.efficiency_score - a.efficiency_score);
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}
