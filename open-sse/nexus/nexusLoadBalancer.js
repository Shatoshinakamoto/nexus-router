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
  if (
    peer.minFreeOsRamMiB !== undefined &&
    (!Number.isFinite(peer.minFreeOsRamMiB) || peer.minFreeOsRamMiB < 1024)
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
  let spillPenalty = 0;
  const mode = peer.moeSpillMode ?? peer.moe_spill_mode;
  if (mode === "os_paged_spill") spillPenalty = 2.0;
  else if (mode === "nvme_direct") spillPenalty = 0.5;
  else if (mode === "cpu_inplace") spillPenalty = 0.2;
  return inFlight + ewmaMs / 1000 + spillPenalty;
}

/**
 * Troubleshooting hint from Video 33 (i29N3HB_o4Q, FerrousLLM/Ollama v0.40.14):
 * On Windows + NVIDIA, Ollama defaults use_mmap off, crashing large spilling models.
 * Returns { use_mmap: true|null, reason } so UIs can guide users without altering Linux/macOS defaults.
 */
export function recommendOllamaWindowsMmap({ os, gpuVendor, modelSizeGB, vramGB }) {
  if (!Number.isFinite(modelSizeGB) || modelSizeGB <= 0) {
    throw new RangeError("modelSizeGB must be finite > 0");
  }
  if (!Number.isFinite(vramGB) || vramGB < 0) {
    throw new RangeError("vramGB must be finite >= 0");
  }
  const isWin = String(os || "").toLowerCase().startsWith("win");
  const isNvidia = String(gpuVendor || "").toLowerCase().includes("nvidia");
  if (isWin && isNvidia && modelSizeGB > vramGB) {
    return {
      use_mmap: true,
      bypass_page_cache_recommended: true,
      reason: "Windows+NVIDIA spilling model: enable use_mmap=true to avoid Ollama load crash (load fix, not decode speedup).",
    };
  }
  return {
    use_mmap: null,
    bypass_page_cache_recommended: modelSizeGB > vramGB,
    reason: modelSizeGB > vramGB
      ? "Model exceeds VRAM; prefer O_DIRECT / direct SSD bypass where supported to protect min free OS RAM."
      : "Model fits in VRAM; default memory mapping is sufficient.",
  };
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

/**
 * Pollaczek-Khinchine M/G/1 mean queueing wait (Whitepaper v7.0 §2.19).
 * Captures heavy-tailed LLM output lengths where squaredCoeffVar (cs^2) > 1
 * causes waits far worse than M/M/1 exponential assumptions (cs^2 = 1).
 */
export function checkMG1QueueWait({ rho, meanServiceTimeSec, squaredCoeffVar = 1.0 }) {
  if (!Number.isFinite(rho) || rho < 0) {
    throw new RangeError("rho must be finite >= 0");
  }
  if (!Number.isFinite(meanServiceTimeSec) || meanServiceTimeSec <= 0) {
    throw new RangeError("meanServiceTimeSec must be finite > 0");
  }
  if (!Number.isFinite(squaredCoeffVar) || squaredCoeffVar < 0) {
    throw new RangeError("squaredCoeffVar must be finite >= 0");
  }
  if (rho >= 1) {
    return {
      rho: round4(rho),
      stable: false,
      saturated: true,
      squaredCoeffVar: round4(squaredCoeffVar),
      meanWaitSec: Number.POSITIVE_INFINITY,
      mm1WaitSec: Number.POSITIVE_INFINITY,
      heavyTailMultiplier: round4((1 + squaredCoeffVar) / 2),
    };
  }
  const mm1Wait = (rho / (1 - rho)) * meanServiceTimeSec;
  const heavyTailMultiplier = (1 + squaredCoeffVar) / 2;
  return {
    rho: round4(rho),
    stable: true,
    saturated: rho >= SATURATION_KNEE,
    squaredCoeffVar: round4(squaredCoeffVar),
    meanWaitSec: round3(mm1Wait * heavyTailMultiplier),
    mm1WaitSec: round3(mm1Wait),
    heavyTailMultiplier: round4(heavyTailMultiplier),
  };
}

/**
 * Length-independent KV-migration vs recompute break-even (Whitepaper v7.0 §2.19).
 * Shipping KV beats recomputing iff linkGbps > kvBytesPerToken * prefillTokPerSec * 8 / 1e9.
 */
export function shouldShipKvCache({ kvBytesPerToken, prefillTokPerSec, linkGbps }) {
  if (!Number.isFinite(kvBytesPerToken) || kvBytesPerToken < 0) {
    throw new RangeError("kvBytesPerToken must be finite >= 0");
  }
  if (!Number.isFinite(prefillTokPerSec) || prefillTokPerSec <= 0) {
    throw new RangeError("prefillTokPerSec must be finite > 0");
  }
  if (!Number.isFinite(linkGbps) || linkGbps <= 0) {
    throw new RangeError("linkGbps must be finite > 0");
  }
  const breakevenGbps = (kvBytesPerToken * prefillTokPerSec * 8) / 1e9;
  return {
    breakevenGbps: round4(breakevenGbps),
    linkGbps: round4(linkGbps),
    shipWins: linkGbps > breakevenGbps,
    marginRatio: breakevenGbps > 0 ? round4(linkGbps / breakevenGbps) : Number.POSITIVE_INFINITY,
  };
}

/**
 * Closed-form lossless entropy-coding cost gate (Whitepaper v7.0 §2.20).
 * Decompressing on the fly beats raw reads iff storageBandwidthMBs < decompressMBs * (1 - ratio).
 */
export function evaluateRansCostGate({ storageBandwidthMBs, decompressMBs, ratio }) {
  if (!Number.isFinite(storageBandwidthMBs) || storageBandwidthMBs <= 0) {
    throw new RangeError("storageBandwidthMBs must be finite > 0");
  }
  if (!Number.isFinite(decompressMBs) || decompressMBs <= 0) {
    throw new RangeError("decompressMBs must be finite > 0");
  }
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    throw new RangeError("ratio must be finite in (0, 1)");
  }
  const breakevenBandwidthMBs = decompressMBs * (1 - ratio);
  return {
    breakevenBandwidthMBs: round3(breakevenBandwidthMBs),
    storageBandwidthMBs: round3(storageBandwidthMBs),
    ransWins: storageBandwidthMBs < breakevenBandwidthMBs,
  };
}
