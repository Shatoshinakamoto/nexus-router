// =============================================================================
// File: src/lib/nexus/hardwareKvAdvisor.mjs
// Purpose: NXH-W9-02 / NXH-W9-10 pure Hardware / Model / KV Advisor Matrix and
//          P2P peer workload capability filter.
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget remains strictly below 255,000 B.
// Standards: CCR-1/CCR-2/CCR-3/CCR-5, FLM-05 (>= 1024 MiB free OS RAM floor),
//            4-Bucket KV reporting (`weightsBytes`, `ssmBytes`, `hotKvBytes`,
//            `coldSsdBytes`), M/G/1 rho < 0.8, Dory 2.0 homogeneous k-pools.
// Quarantine: ZERO code, helpers, imports, or references from quarantined
//             lossy KV-helper implementations.
// Bounds:  Zero external deps, zero network/shell/FS calls, bounded numeric inputs.
// =============================================================================

export const FLM05_MIN_FREE_OS_RAM_MIB = 1024;
export const MAX_CONTEXT_TOKENS = 2_000_000;
export const MAX_MEMORY_GIB = 4096;
export const MAX_PEERS_TO_FILTER = 2048;

const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const AGNES_LOOKUP_RAM_BYTES = Math.round(11.3 * GIB);

export const SUPPORTED_WORKLOADS = Object.freeze([
  "chat",
  "multi_agent",
  "100k_1m_rag",
  "coding",
  "factual_qa",
  "exact_quote_rag",
]);

export const HOST_TIERS = Object.freeze(["8gb", "16gb", "24gb", "48gb_plus"]);

