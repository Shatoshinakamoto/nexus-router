import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  HYBRID_LAYOUT_MODES,
  MG1_CS2_DEFAULT,
  MIN_FREE_OS_RAM_MIB,
  NVME_MIN_WRITE_BUFFER_GIB,
  PAGINATION_MAX_LIMIT,
  PAGINATION_MAX_OFFSET,
  PHYSICS_TELEMETRY_SCHEMA,
  PeerModerationStore,
  RHO_LOAD_SHED_THRESHOLD,
  WAIT_DAG_MAX_PARALLEL_TIMERS,
  WAIT_DAG_MAX_TIMER_SECS,
  WAIT_STATE_SCHEMA,
  buildHybridDashboardViewModel,
  clampPagination,
  deduplicateNexusCatalog,
  detectOllamaReplyFramingAndFetchEnvelope,
  evaluatePhysicsTelemetry,
  normalizeBufferedSseToolArguments,
  planWaitDag,
  preserveVerifiedUsdCostAndReasoning,
  redactFineGrainedSecrets,
  selectComboStepAccount,
  truncatePromptPreserveSurrogatesAndSystem,
  validateWaitTimer,
} from "../../open-sse/nexus/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");
const contractsPath = path.resolve(
  routerRoot,
  "../../docs/standards/fixtures/cross-language-contracts-v1.json"
);
const contracts = JSON.parse(fs.readFileSync(contractsPath, "utf8"));

const makePubPeer = (n) => `peer-${n.toString(16).padStart(24, "0")}`;

