/**
 * nexusSelfCost.js — NXR-16 Black-Hole Whitepaper v4 self-referential overhead
 * and anti-black-hole break-even calculator:
 *   Computes honest net storage cost for Reed-Solomon RS(k, m) erasure-coded
 *   model distribution including per-chunk AEAD authentication overhead,
 *   Merkle proof depth per chunk, daily churn repair bandwidth/storage, and
 *   daily fleet heartbeat/control-plane traffic.
 *
 * Security controls: pure bounded numeric validation (CWE-20), zero network/shell calls.
 */

const DECIMAL_BYTES_PER_GB = 1e9;
const DECIMAL_BYTES_PER_MB = 1e6;
const MERKLE_HASH_BYTES = 32;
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
    aeadOverheadBytes = 28,
    dailyChurnRate = 0.05,
    heartbeatBytesPerPeerDay = 1048576,
    dataShards = 8,
    parityShards = 4,
    deltasCount = 0,
    deltaGB = 0,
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
  const dailyChurnRepairGB = dailyChurnRate * rsShardGB;
  const dailyControlPlaneGB = (peerCount * heartbeatBytesPerPeerDay) / DECIMAL_BYTES_PER_GB;

  const totalNetGB = rsShardGB + aeadOverheadGB + dailyChurnRepairGB + dailyControlPlaneGB;
  if (
    !Number.isFinite(monolithicGB) ||
    !Number.isFinite(rsShardGB) ||
    !Number.isFinite(merkleProofBytesPerChunk) ||
    !Number.isFinite(aeadOverheadGB) ||
    !Number.isFinite(dailyChurnRepairGB) ||
    !Number.isFinite(dailyControlPlaneGB) ||
    !Number.isFinite(totalNetGB) ||
    totalNetGB <= 0
  ) {
    throw new RangeError("computed storage values overflowed finite bounds");
  }

  const netReductionRatio = monolithicGB / totalNetGB;
  const isNetStorageWin = totalNetGB < monolithicGB;
  const overheadFraction = (totalNetGB - rsShardGB) / totalNetGB;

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
      `no_net_storage_win: totalNetGB (${totalNetGB}) >= monolithicGB (${monolithicGB})`,
    );
  }

  return {
    monolithicGB,
    rsShardGB,
    merkleProofBytesPerChunk,
    aeadOverheadGB,
    dailyChurnRepairGB,
    dailyControlPlaneGB,
    totalNetGB,
    netReductionRatio,
    isNetStorageWin,
    overheadFraction,
    warnings,
  };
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
