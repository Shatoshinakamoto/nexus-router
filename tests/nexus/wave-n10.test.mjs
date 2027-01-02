import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DUAL_LANE_CONFIG,
  DUAL_LANE_FAST_SINGLE_CHAT,
  DUAL_LANE_SHARED_PREFIX_SWARM,
  MIN_SAFE_BLOOD_VERSION,
  N10_PROTECTED_BRAND_TERMS,
  OMNIROUTE_N10_BASE_SHA,
  OMNIROUTE_N10_COMMIT_CLASSIFICATION,
  OMNIROUTE_N10_HEAD_SHA,
  OMNIROUTE_N10_LICENSE,
  SWARM_SUPPORTED_TASKS,
  WEBDAV_TEMP_PREFIX,
  createShortWebdavTempName,
  deduplicateDualLanePeers,
  evaluateDualLaneHhi,
  evaluateLlamaBloodPeerEligibility,
  evaluateMg1LoadShed,
  evaluateWebdavCopyCommit,
  evaluateWebdavCopyPlan,
  findProtectedI18nTokens,
  getTranslatorAnswerOptions,
  hasDotSegmentPath,
  isLoopbackHostname,
  isSameListenerOrigin,
  normalizeProtectedSpacing,
  normalizeUrlPort,
  parseSemverTriple,
  routeDualLaneRequest,
  shouldAutoOffloadToSwarm,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