describe("Batch 1: OmniRoute v3.8.56->v3.8.58 & 9router v0.6.3->v0.6.13 clean-room sync", () => {
  it("normalizeBufferedSseToolArguments preserves object args without double-stringifying or dropping keys (#25211)", () => {
    const input = {
      role: "assistant",
      thought_signature: "sig-keep",
      tool_calls: [
        {
          index: 0,
          id: "call_1",
          type: "function",
          function: {
            name: "lookup",
            arguments: { query: "nexus", limit: 5, nested: { ok: true, count: 0 }, flag: false },
          },
        },
        {
          index: 1,
          id: "call_2",
          type: "function",
          function: {
            name: "double_encoded",
            arguments: JSON.stringify(JSON.stringify({ city: "NYC", units: "metric" })),
          },
        },
        {
          index: 2,
          id: "call_3",
          type: "function",
          function: {
            name: "partial_fragment",
            arguments: '{"partial":',
          },
        },
        {
          index: 3,
          id: "call_4",
          type: "function",
          function: {
            name: "quoted_scalar",
            arguments: '"keep-quotes"',
          },
        },
      ],
    };
    const snapshot = structuredClone(input);
    const out = normalizeBufferedSseToolArguments(input);

    assert.deepEqual(input, snapshot);
    assert.equal(out.thought_signature, "sig-keep");
    assert.equal(typeof out.tool_calls[0].function.arguments, "object");
    assert.deepEqual(out.tool_calls[0].function.arguments, {
      query: "nexus",
      limit: 5,
      nested: { ok: true, count: 0 },
      flag: false,
    });
    assert.notEqual(out.tool_calls[0].function.arguments, input.tool_calls[0].function.arguments);
    assert.deepEqual(out.tool_calls[1].function.arguments, { city: "NYC", units: "metric" });
    assert.equal(out.tool_calls[2].function.arguments, '{"partial":');
    assert.equal(out.tool_calls[3].function.arguments, '"keep-quotes"');

    // Top-level object arguments helper
    const top = normalizeBufferedSseToolArguments({ id: "x", arguments: { a: 1, b: null } });
    assert.deepEqual(top, { id: "x", arguments: { a: 1, b: null } });
  });

  it("preserveVerifiedUsdCostAndReasoning preserves verified USD cost and maps thinking -> reasoning_content (#25206, #25214)", () => {
    const env = {
      id: "resp_01",
      usage: { input_tokens: 120, output_tokens: 45, cost_usd: 0.0042, cost_verified: true, cost_source: "provider_invoice" },
      input: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello!", thinking: "Step 1: greet." },
      ],
      messages: [
        { role: "assistant", content: "Done.", thinking: "Already reasoned.", reasoning_content: "Kept." },
      ],
      choices: [
        { index: 0, message: { role: "assistant", content: "OK", thinking: "Internal note." } },
      ],
    };
    const snapshot = structuredClone(env);
    const out = preserveVerifiedUsdCostAndReasoning(env);

    assert.deepEqual(env, snapshot);
    assert.equal(out.verified_cost_usd, 0.0042);
    assert.equal(out.cost_metadata.amount_usd, 0.0042);
    assert.equal(out.cost_metadata.currency, "USD");
    assert.equal(out.cost_metadata.verified, true);
    assert.equal(out.cost_metadata.source, "provider_invoice");
    assert.equal(out.usage.cost_usd, 0.0042);
    assert.equal(out.input[1].reasoning_content, "Step 1: greet.");
    assert.equal("thinking" in out.input[1], false);
    assert.equal(out.messages[0].reasoning_content, "Kept.");
    assert.equal(out.choices[0].message.reasoning_content, "Internal note.");

    // Explicitly unverified or negative cost must never be marked verified.
    const unverified = preserveVerifiedUsdCostAndReasoning({
      usage: { cost_usd: 0.01, cost_verified: false },
    });
    assert.equal(unverified.cost_metadata.verified, false);
    assert.equal(unverified.verified_cost_usd, null);

    const negative = preserveVerifiedUsdCostAndReasoning({
      verified_cost_usd: -1.5,
      usage: { cost_usd: Number.NaN, cost_verified: true },
    });
    assert.equal(negative.verified_cost_usd, null);
    assert.equal(negative.cost_metadata, undefined);
  });

  it("detectOllamaReplyFramingAndFetchEnvelope handles OpenAI JSON/SSE & MIME-independent Ollama envelopes (9router #00cc8025ab0e, #58658ba12e47)", () => {
    const oaiJson = JSON.stringify({
      id: "chatcmpl-1",
      choices: [{ index: 0, message: { role: "assistant", content: "PONG" } }],
    });
    const r1 = detectOllamaReplyFramingAndFetchEnvelope(oaiJson, "text/plain");
    assert.equal(r1.framing, "openai_json");
    assert.equal(r1.isOpenAi, true);
    assert.equal(r1.isSse, false);
    assert.equal(r1.effectiveContentType, "application/json");

    const oaiSse = [
      'data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    const r2 = detectOllamaReplyFramingAndFetchEnvelope(oaiSse, "");
    assert.equal(r2.framing, "openai_sse");
    assert.equal(r2.isOpenAi, true);
    assert.equal(r2.isSse, true);
    assert.equal(r2.done, true);
    assert.equal(r2.effectiveContentType, "text/event-stream");
    assert.equal(r2.events.length, 1);

    const ollamaJson = Buffer.from(
      JSON.stringify({ model: "qwen2.5:7b", message: { role: "assistant", content: "yo" }, done: true }),
      "utf8"
    );
    const r3 = detectOllamaReplyFramingAndFetchEnvelope(ollamaJson, "application/octet-stream");
    assert.equal(r3.framing, "ollama_json");
    assert.equal(r3.isOllama, true);
    assert.equal(r3.done, true);

    const ollamaNdjson = [
      JSON.stringify({ model: "qwen2.5:7b", message: { role: "assistant", content: "A" }, done: false }),
      JSON.stringify({ model: "qwen2.5:7b", message: { role: "assistant", content: "B" }, done: true }),
    ].join("\n");
    const r4 = detectOllamaReplyFramingAndFetchEnvelope(ollamaNdjson, "text/plain");
    assert.equal(r4.framing, "ollama_ndjson");
    assert.equal(r4.isOllama, true);
    assert.equal(r4.done, true);
    assert.equal(r4.parsed.length, 2);

    const tags = detectOllamaReplyFramingAndFetchEnvelope({ models: [{ name: "llama3:8b" }] }, "text/plain");
    assert.equal(tags.framing, "ollama_json");
    assert.equal(tags.isOllama, true);
  });

  it("selectComboStepAccount prefers idle slot and strictly enforces provider ownership (#25239, #25237)", () => {
    const nowMs = 1_700_000_000_000;
    const accounts = [
      { id: "other-idle", provider: "anthropic", inFlight: 0, status: "idle" },
      { id: "oai-cool-long", provider: "openai", cooldownUntilMs: nowMs + 60_000, inFlight: 0 },
      { id: "oai-cool-short", provider: "openai", cooldownUntilMs: nowMs + 5_000, inFlight: 0 },
      { id: "oai-idle", provider: "openai", inFlight: 0, status: "idle", priority: 10 },
      { id: "oai-disabled", provider: "openai", inFlight: 0, disabled: true },
    ];

    const pick1 = selectComboStepAccount({ provider: "openai", nowMs }, accounts);
    assert.equal(pick1.status, "ready");
    assert.equal(pick1.id, "oai-idle");
    assert.equal(pick1.waitedMs, 0);

    // Without idle slot, waits on shortest cooldown OWNED by step.provider (never steals anthropic idle slot).
    const pick2 = selectComboStepAccount(
      { provider: "openai", nowMs },
      accounts.filter((a) => a.id !== "oai-idle")
    );
    assert.equal(pick2.status, "cooldown");
    assert.equal(pick2.id, "oai-cool-short");
    assert.equal(pick2.waitedMs, 5_000);

    // Unknown provider returns unavailable (strict ownership, never cross-binds).
    const pick3 = selectComboStepAccount({ provider: "gemini", nowMs }, accounts);
    assert.equal(pick3.status, "unavailable");
    assert.equal(pick3.account, null);
    assert.equal(pick3.reason, "no_account_for_provider");
  });

  it("truncatePromptPreserveSurrogatesAndSystem keeps distinct system blocks and never splits emoji (#25209)", () => {
    const messages = [
      { role: "system", content: "SYS-A" },
      { role: "system", content: "SYS-A" },
      { role: "system", content: "SYS-B" },
      { role: "user", content: "old msg 1" },
      { role: "assistant", content: "hi🚀end" },
    ];
    // SYS-A (5) + SYS-B (5) = 10; remaining = 5 -> "hi🚀e" is length 5, length 3 is "hi" + high surrogate split!
    const cutAtSplit = truncatePromptPreserveSurrogatesAndSystem(messages, 13);
    assert.deepEqual(
      cutAtSplit.map((m) => m.role),
      ["system", "system", "assistant"]
    );
    assert.equal(cutAtSplit[0].content, "SYS-A");
    assert.equal(cutAtSplit[1].content, "SYS-B");
    assert.equal(cutAtSplit[2].content, "hi");
    // Ensure zero lone UTF-16 surrogates anywhere in output.
    for (const m of cutAtSplit) {
      assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(m.content), false);
    }

    // Even when system blocks exceed budget, both distinct blocks survive safely within budget.
    const tight = truncatePromptPreserveSurrogatesAndSystem(
      [
        { role: "system", content: "123456🚀" },
        { role: "system", content: "abcdef🚀" },
      ],
      14
    );
    assert.equal(tight.length, 2);
    const totalLen = tight.reduce((s, m) => s + m.content.length, 0);
    assert.ok(totalLen <= 14);
    for (const m of tight) {
      assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(m.content), false);
    }

    assert.throws(() => truncatePromptPreserveSurrogatesAndSystem(messages, -1), RangeError);
  });

  it("redactFineGrainedSecrets scrubs github_pat_* and secret-prefixed env vars without leaking values (#25245)", () => {
    const fakeFinePat = "github_" + "pat_" + "11ABCDEFG_" + "x9y8z7w6v5u4t3s2r1";
    const fakeClassic = "gh" + "p_" + "A".repeat(24);
    const fakeSecretVal = "super_" + "sensitive_" + "9988";
    const line = `tok=${fakeFinePat} old=${fakeClassic} SECRET_SIGNING_KEY="${fakeSecretVal}" API_KEY_MAIN=val123 {"MY_APP_TOKEN": "tok-abc", "ok": "visible"}`;
    const redacted = redactFineGrainedSecrets(line);

    assert.equal(redacted.includes(fakeFinePat), false);
    assert.equal(redacted.includes(fakeClassic), false);
    assert.equal(redacted.includes(fakeSecretVal), false);
    assert.equal(redacted.includes("val123"), false);
    assert.equal(redacted.includes("tok-abc"), false);
    assert.ok(redacted.includes("SECRET_SIGNING_KEY=[REDACTED]"));
    assert.ok(redacted.includes("API_KEY_MAIN=[REDACTED]"));
    assert.ok(redacted.includes('"MY_APP_TOKEN": "[REDACTED]"'));
    assert.ok(redacted.includes('"ok": "visible"'));
    assert.equal(redactFineGrainedSecrets(null), "");
  });

  it("clampPagination enforces maxLimit=500 and maxOffset=100_000 (#25207, CWE-400)", () => {
    assert.equal(PAGINATION_MAX_LIMIT, 500);
    assert.equal(PAGINATION_MAX_OFFSET, 100_000);
    assert.deepEqual(clampPagination(999_999, 999_999_999), { limit: 500, offset: 100_000 });
    assert.deepEqual(clampPagination(-10, -5), { limit: 1, offset: 0 });
    assert.deepEqual(clampPagination(0, Number.NaN), { limit: 1, offset: 0 });
    assert.deepEqual(clampPagination(undefined, undefined), { limit: 50, offset: 0 });
    assert.deepEqual(clampPagination(25, 400), { limit: 25, offset: 400 });
    assert.deepEqual(clampPagination(900, 200_000, { maxLimit: 10_000, maxOffset: 999_999 }), {
      limit: 500,
      offset: 100_000,
    });
  });
});

