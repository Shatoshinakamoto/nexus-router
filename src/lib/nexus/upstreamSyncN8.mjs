// =============================================================================
// File: src/lib/nexus/upstreamSyncN8.mjs
// Purpose: Clean-room MIT upstream sync helpers for OmniRoute
//          `f9a33df4af81..7dcea8e60569` (Wave N8).
//          (`decolua/9router` `42a5751f63e9..ae10bda68c6d` adds a parallel
//          Rust runtime and Windows Rust type fixes; skipped for JS helpers.)
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget (`open-sse/nexus` + `packages/nexus-router-core`
//          = 254,516 B) remains strictly below 255,000 B (484 B headroom left).
// Bounds:  CWE-20, CWE-79, CWE-200, CWE-400, CWE-532, CWE-918, CWE-1321.
//          Zero external dependencies.
// =============================================================================

import { extractRefusalText } from "./upstreamSyncF9a33df.mjs";

export const MAX_GROUNDING_ANSWER_CHARS = 64 * 1024;
export const MAX_ERROR_SCAN_CHARS = 64 * 1024;
export const DEFAULT_DECODE_CONCURRENCY = 4;
export const DEFAULT_DECODE_MAX_WAITERS = 64;
export const DEFAULT_DECODE_TIMEOUT_MS = 30_000;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function normalizeHost(hostname) {
  return String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
}

// --- 1. OmniRoute PR #25519 (4a399e1efb): keep "error" finish_reason on buffered tool calls ---

const INCOMPLETE_FINISH_REASONS = new Set([
  "length",
  "max_tokens",
  "content_filter",
  "continuation",
  "incomplete",
]);

/**
 * Normalizes finish_reason on a choice that already contains complete buffered tool calls.
 * Preserves `"error"` and incomplete finish reasons so callers (e.g. Claude clients) can
 * detect failed turns instead of rewriting them to `"tool_calls"`.
 */
export function preserveErrorFinishForBufferedTools(finishReason, sawFinishReason, hasToolCalls) {
  if (!hasToolCalls) return finishReason;
  const lower = typeof finishReason === "string" ? finishReason.trim().toLowerCase() : "";
  const keepsReason = INCOMPLETE_FINISH_REASONS.has(lower) || lower === "error";
  if (!sawFinishReason || !keepsReason) return "tool_calls";
  return finishReason;
}

// --- 2. OmniRoute PR #25423 (af4d61d5cf): Gemini grounding -> OpenAI url_citation annotations ---

function hasValidCitationPositions(citation) {
  if (!isRecord(citation)) return false;
  const s = citation.start_index;
  const e = citation.end_index;
  return (
    Number.isSafeInteger(s) && s >= 0 && Number.isSafeInteger(e) && e >= 0
  );
}

/** True when any `url_citation` annotation lacks valid non-negative integer indices. */
export function lacksCitationPositions(annotations) {
  if (!Array.isArray(annotations)) return false;
  return annotations.some(
    (entry) =>
      isRecord(entry) &&
      entry.type === "url_citation" &&
      !hasValidCitationPositions(entry.url_citation)
  );
}

/**
 * Sanitizes `url_citation` annotations: allows only `http:`/`https:` URLs and guarantees
 * integer `[start_index, end_index]` (defaulting unknown positions to `[0, 0]`).
 */
export function normalizeUrlCitationPositions(annotations) {
  if (!Array.isArray(annotations)) return [];
  const out = [];
  for (const entry of annotations) {
    if (!isRecord(entry) || entry.type !== "url_citation") continue;
    const raw = isRecord(entry.url_citation) ? entry.url_citation : null;
    const url = raw ? safeHttpUrl(raw.url) : null;
    if (!raw || !url) continue;
    const kept = { url };
    if (typeof raw.title === "string") kept.title = raw.title;
    if (hasValidCitationPositions(raw)) {
      kept.start_index = raw.start_index;
      kept.end_index = raw.end_index;
    } else {
      kept.start_index = 0;
      kept.end_index = 0;
    }
    out.push({ type: "url_citation", url_citation: kept });
  }
  return out;
}

/**
 * Extracts OpenAI Chat `url_citation` annotations from Gemini grounding metadata.
 * Gemini reports UTF-8 byte offsets within a part while Chat expects UTF-16 character offsets
 * across the answer, so cited passages are matched by text (bounded to `MAX_GROUNDING_ANSWER_CHARS`).
 */
export function extractGeminiUrlCitations(metadata, answer = "") {
  if (!isRecord(metadata)) return [];
  const chunks = Array.isArray(metadata.groundingChunks)
    ? metadata.groundingChunks
    : Array.isArray(metadata.grounding_chunks)
      ? metadata.grounding_chunks
      : null;
  if (!chunks) return [];
  const supports = Array.isArray(metadata.groundingSupports)
    ? metadata.groundingSupports
    : Array.isArray(metadata.grounding_supports)
      ? metadata.grounding_supports
      : [];
  const boundedAnswer =
    typeof answer === "string" ? answer.slice(0, MAX_GROUNDING_ANSWER_CHARS) : "";

  const out = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const web = isRecord(chunks[i]?.web) ? chunks[i].web : null;
    const url = web ? safeHttpUrl(web.uri) : null;
    if (!url) continue;
    const title = typeof web.title === "string" && web.title ? web.title : url;
    const support = supports.find((s) => {
      if (!isRecord(s)) return false;
      const ids = Array.isArray(s.groundingChunkIndices)
        ? s.groundingChunkIndices
        : Array.isArray(s.grounding_chunk_indices)
          ? s.grounding_chunk_indices
          : [];
      return ids.includes(i);
    });
    const seg = isRecord(support?.segment) ? support.segment : null;
    const segText = typeof seg?.text === "string" && seg.text ? seg.text : "";
    const citation = { title, url };
    if (segText && boundedAnswer) {
      const hint = Number.isSafeInteger(seg.startIndex) && seg.startIndex >= 0
        ? seg.startIndex
        : Number.isSafeInteger(seg.start_index) && seg.start_index >= 0
          ? seg.start_index
          : 0;
      let start = boundedAnswer.lastIndexOf(segText, Math.min(hint, boundedAnswer.length));
      if (start < 0) start = boundedAnswer.indexOf(segText);
      if (start >= 0) {
        citation.start_index = start;
        citation.end_index = start + segText.length;
      }
    }
    out.push({ type: "url_citation", url_citation: citation });
  }
  return out;
}

