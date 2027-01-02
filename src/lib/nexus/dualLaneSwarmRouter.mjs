// =============================================================================
// File: src/lib/nexus/dualLaneSwarmRouter.mjs
// Purpose: NXH-W9-01 / NXH-W9-10 / NXH-W9-12 pure Dual-Lane routing helpers:
//          - Default-ON `fast_single_chat` lane (B=1 / solo coding / Qwen3-32B).
//          - Opt-in `shared_prefix_multi_agent_swarm` lane for 4..64 lightweight
//            3B-8B agents (web_browse, web_crawl, video_analysis, transcript_pull,
//            research).
//          - `llama.blood` companion peer gate (`bloodVersion >= 0.0.30` past 15
//            `<= 0.0.28` GHSAs, `loopbackAuthEnabled === true`, `dotnetSealValid === true`).
//          - Exact-quote 100K-1M RAG protection (rejects non-QAT Q4_0 and
//            lossy/helper-degraded peers).
//          - M/G/1 `rho >= 0.8` clean load-shed (`{ status: 429, retryAfterS }`).
//          - NXH-W9-12 planning gate (`autoOffloadEnabled: false` default).
//          - Reuses `open-sse/nexus` deduplicated catalog/peer counts, `HHI`,
//            and `checkMG1QueueWait`, plus `hardwareKvAdvisor.mjs` filters.
//          Lives under `src/lib/nexus/` so NXR-26 core stays < 255,000 B.
// Standards: CCR-1/CCR-2/CCR-3/CCR-5, FLM-05 (1024 MiB free OS RAM floor),
//            Black-Hole v7.1 (M/G/1 rho < 0.8, HHI concentration).
// Bounds:  Zero external deps, zero network/shell/FS calls.
// =============================================================================

import {
  MG1_CS2_DEFAULT,
  RHO_LOAD_SHED_THRESHOLD,
  checkMG1QueueWait,
  computeConcentrationHHI,
  deduplicateNexusCatalog,
} from "../../../open-sse/nexus/index.js";
import {
  FLM05_MIN_FREE_OS_RAM_MIB,
  filterPeersForWorkload,
} from "./hardwareKvAdvisor.mjs";

export const DUAL_LANE_FAST_SINGLE_CHAT = "fast_single_chat";
export const DUAL_LANE_SHARED_PREFIX_SWARM = "shared_prefix_multi_agent_swarm";

export const SWARM_MIN_AGENTS = 4;
export const SWARM_MAX_AGENTS = 64;
export const SWARM_MIN_MODEL_PARAMS_B = 3;
export const SWARM_MAX_MODEL_PARAMS_B = 8;
export const MIN_SAFE_BLOOD_VERSION = "0.0.30";
export const DEFAULT_AUTO_OFFLOAD_THRESHOLD = 4;
export const MAX_SWARM_PEERS = 2048;

export const SWARM_SUPPORTED_TASKS = Object.freeze([
  "web_browse",
  "web_crawl",
  "video_analysis",
  "transcript_pull",
  "research",
]);

const SWARM_TASK_SET = new Set(SWARM_SUPPORTED_TASKS);
const SEMVER_TRIPLE_RE =
  /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-[A-Za-z0-9.-]{1,32})?(?:\+[A-Za-z0-9.-]{1,32})?$/;

export const DEFAULT_DUAL_LANE_CONFIG = Object.freeze({
  fastSingleChatEnabled: true,
  sharedPrefixSwarmEnabled: false,
  autoOffloadEnabled: false,
  autoOffloadThreshold: DEFAULT_AUTO_OFFLOAD_THRESHOLD,
  requireExactQuotes: false,
  maxUtilizationRho: RHO_LOAD_SHED_THRESHOLD,
  minFreeOsRamMiB: FLM05_MIN_FREE_OS_RAM_MIB,
});

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function peerCaps(peer) {
  return isRecord(peer?.capabilities) ? peer.capabilities : peer;
}

