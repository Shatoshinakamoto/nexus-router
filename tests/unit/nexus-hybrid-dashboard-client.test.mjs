import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createNexusRouterServer } from "../../open-sse/nexus/index.js";
import {
  HYBRID_ROUTE_PATHS,
  LAYOUT_PRESETS,
  LAYOUT_PRESET_IDS,
  MAX_PLAN_BODY_BYTES,
  SAFE_ERROR_MESSAGES,
  WAIT_DAG_MAX_TIMERS,
  assertLoopbackBaseUrl,
  buildGovernanceEvaluateRequest,
  buildLoopbackRouteUrl,
  buildPhysicsTelemetryRequest,
  buildWaitDagPlanRequest,
  getLayoutPreset,
  isLayoutPresetId,
  listLayoutPresets,
  mapSafeClientError,
  requestGovernanceEvaluate,
  requestPhysicsTelemetry,
  requestWaitDagPlan,
  validateGovernanceEvaluateResponse,
  validatePhysicsTelemetryResponse,
  validateWaitDagPlanResponse,
} from "../../src/lib/nexus/index.mjs";
import {
  STUDIO_LAYOUTS,
  THEME_LAYOUT_PALETTES,
} from "../../src/shared/components/NexusHybridStudioViewModel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

const testLoopToken = ["nx", "w8", "b1", "loopback", "key"].join("-");

describe("NXH-W8-05: hybridDashboardClient loopback guard (CWE-918)", () => {
  it("accepts only canonical loopback origins and allowlisted routes", () => {
    for (const valid of [
      "http://127.0.0.1:20128",
      "http://127.0.0.1:20128/",
      "https://localhost:8443",
      "http://[::1]:20128",
    ]) {
      const checked = assertLoopbackBaseUrl(valid);
      assert.equal(checked.ok, true, `expected valid loopback URL: ${valid}`);
      assert.ok(checked.origin && !checked.origin.endsWith("/"));
    }

    const built = buildLoopbackRouteUrl("http://127.0.0.1:20128", HYBRID_ROUTE_PATHS.physics);
    assert.equal(built.ok, true);
    assert.equal(built.url, "http://127.0.0.1:20128/v1/nexus/telemetry/physics");

    for (const badRoute of ["/v1/chat/completions", "/../../etc/passwd", "http://evil.test"]) {
      const res = buildLoopbackRouteUrl("http://127.0.0.1:20128", badRoute);
      assert.equal(res.ok, false);
      assert.equal(res.error.code, "invalid_route");
    }
  });

  it("rejects non-loopback hosts, userinfo, non-http schemes, path prefixes, and IP obfuscations", () => {
    const rejected = [
      "",
      null,
      "http://example.com:20128",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1:20128",
      "http://0.0.0.0:20128",
      "http://127.0.0.2:20128",
      "http://127.1:20128",
      "http://2130706433:20128",
      "http://0x7f000001:20128",
      "http://localhost.attacker.test:20128",
      "http://[::ffff:127.0.0.1]:20128",
      "http://user:pass@127.0.0.1:20128",
      "http://127.0.0.1:20128/prefix",
      "http://127.0.0.1:20128?q=1",
      "http://127.0.0.1:20128#frag",
      "http://127.0.0.1:0",
      "http://127.0.0.1:080",
      "http://127.0.0.1:70000",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ];
    for (const candidate of rejected) {
      const checked = assertLoopbackBaseUrl(candidate);
      assert.equal(checked.ok, false, `must reject URL: ${String(candidate)}`);
      assert.equal(checked.error.code, "invalid_loopback_url");
    }
  });
});

