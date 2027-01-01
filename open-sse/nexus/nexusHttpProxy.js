/**
 * nexusHttpProxy.js — NXR-07 standalone OpenAI/Anthropic/Hermes/OpenClaw public endpoint server.
 *
 * Security controls:
 *   - Loopback default (127.0.0.1:20128). Refuses non-loopback bind without explicit apiKey (CWE-306).
 *   - Constant-time Bearer token comparison via crypto.timingSafeEqual (CWE-208).
 *   - Upstream URL validated via resolveNexusP2pBaseUrl (HTTPS off-loopback, no userinfo, CWE-319/918).
 *   - redirect: "error" on every upstream fetch (CWE-601 / CWE-918).
 *   - Body cap 4 MiB (CWE-400), strict tenant-scoped peer moderation (CWE-639), X-P2P-Exclude-Peers
 *     header emission (NXR-05, max 64 hashed public peer IDs), explicit blocked-peer refusal (403).
 *   - Never logs caller API keys or raw upstream credentials (CWE-532).
 */
import crypto from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import { deduplicateNexusCatalog, resolveGeneralizedRoute, stripNexusPrefix } from "./nexusCatalogDedup.js";
import { buildClientPresets } from "./nexusClientPresets.js";
import { DASHBOARD_CSP, DASHBOARD_HTML, DASHBOARD_JS } from "./nexusDashboardUi.js";
import { resolveNexusP2pBaseUrl, resolveNexusP2pRequest, NexusP2pSelectorError } from "./nexusP2p.js";
import { PeerModerationError, PeerModerationStore } from "./nexusPeerModeration.js";
import { filterCatalogByRangeRule } from "./nexusRangeCombo.js";
import { OffHoursBurstMonitor, verifyPackManifestSignature } from "./nexusSecurityGuard.js";
import { computeEvalCacheKey, listToolLoopPresets } from "./nexusToolLoopPreset.js";
import { listReviewComboPresets, listSmolSwarmRoles, parseRunBudgetHeader } from "./nexusReviewPresets.js";
import { parseLoopPoolHeader } from "./nexusLoopPool.js";
import { classifyNetworkTier, checkQueueStability, pickPowerOfTwo } from "./nexusLoadBalancer.js";
import { estimateErasureStorage, evaluateRoofline } from "./nexusStorageRouter.js";
import { evaluateNetBlackHoleGain, estimateMTTDL } from "./nexusSelfCost.js";
import {
  daemonRamBudgetMiB,
  estimateLoopTokenCost,
  selectTsChecker,
  sliceDiagnosticsTopK,
} from "./nexusRouteCGovernor.js";
import {
  computeUnitCostPer1M,
  checkEconomicCorridor,
  simulateEcosystemTrajectory,
  computeConcentrationHHI,
} from "./nexusFairEconomics.js";
import { createOpsMetricsCollector, formatPrometheusMetrics } from "./nexusOpsMetrics.js";
import { evaluatePhysicsTelemetry as ePhys, planWaitDag } from "./nexusWaitDagPhysicsGui.js";
import { buildRedactedReproCapsule as rCap, evaluateFleetResidencyAndHhi as eRes, evaluateOpenLifeSafetyCard as eOl } from "./nexusWaveN3Governance.js";
import { handleF9a33dfUpstream as f9 } from "../../src/lib/nexus/sseUpstreamGuards.mjs";

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_PLAN_BODY_BYTES = 16 * 1024;
const WAIT_SESSION_RE = /^[A-Za-z0-9._:-]{1,96}$/;
const SAFE_HEADER_VALUE_RE = /^[\x20-\x7E]{1,256}$/;
const ROOFLINE_KEYS = ["peakGflops", "memBandwidthGBs", "arithmeticIntensity", "activeBytesGB"];
const QUEUE_KEYS = ["arrivalRatePerSec", "serviceRatePerSec", "concurrency"];
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 20128;

