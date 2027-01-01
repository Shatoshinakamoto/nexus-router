import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_KEYS,
  NexusAbuseLimiter,
  createNexusRouterServer,
} from "../../open-sse/nexus/index.js";

test("NXR-35: NexusAbuseLimiter enforces RPS, token budget, bounded LRU, and anomaly callback", () => {
  assert.equal(MAX_KEYS, 4096);
  const anomalies = [];
  const limiter = new NexusAbuseLimiter({
    maxRps: 2,
    maxTokensPerWindow: 100,
    windowMs: 1000,
    maxKeys: 3,
    onAnomaly: (ev) => anomalies.push(ev),
  });

  const rawKey = "sk-secret-key-123";
  assert.equal(limiter.checkRequest({ key: rawKey, tokens: 40, nowMs: 1000 }).allowed, true);
  assert.equal(limiter.checkRequest({ key: rawKey, tokens: 40, nowMs: 1100 }).allowed, true);

  const blocked = limiter.checkRequest({ key: rawKey, tokens: 10, nowMs: 1200 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "rps_limit_exceeded");
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(anomalies.length, 1);
  assert.ok(!JSON.stringify(anomalies).includes(rawKey), "must never leak raw API key");

  // Token budget check on a fresh key
  const tokBlocked = limiter.checkRequest({ key: "sk-other", tokens: 150, nowMs: 1000 });
  assert.equal(tokBlocked.allowed, false);
  assert.equal(tokBlocked.reason, "token_budget_exceeded");

  // Bounded LRU eviction (maxKeys = 3)
  limiter.checkRequest({ key: "k1", nowMs: 2000 });
  limiter.checkRequest({ key: "k2", nowMs: 2000 });
  limiter.checkRequest({ key: "k3", nowMs: 2000 });
  limiter.checkRequest({ key: "k4", nowMs: 2000 });
  assert.equal(limiter.buckets.size, 3);
});

test("NXR-35: createNexusHttpProxy returns 429 with Retry-After when abuseLimiter triggers", async () => {
  const limiter = new NexusAbuseLimiter({ maxRps: 1, windowMs: 10_000 });
  const proxy = createNexusRouterServer({
    port: 0,
    apiKey: "test-proxy-key",
    abuseLimiter: limiter,
  });
  const addr = await new Promise((resolve) => {
    proxy.listen(0, "127.0.0.1", () => resolve(proxy.address()));
  });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const headers = { Authorization: "Bearer test-proxy-key" };
    const r1 = await fetch(`${baseUrl}/v1/security/alerts`, { headers });
    assert.equal(r1.status, 200);

    const r2 = await fetch(`${baseUrl}/v1/security/alerts`, { headers });
    assert.equal(r2.status, 429);
    assert.ok(Number(r2.headers.get("retry-after")) >= 1);
  } finally {
    await new Promise((resolve) => proxy.close(resolve));
  }
});
