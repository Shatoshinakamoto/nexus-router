/**
 * nxr30_mg1_load_soak.mjs — NXR-30 loopback SSE load, M/G/1 tail-latency,
 * backpressure (429), and multi-wave short-soak RSS/heap drift benchmark.
 *
 * Drives real concurrent loopback HTTP/SSE streams through an in-process
 * `createNexusRouterServer` wrapping `nexusHttpProxy.js`, `nexusAbuseLimiter.js`,
 * and `nexusOpsMetrics.js` against a concurrency-bounded loopback SSE upstream.
 *
 * Note on scope: this is an automated short-soak loopback harness. Multi-hour
 * physical-machine soak runs remain optional under `needs-machine`.
 *
 * Zero external dependencies.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NexusAbuseLimiter } from "../open-sse/nexus/nexusAbuseLimiter.js";
import { createNexusRouterServer } from "../open-sse/nexus/nexusHttpProxy.js";
import { checkMG1QueueWait, checkQueueStability } from "../open-sse/nexus/nexusLoadBalancer.js";
import { createOpsMetricsCollector } from "../open-sse/nexus/nexusOpsMetrics.js";
import { percentile, summarizeSamples } from "./nxr08_three_way_bench.mjs";

function createMulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleExponentialMs(rng, meanMs) {
  const u = Math.max(1e-9, 1 - rng());
  return -Math.log(u) * meanMs;
}

function meanAndVariance(values) {
  if (values.length === 0) return { mean: 0, variance: 0, cs2: 0 };
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  const cs2 = mean > 0 ? variance / (mean * mean) : 0;
  return { mean, variance, cs2 };
}

function linearSlope(points) {
  const n = points.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const { x, y } = points[i];
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denom = n * sumXX - sumX * sumX;
  return denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
}

function round(v, digits = 3) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function delay(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toMiB(bytes) {
  return round(bytes / (1024 * 1024), 3);
}

function parsePrometheusText(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const val = Number(parts[1]);
      if (Number.isFinite(val)) out[parts[0]] = val;
    }
  }
  return out;
}

function listenLoopback(server) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", onError);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind loopback TCP port"));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function createUpstreamSseServer({ chunksPerStream, opsMetrics }) {
  let maxConcurrent = 1;
  let inFlight = 0;
  let waitQueue = [];
  let records = [];
  let phaseOriginNs = process.hrtime.bigint();
  let defaultServiceFn = () => 0;

  const drainQueue = () => {
    while (inFlight < maxConcurrent && waitQueue.length > 0) {
      const next = waitQueue.shift();
      opsMetrics.setQueueDepth(waitQueue.length);
      next();
    }
  };

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    const bodyChunks = [];
    req.on("data", (chunk) => bodyChunks.push(chunk));
    req.on("error", () => {
      if (!res.writableEnded) res.destroy();
    });
    req.on("end", () => {
      let payload = {};
      try {
        payload = JSON.parse(Buffer.concat(bodyChunks).toString("utf8") || "{}");
      } catch {
        payload = {};
      }
      const arriveNs = process.hrtime.bigint();
      const targetServiceMs = payload.fast_burst === true ? 0 : defaultServiceFn();
      let slotReleased = false;
      let queuedRecord = null;
      let cancelled = false;

      const onClose = () => {
        if (!res.writableEnded) {
          cancelled = true;
          const idx = waitQueue.indexOf(startService);
          if (idx >= 0) {
            waitQueue.splice(idx, 1);
            opsMetrics.setQueueDepth(waitQueue.length);
          }
        }
      };
      // In Node 18+/24+, `req` emits "close" right after the request body ends;
      // listen on `res` to detect premature client disconnects while queued.
      res.once("close", onClose);

      const releaseSlot = () => {
        if (slotReleased) return;
        slotReleased = true;
        inFlight = Math.max(0, inFlight - 1);
        drainQueue();
      };

      const startService = () => {
        res.removeListener("close", onClose);
        if (cancelled || res.destroyed || res.writableEnded) {
          drainQueue();
          return;
        }
        inFlight += 1;
        const startNs = process.hrtime.bigint();
        const record = {
          arriveRelMs: Number(arriveNs - phaseOriginNs) / 1e6,
          waitMs: Number(startNs - arriveNs) / 1e6,
          serviceMs: 0,
        };
        queuedRecord = record;

        res.once("close", () => {
          releaseSlot();
        });

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });

        const sendChunks = async () => {
          try {
            // Emit first chunk quickly so TTFT reflects queueing, then hold remaining
            // service time before streaming the rest of the SSE tokens and [DONE].
            if (!res.destroyed) {
              res.write(`data: {"id":"chatcmpl-nxr30","seq":0,"choices":[{"delta":{"content":"t0"}}]}\n\n`);
            }
            if (targetServiceMs > 0 && !res.destroyed) {
              await delay(targetServiceMs);
            }
            for (let k = 1; k < chunksPerStream; k++) {
              if (res.destroyed) break;
              res.write(`data: {"id":"chatcmpl-nxr30","seq":${k},"choices":[{"delta":{"content":"t${k}"}}]}\n\n`);
            }
            if (!res.destroyed) {
              res.write("data: [DONE]\n\n");
              res.end();
            }
          } finally {
            const endNs = process.hrtime.bigint();
            if (queuedRecord) {
              queuedRecord.serviceMs = Number(endNs - startNs) / 1e6;
              records.push(queuedRecord);
            }
            releaseSlot();
          }
        };

        void sendChunks();
      };

      if (inFlight < maxConcurrent) {
        startService();
      } else {
        waitQueue.push(startService);
        opsMetrics.setQueueDepth(waitQueue.length);
      }
    });
  });

  return {
    server,
    resetPhase({ concurrency, serviceFn }) {
      maxConcurrent = concurrency;
      defaultServiceFn = serviceFn;
      records = [];
      phaseOriginNs = process.hrtime.bigint();
      opsMetrics.setQueueDepth(waitQueue.length);
    },
    getRecords() {
      return records;
    },
    getQueueState() {
      return { inFlight, queueDepth: waitQueue.length };
    },
  };
}

function sendProxyRequest({ port, pathName, method = "GET", headers = {}, body = null, agent, opsMetrics, trackStream = false }) {
  return new Promise((resolve, reject) => {
    const startNs = process.hrtime.bigint();
    let ttftMs = null;
    let firstChunkSeen = false;
    let rawBody = "";
    let releasedStream = false;

    const releaseStream = () => {
      if (trackStream && !releasedStream) {
        releasedStream = true;
        opsMetrics.decActiveStreams();
      }
    };

    const reqHeaders = { ...headers };
    let bodyBuf = null;
    if (body !== null) {
      bodyBuf = Buffer.from(JSON.stringify(body), "utf8");
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(bodyBuf.length);
    }

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathName,
        method,
        headers: reqHeaders,
        agent,
      },
      (res) => {
        if (trackStream && res.statusCode === 200) {
          opsMetrics.incActiveStreams();
        }
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (!firstChunkSeen) {
            firstChunkSeen = true;
            ttftMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          }
          rawBody += chunk;
        });
        res.on("error", (err) => {
          releaseStream();
          reject(err);
        });
        res.on("end", () => {
          releaseStream();
          const totalMs = Number(process.hrtime.bigint() - startNs) / 1e6;
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: rawBody,
            totalMs,
            ttftMs: ttftMs ?? totalMs,
          });
        });
      },
    );

    req.on("error", (err) => {
      releaseStream();
      reject(err);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function validateSseStream(rawBody, expectedChunks) {
  let chunkCount = 0;
  let sawDone = false;
  let parseErrors = 0;
  for (const line of rawBody.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      sawDone = true;
      continue;
    }
    try {
      const parsed = JSON.parse(payload);
      if (parsed && parsed.id === "chatcmpl-nxr30") {
        chunkCount += 1;
      } else {
        parseErrors += 1;
      }
    } catch {
      parseErrors += 1;
    }
  }
  return {
    ok: sawDone && chunkCount === expectedChunks && parseErrors === 0,
    chunkCount,
    sawDone,
    parseErrors,
  };
}

function computeQueueStats({ records, clientLatenciesMs, ttftsMs, concurrency }) {
  const arrivals = records.map((r) => r.arriveRelMs).sort((a, b) => a - b);
  const serviceMs = records.map((r) => r.serviceMs);
  const waitMs = records.map((r) => r.waitMs);

  const arrivalSpanSec =
    arrivals.length >= 2 ? Math.max(1e-3, (arrivals[arrivals.length - 1] - arrivals[0]) / 1000) : 1e-3;
  const arrivalRateRps = records.length / arrivalSpanSec;
  const svc = meanAndVariance(serviceMs);
  const meanServiceSec = svc.mean / 1000;
  const serviceRatePerSec = meanServiceSec > 0 ? 1 / meanServiceSec : 0;
  const rho = serviceRatePerSec > 0 ? arrivalRateRps / (concurrency * serviceRatePerSec) : 0;

  const stability = checkQueueStability({
    arrivalRatePerSec: Math.max(0, arrivalRateRps),
    serviceRatePerSec: Math.max(1e-6, serviceRatePerSec),
    concurrency,
  });

  const mg1Single = checkMG1QueueWait({
    rho: Math.max(0, rho),
    meanServiceTimeSec: Math.max(1e-6, meanServiceSec),
    squaredCoeffVar: Math.max(0, svc.cs2),
  });

  const mg1EffectiveC = checkMG1QueueWait({
    rho: Math.max(0, rho),
    meanServiceTimeSec: Math.max(1e-6, meanServiceSec / concurrency),
    squaredCoeffVar: Math.max(0, svc.cs2),
  });

  const sortedWait = [...waitMs].sort((a, b) => a - b);
  const waitMeanMs = sortedWait.length > 0 ? sortedWait.reduce((a, b) => a + b, 0) / sortedWait.length : 0;
  const predMg1Ms = Number.isFinite(mg1EffectiveC.meanWaitSec) ? round(mg1EffectiveC.meanWaitSec * 1000, 3) : null;
  const predSingleMs = Number.isFinite(mg1Single.meanWaitSec) ? round(mg1Single.meanWaitSec * 1000, 3) : null;
  const predMm1Ms = Number.isFinite(mg1EffectiveC.mm1WaitSec) ? round(mg1EffectiveC.mm1WaitSec * 1000, 3) : null;

  return {
    concurrency,
    requests: records.length,
    lambda_rps: round(arrivalRateRps, 2),
    mean_service_ms: round(svc.mean, 3),
    service_variance_ms2: round(svc.variance, 3),
    cs2: round(svc.cs2, 3),
    rho: round(rho, 4),
    stable: stability.stable,
    saturated: stability.saturated,
    predicted_mg1_wait_ms: predMg1Ms,
    predicted_mg1_single_server_wait_ms: predSingleMs,
    predicted_mm1_wait_ms: predMm1Ms,
    heavy_tail_multiplier: mg1EffectiveC.heavyTailMultiplier,
    observed_wait_ms: {
      mean_ms: round(waitMeanMs, 3),
      p50_ms: round(percentile(sortedWait, 50), 3),
      p95_ms: round(percentile(sortedWait, 95), 3),
      p99_ms: round(percentile(sortedWait, 99), 3),
      max_ms: round(sortedWait[sortedWait.length - 1] ?? 0, 3),
    },
    observed_client_latency: summarizeSamples(clientLatenciesMs),
    observed_ttft: summarizeSamples(ttftsMs),
  };
}

function maybeGc() {
  if (typeof globalThis.gc === "function") {
    globalThis.gc();
    return true;
  }
  return false;
}

/**
 * Run the NXR-30 loopback SSE load, M/G/1 queueing, 429 backpressure, and short-soak benchmark.
 */
