// Clean-room upstream sync: OmniRoute v3.8.56->v3.8.58 & 9router v0.6.3->v0.6.13 (MIT).
// Bounds: CWE-20, CWE-400, CWE-532, CWE-1321.
import {
  clampPageValue,
  isOpenAiChatCompletionBody,
  normalizeOllamaThinkingMessage,
  normalizeOllamaThinkingMessages,
} from "./nexusUpstreamCompat.js";

export const PAGINATION_MAX_LIMIT = 500;
export const PAGINATION_MAX_OFFSET = 100_000;
export const PAGINATION_DEFAULT_LIMIT = 50;

const MAX_DEPTH = 16;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_EVENTS = 10_000;

const isObj = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);
const isValidUsd = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function cloneSafe(v, d = 0) {
  if (d >= MAX_DEPTH || v === null || typeof v !== "object" || ArrayBuffer.isView(v)) return v;
  if (Array.isArray(v)) return v.map((x) => cloneSafe(x, d + 1));
  const out = {};
  for (const k of Object.keys(v)) {
    const c = cloneSafe(v[k], d + 1);
    if (k === "__proto__") Object.defineProperty(out, k, { value: c, enumerable: true, writable: true, configurable: true });
    else out[k] = c;
  }
  return out;
}

function normArgs(raw) {
  if (typeof raw !== "string") return cloneSafe(raw);
  let cur = raw;
  for (let i = 0; i < 2; i += 1) {
    const t = cur.trim();
    if (!t || !((t[0] === "{" && t.at(-1) === "}") || (t[0] === '"' && t.at(-1) === '"'))) {
      return raw;
    }
    try {
      const p = JSON.parse(t);
      if (isObj(p)) return cloneSafe(p);
      if (typeof p === "string") { cur = p; continue; }
      return raw;
    } catch { return raw; }
  }
  return raw;
}

function normToolDeltaObj(obj) {
  const next = cloneSafe(obj);
  if (has(next, "arguments")) next.arguments = normArgs(next.arguments);
  if (isObj(next.function) && has(next.function, "arguments")) {
    next.function = { ...next.function, arguments: normArgs(next.function.arguments) };
  }
  return next;
}

// OmniRoute #25211: preserve object `arguments` without double-stringifying or dropping keys.
export function normalizeBufferedSseToolArguments(delta) {
  if (!isObj(delta)) return delta;
  const out = normToolDeltaObj(delta);
  if (Array.isArray(out.tool_calls)) {
    out.tool_calls = out.tool_calls.map((tc) => (isObj(tc) ? normToolDeltaObj(tc) : tc));
  }
  return out;
}

// OmniRoute #25206 & #25214: preserve verified USD cost & map thinking -> reasoning_content.
export function preserveVerifiedUsdCostAndReasoning(envelope) {
  if (!isObj(envelope)) return envelope;
  const out = cloneSafe(envelope);
  if (Array.isArray(out.messages)) out.messages = normalizeOllamaThinkingMessages(out.messages);
  if (Array.isArray(out.input)) out.input = normalizeOllamaThinkingMessages(out.input);
  if (isObj(out.message)) out.message = normalizeOllamaThinkingMessage(out.message);
  if (Array.isArray(out.choices)) {
    out.choices = out.choices.map((c) =>
      isObj(c) && isObj(c.message) ? { ...c, message: normalizeOllamaThinkingMessage(c.message) } : c
    );
  }
  const u = isObj(out.usage) ? out.usage : null;
  const m = isObj(out.cost_metadata) ? out.cost_metadata : null;
  const expTrue = out.cost_verified === true || u?.cost_verified === true || m?.verified === true;
  const expFalse = out.cost_verified === false || u?.cost_verified === false || m?.verified === false;
  const picked = [
    [out.verified_cost_usd, true, "envelope.verified_cost_usd"],
    [u?.verified_cost_usd, true, "usage.verified_cost_usd"],
    [m?.amount_usd, m?.verified === true, "cost_metadata.amount_usd"],
    [u?.cost_usd, false, "usage.cost_usd"],
    [u?.usd_cost, false, "usage.usd_cost"],
    [out.cost_usd, false, "envelope.cost_usd"],
    [out.usd_cost, false, "envelope.usd_cost"],
    [u?.cost, false, "usage.cost"],
  ].find(([val]) => isValidUsd(val));

  if (picked) {
    const [amount, implied, fallbackSrc] = picked;
    const verified = !expFalse && (expTrue || implied);
    const source = m?.source || u?.cost_source || out.cost_source || fallbackSrc;
    out.cost_metadata = { ...(m || {}), amount_usd: amount, currency: "USD", verified, source };
    out.verified_cost_usd = verified ? amount : isValidUsd(out.verified_cost_usd) ? out.verified_cost_usd : null;
    if (u) out.usage = { ...u, ...(isValidUsd(u.cost_usd) ? {} : { cost_usd: amount }), cost_verified: verified };
  } else if (has(out, "verified_cost_usd") && !isValidUsd(out.verified_cost_usd)) {
    out.verified_cost_usd = null;
  }
  return out;
}

