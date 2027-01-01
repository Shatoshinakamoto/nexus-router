// =============================================================================
// File: src/lib/nexus/upstreamSyncF9a33df.mjs
// Purpose: Clean-room MIT upstream sync helpers for OmniRoute
//          `cca4562deb8b..f9a33df4af81` (Wave N6).
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget (`open-sse/nexus` + `packages/nexus-router-core`
//          = 254,332 B) remains strictly below 255,000 B (668 B headroom left).
// Bounds:  CWE-20, CWE-22, CWE-400, CWE-532, CWE-918, CWE-1321. Zero deps.
// =============================================================================

export const MASKED_BILLING_NOTICE_MAX = 512;
export const MASKED_BILLING_CONTENT_REASON = "upstream exhaustion marker in assistant content";
export const MAX_SSE_SYNTH_BYTES = 16 * 1024 * 1024;
export const MAX_LIVE_WS_FRAME_BYTES = 64 * 1024;
export const MAX_COOKIE_NAME_LEN = 128;
export const MAX_SYNTH_CHOICES = 64;
export const MAX_SYNTH_TOOL_CALLS = 128;

// OmniRoute PR #25453 & #25454: newly forwardable client betas & safeguards pair set.
export const FORWARDABLE_CLAUDE_BETAS_ADDED = Object.freeze([
  "thinking-display-titles-2026-12-01",
  "fine-grained-tool-streaming-2025-05-14",
  "dangerous-tool-use-2026-10-15",
  "dangerous-tool-use-classifier-tool-calls-2026-11-23",
  "auto-mode-classifier-2026-07-16",
]);

export const SAFEGUARDS_PAIRED_BETAS = Object.freeze([
  "dangerous-tool-use-2026-09-03",
  "dangerous-tool-use-2026-10-15",
  "dangerous-tool-use-classifier-tool-calls-2026-11-23",
  "auto-mode-classifier-2026-07-16",
]);

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// --- 1. OmniRoute PR #25216 (c55beb3f3b): masked billing anti-false-positive ---

const MASKED_BILLING_LACKS_CREDITS_RE =
  /(?:\bnot|n['’]t)\s+(?:have\s+)?enough\s+credits?\b|\bcredit\s+balance\s+(?:is\s+)?(?:too\s+low|exhausted|empty)\b|\bout\s+of\s+funds\b/i;

const CONDITIONAL_INTRODUCER_RE =
  /\b(?:if|when|whenever|unless|in\s+case|assuming|suppose|should)\b/i;

function isDirectExhaustionStatement(text) {
  const match = MASKED_BILLING_LACKS_CREDITS_RE.exec(text);
  if (!match) return false;
  const before = text.slice(0, match.index);
  const parts = before.split(/[.!?;]+/);
  const clause = parts[parts.length - 1] ?? "";
  return !CONDITIONAL_INTRODUCER_RE.test(clause);
}

function readFirstChoiceText(payload) {
  if (!isRecord(payload)) return "";
  if (typeof payload.text === "string") return payload.text;
  const first = Array.isArray(payload.choices) ? payload.choices[0] : null;
  if (!isRecord(first)) return "";
  const msg = isRecord(first.message) ? first.message : isRecord(first.delta) ? first.delta : null;
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((p) => (typeof p === "string" ? p : isRecord(p) && typeof p.text === "string" ? p.text : ""))
      .join("");
  }
  return "";
}

function readCompletionTokens(payload) {
  if (!isRecord(payload)) return 0;
  if (typeof payload.completionTokens === "number" && Number.isFinite(payload.completionTokens)) {
    return payload.completionTokens;
  }
  const usage = isRecord(payload.usage) ? payload.usage : null;
  return typeof usage?.completion_tokens === "number" && Number.isFinite(usage.completion_tokens)
    ? usage.completion_tokens
    : 0;
}

/**
 * Classifies HTTP-200 assistant content that masks a billing/credits exhaustion notice.
 * Emits a fixed diagnostic string only (never echoes assistant text, avoiding CWE-532 leaks).
 * Conditional/hypothetical advice rejects per-request without marking quota exhausted.
 */
export function classifyMaskedBillingNotice(payload) {
  const ok = {
    valid: true,
    maskedBilling: false,
    direct: false,
    quotaExhausted: false,
    reason: null,
    upstreamFailure: null,
  };
  const completionTokens = readCompletionTokens(payload);
  const text = readFirstChoiceText(payload);
  if (
    completionTokens > 0 ||
    !text ||
    text.length >= MASKED_BILLING_NOTICE_MAX ||
    !MASKED_BILLING_LACKS_CREDITS_RE.test(text)
  ) {
    return ok;
  }
  if (!isDirectExhaustionStatement(text)) {
    return {
      valid: false,
      maskedBilling: true,
      direct: false,
      quotaExhausted: false,
      reason: MASKED_BILLING_CONTENT_REASON,
      upstreamFailure: null,
    };
  }
  return {
    valid: false,
    maskedBilling: true,
    direct: true,
    quotaExhausted: true,
    reason: MASKED_BILLING_CONTENT_REASON,
    upstreamFailure: {
      status: 402,
      type: "insufficient_quota",
      code: "credits_exhausted",
      message: MASKED_BILLING_CONTENT_REASON,
      requestScoped: false,
      retryable: false,
    },
  };
}

// --- 2. OmniRoute PR #25151 (6be995ba18): replay message.refusal as delta.refusal ---

/** Returns the string `refusal` field on a chat message/delta, or "". */
export function extractRefusalText(part) {
  if (!isRecord(part)) return "";
  return typeof part.refusal === "string" ? part.refusal : "";
}

/**
 * Synthesizes OpenAI SSE text from a non-streaming Chat Completion JSON payload,
 * preserving `delta.content`, `delta.refusal`, indexed `delta.tool_calls`, and finish reason.
 */
export function synthesizeOpenAiSseWithRefusal(payload) {
  let body = payload;
  if (typeof payload === "string") {
    if (Buffer.byteLength(payload, "utf8") > MAX_SSE_SYNTH_BYTES) {
      throw new RangeError("payload exceeds MAX_SSE_SYNTH_BYTES");
    }
    body = JSON.parse(payload);
  }
  if (!isRecord(body) || !Array.isArray(body.choices)) {
    throw new TypeError("payload must be an object with a choices array");
  }
  const id = typeof body.id === "string" ? body.id : "chatcmpl-synth";
  const model = typeof body.model === "string" ? body.model : "";
  const created =
    typeof body.created === "number" && Number.isFinite(body.created) ? Math.trunc(body.created) : 0;

  const chunks = [];
  const emit = (choiceIdx, delta, finishReason = null) => {
    chunks.push(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: choiceIdx, delta, finish_reason: finishReason }],
      })}\n\n`
    );
  };

  const count = Math.min(body.choices.length, MAX_SYNTH_CHOICES);
  for (let i = 0; i < count; i += 1) {
    const choice = body.choices[i];
    if (!isRecord(choice)) continue;
    const choiceIdx =
      typeof choice.index === "number" && Number.isInteger(choice.index) && choice.index >= 0
        ? choice.index
        : i;
    const msg = isRecord(choice.message) ? choice.message : {};
    const role = typeof msg.role === "string" && msg.role ? msg.role : "assistant";
    emit(choiceIdx, { role });
    if (typeof msg.content === "string" && msg.content.length > 0) {
      emit(choiceIdx, { content: msg.content });
    }
    const refusal = extractRefusalText(msg);
    if (refusal.length > 0) {
      emit(choiceIdx, { refusal });
    }
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const indexed = msg.tool_calls.slice(0, MAX_SYNTH_TOOL_CALLS).map((tc, idx) => {
        if (!isRecord(tc)) return tc;
        const out = {};
        for (const k of Object.keys(tc)) {
          if (!UNSAFE_KEYS.has(k)) out[k] = tc[k];
        }
        out.index =
          typeof tc.index === "number" && Number.isInteger(tc.index) && tc.index >= 0
            ? tc.index
            : idx;
        return out;
      });
      emit(choiceIdx, { tool_calls: indexed });
    }
    const finishReason =
      typeof choice.finish_reason === "string" || choice.finish_reason === null
        ? choice.finish_reason
        : "stop";
    emit(choiceIdx, {}, finishReason);
  }
  chunks.push("data: [DONE]\n\n");
  return chunks.join("");
}

// --- 3. OmniRoute PR #25451 (2224f66d2f): split <think> tags across stream deltas ---

const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";

function longestTagPrefixTail(buffer, tag) {
  const maxCheck = Math.min(buffer.length, tag.length - 1);
  for (let n = maxCheck; n > 0; n -= 1) {
    if (tag.startsWith(buffer.slice(-n))) return n;
  }
  return 0;
}

/**
 * Creates a stateful incremental splitter for `<think>...</think>` tags split across
 * stream deltas. Holds only the shortest suffix that can still complete a tag; handles
 * QwQ-style unopened closing `</think>` tags cleanly.
 */
export function createThinkTagStreamSplitter() {
  let insideThink = false;
  let buffer = "";

  function drain(finishing) {
    let text = "";
    let reasoning = "";

    while (buffer.length > 0) {
      if (!insideThink) {
        const closeIdx = buffer.indexOf(CLOSE_THINK);
        const openIdx = buffer.indexOf(OPEN_THINK);
        // QwQ-style prompt-injected <think>: only closing tag arrives in stream.
        if (closeIdx >= 0 && (openIdx < 0 || closeIdx < openIdx)) {
          reasoning += buffer.slice(0, closeIdx);
          buffer = buffer.slice(closeIdx + CLOSE_THINK.length);
          insideThink = false;
          continue;
        }
        if (openIdx >= 0) {
          text += buffer.slice(0, openIdx);
          buffer = buffer.slice(openIdx + OPEN_THINK.length);
          insideThink = true;
          continue;
        }
        const keep = finishing ? 0 : Math.max(
          longestTagPrefixTail(buffer, OPEN_THINK),
          longestTagPrefixTail(buffer, CLOSE_THINK)
        );
        text += buffer.slice(0, buffer.length - keep);
        buffer = buffer.slice(buffer.length - keep);
        break;
      }

      const closeIdx = buffer.indexOf(CLOSE_THINK);
      if (closeIdx >= 0) {
        reasoning += buffer.slice(0, closeIdx);
        buffer = buffer.slice(closeIdx + CLOSE_THINK.length);
        insideThink = false;
        continue;
      }
      const keep = finishing ? 0 : longestTagPrefixTail(buffer, CLOSE_THINK);
      reasoning += buffer.slice(0, buffer.length - keep);
      buffer = buffer.slice(buffer.length - keep);
      break;
    }

    return { text, reasoning };
  }

  return {
    push(delta, options = {}) {
      if (typeof delta !== "string" || delta.length === 0) {
        if (!options.finishing) {
          return { text: "", reasoning: "", insideThink, opened: false, held: buffer.length > 0, closed: false };
        }
      } else {
        buffer += delta;
      }
      const wasInside = insideThink;
      const finishing = options.finishing === true;
      const { text, reasoning } = drain(finishing);
      const opened = wasInside || insideThink || reasoning.length > 0;
      return {
        text,
        reasoning,
        insideThink,
        opened,
        closed: opened && !insideThink,
        held: buffer.length > 0,
      };
    },
    flush() {
      const wasInside = insideThink;
      const { text, reasoning } = drain(true);
      const opened = wasInside || reasoning.length > 0;
      return {
        text,
        reasoning,
        insideThink,
        opened,
        closed: opened && !insideThink,
        held: false,
      };
    },
  };
}

// --- 4. OmniRoute PR #25411 (50c55538c6): gate textual tool calls by declaration & tool_choice ---

function readDeclaredToolSet(request) {
  if (!isRecord(request)) return new Set();
  const list = [];
  if (Array.isArray(request.tools)) list.push(...request.tools);
  if (Array.isArray(request.functions)) list.push(...request.functions);
  const declared = new Set();
  for (const tool of list) {
    if (!isRecord(tool)) continue;
    const fnName = isRecord(tool.function) && typeof tool.function.name === "string"
      ? tool.function.name.trim()
      : "";
    const directName = typeof tool.name === "string" ? tool.name.trim() : "";
    const ns = typeof tool.namespace === "string" ? tool.namespace.trim() : "";
    const chosen = fnName || directName;
    if (!chosen) continue;
    declared.add(chosen);
    declared.add(chosen.toLowerCase());
    if (ns) {
      const qualified = `${ns}.${chosen}`;
      declared.add(qualified);
      declared.add(qualified.toLowerCase());
    }
  }
  return declared;
}

function readToolChoicePolicy(request) {
  if (!isRecord(request)) return { mode: "none", allowed: new Set() };
  const rawChoice = hasOwn(request, "tool_choice")
    ? request.tool_choice
    : hasOwn(request, "function_call")
      ? request.function_call
      : undefined;
  if (rawChoice === undefined || rawChoice === null || rawChoice === "auto" || rawChoice === "required") {
    return { mode: "any_declared", allowed: null };
  }
  if (rawChoice === "none") return { mode: "none", allowed: new Set() };
  if (isRecord(rawChoice)) {
    if (rawChoice.type === "none") return { mode: "none", allowed: new Set() };
    if (rawChoice.type === "auto" || rawChoice.type === "any") {
      return { mode: "any_declared", allowed: null };
    }
    const name =
      (isRecord(rawChoice.function) && typeof rawChoice.function.name === "string"
        ? rawChoice.function.name.trim()
        : "") || (typeof rawChoice.name === "string" ? rawChoice.name.trim() : "");
    if (!name) return { mode: "none", allowed: new Set() };
    return { mode: "only", allowed: new Set([name, name.toLowerCase()]) };
  }
  return { mode: "none", allowed: new Set() };
}

/**
 * Fails closed: returns true only when `toolName` is explicitly declared in `request.tools`
 * (or deprecated `request.functions`) AND permitted by `tool_choice` / `function_call`.
 */
export function isTextualToolCallPermitted(toolName, request) {
  if (typeof toolName !== "string") return false;
  const trimmed = toolName.trim();
  if (!trimmed) return false;
  const declared = readDeclaredToolSet(request);
  if (declared.size === 0) return false;
  const lower = trimmed.toLowerCase();
  const matchesDeclared =
    declared.has(trimmed) || declared.has(lower);
  if (!matchesDeclared) return false;

  const policy = readToolChoicePolicy(request);
  if (policy.mode === "none") return false;
  if (policy.mode === "any_declared") return true;
  if (policy.allowed.has(trimmed) || policy.allowed.has(lower)) return true;
  for (const allowedName of policy.allowed) {
    if (allowedName.endsWith(`.${lower}`)) return true;
  }
  return false;
}

/** Partitions candidate textual tool calls into `permitted` and `keptAsText`. */
export function filterPermittedToolCalls(candidates, request) {
  if (!Array.isArray(candidates)) return { permitted: [], keptAsText: [] };
  const permitted = [];
  const keptAsText = [];
  for (const cand of candidates) {
    const name = isRecord(cand)
      ? typeof cand.name === "string"
        ? cand.name
        : isRecord(cand.function) && typeof cand.function.name === "string"
          ? cand.function.name
          : ""
      : "";
    if (isTextualToolCallPermitted(name, request)) permitted.push(cand);
    else keptAsText.push(cand);
  }
  return { permitted, keptAsText };
}

// --- 5. OmniRoute PR #25443 (0b569ece93) & #25449 (1b7af41963): tool-call conversion ---

/**
 * Converts a completed Responses `custom_tool_call` item (raw text in `input`) into a
 * Chat-compatible `function_call` item with JSON `{ input }` arguments. Incomplete or
 * truncated items are returned untouched so partial text never looks complete.
 */
export function convertCustomToolCallItem(item) {
  if (!isRecord(item) || item.type !== "custom_tool_call") return item;
  if (item.status && item.status !== "completed") return item;
  const input = typeof item.input === "string" ? item.input : "";
  const out = {};
  for (const k of Object.keys(item)) {
    if (!UNSAFE_KEYS.has(k)) out[k] = item[k];
  }
  out.type = "function_call";
  out.arguments = JSON.stringify({ input });
  return out;
}

/**
 * Converts OpenAI choice tool calls for a non-streaming Claude reply. If `finish_reason`
 * indicates a token-limit/content-filter cut (`length` / `content_filter`), malformed tool
 * calls are dropped as long as at least one readable text or valid `tool_use` block survives.
 * Otherwise, throws the parser error so combo failover can retry another target.
 */
export function dropCutToolCallsForClaude(choice, parseArgs = JSON.parse) {
  if (!isRecord(choice)) return { content: [], droppedCount: 0 };
  const msg = isRecord(choice.message) ? choice.message : {};
  const content = [];
  if (typeof msg.content === "string" && msg.content.length > 0) {
    content.push({ type: "text", text: msg.content });
  }
  const finish = typeof choice.finish_reason === "string" ? choice.finish_reason : "";
  const cutByLimit = finish === "length" || finish === "content_filter";
  let cutError = null;
  let droppedCount = 0;

  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (!isRecord(tc)) continue;
      const fn = isRecord(tc.function) ? tc.function : {};
      const name = typeof fn.name === "string" ? fn.name : "";
      let input;
      try {
        input =
          typeof fn.arguments === "string" ? parseArgs(fn.arguments) : fn.arguments;
        if (!isRecord(input)) throw new SyntaxError("tool_use input must be a JSON object");
      } catch (err) {
        if (!cutByLimit) throw err;
        cutError = err;
        droppedCount += 1;
        continue;
      }
      content.push({
        type: "tool_use",
        id: typeof tc.id === "string" ? tc.id : "",
        name,
        input,
      });
    }
  }
  const hasUsableBlock = content.some(
    (b) => b.type === "tool_use" || (b.type === "text" && b.text.trim() !== "")
  );
  if (cutError && !hasUsableBlock) throw cutError;
  return { content, droppedCount };
}

// --- 6. OmniRoute PR #25447 (4777a684f9): fail Claude call on finish_reason "error" ---

/**
 * Flags a Chat upstream reply ending in `finish_reason === "error"` for Claude clients
 * without triggering connection cooldown (the provider answered with an error turn).
 */
export function evaluateChatErrorFinishForClaude(body, clientFormat) {
  if (clientFormat !== "claude" || !isRecord(body) || !Array.isArray(body.choices)) {
    return { failed: false, cooldownConnection: false };
  }
  const hit = body.choices.some((c) => isRecord(c) && c.finish_reason === "error");
  if (!hit) return { failed: false, cooldownConnection: false };
  return {
    failed: true,
    status: 502,
    type: "upstream_response_error",
    code: "upstream_response_failed",
    message: "Upstream finished with an error",
    cooldownConnection: false,
  };
}

// --- 7. OmniRoute PR #25227 (9ff8f2007d): fail-closed budget rule store error policy ---

/**
 * Resolves `BUDGET_RULES_ERROR_POLICY`. Unset or `"fail_open"` keeps legacy behavior;
 * `"fail_closed"` or any unrecognized explicit value fails closed so typos never allow spend.
 */
export function evaluateBudgetRulesErrorPolicy(env = process.env) {
  const raw =
    env && typeof env.BUDGET_RULES_ERROR_POLICY === "string"
      ? env.BUDGET_RULES_ERROR_POLICY.trim().toLowerCase()
      : "";
  return raw === "" || raw === "fail_open" ? "fail_open" : "fail_closed";
}

/**
 * Produces the verdict when reading the budget rule store fails. When `mode === "enforce"`
 * and policy is `"fail_closed"`, returns a local-policy 503 verdict (`localPolicy: true`).
 */
export function buildBudgetUnavailableVerdict(mode = "enforce", env = process.env) {
  const normalizedMode = mode === "shadow" || mode === "off" ? mode : "enforce";
  const policy = evaluateBudgetRulesErrorPolicy(env);
  if (normalizedMode === "enforce" && policy === "fail_closed") {
    return {
      allowed: false,
      status: 503,
      code: "budget_unavailable",
      reason: "budget_unavailable",
      message: "Budget Rules are temporarily unavailable. Try again later.",
      policy,
      localPolicy: true,
    };
  }
  return {
    allowed: true,
    status: 200,
    code: null,
    reason: null,
    message: null,
    policy,
    localPolicy: false,
  };
}

const ALL_ACCOUNTS_RATE_LIMITED_RE = /all\s+accounts?\s+(?:are\s+)?rate[\s-]?limited|no\s+available\s+accounts?/i;

/** Ensures local-policy 503 rejections (e.g. `budget_unavailable`) are never misclassified as rate limits. */
export function isAllAccountsRateLimitedSafe(status, contentType, errorText, options = {}) {
  if (status !== 503 || options.localPolicy === true) return false;
  if (typeof contentType !== "string" || !contentType.toLowerCase().includes("application/json")) {
    return false;
  }
  if (typeof errorText !== "string") return false;
  return ALL_ACCOUNTS_RATE_LIMITED_RE.test(errorText);
}

// --- 8. OmniRoute PR #25212, #25208, #25493: URL & proxy env normalization ---

/**
 * Normalizes an OpenAI-compatible base URL: any trailing `/v\d+` path segment (`/v1`, `/v2`,
 * `/v3`, `/v4`, ...) receives only `/chat/completions` instead of a duplicate `/v1`.
 * Rejects non-http(s) schemes.
 */
export function normalizeVersionedOpenAiChatUrl(baseUrl) {
  if (typeof baseUrl !== "string") return "";
  const trimmed = baseUrl.trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  let p = parsed.pathname;
  while (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "/") p = "";
  if (p.endsWith("/chat/completions") || p.endsWith("/completions")) {
    return `${parsed.origin}${p}${parsed.search}`;
  }
  if (/\/v\d+$/.test(p)) {
    return `${parsed.origin}${p}/chat/completions${parsed.search}`;
  }
  return `${parsed.origin}${p}/v1/chat/completions${parsed.search}`;
}

/**
 * Normalizes bare `host:port` proxy env variables with an explicit `http://` scheme so
 * TLS and fallback transports read them identically. Refuses whitespace/control chars.
 */
