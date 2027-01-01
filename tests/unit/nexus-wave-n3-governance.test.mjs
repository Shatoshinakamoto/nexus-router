import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRedactedReproCapsule,
  CanaryHealthGovernor,
  evaluateFleetResidencyAndHhi,
  evaluateOpenLifeSafetyCard,
  HHI_ALERT_THRESHOLD,
  MIN_WAKE_INTERVAL_SECS,
  REPRO_CAPSULE_SCHEMA,
} from "../../open-sse/nexus/index.js";

test("NXH-PROD-05: buildRedactedReproCapsule is deterministic and leaks zero secrets", () => {
  const secretOpenAi = "sk-proj-9999aaaabbbbcccc";
  const secretGh = "ghp_1234567890abcdefghij";
  const secretPat = "github_pat_11AA22BB33CC44DD55";
  const secretBearer = "Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig";
  const event = {
    status: 502,
    seed: 42,
    reason: `upstream error with ${secretOpenAi} and ${secretGh}`,
    prompt: `use ${secretPat} and ${secretBearer}`,
    headers: { Authorization: secretBearer, "x-api-key": secretOpenAi, "content-type": "application/json" },
    toolCalls: [{ name: "call", args: { api_key: secretOpenAi, token: secretGh, password: "hunter2password" } }],
    routingTrace: [{ peer: "node-a", note: `leak=${secretGh}` }],
    metadata: { nested: { access_token: secretPat, safe: "ok" } },
    timestampIso: "2027-01-01T00:00:00Z",
  };
  const c1 = buildRedactedReproCapsule(event);
  const c2 = buildRedactedReproCapsule(event);
  assert.equal(c1.schema, REPRO_CAPSULE_SCHEMA);
  assert.equal(c1.extension, ".nxcapsule");
  assert.equal(c1.trigger, "http_5xx");
  assert.equal(c1.shouldCapture, true);
  assert.equal(c1.digest, c2.digest);
  assert.match(c1.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(c1, c2);

  const serialized = JSON.stringify(c1);
  for (const leaked of [secretOpenAi, secretGh, secretPat, "eyJhbGciOiJIUzI1NiJ9", "hunter2password"]) {
    assert.ok(!serialized.includes(leaked), `secret leaked into capsule: ${leaked}`);
  }
  assert.equal(c1.headers.Authorization, "[REDACTED]");
  assert.equal(c1.headers["x-api-key"], "[REDACTED]");
  assert.equal(c1.toolCalls[0].args.api_key, "[REDACTED]");
  assert.equal(c1.toolCalls[0].args.token, "[REDACTED]");
  assert.equal(c1.toolCalls[0].args.password, "[REDACTED]");
  assert.equal(c1.metadata.nested.safe, "ok");

  assert.equal(buildRedactedReproCapsule({ timeout: true }).trigger, "timeout");
  assert.equal(buildRedactedReproCapsule({ parityMismatch: true }).trigger, "parity_mismatch");
  assert.equal(buildRedactedReproCapsule({ status: 200 }).shouldCapture, false);
});

test("NXH-PROD-06: CanaryHealthGovernor demotes in <= 2 probes on NaN, drift, and 5xx", () => {
  const gov = new CanaryHealthGovernor({ driftThreshold: 0.05 });
  gov.register("model-fast", "model-lkg-v1", "model-canary-v2");
  const p1 = gov.probe("model-fast", { value: Number.NaN, baseline: 1.0, seq: 1 });
  assert.equal(p1.healthy, false);
  assert.equal(p1.demoted, false);
  const p2 = gov.probe("model-fast", { value: Number.POSITIVE_INFINITY, baseline: 1.0, seq: 2 });
  assert.equal(p2.healthy, false);
  assert.equal(p2.demoted, true);
  assert.equal(p2.active, "model-lkg-v1");
  assert.match(p2.demotionReceipt.digest, /^[0-9a-f]{64}$/);
  assert.equal(p2.demotionReceipt.to, "model-lkg-v1");

  const govRepeat = new CanaryHealthGovernor({ driftThreshold: 0.05 });
  govRepeat.register("model-fast", "model-lkg-v1", "model-canary-v2");
  govRepeat.probe("model-fast", { value: Number.NaN, baseline: 1.0, seq: 1 });
  const p2Repeat = govRepeat.probe("model-fast", { value: Number.POSITIVE_INFINITY, baseline: 1.0, seq: 2 });
  assert.equal(p2.demotionReceipt.digest, p2Repeat.demotionReceipt.digest);

  gov.register("drift-node", "stable-a", "canary-b");
  gov.probe("drift-node", { drift: 0.2 });
  const d2 = gov.probe("drift-node", { drift: 0.2 });
  assert.equal(d2.demoted, true);
  assert.ok(d2.reasons.includes("drift_exceeded"));

  gov.register("http-node", "stable-h", "canary-h");
  gov.probe("http-node", { status: 503 });
  const h2 = gov.probe("http-node", { status: 500 });
  assert.equal(h2.demoted, true);
  assert.ok(h2.reasons.includes("http_5xx"));
  assert.equal(gov.getReceipts().length, 3);
});

test("NXH-CON-06: evaluateOpenLifeSafetyCard enforces defaults, CAPTCHA pause, quarantine, and caps", () => {
  const def = evaluateOpenLifeSafetyCard({});
  assert.equal(def.default_enabled, false);
  assert.equal(def.canRun, false);
  assert.equal(def.status, "DISABLED_BY_DEFAULT");
  assert.equal(def.wakeIntervalSecs, 300);

  const clamped = evaluateOpenLifeSafetyCard({ userEnabled: true, wakeIntervalSecs: 5, dailyCapUsd: 10, spentUsd: 2 });
  assert.equal(clamped.canRun, true);
  assert.equal(clamped.wakeIntervalSecs, MIN_WAKE_INTERVAL_SECS);
  assert.equal(clamped.wakeClamped, true);

  const captcha = evaluateOpenLifeSafetyCard({
    userEnabled: true,
    dailyCapUsd: 10,
    spentUsd: 1,
    captchaRequired: true,
    incomingAssets: [
      { symbol: "MEME", airdrop: true, solicited: false, approved: false },
      { symbol: "USDC", solicited: true, approved: true, chain: "solana" },
    ],
  });
  assert.equal(captcha.status, "PAUSED_NEEDS_HUMAN");
  assert.equal(captcha.canRun, false);
  assert.equal(captcha.captchaBypassAllowed, false);
  assert.equal(captcha.autoClaimAllowed, false);
  assert.equal(captcha.quarantinedAssets.length, 1);
  assert.equal(captcha.quarantinedAssets[0].symbol, "MEME");
  assert.equal(captcha.quarantinedAssets[0].autoClaimed, false);
  assert.equal(captcha.approvedAssets.length, 1);

  const overCap = evaluateOpenLifeSafetyCard({ userEnabled: true, dailyCapUsd: 5, spentUsd: 5.01 });
  assert.equal(overCap.status, "PAUSED_SPEND_CAP");
  assert.equal(overCap.canRun, false);

  const slop = evaluateOpenLifeSafetyCard({ userEnabled: true, dailyCapUsd: 5, spentUsd: 1, outboundCount: 10, maxOutboundPerDay: 10 });
  assert.equal(slop.status, "RATE_LIMITED");
  assert.equal(slop.outboundBlocked, true);
});

test("NXH-ENT-07: evaluateFleetResidencyAndHhi blocks public leak, enforces caps, and alerts HHI > 0.25", () => {
  const candidates = [
    { id: "p1", provider: "local", trustLevel: "private", model: "qwen-local" },
    { id: "t1", provider: "partner", trustLevel: "trusted", model: "llama-70b" },
    { id: "pub1", provider: "cloud-a", trustLevel: "public", model: "gpt-ext" },
  ];
  const priv = evaluateFleetResidencyAndHhi(
    { residency: "private", dailyUsdCap: 10, dailyUsdUsed: 2, estimatedUsd: 1, providerShares: { "cloud-a": 0.6, "cloud-b": 0.4 } },
    candidates,
  );
  assert.equal(priv.residency, "private");
  assert.deepEqual(priv.allowed.map((c) => c.id), ["p1"]);
  assert.equal(priv.rejected.length, 2);
  assert.ok(priv.rejected.every((r) => r.reason === "residency_mismatch"));
  assert.equal(priv.hhiThreshold, HHI_ALERT_THRESHOLD);
  assert.equal(priv.hhi, 0.52);
  assert.equal(priv.hhiAlert, true);

  const balanced = evaluateFleetResidencyAndHhi(
    { residency: "public", providerShares: { a: 1, b: 1, c: 1, d: 1, e: 1 } },
    candidates,
  );
  assert.equal(balanced.allowed.length, 3);
  assert.equal(balanced.hhi, 0.2);
  assert.equal(balanced.hhiAlert, false);

  const overUsd = evaluateFleetResidencyAndHhi(
    { residency: "public", dailyUsdCap: 5, dailyUsdUsed: 4.5, estimatedUsd: 1 },
    candidates,
  );
  assert.equal(overUsd.budgetOk, false);
  assert.equal(overUsd.allowed.length, 0);

  const overTok = evaluateFleetResidencyAndHhi(
    { residency: "public", dailyTokenCap: 1000, dailyTokensUsed: 900, estimatedTokens: 200 },
    candidates,
  );
  assert.equal(overTok.budgetOk, false);
  assert.equal(overTok.allowed.length, 0);

  const unknownRes = evaluateFleetResidencyAndHhi({ residency: "bogus" }, candidates);
  assert.equal(unknownRes.residency, "private");
  assert.deepEqual(unknownRes.allowed.map((c) => c.id), ["p1"]);
});
