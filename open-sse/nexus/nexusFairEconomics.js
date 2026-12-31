/**
 * nexusFairEconomics.js — NXR-18 Black-Hole Whitepaper v6.0 Economic &
 * Usage-Limit Event Horizon safeguards:
 *   - computeUnitCostPer1M: honest node electricity + capex + PUE + egress +
 *     wear/meta cost per 1M tokens.
 *   - checkEconomicCorridor: enforces Always-Free Core, provider sustainability
 *     floor (host keeps >= unitCost * minMargin), consumer greed ceiling
 *     (price <= unitCost * maxMargin), protocol take-rate cap (<= 15% default),
 *     overage multiplier cap (<= 1.15x), and refundable unused deposits.
 *   - simulateEcosystemTrajectory: discrete monthly two-sided churn/growth
 *     model tracking cooperative N^2 network value to catch greed or
 *     bankruptcy death spirals before they kill the ecosystem.
 *   - computeConcentrationHHI: anti-monopoly Herfindahl-Hirschman Index check.
 *
 * Security controls: pure bounded finite numeric validation (CWE-20), zero
 * network/FS/shell calls.
 */

export const DEFAULT_MIN_MARGIN = 1.15;
export const DEFAULT_MAX_MARGIN = 1.5;
export const DEFAULT_MAX_TAKE_RATE = 0.15;
export const DEFAULT_MAX_OVERAGE_MULTIPLIER = 1.15;
export const HHI_MODERATE_THRESHOLD = 0.15;
export const HHI_CRITICAL_THRESHOLD = 0.25;
export const SINGLE_OPERATOR_WARN_SHARE = 0.33;

export function computeUnitCostPer1M(options) {
  assertObj(options);
  const {
    capexUSD = 0,
    lifespanHours = 26280,
    totalWatts,
    pue = 1.0,
    electricityUSDPerKWh,
    tokensPerSec,
    utilization = 1.0,
    egressGBPer1M = 0,
    egressUSDPerGB = 0,
    wearUSDPer1M = 0,
    metaUSDPer1M = 0,
    loopCount = 1,
    loopBaseParamsB = 3.7,
    loopDeltaParamsB = 1.5,
  } = options;

  assertNonNeg("capexUSD", capexUSD);
  assertPos("lifespanHours", lifespanHours);
  assertNonNeg("totalWatts", totalWatts);
  assertRange("pue", pue, 1.0, 5.0);
  assertNonNeg("electricityUSDPerKWh", electricityUSDPerKWh);
  assertPos("tokensPerSec", tokensPerSec);
  assertRange("utilization", utilization, 0.01, 1.0);
  assertNonNeg("egressGBPer1M", egressGBPer1M);
  assertNonNeg("egressUSDPerGB", egressUSDPerGB);
  assertNonNeg("wearUSDPer1M", wearUSDPer1M);
  assertNonNeg("metaUSDPer1M", metaUSDPer1M);
  assertInt("loopCount", loopCount, 1, 16);
  assertPos("loopBaseParamsB", loopBaseParamsB);
  assertNonNeg("loopDeltaParamsB", loopDeltaParamsB);

  const loopComputeMultiplier =
    loopCount === 1 ? 1.0 : (loopBaseParamsB + (loopCount - 1) * loopDeltaParamsB) / loopBaseParamsB;
  const effectiveTokS = tokensPerSec * utilization;
  const nodeHoursPer1M = (1e6 / (3600 * effectiveTokS)) * loopComputeMultiplier;
  const capexPerHour = capexUSD / lifespanHours;
  const elecPerHour = pue * (totalWatts / 1000) * electricityUSDPerKWh;
  const computeUSDPer1M = nodeHoursPer1M * (capexPerHour + elecPerHour);
  const egressUSDPer1M = egressGBPer1M * egressUSDPerGB;
  const unitCostUSDPer1M = computeUSDPer1M + egressUSDPer1M + wearUSDPer1M + metaUSDPer1M;

  if (!Number.isFinite(unitCostUSDPer1M) || unitCostUSDPer1M < 0) {
    throw new RangeError("unitCostUSDPer1M overflowed finite bounds");
  }

  return {
    effectiveTokS,
    loopCount,
    loopComputeMultiplier,
    nodeHoursPer1M,
    hourlyCostUSD: capexPerHour + elecPerHour,
    computeUSDPer1M,
    egressUSDPer1M,
    unitCostUSDPer1M,
    fairMinPriceUSDPer1M: unitCostUSDPer1M * DEFAULT_MIN_MARGIN,
    fairMaxPriceUSDPer1M: unitCostUSDPer1M * DEFAULT_MAX_MARGIN,
  };
}