const isOllamaObj = (o) =>
  isObj(o) &&
  ((isObj(o.message) && typeof o.message.role === "string") ||
    typeof o.response === "string" ||
    Array.isArray(o.models) ||
    (typeof o.done === "boolean" && typeof o.model === "string"));

const isOpenAiObj = (o) =>
  isObj(o) &&
  (isOpenAiChatCompletionBody(o) ||
    o.object === "chat.completion.chunk" ||
    (Array.isArray(o.choices) && isObj(o.choices[0]?.delta)));

const frameResult = (framing, format, effectiveContentType, ct, isOpenAi, isOllama, isSse, done, parsed, events, error) => ({
  framing,
  format,
  effectiveContentType,
  declaredContentType: ct,
  isOpenAi,
  isOllama,
  isSse,
  done,
  parsed,
  events,
  ...(error ? { error } : {}),
});

function parseSse(text) {
  const events = [];
  let done = false;
  let evName = null;
  let data = [];
  const flush = () => {
    if (!data.length) { evName = null; return; }
    const raw = data.join("\n").trim();
    const event = evName;
    data = [];
    evName = null;
    if (raw === "[DONE]") { done = true; return; }
    if (events.length >= MAX_EVENTS) return;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    events.push({ event, raw, parsed });
  };
  for (const line of text.split(/\r?\n/)) {
    if (line === "") flush();
    else if (line.startsWith("event:")) evName = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  flush();
  return { events, done };
}

// 9router #00cc8025ab0e & #58658ba12e47: MIME-independent JSON/SSE/NDJSON framing.
export function detectOllamaReplyFramingAndFetchEnvelope(rawBody, contentType = "") {
  const ct = typeof contentType === "string" ? contentType.trim().toLowerCase() : "";
  if (isObj(rawBody)) {
    const oai = isOpenAiObj(rawBody);
    const oll = !oai && isOllamaObj(rawBody);
    return frameResult(oai ? "openai_json" : oll ? "ollama_json" : "json", "json", "application/json", ct, oai, oll, false, typeof rawBody.done === "boolean" ? rawBody.done : true, cloneSafe(rawBody), []);
  }
  let text = "";
  if (typeof rawBody === "string") {
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) return frameResult("invalid", "invalid", ct, ct, false, false, false, false, null, [], "body_too_large");
    text = rawBody;
  } else if (rawBody instanceof Uint8Array) {
    if (rawBody.byteLength > MAX_BODY_BYTES) return frameResult("invalid", "invalid", ct, ct, false, false, false, false, null, [], "body_too_large");
    text = Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength).toString("utf8");
  } else {
    return frameResult("unknown", "empty", ct, ct, false, false, false, false, null, []);
  }
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return frameResult("unknown", "empty", ct, ct, false, false, false, false, null, []);

  const looksSse = /^(?:data:|event:|id:|retry:|:)/m.test(trimmed) && trimmed.split(/\r?\n/).some((l) => l.startsWith("data:"));
  if (ct.includes("text/event-stream") || looksSse) {
    const { events, done } = parseSse(trimmed);
    const oai = events.some((e) => isOpenAiObj(e.parsed));
    const oll = !oai && events.some((e) => isOllamaObj(e.parsed));
    return frameResult(oai ? "openai_sse" : oll ? "ollama_sse" : "sse", "sse", "text/event-stream", ct, oai, oll, true, done, null, events);
  }
  if (trimmed[0] === "{" || trimmed[0] === "[") {
    try {
      const p = JSON.parse(trimmed);
      const oai = isOpenAiObj(p);
      const oll = !oai && isOllamaObj(p);
      return frameResult(oai ? "openai_json" : oll ? "ollama_json" : "json", "json", "application/json", ct, oai, oll, false, isObj(p) && typeof p.done === "boolean" ? p.done : true, p, []);
    } catch { /* fall through to NDJSON */ }
  }
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length && lines.length <= MAX_EVENTS && lines.every((l) => l[0] === "{" && l.at(-1) === "}")) {
    try {
      const arr = lines.map((l) => JSON.parse(l));
      const oai = arr.some(isOpenAiObj);
      const oll = !oai && arr.some(isOllamaObj);
      const last = arr.at(-1);
      return frameResult(oai ? "openai_ndjson" : oll ? "ollama_ndjson" : "ndjson", "ndjson", "application/x-ndjson", ct, oai, oll, false, isObj(last) && last.done === true, arr, arr.map((p, i) => ({ event: null, raw: lines[i], parsed: p })));
    } catch { /* text fallback */ }
  }
  return frameResult("unknown", "text", ct || "text/plain", ct, false, false, false, false, null, []);
}