describe("Wave N10: OmniRoute upstream drift sync (33d54351..b17bfbfc)", () => {
  it("records MIT LICENSE and honestly classifies all 13 commits", () => {
    assert.equal(OMNIROUTE_N10_BASE_SHA, "33d543515f776ee29960bf1b932ced3fad5abe05");
    assert.equal(OMNIROUTE_N10_HEAD_SHA, "b17bfbfcca1d6d204256d23aaade5fd344845923");
    assert.equal(OMNIROUTE_N10_LICENSE, "MIT");
    assert.equal(OMNIROUTE_N10_COMMIT_CLASSIFICATION.length, 13);

    const uniqueShas = new Set(OMNIROUTE_N10_COMMIT_CLASSIFICATION.map((c) => c.sha));
    assert.equal(uniqueShas.size, 13);

    const allowed = new Set(["ported", "already-solved", "skipped"]);
    for (const row of OMNIROUTE_N10_COMMIT_CLASSIFICATION) {
      assert.ok(allowed.has(row.disposition), `unexpected disposition: ${row.disposition}`);
      assert.ok(/^[0-9a-f]{40}$/.test(row.sha), `bad sha: ${row.sha}`);
    }

    const ported = OMNIROUTE_N10_COMMIT_CLASSIFICATION.filter((c) => c.disposition === "ported");
    const alreadySolved = OMNIROUTE_N10_COMMIT_CLASSIFICATION.filter(
      (c) => c.disposition === "already-solved"
    );
    const skipped = OMNIROUTE_N10_COMMIT_CLASSIFICATION.filter((c) => c.disposition === "skipped");
    assert.equal(ported.length, 10);
    assert.equal(alreadySolved.length, 0);
    assert.equal(skipped.length, 3);
    assert.ok(ported.some((c) => c.pr === 25684));
    assert.ok(ported.some((c) => c.pr === 25547));
    assert.ok(ported.some((c) => c.pr === 25648));
  });

  it("protects product names, CLI subcommands, snake_case fields, and X-* headers (#25684)", () => {
    assert.equal(N10_PROTECTED_BRAND_TERMS.length, 19);
    assert.ok(N10_PROTECTED_BRAND_TERMS.includes("Gemini"));
    assert.ok(N10_PROTECTED_BRAND_TERMS.includes("VACUUM"));

    assert.deepEqual(getTranslatorAnswerOptions("or"), { pipe: "।", spacedHyphen: false });
    assert.deepEqual(getTranslatorAnswerOptions("fi-FI"), { pipe: "\\|", spacedHyphen: true });
    assert.deepEqual(getTranslatorAnswerOptions("de"), { pipe: "\\|", spacedHyphen: false });

    const tokens = findProtectedI18nTokens(
      "Use Claude Code with tool_choice, metadata.call_source, X-Nexus-Route, omniroute radar star, and npm run build — not the omniroute provider or the npm package or X-axis."
    );
    assert.ok(tokens.includes("Claude Code"));
    assert.ok(tokens.includes("tool_choice"));
    assert.ok(tokens.includes("metadata.call_source"));
    assert.ok(tokens.includes("X-Nexus-Route"));
    assert.ok(tokens.includes("omniroute radar star"));
    assert.ok(tokens.includes("npm run build"));
    assert.ok(!tokens.includes("the omniroute provider"));
    assert.ok(!tokens.includes("omniroute"));
    assert.ok(!tokens.includes("npm"));
    assert.ok(!tokens.includes("X-axis"));
  });

  it("drops stray spaces after protected names while honoring source & Finnish rules (#25684)", () => {
    assert.equal(normalizeProtectedSpacing("Claude -Modelle"), "Claude-Modelle");
    assert.equal(normalizeProtectedSpacing("Claude 、"), "Claude、");
    assert.equal(normalizeProtectedSpacing("ClaudeOpus"), "Claude Opus");
    assert.equal(
      normalizeProtectedSpacing("Tailscale .ts.net", { sourceText: "Tailscale .ts.net" }),
      "Tailscale .ts.net"
    );
    assert.equal(
      normalizeProtectedSpacing("Claude Code -asiakas", { localeCode: "fi" }),
      "Claude Code -asiakas"
    );
    assert.equal(
      normalizeProtectedSpacing("Claude Code -asiakas", { localeCode: "de" }),
      "Claude Code-asiakas"
    );
  });

  it("guards dot segments, loopback hostnames, and default protocol ports (#25547)", () => {
    assert.equal(hasDotSegmentPath("/api/../secret"), true);
    assert.equal(hasDotSegmentPath("/api/./status"), true);
    assert.equal(hasDotSegmentPath("/api/%2e%2e/secret"), true);
    assert.equal(hasDotSegmentPath("/api/%252e%252e/secret"), true);
    assert.equal(hasDotSegmentPath("/api/..\\secret"), true);
    assert.equal(hasDotSegmentPath("/api/%E0%A4%A"), true);
    assert.equal(hasDotSegmentPath("/" + "a".repeat(5000)), true);
    assert.equal(hasDotSegmentPath("/api/v1/models?x=.."), false);
    assert.equal(hasDotSegmentPath("/api/v1/status"), false);

    assert.equal(normalizeUrlPort("http://127.0.0.1/v1/models"), "80");
    assert.equal(normalizeUrlPort("https://localhost/v1/models"), "443");
    assert.equal(normalizeUrlPort("http://127.0.0.1:20128/v1/models"), "20128");
    assert.equal(normalizeUrlPort("ftp://127.0.0.1/file"), "");
    assert.equal(normalizeUrlPort("not-a-url"), "");

    assert.equal(isLoopbackHostname("127.0.0.1"), true);
    assert.equal(isLoopbackHostname("localhost"), true);
    assert.equal(isLoopbackHostname("[::1]"), true);
    assert.equal(isLoopbackHostname("example.com"), false);

    assert.equal(isSameListenerOrigin("https://127.0.0.1/api/health", 443), true);
    assert.equal(isSameListenerOrigin("http://localhost/api/health", 80), true);
    assert.equal(isSameListenerOrigin("http://127.0.0.1:8080/api/health", 80), false);
    assert.equal(isSameListenerOrigin("https://example.com/api/health", 443), false);
    assert.equal(
      isSameListenerOrigin("https://example.com/api/health", 443, { requireLoopback: false }),
      true
    );
  });

  it("enforces WebDAV COPY != MOVE, short temp names, and TOCTOU re-check (#25648)", () => {
    const tmp1 = createShortWebdavTempName();
    const tmp2 = createShortWebdavTempName();
    assert.ok(tmp1.startsWith(WEBDAV_TEMP_PREFIX));
    assert.ok(tmp1.endsWith(".tmp"));
    assert.ok(tmp1.length < 32);
    assert.notEqual(tmp1, tmp2);
    assert.equal(createShortWebdavTempName(() => "abcdef012345"), ".nx-copy-abcdef012345.tmp");
    const sanitizedFallback = createShortWebdavTempName(() => "../../evil");
    assert.ok(!sanitizedFallback.includes(".."));

    const copyNewFile = evaluateWebdavCopyPlan({ sourceExists: true, destinationExists: false });
    assert.equal(copyNewFile.allowed, true);
    assert.equal(copyNewFile.status, 201);
    assert.equal(copyNewFile.deleteSource, false);
    assert.equal(copyNewFile.tempNameRequired, true);

    const replaceFile = evaluateWebdavCopyPlan({
      sourceExists: true,
      destinationExists: true,
      overwriteHeader: "T",
    });
    assert.equal(replaceFile.allowed, true);
    assert.equal(replaceFile.status, 204);
    assert.equal(replaceFile.deleteSource, false);

    const blockedOverwrite = evaluateWebdavCopyPlan({
      sourceExists: true,
      destinationExists: true,
      overwriteHeader: "F",
    });
    assert.equal(blockedOverwrite.allowed, false);
    assert.equal(blockedOverwrite.status, 412);

    const dirRefused = evaluateWebdavCopyPlan({
      sourceExists: true,
      destinationExists: true,
      destinationIsDirectory: true,
      overwriteHeader: "T",
    });
    assert.equal(dirRefused.allowed, false);
    assert.equal(dirRefused.status, 409);

    const vaultFail = evaluateWebdavCopyPlan({ sourceExists: true, vaultCheckPassed: false });
    assert.equal(vaultFail.allowed, false);
    assert.equal(vaultFail.status, 403);

    const selfCopy = evaluateWebdavCopyPlan({ sourceExists: true, samePath: true });
    assert.equal(selfCopy.allowed, false);
    assert.equal(selfCopy.status, 403);

    const raceLost = evaluateWebdavCopyCommit({
      initialPlan: copyNewFile,
      recheckedDestinationExists: true,
      overwriteHeader: "F",
    });
    assert.equal(raceLost.commit, false);
    assert.equal(raceLost.cleanupTemp, true);
    assert.equal(raceLost.status, 412);

    const vaultRace = evaluateWebdavCopyCommit({
      initialPlan: copyNewFile,
      recheckedDestinationExists: false,
      destVaultValid: false,
    });
    assert.equal(vaultRace.commit, false);
    assert.equal(vaultRace.status, 403);
  });
});

