// =============================================================================
// File: src/lib/nexus/hybridDashboardClient.mjs
// Purpose: Zero-dependency pure dashboard client helper for the NEXUS Hybrid
//          Studio (`NXH-W8-05`). Lives under `src/lib/nexus/` (NOT
//          `open-sse/nexus/`) so the NXR-26 headless core budget stays
//          254,516 B (< 255,000 B).
// Security:
//   - Loopback-only URL guard (`127.0.0.1` / `localhost` / `[::1]`, CWE-918).
//   - Fixed allowlisted routes only (CWE-22), `redirect: "error"`, `credentials: "omit"`.
//   - Strict request/response schema validation & 16 KiB request cap (CWE-20, CWE-400).
//   - Fixed safe error mapping — zero raw body / header / stack leakage (CWE-532).
//   - Prototype-pollution key stripping (CWE-1321).
//   - Zero polling timers / zero auto-retries (CCR-5). Zero `node:*` imports.
// =============================================================================

export const DEFAULT_LOOPBACK_BASE_URL = "http://127.0.0.1:20128";

export const LOOPBACK_PRESET_ENDPOINTS = Object.freeze([
  Object.freeze({ id: "ipv4", label: "127.0.0.1:20128 (IPv4 loopback)", baseUrl: "http://127.0.0.1:20128" }),
  Object.freeze({ id: "localhost", label: "localhost:20128 (loopback)", baseUrl: "http://localhost:20128" }),
  Object.freeze({ id: "ipv6", label: "[::1]:20128 (IPv6 loopback)", baseUrl: "http://[::1]:20128" }),
]);

export const HYBRID_ROUTE_PATHS = Object.freeze({
  physics: "/v1/nexus/telemetry/physics",
  waitDag: "/v1/nexus/wait-dag/plan",
  governance: "/v1/nexus/governance/evaluate",
});

export const PHYSICS_TELEMETRY_SCHEMA = "nexus.physics_telemetry.v1";
export const WAIT_STATE_SCHEMA = "nexus.wait_state.v1";
export const OPENLIFE_SAFETY_SCHEMA = "nexus.openlife_safety_card.v1";
export const REPRO_CAPSULE_SCHEMA = "nexus.repro_capsule.v1";
export const FLEET_GOVERNANCE_SCHEMA = "nexus.fleet_governance.v1";

export const GOVERNANCE_MODES = Object.freeze(["openlife", "repro_capsule", "residency_hhi"]);
export const RESIDENCY_LEVELS = Object.freeze(["private", "trusted", "public"]);
export const OPENLIFE_STATUSES = Object.freeze([
  "PAUSED_NEEDS_HUMAN",
  "KILLED",
  "DISABLED_BY_DEFAULT",
  "PAUSED",
  "PAUSED_SPEND_CAP",
  "RATE_LIMITED",
  "RUNNING",
]);

export const MAX_PLAN_BODY_BYTES = 16 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
export const MIN_REQUEST_TIMEOUT_MS = 500;
export const MAX_REQUEST_TIMEOUT_MS = 15000;

export const MG1_CS2_DEFAULT = 5.06;
export const RHO_LOAD_SHED_THRESHOLD = 0.8;
export const MIN_FREE_OS_RAM_MIB = 1024;
export const NVME_MIN_WRITE_BUFFER_GIB = 16;
export const DORY_MIN_LOOP_K = 1;
export const DORY_MAX_LOOP_K = 16;

export const WAIT_DAG_MIN_TIMER_SECS = 1;
export const WAIT_DAG_MAX_TIMER_SECS = 900;
export const WAIT_DAG_MAX_TIMERS = 32;
export const WAIT_DAG_MAX_SUBTASKS = 64;

export const OPENLIFE_MIN_WAKE_SECS = 60;

export const LAYOUT_PRESET_IDS = Object.freeze([
  "omni-base",
  "9router-classic",
  "universal-hybrid",
]);

export const LAYOUT_PRESETS = Object.freeze([
  Object.freeze({
    id: "omni-base",
    viewModelLayout: "omniroute",
    dualThemeViewMode: "omniroute",
    label: "Omni Base",
    shortLabel: "Omni",
    description: "Clean OmniRoute base layout without the restored 9Router quick strip.",
    restored9RouterStripVisible: false,
    accentDark: "#38bdf8",
    accentLight: "#0284c7",
    radiusPx: 10,
  }),
  Object.freeze({
    id: "9router-classic",
    viewModelLayout: "9router",
    dualThemeViewMode: "9router",
    label: "9Router Classic",
    shortLabel: "9Router",
    description: "Warm terracotta 9Router palette with restored quick strip navigation.",
    restored9RouterStripVisible: true,
    accentDark: "#e56a4a",
    accentLight: "#e56a4a",
    radiusPx: 14,
  }),
  Object.freeze({
    id: "universal-hybrid",
    viewModelLayout: "universal-hybrid",
    dualThemeViewMode: "hybrid",
    label: "Universal Hybrid",
    shortLabel: "Hybrid",
    description: "Unified OmniRoute + 9Router hybrid layout with NEXUS P2P controls.",
    restored9RouterStripVisible: true,
    accentDark: "#38bdf8",
    accentLight: "#0284c7",
    radiusPx: 12,
  }),
]);