function peerKey(peer, index = 0) {
  if (typeof peer?.peer_id === "string" && peer.peer_id.trim()) return peer.peer_id.trim();
  if (typeof peer?.id === "string" && peer.id.trim()) return peer.id.trim();
  return `peer-${index}`;
}

function isLlamaBloodCompanion(peer) {
  const caps = peerCaps(peer);
  const engine = String(peer?.engine ?? caps?.engine ?? "").trim().toLowerCase();
  return (
    engine === "llama.blood" ||
    engine === "llama-blood" ||
    peer?.isLlamaBloodCompanion === true ||
    caps?.is_llama_blood_companion === true ||
    peer?.bloodVersion !== undefined ||
    caps?.blood_version !== undefined
  );
}

/** Strict bounded SemVer triple parser (fail-closed on prerelease suffixes). */
export function parseSemverTriple(rawVersion) {
  if (typeof rawVersion !== "string") return null;
  const trimmed = rawVersion.trim();
  if (!trimmed || trimmed.length > 96) return null;
  const match = SEMVER_TRIPLE_RE.exec(trimmed);
  if (!match) return null;
  const coreOnly = trimmed.split("+", 1)[0];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    hasPrerelease: coreOnly.includes("-"),
  };
}

/** Compares two parsed SemVer triples (-1, 0, +1). */
export function compareSemverTriple(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.hasPrerelease !== b.hasPrerelease) return a.hasPrerelease ? -1 : 1;
  return 0;
}

const MIN_BLOOD_TRIPLE = parseSemverTriple(MIN_SAFE_BLOOD_VERSION);
const VULN_BLOOD_TRIPLE = parseSemverTriple("0.0.28");

/**
 * Enforces `llama.blood` companion peer security invariants (NXH-W9-01):
 *  - `bloodVersion >= 0.0.30` (explicitly flags `<= 0.0.28` affected by 15 GHSAs and `0.0.29` partial patches).
 *  - `loopbackAuthEnabled === true` (mandatory loopback auth proxy).
 *  - `dotnetSealValid === true` (.Net integrity seal verified).
 */
export function evaluateLlamaBloodPeerEligibility(peer) {
  if (!isRecord(peer)) {
    return { eligible: false, isCompanion: false, bloodVersion: null, reasons: ["invalid_peer"] };
  }
  if (!isLlamaBloodCompanion(peer)) {
    return { eligible: true, isCompanion: false, bloodVersion: null, reasons: [] };
  }

  const caps = peerCaps(peer);
  const rawVersion = peer.bloodVersion ?? caps?.blood_version ?? null;
  const loopbackAuthEnabled =
    peer.loopbackAuthEnabled === true || caps?.loopback_auth_enabled === true;
  const dotnetSealValid = peer.dotnetSealValid === true || caps?.dotnet_seal_valid === true;
  const reasons = [];

  const parsed = parseSemverTriple(rawVersion);
  if (!parsed) {
    reasons.push("blood_version_missing_or_invalid");
  } else if (compareSemverTriple(parsed, VULN_BLOOD_TRIPLE) <= 0) {
    reasons.push("blood_version_ghsa_vulnerable_le_0_0_28");
  } else if (parsed.hasPrerelease && parsed.major === 0 && parsed.minor === 0 && parsed.patch === 30) {
    reasons.push("blood_version_prerelease_unverified");
  } else if (compareSemverTriple(parsed, MIN_BLOOD_TRIPLE) < 0) {
    reasons.push("blood_version_below_0_0_30");
  }

  if (!loopbackAuthEnabled) {
    reasons.push("loopback_auth_required");
  }
  if (!dotnetSealValid) {
    reasons.push("dotnet_seal_invalid");
  }

  return {
    eligible: reasons.length === 0,
    isCompanion: true,
    bloodVersion: typeof rawVersion === "string" ? rawVersion.trim().slice(0, 64) : null,
    reasons,
  };
}

/**
 * Evaluates M/G/1 queueing utilization via `open-sse/nexus` `checkMG1QueueWait`.
 * Sheds cleanly with `{ shed: true, status: 429, retryAfterS }` whenever `rho >= threshold`
 * (default `0.8`, Black-Hole v7.1 saturation knee).
 */
