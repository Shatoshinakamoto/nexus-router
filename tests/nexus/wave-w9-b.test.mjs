import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CCR_RETRIEVE_ANSWER_CONTRACT,
  FLM05_MIN_FREE_OS_RAM_MIB,
  HOST_TIERS,
  N9_RETIRED_PROVIDER_IDS,
  OMNIROUTE_N9_BASE_SHA,
  OMNIROUTE_N9_COMMIT_CLASSIFICATION,
  OMNIROUTE_N9_HEAD_SHA,
  OMNIROUTE_N9_LICENSE,
  SUPPORTED_WORKLOADS,
  classifyCcrRetrieveEnvelope,
  filterN9RetiredProviders,
  filterPeersForWorkload,
  formatQuotaPolicyExhaustionLog,
  isN9RetiredProvider,
  mentionsAuthorHandle,
  recommendHardwareKvStrategy,
  summarizeCredentialRejections,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

describe("Wave W9-B: OmniRoute N9 clean-room sync & commit classification", () => {
  it("records MIT LICENSE and classifies all 25 commits in 7dcea8e6..33d54351", () => {
    assert.equal(OMNIROUTE_N9_BASE_SHA, "7dcea8e60569260e766ba9f4a1c7247e7a49e325");
    assert.equal(OMNIROUTE_N9_HEAD_SHA, "33d543515f776ee29960bf1b932ced3fad5abe05");
    assert.equal(OMNIROUTE_N9_LICENSE, "MIT");
    assert.equal(OMNIROUTE_N9_COMMIT_CLASSIFICATION.length, 25);

    const uniqueShas = new Set(OMNIROUTE_N9_COMMIT_CLASSIFICATION.map((c) => c.sha));
    assert.equal(uniqueShas.size, 25);

    const ported = OMNIROUTE_N9_COMMIT_CLASSIFICATION.filter(
      (c) => c.disposition === "ported_clean_room"
    );
    assert.equal(ported.length, 9);
    assert.ok(ported.some((c) => c.pr === 25680));
    assert.ok(ported.some((c) => c.pr === 25690));
    assert.ok(ported.some((c) => c.pr === 25693));
    assert.ok(ported.some((c) => c.pr === 25698));
  });

  it("summarizeCredentialRejections & formatQuotaPolicyExhaustionLog omit IDs/keys (#25680)", () => {
    const statusMap = new Map([
      ["secret-account-1", "cooldown"],
      ["secret-account-2", "available"],
      ["secret-account-3", "disabled"],
      ["secret-account-4", "cooldown"],
      ["__proto__", "__proto__"],
    ]);
    const summary = summarizeCredentialRejections(statusMap);
    assert.equal(summary.rejectSummary, "cooldown=2, disabled=1");
    assert.equal(summary.rejectReasons.cooldown, 2);
    assert.equal(summary.rejectReasons.disabled, 1);
    assert.equal(summary.rejectReasons.available, undefined);
    assert.equal(Object.getPrototypeOf(summary.rejectReasons), null);
    assert.equal(summary.truncated, false);

    const exhaustedLog = formatQuotaPolicyExhaustionLog({
      provider: "openai",
      blockedByPolicy: [{ id: "abcdefgh12345678", reasons: ["daily_cap\nforged"] }],
      policyEligibleCount: 0,
      connectionFilterStatus: statusMap,
    });
    assert.ok(exhaustedLog.includes("abcdefgh(daily_cap forged)"));
    assert.ok(!exhaustedLog.includes("12345678"));
    assert.ok(!exhaustedLog.includes("\n"));
    assert.ok(!exhaustedLog.includes("secret-account"));
    assert.ok(exhaustedLog.includes("| pre-filtered: cooldown=2, disabled=1"));

    const nonEmptyLog = formatQuotaPolicyExhaustionLog({
      provider: "openai",
      blockedByPolicy: [{ id: "abcdefgh12345678", reasons: ["rpm"] }],
      policyEligibleCount: 2,
      connectionFilterStatus: statusMap,
    });
    assert.ok(!nonEmptyLog.includes("pre-filtered:"));
    assert.equal(
      formatQuotaPolicyExhaustionLog({ provider: "openai", blockedByPolicy: [] }),
      ""
    );
  });

  it("isN9RetiredProvider & filterN9RetiredProviders exclude Empower (#25693)", () => {
    assert.deepEqual([...N9_RETIRED_PROVIDER_IDS], ["empower"]);
    assert.equal(isN9RetiredProvider("Empower"), true);
    assert.equal(isN9RetiredProvider("  empower "), true);
    assert.equal(isN9RetiredProvider("openai"), false);
    assert.equal(isN9RetiredProvider("custom-x", ["custom-x"]), true);

    const kept = filterN9RetiredProviders([
      { id: "openai" },
      { id: "empower" },
      "EMPOWER",
      "anthropic",
      { id: "legacy-p" },
    ], ["legacy-p"]);
    assert.deepEqual(kept, [{ id: "openai" }, "anthropic"]);
  });

  it("CCR_RETRIEVE_ANSWER_CONTRACT & classifyCcrRetrieveEnvelope enforce JSON envelope (#25698)", () => {
    assert.equal(CCR_RETRIEVE_ANSWER_CONTRACT.toolName, "omniroute_ccr_retrieve");
    assert.equal(CCR_RETRIEVE_ANSWER_CONTRACT.maxFullResponseBytes, 256 * 1024);
    assert.ok(CCR_RETRIEVE_ANSWER_CONTRACT.description.includes("JSON object"));
    assert.ok(CCR_RETRIEVE_ANSWER_CONTRACT.description.includes("tooLargeForFull"));

    assert.equal(classifyCcrRetrieveEnvelope("bare text").valid, false);
    assert.equal(classifyCcrRetrieveEnvelope({ found: false, error: "missing" }).status, "not_found");
    const big = classifyCcrRetrieveEnvelope({ tooLargeForFull: true, suggestedModes: ["head", "bad"] });
    assert.equal(big.valid, true);
    assert.equal(big.status, "too_large_for_full");
    assert.deepEqual(big.suggestedModes, ["head"]);
    const tooBigContent = classifyCcrRetrieveEnvelope({ content: "a".repeat(256 * 1024 + 1) });
    assert.equal(tooBigContent.valid, false);
    assert.equal(tooBigContent.status, "content_exceeds_cap");
    assert.deepEqual(classifyCcrRetrieveEnvelope({ content: "ok\nline2", metadata: {} }), {
      valid: true,
      status: "ok",
      contentLength: 8,
    });
  });

  it("mentionsAuthorHandle distinguishes package scopes from slash-separated logins (#25690)", () => {
    assert.equal(mentionsAuthorHandle("thanks @opencode-ai/plugin", "opencode-ai"), false);
    assert.equal(mentionsAuthorHandle("thanks @alice/@bob", "alice"), true);
    assert.equal(mentionsAuthorHandle("thanks @alice/@bob", "bob"), true);
    assert.equal(mentionsAuthorHandle("thanks @alice-dev", "alice"), false);
    assert.equal(mentionsAuthorHandle("thanks @Alice!", "alice"), true);
    assert.equal(mentionsAuthorHandle("thanks @bad(regex)", "bad(regex)"), false);
  });
});