describe("NXH-W8-05: request builders & strict response validators", () => {
  it("validates physics telemetry request bounds and response consistency", () => {
    const okReq = buildPhysicsTelemetryRequest({
      utilization_rho: 0.42,
      free_os_ram_mib: 2048,
      nvme_free_gib: 32,
      loop_counts_in_batch: [4, 4],
      kv_buckets_bytes: { weights: 100, ssm: 20, hot_kv: 30, cold_ssd: 50 },
      operator_shares: [10, 10, 10, 10],
    });
    assert.equal(okReq.ok, true);
    assert.ok(okReq.byteLength <= MAX_PLAN_BODY_BYTES);

    assert.equal(buildPhysicsTelemetryRequest({ utilization_rho: -0.1 }).ok, false);
    assert.equal(buildPhysicsTelemetryRequest({ utilization_rho: 0.5, loop_counts_in_batch: [0] }).ok, false);
    assert.equal(buildPhysicsTelemetryRequest({ utilization_rho: 0.5, loop_counts_in_batch: [17] }).ok, false);
    assert.equal(buildPhysicsTelemetryRequest({ utilization_rho: 0.5, operator_shares: [] }).ok, false);
    assert.equal(
      buildPhysicsTelemetryRequest({
        utilization_rho: 0.5,
        kv_buckets_bytes: { weights: -1, ssm: 0, hot_kv: 0, cold_ssd: 0 },
      }).ok,
      false
    );

    const validResp = {
      ok: true,
      telemetry: {
        schema: "nexus.physics_telemetry.v1",
        utilization_rho: 0.5,
        cs2: 5.06,
        mg1: {
          rho: 0.5,
          stable: true,
          saturated: false,
          squaredCoeffVar: 5.06,
          meanWaitSec: 3.03,
          mm1WaitSec: 1.0,
          heavyTailMultiplier: 3.03,
        },
        load_shed_429: false,
        retry_after_seconds: 0,
        hhi: null,
        kv_buckets_bytes: { weights: 100, ssm: 20, hot_kv: 30, cold_ssd: 50 },
        total_kv_bytes: 200,
        free_os_ram_mib: 2048,
        flm05_paused: false,
        nvme_free_gib: 32,
        nvme_throttle: false,
        loop_counts_in_batch: [4, 4],
        k_pool_homogeneous: true,
        healthy: true,
      },
    };
    assert.equal(validatePhysicsTelemetryResponse(validResp, 200).ok, true);

    const tamperedKv = structuredClone(validResp);
    tamperedKv.telemetry.total_kv_bytes = 999;
    assert.equal(validatePhysicsTelemetryResponse(tamperedKv, 200).ok, false);

    const tamperedRam = structuredClone(validResp);
    tamperedRam.telemetry.free_os_ram_mib = 512;
    assert.equal(validatePhysicsTelemetryResponse(tamperedRam, 200).ok, false);

    const tamperedPool = structuredClone(validResp);
    tamperedPool.telemetry.loop_counts_in_batch = [2, 4];
    assert.equal(validatePhysicsTelemetryResponse(tamperedPool, 200).ok, false);

    const unstable429 = structuredClone(validResp);
    unstable429.ok = false;
    unstable429.telemetry.utilization_rho = 1.05;
    unstable429.telemetry.mg1.rho = 1.05;
    unstable429.telemetry.mg1.stable = false;
    unstable429.telemetry.mg1.saturated = true;
    unstable429.telemetry.mg1.meanWaitSec = null;
    unstable429.telemetry.mg1.mm1WaitSec = null;
    unstable429.telemetry.load_shed_429 = true;
    unstable429.telemetry.retry_after_seconds = 60;
    unstable429.telemetry.healthy = false;
    assert.equal(validatePhysicsTelemetryResponse(unstable429, 429).ok, true);
  });

  it("enforces WaitDAG timer bounds (1..=900 s, <= 32 timers) and validates response", () => {
    const okTimers = Array.from({ length: WAIT_DAG_MAX_TIMERS }, (_, i) => ({
      timer_id: `t-${i}`,
      duration_secs: i === 0 ? 1 : i === 31 ? 900 : 60,
      wake_on: ["ci_done"],
    }));
    assert.equal(buildWaitDagPlanRequest({ session_id: "s1", timers: okTimers }).ok, true);

    assert.equal(
      buildWaitDagPlanRequest({ timers: [{ timer_id: "t0", duration_secs: 0 }] }).ok,
      false
    );
    assert.equal(
      buildWaitDagPlanRequest({ timers: [{ timer_id: "t901", duration_secs: 901 }] }).ok,
      false
    );
    assert.equal(
      buildWaitDagPlanRequest({
        timers: [...okTimers, { timer_id: "t-overflow", duration_secs: 30 }],
      }).ok,
      false
    );
    assert.equal(
      buildWaitDagPlanRequest({
        timers: [
          { timer_id: "dup", duration_secs: 30 },
          { timer_id: "dup", duration_secs: 60 },
        ],
      }).ok,
      false
    );

    const badResp = {
      ok: true,
      schema: "nexus.wait_state.v1",
      session_id: "s1",
      max_timer_secs: 900,
      max_parallel_timers: 32,
      timers: [{ timer_id: "t1", duration_secs: 60, remaining_secs: 60, wake_on: [], active: true, woken_by: null }],
      active_timer_count: 2,
      woken_timer_ids: [],
      selected_subtask_id: null,
      ready_subtask_ids: [],
      blocked_subtask_ids: [],
      skipped_interrupting: 0,
    };
    assert.equal(validateWaitDagPlanResponse(badResp).ok, false);
  });

  it("strips prototype-pollution keys and validates governance payloads & responses", () => {
    const raw = JSON.parse('{"mode":"repro_capsule","payload":{"status":502,"__proto__":{"polluted":true},"reason":"test"}}');
    const built = buildGovernanceEvaluateRequest(raw);
    assert.equal(built.ok, true);
    assert.equal(Object.hasOwn(built.body.payload, "__proto__"), false);
    assert.equal(({}).polluted, undefined);

    assert.equal(buildGovernanceEvaluateRequest({ mode: "bogus" }).ok, false);

    const oversized = buildGovernanceEvaluateRequest({
      mode: "repro_capsule",
      payload: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, "x".repeat(1200)])),
    });
    assert.equal(oversized.ok, false);
    assert.equal(oversized.error.code, "payload_too_large");

    assert.equal(
      validateGovernanceEvaluateResponse(
        {
          ok: true,
          mode: "openlife",
          result: {
            schema: "nexus.openlife_safety_card.v1",
            default_enabled: true,
            status: "RUNNING",
            canRun: true,
            wakeIntervalSecs: 300,
            spentUsd: 0,
            dailyCapUsd: 5,
            remainingUsd: 5,
            captchaBypassAllowed: false,
            autoClaimAllowed: false,
            approvedAssets: [],
            quarantinedAssets: [],
            outboundCount: 0,
            maxOutboundPerDay: 10,
            reasons: [],
          },
        },
        "openlife"
      ).ok,
      false
    );
  });
});