export const SAFE_ERROR_MESSAGES = Object.freeze({
  invalid_loopback_url: "Endpoint must be an http(s) loopback URL (127.0.0.1, localhost, or [::1]).",
  invalid_route: "Requested NEXUS route is not permitted.",
  invalid_request: "Request payload failed local validation.",
  payload_too_large: "Request payload exceeds the 16 KiB safety limit.",
  response_too_large: "Response exceeded the allowed safety limit.",
  unauthorized: "Endpoint rejected authentication credentials (HTTP 401).",
  forbidden: "Endpoint refused access to this resource (HTTP 403).",
  not_found: "Endpoint route was not found (HTTP 404).",
  bad_request: "Endpoint rejected the request parameters (HTTP 400).",
  rate_limited: "Endpoint is load-shedding or rate-limiting requests (HTTP 429).",
  server_error: "Endpoint reported an internal error.",
  invalid_response: "Endpoint returned an invalid or unexpected payload.",
  timeout: "Loopback endpoint request timed out.",
  offline: "Loopback endpoint is unreachable or offline.",
  redirect_blocked: "Redirect response was blocked by the loopback guard.",
  aborted: "Request was cancelled.",
});

const ALLOWED_ROUTE_SET = new Set(Object.values(HYBRID_ROUTE_PATHS));
const GOVERNANCE_MODE_SET = new Set(GOVERNANCE_MODES);
const RESIDENCY_SET = new Set(RESIDENCY_LEVELS);
const OPENLIFE_STATUS_SET = new Set(OPENLIFE_STATUSES);
const HHI_STATUS_SET = new Set(["competitive", "moderate_concentration", "critical_concentration"]);
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LOOPBACK_URL_RE = /^https?:\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,96}$/;
const SAFE_EVENT_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEADER_CONTROL_RE = /[\r\n\0]/;
const KV_BUCKET_KEYS = ["weights", "ssm", "hot_kv", "cold_ssd"];
const UTF8_ENCODER = new TextEncoder();

const PRESET_BY_KEY = new Map();
for (const preset of LAYOUT_PRESETS) {
  PRESET_BY_KEY.set(preset.id, preset);
  PRESET_BY_KEY.set(preset.viewModelLayout, preset);
  PRESET_BY_KEY.set(preset.dualThemeViewMode, preset);
}

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

const isNonNegFinite = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isPosFinite = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const isNonNegInt = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isStringArray = (v, maxLen = 256) =>
  Array.isArray(v) && v.length <= maxLen && v.every((item) => typeof item === "string");

function utf8ByteLength(text) {
  return UTF8_ENCODER.encode(text).length;
}

function clampTimeoutMs(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_REQUEST_TIMEOUT_MS;
  return Math.min(MAX_REQUEST_TIMEOUT_MS, Math.max(MIN_REQUEST_TIMEOUT_MS, Math.trunc(raw)));
}

function parseRetryAfterHeader(headers) {
  if (!headers || typeof headers.get !== "function") return null;
  const raw = headers.get("retry-after");
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[0-9]{1,4}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return Math.min(60, parsed);
}

