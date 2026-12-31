import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkMG1QueueWait,
  checkQueueStability,
  classifyNetworkTier,
  estimateTransferSeconds,
  evaluateRansCostGate,
  pickPowerOfTwo,
  recommendOllamaWindowsMmap,
  shouldShipKvCache,
  updateEwmaLatency,
} from "../../open-sse/nexus/index.js";

test("classifyNetworkTier separates 300/30 consumer, 1G fiber, and 10G datacenter", () => {
  const consumer = classifyNetworkTier({ downMbps: 300, upMbps: 30 });
  assert.equal(consumer.tier, "consumer_asymmetric");
  assert.equal(consumer.asymmetryRatio, 10);
  assert.ok(consumer.maxSafeUplinkMbps <= 15);
  assert.equal(consumer.maxSafeUplinkMbps, 15);
  assert.equal(consumer.allowMonolithicMirror, false);

  const gigFiber = classifyNetworkTier({ downMbps: 1000, upMbps: 1000 });
  assert.equal(gigFiber.tier, "fiber_symmetric");
  assert.ok(gigFiber.maxSafeUplinkMbps <= 500);
  assert.equal(gigFiber.allowMonolithicMirror, false);

  const fiberEdge = classifyNetworkTier({ downMbps: 500, upMbps: 500 });
  assert.equal(fiberEdge.tier, "fiber_symmetric");
  assert.equal(fiberEdge.allowMonolithicMirror, false);

  const asymmetricGig = classifyNetworkTier({ downMbps: 1000, upMbps: 40 });
  assert.equal(asymmetricGig.tier, "consumer_asymmetric");
  assert.equal(asymmetricGig.maxSafeUplinkMbps, 20);
  assert.equal(asymmetricGig.allowMonolithicMirror, false);

  const dcEdge = classifyNetworkTier({ downMbps: 5000, upMbps: 5000 });
  assert.equal(dcEdge.tier, "datacenter");
  assert.equal(dcEdge.allowMonolithicMirror, true);

  const dc = classifyNetworkTier({ downMbps: 10000, upMbps: 10000 });
  assert.equal(dc.tier, "datacenter");
  assert.equal(dc.maxSafeUplinkMbps, 8500);
  assert.equal(dc.allowMonolithicMirror, true);

  assert.throws(() => classifyNetworkTier({ downMbps: 0, upMbps: 30 }), RangeError);
  assert.throws(() => classifyNetworkTier({ downMbps: 300, upMbps: Number.NaN }), RangeError);
});

test("estimateTransferSeconds contrasts 2 GB delta vs 510 GB monolithic transfers", () => {
  const consumer = classifyNetworkTier({ downMbps: 300, upMbps: 30 });
  const deltaOnHomeSafe = estimateTransferSeconds({
    sizeGB: 2,
    bandwidthMbps: consumer.maxSafeUplinkMbps,
  });
  const monoOnHomeSafe = estimateTransferSeconds({
    sizeGB: 510,
    bandwidthMbps: consumer.maxSafeUplinkMbps,
  });
  assert.equal(deltaOnHomeSafe, 1254.902);
  assert.equal(monoOnHomeSafe, 320000);
  assert.equal(monoOnHomeSafe / deltaOnHomeSafe > 250, true);

  const monoOn1G = estimateTransferSeconds({ sizeGB: 510, bandwidthMbps: 1000 });
  const monoOn10G = estimateTransferSeconds({ sizeGB: 510, bandwidthMbps: 10000 });
  assert.equal(monoOn1G, 4800);
  assert.equal(monoOn10G, 480);

  assert.equal(estimateTransferSeconds({ sizeGB: 0, bandwidthMbps: 100 }), 0);
  assert.throws(() => estimateTransferSeconds({ sizeGB: -1, bandwidthMbps: 100 }), RangeError);
  assert.throws(() => estimateTransferSeconds({ sizeGB: 2, bandwidthMbps: 0 }), RangeError);
  assert.throws(
    () => estimateTransferSeconds({ sizeGB: 2, bandwidthMbps: 100, tcpEfficiency: 1.5 }),
    RangeError,
  );
});