const WORKLOAD_SET = new Set(SUPPORTED_WORKLOADS);
const HIGH_PRECISION_KV_QUANTS = new Set(["fp16", "bf16", "f16", "fp32", "f32"]);
const VERIFIED_Q8_QUANTS = new Set(["q8_0", "q8", "fp8", "int8"]);

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function clampFinite(value, min, max, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function classifyHostTier(vramGiB, systemRamGiB) {
  const effectiveGiB = vramGiB > 0 ? vramGiB : systemRamGiB;
  if (effectiveGiB < 12) return "8gb";
  if (effectiveGiB < 20) return "16gb";
  if (effectiveGiB < 40) return "24gb";
  return "48gb_plus";
}

function pushWarning(list, seen, code, severity, message) {
  if (seen.has(code)) return;
  seen.add(code);
  list.push(Object.freeze({ code, severity, message }));
}

function estimateHotKvBytes({ contextTokens, bytesPerToken, kvQuant }) {
  const scale =
    kvQuant === "q8_0" ? 0.55 : kvQuant === "lastkv_bf16" ? 0.1 : kvQuant === "stridekv_s2" ? 0.5 : 1.0;
  return Math.max(0, Math.round(contextTokens * bytesPerToken * scale));
}

function isNonQatQ4Quant(quantRaw, caps) {
  if (typeof quantRaw !== "string") return false;
  const q = quantRaw.trim().toLowerCase();
  if (!q) return false;
  const explicitlyNonQat = q.includes("non-qat") || q.includes("non_qat") || q.includes("nonqat");
  const explicitlyQat =
    !explicitlyNonQat && (caps?.kv_quant_qat === true || /\bqat\b/.test(q.replace(/[_-]/g, " ")));
  if (explicitlyNonQat && (q.includes("q4") || q.includes("int4") || q.includes("fp4"))) {
    return true;
  }
  if (q === "q4_0" || q.startsWith("q4_0") || q === "q4" || q === "int4" || q === "fp4") {
    return !explicitlyQat;
  }
  return false;
}

const WARNING_TEXT = Object.freeze({
  NON_QAT_Q4_0_NEEDLE_DROP:
    "Non-QAT Q4_0 KV cache dropped to 0/10 needles in testing; do not enable for RAG, factual QA, or exact-quote workloads.",
  GEMMA4_Q8_0_DRIFT:
    "Gemma 4 Q8_0 KV cache shows ~3x drift; verify architecture-specific drift before using Q8_0 KV.",
  LASTKV_PREFILL_SLOWDOWN:
    "Opt-in LastKV selective layer-drop adds 1.81x-2.5x TTFT/prefill slowdown (3.14s -> 5.69s at 128K B=1 ref); enable only when context exceeds VRAM.",
  AGNES_CWE94_GGUF_ONLY:
    "Agnes 3.1 Flash must run as GGUF only; reject custom Python plugins (CWE-94).",
  AGNES_FACTUAL_HALLUCINATION:
    "Agnes 3.1 Flash exhibits higher factual hallucination (39/44/17) than Qwen 4 (18/16/65); prefer Qwen 4 for factual QA and exact-quote RAG.",
  LOSSY_KV_HELPER_QUOTE_DROP:
    "Lossy KV-helper compression drops verbatim quote recall 95%->45% and adds 0.4-0.8 GB overhead; disabled for exact-quote RAG and 8 GB hosts.",
  DORY_LOOP_K_MIXING:
    "Never mix Dory 2.0 loop-count k=1 and k=4 pools in one batch (throughput drops 173->67 tok/s).",
  SINGLE_CHAT_ENGINE_NOTE:
    "For solo chat or Qwen3-32B, prefer the standard llama.cpp server path over specialized multi-agent shared-prefix batching.",
  STRIDEKV_REALISTIC_GAIN:
    "Batched long-context StrideKV s=2 delivers realistic +34%-66% gains vs ShadowKV (never assume headline 26x).",
});

/**
 * Recommends a hardware/model/KV strategy across the 4 host tiers (`8gb`, `16gb`, `24gb`,
 * `48gb_plus`) and 6 workloads (`chat`, `multi_agent`, `100k_1m_rag`, `coding`, `factual_qa`,
 * `exact_quote_rag`), enforcing `FLM-05` (`freeOsRamMiB >= 1024`) and reporting all 4 KV
 * buckets honestly (`weightsBytes`, `ssmBytes`, `hotKvBytes`, `coldSsdBytes`).
 */
export function recommendHardwareKvStrategy({
  vramGiB,
  systemRamGiB,
  freeOsRamMiB,
  workload = "chat",
  contextTokens = 16_384,
} = {}) {
  const safeVramGiB = clampFinite(vramGiB, 0, MAX_MEMORY_GIB, 0);
  const safeSysRamGiB = clampFinite(systemRamGiB, 0, MAX_MEMORY_GIB, 8);
  const safeContextTokens = Math.round(clampFinite(contextTokens, 1, MAX_CONTEXT_TOKENS, 16_384));
  const rawWorkload = typeof workload === "string" ? workload.trim().toLowerCase() : "";
  const validWorkload = WORKLOAD_SET.has(rawWorkload);
  const effectiveWorkload = validWorkload ? rawWorkload : "chat";

  const warnings = [];
  const seenWarnings = new Set();

  if (!validWorkload) {
    pushWarning(
      warnings,
      seenWarnings,
      "UNKNOWN_WORKLOAD_FALLBACK",
      "warn",
      `Unknown workload "${rawWorkload.slice(0, 48)}"; falling back to safe "chat" profile.`
    );
  }

  const hostTier = classifyHostTier(safeVramGiB, safeSysRamGiB);
  const hasFreeRamReading = typeof freeOsRamMiB === "number" && Number.isFinite(freeOsRamMiB);
  const safeFreeOsRamMiB = hasFreeRamReading ? Math.max(0, Math.round(freeOsRamMiB)) : null;
  const flm05Passed = hasFreeRamReading && safeFreeOsRamMiB >= FLM05_MIN_FREE_OS_RAM_MIB;
  const offloadHeadroomBytes = flm05Passed
    ? Math.max(0, (safeFreeOsRamMiB - FLM05_MIN_FREE_OS_RAM_MIB) * MIB)
    : 0;

  let recommendedModelClass = "";
  let runtimeStrategy = "";
  let kvQuant = "fp16";
  let offloadFlags = [];
  let offloadMode = "none";
  let weightsBytes = 0;
  let ssmBytes = 0;
  let bytesPerTokenHotKv = 20 * 1024;
  let coldSsdBytes = 0;
  let lastKvOptInSuggested = false;
  let sharedPrefixGqa = false;
  let homogeneousLoopKRequired = false;

  const exactQuoteMode = effectiveWorkload === "exact_quote_rag";

  if (hostTier === "8gb") {
    recommendedModelClass = "<=4B Q4_K_M or small Dory 2.0-class looped model";
    runtimeStrategy = "load_run_unload_ccr5";
    kvQuant = safeContextTokens > 32_768 ? "q8_0" : "fp16";
    weightsBytes = Math.round(2.6 * GIB);
    ssmBytes = 0;
    bytesPerTokenHotKv = 18 * 1024;
    homogeneousLoopKRequired = effectiveWorkload === "multi_agent";
    pushWarning(warnings, seenWarnings, "LOSSY_KV_HELPER_QUOTE_DROP", "warn", WARNING_TEXT.LOSSY_KV_HELPER_QUOTE_DROP);
    pushWarning(warnings, seenWarnings, "DORY_LOOP_K_MIXING", "warn", WARNING_TEXT.DORY_LOOP_K_MIXING);
    if (safeContextTokens > 32_768) {
      pushWarning(
        warnings,
        seenWarnings,
        "TIER_8GB_CTX_CAP",
        "warn",
        "8 GB tier recommends <= 16K-32K context; spill colder context to NVMe/SSD instead of adding lossy KV-helper overhead."
      );
      coldSsdBytes = Math.round((safeContextTokens - 32_768) * 18 * 1024);
    }
  } else if (hostTier === "16gb") {
    if (effectiveWorkload === "coding") {
      recommendedModelClass = "Agnes 3.1 Flash GGUF (42B-A4B)";
      runtimeStrategy = "gguf_moe_cpu_offload";
      kvQuant = "q8_0";
      weightsBytes = Math.round(23.5 * GIB);
      ssmBytes = Math.round(128 * MIB);
      bytesPerTokenHotKv = 16 * 1024;
      offloadFlags = ["--n-cpu-moe", "30", "--override-tensor", "per_layer_token_embd.weight=CPU"];
      offloadMode = "cpu_moe_and_lookup";
      pushWarning(warnings, seenWarnings, "AGNES_CWE94_GGUF_ONLY", "critical", WARNING_TEXT.AGNES_CWE94_GGUF_ONLY);
      pushWarning(warnings, seenWarnings, "AGNES_FACTUAL_HALLUCINATION", "warn", WARNING_TEXT.AGNES_FACTUAL_HALLUCINATION);
    } else {
      recommendedModelClass = "Qwen 4 35B-A3B class";
      runtimeStrategy = exactQuoteMode ? "high_precision_kv_rag" : "gqa_sparse_kv_local";
      kvQuant = exactQuoteMode || effectiveWorkload === "factual_qa" ? "fp16" : "q8_0";
      weightsBytes = Math.round(19.5 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 20 * 1024;
      offloadFlags = ["--n-cpu-moe", "18"];
      offloadMode = "cpu_moe";
    }
  } else if (hostTier === "24gb") {
    if (effectiveWorkload === "coding") {
      recommendedModelClass = "Agnes 3.1 Flash GGUF (42B-A4B)";
      runtimeStrategy = "gguf_moe_cpu_offload";
      kvQuant = "fp16";
      weightsBytes = Math.round(23.5 * GIB);
      ssmBytes = Math.round(128 * MIB);
      bytesPerTokenHotKv = 16 * 1024;
      offloadFlags = ["--n-cpu-moe", "10", "--override-tensor", "per_layer_token_embd.weight=CPU"];
      offloadMode = "cpu_moe_and_lookup";
      pushWarning(warnings, seenWarnings, "AGNES_CWE94_GGUF_ONLY", "critical", WARNING_TEXT.AGNES_CWE94_GGUF_ONLY);
      pushWarning(warnings, seenWarnings, "AGNES_FACTUAL_HALLUCINATION", "warn", WARNING_TEXT.AGNES_FACTUAL_HALLUCINATION);
    } else if (effectiveWorkload === "100k_1m_rag") {
      recommendedModelClass = "Glimmer 1.5 (1.4 GB KV @ 100K) or Qwen 4 35B-A3B";
      runtimeStrategy = "long_context_gqa_local";
      kvQuant = safeContextTokens > 128_000 ? "q8_0" : "fp16";
      weightsBytes = Math.round(18.0 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 14 * 1024;
      lastKvOptInSuggested = safeContextTokens > 128_000;
    } else {
      recommendedModelClass = "Qwen 4 35B-A3B class";
      runtimeStrategy =
        effectiveWorkload === "multi_agent"
          ? "shared_prefix_gqa_batched"
          : exactQuoteMode
            ? "high_precision_kv_rag"
            : "standard_local_gpu";
      kvQuant = exactQuoteMode || effectiveWorkload === "factual_qa" ? "fp16" : "q8_0";
      weightsBytes = Math.round(19.5 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 20 * 1024;
      sharedPrefixGqa = effectiveWorkload === "multi_agent";
      homogeneousLoopKRequired = effectiveWorkload === "multi_agent";
    }
  } else {
    // 48gb_plus
    if (effectiveWorkload === "multi_agent") {
      recommendedModelClass = "Shared-prefix GQA server + homogeneous Dory 2.0 k-pools";
      runtimeStrategy = "shared_prefix_gqa_and_stridekv_s2";
      kvQuant = "fp16";
      weightsBytes = Math.round(28.0 * GIB);
      ssmBytes = Math.round(512 * MIB);
      bytesPerTokenHotKv = 20 * 1024;
      sharedPrefixGqa = true;
      homogeneousLoopKRequired = true;
      pushWarning(warnings, seenWarnings, "DORY_LOOP_K_MIXING", "warn", WARNING_TEXT.DORY_LOOP_K_MIXING);
      pushWarning(warnings, seenWarnings, "STRIDEKV_REALISTIC_GAIN", "info", WARNING_TEXT.STRIDEKV_REALISTIC_GAIN);
    } else if (effectiveWorkload === "coding") {
      recommendedModelClass = "Agnes 3.1 Flash GGUF (42B-A4B) or Qwen 4 35B-A3B";
      runtimeStrategy = "full_vram_gguf";
      kvQuant = "fp16";
      weightsBytes = Math.round(23.5 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 16 * 1024;
      pushWarning(warnings, seenWarnings, "AGNES_CWE94_GGUF_ONLY", "critical", WARNING_TEXT.AGNES_CWE94_GGUF_ONLY);
      pushWarning(warnings, seenWarnings, "AGNES_FACTUAL_HALLUCINATION", "warn", WARNING_TEXT.AGNES_FACTUAL_HALLUCINATION);
    } else if (effectiveWorkload === "100k_1m_rag") {
      recommendedModelClass = "Qwen 4 35B-A3B or Glimmer 1.5";
      runtimeStrategy = "server_long_context_gqa";
      kvQuant = "fp16";
      weightsBytes = Math.round(19.5 * GIB);
      ssmBytes = Math.round(512 * MIB);
      bytesPerTokenHotKv = 14 * 1024;
      lastKvOptInSuggested = safeContextTokens >= 500_000;
      pushWarning(warnings, seenWarnings, "STRIDEKV_REALISTIC_GAIN", "info", WARNING_TEXT.STRIDEKV_REALISTIC_GAIN);
    } else if (effectiveWorkload === "chat") {
      recommendedModelClass = "Standard llama.cpp server model (Qwen3-32B / Qwen 4 35B-A3B)";
      runtimeStrategy = "llama_cpp_standard_single_chat";
      kvQuant = "fp16";
      weightsBytes = Math.round(20.0 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 20 * 1024;
      pushWarning(warnings, seenWarnings, "SINGLE_CHAT_ENGINE_NOTE", "info", WARNING_TEXT.SINGLE_CHAT_ENGINE_NOTE);
    } else {
      recommendedModelClass = "Qwen 4 35B-A3B class (calibrated abstention)";
      runtimeStrategy = exactQuoteMode ? "high_precision_kv_rag" : "factual_calibrated_gpu";
      kvQuant = "fp16";
      weightsBytes = Math.round(19.5 * GIB);
      ssmBytes = Math.round(256 * MIB);
      bytesPerTokenHotKv = 20 * 1024;
    }
  }

  // Enforce FLM-05 (1 GiB free OS RAM floor) before allowing CPU RAM offload flags.
  let reducedOffload = false;
  if (!flm05Passed) {
    if (offloadFlags.length > 0) {
      reducedOffload = true;
      offloadFlags = [];
      offloadMode = "disabled_flm05";
    }
    pushWarning(
      warnings,
      seenWarnings,
      "FLM05_LOW_OS_RAM",
      "critical",
      hasFreeRamReading
        ? `FLM-05 violation: freeOsRamMiB=${safeFreeOsRamMiB} MiB is below the 1024 MiB floor; CPU offload disabled to protect foreground responsiveness (CCR-1/CCR-5).`
        : "FLM-05 fail-closed: freeOsRamMiB not provided; CPU offload disabled until >= 1024 MiB free OS RAM is confirmed."
    );
  } else if (
    offloadFlags.includes("per_layer_token_embd.weight=CPU") &&
    offloadHeadroomBytes < AGNES_LOOKUP_RAM_BYTES
  ) {
    reducedOffload = true;
    offloadFlags = offloadFlags.filter(
      (f) => f !== "--override-tensor" && f !== "per_layer_token_embd.weight=CPU"
    );
    offloadMode = offloadFlags.length > 0 ? "reduced_cpu_moe_flm05" : "disabled_flm05";
    pushWarning(
      warnings,
      seenWarnings,
      "FLM05_OFFLOAD_REDUCED",
      "warn",
      `FLM-05 reduced offload: headroom above 1024 MiB floor (${Math.round(offloadHeadroomBytes / MIB)} MiB) is below ~11.3 GiB required for per_layer_token_embd.weight=CPU.`
    );
  }

  // Compute honest 4-bucket KV accounting (weights, SSM/linear state, active hot KV, cold SSD).
  const activeTokens =
    hostTier === "8gb" ? Math.min(safeContextTokens, 32_768) : safeContextTokens;
  const hotKvBytes = estimateHotKvBytes({
    contextTokens: activeTokens,
    bytesPerToken: bytesPerTokenHotKv,
    kvQuant,
  });

  if (safeContextTokens >= 100_000 && !exactQuoteMode && coldSsdBytes === 0) {
    const vramBudgetBytes = (safeVramGiB > 0 ? safeVramGiB : safeSysRamGiB) * GIB;
    const residentEstimate = weightsBytes + ssmBytes + hotKvBytes;
    if (residentEstimate > vramBudgetBytes && lastKvOptInSuggested) {
      coldSsdBytes = Math.max(0, Math.round(hotKvBytes * 0.5));
    }
  }

  // Attach core empirical accuracy & drift warnings honestly.
  pushWarning(warnings, seenWarnings, "NON_QAT_Q4_0_NEEDLE_DROP", "warn", WARNING_TEXT.NON_QAT_Q4_0_NEEDLE_DROP);
  if (kvQuant === "q8_0" || hostTier === "16gb" || hostTier === "24gb") {
    pushWarning(warnings, seenWarnings, "GEMMA4_Q8_0_DRIFT", "warn", WARNING_TEXT.GEMMA4_Q8_0_DRIFT);
  }
  if (exactQuoteMode || effectiveWorkload === "100k_1m_rag" || effectiveWorkload === "factual_qa") {
    pushWarning(warnings, seenWarnings, "LOSSY_KV_HELPER_QUOTE_DROP", "critical", WARNING_TEXT.LOSSY_KV_HELPER_QUOTE_DROP);
  }
  if (effectiveWorkload === "100k_1m_rag" || safeContextTokens >= 100_000) {
    pushWarning(warnings, seenWarnings, "LASTKV_PREFILL_SLOWDOWN", "warn", WARNING_TEXT.LASTKV_PREFILL_SLOWDOWN);
  }
  if (effectiveWorkload === "factual_qa" || exactQuoteMode) {
    pushWarning(warnings, seenWarnings, "AGNES_FACTUAL_HALLUCINATION", "warn", WARNING_TEXT.AGNES_FACTUAL_HALLUCINATION);
    pushWarning(warnings, seenWarnings, "AGNES_CWE94_GGUF_ONLY", "info", WARNING_TEXT.AGNES_CWE94_GGUF_ONLY);
  }
  if (effectiveWorkload === "multi_agent") {
    pushWarning(warnings, seenWarnings, "DORY_LOOP_K_MIXING", "warn", WARNING_TEXT.DORY_LOOP_K_MIXING);
  }

  const kvBuckets = Object.freeze({
    weightsBytes,
    ssmBytes,
    hotKvBytes,
    coldSsdBytes,
  });

  return Object.freeze({
    hostTier,
    workload: effectiveWorkload,
    contextTokens: safeContextTokens,
    status: flm05Passed ? (reducedOffload ? "constrained" : "ok") : "flm05_blocked",
    flm05: Object.freeze({
      minFreeOsRamMiB: FLM05_MIN_FREE_OS_RAM_MIB,
      freeOsRamMiB: safeFreeOsRamMiB,
      passed: flm05Passed,
      offloadHeadroomBytes,
      reducedOffload,
    }),
    recommendedModelClass,
    runtimeStrategy,
    kvQuant,
    allowNonQatQ4_0Kv: false,
    allowLossyKvHelper: false,
    lastKvOptIn: false,
    lastKvOptInSuggested,
    sharedPrefixGqa,
    homogeneousLoopKRequired,
    offloadMode,
    offloadFlags: Object.freeze([...offloadFlags]),
    kvBuckets,
    warnings: Object.freeze(warnings),
  });
}

/**
 * Filters and scores P2P peers advertising opt-in capability metadata
 * (`shared_prefix_gqa`, `lastkv_opt_in`, `loop_k_pools`, `max_safe_kv_quant`,
 * `uses_lossy_kv_helper`) for `NXH-W9-10`.
 *
 * Hard rejections:
 * - Non-QAT `Q4_0` KV or `uses_lossy_kv_helper === true` when `workload === "exact_quote_rag"`
 *   or `requireExactQuotes === true`.
 * - Missing/mismatched `loop_k_pools` (or mismatched `active_loop_k`) whenever `requestedLoopK`
 *   is specified, preventing Dory 2.0 `k=1` / `k=4` batch mixing (`173->67 tok/s`).
 */
export function filterPeersForWorkload(
  peers,
  { workload = "chat", requestedLoopK = null, requireExactQuotes = false } = {}
) {
  const rawWorkload = typeof workload === "string" ? workload.trim().toLowerCase() : "";
  const effectiveWorkload = WORKLOAD_SET.has(rawWorkload) ? rawWorkload : "chat";
  const exactQuoteMode = effectiveWorkload === "exact_quote_rag" || requireExactQuotes === true;
  const hasLoopKRequest = requestedLoopK !== undefined && requestedLoopK !== null;
  const validLoopK =
    !hasLoopKRequest ||
    (Number.isSafeInteger(requestedLoopK) && requestedLoopK >= 1 && requestedLoopK <= 64);

  const warnings = [];
  if (exactQuoteMode) {
    warnings.push(WARNING_TEXT.LOSSY_KV_HELPER_QUOTE_DROP);
    warnings.push(WARNING_TEXT.NON_QAT_Q4_0_NEEDLE_DROP);
  }
  if (hasLoopKRequest) {
    warnings.push(WARNING_TEXT.DORY_LOOP_K_MIXING);
  }

  const eligible = [];
  const rejected = [];
  const list = Array.isArray(peers) ? peers.slice(0, MAX_PEERS_TO_FILTER) : [];

  for (let i = 0; i < list.length; i += 1) {
    const peer = list[i];
    if (!isRecord(peer)) {
      rejected.push({ peer, id: `invalid-${i}`, reasons: ["invalid_peer"] });
      continue;
    }
    const id =
      typeof peer.id === "string" && peer.id.trim()
        ? peer.id.trim().slice(0, 128)
        : `peer-${i}`;
    const caps = isRecord(peer.capabilities) ? peer.capabilities : peer;
    const rejectReasons = [];
    const peerWarnings = [];
    const scoreReasons = [];
    let score = 0;
    let unverifiedKvQuant = false;
    let saturated = false;

    if (!validLoopK) {
      rejectReasons.push("invalid_requested_loop_k");
    }

    const quantRaw =
      typeof caps.max_safe_kv_quant === "string" ? caps.max_safe_kv_quant.trim().toLowerCase() : "";
    const nonQatQ4 = isNonQatQ4Quant(quantRaw, caps);
    const usesLossyHelper = caps.uses_lossy_kv_helper === true;

    if (exactQuoteMode) {
      if (nonQatQ4) rejectReasons.push("non_qat_q4_0_rejected_for_exact_quotes");
      if (usesLossyHelper) rejectReasons.push("lossy_kv_helper_rejected_for_exact_quotes");
    }

    if (hasLoopKRequest && validLoopK) {
      const pools = Array.isArray(caps.loop_k_pools)
        ? caps.loop_k_pools.filter((k) => Number.isSafeInteger(k) && k >= 1 && k <= 64)
        : [];
      if (!pools.includes(requestedLoopK)) {
        rejectReasons.push("loop_k_pool_mismatch");
      } else {
        score += 20;
        scoreReasons.push(`matches_loop_k_${requestedLoopK}`);
        if (pools.length === 1) {
          score += 5;
          scoreReasons.push("dedicated_homogeneous_loop_k_pool");
        }
      }
      if (
        caps.active_loop_k !== undefined &&
        caps.active_loop_k !== null &&
        caps.active_loop_k !== requestedLoopK
      ) {
        rejectReasons.push("active_loop_k_mismatch");
      }
    }

    if (rejectReasons.length > 0) {
      rejected.push({ peer, id, reasons: rejectReasons });
      continue;
    }

    // Scoring for eligible peers.
    if (caps.shared_prefix_gqa === true) {
      const bonus = effectiveWorkload === "multi_agent" ? 30 : effectiveWorkload === "100k_1m_rag" || effectiveWorkload === "coding" ? 10 : 5;
      score += bonus;
      scoreReasons.push("shared_prefix_gqa");
    }

    if (caps.lastkv_opt_in === true) {
      if (exactQuoteMode) {
        score -= 10;
        peerWarnings.push(WARNING_TEXT.LASTKV_PREFILL_SLOWDOWN);
      } else if (effectiveWorkload === "100k_1m_rag") {
        score += 15;
        scoreReasons.push("lastkv_opt_in");
        peerWarnings.push(WARNING_TEXT.LASTKV_PREFILL_SLOWDOWN);
      }
    }

    if (!quantRaw) {
      if (exactQuoteMode) {
        score -= 15;
        unverifiedKvQuant = true;
        peerWarnings.push("Peer did not advertise max_safe_kv_quant; prefer fp16/bf16 peers for exact quotes.");
      }
    } else if (HIGH_PRECISION_KV_QUANTS.has(quantRaw)) {
      score += exactQuoteMode || effectiveWorkload === "factual_qa" ? 25 : 10;
      scoreReasons.push(`high_precision_kv_${quantRaw}`);
    } else if (VERIFIED_Q8_QUANTS.has(quantRaw)) {
      score += exactQuoteMode || effectiveWorkload === "factual_qa" ? 15 : 10;
      scoreReasons.push(`q8_kv_${quantRaw}`);
      peerWarnings.push(WARNING_TEXT.GEMMA4_Q8_0_DRIFT);
    } else if (nonQatQ4) {
      score -= 25;
      peerWarnings.push(WARNING_TEXT.NON_QAT_Q4_0_NEEDLE_DROP);
    }

    if (usesLossyHelper) {
      score -= 30;
      peerWarnings.push(WARNING_TEXT.LOSSY_KV_HELPER_QUOTE_DROP);
    }

    if (typeof peer.utilization === "number" && Number.isFinite(peer.utilization) && peer.utilization >= 0.8) {
      score -= 40;
      saturated = true;
      peerWarnings.push("Peer M/G/1 utilization rho >= 0.8; prefer lower-utilization peer.");
    }

    eligible.push({
      id,
      peer,
      score,
      reasons: scoreReasons,
      warnings: peerWarnings,
      unverifiedKvQuant,
      saturated,
    });
  }

  eligible.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id.localeCompare(b.id)));

  return {
    workload: effectiveWorkload,
    requestedLoopK: hasLoopKRequest ? requestedLoopK : null,
    requireExactQuotes: exactQuoteMode,
    eligible,
    rejected,
    warnings,
  };
}