function cloneSafeValue(value, depth = 0) {
  if (depth > 8) return undefined;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return value.slice(0, 2048);
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value.slice(0, 64)) {
      const cleaned = cloneSafeValue(item, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  if (!isRecord(value)) return undefined;
  const out = {};
  for (const key of Object.keys(value).slice(0, 64)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const cleaned = cloneSafeValue(value[key], depth + 1);
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

function finalizeRequest(route, body) {
  if (!ALLOWED_ROUTE_SET.has(route)) {
    return { ok: false, error: mapSafeClientError("invalid_route") };
  }
  let serialized;
  try {
    serialized = JSON.stringify(body);
  } catch {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const byteLength = utf8ByteLength(serialized);
  if (byteLength > MAX_PLAN_BODY_BYTES) {
    return { ok: false, error: mapSafeClientError("payload_too_large") };
  }
  return { ok: true, route, body, serialized, byteLength };
}

// --- Safe Error Mapping (CWE-532) ---

/**
 * Maps an error code, HTTP status, or Error instance into a fixed safe error object.
 * Never copies raw response bodies, headers, stack traces, or upstream error text.
 */
export function mapSafeClientError(input, retryAfterSeconds = null) {
  let code = "offline";
  let status = null;
  let retry =
    typeof retryAfterSeconds === "number" && Number.isInteger(retryAfterSeconds) && retryAfterSeconds >= 1
      ? Math.min(60, retryAfterSeconds)
      : null;

  if (typeof input === "string" && Object.hasOwn(SAFE_ERROR_MESSAGES, input)) {
    code = input;
  } else if (typeof input === "number" && Number.isInteger(input)) {
    status = input;
    if (input === 400 || input === 422) code = "bad_request";
    else if (input === 401) code = "unauthorized";
    else if (input === 403) code = "forbidden";
    else if (input === 404) code = "not_found";
    else if (input === 413) code = "payload_too_large";
    else if (input === 429) code = "rate_limited";
    else if (input >= 300 && input < 400) code = "redirect_blocked";
    else if (input >= 500 && input < 600) code = "server_error";
    else code = "invalid_response";
  } else if (input && typeof input === "object") {
    const errName = typeof input.name === "string" ? input.name : "";
    if (errName === "TimeoutError") code = "timeout";
    else if (errName === "AbortError") code = "aborted";
    else if (typeof input.code === "string" && Object.hasOwn(SAFE_ERROR_MESSAGES, input.code)) {
      code = input.code;
      status = typeof input.status === "number" && Number.isInteger(input.status) ? input.status : null;
      if (retry === null && typeof input.retryAfterSeconds === "number" && Number.isInteger(input.retryAfterSeconds)) {
        retry = Math.min(60, Math.max(1, input.retryAfterSeconds));
      }
    }
  }

  return {
    ok: false,
    code,
    status,
    message: SAFE_ERROR_MESSAGES[code],
    retryAfterSeconds: retry,
  };
}

// --- Layout Preset Switcher Metadata ---

export function isLayoutPresetId(value) {
  return typeof value === "string" && LAYOUT_PRESET_IDS.includes(value);
}

export function listLayoutPresets() {
  return [...LAYOUT_PRESETS];
}

/**
 * Resolves a layout preset ID (`omni-base`, `9router-classic`, `universal-hybrid`)
 * or matching view-model layout (`omniroute`, `9router`, `hybrid`).
 * Defaults safely to `universal-hybrid`.
 */
export function getLayoutPreset(presetOrLayout) {
  const key = typeof presetOrLayout === "string" ? presetOrLayout.trim().toLowerCase() : "";
  return PRESET_BY_KEY.get(key) ?? LAYOUT_PRESETS[2];
}

// --- Loopback-only URL Guard (CWE-918) ---

/**
 * Validates that `baseUrl` is strictly an `http:` or `https:` loopback origin
 * (`127.0.0.1`, `localhost`, or `[::1]`) with no credentials, path, query, or hash.
 */
export function assertLoopbackBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string") {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  const trimmed = baseUrl.trim();
  const match = LOOPBACK_URL_RE.exec(trimmed);
  if (!match) {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  const rawHost = match[1].toLowerCase();
  const rawPort = match[2];
  if (rawHost !== "127.0.0.1" && rawHost !== "localhost" && rawHost !== "[::1]") {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  if (rawPort !== undefined) {
    if (rawPort.startsWith("0")) {
      return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
    }
    const portNum = Number(rawPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
    }
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  if (parsed.pathname !== "/") {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  const parsedHost = parsed.hostname.toLowerCase();
  if (parsedHost !== "127.0.0.1" && parsedHost !== "localhost" && parsedHost !== "[::1]") {
    return { ok: false, origin: null, error: mapSafeClientError("invalid_loopback_url") };
  }
  return { ok: true, origin: parsed.origin, error: null };
}

export function buildLoopbackRouteUrl(baseUrl, routePath) {
  const checked = assertLoopbackBaseUrl(baseUrl);
  if (!checked.ok) {
    return { ok: false, url: null, error: checked.error };
  }
  if (typeof routePath !== "string" || !ALLOWED_ROUTE_SET.has(routePath)) {
    return { ok: false, url: null, error: mapSafeClientError("invalid_route") };
  }
  return { ok: true, url: `${checked.origin}${routePath}`, error: null };
}

// --- Request Builders ---

export function buildPhysicsTelemetryRequest(input) {
  if (!isRecord(input) || !isNonNegFinite(input.utilization_rho)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const body = { utilization_rho: input.utilization_rho };

  if (input.cs2 !== undefined) {
    if (!isNonNegFinite(input.cs2)) return { ok: false, error: mapSafeClientError("invalid_request") };
    body.cs2 = input.cs2;
  }
  if (input.mean_service_time_sec !== undefined) {
    if (!isPosFinite(input.mean_service_time_sec)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    body.mean_service_time_sec = input.mean_service_time_sec;
  }
  if (input.free_os_ram_mib !== undefined) {
    if (!isNonNegFinite(input.free_os_ram_mib)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    body.free_os_ram_mib = input.free_os_ram_mib;
  }
  if (input.nvme_free_gib !== undefined) {
    if (!isNonNegFinite(input.nvme_free_gib)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    body.nvme_free_gib = input.nvme_free_gib;
  }
  if (input.loop_counts_in_batch !== undefined) {
    if (
      !Array.isArray(input.loop_counts_in_batch) ||
      input.loop_counts_in_batch.length > 64 ||
      !input.loop_counts_in_batch.every(
        (k) => Number.isInteger(k) && k >= DORY_MIN_LOOP_K && k <= DORY_MAX_LOOP_K
      )
    ) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    body.loop_counts_in_batch = [...input.loop_counts_in_batch];
  }
  if (input.kv_buckets_bytes !== undefined) {
    if (!isRecord(input.kv_buckets_bytes)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const kv = {};
    for (const key of KV_BUCKET_KEYS) {
      const val = input.kv_buckets_bytes[key] === undefined ? 0 : input.kv_buckets_bytes[key];
      if (!isNonNegFinite(val)) return { ok: false, error: mapSafeClientError("invalid_request") };
      kv[key] = val;
    }
    body.kv_buckets_bytes = kv;
  }
  if (input.operator_shares !== undefined) {
    if (
      !Array.isArray(input.operator_shares) ||
      input.operator_shares.length === 0 ||
      input.operator_shares.length > 128 ||
      !input.operator_shares.every((s) => isPosFinite(s))
    ) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    body.operator_shares = [...input.operator_shares];
  }

  return finalizeRequest(HYBRID_ROUTE_PATHS.physics, body);
}

export function buildWaitDagPlanRequest(waitState, options = {}) {
  if (!isRecord(waitState)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const sessionId =
    waitState.session_id === undefined ? "studio" : waitState.session_id;
  if (typeof sessionId !== "string" || !SAFE_ID_RE.test(sessionId)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const rawTimers = waitState.timers === undefined ? [] : waitState.timers;
  if (!Array.isArray(rawTimers) || rawTimers.length > WAIT_DAG_MAX_TIMERS) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }

  const seenTimers = new Set();
  const timers = [];
  for (const raw of rawTimers) {
    if (!isRecord(raw) || typeof raw.timer_id !== "string" || !SAFE_ID_RE.test(raw.timer_id)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    if (seenTimers.has(raw.timer_id)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    seenTimers.add(raw.timer_id);
    const dur = raw.duration_secs;
    if (!Number.isInteger(dur) || dur < WAIT_DAG_MIN_TIMER_SECS || dur > WAIT_DAG_MAX_TIMER_SECS) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const rem = raw.remaining_secs === undefined ? dur : raw.remaining_secs;
    if (!isNonNegFinite(rem) || rem > dur) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const wakeOn = raw.wake_on === undefined ? [] : raw.wake_on;
    if (
      !Array.isArray(wakeOn) ||
      wakeOn.length > 16 ||
      !wakeOn.every((ev) => typeof ev === "string" && SAFE_EVENT_RE.test(ev))
    ) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    timers.push({
      timer_id: raw.timer_id,
      duration_secs: dur,
      remaining_secs: rem,
      wake_on: [...wakeOn],
      active: raw.active !== false,
    });
  }

  const rawSubtasks = waitState.subtasks === undefined ? [] : waitState.subtasks;
  if (!Array.isArray(rawSubtasks) || rawSubtasks.length > WAIT_DAG_MAX_SUBTASKS) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }

  const seenSubtasks = new Set();
  const subtasks = [];
  for (const raw of rawSubtasks) {
    if (!isRecord(raw) || typeof raw.subtask_id !== "string" || !SAFE_ID_RE.test(raw.subtask_id)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    if (seenSubtasks.has(raw.subtask_id)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    seenSubtasks.add(raw.subtask_id);
    const deps = raw.depends_on === undefined ? [] : raw.depends_on;
    const blockedBy = raw.blocked_by_timers === undefined ? [] : raw.blocked_by_timers;
    if (!isStringArray(deps, WAIT_DAG_MAX_SUBTASKS) || !isStringArray(blockedBy, WAIT_DAG_MAX_TIMERS)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const priority = raw.priority === undefined ? 0 : raw.priority;
    if (typeof priority !== "number" || !Number.isFinite(priority)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const subtask = {
      subtask_id: raw.subtask_id,
      depends_on: [...deps],
      blocked_by_timers: [...blockedBy],
      priority,
      interrupts_foreground: raw.interrupts_foreground === true,
      completed: raw.completed === true,
    };
    if (typeof raw.kind === "string" && SAFE_ID_RE.test(raw.kind)) {
      subtask.kind = raw.kind;
    }
    subtasks.push(subtask);
  }

  const body = { wait_state: { session_id: sessionId, timers, subtasks } };
  if (isRecord(options)) {
    if (options.wakeEvent !== undefined && options.wakeEvent !== null && options.wakeEvent !== "") {
      if (typeof options.wakeEvent !== "string" || !SAFE_EVENT_RE.test(options.wakeEvent)) {
        return { ok: false, error: mapSafeClientError("invalid_request") };
      }
      body.wakeEvent = options.wakeEvent;
    }
    if (options.wakeEvents !== undefined) {
      if (
        !Array.isArray(options.wakeEvents) ||
        options.wakeEvents.length > 16 ||
        !options.wakeEvents.every((ev) => typeof ev === "string" && SAFE_EVENT_RE.test(ev))
      ) {
        return { ok: false, error: mapSafeClientError("invalid_request") };
      }
      body.wakeEvents = [...options.wakeEvents];
    }
  }

  return finalizeRequest(HYBRID_ROUTE_PATHS.waitDag, body);
}

export function buildGovernanceEvaluateRequest(input) {
  if (!isRecord(input) || !GOVERNANCE_MODE_SET.has(input.mode)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }

  if (input.mode === "openlife") {
    const raw = input.payload === undefined ? {} : input.payload;
    if (!isRecord(raw)) return { ok: false, error: mapSafeClientError("invalid_request") };
    const payload = {
      userEnabled: raw.userEnabled === true,
      wakeIntervalSecs: isNonNegFinite(raw.wakeIntervalSecs) ? Math.trunc(raw.wakeIntervalSecs) : 300,
      spentUsd: isNonNegFinite(raw.spentUsd) ? raw.spentUsd : 0,
      dailyCapUsd: isNonNegFinite(raw.dailyCapUsd) ? raw.dailyCapUsd : 0,
      captchaRequired: raw.captchaRequired === true,
      challengeDetected: raw.challengeDetected === true,
      outboundCount: isNonNegInt(raw.outboundCount) ? raw.outboundCount : 0,
      maxOutboundPerDay: isNonNegInt(raw.maxOutboundPerDay) ? raw.maxOutboundPerDay : 10,
      killSwitch: raw.killSwitch === true,
      paused: raw.paused === true,
    };
    if (raw.incomingAssets !== undefined) {
      if (!Array.isArray(raw.incomingAssets) || raw.incomingAssets.length > 64) {
        return { ok: false, error: mapSafeClientError("invalid_request") };
      }
      payload.incomingAssets = cloneSafeValue(raw.incomingAssets);
    }
    return finalizeRequest(HYBRID_ROUTE_PATHS.governance, { mode: "openlife", payload });
  }

  if (input.mode === "repro_capsule") {
    const raw = input.payload === undefined ? {} : input.payload;
    if (!isRecord(raw)) return { ok: false, error: mapSafeClientError("invalid_request") };
    const payload = cloneSafeValue(raw);
    if (!isRecord(payload)) return { ok: false, error: mapSafeClientError("invalid_request") };
    return finalizeRequest(HYBRID_ROUTE_PATHS.governance, { mode: "repro_capsule", payload });
  }

  // residency_hhi
  const rawPolicy = input.policy === undefined ? {} : input.policy;
  const rawCandidates = input.candidates === undefined ? [] : input.candidates;
  if (!isRecord(rawPolicy) || !Array.isArray(rawCandidates) || rawCandidates.length > 64) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const residency =
    rawPolicy.residency === undefined ? "private" : String(rawPolicy.residency).toLowerCase();
  if (!RESIDENCY_SET.has(residency)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const policy = { residency };
  for (const key of [
    "dailyUsdUsed",
    "estimatedUsd",
    "dailyUsdCap",
    "dailyTokensUsed",
    "estimatedTokens",
    "dailyTokenCap",
  ]) {
    if (rawPolicy[key] !== undefined) {
      if (!isNonNegFinite(rawPolicy[key])) {
        return { ok: false, error: mapSafeClientError("invalid_request") };
      }
      policy[key] = rawPolicy[key];
    }
  }
  if (rawPolicy.allowedModels !== undefined) {
    if (!isStringArray(rawPolicy.allowedModels, 64)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    policy.allowedModels = [...rawPolicy.allowedModels];
  }
  if (rawPolicy.providerShares !== undefined) {
    if (!isRecord(rawPolicy.providerShares)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const shares = {};
    for (const key of Object.keys(rawPolicy.providerShares).slice(0, 64)) {
      if (UNSAFE_KEYS.has(key)) continue;
      const val = rawPolicy.providerShares[key];
      if (!isPosFinite(val)) return { ok: false, error: mapSafeClientError("invalid_request") };
      shares[key] = val;
    }
    policy.providerShares = shares;
  }
  const candidates = [];
  for (const c of rawCandidates) {
    if (!isRecord(c) || typeof c.id !== "string" || !c.id.trim()) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const trust = String(c.trustLevel ?? c.residency ?? "public").toLowerCase();
    if (!RESIDENCY_SET.has(trust)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    const entry = { id: c.id.slice(0, 96), trustLevel: trust };
    if (typeof c.provider === "string" && c.provider.trim()) entry.provider = c.provider.slice(0, 96);
    if (typeof c.model === "string" && c.model.trim()) entry.model = c.model.slice(0, 128);
    candidates.push(entry);
  }
  return finalizeRequest(HYBRID_ROUTE_PATHS.governance, {
    mode: "residency_hhi",
    policy,
    candidates,
  });
}

// --- Strict Response Validators ---

function isNullableNonNegFinite(v, allowNull) {
  return isNonNegFinite(v) || (allowNull && v === null);
}

export function validatePhysicsTelemetryResponse(data, httpStatus = 200) {
  if ((httpStatus !== 200 && httpStatus !== 429) || !isRecord(data)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const expectLoadShed = httpStatus === 429;
  if (data.ok !== !expectLoadShed || !isRecord(data.telemetry)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const t = data.telemetry;
  if (t.schema !== PHYSICS_TELEMETRY_SCHEMA) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isNonNegFinite(t.utilization_rho) || !isNonNegFinite(t.cs2)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isRecord(t.mg1)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const m = t.mg1;
  const allowNullWait = m.stable === false;
  if (
    !isNonNegFinite(m.rho) ||
    typeof m.stable !== "boolean" ||
    typeof m.saturated !== "boolean" ||
    !isNonNegFinite(m.squaredCoeffVar) ||
    !isNullableNonNegFinite(m.meanWaitSec, allowNullWait) ||
    !isNullableNonNegFinite(m.mm1WaitSec, allowNullWait) ||
    !isNonNegFinite(m.heavyTailMultiplier)
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (typeof t.load_shed_429 !== "boolean" || t.load_shed_429 !== expectLoadShed) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!Number.isInteger(t.retry_after_seconds) || t.retry_after_seconds < 0 || t.retry_after_seconds > 60) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isNonNegFinite(t.free_os_ram_mib) || typeof t.flm05_paused !== "boolean") {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (t.flm05_paused !== (t.free_os_ram_mib < MIN_FREE_OS_RAM_MIB)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isNonNegFinite(t.nvme_free_gib) || typeof t.nvme_throttle !== "boolean") {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (t.nvme_throttle !== (t.nvme_free_gib < NVME_MIN_WRITE_BUFFER_GIB)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isRecord(t.kv_buckets_bytes)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  let kvSum = 0;
  const kvBuckets = {};
  for (const key of KV_BUCKET_KEYS) {
    const val = t.kv_buckets_bytes[key];
    if (!isNonNegFinite(val)) return { ok: false, error: mapSafeClientError("invalid_response") };
    kvBuckets[key] = val;
    kvSum += val;
  }
  if (!isNonNegFinite(t.total_kv_bytes) || Math.abs(t.total_kv_bytes - kvSum) > 1e-6) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (
    !Array.isArray(t.loop_counts_in_batch) ||
    t.loop_counts_in_batch.length > 64 ||
    !t.loop_counts_in_batch.every((k) => Number.isInteger(k)) ||
    typeof t.k_pool_homogeneous !== "boolean"
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const expectedHomogeneous =
    t.loop_counts_in_batch.length === 0 ||
    (t.loop_counts_in_batch[0] >= DORY_MIN_LOOP_K &&
      t.loop_counts_in_batch[0] <= DORY_MAX_LOOP_K &&
      t.loop_counts_in_batch.every((k) => k === t.loop_counts_in_batch[0]));
  if (t.k_pool_homogeneous !== expectedHomogeneous) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  let hhi = null;
  if (t.hhi !== null && t.hhi !== undefined) {
    if (
      !isRecord(t.hhi) ||
      !isNonNegFinite(t.hhi.hhi) ||
      t.hhi.hhi > 1 + 1e-6 ||
      !HHI_STATUS_SET.has(t.hhi.status) ||
      typeof t.hhi.alert !== "boolean"
    ) {
      return { ok: false, error: mapSafeClientError("invalid_response") };
    }
    hhi = {
      hhi: t.hhi.hhi,
      status: t.hhi.status,
      alert: t.hhi.alert,
      ...(isNonNegFinite(t.hhi.maxShare) ? { maxShare: t.hhi.maxShare } : {}),
      ...(isNonNegInt(t.hhi.operatorCount) ? { operatorCount: t.hhi.operatorCount } : {}),
    };
  }
  if (typeof t.healthy !== "boolean") {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }

  return {
    ok: true,
    httpStatus,
    loadShed: expectLoadShed,
    telemetry: {
      schema: PHYSICS_TELEMETRY_SCHEMA,
      utilization_rho: t.utilization_rho,
      cs2: t.cs2,
      mg1: {
        rho: m.rho,
        stable: m.stable,
        saturated: m.saturated,
        squaredCoeffVar: m.squaredCoeffVar,
        meanWaitSec: m.meanWaitSec,
        mm1WaitSec: m.mm1WaitSec,
        heavyTailMultiplier: m.heavyTailMultiplier,
      },
      load_shed_429: t.load_shed_429,
      retry_after_seconds: t.retry_after_seconds,
      hhi,
      kv_buckets_bytes: kvBuckets,
      total_kv_bytes: t.total_kv_bytes,
      free_os_ram_mib: t.free_os_ram_mib,
      flm05_paused: t.flm05_paused,
      nvme_free_gib: t.nvme_free_gib,
      nvme_throttle: t.nvme_throttle,
      loop_counts_in_batch: [...t.loop_counts_in_batch],
      k_pool_homogeneous: t.k_pool_homogeneous,
      healthy: t.healthy,
    },
  };
}

export function validateWaitDagPlanResponse(data) {
  if (!isRecord(data) || data.ok !== true || data.schema !== WAIT_STATE_SCHEMA) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (
    typeof data.session_id !== "string" ||
    data.max_timer_secs !== WAIT_DAG_MAX_TIMER_SECS ||
    data.max_parallel_timers !== WAIT_DAG_MAX_TIMERS ||
    !Array.isArray(data.timers) ||
    data.timers.length > WAIT_DAG_MAX_TIMERS
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  let activeCount = 0;
  const timers = [];
  for (const t of data.timers) {
    if (
      !isRecord(t) ||
      typeof t.timer_id !== "string" ||
      !t.timer_id.trim() ||
      !Number.isInteger(t.duration_secs) ||
      t.duration_secs < WAIT_DAG_MIN_TIMER_SECS ||
      t.duration_secs > WAIT_DAG_MAX_TIMER_SECS ||
      !isNonNegFinite(t.remaining_secs) ||
      t.remaining_secs > t.duration_secs ||
      !isStringArray(t.wake_on, 16) ||
      typeof t.active !== "boolean" ||
      (t.woken_by !== null && typeof t.woken_by !== "string")
    ) {
      return { ok: false, error: mapSafeClientError("invalid_response") };
    }
    if (t.active) activeCount += 1;
    timers.push({
      timer_id: t.timer_id,
      duration_secs: t.duration_secs,
      remaining_secs: t.remaining_secs,
      wake_on: [...t.wake_on],
      active: t.active,
      woken_by: t.woken_by,
    });
  }
  if (
    !Number.isInteger(data.active_timer_count) ||
    data.active_timer_count < 0 ||
    data.active_timer_count > WAIT_DAG_MAX_TIMERS ||
    data.active_timer_count !== activeCount
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (
    !isStringArray(data.woken_timer_ids, WAIT_DAG_MAX_TIMERS) ||
    !isStringArray(data.ready_subtask_ids, WAIT_DAG_MAX_SUBTASKS) ||
    !isStringArray(data.blocked_subtask_ids, WAIT_DAG_MAX_SUBTASKS) ||
    (data.selected_subtask_id !== null && typeof data.selected_subtask_id !== "string") ||
    !isNonNegInt(data.skipped_interrupting)
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }

  return {
    ok: true,
    plan: {
      schema: WAIT_STATE_SCHEMA,
      session_id: data.session_id,
      max_timer_secs: data.max_timer_secs,
      max_parallel_timers: data.max_parallel_timers,
      timers,
      active_timer_count: data.active_timer_count,
      woken_timer_ids: [...data.woken_timer_ids],
      selected_subtask_id: data.selected_subtask_id,
      ready_subtask_ids: [...data.ready_subtask_ids],
      blocked_subtask_ids: [...data.blocked_subtask_ids],
      skipped_interrupting: data.skipped_interrupting,
    },
  };
}

export function validateGovernanceEvaluateResponse(data, expectedMode) {
  if (!isRecord(data) || data.ok !== true || !GOVERNANCE_MODE_SET.has(data.mode)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (expectedMode !== undefined && data.mode !== expectedMode) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (!isRecord(data.result)) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const r = data.result;

  if (data.mode === "openlife") {
    if (
      r.schema !== OPENLIFE_SAFETY_SCHEMA ||
      r.default_enabled !== false ||
      r.captchaBypassAllowed !== false ||
      r.autoClaimAllowed !== false ||
      !OPENLIFE_STATUS_SET.has(r.status) ||
      typeof r.canRun !== "boolean" ||
      r.canRun !== (r.status === "RUNNING") ||
      !Number.isInteger(r.wakeIntervalSecs) ||
      r.wakeIntervalSecs < OPENLIFE_MIN_WAKE_SECS ||
      !isNonNegFinite(r.spentUsd) ||
      !isNonNegFinite(r.dailyCapUsd) ||
      !isNonNegFinite(r.remainingUsd) ||
      !isNonNegInt(r.outboundCount) ||
      !isNonNegInt(r.maxOutboundPerDay) ||
      !Array.isArray(r.approvedAssets) ||
      !Array.isArray(r.quarantinedAssets) ||
      !isStringArray(r.reasons, 16)
    ) {
      return { ok: false, error: mapSafeClientError("invalid_response") };
    }
    return {
      ok: true,
      mode: "openlife",
      result: {
        schema: OPENLIFE_SAFETY_SCHEMA,
        default_enabled: false,
        userEnabled: r.userEnabled === true,
        status: r.status,
        canRun: r.canRun,
        wakeIntervalSecs: r.wakeIntervalSecs,
        wakeClamped: r.wakeClamped === true,
        spentUsd: r.spentUsd,
        dailyCapUsd: r.dailyCapUsd,
        remainingUsd: r.remainingUsd,
        captchaPause: r.captchaPause === true,
        captchaBypassAllowed: false,
        autoClaimAllowed: false,
        approvedAssetCount: r.approvedAssets.length,
        quarantinedAssetCount: r.quarantinedAssets.length,
        outboundCount: r.outboundCount,
        maxOutboundPerDay: r.maxOutboundPerDay,
        reasons: [...r.reasons],
      },
    };
  }

  if (data.mode === "repro_capsule") {
    if (
      r.schema !== REPRO_CAPSULE_SCHEMA ||
      r.extension !== ".nxcapsule" ||
      typeof r.trigger !== "string" ||
      typeof r.shouldCapture !== "boolean" ||
      typeof r.digest !== "string" ||
      !HEX64_RE.test(r.digest)
    ) {
      return { ok: false, error: mapSafeClientError("invalid_response") };
    }
    return {
      ok: true,
      mode: "repro_capsule",
      result: {
        schema: REPRO_CAPSULE_SCHEMA,
        extension: ".nxcapsule",
        trigger: r.trigger,
        shouldCapture: r.shouldCapture,
        status: typeof r.status === "number" && Number.isInteger(r.status) ? r.status : null,
        digest: r.digest,
      },
    };
  }

  // residency_hhi
  if (
    r.schema !== FLEET_GOVERNANCE_SCHEMA ||
    !RESIDENCY_SET.has(r.residency) ||
    typeof r.budgetOk !== "boolean" ||
    !Array.isArray(r.allowed) ||
    !Array.isArray(r.rejected) ||
    !isNonNegFinite(r.hhi) ||
    r.hhi > 1 + 1e-6 ||
    !isPosFinite(r.hhiThreshold) ||
    typeof r.hhiAlert !== "boolean" ||
    !isRecord(r.providerShares)
  ) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  const providerShares = {};
  for (const key of Object.keys(r.providerShares).slice(0, 64)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const val = r.providerShares[key];
    if (isNonNegFinite(val)) providerShares[key] = val;
  }
  return {
    ok: true,
    mode: "residency_hhi",
    result: {
      schema: FLEET_GOVERNANCE_SCHEMA,
      residency: r.residency,
      budgetOk: r.budgetOk,
      allowedCount: r.allowed.length,
      rejectedCount: r.rejected.length,
      allowedIds: r.allowed.filter((c) => isRecord(c) && typeof c.id === "string").map((c) => c.id),
      rejectedReasons: r.rejected
        .filter((c) => isRecord(c) && typeof c.reason === "string")
        .map((c) => c.reason),
      hhi: r.hhi,
      hhiThreshold: r.hhiThreshold,
      hhiAlert: r.hhiAlert,
      providerShares,
    },
  };
}

// --- Manual-Only Loopback Fetch Wrappers (Zero Polling / Zero Auto-Retry) ---

async function postLoopbackJson({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  builtRequest,
  apiKey = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  allowStatus429 = false,
}) {
  if (!builtRequest || !builtRequest.ok) {
    return { ok: false, error: builtRequest?.error ?? mapSafeClientError("invalid_request") };
  }
  const urlCheck = buildLoopbackRouteUrl(baseUrl, builtRequest.route);
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: mapSafeClientError("offline") };
  }
  const headers = { "Content-Type": "application/json" };
  if (typeof apiKey === "string" && apiKey.length > 0) {
    if (HEADER_CONTROL_RE.test(apiKey)) {
      return { ok: false, error: mapSafeClientError("invalid_request") };
    }
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let res;
  try {
    res = await fetchImpl(urlCheck.url, {
      method: "POST",
      headers,
      body: builtRequest.serialized,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(clampTimeoutMs(timeoutMs)),
    });
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }

  if (!res || res.type === "opaqueredirect") {
    return { ok: false, error: mapSafeClientError("redirect_blocked") };
  }
  const retryAfter = parseRetryAfterHeader(res.headers);
  const status = res.status;
  if (status !== 200 && !(allowStatus429 && status === 429)) {
    return { ok: false, error: mapSafeClientError(status, retryAfter) };
  }

  let text;
  try {
    text = await res.text();
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }
  if (utf8ByteLength(text) > MAX_RESPONSE_BYTES) {
    return { ok: false, error: mapSafeClientError("response_too_large") };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: status === 429 ? mapSafeClientError(429, retryAfter) : mapSafeClientError("invalid_response"),
    };
  }
  return { ok: true, status, retryAfter, data };
}

export async function requestPhysicsTelemetry({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  payload,
  apiKey = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const built = buildPhysicsTelemetryRequest(payload);
  const raw = await postLoopbackJson({
    baseUrl,
    builtRequest: built,
    apiKey,
    fetchImpl,
    timeoutMs,
    allowStatus429: true,
  });
  if (!raw.ok) return raw;
  const validated = validatePhysicsTelemetryResponse(raw.data, raw.status);
  if (!validated.ok) {
    return raw.status === 429
      ? { ok: false, error: mapSafeClientError(429, raw.retryAfter) }
      : validated;
  }
  return {
    ...validated,
    retryAfterSeconds: raw.retryAfter ?? (validated.telemetry.retry_after_seconds || null),
  };
}

export async function requestWaitDagPlan({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  waitState,
  options = {},
  apiKey = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const built = buildWaitDagPlanRequest(waitState, options);
  const raw = await postLoopbackJson({
    baseUrl,
    builtRequest: built,
    apiKey,
    fetchImpl,
    timeoutMs,
  });
  if (!raw.ok) return raw;
  return validateWaitDagPlanResponse(raw.data);
}

export async function requestGovernanceEvaluate({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  input,
  apiKey = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const built = buildGovernanceEvaluateRequest(input);
  const raw = await postLoopbackJson({
    baseUrl,
    builtRequest: built,
    apiKey,
    fetchImpl,
    timeoutMs,
  });
  if (!raw.ok) return raw;
  return validateGovernanceEvaluateResponse(raw.data, input?.mode);
}

// --- Pre-Download Physics Advisor & Auto-Offload Client (NXH-W12-03 / NXH-W11-02) ---

export const PHYSICS_ADVISOR_ROUTE_PATH = "/api/nexus/physics-advisor";
export const PHYSICS_ADVISOR_SCHEMA_ID = "nexus.physics_advisor.v1";

/**
 * Validates and serializes a payload for `POST /api/nexus/physics-advisor`
 * within the 16 KiB safety cap (CWE-20, CWE-400).
 */
export function buildPhysicsAdvisorRequest(payload) {
  if (!isRecord(payload)) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const cleaned = cloneSafeValue(payload);
  if (!isRecord(cleaned) || Object.keys(cleaned).length === 0) {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  let serialized;
  try {
    serialized = JSON.stringify(cleaned);
  } catch {
    return { ok: false, error: mapSafeClientError("invalid_request") };
  }
  const byteLength = utf8ByteLength(serialized);
  if (byteLength > MAX_PLAN_BODY_BYTES) {
    return { ok: false, error: mapSafeClientError("payload_too_large") };
  }
  return { ok: true, route: PHYSICS_ADVISOR_ROUTE_PATH, body: cleaned, serialized, byteLength };
}

/**
 * Strictly validates responses from `GET` or `POST /api/nexus/physics-advisor`.
 */
export function validatePhysicsAdvisorResponse(data, { expectPresets = false } = {}) {
  if (!isRecord(data) || data.ok !== true || data.schema !== PHYSICS_ADVISOR_SCHEMA_ID) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (data.interrupts_foreground !== false) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (expectPresets) {
    if (
      !isRecord(data.defaultOffloadConfig) ||
      data.defaultOffloadConfig.default_enabled !== false ||
      !Array.isArray(data.modelPresets) ||
      !Array.isArray(data.drivePresets)
    ) {
      return { ok: false, error: mapSafeClientError("invalid_response") };
    }
    return {
      ok: true,
      schema: PHYSICS_ADVISOR_SCHEMA_ID,
      defaultOffloadConfig: cloneSafeValue(data.defaultOffloadConfig),
      modelPresets: cloneSafeValue(data.modelPresets),
      drivePresets: cloneSafeValue(data.drivePresets),
      bannedAntiPatterns: Array.isArray(data.bannedAntiPatterns)
        ? cloneSafeValue(data.bannedAntiPatterns)
        : [],
      interrupts_foreground: false,
    };
  }
  const physics = data.physics === null || data.physics === undefined ? null : cloneSafeValue(data.physics);
  const offload = data.offload === null || data.offload === undefined ? null : cloneSafeValue(data.offload);
  if (physics === null && offload === null) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  if (offload !== null && offload.interrupts_foreground !== false) {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  return {
    ok: true,
    schema: PHYSICS_ADVISOR_SCHEMA_ID,
    physics,
    offload,
    interrupts_foreground: false,
  };
}

/**
 * Fetches presets and default (`default_enabled: false`) offload config from
 * `GET /api/nexus/physics-advisor` (loopback-only, no polling, no redirects).
 */
export async function requestPhysicsAdvisorPresets({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const checked = assertLoopbackBaseUrl(baseUrl);
  if (!checked.ok) return { ok: false, error: checked.error };
  if (typeof fetchImpl !== "function") return { ok: false, error: mapSafeClientError("offline") };

  let res;
  try {
    res = await fetchImpl(`${checked.origin}${PHYSICS_ADVISOR_ROUTE_PATH}`, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(clampTimeoutMs(timeoutMs)),
    });
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }
  if (!res || res.type === "opaqueredirect") {
    return { ok: false, error: mapSafeClientError("redirect_blocked") };
  }
  if (res.status !== 200) {
    return { ok: false, error: mapSafeClientError(res.status) };
  }
  let text;
  try {
    text = await res.text();
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }
  if (utf8ByteLength(text) > MAX_RESPONSE_BYTES) {
    return { ok: false, error: mapSafeClientError("response_too_large") };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  return validatePhysicsAdvisorResponse(data, { expectPresets: true });
}

/**
 * Evaluates physics & research auto-offload via `POST /api/nexus/physics-advisor`
 * (loopback-only, no polling, no redirects).
 */
export async function requestPhysicsAdvisorEvaluation({
  baseUrl = DEFAULT_LOOPBACK_BASE_URL,
  payload,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const checked = assertLoopbackBaseUrl(baseUrl);
  if (!checked.ok) return { ok: false, error: checked.error };
  const built = buildPhysicsAdvisorRequest(payload);
  if (!built.ok) return { ok: false, error: built.error };
  if (typeof fetchImpl !== "function") return { ok: false, error: mapSafeClientError("offline") };

  let res;
  try {
    res = await fetchImpl(`${checked.origin}${PHYSICS_ADVISOR_ROUTE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: built.serialized,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(clampTimeoutMs(timeoutMs)),
    });
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }
  if (!res || res.type === "opaqueredirect") {
    return { ok: false, error: mapSafeClientError("redirect_blocked") };
  }
  if (res.status !== 200) {
    return { ok: false, error: mapSafeClientError(res.status) };
  }
  let text;
  try {
    text = await res.text();
  } catch (err) {
    return { ok: false, error: mapSafeClientError(err) };
  }
  if (utf8ByteLength(text) > MAX_RESPONSE_BYTES) {
    return { ok: false, error: mapSafeClientError("response_too_large") };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: mapSafeClientError("invalid_response") };
  }
  return validatePhysicsAdvisorResponse(data, { expectPresets: false });
}