describe("Wave N10: dualLaneSwarmRouter (NXH-W9-01, NXH-W9-10, NXH-W9-12)", () => {
  const peerCatalog = [
    {
      id: "peer-000000000000000000000001",
      operatorId: "op-a",
      utilization: 0.25,
      capabilities: { shared_prefix_gqa: true, max_safe_kv_quant: "fp16", loop_k_pools: [1] },
    },
    {
      id: "peer-000000000000000000000002",
      operatorId: "op-b",
      engine: "llama.blood",
      bloodVersion: "0.0.30",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
      utilization: 0.3,
      capabilities: { shared_prefix_gqa: true, max_safe_kv_quant: "bf16", loop_k_pools: [1] },
    },
    {
      id: "peer-000000000000000000000003",
      operatorId: "op-c",
      engine: "llama.blood",
      bloodVersion: "0.0.28",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
      utilization: 0.15,
      capabilities: { shared_prefix_gqa: true, max_safe_kv_quant: "fp16" },
    },
    {
      id: "peer-000000000000000000000004",
      operatorId: "op-d",
      utilization: 0.2,
      capabilities: { shared_prefix_gqa: true, max_safe_kv_quant: "Q4_0" },
    },
    {
      id: "peer-000000000000000000000005",
      operatorId: "op-e",
      utilization: 0.2,
      capabilities: { shared_prefix_gqa: false, max_safe_kv_quant: "fp16", helper_degraded: true },
    },
    {
      id: "peer-000000000000000000000006",
      operatorId: "op-f",
      utilization: 0.2,
      capabilities: { shared_prefix_gqa: false, max_safe_kv_quant: "fp16" },
    },
  ];

  it("defaults fast_single_chat ON, shared_prefix swarm OFF, and autoOffload OFF", () => {
    assert.equal(DEFAULT_DUAL_LANE_CONFIG.fastSingleChatEnabled, true);
    assert.equal(DEFAULT_DUAL_LANE_CONFIG.sharedPrefixSwarmEnabled, false);
    assert.equal(DEFAULT_DUAL_LANE_CONFIG.autoOffloadEnabled, false);
    assert.equal(MIN_SAFE_BLOOD_VERSION, "0.0.30");
    assert.deepEqual([...SWARM_SUPPORTED_TASKS], [
      "web_browse",
      "web_crawl",
      "video_analysis",
      "transcript_pull",
      "research",
    ]);

    const solo = routeDualLaneRequest({ workload: "chat" }, peerCatalog);
    assert.equal(solo.ok, true);
    assert.equal(solo.lane, DUAL_LANE_FAST_SINGLE_CHAT);
    assert.equal(solo.ccr1.interruptsForeground, false);

    const swarmBlocked = routeDualLaneRequest(
      {
        requestedLane: DUAL_LANE_SHARED_PREFIX_SWARM,
        agentCount: 8,
        taskType: "web_crawl",
        modelParamsB: 4,
      },
      peerCatalog
    );
    assert.equal(swarmBlocked.ok, false);
    assert.equal(swarmBlocked.status, 403);
    assert.equal(swarmBlocked.reason, "swarm_lane_disabled");
  });

  it("enforces llama.blood >= 0.0.30 (rejects <= 0.0.28 GHSAs), loopback auth, and .Net seal", () => {
    assert.deepEqual(parseSemverTriple("v0.0.30"), {
      major: 0,
      minor: 0,
      patch: 30,
      hasPrerelease: false,
    });
    assert.equal(parseSemverTriple("bad"), null);

    const v28 = evaluateLlamaBloodPeerEligibility({
      engine: "llama.blood",
      bloodVersion: "0.0.28",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
    });
    assert.equal(v28.eligible, false);
    assert.ok(v28.reasons.includes("blood_version_ghsa_vulnerable_le_0_0_28"));

    const v29 = evaluateLlamaBloodPeerEligibility({
      engine: "llama.blood",
      bloodVersion: "0.0.29",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
    });
    assert.equal(v29.eligible, false);
    assert.ok(v29.reasons.includes("blood_version_below_0_0_30"));

    const rc = evaluateLlamaBloodPeerEligibility({
      engine: "llama.blood",
      bloodVersion: "0.0.30-rc1",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
    });
    assert.equal(rc.eligible, false);
    assert.ok(rc.reasons.includes("blood_version_prerelease_unverified"));

    const noAuthNoSeal = evaluateLlamaBloodPeerEligibility({
      engine: "llama.blood",
      bloodVersion: "0.0.30",
      loopbackAuthEnabled: false,
      dotnetSealValid: false,
    });
    assert.equal(noAuthNoSeal.eligible, false);
    assert.ok(noAuthNoSeal.reasons.includes("loopback_auth_required"));
    assert.ok(noAuthNoSeal.reasons.includes("dotnet_seal_invalid"));

    const good = evaluateLlamaBloodPeerEligibility({
      engine: "llama.blood",
      bloodVersion: "0.0.30",
      loopbackAuthEnabled: true,
      dotnetSealValid: true,
    });
    assert.equal(good.eligible, true);
    assert.equal(good.reasons.length, 0);
  });

  it("blocks non-QAT Q4_0 and helper-degraded peers on exact-quote 100K-1M RAG", () => {
    const rag = routeDualLaneRequest(
      { workload: "100k_1m_rag", requireExactQuotes: true },
      peerCatalog
    );
    assert.equal(rag.ok, true);
    const eligibleIds = rag.eligiblePeers.map((e) => e.id);
    assert.ok(!eligibleIds.includes("peer-000000000000000000000003"));
    assert.ok(!eligibleIds.includes("peer-000000000000000000000004"));
    assert.ok(!eligibleIds.includes("peer-000000000000000000000005"));
    assert.ok(eligibleIds.includes("peer-000000000000000000000001"));
    assert.ok(eligibleIds.includes("peer-000000000000000000000002"));

    const rejectedMap = new Map(rag.rejectedPeers.map((r) => [r.id, r.reasons]));
    assert.ok(
      rejectedMap
        .get("peer-000000000000000000000004")
        .includes("non_qat_q4_0_rejected_for_exact_quotes")
    );
    assert.ok(
      rejectedMap
        .get("peer-000000000000000000000005")
        .includes("helper_degraded_rejected_for_exact_quotes")
    );
    assert.ok(
      rejectedMap
        .get("peer-000000000000000000000003")
        .includes("blood_version_ghsa_vulnerable_le_0_0_28")
    );
  });

  it("validates swarm bounds (4..64 agents, 3B-8B, supported tasks) and M/G/1 rho >= 0.8 load-shed", () => {
    const shedReq = evaluateMg1LoadShed({ utilizationRho: 0.85, meanServiceTimeSec: 1.0 });
    assert.equal(shedReq.shed, true);
    assert.equal(shedReq.status, 429);
    assert.ok(shedReq.retryAfterS >= 1 && shedReq.retryAfterS <= 60);

    const routedShed = routeDualLaneRequest({ utilizationRho: 0.8 }, peerCatalog);
    assert.equal(routedShed.ok, false);
    assert.equal(routedShed.status, 429);
    assert.ok(routedShed.retryAfterS >= 1);

    const allPeersHot = routeDualLaneRequest(
      { workload: "chat" },
      [
        {
          id: "hot-1",
          operatorId: "op-a",
          utilization: 0.91,
          capabilities: { max_safe_kv_quant: "fp16" },
        },
      ]
    );
    assert.equal(allPeersHot.ok, false);
    assert.equal(allPeersHot.status, 429);
    assert.ok(allPeersHot.retryAfterS >= 1);

    const swarmOk = routeDualLaneRequest(
      {
        requestedLane: DUAL_LANE_SHARED_PREFIX_SWARM,
        agentCount: 16,
        taskType: "transcript_pull",
        modelParamsB: 4,
      },
      peerCatalog,
      { sharedPrefixSwarmEnabled: true }
    );
    assert.equal(swarmOk.ok, true);
    assert.equal(swarmOk.lane, DUAL_LANE_SHARED_PREFIX_SWARM);
    assert.ok(swarmOk.eligiblePeers.every((p) => p.peer.capabilities.shared_prefix_gqa === true));

    const badAgents = routeDualLaneRequest(
      {
        requestedLane: DUAL_LANE_SHARED_PREFIX_SWARM,
        agentCount: 2,
        taskType: "web_browse",
        modelParamsB: 4,
      },
      peerCatalog,
      { sharedPrefixSwarmEnabled: true }
    );
    assert.equal(badAgents.status, 400);

    const badParams = routeDualLaneRequest(
      {
        requestedLane: DUAL_LANE_SHARED_PREFIX_SWARM,
        agentCount: 8,
        taskType: "research",
        modelParamsB: 32,
      },
      peerCatalog,
      { sharedPrefixSwarmEnabled: true }
    );
    assert.equal(badParams.status, 400);
  });

  it("gates NXH-W9-12 auto-offload on opt-in flag, threshold, FLM-05, and T_total speedup", () => {
    const offDefault = shouldAutoOffloadToSwarm({
      sharedPrefixSwarmEnabled: true,
      parallelizableSubtasks: 8,
      taskType: "video_analysis",
      modelParamsB: 4,
      estimatedSingleChatTotalMs: 20_000,
      estimatedSwarmTotalMs: 6_000,
      freeOsRamMiB: 4_096,
    });
    assert.equal(offDefault.offload, false);
    assert.equal(offDefault.reason, "auto_offload_disabled");

    const slowerSwarm = shouldAutoOffloadToSwarm({
      autoOffloadEnabled: true,
      sharedPrefixSwarmEnabled: true,
      parallelizableSubtasks: 8,
      taskType: "video_analysis",
      modelParamsB: 4,
      estimatedSingleChatTotalMs: 5_000,
      estimatedSwarmTotalMs: 7_500,
      freeOsRamMiB: 4_096,
    });
    assert.equal(slowerSwarm.offload, false);
    assert.equal(slowerSwarm.reason, "swarm_not_faster_than_single_chat");

    const lowRam = shouldAutoOffloadToSwarm({
      autoOffloadEnabled: true,
      sharedPrefixSwarmEnabled: true,
      parallelizableSubtasks: 8,
      taskType: "web_browse",
      modelParamsB: 4,
      estimatedSingleChatTotalMs: 12_000,
      estimatedSwarmTotalMs: 4_000,
      freeOsRamMiB: 512,
    });
    assert.equal(lowRam.offload, false);
    assert.equal(lowRam.reason, "flm05_free_ram_below_floor");

    const triggered = routeDualLaneRequest(
      {
        parallelizableSubtasks: 8,
        agentCount: 8,
        taskType: "web_browse",
        modelParamsB: 7,
        estimatedSingleChatTotalMs: 16_000,
        estimatedSwarmTotalMs: 4_000,
        freeOsRamMiB: 8_192,
      },
      peerCatalog,
      { sharedPrefixSwarmEnabled: true, autoOffloadEnabled: true }
    );
    assert.equal(triggered.ok, true);
    assert.equal(triggered.lane, DUAL_LANE_SHARED_PREFIX_SWARM);
    assert.equal(triggered.autoOffload.offload, true);
    assert.equal(triggered.autoOffload.speedupRatio, 4);
    assert.equal(triggered.reason, "auto_offloaded_to_swarm");
  });

  it("reuses deduplicateNexusCatalog peer counts and HHI concentration guard", () => {
    const dedup = deduplicateDualLanePeers(
      [peerCatalog[0], peerCatalog[0], peerCatalog[1]],
      {
        blockedPeerIds: new Set([peerCatalog[1].id]),
        modelsPayload: {
          data: [
            { id: "nexus/qwen-4b", p2p: { peer_id: peerCatalog[0].id, tier: "edge" } },
            { id: "nexus/qwen-4b", p2p: { peer_id: peerCatalog[1].id, tier: "edge" } },
          ],
        },
      }
    );
    assert.equal(dedup.rawPeerCount, 3);
    assert.equal(dedup.deduplicatedPeerCount, 2);
    assert.equal(dedup.duplicateEntriesCollapsed, 1);
    assert.equal(dedup.blockedPeerCount, 1);
    assert.equal(dedup.eligiblePeerCount, 1);
    assert.equal(dedup.catalogModels.length, 1);
    assert.equal(dedup.catalogModels[0].nexus.peer_count, 2);
    assert.equal(dedup.catalogModels[0].nexus.blocked_peer_count, 1);
    assert.equal(dedup.catalogModels[0].nexus.eligible_peer_count, 1);

    const mono = evaluateDualLaneHhi([
      { operatorId: "whale" },
      { operatorId: "whale" },
      { operatorId: "small" },
    ]);
    assert.equal(mono.status, "critical_concentration");
    assert.equal(mono.alert, true);

    const diverse = evaluateDualLaneHhi(
      Array.from({ length: 8 }, (_, i) => ({ operatorId: `op-${i}` }))
    );
    assert.equal(diverse.status, "competitive");
    assert.equal(diverse.alert, false);
  });

  it("keeps zero quarantined KV-helper references and NXR-26 core strictly < 255,000 B", () => {
    for (const rel of [
      "src/lib/nexus/upstreamSyncN10.mjs",
      "src/lib/nexus/dualLaneSwarmRouter.mjs",
    ]) {
      const src = fs.readFileSync(path.join(routerRoot, rel), "utf8");
      assert.ok(!/kvbits/i.test(src), `${rel} must contain zero quarantined KV-helper references`);
    }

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