describe("NXH-W8-05: safe error sanitization (CWE-532) & layout presets", () => {
  it("maps statuses and errors to fixed messages without leaking raw secrets", async () => {
    const canary = ["raw", "secret", "body", "leak", "9981"].join("-");
    const mappedErr = mapSafeClientError(new Error(`boom ${canary}`));
    assert.equal(mappedErr.code, "offline");
    assert.equal(mappedErr.message, SAFE_ERROR_MESSAGES.offline);
    assert.ok(!mappedErr.message.includes(canary));

    assert.equal(mapSafeClientError(401).code, "unauthorized");
    assert.equal(mapSafeClientError(403).code, "forbidden");
    assert.equal(mapSafeClientError(503).code, "server_error");
    assert.equal(mapSafeClientError({ name: "TimeoutError" }).code, "timeout");
    assert.equal(mapSafeClientError({ name: "AbortError" }).code, "aborted");

    const mockLeakFetch = async () =>
      new Response(JSON.stringify({ error: { message: canary } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    const res = await requestPhysicsTelemetry({
      baseUrl: "http://127.0.0.1:20128",
      payload: { utilization_rho: 0.3 },
      fetchImpl: mockLeakFetch,
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "server_error");
    assert.ok(!JSON.stringify(res).includes(canary));

    const headerInject = await requestPhysicsTelemetry({
      baseUrl: "http://127.0.0.1:20128",
      payload: { utilization_rho: 0.3 },
      apiKey: "tok\r\nX-Injected: 1",
      fetchImpl: mockLeakFetch,
    });
    assert.equal(headerInject.ok, false);
    assert.equal(headerInject.error.code, "invalid_request");

    const redirectFetch = async () => ({
      type: "opaqueredirect",
      status: 302,
      headers: new Headers(),
      text: async () => "",
    });
    const redirRes = await requestWaitDagPlan({
      baseUrl: "http://127.0.0.1:20128",
      waitState: { timers: [] },
      fetchImpl: redirectFetch,
    });
    assert.equal(redirRes.ok, false);
    assert.equal(redirRes.error.code, "redirect_blocked");
  });

  it("exposes omni-base, 9router-classic, and universal-hybrid presets matching ViewModel layouts", () => {
    assert.deepEqual(LAYOUT_PRESET_IDS, ["omni-base", "9router-classic", "universal-hybrid"]);
    assert.equal(listLayoutPresets().length, 3);
    assert.equal(isLayoutPresetId("omni-base"), true);
    assert.equal(isLayoutPresetId("9router-classic"), true);
    assert.equal(isLayoutPresetId("universal-hybrid"), true);
    assert.equal(isLayoutPresetId("invalid"), false);

    for (const preset of LAYOUT_PRESETS) {
      assert.ok(STUDIO_LAYOUTS.includes(preset.viewModelLayout));
      const palette = THEME_LAYOUT_PALETTES[preset.viewModelLayout];
      assert.equal(preset.accentDark, palette.dark.accent);
      assert.equal(preset.accentLight, palette.light.accent);
      assert.equal(preset.radiusPx, palette.dark.radiusPx);
      assert.equal(getLayoutPreset(preset.id).id, preset.id);
      assert.equal(getLayoutPreset(preset.viewModelLayout).id, preset.id);
    }
    assert.equal(getLayoutPreset("omni-base").restored9RouterStripVisible, false);
    assert.equal(getLayoutPreset("9router-classic").restored9RouterStripVisible, true);
    assert.equal(getLayoutPreset("universal-hybrid").restored9RouterStripVisible, true);
    assert.equal(getLayoutPreset("unknown").id, "universal-hybrid");
  });
});

describe("NXH-W8-05: live loopback integration with nexusHttpProxy", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      gatewayUrl: "http://127.0.0.1:19997",
      apiKey: testLoopToken,
    });
    const addr = await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve(server.address()));
    });
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("round-trips physics (200 & 429), wait-dag plan, and all three governance modes", async () => {
    const pOk = await requestPhysicsTelemetry({
      baseUrl,
      apiKey: testLoopToken,
      payload: {
        utilization_rho: 0.45,
        free_os_ram_mib: 4096,
        nvme_free_gib: 64,
        loop_counts_in_batch: [4, 4],
        kv_buckets_bytes: { weights: 10, ssm: 5, hot_kv: 5, cold_ssd: 20 },
        operator_shares: [5, 5, 5, 5, 5],
      },
    });
    assert.equal(pOk.ok, true);
    assert.equal(pOk.loadShed, false);
    assert.equal(pOk.telemetry.k_pool_homogeneous, true);
    assert.equal(pOk.telemetry.total_kv_bytes, 40);

    const pShed = await requestPhysicsTelemetry({
      baseUrl,
      apiKey: testLoopToken,
      payload: { utilization_rho: 0.85, free_os_ram_mib: 900, loop_counts_in_batch: [2, 4] },
    });
    assert.equal(pShed.ok, true);
    assert.equal(pShed.loadShed, true);
    assert.equal(pShed.httpStatus, 429);
    assert.equal(pShed.telemetry.flm05_paused, true);
    assert.equal(pShed.telemetry.k_pool_homogeneous, false);

    const wRes = await requestWaitDagPlan({
      baseUrl,
      apiKey: testLoopToken,
      waitState: {
        session_id: "w8-b1",
        timers: [{ timer_id: "t-1", duration_secs: 60, remaining_secs: 30, wake_on: ["ci_done"] }],
        subtasks: [
          { subtask_id: "s-1", blocked_by_timers: ["t-1"], priority: 5 },
          { subtask_id: "s-fg", interrupts_foreground: true, priority: 99 },
        ],
      },
      options: { wakeEvent: "ci_done" },
    });
    assert.equal(wRes.ok, true);
    assert.equal(wRes.plan.active_timer_count, 0);
    assert.deepEqual(wRes.plan.woken_timer_ids, ["t-1"]);
    assert.equal(wRes.plan.selected_subtask_id, "s-1");
    assert.equal(wRes.plan.skipped_interrupting, 1);

    const gOl = await requestGovernanceEvaluate({
      baseUrl,
      apiKey: testLoopToken,
      input: { mode: "openlife", payload: { userEnabled: true, captchaRequired: true } },
    });
    assert.equal(gOl.ok, true);
    assert.equal(gOl.result.status, "PAUSED_NEEDS_HUMAN");

    const gCap = await requestGovernanceEvaluate({
      baseUrl,
      apiKey: testLoopToken,
      input: { mode: "repro_capsule", payload: { status: 502, reason: "check", force: true } },
    });
    assert.equal(gCap.ok, true);
    assert.match(gCap.result.digest, /^[0-9a-f]{64}$/);

    const gRes = await requestGovernanceEvaluate({
      baseUrl,
      apiKey: testLoopToken,
      input: {
        mode: "residency_hhi",
        policy: { residency: "private", providerShares: { local: 0.7, peer: 0.3 } },
        candidates: [{ id: "c1", provider: "local", trustLevel: "private" }],
      },
    });
    assert.equal(gRes.ok, true);
    assert.equal(gRes.result.hhiAlert, true);
    assert.equal(gRes.result.allowedCount, 1);
  });
});

