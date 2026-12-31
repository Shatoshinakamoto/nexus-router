import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateMTTDL, evaluateNetBlackHoleGain } from "../../open-sse/nexus/index.js";

test("1000-peer 510 GB RS(8,4) separates stock [GB] and flow [GB/day] with P2PB1 32 B/chunk and yields a net win", () => {
  const res = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
  });

  assert.equal("totalNetGB" in res, false);
  assert.equal(res.monolithicGB, 510000);
  assert.equal(res.rsShardGB, 765);
  assert.equal(res.merkleProofBytesPerChunk, 448); // ceil(log2(11954)) * 32 = 14 * 32
  assert.ok(Math.abs(res.aeadOverheadGB - (11954 * 32) / 1e9) < 1e-12);
  assert.equal(res.originGB, 1020);
  assert.equal(res.globalIndexGB, 0);
  assert.equal(res.ledgerStockGB, 0);
  assert.ok(
    Math.abs(
      res.stockGB -
        (res.rsShardGB + res.aeadOverheadGB + res.originGB + res.globalIndexGB + res.ledgerStockGB),
    ) < 1e-12,
  );
  assert.equal(res.repairAmplificationAlpha, 8);
  assert.equal(res.dailyChurnRepairGB, 8 * 0.05 * 765);
  assert.equal(res.dailyControlPlaneGB, (1000 * 1048576) / 1e9);
  assert.ok(
    Math.abs(res.flowGBPerDay - (res.dailyChurnRepairGB + res.dailyControlPlaneGB)) < 1e-12,
  );
  assert.equal(res.horizonDays, 30);
  assert.ok(Math.abs(res.cumulativeNetGB - (res.stockGB + 30 * res.flowGBPerDay)) < 1e-9);
  assert.ok(res.netReductionRatio > 285 && res.netReductionRatio < 286);
  assert.ok(res.cumulativeReductionRatio > 46 && res.cumulativeReductionRatio < 47);
  assert.equal(res.isNetStorageWin, true);
  assert.equal(res.isNetCumulativeWin, true);
  assert.ok(res.overheadFraction > 0.57 && res.overheadFraction < 0.58);
  assert.deepEqual(res.warnings, []);
});

test("globalIndexGB, ledgerGrowthGBPerPeerDay, originCopies, horizonDays, and lazy alpha flow through honestly", () => {
  const res = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    originCopies: 3,
    globalIndexGB: 12.5,
    ledgerGrowthGBPerPeerDay: 0.001,
    horizonDays: 10,
    repairAmplificationAlpha: 2, // lazy batched k/t = 8/4 = 2
  });

  assert.equal(res.originGB, 1530);
  assert.equal(res.globalIndexGB, 12.5);
  assert.equal(res.ledgerStockGB, 10);
  assert.equal(res.dailyChurnRepairGB, 2 * 0.05 * 765);
  assert.ok(Math.abs(res.cumulativeNetGB - (res.stockGB + 10 * res.flowGBPerDay)) < 1e-9);
  assert.equal(res.isNetStorageWin, true);
  assert.equal(res.isNetCumulativeWin, true);
});

test("2-peer 1 GB model honestly reports small-model/small-fleet warnings and stock/cumulative losses", () => {
  const defaultSmall = evaluateNetBlackHoleGain({
    modelSizeGB: 1,
    peerCount: 2,
  });

  assert.equal(defaultSmall.monolithicGB, 2);
  assert.equal(defaultSmall.rsShardGB, 1.5);
  assert.equal(defaultSmall.originGB, 2);
  assert.equal(defaultSmall.merkleProofBytesPerChunk, 160); // ceil(log2(24)) * 32 = 5 * 32
  assert.equal(defaultSmall.isNetStorageWin, false);
  assert.equal(defaultSmall.isNetCumulativeWin, false);
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("small_model:")));
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("small_fleet:")));
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("no_net_storage_win:")));
  assert.ok(defaultSmall.warnings.some((w) => w.startsWith("no_net_cumulative_win:")));

  const pureRsSmall = evaluateNetBlackHoleGain({
    modelSizeGB: 1,
    peerCount: 2,
    originCopies: 0,
    dailyChurnRate: 0,
    heartbeatBytesPerPeerDay: 0,
  });
  assert.equal(pureRsSmall.isNetStorageWin, true);
  assert.equal(pureRsSmall.isNetCumulativeWin, true);
  assert.ok(pureRsSmall.warnings.some((w) => w.startsWith("small_model:")));
  assert.ok(pureRsSmall.warnings.some((w) => w.startsWith("small_fleet:")));
  assert.ok(!pureRsSmall.warnings.some((w) => w.startsWith("no_net_storage_win:")));
  assert.ok(!pureRsSmall.warnings.some((w) => w.startsWith("no_net_cumulative_win:")));

  const stockWinCumulativeLoss = evaluateNetBlackHoleGain({
    modelSizeGB: 10,
    peerCount: 5,
    dailyChurnRate: 0.3,
    horizonDays: 30,
  });
  assert.equal(stockWinCumulativeLoss.isNetStorageWin, true);
  assert.equal(stockWinCumulativeLoss.isNetCumulativeWin, false);
  assert.ok(stockWinCumulativeLoss.stockGB < stockWinCumulativeLoss.monolithicGB);
  assert.ok(stockWinCumulativeLoss.cumulativeNetGB > stockWinCumulativeLoss.monolithicGB);
  assert.ok(stockWinCumulativeLoss.warnings.some((w) => w.startsWith("high_churn:")));
  assert.ok(!stockWinCumulativeLoss.warnings.some((w) => w.startsWith("no_net_storage_win:")));
  assert.ok(stockWinCumulativeLoss.warnings.some((w) => w.startsWith("no_net_cumulative_win:")));
});

