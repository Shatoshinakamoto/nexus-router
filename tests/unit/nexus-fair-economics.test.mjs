import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkEconomicCorridor,
  computeConcentrationHHI,
  computeUnitCostPer1M,
  simulateEcosystemTrajectory,
} from "../../open-sse/nexus/index.js";

test("computeUnitCostPer1M matches Whitepaper v6.0 RTX 4090 worked cases", () => {
  const b1 = computeUnitCostPer1M({
    capexUSD: 0,
    totalWatts: 400,
    pue: 1.0,
    electricityUSDPerKWh: 0.15,
    tokensPerSec: 100,
    utilization: 1.0,
  });
  assert.ok(Math.abs(b1.unitCostUSDPer1M - 1 / 6) < 1e-4);

  const b16 = computeUnitCostPer1M({
    capexUSD: 1600,
    lifespanHours: 26280,
    totalWatts: 400,
    pue: 1.0,
    electricityUSDPerKWh: 0.15,
    tokensPerSec: 800,
    utilization: 0.75,
  });
  assert.ok(b16.unitCostUSDPer1M > 0.055 && b16.unitCostUSDPer1M < 0.057);
  assert.ok(b16.fairMaxPriceUSDPer1M < 0.09);
});

test("checkEconomicCorridor accepts fair cost-plus corridor and blocks greed/bankruptcy/lockouts", () => {
  const ok = checkEconomicCorridor({
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 0.35,
    protocolTakeRate: 0.05,
    overageMultiplier: 1.0,
    alwaysFreeCoreAvailable: true,
    refundableUnusedDeposit: true,
    softThrottleOnQuota: true,
  });
  assert.equal(ok.inViableCorridor, true);
  assert.deepEqual(ok.violations, []);

  const greedy = checkEconomicCorridor({
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 5.0,
    protocolTakeRate: 0.5,
    overageMultiplier: 3.0,
    alwaysFreeCoreAvailable: false,
    refundableUnusedDeposit: false,
    softThrottleOnQuota: false,
  });
  assert.equal(greedy.inViableCorridor, false);
  assert.ok(greedy.violations.some((v) => v.startsWith("greed_price_ceiling:")));
  assert.ok(greedy.violations.some((v) => v.startsWith("greedy_take_rate:")));
  assert.ok(greedy.violations.some((v) => v.startsWith("overage_gouging:")));
  assert.ok(greedy.violations.some((v) => v.startsWith("always_free_core_missing:")));
  assert.ok(greedy.violations.some((v) => v.startsWith("non_refundable_breakage:")));
  assert.ok(greedy.violations.some((v) => v.startsWith("hard_cliff_lockout:")));

  const underpriced = checkEconomicCorridor({
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 0.35,
    protocolTakeRate: 0.5,
    alwaysFreeCoreAvailable: true,
  });
  assert.equal(underpriced.inViableCorridor, false);
  assert.ok(underpriced.violations.some((v) => v.startsWith("provider_bankruptcy_risk:")));
});

test("simulateEcosystemTrajectory flags healthy growth, greed death spiral, and bankruptcy spiral", () => {
  const fair = simulateEcosystemTrajectory({
    initialUsers: 1000,
    months: 12,
    priceFairRatio: 1.0,
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 0.35,
    protocolTakeRate: 0.05,
  });
  assert.equal(fair.status, "healthy_growth");
  assert.ok(fair.finalUsers > 1600 && fair.networkValueRatio > 2.5);

  const greed = simulateEcosystemTrajectory({
    initialUsers: 1000,
    months: 12,
    priceFairRatio: 3.0,
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 1.05,
    protocolTakeRate: 0.05,
  });
  assert.equal(greed.status, "greed_death_spiral");
  assert.ok(greed.finalUsers < 120 && greed.networkValueRatio < 0.02);

  const bankrupt = simulateEcosystemTrajectory({
    initialUsers: 1000,
    months: 12,
    priceFairRatio: 1.0,
    unitCostUSDPer1M: 0.25,
    priceUSDPer1M: 0.35,
    protocolTakeRate: 0.5,
  });
  assert.equal(bankrupt.status, "bankruptcy_death_spiral");
  assert.ok(bankrupt.hostProfitUSDPer1M < 0);
});

test("computeConcentrationHHI detects competitive vs concentrated meshes", () => {
  const healthy = computeConcentrationHHI([10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
  assert.equal(healthy.status, "competitive");
  assert.ok(Math.abs(healthy.hhi - 0.1) < 1e-9);

  const moderate = computeConcentrationHHI([20, 20, 20, 20, 20]);
  assert.equal(moderate.status, "moderate_concentration");
  assert.ok(Math.abs(moderate.hhi - 0.2) < 1e-9);

  const whale = computeConcentrationHHI([60, 10, 10, 10, 10]);
  assert.equal(whale.status, "critical_concentration");
  assert.ok(Math.abs(whale.hhi - 0.4) < 1e-9);
});

test("rejects invalid economic inputs fail-closed", () => {
  assert.throws(() => computeUnitCostPer1M(null), RangeError);
  assert.throws(
    () => computeUnitCostPer1M({ totalWatts: -1, electricityUSDPerKWh: 0.15, tokensPerSec: 100 }),
    RangeError,
  );
  assert.throws(
    () =>
      checkEconomicCorridor({
        unitCostUSDPer1M: 0,
        priceUSDPer1M: 1,
        protocolTakeRate: 0.05,
        alwaysFreeCoreAvailable: true,
      }),
    RangeError,
  );
  assert.throws(() => computeConcentrationHHI([]), RangeError);
  assert.throws(() => computeConcentrationHHI([0, 0]), RangeError);
});

test("NXR-20: computeUnitCostPer1M scales compute cost by Dory 2.0 loop count k", () => {
  const k1 = computeUnitCostPer1M({
    capexUSD: 1600,
    totalWatts: 400,
    electricityUSDPerKWh: 0.15,
    tokensPerSec: 100,
    loopCount: 1,
  });
  const k4 = computeUnitCostPer1M({
    capexUSD: 1600,
    totalWatts: 400,
    electricityUSDPerKWh: 0.15,
    tokensPerSec: 100,
    loopCount: 4,
    loopBaseParamsB: 3.7,
    loopDeltaParamsB: 1.5,
  });
  assert.equal(k1.loopComputeMultiplier, 1);
  assert.ok(Math.abs(k4.loopComputeMultiplier - 8.2 / 3.7) < 1e-9);
  assert.ok(k4.unitCostUSDPer1M > k1.unitCostUSDPer1M * 2.2);
  assert.throws(
    () =>
      computeUnitCostPer1M({
        totalWatts: 400,
        electricityUSDPerKWh: 0.15,
        tokensPerSec: 100,
        loopCount: 0,
      }),
    RangeError,
  );
});