export function evaluateMg1LoadShed({
  utilizationRho,
  meanServiceTimeSec = 1.0,
  squaredCoeffVar = MG1_CS2_DEFAULT,
  threshold = RHO_LOAD_SHED_THRESHOLD,
} = {}) {
  if (typeof utilizationRho !== "number" || !Number.isFinite(utilizationRho) || utilizationRho < 0) {
    return { shed: true, status: 429, retryAfterS: 60, mg1: null, reason: "invalid_utilization_rho" };
  }
  const safeSvc =
    typeof meanServiceTimeSec === "number" && Number.isFinite(meanServiceTimeSec) && meanServiceTimeSec > 0
      ? meanServiceTimeSec
      : 1.0;
  const safeCs2 =
    typeof squaredCoeffVar === "number" && Number.isFinite(squaredCoeffVar) && squaredCoeffVar >= 0
      ? squaredCoeffVar
      : MG1_CS2_DEFAULT;
  const safeThreshold =
    typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0 && threshold <= 1
      ? threshold
      : RHO_LOAD_SHED_THRESHOLD;

  const mg1 = checkMG1QueueWait({
    rho: utilizationRho,
    meanServiceTimeSec: safeSvc,
    squaredCoeffVar: safeCs2,
  });
  if (utilizationRho >= safeThreshold) {
    const retryAfterS = Number.isFinite(mg1.meanWaitSec)
      ? Math.min(60, Math.max(1, Math.ceil(mg1.meanWaitSec)))
      : 60;
    return { shed: true, status: 429, retryAfterS, mg1, reason: "mg1_rho_load_shed" };
  }
  return { shed: false, status: 200, retryAfterS: 0, mg1, reason: null };
}

/**
 * Reuses `open-sse/nexus` `deduplicateNexusCatalog` for catalog-level peer counts and
 * deduplicates direct peer arrays by canonical ID while honoring tenant `blockedPeerIds`.
 */
export function deduplicateDualLanePeers(
  peers,
  { modelsPayload = null, combosPayload = null, blockedPeerIds = null } = {}
) {
  const blocked = blockedPeerIds instanceof Set ? blockedPeerIds : new Set();
  const list = Array.isArray(peers) ? peers.slice(0, MAX_SWARM_PEERS) : [];
  const uniqueIds = new Set();
  const blockedSeen = new Set();
  const uniquePeers = [];

  for (let i = 0; i < list.length; i += 1) {
    const peer = list[i];
    if (!isRecord(peer)) continue;
    const id = peerKey(peer, i);
    if (uniqueIds.has(id)) continue;
    uniqueIds.add(id);
    if (blocked.has(id) || peer.blocked === true) {
      blockedSeen.add(id);
      continue;
    }
    uniquePeers.push(peer);
  }

  let catalogModels = [];
  if (modelsPayload && isRecord(modelsPayload)) {
    const deduped = deduplicateNexusCatalog(modelsPayload, {
      combosPayload,
      blockedPeerIds: blocked,
    });
    catalogModels = deduped.filter((row) => !row.virtual);
  }

  return {
    uniquePeers,
    rawPeerCount: list.length,
    deduplicatedPeerCount: uniqueIds.size,
    duplicateEntriesCollapsed: Math.max(0, list.length - uniqueIds.size),
    blockedPeerCount: blockedSeen.size,
    eligiblePeerCount: uniquePeers.length,
    catalogModels,
  };
}

/**
 * Computes operator concentration HHI over eligible peers via `open-sse/nexus`
 * `computeConcentrationHHI` (competitive / moderate_concentration / critical_concentration).
 */
