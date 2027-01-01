/**
 * nexusOpsMetrics.js — NXR-36 graceful SIGTERM/drain controller, Prometheus
 * text exposition (/v1/nexus/metrics), and atomic config hot-reload helper.
 *
 * Security controls:
 *   - Zero raw API key labels in Prometheus metrics (CWE-532).
 *   - Config hot-reload validates before swapping and preserves prior config on error.
 */

export function createOpsMetricsCollector() {
  const state = {
    activeStreams: 0,
    queueDepth: 0,
    po2cRejectionsTotal: 0,
    rateLimitedTotal: 0,
    dedupModelsCount: 0,
    requestsTotal: 0,
  };

  return {
    incRequests() {
      state.requestsTotal += 1;
    },
    incActiveStreams() {
      state.activeStreams += 1;
    },
    decActiveStreams() {
      state.activeStreams = Math.max(0, state.activeStreams - 1);
    },
    setQueueDepth(depth) {
      state.queueDepth = Number.isFinite(depth) && depth >= 0 ? Math.trunc(depth) : 0;
    },
    incPo2cRejections() {
      state.po2cRejectionsTotal += 1;
    },
    incRateLimited() {
      state.rateLimitedTotal += 1;
    },
    setDedupModelsCount(count) {
      state.dedupModelsCount = Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0;
    },
    snapshot() {
      return { ...state };
    },
  };
}

/**
 * Formats an ops metrics snapshot in Prometheus text exposition format.
 * Never emits raw API keys or tenant identifiers.
 * @param {ReturnType<ReturnType<typeof createOpsMetricsCollector>["snapshot"]>} snapshot
 * @returns {string}
 */
export function formatPrometheusMetrics(snapshot) {
  const lines = [
    "# HELP nexus_active_streams Current number of active streaming responses",
    "# TYPE nexus_active_streams gauge",
    `nexus_active_streams ${snapshot.activeStreams}`,
    "# HELP nexus_queue_depth Current request queue depth",
    "# TYPE nexus_queue_depth gauge",
    `nexus_queue_depth ${snapshot.queueDepth}`,
    "# HELP nexus_po2c_rejections_total Total Power-of-Two-Choices peer rejections",
    "# TYPE nexus_po2c_rejections_total counter",
    `nexus_po2c_rejections_total ${snapshot.po2cRejectionsTotal}`,
    "# HELP nexus_rate_limited_total Total requests rejected by abuse rate limiter",
    "# TYPE nexus_rate_limited_total counter",
    `nexus_rate_limited_total ${snapshot.rateLimitedTotal}`,
    "# HELP nexus_dedup_models_count Number of deduplicated models in catalog",
    "# TYPE nexus_dedup_models_count gauge",
    `nexus_dedup_models_count ${snapshot.dedupModelsCount}`,
    "# HELP nexus_requests_total Total HTTP requests handled",
    "# TYPE nexus_requests_total counter",
    `nexus_requests_total ${snapshot.requestsTotal}`,
  ];
  return lines.join("\n") + "\n";
}

/**
 * Creates a graceful SIGTERM/drain controller.
 * @param {{ server?: { close?: (cb: () => void) => void }, graceMs?: number }} [options]
 */
export function createDrainController(options = {}) {
  const graceMs = Number.isFinite(options.graceMs) && options.graceMs >= 0 ? options.graceMs : 5000;
  let draining = false;
  let active = 0;
  const waiters = [];

  function notifyIfIdle() {
    if (draining && active === 0) {
      while (waiters.length > 0) {
        const resolve = waiters.shift();
        resolve(true);
      }
    }
  }

  return {
    isDraining() {
      return draining;
    },
    activeStreams() {
      return active;
    },
    trackStream() {
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active = Math.max(0, active - 1);
        notifyIfIdle();
      };
    },
    async beginDrain() {
      draining = true;
      if (options.server && typeof options.server.close === "function") {
        options.server.close(() => {});
      }
      if (active === 0) return true;
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), graceMs);
        waiters.push((clean) => {
          clearTimeout(timer);
          resolve(clean);
        });
      });
    },
  };
}

/**
 * Atomic config hot-reload helper: validates candidate config before swapping,
 * preserving the previous valid config on validation failure.
 * @template T
 * @param {{ initialConfig: T, validate?: (cfg: unknown) => T }} options
 */
export function createAtomicConfigReloader(options) {
  let current = structuredClone(options.initialConfig);
  const validate = typeof options.validate === "function" ? options.validate : (x) => x;

  return {
    get() {
      return structuredClone(current);
    },
    reload(nextConfig) {
      const validated = validate(nextConfig);
      current = structuredClone(validated);
      return this.get();
    },
  };
}
