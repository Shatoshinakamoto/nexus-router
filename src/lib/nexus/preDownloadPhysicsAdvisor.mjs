// =============================================================================
// File: src/lib/nexus/preDownloadPhysicsAdvisor.mjs
// Purpose:
//   - NXH-W12-03: Kai's 4-question pre-download physics & AirLLM-trap calculator
//     (`T_tok >= active_stream_bytes / min(B_SSD, B_RAM, B_PCIe)`, `2x` split disk
//     footprint warning flagging Llama-3.1-405B `55-232 s/tok` & `1.62 TB`,
//     RAM-fit bypass recommendation skipping unnecessary GPU layer streaming,
//     sparse-MoE engine check referencing Deltafin MIT `85x` vs AirLLM, and
//     FlexGen offline batch `6.5x` vs interactive chat distinction).
//   - NXH-W11-02: Opt-in (`default_enabled: false`) front-door research
//     auto-offload planner (`FastSingleChat` vs `SharedPrefixMultiAgentSwarm`
//     crossover `N*` check with `interrupts_foreground: false`).
//   Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26 headless
//   core budget stays strictly below 255,000 B.
// References:
//   - Dossier 42 (`BhhEhfJ4ao0`, AirLLM `Apache-2.0`, Deltafin `MIT`, Colibri
//     `Apache-2.0`), Black-Hole v7.1, CCR-1/CCR-2/CCR-3/CCR-5, FLM-05.
// Bounds:  CWE-20, CWE-400. Strict input validation; throws typed
//          `PhysicsValidationError` (HTTP 400) on invalid/non-positive/NaN inputs.
//          Zero external dependencies; zero network/shell/FS calls.
// =============================================================================

import {
  SWARM_SUPPORTED_TASKS,
  shouldAutoOffloadToSwarm,
} from "./dualLaneSwarmRouter.mjs";
import { FLM05_MIN_FREE_OS_RAM_MIB } from "./hardwareKvAdvisor.mjs";

export const PHYSICS_ADVISOR_SCHEMA = "nexus.physics_advisor.v1";
export const LANE_FAST_SINGLE_CHAT = "FastSingleChat";
export const LANE_SHARED_PREFIX_SWARM = "SharedPrefixMultiAgentSwarm";

export const GIB_TO_DECIMAL_GB = 1.073741824;
export const FLEXGEN_REF_BATCH_SIZE = 50;
export const FLEXGEN_REF_SPEEDUP = 6.5;
export const LLAMA_405B_BF16_GB = 811;
export const LLAMA_405B_SPLIT_DISK_TB = 1.62;
export const LLAMA_405B_SEC_PER_TOK_MIN = 55;
export const LLAMA_405B_SEC_PER_TOK_MAX = 232;
export const LLAMA_405B_500_TOK_HOURS_MIN = 15;
export const LLAMA_405B_500_TOK_HOURS_MAX = 32;

const MAX_MODEL_GB = 100_000;
const MAX_BANDWIDTH_GBPS = 10_000;
const MAX_TOKENS = 1_000_000;
const MAX_BATCH_SIZE = 4_096;
const MAX_SUBTASKS = 1_024;
const MAX_LATENCY_MS = 86_400_000;

const VALID_MODES = new Set(["interactive_chat", "offline_batch"]);
const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

/**
 * Typed validation error thrown for malformed, non-positive, or non-finite
 * physics-advisor and auto-offload inputs (mapped to HTTP 400 by the API route).
 */
export class PhysicsValidationError extends Error {
  constructor(message, { code = "invalid_physics_input", field = null, status = 400 } = {}) {
    super(message);
    this.name = "PhysicsValidationError";
    this.code = code;
    this.field = field;
    this.status = status;
  }
}

export const DEFAULT_OFFLOAD_CONFIG = Object.freeze({
  default_enabled: false,
  autoOffloadEnabled: false,
  sharedPrefixSwarmEnabled: false,
  crossoverThresholdN: 4,
  minFreeOsRamMiB: FLM05_MIN_FREE_OS_RAM_MIB,
  interrupts_foreground: false,
  supportedTasks: SWARM_SUPPORTED_TASKS,
});