test("updateEwmaLatency validates bounds and smooths latency samples", () => {
  assert.equal(updateEwmaLatency(null, 42.5), 42.5);
  assert.equal(updateEwmaLatency(undefined, 80), 80);
  assert.equal(updateEwmaLatency(100, 200), 125);
  assert.equal(updateEwmaLatency(100, 200, 0.5), 150);

  assert.throws(() => updateEwmaLatency(-1, 50), RangeError);
  assert.throws(() => updateEwmaLatency(50, -1), RangeError);
  assert.throws(() => updateEwmaLatency(50, 100, 0), RangeError);
  assert.throws(() => updateEwmaLatency(50, 100, 1.1), RangeError);
  assert.throws(() => updateEwmaLatency(Number.POSITIVE_INFINITY, 10), RangeError);
});

test("checkQueueStability enforces Little's Law and flags saturation knee at rho >= 0.8", () => {
  const below = checkQueueStability({
    arrivalRatePerSec: 7.9,
    serviceRatePerSec: 2,
    concurrency: 5,
  });
  assert.equal(below.rho, 0.79);
  assert.equal(below.stable, true);
  assert.equal(below.saturated, false);
  assert.equal(below.expectedInService, 3.95);
  assert.equal(below.capacityPerSec, 10);
  assert.equal(below.headroomPerSec, 2.1);

  const atKnee = checkQueueStability({
    arrivalRatePerSec: 8,
    serviceRatePerSec: 2,
    concurrency: 5,
  });
  assert.equal(atKnee.rho, 0.8);
  assert.equal(atKnee.stable, true);
  assert.equal(atKnee.saturated, true);

  const nearKneeBelow = checkQueueStability({
    arrivalRatePerSec: 7.9996,
    serviceRatePerSec: 2,
    concurrency: 5,
  });
  assert.equal(nearKneeBelow.saturated, false);

  const overloaded = checkQueueStability({
    arrivalRatePerSec: 12,
    serviceRatePerSec: 2,
    concurrency: 5,
  });
  assert.equal(overloaded.rho, 1.2);
  assert.equal(overloaded.stable, false);
  assert.equal(overloaded.saturated, true);
  assert.equal(overloaded.headroomPerSec, 0);

  assert.throws(
    () => checkQueueStability({ arrivalRatePerSec: -1, serviceRatePerSec: 2, concurrency: 1 }),
    RangeError,
  );
  assert.throws(
    () => checkQueueStability({ arrivalRatePerSec: 1, serviceRatePerSec: 0, concurrency: 1 }),
    RangeError,
  );
  assert.throws(
    () => checkQueueStability({ arrivalRatePerSec: 1, serviceRatePerSec: 2, concurrency: 1.5 }),
    RangeError,
  );
});

test("pickPowerOfTwo skips saturated, blocked, and pickle peers and picks lower effective load", () => {
  const peers = [
    { peer_id: "sat", inFlight: 0, ewmaMs: 1, saturated: true },
    { peer_id: "blk", inFlight: 0, ewmaMs: 1, blocked: true },
    { peer_id: "pkl", inFlight: 0, ewmaMs: 1, serialization_safety: "pickle" },
    { peer_id: "pkl-camel", inFlight: 0, ewmaMs: 1, serializationSafety: "pickle" },
    { peer_id: "status-blk", inFlight: 0, ewmaMs: 1, status: "blocked" },
    { peer_id: "status-sat", inFlight: 0, ewmaMs: 1, status: "saturated" },
    { peer_id: "heavy", inFlight: 2, ewmaMs: 500 },
    { peer_id: "light", inFlight: 1, ewmaMs: 200 },
    { peer_id: "medium", inFlight: 2, ewmaMs: 100 },
  ];

  // With rng returning 0 twice, selects distinct indices (0 -> heavy, 1 -> light) and picks light.
  const picked = pickPowerOfTwo(peers, () => 0);
  assert.equal(picked.peer_id, "light");

  // Single eligible peer returns it without invoking rng.
  const single = pickPowerOfTwo(
    [
      { peer_id: "bad", saturated: true },
      { peer_id: "only", inFlight: 0, ewmaMs: 10 },
    ],
    () => {
      throw new Error("rng must not be called for <= 1 eligible peer");
    },
  );
  assert.equal(single.peer_id, "only");

  // Zero eligible peers returns null.
  assert.equal(
    pickPowerOfTwo([
      { peer_id: "sat", saturated: true },
      { peer_id: "blk", blocked: true },
      { peer_id: "pkl", serialization_safety: "pickle" },
    ]),
    null,
  );

  // Validates inputs and RNG bounds.
  assert.throws(() => pickPowerOfTwo("not-an-array"), TypeError);
  assert.throws(() => pickPowerOfTwo(peers, "bad-rng"), TypeError);
  assert.throws(() => pickPowerOfTwo(peers, () => 1), RangeError);
  assert.throws(() => pickPowerOfTwo(peers, () => -0.1), RangeError);
});