// OmniRoute #25239 & #25237: prefer free/idle slots strictly owned by step.provider.
export function selectComboStepAccount(step, accounts) {
  const provider = isObj(step) && typeof step.provider === "string" ? step.provider.trim().toLowerCase() : "";
  const miss = { account: null, id: null, provider, status: "unavailable", waitedMs: 0, reason: "no_account_for_provider" };
  if (!provider || !Array.isArray(accounts)) return miss;
  const nowMs = typeof step.nowMs === "number" && Number.isFinite(step.nowMs) ? step.nowMs : Date.now();
  const owned = [];
  for (const acc of accounts) {
    if (!isObj(acc) || String(acc.provider || "").trim().toLowerCase() !== provider) continue;
    if (acc.disabled === true || acc.revoked === true || acc.status === "disabled") continue;
    const until = Number(acc.cooldownUntilMs ?? acc.cooldown_until_ms ?? acc.rateLimitedUntilMs ?? acc.rate_limited_until_ms ?? 0);
    const retry = Number(acc.retryAfterMs ?? acc.retry_after_ms ?? 0);
    const wait = Number.isFinite(until) && until > nowMs ? until - nowMs : Number.isFinite(retry) && retry > 0 ? retry : 0;
    const inFlight = Math.max(0, Number(acc.inFlight ?? acc.in_flight ?? 0) || 0);
    const maxConc = Math.max(1, Number(acc.maxConcurrency ?? acc.max_concurrency ?? 1) || 1);
    const st = String(acc.status || "idle").trim().toLowerCase();
    const rateLimited = acc.rateLimited === true || acc.rate_limited === true || st === "rate_limited" || st === "cooldown" || wait > 0;
    owned.push({
      raw: acc,
      id: typeof acc.id === "string" ? acc.id : "",
      rateLimited,
      hasCap: inFlight < maxConc,
      inFlight,
      waitMs: wait > 0 ? wait : rateLimited ? Number.POSITIVE_INFINITY : 0,
      priority: Number.isFinite(acc.priority) ? acc.priority : 0,
      lastUsedMs: Number.isFinite(acc.lastUsedMs) ? acc.lastUsedMs : 0,
    });
  }
  if (!owned.length) return miss;
  const byReady = (a, b) => a.inFlight - b.inFlight || b.priority - a.priority || a.lastUsedMs - b.lastUsedMs || a.id.localeCompare(b.id);
  const idle = owned.filter((c) => !c.rateLimited && c.hasCap && c.inFlight === 0).sort(byReady);
  if (idle.length) return { account: idle[0].raw, id: idle[0].id || null, provider, status: "ready", waitedMs: 0, reason: "selected_idle_slot" };
  const avail = owned.filter((c) => !c.rateLimited && c.hasCap).sort(byReady);
  if (avail.length) return { account: avail[0].raw, id: avail[0].id || null, provider, status: "ready", waitedMs: 0, reason: "selected_available_slot" };
  const cool = [...owned].sort((a, b) => a.waitMs - b.waitMs || a.inFlight - b.inFlight || b.priority - a.priority || a.id.localeCompare(b.id))[0];
  return { account: cool.raw, id: cool.id || null, provider, status: "cooldown", waitedMs: Number.isFinite(cool.waitMs) ? cool.waitMs : 0, reason: cool.rateLimited ? "waiting_on_cooldown_slot" : "all_slots_busy" };
}

function safeSlice(s, max) {
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let end = max;
  const hi = s.charCodeAt(end - 1);
  const lo = s.charCodeAt(end);
  if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end -= 1;
  return s.slice(0, end);
}

const cLen = (c) =>
  typeof c === "string" ? c.length : Array.isArray(c) ? c.reduce((n, p) => n + (typeof p === "string" ? p.length : isObj(p) && typeof p.text === "string" ? p.text.length : 0), 0) : 0;

function cCut(c, max) {
  if (typeof c === "string") return safeSlice(c, max);
  if (!Array.isArray(c) || max <= 0) return Array.isArray(c) ? [] : c;
  let rem = max;
  const out = [];
  for (const p of c) {
    if (rem <= 0) break;
    if (typeof p === "string") { const s = safeSlice(p, rem); out.push(s); rem -= s.length; }
    else if (isObj(p) && typeof p.text === "string") { const s = safeSlice(p.text, rem); out.push({ ...p, text: s }); rem -= s.length; }
    else out.push(cloneSafe(p));
  }
  return out;
}