export const AIRLLM_MODEL_PRESETS = Object.freeze([
  Object.freeze({
    id: "llama-3.1-405b-bf16",
    label: "Llama 3.1 405B (BF16, 811 GB, 126 layers)",
    modelBytesGB: 811,
    activeStreamBytesGB: 811,
    activeParamsBytesGB: 811,
    layers: 126,
    isMoE: false,
    sparseExpertEngineSupported: false,
    airllmMacSupported: true,
    notes: "811 GB BF16 / 126 layers (~6.4 GB/layer); 1.62 TB 2x split disk; 55-232 s/tok diskbound floor.",
  }),
  Object.freeze({
    id: "deepseek-v3-671b-fp8",
    label: "DeepSeek V3 671B (FP8, 688 GB, MoE)",
    modelBytesGB: 688,
    activeStreamBytesGB: 688,
    activeParamsBytesGB: 37,
    layers: 61,
    isMoE: true,
    sparseExpertEngineSupported: false,
    airllmMacSupported: false,
    notes: "AirLLM lacks sparse-expert loading for DeepSeek V3 and streams all 688 GB/tok (~92 s/tok).",
  }),
  Object.freeze({
    id: "kimi-k3-2.8t-mxfp4",
    label: "Kimi K3 2.8T (MXFP4, 1560 GB, sparse MoE)",
    modelBytesGB: 1560,
    activeStreamBytesGB: 93,
    activeParamsBytesGB: 93,
    layers: 93,
    isMoE: true,
    sparseExpertEngineSupported: true,
    airllmMacSupported: false,
    deltafinMeasuredSecPerTok: 3.4,
    airllmMeasuredSecPerTok: 292,
    notes: "AirLLM measured 292 s/tok vs Deltafin (MIT) 3.4 s/tok (85x faster) on M1 Max.",
  }),
  Object.freeze({
    id: "qwen2.5-coder-32b-q4",
    label: "Qwen2.5-Coder 32B (Q4, 17.6 GB)",
    modelBytesGB: 17.6,
    activeStreamBytesGB: 17.6,
    activeParamsBytesGB: 17.6,
    layers: 64,
    isMoE: false,
    sparseExpertEngineSupported: false,
    airllmMacSupported: false,
    notes: "Fits in 32 GB RAM; bypass AirLLM GPU streaming and run via llama.cpp / direct RAM.",
  }),
  Object.freeze({
    id: "qwen-3.5-8b-q4",
    label: "Qwen 3.5 8B (Q4, 5.2 GB)",
    modelBytesGB: 5.2,
    activeStreamBytesGB: 5.2,
    activeParamsBytesGB: 5.2,
    layers: 32,
    isMoE: false,
    sparseExpertEngineSupported: false,
    airllmMacSupported: false,
    notes: "Interactive edge model; fits in 8-16 GB RAM with zero disk streaming.",
  }),
]);

export const DRIVE_BANDWIDTH_PRESETS = Object.freeze([
  Object.freeze({ id: "pcie5-9100-pro", label: "PCIe 5.0 NVMe (9100 PRO, 14.7 GB/s)", ssdBandwidthGBps: 14.7, pcieBandwidthGBps: 63.0 }),
  Object.freeze({ id: "pcie4-990-pro", label: "PCIe 4.0 NVMe (990 PRO, 7.45 GB/s)", ssdBandwidthGBps: 7.45, pcieBandwidthGBps: 31.5 }),
  Object.freeze({ id: "pcie3-nvme", label: "PCIe 3.0 NVMe (3.5 GB/s)", ssdBandwidthGBps: 3.5, pcieBandwidthGBps: 15.75 }),
  Object.freeze({ id: "sata-ssd", label: "SATA SSD (0.55 GB/s)", ssdBandwidthGBps: 0.55, pcieBandwidthGBps: 15.75 }),
  Object.freeze({ id: "hdd-5400", label: "Mechanical HDD (0.15 GB/s)", ssdBandwidthGBps: 0.15, pcieBandwidthGBps: 15.75 }),
]);