test("high daily churn (0.50) flags high_churn warning and threshold boundary at 0.25", () => {
  const highChurn = evaluateNetBlackHoleGain({
    modelSizeGB: 510,
    peerCount: 1000,
    dailyChurnRate: 0.5,
  });

  assert.equal(highChurn.dailyChurnRepairGB, 8 * 0.5 * 765);
  assert.equal(highChurn.isNetStorageWin, true);
  assert.equal(highChurn.isNetCumulativeWin, true);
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

test("deltasCount and deltaGB scale monolithicGB, rsShardGB, and originGB consistently", () => {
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
  assert.equal(res.originGB, 2 * (510 + 9 * 2));
  assert.equal(res.isNetStorageWin, true);
  assert.equal(res.isNetCumulativeWin, true);
});

test("estimateMTTDL distinguishes transient offline churn (FAIL) from permanent loss (PASS)", () => {
  const offlineAsPermanent = estimateMTTDL({
    mttfDays: 20,
    mttrDays: 1,
    dataShards: 8,
    parityShards: 4,
    stripeCount: 1000,
  });
  assert.ok(Math.abs(offlineAsPermanent.modelMttdlDays - 0.8080808) < 1e-4);
  assert.equal(offlineAsPermanent.pass1Year, false);

  const permanentLoss = estimateMTTDL({
    mttfDays: 180,
    mttrDays: 1,
  });
  assert.ok(Math.abs(permanentLoss.stripeMttdlDays - 47_716_363.636) < 1e-2);
  assert.ok(Math.abs(permanentLoss.modelMttdlDays / 365.25 - 130.64) < 0.05);
  assert.equal(permanentLoss.pass1Year, true);

  const noParity = estimateMTTDL({
    mttfDays: 100,
    mttrDays: 1,
    dataShards: 8,
    parityShards: 0,
    stripeCount: 10,
  });
  assert.ok(Math.abs(noParity.stripeMttdlDays - 12.5) < 1e-9);
  assert.ok(Math.abs(noParity.modelMttdlDays - 1.25) < 1e-9);
  assert.equal(noParity.pass1Year, false);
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
    { modelSizeGB: 10, peerCount: 10, horizonDays: 0 },
    { modelSizeGB: 10, peerCount: 10, horizonDays: -5 },
    { modelSizeGB: 10, peerCount: 10, repairAmplificationAlpha: -1 },
    { modelSizeGB: 10, peerCount: 10, repairAmplificationAlpha: Number.NaN },
    { modelSizeGB: 10, peerCount: 10, originCopies: -1 },
    { modelSizeGB: 10, peerCount: 10, originCopies: 1.5 },
    { modelSizeGB: 10, peerCount: 10, globalIndexGB: -0.1 },
    { modelSizeGB: 10, peerCount: 10, ledgerGrowthGBPerPeerDay: -0.1 },
    { modelSizeGB: 1e308, peerCount: 1000 },
  ];

  for (const input of invalidCases) {
    assert.throws(() => evaluateNetBlackHoleGain(input), RangeError);
  }

  const invalidMttdl = [
    undefined,
    null,
    [],
    { mttfDays: 0, mttrDays: 1 },
    { mttfDays: 180, mttrDays: 0 },
    { mttfDays: -10, mttrDays: 1 },
    { mttfDays: 180, mttrDays: Number.NaN },
    { mttfDays: 180, mttrDays: 1, dataShards: 0 },
    { mttfDays: 180, mttrDays: 1, dataShards: 65 },
    { mttfDays: 180, mttrDays: 1, parityShards: -1 },
    { mttfDays: 180, mttrDays: 1, parityShards: 65 },
    { mttfDays: 180, mttrDays: 1, stripeCount: 0 },
    { mttfDays: 180, mttrDays: 1, stripeCount: 1.5 },
    { mttfDays: 1e100, mttrDays: 1, parityShards: 64 },
  ];

  for (const input of invalidMttdl) {
    assert.throws(() => estimateMTTDL(input), RangeError);
  }
});