function isLoopbackHost(host) {
  const h = String(host || "").replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function hashTenant(token) {
  if (!token) return "local-loopback";
  return "key-" + crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  const capLabel =
    maxBytes === MAX_BODY_BYTES
      ? "4 MiB"
      : maxBytes === MAX_PLAN_BODY_BYTES
        ? "16 KiB"
        : `${maxBytes} bytes`;
  const declaredLen = Number(req.headers["content-length"]);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return Promise.reject(new PeerModerationError(`request body exceeds ${capLabel} cap`, 413));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return;
      total += chunk.length;
      if (total > maxBytes) {
        rejected = true;
        reject(new PeerModerationError(`request body exceeds ${capLabel} cap`, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!rejected) resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

async function readJsonObject(req, maxBytes) {
  const raw = await readBody(req, maxBytes);
  let body;
  try {
    body = JSON.parse(raw.toString("utf8") || "{}");
  } catch {
    return { ok: false, error: "invalid JSON body" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "JSON body must be an object" };
  }
  return { ok: true, body };
}

function extractBearer(req) {
  const auth = req.headers.authorization || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const xKey = req.headers["x-api-key"];
  return typeof xKey === "string" ? xKey.trim() : "";
}

function applyWaitSessionHeaders(reqHeaders, outHeaders) {
  const raw = reqHeaders["x-nexus-wait-session"];
  if (raw === undefined || raw === null || raw === "") return { ok: true, waitSession: null };
  if (typeof raw !== "string" || !WAIT_SESSION_RE.test(raw)) {
    return { ok: false, error: "invalid x-nexus-wait-session header" };
  }
  outHeaders["X-Nexus-Wait-Session"] = raw;
  outHeaders["X-Nexus-Non-Interrupting"] = "1";
  return { ok: true, waitSession: raw };
}

function copyOptionalSafeHeader(reqHeaders, outHeaders, srcKey, destKey) {
  const val = reqHeaders[srcKey];
  if (typeof val === "string" && SAFE_HEADER_VALUE_RE.test(val)) {
    outHeaders[destKey] = val;
  }
}

/**
 * Create a configured `nexus-router` HTTP server.
 * @param {{ host?: string, port?: number, gatewayUrl: string, gatewayApiKey?: string, apiKey?: string, moderationStore?: PeerModerationStore, fetchImpl?: typeof fetch }} opts
 */
export function createNexusRouterServer(opts) {
  const host = opts.host || DEFAULT_HOST;
  const port = opts.port ?? DEFAULT_PORT;
  const apiKey = opts.apiKey || "";
  if (!isLoopbackHost(host) && !apiKey) {
    throw new Error("Refusing to bind nexus-router to a non-loopback host without an explicit API key (CWE-306).");
  }
  const gatewayBase = resolveNexusP2pBaseUrl(opts.gatewayUrl);
  const gatewayApiKey = opts.gatewayApiKey || "";
  const moderation = opts.moderationStore || new PeerModerationStore();
  const burstMonitor = opts.burstMonitor || new OffHoursBurstMonitor();
  const abuseLimiter = opts.abuseLimiter || null;
  const opsMetrics = opts.opsMetrics || createOpsMetricsCollector();
  const doFetch = opts.fetchImpl || fetch;

  const upstreamHeaders = (extra = {}) => {
    const h = { ...extra };
    if (gatewayApiKey) h.Authorization = `Bearer ${gatewayApiKey}`;
    return h;
  };

  const fetchJsonOptional = async (suffix) => {
    try {
      const r = await doFetch(`${gatewayBase}${suffix}`, {
        method: "GET",
        headers: upstreamHeaders(),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port}`);
      const p = url.pathname;
      const m = (req.method || "GET").toUpperCase();

      if (m === "GET" && (p === "/" || p === "/ui")) {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": DASHBOARD_CSP,
          "X-Content-Type-Options": "nosniff",
        });
        res.end(DASHBOARD_HTML);
        return;
      }

      if (m === "GET" && p === "/ui/app.js") {
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Security-Policy": DASHBOARD_CSP,
          "X-Content-Type-Options": "nosniff",
        });
        res.end(DASHBOARD_JS);
        return;
      }

      if (m === "GET" && p === "/health") {
        return sendJson(res, 200, { status: "ok", service: "nexus-router", gateway: gatewayBase });
      }

      const callerToken = extractBearer(req);
      if (apiKey && !safeEqual(callerToken, apiKey)) {
        return sendJson(res, 401, { error: { message: "unauthorized", code: "unauthenticated" } });
      }
      // Tenant ID is derived by SHA-256 prefix (never storing raw API keys, CWE-532 / CWE-639).
      const tenant = hashTenant(callerToken);
      opsMetrics.incRequests();
      burstMonitor.record(tenant, p);

      if (abuseLimiter) {
        const limitVerdict = abuseLimiter.checkRequest({ key: callerToken || tenant });
        if (!limitVerdict.allowed) {
          opsMetrics.incRateLimited();
          const body = JSON.stringify({
            error: { message: "rate limit exceeded", code: "rate_limited", reason: limitVerdict.reason },
          });
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            "Retry-After": String(limitVerdict.retryAfterSeconds),
            "X-Content-Type-Options": "nosniff",
          });
          res.end(body);
          return;
        }
      }

      if (m === "GET" && p === "/v1/nexus/metrics") {
        const metricsText = formatPrometheusMetrics(opsMetrics.snapshot());
        res.writeHead(200, {
          "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
          "Content-Length": Buffer.byteLength(metricsText),
          "X-Content-Type-Options": "nosniff",
        });
        res.end(metricsText);
        return;
      }

      if (m === "GET" && p === "/v1/security/alerts") {
        return sendJson(res, 200, { ok: true, alerts: burstMonitor.recentAlerts(tenant) });
      }

      if (m === "POST" && p === "/v1/security/verify-manifest") {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          return sendJson(res, 400, { error: { message: "invalid JSON body", code: "bad_request" } });
        }
        if (typeof body.manifest_raw !== "string") {
          return sendJson(res, 400, { error: { message: "manifest_raw must be a string", code: "bad_request" } });
        }
        const verdict = verifyPackManifestSignature(body.manifest_raw, body.public_key_hex, body.signature_hex);
        return sendJson(res, verdict.ok ? 200 : 422, { ok: verdict.ok, reason: verdict.reason });
      }

      if (m === "POST" && p === "/v1/nexus/storage-estimate") {
        const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!parsed.ok) {
          return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
        }
        const { body } = parsed;
        try {
          const storage = estimateErasureStorage({
            baseGB: body.baseGB,
            deltasCount: body.deltasCount,
            deltaGB: body.deltaGB,
            kvSessions: body.kvSessions,
            kvPerSessionGB: body.kvPerSessionGB,
            kvDedupEta: body.kvDedupEta,
            dataShards: body.dataShards,
            parityShards: body.parityShards,
            peerCount: body.peerCount,
          });
          const hasRoofline = ROOFLINE_KEYS.some((k) => Object.hasOwn(body, k));
          const roofline = hasRoofline
            ? evaluateRoofline({
                peakGflops: body.peakGflops,
                memBandwidthGBs: body.memBandwidthGBs,
                arithmeticIntensity: body.arithmeticIntensity,
                activeBytesGB: body.activeBytesGB,
              })
            : null;
          return sendJson(res, 200, { ok: true, storage, ...(roofline ? { roofline } : {}) });
        } catch (err) {
          if (err instanceof RangeError || err instanceof TypeError) {
            return sendJson(res, 400, { error: { message: err.message, code: "bad_request" } });
          }
          throw err;
        }
      }

      if (m === "POST" && p === "/v1/nexus/load-balance/plan") {
        const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!parsed.ok) {
          return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
        }
        const { body } = parsed;
        try {
          const network = classifyNetworkTier({ downMbps: body.downMbps, upMbps: body.upMbps });
          const out = { ok: true, network };
          if (QUEUE_KEYS.some((k) => Object.hasOwn(body, k))) {
            out.queue = checkQueueStability({
              arrivalRatePerSec: body.arrivalRatePerSec,
              serviceRatePerSec: body.serviceRatePerSec,
              concurrency: body.concurrency,
            });
          }
          if (Object.hasOwn(body, "peers")) {
            out.selected_peer = pickPowerOfTwo(body.peers);
          }
          return sendJson(res, 200, out);
        } catch (err) {
          if (err instanceof RangeError || err instanceof TypeError) {
            return sendJson(res, 400, { error: { message: err.message, code: "bad_request" } });
          }
          throw err;
        }
      }

      if (m === "POST" && p === "/v1/nexus/self-cost") {
        const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!parsed.ok) {
          return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
        }
        const { body } = parsed;
        try {
          const selfCost = evaluateNetBlackHoleGain(body);
          const out = { ok: true, self_cost: selfCost };
          if (Object.hasOwn(body, "mttdl")) {
            out.mttdl = estimateMTTDL(body.mttdl);
          }
          return sendJson(res, 200, out);
        } catch (err) {
          if (err instanceof RangeError || err instanceof TypeError) {
            return sendJson(res, 400, { error: { message: err.message, code: "bad_request" } });
          }
          throw err;
        }
      }

      if (m === "POST" && p === "/v1/nexus/fair-economics") {
        const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!parsed.ok) {
          return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
        }
        const { body } = parsed;
        try {
          const out = { ok: true };
          let computed = false;
          let unitCostUSDPer1M = body.unitCostUSDPer1M;
          if (Object.hasOwn(body, "unit_cost")) {
            out.unit_cost = computeUnitCostPer1M(body.unit_cost);
            unitCostUSDPer1M = out.unit_cost.unitCostUSDPer1M;
            computed = true;
          }
          if (Object.hasOwn(body, "corridor")) {
            const cInput =
              body.corridor && typeof body.corridor === "object" && !Array.isArray(body.corridor)
                ? { ...body.corridor }
                : body.corridor;
            if (
              cInput &&
              typeof cInput === "object" &&
              !Array.isArray(cInput) &&
              !Object.hasOwn(cInput, "unitCostUSDPer1M") &&
              unitCostUSDPer1M !== undefined
            ) {
              cInput.unitCostUSDPer1M = unitCostUSDPer1M;
            }
            out.corridor = checkEconomicCorridor(cInput);
            computed = true;
          }
          if (Object.hasOwn(body, "trajectory")) {
            out.trajectory = simulateEcosystemTrajectory(body.trajectory);
            computed = true;
          }
          if (Object.hasOwn(body, "shares")) {
            out.concentration = computeConcentrationHHI(body.shares);
            computed = true;
          }
          if (!computed) {
            return sendJson(res, 400, {
              error: {
                message: "provide at least one of unit_cost, corridor, trajectory, or shares",
                code: "bad_request",
              },
            });
          }
          return sendJson(res, 200, out);
        } catch (err) {
          if (err instanceof RangeError || err instanceof TypeError) {
            return sendJson(res, 400, { error: { message: err.message, code: "bad_request" } });
          }
          throw err;
        }
      }

      if (m === "POST" && p === "/v1/nexus/route-c/governor") {
        const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!parsed.ok) {
          return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
        }
        const { body } = parsed;
        const out = { ok: true };
        let computed = false;
        if (Object.hasOwn(body, "diagnostics")) {
          if (!Array.isArray(body.diagnostics)) {
            return sendJson(res, 400, {
              error: { message: "diagnostics must be an array", code: "bad_request" },
            });
          }
          out.diagnostics = sliceDiagnosticsTopK(body.diagnostics, body.maxErrors);
          computed = true;
        }
        if (Object.hasOwn(body, "loop_cost")) {
          if (!body.loop_cost || typeof body.loop_cost !== "object" || Array.isArray(body.loop_cost)) {
            return sendJson(res, 400, {
              error: { message: "loop_cost must be an object", code: "bad_request" },
            });
          }
          out.loop_cost = estimateLoopTokenCost(body.loop_cost);
          computed = true;
        }
        if (Object.hasOwn(body, "freeOsRamMiB")) {
          const val = Number(body.freeOsRamMiB);
          if (!Number.isFinite(val) || val < 0) {
            return sendJson(res, 400, {
              error: { message: "freeOsRamMiB must be a non-negative number", code: "bad_request" },
            });
          }
          out.daemon_ram_budget_mib = daemonRamBudgetMiB(val);
          computed = true;
        }
        if (Object.hasOwn(body, "platform")) {
          if (typeof body.platform !== "string" || !body.platform.trim()) {
            return sendJson(res, 400, {
              error: { message: "platform must be a non-empty string", code: "bad_request" },
            });
          }
          out.ts_checker = selectTsChecker(body.platform);
          computed = true;
        }
        if (!computed) {
          return sendJson(res, 400, {
            error: {
              message: "provide at least one of diagnostics, loop_cost, freeOsRamMiB, or platform",
              code: "bad_request",
            },
          });
        }
        return sendJson(res, 200, out);
      }

      if (m === "POST" && (p === "/v1/nexus/wait-dag/plan" || p === "/v1/nexus/telemetry/physics" || p === "/v1/nexus/governance/evaluate")) {
        const bad = (message) => sendJson(res, 400, { error: { message, code: "bad_request" } });
        const ps = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
        if (!ps.ok) return bad(ps.error);
        const b = ps.body;
        try {
          if (p.endsWith("n")) {
            const r = planWaitDag(Object.hasOwn(b, "wait_state") ? b.wait_state : b, b);
            return sendJson(res, r.ok ? 200 : 400, r);
          }
          if (p.endsWith("s")) {
            const t = ePhys(b), s = t.load_shed_429 ? 429 : 200;
            if (s === 429) res.setHeader("Retry-After", String(t.retry_after_seconds || 1));
            return sendJson(res, s, { ok: s === 200, telemetry: t });
          }
          const g = b.mode === "repro_capsule" ? rCap(b.payload ?? b.event ?? b) : b.mode === "openlife" ? eOl(b.payload ?? b.state ?? b) : b.mode === "residency_hhi" ? eRes(b.policy ?? b.payload ?? b, b.candidates ?? b.payload?.candidates) : null;
          return g ? sendJson(res, 200, { ok: true, mode: b.mode, result: g }) : bad("invalid mode");
        } catch (err) {
          if (err instanceof RangeError || err instanceof TypeError) return bad(err.message);
          throw err;
        }
      }

      if (m === "GET" && p === "/v1/presets") {
        return sendJson(res, 200, { ok: true, presets: buildClientPresets(`http://${host}:${port}`) });
      }

      if (m === "GET" && p === "/v1/presets/tool-loops") {
        return sendJson(res, 200, { ok: true, presets: listToolLoopPresets() });
      }

      if (m === "GET" && p === "/v1/presets/review-combos") {
        const budget = parseRunBudgetHeader(req.headers["x-nexus-run-budget-usd"]);
        if (!budget.ok) {
          return sendJson(res, 400, { ok: false, error: budget.error });
        }
        const pool = parseLoopPoolHeader(req.headers["x-nexus-loop-k"]);
        if (!pool.ok) {
          return sendJson(res, 400, { ok: false, error: pool.error });
        }
        return sendJson(res, 200, {
          ok: true,
          presets: listReviewComboPresets(),
          swarm_roles: listSmolSwarmRoles(),
          run_budget_micro_usd: budget.micro_usd,
          loop_pool: pool.pool_tag,
          ephemeral_unload: req.headers["x-nexus-ephemeral-unload"] === "1",
        });
      }

      if (m === "GET" && p === "/v1/peers") {
        const cap = await fetchJsonOptional("/v1/peers/capabilities");
        return sendJson(res, 200, {
          ok: true,
          moderation: moderation.summary(tenant),
          exclude_header: moderation.buildExcludePeersHeader(tenant),
          peers: Array.isArray(cap?.data) ? cap.data : [],
        });
      }

      if (
        m === "POST" &&
        (p === "/v1/peers/block" ||
          p === "/v1/peers/unblock" ||
          p === "/v1/peers/pin" ||
          p === "/v1/peers/deprioritize")
      ) {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          return sendJson(res, 400, { error: { message: "invalid JSON body", code: "bad_request" } });
        }
        const action = p.slice("/v1/peers/".length);
        const next = moderation[action](tenant, body.peer_id);
        return sendJson(res, 200, {
          ok: true,
          moderation: next,
          exclude_header: moderation.buildExcludePeersHeader(tenant),
        });
      }

      if (m === "POST" && p === "/v1/combos/filter") {
        const raw = await readBody(req);
        let rule;
        try {
          rule = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          return sendJson(res, 400, { error: { message: "invalid JSON body", code: "bad_request" } });
        }
        const [modelsPayload, combosPayload, peersPayload] = await Promise.all([
          fetchJsonOptional("/v1/models"),
          fetchJsonOptional("/v1/combos"),
          fetchJsonOptional("/v1/peers/capabilities"),
        ]);
        const catalog = deduplicateNexusCatalog(modelsPayload || { data: [] }, {
          combosPayload,
          peersPayload,
          blockedPeerIds: moderation.blockedSet(tenant),
        });
        let matches;
        try {
          matches = filterCatalogByRangeRule(catalog, rule);
        } catch (ruleErr) {
          return sendJson(res, 400, { error: { message: ruleErr.message, code: "bad_request" } });
        }
        return sendJson(res, 200, { ok: true, count: matches.length, matches });
      }

      if (m === "GET" && (p === "/v1/models" || p.startsWith("/v1/models/"))) {
        const [modelsPayload, combosPayload, peersPayload] = await Promise.all([
          fetchJsonOptional("/v1/models"),
          fetchJsonOptional("/v1/combos"),
          fetchJsonOptional("/v1/peers/capabilities"),
        ]);
        const catalog = deduplicateNexusCatalog(modelsPayload || { data: [] }, {
          combosPayload,
          peersPayload,
          blockedPeerIds: moderation.blockedSet(tenant),
        });
        if (p === "/v1/models") {
          return sendJson(res, 200, { object: "list", data: catalog });
        }
        const reqId = decodeURIComponent(p.slice("/v1/models/".length));
        const found = catalog.find((x) => x.id === reqId || x.id === `nexus/${stripNexusPrefix(reqId)}`);
        if (!found) return sendJson(res, 404, { error: { message: "model not found", code: "not_found" } });
        return sendJson(res, 200, found);
      }

      if (m === "GET" && (p === "/v1/tiers" || p === "/v1/combos")) {
        const payload = await fetchJsonOptional(p);
        return sendJson(res, payload ? 200 : 502, payload || { error: { message: "gateway unavailable" } });
      }

      if (
        (m === "GET" && (p === "/v1/nexus/waits" || p.startsWith("/v1/nexus/waits/"))) ||
        (m === "POST" && p === "/v1/nexus/waits")
      ) {
        if (p.startsWith("/v1/nexus/waits/")) {
          const waitId = p.slice("/v1/nexus/waits/".length);
          if (!WAIT_SESSION_RE.test(waitId)) {
            return sendJson(res, 400, { error: { message: "invalid wait id", code: "bad_request" } });
          }
        }
        const outHeaders = upstreamHeaders({ "X-Nexus-Non-Interrupting": "1" });
        const waitHdr = applyWaitSessionHeaders(req.headers, outHeaders);
        if (!waitHdr.ok) {
          return sendJson(res, 400, { error: { message: waitHdr.error, code: "bad_request" } });
        }
        let bodyStr;
        if (m === "POST") {
          const parsed = await readJsonObject(req, MAX_PLAN_BODY_BYTES);
          if (!parsed.ok) {
            return sendJson(res, 400, { error: { message: parsed.error, code: "bad_request" } });
          }
          outHeaders["Content-Type"] = "application/json";
          bodyStr = JSON.stringify(parsed.body);
        }
        const upstream = await doFetch(`${gatewayBase}${p}${url.search}`, {
          method: m,
          headers: outHeaders,
          ...(bodyStr !== undefined ? { body: bodyStr } : {}),
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        const respText = await upstream.text();
        const respHeaders = {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Content-Type-Options": "nosniff",
          "X-Nexus-Non-Interrupting": "1",
        };
        if (waitHdr.waitSession) respHeaders["X-Nexus-Wait-Session"] = waitHdr.waitSession;
        res.writeHead(upstream.status, respHeaders);
        res.end(respText);
        return;
      }

      if (m === "POST" && (p === "/v1/chat/completions" || p === "/v1/messages" || p === "/v1/embeddings" || p === "/v1/agents/runs")) {
        const raw = await readBody(req);
        let parsed;
        try {
          parsed = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          return sendJson(res, 400, { error: { message: "invalid JSON body", code: "bad_request" } });
        }
        moderation.assertExplicitPeerAllowed(tenant, req.headers["x-p2p-peer"]);
        const outHeaders = upstreamHeaders({ "Content-Type": "application/json" });
        const waitHdr = applyWaitSessionHeaders(req.headers, outHeaders);
        if (!waitHdr.ok) {
          return sendJson(res, 400, { error: { message: waitHdr.error, code: "bad_request" } });
        }
        copyOptionalSafeHeader(req.headers, outHeaders, "anthropic-version", "Anthropic-Version");
        copyOptionalSafeHeader(req.headers, outHeaders, "x-cursor-checksum", "X-Cursor-Checksum");
        copyOptionalSafeHeader(req.headers, outHeaders, "x-nexus-client", "X-Nexus-Client");
        const excludeHeader = moderation.buildExcludePeersHeader(tenant);
        if (excludeHeader) outHeaders["X-P2P-Exclude-Peers"] = excludeHeader;
        if (String(req.headers["x-nexus-eval-pure"] || "").toLowerCase() === "true") {
          outHeaders["X-Nexus-Eval-Cache-Key"] = computeEvalCacheKey(
            tenant,
            String(parsed.model || ""),
            JSON.stringify(parsed.messages || parsed.input || ""),
          );
        }

        if (typeof parsed.model === "string" && parsed.model.trim()) {
          const gen = resolveGeneralizedRoute(parsed.model);
          if (gen) {
            parsed.model = gen.model;
            Object.assign(outHeaders, gen.headers);
          } else {
            const stripped = stripNexusPrefix(parsed.model);
            const resolved = resolveNexusP2pRequest(stripped, { rawHeaders: req.headers });
            parsed.model = resolved.model;
            Object.assign(outHeaders, resolved.headers);
          }
        }
        const upstream = await doFetch(`${gatewayBase}${p}`, {
          method: "POST",
          headers: outHeaders,
          body: JSON.stringify(parsed),
          redirect: "error",
          signal: AbortSignal.timeout(120_000),
        });
        const contentType = upstream.headers.get("content-type") || "application/json";
        const respHeaders = {
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
        };
        if (waitHdr.waitSession) {
          respHeaders["X-Nexus-Wait-Session"] = waitHdr.waitSession;
          respHeaders["X-Nexus-Non-Interrupting"] = "1";
        }
        if (await f9(opts, res, upstream, contentType, respHeaders, p, req.headers)) return;
        if (contentType.toLowerCase().includes("text/event-stream") && upstream.body) {
          respHeaders["Cache-Control"] = "no-cache";
          res.writeHead(upstream.status, respHeaders);
          const stream = Readable.fromWeb(upstream.body);
          stream.on("error", () => res.destroy());
          stream.pipe(res);
          return;
        }
        const respText = await upstream.text();
        res.writeHead(upstream.status, respHeaders);
        res.end(respText);
        return;
      }

      return sendJson(res, 404, { error: { message: "not found", code: "not_found" } });
    } catch (err) {
      if (err instanceof PeerModerationError || err instanceof NexusP2pSelectorError) {
        if (err.status === 413) res.shouldKeepAlive = false;
        return sendJson(res, err.status || 400, { error: { message: err.message, code: "nexus_router_refused" } });
      }
      return sendJson(res, 502, { error: { message: "upstream gateway error", code: "bad_gateway" } });
    }
  });

  return server;
}