export const BANNED_AIRLLM_ANTI_PATTERNS = Object.freeze([
  Object.freeze({
    id: "per_layer_empty_cache_gc_pr411_16x",
    ref: "AirLLM PR #411",
    penalty: "16x slower (123.3 s -> 7.8 s for 32 tok on RTX 2070 Max-Q)",
    rule: "Ban per-layer GC / empty_cache(); use pre-allocated arena/slab pools.",
  }),
  Object.freeze({
    id: "runtime_decompression_no_prefetch_issue330_8x",
    ref: "AirLLM Issue #330",
    penalty: "3.8x-8x slower (13.3 s -> 50.5 s / 106.7 s per tok on GB10)",
    rule: "Ban blockwise runtime decompression that disables layer prefetching.",
  }),
  Object.freeze({
    id: "gpu_streaming_when_ram_fits_pr324_320x",
    ref: "AirLLM PR #324",
    penalty: "Up to 320x slower (0.1 -> 32 tok/s on 1.5B full-RAM bypass)",
    rule: "Bypass GPU layer streaming whenever weights fit free RAM.",
  }),
]);

function roundTo(val, digits = 3) {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function requirePositiveFinite(raw, field, maxVal) {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > maxVal) {
    throw new PhysicsValidationError(
      `${field} must be a finite number in (0, ${maxVal}].`,
      { code: "invalid_positive_number", field }
    );
  }
  return raw;
}

function requireNonNegFinite(raw, field, maxVal) {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > maxVal) {
    throw new PhysicsValidationError(
      `${field} must be a finite number in [0, ${maxVal}].`,
      { code: "invalid_non_negative_number", field }
    );
  }
  return raw;
}

function requirePositiveInt(raw, field, maxVal) {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > maxVal) {
    throw new PhysicsValidationError(
      `${field} must be a safe integer in [1, ${maxVal}].`,
      { code: "invalid_positive_integer", field }
    );
  }
  return raw;
}

function requireOptionalPositiveFinite(raw, field, maxVal, fallback) {
  if (raw === undefined || raw === null) return fallback;
  return requirePositiveFinite(raw, field, maxVal);
}

function requireOptionalNonNegFinite(raw, field, maxVal, fallback) {
  if (raw === undefined || raw === null) return fallback;
  return requireNonNegFinite(raw, field, maxVal);
}

function findBottleneck(ssdGBps, ramGBps, pcieGBps) {
  const minVal = Math.min(ssdGBps, ramGBps, pcieGBps);
  const name = ssdGBps === minVal ? "ssd" : pcieGBps === minVal ? "pcie" : "ram";
  return { name, bandwidthGBps: minVal };
}

/**
 * Evaluates Kai's 4-question pre-download physics & AirLLM-trap check (`NXH-W12-03`):
 *  - Q1: Fits in free RAM? -> bypass GPU layer streaming (`PR #324`, `320x`).
 *  - Q2: `T_tok >= active_stream_bytes / min(B_SSD, B_RAM, B_PCIe)` and `2x` split disk
 *        footprint (flagging Llama-3.1-405B `55-232 s/tok` and `1.62 TB`).
 *  - Q3: Sparse-MoE engine support check (preventing full-weight streaming trap).
 *  - Q4: Offline batch (`FlexGen` `6.5x` @ `B=50`) vs interactive chat distinction.
 */