export function withProxyEnvScheme(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return "";
  return /^(?:https?|socks5):|:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

const JOB_PATH_VERSION_RE = /^(?:\/api)?\/v\d+(?=\/)/;

/**
 * Resolves a custom video job preset base URL without stripping hostnames named like a
 * version (e.g. `https://v1` keeps its host; `https://api.example.com/v1` strips `/v1`).
 */
export function resolveVideoJobBaseUrl(baseUrl, submitPath, fallback = "") {
  const cleanFallback = typeof fallback === "string" ? fallback.trim().replace(/\/+$/, "") : "";
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return cleanFallback;
  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    return cleanFallback;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return cleanFallback;
  let p = parsed.pathname;
  while (p.endsWith("/")) p = p.slice(0, -1);
  const versionMatch = typeof submitPath === "string" ? JOB_PATH_VERSION_RE.exec(submitPath) : null;
  const version = versionMatch ? versionMatch[0] : "";
  if (version && p.endsWith(version)) {
    p = p.slice(0, -version.length);
  }
  return `${parsed.origin}${p}`;
}

// --- 9. OmniRoute PR #25246 (884577e59b): safe live WS cookie & frame parsing ---

/** Reads a cookie value without dynamic RegExp compilation or uncaught URIError throws. */
export function parseSafeCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== "string" || typeof name !== "string") return null;
  const target = name.trim();
  if (!target || target.length > MAX_COOKIE_NAME_LEN) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== target) continue;
    const rawVal = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return null;
    }
  }
  return null;
}