export function evaluateDualLaneHhi(eligiblePeers) {
  const list = Array.isArray(eligiblePeers) ? eligiblePeers : [];
  if (list.length === 0) {
    return { hhi: 0, maxShare: 0, operatorCount: 0, status: "empty", alert: false, operatorCounts: {} };
  }

  const byOperator = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const peer = isRecord(item?.peer) ? item.peer : item;
    if (!isRecord(peer)) continue;
    const op = String(peer.operatorId ?? peer.operator ?? peer.provider ?? peerKey(peer, i)).trim() || `op-${i}`;
    byOperator.set(op, (byOperator.get(op) ?? 0) + 1);
  }

  const shares = Array.from(byOperator.values());
  if (shares.length === 0) {
    return { hhi: 0, maxShare: 0, operatorCount: 0, status: "empty", alert: false, operatorCounts: {} };
  }
  const result = computeConcentrationHHI(shares);
  const operatorCounts = Object.create(null);
  for (const [op, count] of byOperator.entries()) {
    operatorCounts[op] = count;
  }
  return {
    ...result,
    alert: result.status !== "competitive",
    operatorCounts,
  };
}

/**
 * NXH-W9-12 planning gate (opt-in, `autoOffloadEnabled: false` default).
 * Offloads parallelizable lightweight research subtasks to the shared-prefix swarm lane
 * ONLY when enabled, subtask count meets threshold, task/model fit 3B-8B swarm scope,
 * FLM-05 free OS RAM floor holds, and estimated swarm `T_total < singleChatT_total`.
 */
export function shouldAutoOffloadToSwarm({
  autoOffloadEnabled = false,
  sharedPrefixSwarmEnabled = false,
  autoOffloadThreshold = DEFAULT_AUTO_OFFLOAD_THRESHOLD,
  parallelizableSubtasks = 0,
  taskType = null,
  agentCount = null,
  modelParamsB = null,
  estimatedSingleChatTotalMs = null,
  estimatedSwarmTotalMs = null,
  freeOsRamMiB = null,
} = {}) {
  const threshold =
    Number.isSafeInteger(autoOffloadThreshold) && autoOffloadThreshold >= 2
      ? Math.min(autoOffloadThreshold, SWARM_MAX_AGENTS)
      : DEFAULT_AUTO_OFFLOAD_THRESHOLD;

  const base = {
    offload: false,
    autoOffloadEnabled: autoOffloadEnabled === true,
    sharedPrefixSwarmEnabled: sharedPrefixSwarmEnabled === true,
    threshold,
    speedupRatio: null,
    ccr1InterruptsForeground: false,
    reason: null,
  };

  if (autoOffloadEnabled !== true) {
    return { ...base, reason: "auto_offload_disabled" };
  }
  if (sharedPrefixSwarmEnabled !== true) {
    return { ...base, reason: "swarm_lane_disabled" };
  }
  if (
    typeof freeOsRamMiB === "number" &&
    (!Number.isFinite(freeOsRamMiB) || freeOsRamMiB < FLM05_MIN_FREE_OS_RAM_MIB)
  ) {
    return { ...base, reason: "flm05_free_ram_below_floor" };
  }
  if (!Number.isSafeInteger(parallelizableSubtasks) || parallelizableSubtasks < threshold) {
    return { ...base, reason: "below_parallelizable_threshold" };
  }

  const effectiveAgents =
    agentCount !== null && agentCount !== undefined ? agentCount : parallelizableSubtasks;
  if (
    !Number.isSafeInteger(effectiveAgents) ||
    effectiveAgents < SWARM_MIN_AGENTS ||
    effectiveAgents > SWARM_MAX_AGENTS
  ) {
    return { ...base, reason: "agent_count_out_of_swarm_range" };
  }

  const normTask = typeof taskType === "string" ? taskType.trim().toLowerCase() : "";
  if (!SWARM_TASK_SET.has(normTask)) {
    return { ...base, reason: "task_type_not_swarm_eligible" };
  }

  if (
    typeof modelParamsB !== "number" ||
    !Number.isFinite(modelParamsB) ||
    modelParamsB < SWARM_MIN_MODEL_PARAMS_B ||
    modelParamsB > SWARM_MAX_MODEL_PARAMS_B
  ) {
    return { ...base, reason: "model_params_out_of_swarm_range" };
  }

  if (
    typeof estimatedSingleChatTotalMs !== "number" ||
    !Number.isFinite(estimatedSingleChatTotalMs) ||
    estimatedSingleChatTotalMs <= 0 ||
    typeof estimatedSwarmTotalMs !== "number" ||
    !Number.isFinite(estimatedSwarmTotalMs) ||
    estimatedSwarmTotalMs <= 0
  ) {
    return { ...base, reason: "missing_total_latency_estimate" };
  }

  const speedupRatio = Number((estimatedSingleChatTotalMs / estimatedSwarmTotalMs).toFixed(4));
  if (estimatedSwarmTotalMs >= estimatedSingleChatTotalMs) {
    return { ...base, speedupRatio, reason: "swarm_not_faster_than_single_chat" };
  }

  return {
    ...base,
    offload: true,
    speedupRatio,
    reason: "swarm_faster_and_parallelizable",
  };
}

