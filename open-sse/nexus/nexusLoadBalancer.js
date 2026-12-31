/**
 * nexusLoadBalancer.js — NXR-14 Black-Hole Whitepaper v3 dynamic load balancing
 * and asymmetric broadband analytical helpers:
 *   1. Consumer asymmetric / fiber symmetric / datacenter tier classification
 *      with bufferbloat-safe uplink caps (CCR-1 / CCR-5) and mirror gating.
 *   2. Decimal-GB transfer-time estimator with TCP efficiency factor.
 *   3. Bounded EWMA latency smoother.
 *   4. Little's Law & M/M/c queue stability / saturation-knee detector.
 *   5. Power-of-Two-Choices (Po2C) peer selector skipping saturated, blocked,
 *      and pickle-serialized peers in constant time (exactly 2 RNG draws).
 *
 * Security controls: pure bounded numeric validation (CWE-20), zero network/shell calls.
 */

const DEFAULT_TCP_EFFICIENCY = 0.85;
const DEFAULT_EWMA_ALPHA = 0.25;
const CONSUMER_SAFE_UPLINK_RATIO = 0.5;
const FIBER_SAFE_UPLINK_RATIO = 0.5;
const DATACENTER_SAFE_UPLINK_RATIO = 0.85;
const SATURATION_KNEE = 0.8;

export function classifyNetworkTier({ downMbps, upMbps }) {
  if (!Number.isFinite(downMbps) || downMbps <= 0) {
    throw new RangeError("downMbps must be finite > 0");
  }
  if (!Number.isFinite(upMbps) || upMbps <= 0) {
    throw new RangeError("upMbps must be finite > 0");
  }

  let tier;
  let safeRatio;
  let allowMonolithicMirror;

  if (downMbps >= 5000 && upMbps >= 5000) {
    tier = "datacenter";
    safeRatio = DATACENTER_SAFE_UPLINK_RATIO;
    allowMonolithicMirror = true;
  } else if (downMbps >= 500 && upMbps >= 500) {
    tier = "fiber_symmetric";
    safeRatio = FIBER_SAFE_UPLINK_RATIO;
    allowMonolithicMirror = false;
  } else {
    tier = "consumer_asymmetric";
    safeRatio = CONSUMER_SAFE_UPLINK_RATIO;
    allowMonolithicMirror = false;
  }

  return {
    tier,
    downMbps: round3(downMbps),
    upMbps: round3(upMbps),
    asymmetryRatio: round3(downMbps / upMbps),
    maxSafeUplinkMbps: round3(upMbps * safeRatio),
    allowMonolithicMirror,
  };
}

export function estimateTransferSeconds({
  sizeGB,
  bandwidthMbps,
  tcpEfficiency = DEFAULT_TCP_EFFICIENCY,
}) {
  if (!Number.isFinite(sizeGB) || sizeGB < 0) {
    throw new RangeError("sizeGB must be finite >= 0");
  }
  if (!Number.isFinite(bandwidthMbps) || bandwidthMbps <= 0) {
    throw new RangeError("bandwidthMbps must be finite > 0");
  }
  if (!Number.isFinite(tcpEfficiency) || tcpEfficiency <= 0 || tcpEfficiency > 1) {
    throw new RangeError("tcpEfficiency must be in (0, 1]");
  }
  return round3((8 * sizeGB * 1000) / (bandwidthMbps * tcpEfficiency));
}

export function updateEwmaLatency(prevMs, sampleMs, alpha = DEFAULT_EWMA_ALPHA) {
  if (!Number.isFinite(sampleMs) || sampleMs < 0) {
    throw new RangeError("sampleMs must be finite >= 0");
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
    throw new RangeError("alpha must be in (0, 1]");
  }
  if (prevMs === null || prevMs === undefined) {
    return round3(sampleMs);
  }
  if (!Number.isFinite(prevMs) || prevMs < 0) {
    throw new RangeError("prevMs must be finite >= 0");
  }
  return round3(alpha * sampleMs + (1 - alpha) * prevMs);
}

export function checkQueueStability({
  arrivalRatePerSec,
  serviceRatePerSec,
  concurrency,
}) {
  if (!Number.isFinite(arrivalRatePerSec) || arrivalRatePerSec < 0) {
    throw new RangeError("arrivalRatePerSec must be finite >= 0");
  }
  if (!Number.isFinite(serviceRatePerSec) || serviceRatePerSec <= 0) {
    throw new RangeError("serviceRatePerSec must be finite > 0");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError("concurrency must be integer >= 1");
  }

  const capacityPerSec = concurrency * serviceRatePerSec;
  const rawRho = arrivalRatePerSec / capacityPerSec;
  const expectedInService = arrivalRatePerSec / serviceRatePerSec;

  return {
    rho: round4(rawRho),
    stable: rawRho < 1,
    saturated: rawRho >= SATURATION_KNEE,
    capacityPerSec: round3(capacityPerSec),
    headroomPerSec: round3(Math.max(0, capacityPerSec - arrivalRatePerSec)),
    meanServiceTimeSec: round3(1 / serviceRatePerSec),
    expectedInService: round3(expectedInService),
  };
}

export function pickPowerOfTwo(peers, rngFn = Math.random) {
  if (!Array.isArray(peers)) {
    throw new TypeError("peers must be an array");
  }
  if (typeof rngFn !== "function") {
    throw new TypeError("rngFn must be a function");
  }

  const eligible = peers.filter(isEligiblePeer);
  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0];

  const i = Math.floor(readUnitRng(rngFn) * eligible.length);
  const offset = Math.floor(readUnitRng(rngFn) * (eligible.length - 1));
  const j = offset >= i ? offset + 1 : offset;

  const first = eligible[i];
  const second = eligible[j];
  return effectiveLoad(first) <= effectiveLoad(second) ? first : second;
}

function isEligiblePeer(peer) {
  if (!peer || typeof peer !== "object") return false;
  if (peer.saturated === true || peer.blocked === true) return false;
  if (peer.status === "saturated" || peer.status === "blocked") return false;
  if (
    peer.serialization_safety === "pickle" ||
    peer.serializationSafety === "pickle" ||
    peer.pickle === true
  ) {
    return false;
  }
  const inFlight = peer.inFlight ?? 0;
  const ewmaMs = peer.ewmaMs ?? 0;
  if (!Number.isFinite(inFlight) || inFlight < 0) return false;
  if (!Number.isFinite(ewmaMs) || ewmaMs < 0) return false;
  return true;
}

function effectiveLoad(peer) {
  const inFlight = peer.inFlight ?? 0;
  const ewmaMs = peer.ewmaMs ?? 0;
  return inFlight + ewmaMs / 1000;
}

function readUnitRng(rngFn) {
  const v = rngFn();
  if (!Number.isFinite(v) || v < 0 || v >= 1) {
    throw new RangeError("rngFn must return a finite number in [0, 1)");
  }
  return v;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}