export function checkEconomicCorridor(options) {
  assertObj(options);
  const {
    unitCostUSDPer1M,
    priceUSDPer1M,
    protocolTakeRate,
    overageMultiplier = 1.0,
    alwaysFreeCoreAvailable,
    refundableUnusedDeposit = true,
    softThrottleOnQuota = true,
    minMargin = DEFAULT_MIN_MARGIN,
    maxMargin = DEFAULT_MAX_MARGIN,
    maxTakeRate = DEFAULT_MAX_TAKE_RATE,
    maxOverageMultiplier = DEFAULT_MAX_OVERAGE_MULTIPLIER,
  } = options;

  assertPos("unitCostUSDPer1M", unitCostUSDPer1M);
  assertNonNeg("priceUSDPer1M", priceUSDPer1M);
  assertRange("protocolTakeRate", protocolTakeRate, 0, 1);
  assertRange("overageMultiplier", overageMultiplier, 0, 100);
  if (typeof alwaysFreeCoreAvailable !== "boolean") {
    throw new RangeError("alwaysFreeCoreAvailable must be boolean");
  }
  if (typeof refundableUnusedDeposit !== "boolean") {
    throw new RangeError("refundableUnusedDeposit must be boolean");
  }
  if (typeof softThrottleOnQuota !== "boolean") {
    throw new RangeError("softThrottleOnQuota must be boolean");
  }
  assertRange("minMargin", minMargin, 1.0, 10.0);
  assertRange("maxMargin", maxMargin, minMargin, 50.0);
  assertRange("maxTakeRate", maxTakeRate, 0, 0.5);
  assertRange("maxOverageMultiplier", maxOverageMultiplier, 1.0, 5.0);

  const hostNetUSDPer1M = priceUSDPer1M * (1 - protocolTakeRate);
  const priceToUnitRatio = priceUSDPer1M / unitCostUSDPer1M;
  const hostMarginRatio = hostNetUSDPer1M / unitCostUSDPer1M;

  const violations = [];
  if (!alwaysFreeCoreAvailable) {
    violations.push("always_free_core_missing: local/offline/BYOK core must remain unpaywalled");
  }
  if (hostNetUSDPer1M < unitCostUSDPer1M * minMargin) {
    violations.push(
      `provider_bankruptcy_risk: hostNet (${hostNetUSDPer1M.toFixed(4)}) < minSustainable (${(unitCostUSDPer1M * minMargin).toFixed(4)})`,
    );
  }
  if (priceUSDPer1M > unitCostUSDPer1M * maxMargin) {
    violations.push(
      `greed_price_ceiling: price (${priceUSDPer1M.toFixed(4)}) > fairMax (${(unitCostUSDPer1M * maxMargin).toFixed(4)})`,
    );
  }
  if (protocolTakeRate > maxTakeRate) {
    violations.push(
      `greedy_take_rate: protocolTakeRate (${protocolTakeRate}) > maxTakeRate (${maxTakeRate})`,
    );
  }
  if (overageMultiplier > maxOverageMultiplier) {
    violations.push(
      `overage_gouging: overageMultiplier (${overageMultiplier}) > maxOverageMultiplier (${maxOverageMultiplier})`,
    );
  }
  if (!refundableUnusedDeposit) {
    violations.push("non_refundable_breakage: unused prepaid deposit balance must remain refundable");
  }
  if (!softThrottleOnQuota) {
    violations.push("hard_cliff_lockout: quota exhaustion must degrade to free/local/DRR queue");
  }

  return {
    hostNetUSDPer1M,
    priceToUnitRatio,
    hostMarginRatio,
    inViableCorridor: violations.length === 0,
    violations,
  };
}

