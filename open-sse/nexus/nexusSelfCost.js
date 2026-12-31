/**
 * nexusSelfCost.js — NXR-16 / NXR-17 Black-Hole Whitepaper v5.0 self-referential
 * overhead, dimensional stock-vs-flow separation, break-even, and MTTDL calculator:
 *   - Separates stock [GB] from flow [GB/day] (never sums GB + GB/day!) and
 *     computes cumulative net bytes over horizonDays: stockGB + horizonDays * flowGBPerDay.
 *   - Uses P2PB1 default framing (32 B/chunk = 12 B nonce + 16 B tag + 4 B length).
 *   - Accounts for canonical origin copies (originCopies * logicalGB), optional
 *     global index stock, ledger growth stock, and eager/lazy RS(k,m) repair
 *     amplification (alpha = k eager, k/t lazy batched).
 *   - Provides estimateMTTDL for independent permanent-loss reliability.
 *
 * Security controls: pure bounded numeric validation (CWE-20), zero network/shell calls.
 */

const DECIMAL_BYTES_PER_GB = 1e9;
const DECIMAL_BYTES_PER_MB = 1e6;
const MERKLE_HASH_BYTES = 32;
const P2PB1_AEAD_OVERHEAD_BYTES = 32;
const DEFAULT_HORIZON_DAYS = 30;
const DAYS_PER_YEAR = 365.25;
const SMALL_MODEL_THRESHOLD_GB = 4;
const SMALL_FLEET_THRESHOLD_PEERS = 5;
const HIGH_CHURN_THRESHOLD_PER_DAY = 0.25;

export function evaluateNetBlackHoleGain(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new RangeError("options must be an object");
  }

  const {
    modelSizeGB,
    peerCount,
    chunkSizeMB = 64,
    aeadOverheadBytes = P2PB1_AEAD_OVERHEAD_BYTES,
    dailyChurnRate = 0.05,
    heartbeatBytesPerPeerDay = 1048576,
    dataShards = 8,
    parityShards = 4,
    deltasCount = 0,
    deltaGB = 0,
    horizonDays = DEFAULT_HORIZON_DAYS,
    repairAmplificationAlpha = dataShards,
    originCopies = 2,
    globalIndexGB = 0,
    ledgerGrowthGBPerPeerDay = 0,
  } = options;

  assertPositiveFinite("modelSizeGB", modelSizeGB);
  assertIntInRange("peerCount", peerCount, 1, Number.MAX_SAFE_INTEGER);
  assertPositiveFinite("chunkSizeMB", chunkSizeMB);
  assertIntInRange("aeadOverheadBytes", aeadOverheadBytes, 0, Number.MAX_SAFE_INTEGER);
  assertFiniteInRange("dailyChurnRate", dailyChurnRate, 0, 1);
  assertNonNegativeFinite("heartbeatBytesPerPeerDay", heartbeatBytesPerPeerDay);
  assertIntInRange("dataShards", dataShards, 1, 64);
  assertIntInRange("parityShards", parityShards, 0, 64);
  assertIntInRange("deltasCount", deltasCount, 0, Number.MAX_SAFE_INTEGER);
  assertNonNegativeFinite("deltaGB", deltaGB);
  assertPositiveFinite("horizonDays", horizonDays);
  assertNonNegativeFinite("repairAmplificationAlpha", repairAmplificationAlpha);
  assertIntInRange("originCopies", originCopies, 0, Number.MAX_SAFE_INTEGER);
  assertNonNegativeFinite("globalIndexGB", globalIndexGB);
  assertNonNegativeFinite("ledgerGrowthGBPerPeerDay", ledgerGrowthGBPerPeerDay);

  const logicalGB = modelSizeGB + deltasCount * deltaGB;
  const monolithicGB = peerCount * (1 + deltasCount) * modelSizeGB;
  const rsFactor = (dataShards + parityShards) / dataShards;
  const rsShardGB = rsFactor * logicalGB;

  const chunks = Math.max(
    1,
    Math.ceil((rsShardGB * DECIMAL_BYTES_PER_GB) / (chunkSizeMB * DECIMAL_BYTES_PER_MB)),
  );
  const merkleProofBytesPerChunk = Math.ceil(Math.log2(Math.max(2, chunks))) * MERKLE_HASH_BYTES;
  const aeadOverheadGB = (chunks * aeadOverheadBytes) / DECIMAL_BYTES_PER_GB;
  const originGB = originCopies * logicalGB;
  const ledgerStockGB = peerCount * ledgerGrowthGBPerPeerDay * horizonDays;

  const stockGB = rsShardGB + aeadOverheadGB + originGB + globalIndexGB + ledgerStockGB;

  const dailyChurnRepairGB = repairAmplificationAlpha * dailyChurnRate * rsShardGB;
  const dailyControlPlaneGB = (peerCount * heartbeatBytesPerPeerDay) / DECIMAL_BYTES_PER_GB;
  const flowGBPerDay = dailyChurnRepairGB + dailyControlPlaneGB;

  const cumulativeNetGB = stockGB + horizonDays * flowGBPerDay;

  if (
    !Number.isFinite(logicalGB) ||
    !Number.isFinite(monolithicGB) ||
    !Number.isFinite(rsShardGB) ||
    !Number.isFinite(merkleProofBytesPerChunk) ||
    !Number.isFinite(aeadOverheadGB) ||
    !Number.isFinite(originGB) ||
    !Number.isFinite(ledgerStockGB) ||
    !Number.isFinite(stockGB) ||
    stockGB <= 0 ||
    !Number.isFinite(dailyChurnRepairGB) ||
    !Number.isFinite(dailyControlPlaneGB) ||
    !Number.isFinite(flowGBPerDay) ||
    !Number.isFinite(cumulativeNetGB) ||
    cumulativeNetGB <= 0
  ) {
    throw new RangeError("computed storage values overflowed finite bounds");
  }

  const netReductionRatio = monolithicGB / stockGB;
  const cumulativeReductionRatio = monolithicGB / cumulativeNetGB;
  const isNetStorageWin = stockGB < monolithicGB;
  const isNetCumulativeWin = cumulativeNetGB < monolithicGB;
  const overheadFraction = (stockGB - rsShardGB) / stockGB;

  const warnings = [];
  if (modelSizeGB < SMALL_MODEL_THRESHOLD_GB) {
    warnings.push(
      `small_model: modelSizeGB (${modelSizeGB}) < ${SMALL_MODEL_THRESHOLD_GB} GB; overhead dominates small models`,
    );
  }
  if (peerCount < SMALL_FLEET_THRESHOLD_PEERS) {
    warnings.push(
      `small_fleet: peerCount (${peerCount}) < ${SMALL_FLEET_THRESHOLD_PEERS}; insufficient peers to amortize RS shards`,
    );
  }
  if (dailyChurnRate >= HIGH_CHURN_THRESHOLD_PER_DAY) {
    warnings.push(
      `high_churn: dailyChurnRate (${dailyChurnRate}) >= ${HIGH_CHURN_THRESHOLD_PER_DAY}/day; repair traffic erodes savings`,
    );
  }
  if (!isNetStorageWin) {
    warnings.push(
      `no_net_storage_win: stockGB (${stockGB}) >= monolithicGB (${monolithicGB})`,
    );
  }
  if (!isNetCumulativeWin) {
    warnings.push(
      `no_net_cumulative_win: cumulativeNetGB (${cumulativeNetGB}) >= monolithicGB (${monolithicGB}) over ${horizonDays}d`,
    );
  }

  return {
    monolithicGB,
    rsShardGB,
    merkleProofBytesPerChunk,
    aeadOverheadGB,
    originGB,
    globalIndexGB,
    ledgerStockGB,
    stockGB,
    repairAmplificationAlpha,
    dailyChurnRepairGB,
    dailyControlPlaneGB,
    flowGBPerDay,
    horizonDays,
    cumulativeNetGB,
    netReductionRatio,
    cumulativeReductionRatio,
    isNetStorageWin,
    isNetCumulativeWin,
    overheadFraction,
    warnings,
  };
}