// --- 3. OmniRoute PR #25480 (6069f12b59): OpenAI refusal -> Gemini text parts ---

/** Converts an OpenAI message/delta `refusal` field into zero or one Gemini text part. */
export function openAiRefusalToGeminiParts(part) {
  const text = extractRefusalText(part);
  return text ? [{ text }] : [];
}

// --- 4. OmniRoute PR #25481 (e8809d7e41): Gemini 4 minimal -> low & CONTINUATION -> length ---

const GEMINI_4_PLUS_RE = /(?:^|\/)gemini-(?:[4-9]|[1-9]\d+)(?:$|[-.])/i;
const TIERED_GEMINI_FLASH_RE = /(?:^|\/)gemini-3\.[678]-flash(?:-(?:tiered|low|medium|high))?$/i;

const GEMINI_SAFETY_FINISH_REASONS = new Set([
  "safety",
  "recitation",
  "blocklist",
  "prohibited_content",
  "spii",
  "image_safety",
  "other_block",
]);

/** Floors `minimal` thinking level to `low` for Gemini 4+ and tiered Gemini 3.6-3.8 Flash. */
export function normalizeGemini4ThinkingLevel(model, level) {
  if (typeof model !== "string" || typeof level !== "string") return level;
  if (level.trim().toLowerCase() !== "minimal") return level;
  return GEMINI_4_PLUS_RE.test(model) || TIERED_GEMINI_FLASH_RE.test(model) ? "low" : level;
}

/**
 * Normalizes Gemini finish/block reasons for OpenAI (`"length"`) or Claude (`"max_tokens"`)
 * clients, treating `CONTINUATION` and `MAX_TOKENS` as output-limit stops.
 */
export function normalizeGeminiFinishReason(value, targetFormat = "openai") {
  if (typeof value !== "string") return value;
  const lower = value.trim().toLowerCase();
  if (!lower) return value;
  if (lower === "max_tokens" || lower === "continuation" || lower === "length") {
    return targetFormat === "claude" ? "max_tokens" : "length";
  }
  if (GEMINI_SAFETY_FINISH_REASONS.has(lower)) {
    return targetFormat === "claude" ? "refusal" : "content_filter";
  }
  return lower;
}