export function simulateEcosystemTrajectory(options) {
  assertObj(options);
  const {
    initialUsers,
    months = 12,
    acqRatePerMonth = 0.06,
    baseChurnPerMonth = 0.02,
    priceFairRatio,
    quotaCoverageRatio = 1.0,
    priceChurnCoeff = 0.08,
    priceChurnExponent = 1.5,
    quotaChurnCoeff = 0.1,
    quotaChurnExponent = 1.5,
    unitCostUSDPer1M = 0.25,
    priceUSDPer1M = 0.35,
    protocolTakeRate = 0.05,
  } = options;

  assertPos("initialUsers", initialUsers);
  assertInt("months", months, 1, 240);
  assertNonNeg("acqRatePerMonth", acqRatePerMonth);
  assertNonNeg("baseChurnPerMonth", baseChurnPerMonth);
  assertPos("priceFairRatio", priceFairRatio);
  assertRange("quotaCoverageRatio", quotaCoverageRatio, 0, 10);
  assertNonNeg("priceChurnCoeff", priceChurnCoeff);
  assertRange("priceChurnExponent", priceChurnExponent, 0.5, 5);
  assertNonNeg("quotaChurnCoeff", quotaChurnCoeff);
  assertRange("quotaChurnExponent", quotaChurnExponent, 0.5, 5);
  assertPos("unitCostUSDPer1M", unitCostUSDPer1M);
  assertNonNeg("priceUSDPer1M", priceUSDPer1M);
  assertRange("protocolTakeRate", protocolTakeRate, 0, 1);

  const greedPenalty =
    priceFairRatio > 1 ? priceChurnCoeff * Math.pow(priceFairRatio - 1, priceChurnExponent) : 0;
  const quotaPenalty =
    quotaCoverageRatio < 1
      ? quotaChurnCoeff * Math.pow(1 - quotaCoverageRatio, quotaChurnExponent)
      : 0;
  const netGrowthPerMonth = acqRatePerMonth - (baseChurnPerMonth + greedPenalty + quotaPenalty);
  const finalUsers = initialUsers * Math.exp(netGrowthPerMonth * months);
  const networkValueRatio = Math.pow(finalUsers / initialUsers, 2);
  const hostProfitUSDPer1M = priceUSDPer1M * (1 - protocolTakeRate) - unitCostUSDPer1M;

  let status = "healthy_growth";
  if (hostProfitUSDPer1M < 0) {
    status = "bankruptcy_death_spiral";
  } else if (netGrowthPerMonth < 0) {
    status = "greed_death_spiral";
  } else if (netGrowthPerMonth === 0) {
    status = "stagnant";
  }

  return {
    netGrowthPerMonth,
    greedPenaltyPerMonth: greedPenalty,
    quotaPenaltyPerMonth: quotaPenalty,
    finalUsers,
    networkValueRatio,
    hostProfitUSDPer1M,
    status,
  };
}

export function computeConcentrationHHI(shares) {
  if (!Array.isArray(shares) || shares.length === 0) {
    throw new RangeError("shares must be a non-empty array of positive finite values");
  }
  let total = 0;
  for (const s of shares) {
    if (!Number.isFinite(s) || s < 0) {
      throw new RangeError("each share must be finite >= 0");
    }
    total += s;
  }
  if (!Number.isFinite(total) || total <= 0) {
    throw new RangeError("total share sum must be finite > 0");
  }

  let hhi = 0;
  let maxShare = 0;
  for (const s of shares) {
    const norm = s / total;
    hhi += norm * norm;
    if (norm > maxShare) maxShare = norm;
  }

  let status = "competitive";
  if (hhi >= HHI_CRITICAL_THRESHOLD || maxShare > SINGLE_OPERATOR_WARN_SHARE) {
    status = "critical_concentration";
  } else if (hhi >= HHI_MODERATE_THRESHOLD) {
    status = "moderate_concentration";
  }

  return { hhi, maxShare, operatorCount: shares.length, status };
}

function assertObj(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new RangeError("options must be an object");
  }
}

function assertPos(name, v) {
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name} must be finite > 0`);
}

function assertNonNeg(name, v) {
  if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be finite >= 0`);
}

function assertRange(name, v, min, max) {
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`${name} must be finite in [${min}, ${max}]`);
  }
}

function assertInt(name, v, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new RangeError(`${name} must be an integer in [${min}, ${max}]`);
  }
}