export function evaluatePreDownloadPhysics(input) {
  if (!isRecord(input)) {
    throw new PhysicsValidationError("Physics advisor input must be a JSON object.", {
      code: "invalid_body",
      field: "physics",
    });
  }

  const modelBytesGB = requirePositiveFinite(input.modelBytesGB, "modelBytesGB", MAX_MODEL_GB);
  const ssdBandwidthGBps = requirePositiveFinite(input.ssdBandwidthGBps, "ssdBandwidthGBps", MAX_BANDWIDTH_GBPS);
  const ramBandwidthGBps = requireOptionalPositiveFinite(input.ramBandwidthGBps, "ramBandwidthGBps", MAX_BANDWIDTH_GBPS, 89.6);
  const pcieBandwidthGBps = requireOptionalPositiveFinite(input.pcieBandwidthGBps, "pcieBandwidthGBps", MAX_BANDWIDTH_GBPS, 15.75);
  const freeRamGB = requireNonNegFinite(input.freeRamGB, "freeRamGB", MAX_MODEL_GB);
  const diskFreeGB = requireOptionalNonNegFinite(input.diskFreeGB, "diskFreeGB", MAX_MODEL_GB * 10, null);
  const freeOsRamMiB = requireOptionalNonNegFinite(input.freeOsRamMiB, "freeOsRamMiB", MAX_MODEL_GB * 1024, null);
  const targetTokens =
    input.targetTokens === undefined || input.targetTokens === null
      ? 500
      : requirePositiveInt(input.targetTokens, "targetTokens", MAX_TOKENS);

  const isMoE = input.isMoE === true;
  const sparseExpertEngineSupported = input.sparseExpertEngineSupported === true;
  const activeParamsBytesGB = requireOptionalPositiveFinite(
    input.activeParamsBytesGB,
    "activeParamsBytesGB",
    modelBytesGB,
    modelBytesGB
  );
  const explicitActiveStreamGB = requireOptionalPositiveFinite(
    input.activeStreamBytesGB,
    "activeStreamBytesGB",
    modelBytesGB,
    null
  );

  // If MoE is unsupported by the streaming engine, AirLLM reads full modelBytesGB every token.
  const activeStreamBytesGB =
    explicitActiveStreamGB !== null
      ? explicitActiveStreamGB
      : isMoE && sparseExpertEngineSupported
        ? activeParamsBytesGB
        : modelBytesGB;

  const mode = input.mode === undefined || input.mode === null ? "interactive_chat" : String(input.mode).trim().toLowerCase();
  if (!VALID_MODES.has(mode)) {
    throw new PhysicsValidationError(
      'mode must be "interactive_chat" or "offline_batch".',
      { code: "invalid_mode", field: "mode" }
    );
  }
  const batchSize =
    input.batchSize === undefined || input.batchSize === null
      ? mode === "offline_batch"
        ? FLEXGEN_REF_BATCH_SIZE
        : 1
      : requirePositiveInt(input.batchSize, "batchSize", MAX_BATCH_SIZE);

  // Q1: RAM fit bypass (with FLM-05 1024 MiB OS floor protection).
  const osReserveGB = freeOsRamMiB !== null ? FLM05_MIN_FREE_OS_RAM_MIB * 0.001048576 : 0;
  const flm05Passed = freeOsRamMiB === null ? null : freeOsRamMiB >= FLM05_MIN_FREE_OS_RAM_MIB;
  const usableRamGB = Math.max(0, freeRamGB - osReserveGB);
  const ramFitBypass = usableRamGB >= modelBytesGB;

  // Q2: Theoretical streaming floor `T_tok >= active_stream_bytes / min(B_SSD, B_RAM, B_PCIe)` & 2x split disk.
  const bottleneck = findBottleneck(ssdBandwidthGBps, ramBandwidthGBps, pcieBandwidthGBps);
  const streamingFloorSecPerTok = activeStreamBytesGB / bottleneck.bandwidthGBps;
  const ramResidentFloorSecPerTok = activeStreamBytesGB / ramBandwidthGBps;
  const effectiveSecPerTokFloor = ramFitBypass ? ramResidentFloorSecPerTok : streamingFloorSecPerTok;
  const totalHoursForTargetTokens = (effectiveSecPerTokFloor * targetTokens) / 3600;
  const streamingHoursForTargetTokens = (streamingFloorSecPerTok * targetTokens) / 3600;

  const splitDiskFootprintGB = modelBytesGB * 2;
  const splitDiskFootprintTB = splitDiskFootprintGB / 1000;
  const diskSpaceSufficient = diskFreeGB === null ? null : diskFreeGB >= splitDiskFootprintGB;

  const is405bClass = modelBytesGB >= 750;
  const isDiskboundTrap = !ramFitBypass && (streamingFloorSecPerTok >= 10 || is405bClass);

  // Q3: Sparse MoE support check.
  const moeFullWeightTrap = isMoE && !sparseExpertEngineSupported && activeParamsBytesGB < modelBytesGB;
  const moeRecommendation = !isMoE
    ? "dense_model_no_sparse_expert_bypass"
    : sparseExpertEngineSupported
      ? "use_sparse_moe_engine_deltafin_colibri_ferrous"
      : "avoid_airllm_full_weight_moe_stream_use_deltafin_or_colibri";

  // Q4: Offline batch (FlexGen 6.5x @ B=50) vs interactive chat.
  let flexGenApplied = false;
  let flexGenSpeedupFactor = 1;
  let amortizedSecPerTokPerReq = effectiveSecPerTokFloor;
  if (mode === "offline_batch" && !ramFitBypass && batchSize >= 2) {
    flexGenApplied = true;
    // Scales smoothly from 1.0x at B=1 up to the empirical FlexGen 6.5x ceiling at B>=50.
    flexGenSpeedupFactor = roundTo(
      Math.min(
        FLEXGEN_REF_SPEEDUP,
        1 + ((batchSize - 1) / (FLEXGEN_REF_BATCH_SIZE - 1)) * (FLEXGEN_REF_SPEEDUP - 1)
      ),
      3
    );
    amortizedSecPerTokPerReq = streamingFloorSecPerTok / flexGenSpeedupFactor;
  }

  const warnings = [];
  if (ramFitBypass) {
    warnings.push({
      code: "RAM_FIT_BYPASS_RECOMMENDED",
      severity: "info",
      message:
        "Model fits in free RAM: skip AirLLM GPU layer streaming and run directly via llama.cpp / direct RAM (PR #324 showed 320x faster bypass when skipping PCIe streaming).",
    });
  }
  if (flm05Passed === false) {
    warnings.push({
      code: "FLM05_OS_RAM_FLOOR_VIOLATION",
      severity: "critical",
      message: `freeOsRamMiB=${freeOsRamMiB} MiB is below the 1024 MiB FLM-05 floor; protect foreground responsiveness (CCR-1/CCR-5).`,
    });
  }
  if (is405bClass) {
    warnings.push({
      code: "LLAMA_405B_AIRLLM_TRAP",
      severity: "critical",
      message: `405B-class BF16 model (${roundTo(modelBytesGB, 1)} GB) hits the AirLLM diskbound trap: ${LLAMA_405B_SEC_PER_TOK_MIN}-${LLAMA_405B_SEC_PER_TOK_MAX} s/tok (${LLAMA_405B_500_TOK_HOURS_MIN}-${LLAMA_405B_500_TOK_HOURS_MAX} h for 500 tok) and ${LLAMA_405B_SPLIT_DISK_TB} TB (2x) split disk footprint.`,
    });
  } else if (isDiskboundTrap) {
    warnings.push({
      code: "DISKBOUND_LATENCY_TRAP",
      severity: "warn",
      message: `Streaming ${roundTo(activeStreamBytesGB, 1)} GB/tok over ${bottleneck.name} (${roundTo(bottleneck.bandwidthGBps, 2)} GB/s) yields a ${roundTo(streamingFloorSecPerTok, 2)} s/tok floor (~${roundTo(streamingHoursForTargetTokens, 2)} h for ${targetTokens} tokens).`,
    });
  }
  if (diskSpaceSufficient === false) {
    warnings.push({
      code: "INSUFFICIENT_2X_SPLIT_DISK_SPACE",
      severity: "critical",
      message: `Free disk (${roundTo(diskFreeGB, 1)} GB) is below the 2x split footprint (${roundTo(splitDiskFootprintGB, 1)} GB / ${roundTo(splitDiskFootprintTB, 3)} TB).`,
    });
  }
  if (moeFullWeightTrap) {
    warnings.push({
      code: "MOE_FULL_WEIGHT_STREAMING_TRAP",
      severity: "critical",
      message: `MoE model lacks sparse-expert support in AirLLM; streaming full ${roundTo(modelBytesGB, 1)} GB/tok instead of ~${roundTo(activeParamsBytesGB, 1)} GB active experts. Prefer Deltafin (MIT, 85x faster on Kimi K3: 3.4 s/tok vs 292 s/tok) or Colibri (Apache-2.0).`,
    });
  }
  if (mode === "interactive_chat" && !ramFitBypass) {
    warnings.push({
      code: "FLEXGEN_OFFLINE_ONLY",
      severity: "warn",
      message: "FlexGen batch amortization (6.5x @ B=50) applies only to offline batch jobs, never interactive B=1 chat (CCR-1).",
    });
  }
  if (mode === "offline_batch" && flexGenApplied) {
    warnings.push({
      code: "FLEXGEN_OFFLINE_BATCH_MODE",
      severity: "info",
      message: `Offline FlexGen batching (B=${batchSize}) amortizes disk reads by ~${flexGenSpeedupFactor}x (reference 6.5x @ B=50); schedule strictly off foreground (CCR-1).`,
    });
  }

  let recommendedEngine = "llama_cpp_or_direct_ram";
  if (!ramFitBypass) {
    if (isMoE && (sparseExpertEngineSupported || moeFullWeightTrap)) {
      recommendedEngine = "deltafin_or_colibri_sparse_moe";
    } else if (mode === "offline_batch") {
      recommendedEngine = "flexgen_offline_batch";
    } else {
      recommendedEngine = "api_or_quantized_smaller_model";
    }
  }

  return Object.freeze({
    schema: PHYSICS_ADVISOR_SCHEMA,
    inputs: Object.freeze({
      modelBytesGB,
      activeStreamBytesGB,
      ssdBandwidthGBps,
      ramBandwidthGBps,
      pcieBandwidthGBps,
      freeRamGB,
      diskFreeGB,
      freeOsRamMiB,
      targetTokens,
      isMoE,
      sparseExpertEngineSupported,
      activeParamsBytesGB,
      mode,
      batchSize,
    }),
    questions: Object.freeze({
      q1_ramFit: Object.freeze({
        fitsInFreeRam: ramFitBypass,
        usableRamGB: roundTo(usableRamGB, 3),
        osReserveGB: roundTo(osReserveGB, 3),
        flm05Passed,
        bypassGpuLayerStreaming: ramFitBypass,
        useAirLlm: false,
        pr324ReferenceSpeedup: "320x",
        recommendation: ramFitBypass ? "skip_gpu_layer_streaming_use_direct_ram" : "does_not_fit_free_ram",
      }),
      q2_bandwidthAndDisk: Object.freeze({
        formula: "T_tok >= active_stream_bytes / min(B_SSD, B_RAM, B_PCIe)",
        bottleneck: bottleneck.name,
        bottleneckBandwidthGBps: roundTo(bottleneck.bandwidthGBps, 3),
        secPerTokFloor: roundTo(streamingFloorSecPerTok, 3),
        effectiveSecPerTokFloor: roundTo(effectiveSecPerTokFloor, 3),
        ramResidentSecPerTokFloor: roundTo(ramResidentFloorSecPerTok, 3),
        targetTokens,
        streamingHoursForTargetTokens: roundTo(streamingHoursForTargetTokens, 3),
        effectiveHoursForTargetTokens: roundTo(totalHoursForTargetTokens, 3),
        splitDiskFactor: 2,
        splitDiskFootprintGB: roundTo(splitDiskFootprintGB, 1),
        splitDiskFootprintTB: roundTo(splitDiskFootprintTB, 3),
        diskSpaceSufficient,
        airllm405bTrap: is405bClass,
        reference405b: Object.freeze({
          modelBytesGB: LLAMA_405B_BF16_GB,
          secPerTokRange: Object.freeze([LLAMA_405B_SEC_PER_TOK_MIN, LLAMA_405B_SEC_PER_TOK_MAX]),
          splitDiskFootprintTB: LLAMA_405B_SPLIT_DISK_TB,
          tokens500HoursRange: Object.freeze([LLAMA_405B_500_TOK_HOURS_MIN, LLAMA_405B_500_TOK_HOURS_MAX]),
        }),
      }),
      q3_sparseMoe: Object.freeze({
        isMoE,
        sparseExpertEngineSupported,
        moeFullWeightTrap,
        activeParamsBytesGB,
        activeStreamBytesGB,
        recommendation: moeRecommendation,
        deltafinReference: "Deltafin (MIT): 3.4 s/tok vs AirLLM 292 s/tok (85x faster on Kimi K3)",
      }),
      q4_batchVsChat: Object.freeze({
        mode,
        batchSize,
        flexGenApplied,
        flexGenSpeedupFactor,
        flexGenReference: "6.5x @ B=50 (35 s/tok -> 5.3 s/tok on 34B 68 GB)",
        amortizedSecPerTokPerReq: roundTo(amortizedSecPerTokPerReq, 3),
        ccr1OfflineOnly: mode === "offline_batch",
      }),
    }),
    recommendedEngine,
    skipAirLlm: ramFitBypass || isDiskboundTrap || moeFullWeightTrap,
    bannedAntiPatterns: BANNED_AIRLLM_ANTI_PATTERNS,
    warnings: Object.freeze(warnings),
    ccr: Object.freeze({
      interrupts_foreground: false,
      no_cli_only_switches: true,
      picker_presets_provided: true,
    }),
  });
}