describe("Wave W9-B: hardwareKvAdvisor (NXH-W9-02) across 4 host tiers × 6 workloads", () => {
  const tierProfiles = [
    { expected: "8gb", vramGiB: 0, systemRamGiB: 8, freeOsRamMiB: 2048 },
    { expected: "16gb", vramGiB: 16, systemRamGiB: 32, freeOsRamMiB: 16_384 },
    { expected: "24gb", vramGiB: 24, systemRamGiB: 64, freeOsRamMiB: 32_768 },
    { expected: "48gb_plus", vramGiB: 80, systemRamGiB: 128, freeOsRamMiB: 65_536 },
  ];

  it("covers all 4 host tiers × 6 workloads with honest 4-bucket KV accounting", () => {
    assert.deepEqual([...HOST_TIERS], ["8gb", "16gb", "24gb", "48gb_plus"]);
    assert.deepEqual([...SUPPORTED_WORKLOADS], [
      "chat",
      "multi_agent",
      "100k_1m_rag",
      "coding",
      "factual_qa",
      "exact_quote_rag",
    ]);

    for (const profile of tierProfiles) {
      for (const workload of SUPPORTED_WORKLOADS) {
        const ctx = workload === "100k_1m_rag" || workload === "exact_quote_rag" ? 131_072 : 32_768;
        const rec = recommendHardwareKvStrategy({
          vramGiB: profile.vramGiB,
          systemRamGiB: profile.systemRamGiB,
          freeOsRamMiB: profile.freeOsRamMiB,
          workload,
          contextTokens: ctx,
        });
        assert.equal(rec.hostTier, profile.expected);
        assert.equal(rec.workload, workload);
        assert.equal(rec.flm05.passed, true);
        assert.equal(rec.allowNonQatQ4_0Kv, false);
        assert.equal(rec.allowLossyKvHelper, false);
        assert.equal(rec.lastKvOptIn, false);

        for (const bucket of ["weightsBytes", "ssmBytes", "hotKvBytes", "coldSsdBytes"]) {
          assert.ok(Number.isSafeInteger(rec.kvBuckets[bucket]), `${bucket} must be safe integer`);
          assert.ok(rec.kvBuckets[bucket] >= 0, `${bucket} must be >= 0`);
        }
        assert.ok(rec.kvBuckets.weightsBytes > 0);
        assert.ok(rec.kvBuckets.hotKvBytes > 0);
        assert.ok(rec.warnings.some((w) => w.code === "NON_QAT_Q4_0_NEEDLE_DROP" && w.message.includes("0/10")));
      }
    }
  });

  it("emits offload flags and required empirical warnings per tier/workload", () => {
    const t16Coding = recommendHardwareKvStrategy({
      vramGiB: 16,
      systemRamGiB: 32,
      freeOsRamMiB: 20_000,
      workload: "coding",
      contextTokens: 65_536,
    });
    assert.ok(t16Coding.offloadFlags.includes("--n-cpu-moe"));
    assert.ok(t16Coding.offloadFlags.includes("30"));
    assert.ok(t16Coding.offloadFlags.includes("per_layer_token_embd.weight=CPU"));
    assert.ok(t16Coding.warnings.some((w) => w.code === "AGNES_CWE94_GGUF_ONLY" && w.message.includes("CWE-94")));
    assert.ok(t16Coding.warnings.some((w) => w.code === "AGNES_FACTUAL_HALLUCINATION" && w.message.includes("39/44/17")));
    assert.ok(t16Coding.warnings.some((w) => w.code === "GEMMA4_Q8_0_DRIFT" && w.message.includes("3x")));

    const t24Coding = recommendHardwareKvStrategy({
      vramGiB: 24,
      systemRamGiB: 64,
      freeOsRamMiB: 32_768,
      workload: "coding",
      contextTokens: 131_072,
    });
    assert.ok(t24Coding.offloadFlags.includes("10"));
    assert.ok(t24Coding.warnings.some((w) => w.code === "LASTKV_PREFILL_SLOWDOWN" && w.message.includes("1.81x-2.5x")));

    const exactRag = recommendHardwareKvStrategy({
      vramGiB: 24,
      systemRamGiB: 64,
      freeOsRamMiB: 32_768,
      workload: "exact_quote_rag",
      contextTokens: 131_072,
    });
    assert.equal(exactRag.kvQuant, "fp16");
    assert.ok(exactRag.warnings.some((w) => w.code === "LOSSY_KV_HELPER_QUOTE_DROP" && w.message.includes("95%->45%")));

    const t48Agents = recommendHardwareKvStrategy({
      vramGiB: 48,
      systemRamGiB: 128,
      freeOsRamMiB: 65_536,
      workload: "multi_agent",
      contextTokens: 65_536,
    });
    assert.equal(t48Agents.sharedPrefixGqa, true);
    assert.equal(t48Agents.homogeneousLoopKRequired, true);
    assert.ok(t48Agents.warnings.some((w) => w.code === "DORY_LOOP_K_MIXING" && w.message.includes("173->67")));
  });

  it("enforces FLM-05 (1024 MiB free OS RAM floor) fail-closed and reduces offload", () => {
    assert.equal(FLM05_MIN_FREE_OS_RAM_MIB, 1024);

    const lowRam = recommendHardwareKvStrategy({
      vramGiB: 16,
      systemRamGiB: 32,
      freeOsRamMiB: 512,
      workload: "coding",
      contextTokens: 32_768,
    });
    assert.equal(lowRam.status, "flm05_blocked");
    assert.equal(lowRam.flm05.passed, false);
    assert.deepEqual([...lowRam.offloadFlags], []);
    assert.ok(lowRam.warnings.some((w) => w.code === "FLM05_LOW_OS_RAM"));

    const missingRam = recommendHardwareKvStrategy({
      vramGiB: 16,
      systemRamGiB: 32,
      workload: "coding",
      contextTokens: 32_768,
    });
    assert.equal(missingRam.status, "flm05_blocked");
    assert.equal(missingRam.flm05.passed, false);
    assert.deepEqual([...missingRam.offloadFlags], []);

    const tightHeadroom = recommendHardwareKvStrategy({
      vramGiB: 16,
      systemRamGiB: 32,
      freeOsRamMiB: 4096,
      workload: "coding",
      contextTokens: 32_768,
    });
    assert.equal(tightHeadroom.status, "constrained");
    assert.equal(tightHeadroom.flm05.reducedOffload, true);
    assert.ok(!tightHeadroom.offloadFlags.includes("per_layer_token_embd.weight=CPU"));
    assert.ok(tightHeadroom.warnings.some((w) => w.code === "FLM05_OFFLOAD_REDUCED"));
  });
});

