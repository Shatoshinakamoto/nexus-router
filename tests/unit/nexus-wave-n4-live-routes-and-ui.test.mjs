import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createNexusRouterServer } from "../../open-sse/nexus/index.js";
import {
  DEFAULT_ROUTE_ID,
  STUDIO_LAYOUTS,
  WAIT_DAG_MAX_LANES,
  buildHybridStudioViewModel,
  createHybridStudioState,
  reduceHybridStudioState,
} from "../../src/shared/components/NexusHybridStudioViewModel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

const dynProxyToken = ["nx", "loopback", "wave", "n4", "auth"].join("-");
const dynOpenAiCanary = ["sk", "proj", "canary9988aabb"].join("-");
const dynGhCanary = "gh" + "p_" + "1234567890" + "abcdefghij";
const dynPatCanary = "github" + "_pat_" + "11AA22BB" + "33CC44DD";
const dynBearerVal = ["eyJ", "hbG", "test", "sig"].join(".");
const makePubPeer = (n) => `peer-${n.toString(16).padStart(24, "0")}`;

describe("Wave N4: live loopback HTTP routes (wait-dag, telemetry/physics, governance)", () => {
  let server;
  let baseUrl;
  const authHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${dynProxyToken}`,
  };

  before(async () => {
    server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      gatewayUrl: "http://127.0.0.1:19998",
      apiKey: dynProxyToken,
    });
    const addr = await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve(server.address()));
    });
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("POST /v1/nexus/wait-dag/plan serves 200, 400, 401, and 413", async () => {
    const unauth = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(unauth.status, 401);

    const badJson = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: authHeaders,
      body: "{bad",
    });
    assert.equal(badJson.status, 400);

    const validState = {
      session_id: "sess-n4",
      timers: [
        { timer_id: "t-ci", duration_secs: 120, remaining_secs: 90, wake_on: ["ci_done"], active: true },
        { timer_id: "t-keep", duration_secs: 300, remaining_secs: 300, wake_on: [], active: true },
      ],
      subtasks: [
        { subtask_id: "s-blocked", blocked_by_timers: ["t-ci"], priority: 10 },
        { subtask_id: "s-ready", priority: 1 },
        { subtask_id: "s-fg", interrupts_foreground: true, priority: 99 },
      ],
    };
    const r1 = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(validState),
    });
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.selected_subtask_id, "s-ready");
    assert.equal(j1.skipped_interrupting, 1);

    const rWake = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ wait_state: validState, wakeEvent: "ci_done" }),
    });
    assert.equal(rWake.status, 200);
    const jWake = await rWake.json();
    assert.equal(jWake.selected_subtask_id, "s-blocked");
    assert.deepEqual(jWake.woken_timer_ids, ["t-ci"]);

    const rOver = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ timers: [{ timer_id: "t-x", duration_secs: 901 }], subtasks: [] }),
    });
    assert.equal(rOver.status, 400);

    const rTooBig = await fetch(`${baseUrl}/v1/nexus/wait-dag/plan`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(rTooBig.status, 413);
  });

  it("POST /v1/nexus/telemetry/physics serves 200 healthy, 429 + Retry-After on rho >= 0.8, 400, 401, 413", async () => {
    const unauth = await fetch(`${baseUrl}/v1/nexus/telemetry/physics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ utilization_rho: 0.4 }),
    });
    assert.equal(unauth.status, 401);

    const okRes = await fetch(`${baseUrl}/v1/nexus/telemetry/physics`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        utilization_rho: 0.5,
        free_os_ram_mib: 2048,
        nvme_free_gib: 32,
        kv_buckets_bytes: { weights: 100, ssm: 20, hot_kv: 30, cold_ssd: 50 },
        operator_shares: [10, 10, 10, 10, 10, 10, 10, 10],
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.telemetry.load_shed_429, false);
    assert.equal(okJson.telemetry.total_kv_bytes, 200);
    assert.equal(okJson.telemetry.healthy, true);

    const shedRes = await fetch(`${baseUrl}/v1/nexus/telemetry/physics`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ utilization_rho: 0.85, mean_service_time_sec: 1.0 }),
    });
    assert.equal(shedRes.status, 429);
    const retryAfter = Number(shedRes.headers.get("retry-after"));
    assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1);
    const shedJson = await shedRes.json();
    assert.equal(shedJson.ok, false);
    assert.equal(shedJson.telemetry.load_shed_429, true);

    const badRes = await fetch(`${baseUrl}/v1/nexus/telemetry/physics`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ utilization_rho: -0.1 }),
    });
    assert.equal(badRes.status, 400);

    const bigRes = await fetch(`${baseUrl}/v1/nexus/telemetry/physics`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ utilization_rho: 0.2, pad: "p".repeat(17 * 1024) }),
    });
    assert.equal(bigRes.status, 413);
  });

  it("POST /v1/nexus/governance/evaluate dispatches repro_capsule, openlife, residency_hhi and validates errors", async () => {
    const unauth = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "openlife" }),
    });
    assert.equal(unauth.status, 401);

    const capRes = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "repro_capsule",
        payload: {
          status: 502,
          reason: `err ${dynOpenAiCanary} ${dynGhCanary}`,
          prompt: `use ${dynPatCanary} Bearer ${dynBearerVal}`,
          headers: { Authorization: `Bearer ${dynBearerVal}`, "x-api-key": dynOpenAiCanary },
        },
      }),
    });
    assert.equal(capRes.status, 200);
    const capJson = await capRes.json();
    assert.equal(capJson.mode, "repro_capsule");
    assert.equal(capJson.result.trigger, "http_5xx");
    assert.match(capJson.result.digest, /^[0-9a-f]{64}$/);
    const serialized = JSON.stringify(capJson);
    for (const secret of [dynOpenAiCanary, dynGhCanary, dynPatCanary, dynBearerVal]) {
      assert.ok(!serialized.includes(secret), "secret must not leak in repro capsule response");
    }

    const olRes = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "openlife",
        payload: {
          userEnabled: true,
          captchaRequired: true,
          incomingAssets: [{ symbol: "MEME", airdrop: true, solicited: false }],
        },
      }),
    });
    assert.equal(olRes.status, 200);
    const olJson = await olRes.json();
    assert.equal(olJson.result.default_enabled, false);
    assert.equal(olJson.result.status, "PAUSED_NEEDS_HUMAN");
    assert.equal(olJson.result.captchaBypassAllowed, false);
    assert.equal(olJson.result.quarantinedAssets.length, 1);

    const hhiRes = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        mode: "residency_hhi",
        policy: { residency: "private", providerShares: { a: 0.7, b: 0.3 } },
        candidates: [
          { id: "c1", provider: "a", trustLevel: "private", model: "local-7b" },
          { id: "c2", provider: "b", trustLevel: "public", model: "cloud-x" },
        ],
      }),
    });
    assert.equal(hhiRes.status, 200);
    const hhiJson = await hhiRes.json();
    assert.deepEqual(hhiJson.result.allowed.map((c) => c.id), ["c1"]);
    assert.equal(hhiJson.result.rejected[0].reason, "residency_mismatch");
    assert.equal(hhiJson.result.hhiAlert, true);

    const badMode = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ mode: "unknown_mode" }),
    });
    assert.equal(badMode.status, 400);

    const bigGov = await fetch(`${baseUrl}/v1/nexus/governance/evaluate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ mode: "openlife", pad: "z".repeat(17 * 1024) }),
    });
    assert.equal(bigGov.status, 413);
  });
});

describe("Wave N4: NexusHybridStudioViewModel & Next.js dashboard page safety", () => {
  it("supports dual theme, 3-way layout, [N peers], moderation, nexus/auto, WaitDAG, physics, OpenLife, and CLI quickstart", () => {
    let state = createHybridStudioState({
      catalog: [
        {
          id: "nexus/qwen2.5:7b",
          nexus: {
            peer_ids: [makePubPeer(1), makePubPeer(2)],
            tiers: ["edge", "mid"],
            engines: ["ollama"],
            trust_levels: ["public", "trusted"],
            price_micro_usd_range: { min: 0, max: 0 },
            score_range: { min: 65, max: 85 },
            licence_summary: "Apache-2.0",
          },
        },
      ],
    });

    // Block one valid public peer and one admin-length hex ID (must NOT leak to excludeHeader).
    state = reduceHybridStudioState(state, { type: "MODERATE_PEER", action: "block", peerId: makePubPeer(1) });
    state = reduceHybridStudioState(state, { type: "MODERATE_PEER", action: "block", peerId: "f".repeat(40) });
    state = reduceHybridStudioState(state, { type: "SET_THEME", theme: "light" });
    state = reduceHybridStudioState(state, { type: "SET_LAYOUT", layout: "9router" });
    state = reduceHybridStudioState(state, { type: "ADD_WAIT_TIMER", timerId: "t-15s", durationSecs: 15, wakeOn: ["fast_ok"] });
    state = reduceHybridStudioState(state, { type: "ADD_WAIT_TIMER", timerId: "t-15m", durationSecs: 900, wakeOn: [] });
    state = reduceHybridStudioState(state, { type: "ADD_WAIT_TIMER", timerId: "t-bad", durationSecs: 901 });
    state = reduceHybridStudioState(state, { type: "SET_PHYSICS", physics: { utilization_rho: 0.82, hhi: 0.31, free_os_ram_mib: 900, nvme_free_gib: 12 } });
    state = reduceHybridStudioState(state, { type: "UPDATE_OPENLIFE", patch: { userEnabled: true, wakeIntervalSecs: 10, captchaRequired: true } });

    const vm = buildHybridStudioViewModel(state);
    assert.deepEqual(vm.supportedLayouts, STUDIO_LAYOUTS);
    assert.equal(vm.theme, "light");
    assert.equal(vm.layout, "9router");
    assert.equal(vm.palette.accent, "#e56a4a");
    assert.equal(vm.restored9RouterStripVisible, true);
    assert.equal(vm.routing.defaultRouteId, DEFAULT_ROUTE_ID);
    assert.equal(vm.routing.activeRoute, DEFAULT_ROUTE_ID);
    assert.equal(vm.catalogCards[0].peerBadge, "[1 peer · 1 blocked]");
    assert.equal(vm.moderation.excludeHeader, makePubPeer(1));
    assert.equal(vm.waitDag.maxParallelLanes, WAIT_DAG_MAX_LANES);
    assert.ok(vm.waitDag.lanes.some((l) => l.timerId === "t-15s"));
    assert.ok(vm.waitDag.lanes.some((l) => l.timerId === "t-15m"));
    assert.ok(!vm.waitDag.lanes.some((l) => l.timerId === "t-bad"));
    assert.equal(vm.physics.loadShed429, true);
    assert.equal(vm.physics.flm05Paused, true);
    assert.equal(vm.physics.nvmeThrottle, true);
    assert.equal(vm.physics.pills.find((p) => p.id === "rho").tone, "danger");
    assert.equal(vm.physics.pills.find((p) => p.id === "hhi").tone, "danger");
    assert.equal(vm.openLife.default_enabled, false);
    assert.equal(vm.openLife.status, "PAUSED_NEEDS_HUMAN");
    assert.equal(vm.openLife.wakeIntervalSecs, 60);
    assert.equal(vm.openLife.wakeClamped, true);
    assert.equal(vm.cliQuickstart.installCommand, "npm install -g nexus-router");
    assert.ok(vm.cliQuickstart.copyText.includes("npm install -g nexus-router"));

    // Toggle off nexus/auto and switch to omniroute layout (hides 9Router quick strip).
    state = reduceHybridStudioState(state, { type: "SET_AUTO_DEFAULT", enabled: false });
    state = reduceHybridStudioState(state, { type: "SET_LAYOUT", layout: "omniroute" });
    state = reduceHybridStudioState(state, { type: "WAKE_WAIT_EVENT", event: "fast_ok" });
    const vm2 = buildHybridStudioViewModel(state);
    assert.equal(vm2.restored9RouterStripVisible, false);
    assert.equal(vm2.routing.useAutoDefault, false);
    assert.notEqual(vm2.routing.activeRoute, DEFAULT_ROUTE_ID);
    assert.equal(vm2.waitDag.lanes.find((l) => l.timerId === "t-15s").active, false);
  });

  it("nexus-hybrid Next.js page uses React text nodes only (CWE-79) and imports ViewModel", () => {
    const pagePath = path.join(repoRoot, "src/app/(dashboard)/dashboard/nexus-hybrid/page.tsx");
    const src = fs.readFileSync(pagePath, "utf8");
    assert.ok(src.trimStart().startsWith('"use client";'));
    assert.ok(src.includes("NexusHybridStudioViewModel.mjs"));
    for (const sink of ["dangerouslySetInnerHTML", "innerHTML", "outerHTML", "document.write"]) {
      assert.ok(!src.includes(sink), `forbidden HTML sink found: ${sink}`);
    }
  });

  it("NXR-26 exact core byte budget stays strictly < 256,000 B (and < 255,000 B target)", () => {
    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(repoRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    assert.ok(totalBytes < 256_000, `expected < 256,000 B, got ${totalBytes} B`);
    assert.ok(totalBytes < 255_000, `expected < 255,000 B, got ${totalBytes} B`);
  });
});