describe("NXH-W8-05: dashboard page safety (CCR-3/CCR-5/CWE-79) & NXR-26 core budget", () => {
  it("nexus-hybrid page uses helper, zero polling timers, and React text nodes only", () => {
    const pagePath = path.join(repoRoot, "src/app/(dashboard)/dashboard/nexus-hybrid/page.tsx");
    const src = fs.readFileSync(pagePath, "utf8");
    assert.ok(src.includes("hybridDashboardClient.mjs"));
    assert.ok(src.includes("LAYOUT_PRESETS"));
    assert.ok(src.includes("LOOPBACK_PRESET_ENDPOINTS"));
    for (const forbidden of [
      "dangerouslySetInnerHTML",
      "innerHTML",
      "outerHTML",
      "document.write",
      "setInterval",
      "setTimeout",
      "requestAnimationFrame",
    ]) {
      assert.ok(!src.includes(forbidden), `forbidden pattern in page.tsx: ${forbidden}`);
    }
  });

  it("NXR-26 core byte budget stays strictly below 255,000 B (CRLF/LF-safe)", () => {
    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(repoRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    assert.ok(totalBytes > 0, `expected non-empty core, got ${totalBytes} B`);
    assert.ok(totalBytes < 255_000, `expected < 255,000 B, got ${totalBytes} B`);
  });
});