describe("Wave W9-B: filterPeersForWorkload (NXH-W9-10)", () => {
  const samplePeers = [
    {
      id: "peer-fp16-prefix",
      utilization: 0.35,
      capabilities: {
        shared_prefix_gqa: true,
        lastkv_opt_in: false,
        loop_k_pools: [1],
        max_safe_kv_quant: "fp16",
      },
    },
    {
      id: "peer-q4-nonqat",
      utilization: 0.2,
      capabilities: {
        shared_prefix_gqa: true,
        loop_k_pools: [1],
        max_safe_kv_quant: "Q4_0",
      },
    },
    {
      id: "peer-lossy-helper",
      utilization: 0.2,
      capabilities: {
        shared_prefix_gqa: false,
        loop_k_pools: [1, 4],
        max_safe_kv_quant: "bf16",
        uses_lossy_kv_helper: true,
      },
    },
    {
      id: "peer-loop-k4-only",
      utilization: 0.3,
      capabilities: {
        shared_prefix_gqa: true,
        lastkv_opt_in: true,
        loop_k_pools: [4],
        max_safe_kv_quant: "q8_0",
      },
    },
    {
      id: "peer-q4-qat",
      utilization: 0.4,
      capabilities: {
        loop_k_pools: [1],
        max_safe_kv_quant: "q4_0-qat",
        kv_quant_qat: true,
      },
    },
    {
      id: "peer-hot-rho",
      utilization: 0.92,
      capabilities: {
        shared_prefix_gqa: true,
        loop_k_pools: [1],
        max_safe_kv_quant: "fp16",
      },
    },
  ];

  it("hard-rejects non-QAT Q4_0 and lossy-KV-helper peers for exact_quote_rag / requireExactQuotes", () => {
    const res = filterPeersForWorkload(samplePeers, {
      workload: "exact_quote_rag",
      requireExactQuotes: false,
    });
    const rejectedById = new Map(res.rejected.map((r) => [r.id, r.reasons]));
    assert.ok(rejectedById.get("peer-q4-nonqat").includes("non_qat_q4_0_rejected_for_exact_quotes"));
    assert.ok(rejectedById.get("peer-lossy-helper").includes("lossy_kv_helper_rejected_for_exact_quotes"));

    const eligibleIds = res.eligible.map((e) => e.id);
    assert.ok(!eligibleIds.includes("peer-q4-nonqat"));
    assert.ok(!eligibleIds.includes("peer-lossy-helper"));
    assert.ok(eligibleIds.includes("peer-q4-qat"));
    assert.equal(eligibleIds[0], "peer-fp16-prefix");
    assert.equal(res.eligible.find((e) => e.id === "peer-hot-rho").saturated, true);

    const viaFlag = filterPeersForWorkload(samplePeers, {
      workload: "chat",
      requireExactQuotes: true,
    });
    assert.ok(viaFlag.rejected.some((r) => r.id === "peer-q4-nonqat"));
    assert.ok(viaFlag.rejected.some((r) => r.id === "peer-lossy-helper"));
  });

  it("enforces homogeneous Dory 2.0 requestedLoopK isolation (never mixes k=1 and k=4)", () => {
    const resK1 = filterPeersForWorkload(samplePeers, {
      workload: "multi_agent",
      requestedLoopK: 1,
    });
    assert.ok(resK1.rejected.some((r) => r.id === "peer-loop-k4-only"));
    assert.ok(resK1.eligible.some((e) => e.id === "peer-fp16-prefix"));
    assert.equal(resK1.eligible[0].id, "peer-fp16-prefix");

    const resK4 = filterPeersForWorkload(samplePeers, {
      workload: "multi_agent",
      requestedLoopK: 4,
    });
    assert.ok(resK4.eligible.some((e) => e.id === "peer-loop-k4-only"));
    assert.ok(resK4.rejected.some((r) => r.id === "peer-fp16-prefix"));

    const badK = filterPeersForWorkload(samplePeers, {
      workload: "multi_agent",
      requestedLoopK: 0,
    });
    assert.equal(badK.eligible.length, 0);
    assert.equal(badK.rejected.length, samplePeers.length);

    const mismatchActive = filterPeersForWorkload(
      [
        {
          id: "mixed-active",
          capabilities: { loop_k_pools: [1, 4], active_loop_k: 4, max_safe_kv_quant: "fp16" },
        },
      ],
      { workload: "multi_agent", requestedLoopK: 1 }
    );
    assert.equal(mismatchActive.eligible.length, 0);
    assert.ok(mismatchActive.rejected[0].reasons.includes("active_loop_k_mismatch"));
  });

  it("keeps zero quarantined KV-helper imports and NXR-26 open-sse/ core < 255,000 B (CRLF/LF-safe)", () => {
    const advisorSrc = fs.readFileSync(
      path.join(routerRoot, "src/lib/nexus/hardwareKvAdvisor.mjs"),
      "utf8"
    );
    assert.ok(!/kvbits/i.test(advisorSrc), "hardwareKvAdvisor must contain zero KVBits references/imports");

    const n9Src = fs.readFileSync(
      path.join(routerRoot, "src/lib/nexus/upstreamSyncN9.mjs"),
      "utf8"
    );
    assert.ok(!/kvbits/i.test(n9Src), "upstreamSyncN9 must contain zero KVBits references/imports");

    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(routerRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    assert.ok(totalBytes > 0, `expected non-empty core, got ${totalBytes} B`);
    assert.ok(totalBytes < 255_000, `expected < 255,000 B, got ${totalBytes} B`);
  });
});