// OmniRoute #25209: preserve distinct system blocks & never split UTF-16 surrogate pairs.
export function truncatePromptPreserveSurrogatesAndSystem(messages, maxChars) {
  if (!Array.isArray(messages)) throw new TypeError("messages must be an array");
  if (!Number.isFinite(maxChars) || maxChars < 0) throw new RangeError("maxChars must be finite >= 0");
  const budget = Math.trunc(maxChars);
  if (!budget || !messages.length) return [];
  const seen = new Set();
  const sys = [];
  const rest = [];
  for (const m of messages) {
    if (!isObj(m)) continue;
    const c = cloneSafe(m);
    const r = typeof c.role === "string" ? c.role.toLowerCase() : "";
    if (r === "system" || r === "developer") {
      const sig = `${r}\0${typeof c.content === "string" ? c.content : JSON.stringify(c.content ?? "")}`;
      if (!seen.has(sig)) { seen.add(sig); sys.push(c); }
    } else rest.push(c);
  }
  const sysLen = sys.reduce((n, m) => n + cLen(m.content), 0);
  if (sysLen > budget) {
    const per = Math.floor(budget / sys.length);
    let used = 0;
    return sys.map((m, i) => {
      const cap = i === sys.length - 1 ? budget - used : Math.min(per, budget - used);
      const content = cCut(m.content, Math.min(cLen(m.content), Math.max(0, cap)));
      used += cLen(content);
      return { ...m, content };
    });
  }
  let rem = budget - sysLen;
  const kept = [];
  for (let i = rest.length - 1; i >= 0 && rem > 0; i -= 1) {
    const len = cLen(rest[i].content);
    if (len <= rem) { kept.push(rest[i]); rem -= len; }
    else {
      const content = cCut(rest[i].content, rem);
      if (cLen(content) > 0) kept.push({ ...rest[i], content });
      rem = 0;
    }
  }
  return [...sys, ...kept.reverse()];
}

const PAT_FINE_RE = /\bgithub_pat_[A-Za-z0-9_]{10,255}\b/g;
const PAT_CLASSIC_RE = /\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g;
const KEY_PATTERN = "(?:(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL|AUTH_SECRET|API_KEY)(?:_[A-Z0-9_]+)?|[A-Z0-9_]+(?:_SECRET|_TOKEN|_API_KEY|_PASSWORD|_PRIVATE_KEY|_ACCESS_KEY|_CREDENTIALS?))";
const ENV_JSON_RE = new RegExp(`("${KEY_PATTERN}"\\s*:\\s*")([^"\\\\]*(?:\\\\.[^"\\\\]*)*)(")`, "gi");
const ENV_ASSIGN_RE = new RegExp(`\\b(${KEY_PATTERN}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;&]+)`, "gi");

// OmniRoute #25245: redact github_pat_*, classic GH tokens, and secret-prefixed env vars.
export function redactFineGrainedSecrets(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(PAT_FINE_RE, "[REDACTED]")
    .replace(PAT_CLASSIC_RE, "[REDACTED]")
    .replace(ENV_JSON_RE, "$1[REDACTED]$3")
    .replace(ENV_ASSIGN_RE, "$1[REDACTED]");
}

// OmniRoute #25207 (CWE-400): clamp limit in [1, 500] and offset in [0, 100_000].
export function clampPagination(limit, offset, options = {}) {
  const maxLimit = Number.isFinite(options.maxLimit) && options.maxLimit >= 1 ? Math.min(Math.trunc(options.maxLimit), PAGINATION_MAX_LIMIT) : PAGINATION_MAX_LIMIT;
  const maxOffset = Number.isFinite(options.maxOffset) && options.maxOffset >= 0 ? Math.min(Math.trunc(options.maxOffset), PAGINATION_MAX_OFFSET) : PAGINATION_MAX_OFFSET;
  const defLimit = Number.isFinite(options.defaultLimit) && options.defaultLimit >= 1 ? Math.min(Math.trunc(options.defaultLimit), maxLimit) : Math.min(PAGINATION_DEFAULT_LIMIT, maxLimit);
  const pl = limit !== undefined && limit !== null && String(limit).trim() !== "" ? Number(limit) : Number.NaN;
  const po = offset !== undefined && offset !== null && String(offset).trim() !== "" ? Number(offset) : 0;
  return {
    limit: Number.isFinite(pl) ? Math.min(Math.max(1, clampPageValue(pl)), maxLimit) : defLimit,
    offset: Number.isFinite(po) ? Math.min(clampPageValue(po), maxOffset) : 0,
  };
}
