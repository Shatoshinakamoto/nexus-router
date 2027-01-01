import assert from "node:assert/strict";
import test from "node:test";
import {
  createNexusRouterServer,
  daemonRamBudgetMiB,
  estimateLoopTokenCost,
  selectTsChecker,
  sliceDiagnosticsTopK,
} from "../../open-sse/nexus/index.js";

test("NXR-24: sliceDiagnosticsTopK deduplicates noisy errors and enforces top-K cap", () => {
  const lines = [
    "error[E0308]: mismatched types in src/a.rs:10",
    "error[E0308]:   mismatched types in src/a.rs:10",
    { ruleId: "TS2322", file: "src/App.tsx", line: 4, message: "Type string is not assignable" },
    "error[E0425]: cannot find value foo",
  ];
  const res = sliceDiagnosticsTopK(lines, 2);
  assert.equal(res.droppedDuplicates, 1);
  assert.equal(res.totalUnique, 3);
  assert.equal(res.truncated, true);
  assert.equal(res.items.length, 2);
});

test("NXR-24: estimateLoopTokenCost, daemonRamBudgetMiB & selectTsChecker", () => {
  const cost = estimateLoopTokenCost({ retries: 4, contextTokens: 1000, diagTokens: 1000, patchTokens: 500 });
  assert.equal(cost.perTurnTokens, 2500);
  assert.equal(cost.totalTokens, 10000);
  assert.equal(cost.shouldSliceDiagnostics, true);

  assert.equal(daemonRamBudgetMiB(1024), 0);
  assert.equal(daemonRamBudgetMiB(4096), 1024);

  assert.equal(selectTsChecker("win32").devCheckOnly, false);
  assert.match(selectTsChecker("linux").command, /^ftl-ts /);
  assert.equal(selectTsChecker("linux").devCheckOnly, true);
});

test("NXR-28: POST /v1/nexus/route-c/governor enforces auth, 16 KiB cap, and valid payloads", async () => {
  const server = createNexusRouterServer({
    host: "127.0.0.1",
    port: 0,
    apiKey: "test-secret-key",
    gatewayUrl: "http://127.0.0.1:9",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const unauth = await fetch(`${base}/v1/nexus/route-c/governor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ freeOsRamMiB: 4096 }),
    });
    assert.equal(unauth.status, 401);

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-secret-key",
    };

    const empty = await fetch(`${base}/v1/nexus/route-c/governor`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(empty.status, 400);

    const big = await fetch(`${base}/v1/nexus/route-c/governor`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);

    const ok = await fetch(`${base}/v1/nexus/route-c/governor`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        diagnostics: ["err A", "err A", "err B"],
        maxErrors: 2,
        loop_cost: { retries: 2, contextTokens: 500, diagTokens: 600, patchTokens: 100 },
        freeOsRamMiB: 8192,
        platform: "win32",
      }),
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.equal(data.ok, true);
    assert.equal(data.diagnostics.droppedDuplicates, 1);
    assert.equal(data.loop_cost.totalTokens, 2400);
    assert.equal(data.daemon_ram_budget_mib, 2048);
    assert.equal(data.ts_checker.devCheckOnly, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