/** Parses an inbound live WebSocket frame, capping bytes and requiring a plain JSON object. */
export function parseLiveWsFrame(raw) {
  let text = "";
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > MAX_LIVE_WS_FRAME_BYTES) {
      return { ok: false, code: "FRAME_TOO_LARGE", message: "Frame exceeds maximum size" };
    }
    text = raw;
  } else if (raw instanceof Uint8Array) {
    if (raw.byteLength > MAX_LIVE_WS_FRAME_BYTES) {
      return { ok: false, code: "FRAME_TOO_LARGE", message: "Frame exceeds maximum size" };
    }
    text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8");
  } else {
    return { ok: false, code: "PARSE_ERROR", message: "Expected a JSON object" };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, code: "PARSE_ERROR", message: "Invalid JSON" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, code: "PARSE_ERROR", message: "Expected a JSON object" };
  }
  return { ok: true, value: parsed };
}

// --- 10. OmniRoute PR #25324 (f8b109b643): SQLite busy-error detection ---

/** Detects SQLite busy/locked error shapes (`SQLITE_BUSY`, `SQLITE_BUSY_*`, primary errcode 5). */
export function isSqliteBusyError(error) {
  if (!isRecord(error) && !(error instanceof Error)) return false;
  const errcode = error.errcode;
  if (typeof errcode === "number" && Number.isFinite(errcode)) {
    return (errcode & 0xff) === 5;
  }
  const code = error.code;
  return typeof code === "string" && (code === "SQLITE_BUSY" || code.startsWith("SQLITE_BUSY_"));
}