// --- 5. OmniRoute PR #25479 (8dfee1ac66) & #25482 (8ffbdd393b): inlineData & file URL MIME ---

/** Drops Gemini `inlineData` / `inline_data` parts whose `data` payload is an empty string. */
export function filterEmptyGeminiInlineData(parts) {
  if (!Array.isArray(parts)) return [];
  return parts.filter((part) => {
    if (!isRecord(part)) return true;
    if (isRecord(part.inlineData) && part.inlineData.data === "") return false;
    if (isRecord(part.inline_data) && part.inline_data.data === "") return false;
    return true;
  });
}

const MEDIA_MIME_BY_EXT = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["pdf", "application/pdf"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["flac", "audio/flac"],
]);

const TEXT_FILE_MIME_BY_EXT = new Map([
  ["txt", "text/plain"],
  ["md", "text/plain"],
  ["csv", "text/csv"],
  ["html", "text/html"],
  ["htm", "text/html"],
  ["css", "text/css"],
  ["xml", "text/xml"],
  ["rtf", "text/rtf"],
  ["js", "text/javascript"],
  ["json", "application/json"],
]);

function urlExtension(rawUrl) {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return "";
  const pathname = new URL(safe).pathname;
  const base = pathname.slice(pathname.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Infers an IANA MIME type from an `http:`/`https:` URL path extension (query/fragment ignored).
 * Text document extensions apply only when `isFilePart === true`; unknown `file_url` documents
 * fall back to `options.fallback` (e.g. `"application/pdf"`). Returns `""` on invalid URLs.
 */
export function inferGeminiFileMimeFromUrl(url, options = {}) {
  if (!safeHttpUrl(url)) return "";
  const ext = urlExtension(url);
  if (options.isFilePart === true && TEXT_FILE_MIME_BY_EXT.has(ext)) {
    return TEXT_FILE_MIME_BY_EXT.get(ext);
  }
  if (MEDIA_MIME_BY_EXT.has(ext)) {
    return MEDIA_MIME_BY_EXT.get(ext);
  }
  return typeof options.fallback === "string" ? options.fallback : "";
}

// --- 6. OmniRoute PR #25536 (43f6e3ea81): Gemini / Antigravity non-stream output check ---

const hasNonBlank = (v) => typeof v === "string" && v.trim().length > 0;

function isGeminiReplyShape(obj) {
  return isRecord(obj) && (Array.isArray(obj.candidates) || isRecord(obj.promptFeedback));
}

/** Unwraps a bare Gemini reply or an Antigravity `{ response: { ... } }` envelope. */
export function extractGeminiReply(body) {
  if (!isRecord(body)) return null;
  if (isGeminiReplyShape(body)) return body;
  return isGeminiReplyShape(body.response) ? body.response : null;
}

function geminiPartHasOutput(part) {
  if (!isRecord(part)) return false;
  return (
    hasNonBlank(part.text) ||
    isRecord(part.functionCall) ||
    isRecord(part.executableCode) ||
    isRecord(part.codeExecutionResult) ||
    (isRecord(part.inlineData) && hasNonBlank(part.inlineData.data)) ||
    (isRecord(part.inline_data) && hasNonBlank(part.inline_data.data)) ||
    (isRecord(part.fileData) && hasNonBlank(part.fileData.fileUri))
  );
}

/** True when a Gemini/Antigravity reply contains content, a refusal, or an output-limit stop. */
export function geminiReplyHasOutput(reply) {
  if (!isRecord(reply)) return false;
  const blockReason = isRecord(reply.promptFeedback) ? reply.promptFeedback.blockReason : null;
  if (normalizeGeminiFinishReason(blockReason) === "content_filter") return true;
  if (!Array.isArray(reply.candidates)) return false;
  return reply.candidates.some((cand) => {
    if (!isRecord(cand)) return false;
    const finish = normalizeGeminiFinishReason(cand.finishReason);
    const parts = isRecord(cand.content) ? cand.content.parts : null;
    return (
      finish === "content_filter" ||
      finish === "length" ||
      (Array.isArray(parts) && parts.some(geminiPartHasOutput))
    );
  });
}

// --- 7. OmniRoute PR #25522 (0748e3074b): strict header log redaction (CWE-532) ---

const SESSION_ID_HEADERS = new Set([
  "session-id",
  "session_id",
  "x-opencode-session-id",
  "x-session-affinity",
  "x-session-id",
  "x-claude-code-session-id",
]);

const SENSITIVE_HEADER_SUBSTRINGS = [
  "authorization",
  "x-api-key",
  "apikey",
  "cookie",
  "token",
  "secret",
  "password",
  "runtimekey",
  "storage-state",
  "storagestate",
  "capability",
  "x-omniroute-lease-owner",
  "x-omniroute-self-hop",
  "x-opencode-relay-proxy",
  "x-opencode-relay-auth",
];

const CREDENTIAL_WORDS = new Set([
  "authorization",
  "auth",
  "apikey",
  "token",
  "secret",
  "password",
  "passwd",
  "passphrase",
  "cookie",
  "credential",
  "credentials",
  "bearer",
  "runtimekey",
  "privatekey",
  "accesskey",
  "signature",
]);

/** Splits camelCase/delimiters and checks whether a header/field name denotes a credential. */
export function isCredentialHeaderName(name) {
  if (typeof name !== "string" || !name) return false;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((w) => CREDENTIAL_WORDS.has(w));
}

/**
 * Redacts sensitive headers for request logs. Only explicit session-ID headers keep a short
 * `first10...last5` fingerprint for correlation; every credential header is replaced wholly
 * with `"[REDACTED]"` (zero prefix/suffix leak, CWE-532). Preserves `x-ratelimit-*` headers.
 */
export function maskSensitiveHeaders(headers) {
  if (!headers || typeof headers !== "object") return {};
  const entries =
    typeof headers.entries === "function"
      ? Array.from(headers.entries())
      : Object.entries(headers);
  const masked = {};
  for (const [key, value] of entries) {
    if (UNSAFE_KEYS.has(key)) continue;
    const lower = key.toLowerCase();
    if (lower.startsWith("x-ratelimit-")) {
      masked[key] = value;
      continue;
    }
    const compact = lower.replace(/-/g, "");
    const isSessionId = SESSION_ID_HEADERS.has(lower);
    const isSensitive =
      isSessionId ||
      isCredentialHeaderName(key) ||
      SENSITIVE_HEADER_SUBSTRINGS.some((s) => compact.includes(s.replace(/-/g, "")));
    if (!isSensitive) {
      masked[key] = value;
      continue;
    }
    if (isSessionId && typeof value === "string" && value.length > 20) {
      masked[key] = `${value.slice(0, 10)}...${value.slice(-5)}`;
    } else if (value) {
      masked[key] = "[REDACTED]";
    } else {
      masked[key] = value;
    }
  }
  return masked;
}

// --- 8. OmniRoute PR #25504 (b415d46ba2): Anthropic model-scoped 403 refusal ---

const ANTHROPIC_PROVIDER_IDS = new Set(["claude", "anthropic"]);
const ANTHROPIC_MODEL_REFUSAL_RE =
  /^(?:model:\s+\S|access to this model requires an access grant)/i;

function parseErrorRecord(raw) {
  if (isRecord(raw)) return raw;
  if (typeof raw !== "string" || raw.length > MAX_ERROR_SCAN_CHARS) return null;
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Returns `true` when Anthropic refuses a single model with HTTP 403 `permission_error`
 * (`model: <id>` or access-grant prompt), so routing keeps the credential active for other models.
 */
export function isAnthropicModelScopedRefusal(provider, status, errorBodies) {
  if (status !== 403 || typeof provider !== "string") return false;
  if (!ANTHROPIC_PROVIDER_IDS.has(provider.trim().toLowerCase())) return false;
  const list = Array.isArray(errorBodies) ? errorBodies : [errorBodies];
  return list.some((raw) => {
    const body = parseErrorRecord(raw);
    const err = isRecord(body?.error) ? body.error : null;
    return (
      err?.type === "permission_error" &&
      typeof err.message === "string" &&
      ANTHROPIC_MODEL_REFUSAL_RE.test(err.message.trim())
    );
  });
}

// --- 9. OmniRoute PR #25202 (7caa0c4281): key-scoped bare model provider inference ---

function isConnectionActive(conn) {
  if (!isRecord(conn)) return false;
  if (conn.isActive === false || conn.is_active === false || conn.is_active === 0) return false;
  if (conn.disabled === true || conn.revoked === true) return false;
  return true;
}

/**
 * Restricts connections to those allowed for an API key (`null`/`undefined` = unrestricted;
 * an array — including `[]` — fails closed to only listed connection IDs).
 */
export function filterConnectionsByKeyScope(connections, allowedConnectionIds) {
  if (!Array.isArray(connections)) return [];
  const active = connections.filter(isConnectionActive);
  if (allowedConnectionIds === null || allowedConnectionIds === undefined) return active;
  if (!Array.isArray(allowedConnectionIds)) return [];
  const allowed = new Set(allowedConnectionIds.map((id) => String(id)));
  return active.filter((conn) => conn.id !== undefined && conn.id !== null && allowed.has(String(conn.id)));
}

/**
 * Resolves bare-model candidate providers strictly within the caller API key's allowed
 * connections so out-of-scope connections never influence routing or leak existence.
 */
export function resolveScopedBareModelProvider(
  candidateProviders,
  connections,
  allowedConnectionIds = null
) {
  const candidates = Array.isArray(candidateProviders)
    ? candidateProviders.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim().toLowerCase())
    : [];
  const scoped = filterConnectionsByKeyScope(connections, allowedConnectionIds);
  const activeProviders = new Set(
    scoped
      .map((c) => (typeof c.provider === "string" ? c.provider.trim().toLowerCase() : ""))
      .filter(Boolean)
  );
  const inScopeCandidates = candidates.filter((p) => activeProviders.has(p));
  const outsideScopeCandidates = candidates.filter((p) => !activeProviders.has(p));
  return {
    activeProviders: Array.from(activeProviders),
    inScopeCandidates,
    outsideScopeCandidates,
    selectedProvider: inScopeCandidates[0] ?? null,
  };
}

/** Formats a key-scope refusal without naming providers or leaking connection counts (CWE-200). */
export function formatKeyScopeRefusalMessage(restriction, advice) {
  const r = typeof restriction === "string" && restriction.trim()
    ? restriction.trim()
    : "this API key's connection allowlist / quota scope";
  const a = typeof advice === "string" && advice.trim()
    ? advice.trim()
    : "add them to the key in the dashboard, or use a key without that scope";
  return `The connections that serve this request are excluded by ${r} — ${a}`;
}

// --- 10. OmniRoute PR #25119 (8b8275b94b): bounded concurrency decode queue (CWE-400) ---

/**
 * Creates a bounded FIFO semaphore limiting concurrent large compressed-body decodes.
 * Waiters honor `AbortSignal` and `timeoutMs`; `release()` is idempotent.
 */
export function createBoundedDecodeQueue(options = {}) {
  const maxConcurrent = Number.isInteger(options.maxConcurrent) && options.maxConcurrent >= 1
    ? options.maxConcurrent
    : DEFAULT_DECODE_CONCURRENCY;
  const maxWaiters = Number.isInteger(options.maxWaiters) && options.maxWaiters >= 0
    ? options.maxWaiters
    : DEFAULT_DECODE_MAX_WAITERS;
  const defaultTimeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs >= 0
    ? Math.trunc(options.timeoutMs)
    : DEFAULT_DECODE_TIMEOUT_MS;

  let active = 0;
  const waiters = [];

  const makeTicket = () => {
    let released = false;
    return {
      acquired: true,
      release() {
        if (released) return;
        released = true;
        while (waiters.length > 0) {
          const next = waiters.shift();
          if (!next.done) {
            next.grant();
            return;
          }
        }
        active -= 1;
      },
    };
  };

  return {
    stats: () => ({ active, waiting: waiters.length, maxConcurrent, maxWaiters }),
    acquire(reqOptions = {}) {
      const signal = reqOptions.signal ?? null;
      if (signal?.aborted) {
        return Promise.resolve({ acquired: false, reason: "aborted" });
      }
      if (active < maxConcurrent) {
        active += 1;
        return Promise.resolve(makeTicket());
      }
      if (waiters.length >= maxWaiters) {
        return Promise.resolve({ acquired: false, reason: "queue_full" });
      }
      const timeoutMs = Number.isFinite(reqOptions.timeoutMs) && reqOptions.timeoutMs >= 0
        ? Math.trunc(reqOptions.timeoutMs)
        : defaultTimeoutMs;

      return new Promise((resolve) => {
        const entry = { done: false, grant: null };
        let timer = null;
        const cleanup = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (signal) signal.removeEventListener("abort", onAbort);
        };
        const finishFail = (reason) => {
          if (entry.done) return;
          entry.done = true;
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          cleanup();
          resolve({ acquired: false, reason });
        };
        const onAbort = () => finishFail("aborted");
        entry.grant = () => {
          entry.done = true;
          cleanup();
          resolve(makeTicket());
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        if (timeoutMs > 0) {
          // Bounded timeout cleared in cleanup(); intentionally NOT unref'd so awaiting callers always settle.
          timer = setTimeout(() => finishFail("timeout"), timeoutMs);
        }
        waiters.push(entry);
      });
    },
  };
}

// --- 11. OmniRoute PR #25527 (8a300c8294): skip provider balance fetch on custom base URLs ---

const SHARED_SECOND_LEVEL_TLDS = new Set(["ac", "co", "com", "edu", "gov", "net", "org"]);

function registrableSiteOf(address) {
  const safe = safeHttpUrl(address);
  if (!safe) return null;
  const host = normalizeHost(new URL(safe).hostname);
  if (!host) return null;
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return host;
  const labels = host.split(".");
  if (labels.length < 3) return host;
  const [second, top] = labels.slice(-2);
  const size = top.length === 2 && SHARED_SECOND_LEVEL_TLDS.has(second) ? 3 : 2;
  return labels.slice(-size).join(".");
}

/**
 * Returns `true` when `baseUrl` points outside `ownSites` (or is malformed/non-http(s)),
 * so balance fetchers never send a gateway key to an unrelated provider endpoint.
 */
export function usesCustomProviderAddress(baseUrl, ownSites = [], options = {}) {
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") return false;
  if (options.fixedAddress === true || options.ownReading === true) return false;
  const site = registrableSiteOf(baseUrl);
  if (!site) return true;
  const known = Array.isArray(ownSites)
    ? ownSites.map(registrableSiteOf).filter(Boolean)
    : [];
  if (known.length === 0) return true;
  return !known.includes(site);
}

/** Returns `apiKey` only when the connection targets one of the provider's own sites. */
export function providerKeyIfOwnAddress(apiKey, baseUrl, ownSites = [], options = {}) {
  return usesCustomProviderAddress(baseUrl, ownSites, options) ? undefined : apiKey;
}

// --- 12. OmniRoute PR #25483 (4aee16f0a2) & #25488 (9f3576f03b): effort refusal & stripping ---

const NAMES_EFFORT_RE =
  /effort|reasoning|thinking(?!\W{0,4}blocks?\b)|output_config(?!\W{0,3}format)|["'`\\](?:none|minimal|low|medium|high|xhigh|max|ultra)["'`\\]/i;
const BLOCKS_TEXT_RE = /invalid_prompt|(?:usage|content)[ _-]?polic|\bsafety\b/i;
const TOO_LONG_RE =
  /context[ _-]?(?:length|window)[ _-]exceeded|exceed(?:s|ed|ing)?\b[^.]{0,60}\bcontext[ _-]?(?:length|window)\b/i;
const LINK_RE = /\bhttps?:\/\/[^\s"'\\<>]+|\b[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}\/[^\s"'\\<>]*/gi;
const GENERIC_ERROR_WORDS = new Set(
  (
    "a an and are argument arguments bad body check code content does entity error errors failed " +
    "for in input invalid is malformed not of on or parameter parameters params please provider " +
    "request response returned s status streaming support supported the this to unprocessable unsupported " +
    "upstream validation value values was with your"
  ).split(" ")
);
const UNSPECIFIC_FIELDS = new Set(["", "model", "body", "request"]);

/**
 * True when an upstream 400/422 could be a refusal of the reasoning-effort field.
 * Refuses to classify safety/content-policy blocks, context-length errors, or unrelated params.
 */
export function canBeEffortRefusal(status, bodyText) {
  if (status !== 400 && status !== 422) return false;
  if (typeof bodyText !== "string") return false;
  const bounded = bodyText.slice(0, MAX_ERROR_SCAN_CHARS);
  if (BLOCKS_TEXT_RE.test(bounded)) return false;
  const withoutLinks = bounded.replaceAll("\\/", "/").replace(LINK_RE, " ");
  let message = withoutLinks;
  let param = "";
  const parsed = parseErrorRecord(withoutLinks);
  if (parsed) {
    const err = isRecord(parsed.error) ? parsed.error : parsed;
    if (typeof err.message === "string") message = err.message;
    if (typeof err.param === "string") param = err.param;
  }
  if (!/effort/i.test(withoutLinks)) {
    if (TOO_LONG_RE.test(withoutLinks)) return false;
    if (!UNSPECIFIC_FIELDS.has(param) && !NAMES_EFFORT_RE.test(param)) return false;
  }
  const words = message.toLowerCase().match(/[a-z]+/g) ?? [];
  const givesNoCause = words.length > 0 && words.every((w) => GENERIC_ERROR_WORDS.has(w));
  return NAMES_EFFORT_RE.test(withoutLinks) || givesNoCause;
}

/**
 * Returns a copy of `body` with the effort knob stripped for a single fallback retry
 * (`"responses"` strips `reasoning.effort`; `"claude"` strips `output_config.effort` and
 * optionally auto-added `thinking`), or `null` if no effort knob is present.
 */
export function stripReasoningEffortForRetry(body, target = "responses", options = {}) {
  if (!isRecord(body)) return null;
  const out = {};
  for (const k of Object.keys(body)) {
    if (!UNSAFE_KEYS.has(k)) out[k] = body[k];
  }
  if (target === "claude") {
    if (!isRecord(out.output_config) || !out.output_config.effort) return null;
    const other = {};
    for (const k of Object.keys(out.output_config)) {
      if (k !== "effort" && !UNSAFE_KEYS.has(k)) other[k] = out.output_config[k];
    }
    delete out.output_config;
    if (Object.keys(other).length > 0) out.output_config = other;
    if (options.addsThinking === true) delete out.thinking;
    return out;
  }
  if (!isRecord(out.reasoning) || !out.reasoning.effort) return null;
  const other = {};
  for (const k of Object.keys(out.reasoning)) {
    if (k !== "effort" && !UNSAFE_KEYS.has(k)) other[k] = out.reasoning[k];
  }
  delete out.reasoning;
  if (Object.keys(other).length > 0) out.reasoning = other;
  return out;
}

// --- 13. OmniRoute PR #25533 (51d9494e72): skip retired media-only models in chat combos ---

/** Data-driven check keeping retired video/media models excluded from chat combo candidates. */
export function isRetiredMediaOnlyTarget(modelId, retiredMediaIds) {
  if (typeof modelId !== "string" || !modelId.trim() || !retiredMediaIds) return false;
  const needle = modelId.trim().toLowerCase();
  const bare = needle.includes("/") ? needle.slice(needle.indexOf("/") + 1) : needle;
  if (typeof retiredMediaIds.has === "function") {
    return retiredMediaIds.has(needle) || retiredMediaIds.has(bare);
  }
  if (Array.isArray(retiredMediaIds)) {
    const normalized = new Set(
      retiredMediaIds.filter((id) => typeof id === "string").map((id) => id.trim().toLowerCase())
    );
    return normalized.has(needle) || normalized.has(bare);
  }
  return false;
}

// --- 14. OmniRoute PR #25105 (2e363b45ec): avoid empty user msg on continuation turn ---

/** Maps empty-string continuation `input` to `[]` so stored history gets no blank user message. */
export function normalizeContinuationDeltaInput(input) {
  if (input === "" || input === null || input === undefined) return [];
  return input;
}

// --- 15. OmniRoute PR #25549 (954d30cb7a): fail connection test on refused token refresh ---

/** Accepts an OAuth refresh result only when it contains a non-empty string `accessToken`. */
export function unwrapRefreshedOAuthResult(result) {
  if (!isRecord(result)) return null;
  return typeof result.accessToken === "string" && result.accessToken.trim().length > 0
    ? result
    : null;
}

// --- 16. OmniRoute PR #25663 (442ae82c79): exact whole-hostname matching ---

/**
 * Parses `url` (`http:`/`https:`) and matches its whole normalized hostname against
 * `allowedHosts`, rejecting substring spoofing such as `api.example.com.attacker.test`.
 */
export function matchesExactHost(url, allowedHosts) {
  const safe = safeHttpUrl(url);
  if (!safe || !allowedHosts) return false;
  const host = normalizeHost(new URL(safe).hostname);
  if (!host) return false;
  const list = Array.isArray(allowedHosts) ? allowedHosts : [allowedHosts];
  return list.some((candidate) => typeof candidate === "string" && normalizeHost(candidate) === host);
}
