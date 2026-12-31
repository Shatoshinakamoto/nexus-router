import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateNetBlackHoleGain } from "../../open-sse/nexus/index.js";

test("1000-peer 510 GB RS(8,4) yields a clear net storage win with zero warnings", () => {
  const res = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
  });

  assert.equal(res.monolithicGB, 510000);
  assert.equal(res.rsShardGB, 765);
  assert.equal(res.merkleProofBytesPerChunk, 448); // ceil(log2(11954)) * 32 = 14 * 32
  assert.ok(Math.abs(res.aeadOverheadGB - (11954 * 28) / 1e9) < 1e-12);
  assert.equal(res.dailyChurnRepairGB, 38.25);
  assert.equal(res.dailyControlPlaneGB, (1000 * 1048576) / 1e9);
  assert.ok(
    Math.abs(
      res.totalNetGB -
        (res.rsShardGB + res.aeadOverheadGB + res.dailyChurnRepairGB + res.dailyControlPlaneGB),
    ) < 1e-12,
  );
  assert.ok(res.netReductionRatio > 630 && res.netReductionRatio < 640);
  assert.equal(res.isNetStorageWin, true);
  assert.ok(res.overheadFraction > 0.04 && res.overheadFraction < 0.06);
  assert.deepEqual(res.warnings, []);
});

test("2-peer 1 GB model honestly reports small-model/small-fleet warnings and !isNetStorageWin when overhead exceeds gain", () => {
  const defaultSmall = evaluateNetBlackHoleGain({
    modelSizeGB: 1,
    peerCount: 2,
  });

  assert.equal(defaultSmall.monolithicGB, 2);
  assert.equal(defaultSmall.rsShardGB, 1.5);
  assert.equal(defaultSmall.merkleProofBytesPerChunk, 160); // ceil(log2(24)) * 32 = 5 * 32
  assert.equal(defaultSmall.isNetStorageWin, true);
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("small_model:")));
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("small_fleet:")));
  assert.ok(!defaultSmall.warnings.some((w) => w.startsWith("no_net_storage_win:")));

  const losingSmall = evaluateNetBlackHoleGain({
    modelSizeGB: 1,
    peerCount: 2,
    heartbeatBytesPerPeerDay: 300_000_000,
  });

  assert.equal(losingSmall.monolithicGB, 2);
  assert.equal(losingSmall.isNetStorageWin, false);
  assert.ok(losingSmall.totalNetGB > losingSmall.monolithicGB);
  assert.ok(losingSmall.netReductionRatio < 1);
  assert.ok(losingSmall.warnings.some((w) => w.startsWith("small_model:")));
  assert.ok(losingSmall.warnings.some((w) => w.startsWith("small_fleet:")));
  assert.ok(losingSmall.warnings.some((w) => w.startsWith("no_net_storage_win:")));
  assert.ok(!losingSmall.warnings.some((w) => w.startsWith("high_churn:")));
});

test("high daily churn (0.50) flags high_churn warning and threshold boundary at 0.25", () => {
  const highChurn = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    dailyChurnRate: 0.5,
  });

  assert.equal(highChurn.dailyChurnRepairGB, 382.5);
  assert.equal(highChurn.isNetStorageWin, true);
  assert.ok(highChurn.overheadFraction > 0.33 && highChurn.overheadFraction < 0.34);
  assert.ok(highChurn.warnings.some((w) => w.startsWith("high_churn:")));
  assert.equal(highChurn.warnings.length, 1);

  const atThreshold = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    dailyChurnRate: 0.25,
  });
  assert.ok(atThreshold.warnings.some((w) => w.startsWith("high_churn:")));

  const justBelow = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    dailyChurnRate: 0.249,
  });
  assert.deepEqual(justBelow.warnings, []);
});

test("deltasCount and deltaGB scale monolithicGB and rsShardGB consistently", () => {
  const res = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    deltasCount: 9,
    deltaGB: 2,
    dataShards: 8,
    parityShards: 4,
  });

  assert.equal(res.monolithicGB, 1000 * 10 * 510);
  assert.equal(res.rsShardGB, 1.5 * (510 + 9 * 2));
  assert.equal(res.isNetStorageWin, true);
});

test("rejects invalid, non-finite, and out-of-range inputs with RangeError", () => {
  const invalidCases = [
    undefined,
    null,
    [],
    {},
    { modelSizeGB: 0, peerCount: 10 },
    { modelSizeGB: -5, peerCount: 10 },
    { modelSizeGB: Number.NaN, peerCount: 10 },
    { modelSizeGB: Number.POSITIVE_INFINITY, peerCount: 10 },
    { modelSizeGB: 10, peerCount: 0 },
    { modelSizeGB: 10, peerCount: -1 },
    { modelSizeGB: 10, peerCount: 2.5 },
    { modelSizeGB: 10, peerCount: 10, chunkSizeMB: 0 },
    { modelSizeGB: 10, peerCount: 10, chunkSizeMB: -64 },
    { modelSizeGB: 10, peerCount: 10, aeadOverheadBytes: -1 },
    { modelSizeGB: 10, peerCount: 10, aeadOverheadBytes: 12.5 },
    { modelSizeGB: 10, peerCount: 10, dailyChurnRate: -0.01 },
    { modelSizeGB: 10, peerCount: 10, dailyChurnRate: 1.01 },
    { modelSizeGB: 10, peerCount: 10, dailyChurnRate: Number.NaN },
    { modelSizeGB: 10, peerCount: 10, heartbeatBytesPerPeerDay: -1 },
    { modelSizeGB: 10, peerCount: 10, heartbeatBytesPerPeerDay: Number.POSITIVE_INFINITY },
    { modelSizeGB: 10, peerCount: 10, dataShards: 0 },
    { modelSizeGB: 10, peerCount: 10, dataShards: 65 },
    { modelSizeGB: 10, peerCount: 10, parityShards: -1 },
    { modelSizeGB: 10, peerCount: 10, parityShards: 65 },
    { modelSizeGB: 10, peerCount: 10, deltasCount: -1 },
    { modelSizeGB: 10, peerCount: 10, deltasCount: 1.5 },
    { modelSizeGB: 10, peerCount: 10, deltaGB: -0.5 },
    { modelSizeGB: 10, peerCount: 10, deltaGB: Number.POSITIVE_INFINITY },
    { modelSizeGB: 1e308, peerCount: 1000 },
  ];

  for (const input of invalidCases) {
    assert.throws(() => evaluateNetBlackHoleGain(input), RangeError);
  }
});