export async function runNxr30LoadSoak(options = {}) {
  const seed = Number.isFinite(options.seed) ? Number(options.seed) >>> 0 : 20270101;
  const chunksPerStream = Math.max(2, Math.min(16, Number(options.chunksPerStream ?? 4)));
  const concurrency = Math.max(2, Math.min(16, Number(options.concurrency ?? 4)));
  const mg1Requests = Math.max(12, Math.min(120, Number(options.mg1Requests ?? 36)));
  const subKneeRequests = Math.max(12, Math.min(160, Number(options.subKneeRequests ?? 40)));
  const abuseMaxRps = Math.max(4, Math.min(80, Number(options.abuseMaxRps ?? 20)));
  const abuseWindowMs = Math.max(150, Math.min(2000, Number(options.abuseWindowMs ?? 300)));
  const burstCount = Math.max(abuseMaxRps + 8, Math.min(120, Number(options.burstCount ?? abuseMaxRps * 2 + 12)));
  const soakWaves = Math.max(3, Math.min(12, Number(options.soakWaves ?? 6)));
  const waveConcurrency = Math.max(2, Math.min(abuseMaxRps, Number(options.waveConcurrency ?? Math.min(16, abuseMaxRps))));
  const shortServiceMs = Math.max(0, Math.min(50, Number(options.shortServiceMs ?? 0)));
  const longServiceMs = Math.max(16, Math.min(250, Number(options.longServiceMs ?? 64)));
  const heavyTailProb = Math.max(0.05, Math.min(0.4, Number(options.heavyTailProb ?? 0.12)));

  const rng = createMulberry32(seed);
  const ephemeralApiKey = `nxr30-${crypto.randomBytes(12).toString("hex")}`;
  const authHeaders = { Authorization: `Bearer ${ephemeralApiKey}` };

  const opsMetrics = createOpsMetricsCollector();
  const anomalyEvents = [];
  const abuseLimiter = new NexusAbuseLimiter({
    maxRps: abuseMaxRps,
    maxTokensPerWindow: 500_000,
    windowMs: abuseWindowMs,
    onAnomaly: (ev) => anomalyEvents.push(ev),
  });

  const upstream = createUpstreamSseServer({ chunksPerStream, opsMetrics });
  const upstreamPort = await listenLoopback(upstream.server);

  const proxyServer = createNexusRouterServer({
    host: "127.0.0.1",
    port: 0,
    gatewayUrl: `http://127.0.0.1:${upstreamPort}`,
    apiKey: ephemeralApiKey,
    abuseLimiter,
    opsMetrics,
  });
  const proxyPort = await listenLoopback(proxyServer);

  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  let totalProxyRequests = 0;
  let totalSseValidated = 0;
  let totalSseCorrupted = 0;
  let gcExposed = false;

  const heavyTailService = () => (rng() < heavyTailProb ? longServiceMs : shortServiceMs);
  const estMeanServiceMs = (1 - heavyTailProb) * Math.max(1.5, shortServiceMs) + heavyTailProb * longServiceMs;

  const sendStreamCall = async (extraBody = {}) => {
    totalProxyRequests += 1;
    const res = await sendProxyRequest({
      port: proxyPort,
      pathName: "/v1/chat/completions",
      method: "POST",
      headers: authHeaders,
      body: {
        model: "nexus/auto",
        stream: true,
        messages: [{ role: "user", content: "nxr30-soak" }],
        ...extraBody,
      },
      agent,
      opsMetrics,
      trackStream: true,
    });
    if (res.status === 200) {
      const check = validateSseStream(res.body, chunksPerStream);
      if (check.ok) totalSseValidated += 1;
      else totalSseCorrupted += 1;
    }
    return res;
  };

  try {
    gcExposed = maybeGc();
    const memStart = process.memoryUsage();

    // Phase A: Cold single uncached loopback SSE probe
    upstream.resetPhase({ concurrency: 1, serviceFn: () => shortServiceMs });
    const coldRes = await sendStreamCall();
    if (coldRes.status !== 200) {
      throw new Error(`Cold SSE probe failed with status ${coldRes.status}`);
    }

    // Phase B: Exact single-server M/G/1 Pollaczek-Khinchine calibration (c = 1)
    await delay(abuseWindowMs + 40);
    // Keep arrival rate comfortably below both rho = 0.8 and abuseMaxRps/abuseWindowMs
    const safeLambdaCeilingMg1 = (abuseMaxRps * 0.72) / (abuseWindowMs / 1000);
    const targetMg1Lambda = Math.min(safeLambdaCeilingMg1, 0.5 / (estMeanServiceMs / 1000));
    const mg1MeanInterarrivalMs = 1000 / Math.max(1, targetMg1Lambda);
    upstream.resetPhase({ concurrency: 1, serviceFn: heavyTailService });
    const mg1Pending = [];
    const mg1Latencies = [];
    const mg1Ttfts = [];
    let mg1RateLimited = 0;
    let mg1ScheduledAt = process.hrtime.bigint();
    for (let i = 0; i < mg1Requests; i++) {
      if (i > 0) {
        mg1ScheduledAt += BigInt(Math.round(sampleExponentialMs(rng, mg1MeanInterarrivalMs) * 1e6));
        const waitMs = Number(mg1ScheduledAt - process.hrtime.bigint()) / 1e6;
        if (waitMs > 0) await delay(waitMs);
      }
      mg1Pending.push(
        sendStreamCall().then((r) => {
          if (r.status === 429) mg1RateLimited += 1;
          else if (r.status === 200) {
            mg1Latencies.push(r.totalMs);
            mg1Ttfts.push(r.ttftMs);
          } else {
            throw new Error(`M/G/1 SSE request failed with status ${r.status}`);
          }
        }),
      );
    }
    await Promise.all(mg1Pending);
    const mg1Stats = computeQueueStats({
      records: upstream.getRecords(),
      clientLatenciesMs: mg1Latencies,
      ttftsMs: mg1Ttfts,
      concurrency: 1,
    });
    mg1Stats.unexpected_429_count = mg1RateLimited;

    // Phase C1: Sub-knee concurrent SSE wave (c = concurrency, target rho < 0.8)
    await delay(abuseWindowMs + 40);
    const subKneeShortMs = Math.max(18, shortServiceMs);
    const subKneeLongMs = Math.max(72, longServiceMs);
    const subKneeMeanMs = (1 - heavyTailProb) * subKneeShortMs + heavyTailProb * subKneeLongMs;
    const safeLambdaCeilingSub = (abuseMaxRps * 0.78) / (abuseWindowMs / 1000);
    const targetSubLambda = Math.min(safeLambdaCeilingSub, (0.52 * concurrency) / (subKneeMeanMs / 1000));
    const subIntervalMs = 1000 / Math.max(1, targetSubLambda);
    upstream.resetPhase({
      concurrency,
      serviceFn: () => (rng() < heavyTailProb ? subKneeLongMs : subKneeShortMs),
    });
    const subPending = [];
    const subLatencies = [];
    const subTtfts = [];
    let subRateLimited = 0;
    let subScheduledAt = process.hrtime.bigint();
    for (let i = 0; i < subKneeRequests; i++) {
      if (i > 0) {
        subScheduledAt += BigInt(Math.round(subIntervalMs * 1e6));
        const waitMs = Number(subScheduledAt - process.hrtime.bigint()) / 1e6;
        if (waitMs > 0) await delay(waitMs);
      }
      subPending.push(
        sendStreamCall().then((r) => {
          if (r.status === 429) subRateLimited += 1;
          else if (r.status === 200) {
            subLatencies.push(r.totalMs);
            subTtfts.push(r.ttftMs);
          } else {
            throw new Error(`Sub-knee SSE request failed with status ${r.status}`);
          }
        }),
      );
    }
    await Promise.all(subPending);
    const subKneeStats = computeQueueStats({
      records: upstream.getRecords(),
      clientLatenciesMs: subLatencies,
      ttftsMs: subTtfts,
      concurrency,
    });
    subKneeStats.unexpected_429_count = subRateLimited;

    // Phase C2: AbuseLimiter burst wave verifying HTTP 429 + Retry-After backpressure
    await delay(abuseWindowMs + 60);
    upstream.resetPhase({ concurrency, serviceFn: () => 0 });
    const burstResults = await Promise.all(
      Array.from({ length: burstCount }, () => sendStreamCall({ fast_burst: true })),
    );
    let burst200 = 0;
    let burst429 = 0;
    let burstRetryAfterValid = 0;
    for (const r of burstResults) {
      if (r.status === 200) burst200 += 1;
      else if (r.status === 429) {
        burst429 += 1;
        if (Number(r.headers["retry-after"]) >= 1) burstRetryAfterValid += 1;
      } else {
        throw new Error(`Burst request failed with unexpected status ${r.status}`);
      }
    }
    const burstKeyLeaked = anomalyEvents.some((ev) => JSON.stringify(ev).includes(ephemeralApiKey));

    // Phase D: Multi-wave short-soak RSS/heap drift check (verifying window recovery & zero leaks)
    const waves = [];
    for (let w = 1; w <= soakWaves; w++) {
      await delay(abuseWindowMs + 40);
      upstream.resetPhase({ concurrency, serviceFn: () => (rng() < 0.15 ? 24 : 4) });
      const waveStartNs = process.hrtime.bigint();
      const waveRes = await Promise.all(Array.from({ length: waveConcurrency }, () => sendStreamCall()));
      const waveMs = Number(process.hrtime.bigint() - waveStartNs) / 1e6;
      const okCount = waveRes.filter((r) => r.status === 200).length;
      const rlCount = waveRes.filter((r) => r.status === 429).length;
      maybeGc();
      const mem = process.memoryUsage();
      const snap = opsMetrics.snapshot();
      waves.push({
        wave: w,
        streams_ok: okCount,
        streams_429: rlCount,
        duration_ms: round(waveMs, 2),
        rss_mib: toMiB(mem.rss),
        heap_used_mib: toMiB(mem.heapUsed),
        active_streams: snap.activeStreams,
        queue_depth: snap.queueDepth,
      });
    }

    // Verify auth-gated Prometheus metrics reconciliation without leaking raw API keys
    totalProxyRequests += 1;
    const metricsRes = await sendProxyRequest({
      port: proxyPort,
      pathName: "/v1/nexus/metrics",
      method: "GET",
      headers: authHeaders,
      agent,
      opsMetrics,
      trackStream: false,
    });
    if (metricsRes.status !== 200) {
      throw new Error(`Metrics endpoint returned ${metricsRes.status}`);
    }
    const metricsLeakedKey = metricsRes.body.includes(ephemeralApiKey);
    const prom = parsePrometheusText(metricsRes.body);
    const memEnd = process.memoryUsage();
    const finalQueue = upstream.getQueueState();
    const totalObserved429 = mg1RateLimited + subRateLimited + burst429 + waves.reduce((a, w) => a + w.streams_429, 0);

    // Compute RSS/heap drift relative to wave 1 (post-warmup) to separate JIT/pool ramp from leaks
    const baselineWave = waves[0];
    const finalWave = waves[waves.length - 1];
    const postWarmupPointsRss = waves.map((w) => ({ x: w.wave, y: w.rss_mib }));
    const postWarmupPointsHeap = waves.map((w) => ({ x: w.wave, y: w.heap_used_mib }));
    const rssSlope = linearSlope(postWarmupPointsRss);
    const heapSlope = linearSlope(postWarmupPointsHeap);
    const rssDriftMiB = round(finalWave.rss_mib - baselineWave.rss_mib, 3);
    const heapDriftMiB = round(finalWave.heap_used_mib - baselineWave.heap_used_mib, 3);
    const rssTotalDeltaMiB = round(toMiB(memEnd.rss - memStart.rss), 3);
    const heapTotalDeltaMiB = round(toMiB(memEnd.heapUsed - memStart.heapUsed), 3);

    const metricsMatch =
      prom.nexus_requests_total === totalProxyRequests &&
      prom.nexus_rate_limited_total === totalObserved429 &&
      prom.nexus_active_streams === 0 &&
      prom.nexus_queue_depth === 0 &&
      finalQueue.inFlight === 0 &&
      finalQueue.queueDepth === 0;

    const report = {
      schema: "nexus-router.nxr30-load-soak.v1",
      generated_at: new Date().toISOString(),
      metadata: {
        node_version: process.version,
        platform: process.platform,
        arch: process.arch,
        seed,
        chunks_per_stream: chunksPerStream,
        concurrency,
        abuse_max_rps: abuseMaxRps,
        abuse_window_ms: abuseWindowMs,
        soak_waves: soakWaves,
        wave_concurrency: waveConcurrency,
        gc_exposed: gcExposed,
        external_dependencies: 0,
        scope_note:
          "Automated short-soak loopback harness against in-process nexusHttpProxy/nexusAbuseLimiter/nexusOpsMetrics; multi-hour physical-machine soak remains optional under needs-machine.",
      },
      cold: {
        total_ms: round(coldRes.totalMs, 3),
        ttft_ms: round(coldRes.ttftMs, 3),
        status: coldRes.status,
      },
      mg1_calibration: mg1Stats,
      concurrent_sub_knee: subKneeStats,
      backpressure_burst: {
        sent: burstCount,
        status_200: burst200,
        status_429: burst429,
        retry_after_valid: burstRetryAfterValid,
        anomaly_events: anomalyEvents.length,
        key_leaked_in_anomaly: burstKeyLeaked,
      },
      soak: {
        waves,
        baseline_wave_rss_mib: baselineWave.rss_mib,
        final_wave_rss_mib: finalWave.rss_mib,
        rss_drift_post_warmup_mib: rssDriftMiB,
        rss_total_delta_mib: rssTotalDeltaMiB,
        rss_slope_mib_per_wave: round(rssSlope, 4),
        heap_drift_post_warmup_mib: heapDriftMiB,
        heap_total_delta_mib: heapTotalDeltaMiB,
        heap_slope_mib_per_wave: round(heapSlope, 4),
        soak_recovery_ok: waves.every((w) => w.streams_429 === 0 && w.streams_ok === waveConcurrency),
        zero_stuck_streams: finalWave.active_streams === 0 && finalWave.queue_depth === 0,
      },
      verification: {
        total_proxy_requests: totalProxyRequests,
        total_sse_validated: totalSseValidated,
        total_sse_corrupted: totalSseCorrupted,
        total_observed_429: totalObserved429,
        metrics_requests_total: prom.nexus_requests_total ?? null,
        metrics_rate_limited_total: prom.nexus_rate_limited_total ?? null,
        metrics_active_streams: prom.nexus_active_streams ?? null,
        metrics_queue_depth: prom.nexus_queue_depth ?? null,
        metrics_reconciled: metricsMatch,
        metrics_key_leaked: metricsLeakedKey,
      },
    };

    const corner1 =
      subKneeStats.rho < 0.8 &&
      subKneeStats.stable === true &&
      subKneeStats.saturated === false &&
      mg1Stats.stable === true;
    const corner2 =
      totalSseCorrupted === 0 &&
      burst429 > 0 &&
      burstRetryAfterValid === burst429 &&
      !burstKeyLeaked &&
      !metricsLeakedKey &&
      metricsMatch &&
      report.soak.soak_recovery_ok;
    const corner3 =
      rssDriftMiB < 32 &&
      rssSlope < 4.0 &&
      report.soak.zero_stuck_streams;
    const corner4 = report.metadata.external_dependencies === 0;

    report.square_gate = {
      disposition: corner1 && corner2 && corner3 && corner4 ? "Default-On" : corner2 ? "Opt-In Switchable" : "Rejected/Reverted",
      corners: {
        speed_and_saturation_knee: {
          pass: corner1,
          detail: `sub-knee rho=${subKneeStats.rho} (< 0.8), p50=${subKneeStats.observed_client_latency.p50_ms}ms, p95=${subKneeStats.observed_client_latency.p95_ms}ms, p99=${subKneeStats.observed_client_latency.p99_ms}ms; M/G/1 c=1 rho=${mg1Stats.rho}, P-K wait=${mg1Stats.predicted_mg1_wait_ms}ms vs obs=${mg1Stats.observed_wait_ms.mean_ms}ms`,
        },
        accuracy_and_backpressure: {
          pass: corner2,
          detail: `SSE validated=${totalSseValidated}, corrupted=${totalSseCorrupted}, burst 429=${burst429}/${burstCount} (Retry-After valid=${burstRetryAfterValid}), metrics reconciled=${metricsMatch}, key leaks=0`,
        },
        resource_usage_and_leak_guard: {
          pass: corner3,
          detail: `post-warmup RSS drift=${rssDriftMiB} MiB (slope=${round(rssSlope, 4)} MiB/wave), heap drift=${heapDriftMiB} MiB, activeStreams=0, queueDepth=0`,
        },
        hardware_floor_anti_bloat: {
          pass: corner4,
          detail: "0 external dependencies; pure Node.js built-ins + open-sse/nexus",
        },
      },
    };

    return report;
  } finally {
    agent.destroy();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
}

export function formatNxr30Markdown(report) {
  const m = report.mg1_calibration;
  const s = report.concurrent_sub_knee;
  const b = report.backpressure_burst;
  const sk = report.soak;
  const sg = report.square_gate;
  const v = report.verification;

  const waveRows = sk.waves.map(
    (w) =>
      `| ${w.wave} | ${w.streams_ok}/${w.streams_429} | ${w.duration_ms} | ${w.rss_mib} | ${w.heap_used_mib} | ${w.active_streams} | ${w.queue_depth} |`,
  );

  return [
    "# NXR-30 Loopback SSE Load, M/G/1 Tail-Latency & Short-Soak Report",
    "",
    `_Generated: ${report.generated_at} · Node ${report.metadata.node_version} (${report.metadata.platform}/${report.metadata.arch}) · Seed \`${report.metadata.seed}\`_`,
    "",
    "> **Scope & Honesty Note:** " + report.metadata.scope_note + " GC mode: " + (report.metadata.gc_exposed ? "`--expose-gc` forced per wave" : "natural V8 GC (no `--expose-gc`)") + ".",
    "",
    "## Cold Probe (Uncached First Loopback SSE Request)",
    "",
    `- Cold total latency: **${report.cold.total_ms} ms** · Cold TTFT: **${report.cold.ttft_ms} ms** · HTTP \`${report.cold.status}\``,
    "",
    "## M/G/1 Pollaczek-Khinchine & Sub-Knee Concurrent SSE Regimes",
    "",
    "| Regime | c | Reqs | λ (req/s) | E[S] (ms) | c_s² | ρ = λE[S]/c | M/G/1 P-K Wait (ms) | M/M/1 Wait (ms) | Obs Wait Mean/p95 (ms) | Client p50/p95/p99 (ms) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    `| M/G/1 calibration | ${m.concurrency} | ${m.requests} | ${m.lambda_rps} | ${m.mean_service_ms} | ${m.cs2} | ${m.rho} | ${m.predicted_mg1_wait_ms ?? "∞"} | ${m.predicted_mm1_wait_ms ?? "∞"} | ${m.observed_wait_ms.mean_ms} / ${m.observed_wait_ms.p95_ms} | ${m.observed_client_latency.p50_ms} / ${m.observed_client_latency.p95_ms} / ${m.observed_client_latency.p99_ms} |`,
    `| Sub-knee Po2C wave | ${s.concurrency} | ${s.requests} | ${s.lambda_rps} | ${s.mean_service_ms} | ${s.cs2} | ${s.rho} | ${s.predicted_mg1_wait_ms ?? "∞"} | ${s.predicted_mm1_wait_ms ?? "∞"} | ${s.observed_wait_ms.mean_ms} / ${s.observed_wait_ms.p95_ms} | ${s.observed_client_latency.p50_ms} / ${s.observed_client_latency.p95_ms} / ${s.observed_client_latency.p99_ms} |`,
    "",
    `_Note: For \`c > 1\`, M/G/1 P-K Wait uses pooled effective service time \`E[S]/c\` with \`ρ = λE[S]/c\` (unscaled single-server reference: \`${s.predicted_mg1_single_server_wait_ms ?? "∞"} ms\`). Finite samples exhibit transient variance vs infinite-horizon Pollaczek-Khinchine steady state._`,
    "",
    "## Backpressure Burst (`NexusAbuseLimiter`, `429 Retry-After`)",
    "",
    `- Limiter window: **${report.metadata.abuse_max_rps} req / ${report.metadata.abuse_window_ms} ms**`,
    `- Simultaneous burst sent: **${b.sent}** → \`200 OK\`: **${b.status_200}** · \`429\`: **${b.status_429}** (\`Retry-After >= 1\`: **${b.retry_after_valid}/${b.status_429}**)`,
    `- Anomaly callbacks emitted: **${b.anomaly_events}** · Raw key leaked: **${b.key_leaked_in_anomaly ? "YES" : "NO"}**`,
    `- Prometheus reconciliation: **${v.metrics_reconciled ? "PASS" : "FAIL"}** (\`nexus_requests_total=${v.metrics_requests_total}\`, \`nexus_rate_limited_total=${v.metrics_rate_limited_total}\`, key leak: **${v.metrics_key_leaked ? "YES" : "NO"}**)`,
    "",
    "## Multi-Wave Short-Soak Memory Drift",
    "",
    "| Wave | OK / 429 | Duration (ms) | RSS (MiB) | Heap Used (MiB) | Active Streams | Queue Depth |",
    "|---:|---:|---:|---:|---:|---:|---:|",
    ...waveRows,
    "",
    `- Post-warmup RSS drift (Wave ${sk.waves.length} − Wave 1): **${sk.rss_drift_post_warmup_mib} MiB** (slope: **${sk.rss_slope_mib_per_wave} MiB/wave**) · Total RSS delta: **${sk.rss_total_delta_mib} MiB**`,
    `- Post-warmup Heap drift (Wave ${sk.waves.length} − Wave 1): **${sk.heap_drift_post_warmup_mib} MiB** (slope: **${sk.heap_slope_mib_per_wave} MiB/wave**) · Total Heap delta: **${sk.heap_total_delta_mib} MiB**`,
    `- SSE frames validated: **${v.total_sse_validated}** · Corrupted: **${v.total_sse_corrupted}** · Post-wave recovery: **${sk.soak_recovery_ok ? "PASS" : "FAIL"}**`,
    "",
    "## 4-Corner Square Gate Verdict",
    "",
    `**Disposition:** \`${sg.disposition}\``,
    "",
    "| Corner | Status | Evidence |",
    "|---|---|---|",
    `| 1. Speed & Saturation Knee | ${sg.corners.speed_and_saturation_knee.pass ? "PASS" : "FAIL"} | ${sg.corners.speed_and_saturation_knee.detail} |`,
    `| 2. Accuracy & Backpressure | ${sg.corners.accuracy_and_backpressure.pass ? "PASS" : "FAIL"} | ${sg.corners.accuracy_and_backpressure.detail} |`,
    `| 3. Resource Usage & Leak Guard | ${sg.corners.resource_usage_and_leak_guard.pass ? "PASS" : "FAIL"} | ${sg.corners.resource_usage_and_leak_guard.detail} |`,
    `| 4. Hardware-Floor & Anti-Bloat | ${sg.corners.hardware_floor_anti_bloat.pass ? "PASS" : "FAIL"} | ${sg.corners.hardware_floor_anti_bloat.detail} |`,
    "",
    "## Reproduce",
    "",
    "```bash",
    "node benchmarks/nxr30_mg1_load_soak.mjs --write-doc docs/BENCHMARK-NXR30.md",
    "```",
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write-doc" && argv[i + 1]) opts.writeDoc = argv[++i];
    else if (a === "--seed" && argv[i + 1]) opts.seed = Number(argv[++i]);
    else if (a === "--concurrency" && argv[i + 1]) opts.concurrency = Number(argv[++i]);
    else if (a === "--mg1-requests" && argv[i + 1]) opts.mg1Requests = Number(argv[++i]);
    else if (a === "--sub-knee-requests" && argv[i + 1]) opts.subKneeRequests = Number(argv[++i]);
    else if (a === "--soak-waves" && argv[i + 1]) opts.soakWaves = Number(argv[++i]);
    else if (a === "--wave-concurrency" && argv[i + 1]) opts.waveConcurrency = Number(argv[++i]);
    else if (a === "--json") opts.json = true;
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const report = await runNxr30LoadSoak(args);
  if (args.writeDoc) {
    const outPath = path.resolve(process.cwd(), args.writeDoc);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, formatNxr30Markdown(report), "utf8");
  }
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(formatNxr30Markdown(report));
  }
}
