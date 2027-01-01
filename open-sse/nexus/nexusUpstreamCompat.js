/**
 * nexusUpstreamCompat.js — Headless compatibility helpers ported from upstream
 * OmniRoute (v3.8.58, MIT) and 9Router (v0.6.13, MIT).
 *
 * Attributions:
 *   - cheaper-inference/OmniRoute commits b4944bf5 (clampPageValue) & 97eced89 (Ollama thinking -> reasoning_content)
 *   - decolua/9router commit 00cc8025 (OpenAI-compatible JSON/SSE detection for Ollama gateways)
 */

/**
 * Caps a parsed `limit` or `offset` at Number.MAX_SAFE_INTEGER so huge query
 * values never overflow 64-bit SQLite binds or integer arithmetic.
 * @param {number} value
 * @returns {number}
 */
export function clampPageValue(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(0, Math.trunc(value)), Number.MAX_SAFE_INTEGER);
}

/**
 * Parses `limit` and `offset` from URLSearchParams or a plain object, clamping
 * both to safe integer bounds.
 * @param {URLSearchParams | Record<string, unknown>} source
 * @param {{ defaultLimit?: number | null, maxLimit?: number }} [options]
 * @returns {{ limit: number | null, offset: number }}
 */
export function parseBoundedPagination(source, options = {}) {
  const defaultLimit = options.defaultLimit ?? null;
  const maxLimit = options.maxLimit ?? Number.MAX_SAFE_INTEGER;
  const getParam = (key) =>
    source && typeof source.get === "function" ? source.get(key) : source?.[key];

  const rawLimit = getParam("limit");
  const rawOffset = getParam("offset");

  const parsedLimit =
    rawLimit !== undefined && rawLimit !== null && rawLimit !== ""
      ? clampPageValue(Number.parseInt(String(rawLimit), 10))
      : undefined;
  const parsedOffset =
    rawOffset !== undefined && rawOffset !== null && rawOffset !== ""
      ? clampPageValue(Number.parseInt(String(rawOffset), 10))
      : 0;

  const limit =
    Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, maxLimit)
      : defaultLimit;
  const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

  return { limit, offset };
}

/**
 * Moves `thinking` of an assistant message into `reasoning_content` when
 * `thinking` is a non-empty string and no readable `reasoning_content` or
 * `reasoning` is already present. Always strips `thinking` without mutating
 * the input object.
 * @param {unknown} message
 * @returns {unknown}
 */
export function normalizeOllamaThinkingMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return message;
  }
  if (!Object.prototype.hasOwnProperty.call(message, "thinking")) {
    return message;
  }
  const { thinking, ...rest } = message;
  if (rest.role !== "assistant") {
    return message;
  }
  const existingReasoning =
    (typeof rest.reasoning_content === "string" && rest.reasoning_content.trim()) ||
    (typeof rest.reasoning === "string" && rest.reasoning.trim());
  if (typeof thinking !== "string" || !thinking || existingReasoning) {
    return rest;
  }
  return { ...rest, reasoning_content: thinking };
}

/**
 * Normalizes an array of Ollama chat messages.
 * @param {unknown[]} messages
 * @returns {unknown[]}
 */
export function normalizeOllamaThinkingMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map(normalizeOllamaThinkingMessage);
}

/**
 * Returns true when an Ollama-compatible endpoint already returned an OpenAI
 * Chat Completion payload (`choices[0].message`).
 * @param {unknown} body
 * @returns {boolean}
 */
export function isOpenAiChatCompletionBody(body) {
  return Boolean(
    body &&
      typeof body === "object" &&
      Array.isArray(body.choices) &&
      body.choices[0]?.message
  );
}
