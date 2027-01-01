import test from "node:test";
import assert from "node:assert/strict";
import {
  createDrainController,
  createOpsMetricsCollector,
  formatPrometheusMetrics,
  createAtomicConfigReloader,
  createNexusRouterServer,
} from "../../open-sse/nexus/index.js";

test("NXR-36: drain controller, Prometheus metrics, and atomic config reloader", async () => {
  const metrics = createOpsMetricsCollector();
  metrics.incRequests();
  metrics.incActiveStreams();
  metrics.setQueueDepth(3);
  metrics.incPo2cRejections();
  metrics.setDedupModelsCount(12);

  const prom = formatPrometheusMetrics(metrics.snapshot());
  assert.ok(prom.includes("nexus_active_streams 1"));
  assert.ok(prom.includes("nexus_queue_depth 3"));
  assert.ok(prom.includes("nexus_po2c_rejections_total 1"));
  assert.ok(prom.includes("nexus_dedup_models_count 12"));
  assert.ok(!prom.includes("sk-"));

  const drain = createDrainController({ graceMs: 500 });
  const release = drain.trackStream();
  assert.equal(drain.activeStreams(), 1);
  setTimeout(release, 20);
  const clean = await drain.beginDrain();
  assert.equal(clean, true);
  assert.equal(drain.isDraining(), true);

  const reloader = createAtomicConfigReloader({
    initialConfig: { maxRps: 10 },
    validate: (cfg) => {
      if (!cfg || typeof cfg.maxRps !== "number" || cfg.maxRps <= 0) {
        throw new Error("invalid maxRps");
      }
      return cfg;
    },
  });
  assert.throws(() => reloader.reload({ maxRps: -1 }), /invalid maxRps/);
  assert.deepEqual(reloader.get(), { maxRps: 10 });
  assert.deepEqual(reloader.reload({ maxRps: 25 }), { maxRps: 25 });
});

test("NXR-36: /v1/nexus/metrics is auth-gated and returns Prometheus text", async () => {
  const proxy = createNexusRouterServer({ port: 0, apiKey: "metrics-secret" });
  const addr = await new Promise((resolve) => {
    proxy.listen(0, "127.0.0.1", () => resolve(proxy.address()));
  });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const unauth = await fetch(`${baseUrl}/v1/nexus/metrics`);
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${baseUrl}/v1/nexus/metrics`, {
      headers: { Authorization: "Bearer metrics-secret" },
    });
    assert.equal(auth.status, 200);
    const text = await auth.text();
    assert.ok(text.includes("nexus_requests_total 1"));
    assert.ok(!text.includes("metrics-secret"));
  } finally {
    await new Promise((resolve) => proxy.close(resolve));
  }
});