function isHelperDegraded(peer) {
  const caps = peerCaps(peer);
  return (
    caps?.uses_lossy_kv_helper === true ||
    caps?.helper_degraded === true ||
    peer?.helperDegraded === true
  );
}

/**
 * Unified Dual-Lane request router (NXH-W9-01, NXH-W9-10, NXH-W9-12).
 * Keeps `fast_single_chat` default ON, enforces `llama.blood >= 0.0.30` + loopback auth +
 * `.Net` seal, protects exact-quote 100K-1M RAG from non-QAT Q4_0 and helper-degraded peers,
 * sheds cleanly at M/G/1 `rho >= 0.8` with `{ status: 429, retryAfterS }`, deduplicates peers
 * via `open-sse/nexus`, and reports HHI concentration.
 */
export function routeDualLaneRequest(request = {}, peers = [], userConfig = {}) {
  const req = isRecord(request) ? request : {};
  const config = Object.freeze({
    ...DEFAULT_DUAL_LANE_CONFIG,
    ...(isRecord(userConfig) ? userConfig : {}),
    fastSingleChatEnabled:
      isRecord(userConfig) && userConfig.fastSingleChatEnabled === false ? false : true,
    sharedPrefixSwarmEnabled:
      isRecord(userConfig) && userConfig.sharedPrefixSwarmEnabled === true,
    autoOffloadEnabled:
      isRecord(userConfig) && userConfig.autoOffloadEnabled === true,
  });

  const warnings = [];
  const exactQuoteMode =
    req.requireExactQuotes === true ||
    config.requireExactQuotes === true ||
    req.workload === "exact_quote_rag" ||
    (req.workload === "100k_1m_rag" && req.exactQuotes !== false);

  // 1. Request-level M/G/1 backpressure check (rho >= 0.8 -> 429 Retry-After).
  let mg1Decision = null;
  if (req.utilizationRho !== undefined && req.utilizationRho !== null) {
    mg1Decision = evaluateMg1LoadShed({
      utilizationRho: req.utilizationRho,
      meanServiceTimeSec: req.meanServiceTimeSec,
      squaredCoeffVar: req.squaredCoeffVar,
      threshold: config.maxUtilizationRho,
    });
    if (mg1Decision.shed) {
      return {
        ok: false,
        status: 429,
        retryAfterS: mg1Decision.retryAfterS,
        lane: null,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers: [],
        dedupCounts: deduplicateDualLanePeers(peers, {
          modelsPayload: req.modelsPayload,
          combosPayload: req.combosPayload,
          blockedPeerIds: req.blockedPeerIds,
        }),
        hhi: evaluateDualLaneHhi([]),
        mg1: mg1Decision,
        autoOffload: null,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: mg1Decision.reason,
      };
    }
  }

  // 2. Deduplicate peers & optional catalog rows via `open-sse/nexus`.
  const dedup = deduplicateDualLanePeers(peers, {
    modelsPayload: req.modelsPayload,
    combosPayload: req.combosPayload,
    blockedPeerIds: req.blockedPeerIds,
  });

  // 3. Determine lane (fast_single_chat default ON vs shared_prefix_multi_agent_swarm opt-in).
  const requestedLane =
    typeof req.requestedLane === "string" ? req.requestedLane.trim().toLowerCase() : "auto";
  const autoOffload = shouldAutoOffloadToSwarm({
    autoOffloadEnabled: config.autoOffloadEnabled,
    sharedPrefixSwarmEnabled: config.sharedPrefixSwarmEnabled,
    autoOffloadThreshold: config.autoOffloadThreshold,
    parallelizableSubtasks: req.parallelizableSubtasks ?? 0,
    taskType: req.taskType ?? null,
    agentCount: req.agentCount ?? null,
    modelParamsB: req.modelParamsB ?? null,
    estimatedSingleChatTotalMs: req.estimatedSingleChatTotalMs ?? null,
    estimatedSwarmTotalMs: req.estimatedSwarmTotalMs ?? null,
    freeOsRamMiB: req.freeOsRamMiB ?? null,
  });

  let lane = DUAL_LANE_FAST_SINGLE_CHAT;
  if (requestedLane === DUAL_LANE_SHARED_PREFIX_SWARM) {
    if (!config.sharedPrefixSwarmEnabled) {
      return {
        ok: false,
        status: 403,
        retryAfterS: 0,
        lane: null,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers: [],
        dedupCounts: dedup,
        hhi: evaluateDualLaneHhi([]),
        mg1: mg1Decision,
        autoOffload,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: "swarm_lane_disabled",
      };
    }
    const agentCount = req.agentCount;
    const normTask = typeof req.taskType === "string" ? req.taskType.trim().toLowerCase() : "";
    const paramsB = req.modelParamsB;
    if (
      !Number.isSafeInteger(agentCount) ||
      agentCount < SWARM_MIN_AGENTS ||
      agentCount > SWARM_MAX_AGENTS
    ) {
      return {
        ok: false,
        status: 400,
        retryAfterS: 0,
        lane: null,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers: [],
        dedupCounts: dedup,
        hhi: evaluateDualLaneHhi([]),
        mg1: mg1Decision,
        autoOffload,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: "agent_count_out_of_swarm_range",
      };
    }
    if (!SWARM_TASK_SET.has(normTask)) {
      return {
        ok: false,
        status: 400,
        retryAfterS: 0,
        lane: null,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers: [],
        dedupCounts: dedup,
        hhi: evaluateDualLaneHhi([]),
        mg1: mg1Decision,
        autoOffload,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: "task_type_not_swarm_eligible",
      };
    }
    if (
      typeof paramsB !== "number" ||
      !Number.isFinite(paramsB) ||
      paramsB < SWARM_MIN_MODEL_PARAMS_B ||
      paramsB > SWARM_MAX_MODEL_PARAMS_B
    ) {
      return {
        ok: false,
        status: 400,
        retryAfterS: 0,
        lane: null,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers: [],
        dedupCounts: dedup,
        hhi: evaluateDualLaneHhi([]),
        mg1: mg1Decision,
        autoOffload,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: "model_params_out_of_swarm_range",
      };
    }
    lane = DUAL_LANE_SHARED_PREFIX_SWARM;
  } else if (requestedLane === DUAL_LANE_FAST_SINGLE_CHAT) {
    lane = DUAL_LANE_FAST_SINGLE_CHAT;
  } else if (autoOffload.offload) {
    lane = DUAL_LANE_SHARED_PREFIX_SWARM;
  } else if (!config.fastSingleChatEnabled) {
    return {
      ok: false,
      status: 503,
      retryAfterS: 0,
      lane: null,
      selectedPeer: null,
      eligiblePeers: [],
      rejectedPeers: [],
      dedupCounts: dedup,
      hhi: evaluateDualLaneHhi([]),
      mg1: mg1Decision,
      autoOffload,
      ccr1: Object.freeze({ interruptsForeground: false }),
      config,
      warnings,
      reason: "fast_single_chat_disabled",
    };
  }

  // 4. Filter peers via `hardwareKvAdvisor.mjs` (exact-quote Q4_0 / lossy helper / loop-k).
  const advisorWorkload =
    lane === DUAL_LANE_SHARED_PREFIX_SWARM
      ? "multi_agent"
      : exactQuoteMode
        ? "exact_quote_rag"
        : typeof req.workload === "string"
          ? req.workload
          : "chat";
  const advisorResult = filterPeersForWorkload(dedup.uniquePeers, {
    workload: advisorWorkload,
    requestedLoopK: req.requestedLoopK ?? null,
    requireExactQuotes: exactQuoteMode,
  });
  warnings.push(...advisorResult.warnings);

  const rejectedPeers = advisorResult.rejected.map((r) => ({ id: r.id, reasons: [...r.reasons] }));
  const eligiblePeers = [];
  let saturatedCount = 0;

  for (const entry of advisorResult.eligible) {
    const peer = entry.peer;
    const extraReasons = [];

    // Extra helper-degraded check for exact-quote 100K-1M RAG.
    if (exactQuoteMode && isHelperDegraded(peer)) {
      extraReasons.push("helper_degraded_rejected_for_exact_quotes");
    }

    // Companion llama.blood gate (version >= 0.0.30, loopback auth, .Net seal).
    const bloodCheck = evaluateLlamaBloodPeerEligibility(peer);
    if (!bloodCheck.eligible) {
      extraReasons.push(...bloodCheck.reasons);
    }

    // Shared-prefix swarm lane requires `shared_prefix_gqa === true`.
    const caps = peerCaps(peer);
    if (lane === DUAL_LANE_SHARED_PREFIX_SWARM && caps?.shared_prefix_gqa !== true) {
      extraReasons.push("shared_prefix_gqa_required_for_swarm");
    }

    // M/G/1 per-peer saturation check (rho >= 0.8).
    if (
      typeof peer.utilization === "number" &&
      Number.isFinite(peer.utilization) &&
      peer.utilization >= config.maxUtilizationRho
    ) {
      saturatedCount += 1;
      extraReasons.push("peer_mg1_rho_saturated");
    }

    if (extraReasons.length > 0) {
      rejectedPeers.push({ id: entry.id, reasons: extraReasons });
      continue;
    }

    eligiblePeers.push(entry);
  }

  const hhi = evaluateDualLaneHhi(eligiblePeers);
  if (hhi.alert) {
    warnings.push(`Operator concentration HHI=${hhi.hhi.toFixed(4)} (${hhi.status}); diversify peer pool.`);
  }

  if (eligiblePeers.length === 0) {
    if (saturatedCount > 0) {
      const shed = evaluateMg1LoadShed({
        utilizationRho: config.maxUtilizationRho,
        meanServiceTimeSec: req.meanServiceTimeSec,
        squaredCoeffVar: req.squaredCoeffVar,
        threshold: config.maxUtilizationRho,
      });
      return {
        ok: false,
        status: 429,
        retryAfterS: shed.retryAfterS,
        lane,
        selectedPeer: null,
        eligiblePeers: [],
        rejectedPeers,
        dedupCounts: dedup,
        hhi,
        mg1: shed,
        autoOffload,
        ccr1: Object.freeze({ interruptsForeground: false }),
        config,
        warnings,
        reason: "all_eligible_peers_saturated_mg1",
      };
    }
    return {
      ok: false,
      status: 503,
      retryAfterS: 0,
      lane,
      selectedPeer: null,
      eligiblePeers: [],
      rejectedPeers,
      dedupCounts: dedup,
      hhi,
      mg1: mg1Decision,
      autoOffload,
      ccr1: Object.freeze({ interruptsForeground: false }),
      config,
      warnings,
      reason: "no_eligible_peers",
    };
  }

  return {
    ok: true,
    status: 200,
    retryAfterS: 0,
    lane,
    selectedPeer: eligiblePeers[0],
    eligiblePeers,
    rejectedPeers,
    dedupCounts: dedup,
    hhi,
    mg1: mg1Decision,
    autoOffload,
    ccr1: Object.freeze({ interruptsForeground: false }),
    config,
    warnings,
    reason: lane === DUAL_LANE_SHARED_PREFIX_SWARM && autoOffload.offload
      ? "auto_offloaded_to_swarm"
      : "routed",
  };
}