test("NXR-20: M/G/1 Pollaczek-Khinchine, KV migration break-even & rANS cost gate (Whitepaper v7.0)", () => {
  const mm1 = checkMG1QueueWait({ rho: 0.8, meanServiceTimeSec: 4.0, squaredCoeffVar: 1.0 });
  assert.equal(mm1.meanWaitSec, 16);
  const det = checkMG1QueueWait({ rho: 0.8, meanServiceTimeSec: 4.0, squaredCoeffVar: 0.0 });
  assert.equal(det.meanWaitSec, 8);
  const heavy = checkMG1QueueWait({ rho: 0.8, meanServiceTimeSec: 4.0, squaredCoeffVar: 5.06 });
  assert.ok(heavy.meanWaitSec > 48 && heavy.meanWaitSec < 49);
  assert.equal(heavy.stable, true);
  assert.equal(heavy.saturated, true);
  assert.equal(checkMG1QueueWait({ rho: 1.0, meanServiceTimeSec: 4.0 }).stable, false);

  const shipLow = shouldShipKvCache({ kvBytesPerToken: 57344, prefillTokPerSec: 654, linkGbps: 1.0 });
  assert.equal(shipLow.shipWins, true);
  const shipHigh = shouldShipKvCache({ kvBytesPerToken: 57344, prefillTokPerSec: 9400, linkGbps: 1.0 });
  assert.equal(shipHigh.shipWins, false);

  const ransNvme = evaluateRansCostGate({ storageBandwidthMBs: 1800, decompressMBs: 450, ratio: 0.663 });
  assert.equal(ransNvme.ransWins, false);
  assert.ok(ransNvme.breakevenBandwidthMBs > 150 && ransNvme.breakevenBandwidthMBs < 155);
  const ransSlow = evaluateRansCostGate({ storageBandwidthMBs: 100, decompressMBs: 450, ratio: 0.663 });
  assert.equal(ransSlow.ransWins, true);

  assert.throws(() => checkMG1QueueWait({ rho: -0.1, meanServiceTimeSec: 1 }), RangeError);
  assert.throws(() => shouldShipKvCache({ kvBytesPerToken: 100, prefillTokPerSec: 0, linkGbps: 1 }), RangeError);
  assert.throws(() => evaluateRansCostGate({ storageBandwidthMBs: 100, decompressMBs: 400, ratio: 1 }), RangeError);
});

test("NXR-21: Video 33 FerrousLLM spill-mode penalties, OS RAM floor & Ollama Windows use_mmap hint", () => {
  const peers = [
    { peer_id: "low-ram", inFlight: 0, ewmaMs: 10, minFreeOsRamMiB: 512 },
    { peer_id: "paged", inFlight: 0, ewmaMs: 10, minFreeOsRamMiB: 4096, moeSpillMode: "os_paged_spill" },
    { peer_id: "clean", inFlight: 0, ewmaMs: 100, minFreeOsRamMiB: 5300, moeSpillMode: "none" },
  ];
  assert.equal(pickPowerOfTwo(peers, () => 0).peer_id, "clean");

  const winHint = recommendOllamaWindowsMmap({ os: "win32", gpuVendor: "NVIDIA", modelSizeGB: 25, vramGB: 4 });
  assert.equal(winHint.use_mmap, true);
  assert.equal(winHint.bypass_page_cache_recommended, true);
  const fitHint = recommendOllamaWindowsMmap({ os: "win32", gpuVendor: "NVIDIA", modelSizeGB: 3, vramGB: 4 });
  assert.equal(fitHint.use_mmap, null);
  assert.equal(fitHint.bypass_page_cache_recommended, false);
  assert.throws(() => recommendOllamaWindowsMmap({ os: "win32", gpuVendor: "NVIDIA", modelSizeGB: 0, vramGB: 4 }), RangeError);
});