/**
 * Evaluates the opt-in (`default_enabled: false`) front-door research
 * auto-offload planner (`NXH-W11-02`), reusing `shouldAutoOffloadToSwarm` from
 * `dualLaneSwarmRouter.mjs` and computing crossover `N*`.
 */
export function planResearchAutoOffload(input = {}) {
  if (!isRecord(input)) {
    throw new PhysicsValidationError("Offload planner input must be a JSON object.", {
      code: "invalid_offload_input",
      field: "offload",
    });
  }

  const autoOffloadEnabled = input.autoOffloadEnabled === true;
  const sharedPrefixSwarmEnabled = input.sharedPrefixSwarmEnabled === true;
  const parallelizableSubtasks =
    input.parallelizableSubtasks === undefined || input.parallelizableSubtasks === null
      ? 1
      : requireNonNegFinite(input.parallelizableSubtasks, "parallelizableSubtasks", MAX_SUBTASKS);
  if (!Number.isSafeInteger(parallelizableSubtasks)) {
    throw new PhysicsValidationError("parallelizableSubtasks must be an integer.", {
      code: "invalid_integer",
      field: "parallelizableSubtasks",
    });
  }

  const modelParamsB =
    input.modelParamsB === undefined || input.modelParamsB === null
      ? 4
      : requirePositiveFinite(input.modelParamsB, "modelParamsB", MAX_MODEL_GB);
  const freeOsRamMiB =
    input.freeOsRamMiB === undefined || input.freeOsRamMiB === null
      ? null
      : requireNonNegFinite(input.freeOsRamMiB, "freeOsRamMiB", MAX_MODEL_GB * 1024);

  const taskType = typeof input.taskType === "string" ? input.taskType.trim().toLowerCase() : "research";
  const agentCount =
    input.agentCount === undefined || input.agentCount === null
      ? parallelizableSubtasks
      : requireNonNegFinite(input.agentCount, "agentCount", MAX_SUBTASKS);
  if (!Number.isSafeInteger(agentCount)) {
    throw new PhysicsValidationError("agentCount must be an integer.", {
      code: "invalid_integer",
      field: "agentCount",
    });
  }

  const autoOffloadThreshold =
    input.autoOffloadThreshold === undefined || input.autoOffloadThreshold === null
      ? DEFAULT_OFFLOAD_CONFIG.crossoverThresholdN
      : requirePositiveInt(input.autoOffloadThreshold, "autoOffloadThreshold", 64);

  let estimatedSingleChatTotalMs = null;
  let estimatedSwarmTotalMs = null;
  let crossoverNStar = autoOffloadThreshold;

  const hasTimingModel =
    input.singleChatPerSubtaskMs !== undefined ||
    input.swarmSetupOverheadMs !== undefined ||
    input.swarmPerSubtaskParallelMs !== undefined;

  if (hasTimingModel) {
    const singlePer = requirePositiveFinite(
      input.singleChatPerSubtaskMs ?? 2_000,
      "singleChatPerSubtaskMs",
      MAX_LATENCY_MS
    );
    const setupMs = requireNonNegFinite(
      input.swarmSetupOverheadMs ?? 2_500,
      "swarmSetupOverheadMs",
      MAX_LATENCY_MS
    );
    const parallelMs = requirePositiveFinite(
      input.swarmPerSubtaskParallelMs ?? 2_200,
      "swarmPerSubtaskParallelMs",
      MAX_LATENCY_MS
    );
    const countForEstimate = Math.max(1, parallelizableSubtasks);
    estimatedSingleChatTotalMs = singlePer * countForEstimate;
    estimatedSwarmTotalMs = setupMs + parallelMs;
    crossoverNStar = Math.max(
      autoOffloadThreshold,
      Math.floor((setupMs + parallelMs) / singlePer) + 1
    );
  } else {
    estimatedSingleChatTotalMs = requireOptionalPositiveFinite(
      input.estimatedSingleChatTotalMs,
      "estimatedSingleChatTotalMs",
      MAX_LATENCY_MS,
      null
    );
    estimatedSwarmTotalMs = requireOptionalPositiveFinite(
      input.estimatedSwarmTotalMs,
      "estimatedSwarmTotalMs",
      MAX_LATENCY_MS,
      null
    );
  }

  const decision = shouldAutoOffloadToSwarm({
    autoOffloadEnabled,
    sharedPrefixSwarmEnabled,
    autoOffloadThreshold: crossoverNStar,
    parallelizableSubtasks,
    taskType,
    agentCount,
    modelParamsB,
    estimatedSingleChatTotalMs,
    estimatedSwarmTotalMs,
    freeOsRamMiB,
  });

  const laneBadge = decision.offload ? LANE_SHARED_PREFIX_SWARM : LANE_FAST_SINGLE_CHAT;

  return Object.freeze({
    schema: PHYSICS_ADVISOR_SCHEMA,
    default_enabled: false,
    laneBadge,
    offload: decision.offload,
    autoOffloadEnabled: decision.autoOffloadEnabled,
    sharedPrefixSwarmEnabled: decision.sharedPrefixSwarmEnabled,
    crossoverNStar,
    parallelizableSubtasks,
    estimatedSingleChatTotalMs,
    estimatedSwarmTotalMs,
    speedupRatio: decision.speedupRatio,
    reason: decision.reason,
    interrupts_foreground: false,
    ccr1InterruptsForeground: false,
  });
}

/**
 * Returns picker-ready presets and default opt-in (`default_enabled: false`)
 * offload settings for `GET /api/nexus/physics-advisor` (`CCR-3`).
 */
export function getPhysicsAdvisorDefaults() {
  return Object.freeze({
    schema: PHYSICS_ADVISOR_SCHEMA,
    defaultOffloadConfig: DEFAULT_OFFLOAD_CONFIG,
    modelPresets: AIRLLM_MODEL_PRESETS,
    drivePresets: DRIVE_BANDWIDTH_PRESETS,
    bannedAntiPatterns: BANNED_AIRLLM_ANTI_PATTERNS,
    interrupts_foreground: false,
  });
}