describe("Batch 2: NXR-38..42 WaitDAG v2, Black-Hole v7.1 Physics & Hybrid GUI View-Model", () => {
  it("matches all canonical cross-language-contracts-v1.json wait_state_v1 vectors", () => {
    const spec = contracts.wait_state_v1;
    assert.equal(WAIT_STATE_SCHEMA, spec.schema);
    assert.equal(WAIT_DAG_MAX_TIMER_SECS, spec.max_timer_secs);
    assert.equal(WAIT_DAG_MAX_PARALLEL_TIMERS, spec.max_parallel_timers);

    const beforeWake = planWaitDag(spec.valid_parallel_case);
    assert.equal(beforeWake.ok, true);
    assert.equal(beforeWake.selected_subtask_id, spec.valid_parallel_case.expected_selected_subtask_id);
    assert.equal(beforeWake.skipped_interrupting, spec.valid_parallel_case.expected_skipped_interrupting);
    assert.equal(beforeWake.active_timer_count, 2);

    const afterWake = planWaitDag(spec.valid_parallel_case, {
      wakeEvent: spec.valid_parallel_case.early_wake_event,
    });
    assert.equal(afterWake.ok, true);
    assert.equal(afterWake.selected_subtask_id, spec.valid_parallel_case.expected_selected_after_wake);
    assert.equal(afterWake.skipped_interrupting, spec.valid_parallel_case.expected_skipped_interrupting);
    assert.equal(afterWake.active_timer_count, 1);
    assert.deepEqual(afterWake.woken_timer_ids, ["t-ci-build"]);

    // Negative vectors directly from shared fixture
    const negOver = spec.negative_cases.find((c) => c.id === "timer_over_15m_cap");
    assert.equal(validateWaitTimer(negOver.timer).error, negOver.expected_error);
    assert.equal(planWaitDag({ timers: [negOver.timer], subtasks: [] }).error, negOver.expected_error);

    const negZero = spec.negative_cases.find((c) => c.id === "timer_zero_duration");
    assert.equal(validateWaitTimer(negZero.timer).error, negZero.expected_error);
    assert.equal(planWaitDag({ timers: [negZero.timer], subtasks: [] }).error, negZero.expected_error);

    const negMany = spec.negative_cases.find((c) => c.id === "too_many_parallel_timers");
    const manyTimers = Array.from({ length: negMany.active_timer_count }, (_, i) => ({
      timer_id: `t-${i}`,
      duration_secs: 60,
      remaining_secs: 60,
      wake_on: [],
      active: true,
    }));
    assert.equal(planWaitDag({ timers: manyTimers, subtasks: [] }).error, negMany.expected_error);

    const negFg = spec.negative_cases.find((c) => c.id === "interrupting_only_skipped");
    const fgRes = planWaitDag({ timers: [], subtasks: negFg.subtasks });
    assert.equal(fgRes.ok, true);
    assert.equal(fgRes.selected_subtask_id, negFg.expected_selected_subtask_id);
    assert.equal(fgRes.skipped_interrupting, negFg.expected_skipped_interrupting);
  });

  it("matches all canonical cross-language-contracts-v1.json physics_telemetry_v1 vectors plus HHI & Retry-After", () => {
    const spec = contracts.physics_telemetry_v1;
    assert.equal(PHYSICS_TELEMETRY_SCHEMA, spec.schema);
    assert.equal(MG1_CS2_DEFAULT, spec.mg1_cs2_default);
    assert.equal(RHO_LOAD_SHED_THRESHOLD, spec.rho_load_shed_threshold);
    assert.equal(MIN_FREE_OS_RAM_MIB, spec.min_free_os_ram_mib);
    assert.equal(NVME_MIN_WRITE_BUFFER_GIB, spec.nvme_min_write_buffer_gib);

    const healthy = evaluatePhysicsTelemetry({
      ...spec.healthy_case,
      operator_shares: [10, 10, 10, 10, 10, 10, 10, 10],
    });
    assert.equal(healthy.total_kv_bytes, spec.healthy_case.expected_total_kv_bytes);
    assert.equal(healthy.load_shed_429, spec.healthy_case.expected_load_shed_429);
    assert.equal(healthy.retry_after_seconds, 0);
    assert.equal(healthy.flm05_paused, spec.healthy_case.expected_flm05_paused);
    assert.equal(healthy.k_pool_homogeneous, spec.healthy_case.expected_k_pool_homogeneous);
    assert.equal(healthy.hhi.alert, false);
    assert.equal(healthy.healthy, true);

    const negShed = spec.negative_cases.find((c) => c.id === "mg1_saturation_knee_shed");
    const shedRes = evaluatePhysicsTelemetry({ utilization_rho: negShed.utilization_rho });
    assert.equal(shedRes.load_shed_429, negShed.expected_load_shed_429);
    assert.ok(shedRes.retry_after_seconds >= 1);
    assert.equal(shedRes.healthy, false);

    const negRam = spec.negative_cases.find((c) => c.id === "flm05_ram_floor_breach");
    assert.equal(
      evaluatePhysicsTelemetry({ utilization_rho: 0.4, free_os_ram_mib: negRam.free_os_ram_mib }).flm05_paused,
      negRam.expected_flm05_paused
    );

    const negPool = spec.negative_cases.find((c) => c.id === "dory2_mixed_k_pool_rejected");
    assert.equal(
      evaluatePhysicsTelemetry({ utilization_rho: 0.4, loop_counts_in_batch: negPool.loop_counts_in_batch })
        .k_pool_homogeneous,
      negPool.expected_k_pool_homogeneous
    );

    const negNvme = spec.negative_cases.find((c) => c.id === "nvme_buffer_below_16gib");
    assert.equal(
      evaluatePhysicsTelemetry({ utilization_rho: 0.4, nvme_free_gib: negNvme.nvme_free_gib }).nvme_throttle,
      negNvme.expected_nvme_throttle
    );

    // Concentrated operator shares trigger HHI alert.
    const conc = evaluatePhysicsTelemetry({ utilization_rho: 0.5, operator_shares: [80, 10, 10] });
    assert.equal(conc.hhi.alert, true);
    assert.equal(conc.hhi.status, "critical_concentration");
    assert.equal(conc.healthy, false);
  });

  it("buildHybridDashboardViewModel composes layouts, dedup badges, moderation, WaitDAG lanes & 0-wallet DualLedger", () => {
    const store = new PeerModerationStore();
    store.block("tenant-1", makePubPeer(1));
    store.block("tenant-1", "f".repeat(40)); // admin ID must never leak into X-P2P-Exclude-Peers header
    store.pin("tenant-1", makePubPeer(2));

    const catalog = deduplicateNexusCatalog(
      {
        data: [
          { id: "qwen2.5:7b", p2p: { peer_id: makePubPeer(1), tier: "edge", engine: "ollama", trust: "public", price_micro_usd: 0, score: 65 } },
          { id: "qwen2.5:7b", p2p: { peer_id: makePubPeer(2), tier: "mid", engine: "nexus-native", trust: "trusted", price_micro_usd: 0, score: 80 } },
        ],
      },
      { blockedPeerIds: store.blockedSet("tenant-1") }
    );

    const vm = buildHybridDashboardViewModel({
      layout: "universal-hybrid",
      theme: "dark",
      catalog,
      moderation: { store, tenantId: "tenant-1" },
      wait_state: contracts.wait_state_v1.valid_parallel_case,
      physics: contracts.physics_telemetry_v1.healthy_case,
    });

    assert.deepEqual(vm.supported_layouts, HYBRID_LAYOUT_MODES);
    assert.equal(vm.layout, "universal-hybrid");
    assert.equal(vm.restored_9router_strip_visible, true);
    assert.equal(vm.ccr1.focusInterrupt, false);
    assert.equal(vm.model_badges[0].model_id, "nexus/qwen2.5:7b");
    assert.equal(vm.model_badges[0].badge, "[1 peer · 1 blocked]");
    assert.equal(vm.moderation.exclude_header, makePubPeer(1));
    assert.equal(vm.wait_dag.ok, true);
    assert.equal(vm.wait_dag.lanes.length, 2);
    assert.equal(vm.wait_dag.selected_subtask_id, "sub-ready-docs");
    assert.equal(vm.dual_ledger.free_by_default, true);
    assert.equal(vm.dual_ledger.wallet_connected, false);
    assert.equal(vm.dual_ledger.wallet_count, 0);
    assert.equal(vm.dual_ledger.mode, "free_only");
    assert.equal(vm.dual_ledger.max_price_micro_usd, 0);
    assert.equal(vm.physics.healthy, true);

    const omni = buildHybridDashboardViewModel({ layout: "omniroute", theme: "light" });
    assert.equal(omni.layout, "omniroute");
    assert.equal(omni.restored_9router_strip_visible, false);

    const nine = buildHybridDashboardViewModel({ layout: "9router", theme: "light" });
    assert.equal(nine.layout, "9router");
    assert.equal(nine.accent_hex, "#e56a4a");
    assert.equal(nine.restored_9router_strip_visible, true);
  });

  it("keeps docs/nexus-router-llms.txt under 2 KiB and documents upstream sync ledger", () => {
    const llms = fs.readFileSync(path.join(routerRoot, "docs", "nexus-router-llms.txt"));
    assert.ok(llms.length < 2048, `llms.txt must be < 2048 bytes, got ${llms.length}`);
    const ledger = fs.readFileSync(path.join(routerRoot, "docs", "UPSTREAM-SYNC-LEDGER.md"), "utf8");
    assert.ok(ledger.includes("v3.8.56 -> v3.8.58"));
    assert.ok(ledger.includes("v0.6.3 -> v0.6.13"));
  });
});