export function estimateMTTDL(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new RangeError("options must be an object");
  }

  const {
    mttfDays,
    mttrDays,
    dataShards = 8,
    parityShards = 4,
    stripeCount = 1000,
  } = options;

  assertPositiveFinite("mttfDays", mttfDays);
  assertPositiveFinite("mttrDays", mttrDays);
  assertIntInRange("dataShards", dataShards, 1, 64);
  assertIntInRange("parityShards", parityShards, 0, 64);
  assertIntInRange("stripeCount", stripeCount, 1, Number.MAX_SAFE_INTEGER);

  const n = dataShards + parityShards;
  const failureWays = n * binomial(n - 1, parityShards);
  const stripeMttdlDays = (mttfDays * Math.pow(mttfDays / mttrDays, parityShards)) / failureWays;
  const modelMttdlDays = stripeMttdlDays / stripeCount;

  if (
    !Number.isFinite(failureWays) ||
    failureWays <= 0 ||
    !Number.isFinite(stripeMttdlDays) ||
    !Number.isFinite(modelMttdlDays)
  ) {
    throw new RangeError("computed MTTDL values overflowed finite bounds");
  }

  return {
    stripeMttdlDays,
    modelMttdlDays,
    pass1Year: modelMttdlDays >= DAYS_PER_YEAR,
  };
}

function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  const m = Math.min(k, n - k);
  let result = 1;
  for (let i = 1; i <= m; i += 1) {
    result = (result * (n - m + i)) / i;
  }
  return result;
}

function assertPositiveFinite(name, value) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite > 0`);
  }
}

function assertNonNegativeFinite(name, value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite >= 0`);
  }
}

function assertFiniteInRange(name, value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite in [${min}, ${max}]`);
  }
}

function assertIntInRange(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer in [${min}, ${max}]`);
  }
}
