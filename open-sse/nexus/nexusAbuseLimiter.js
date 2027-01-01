/**
 * nexusAbuseLimiter.js — NXR-35 per-API-key sliding-window RPS & token-budget rate limiter.
 *
 * Security controls:
 *   - Bounded LRU map (MAX_KEYS = 4096) prevents CWE-400 memory exhaustion.
 *   - Keys are hashed (never stored or logged in plaintext, CWE-532).
 *   - Returns 429-compatible retryAfterSeconds and optional off-hours anomaly callback.
 */
import crypto from "node:crypto";

export const MAX_KEYS = 4096;

function hashKey(rawKey) {
  return crypto.createHash("sha256").update(String(rawKey || "anonymous")).digest("hex").slice(0, 24);
}

export class NexusAbuseLimiter {
  /**
   * @param {{
   *   maxRps?: number,
   *   maxTokensPerWindow?: number,
   *   windowMs?: number,
   *   maxKeys?: number,
   *   onAnomaly?: ((event: { keyHash: string, reason: string, count: number, tokens: number, atMs: number }) => void) | null,
   * }} [options]
   */
  constructor(options = {}) {
    this.maxRps = Number.isFinite(options.maxRps) && options.maxRps > 0 ? options.maxRps : 20;
    this.maxTokensPerWindow =
      Number.isFinite(options.maxTokensPerWindow) && options.maxTokensPerWindow > 0
        ? options.maxTokensPerWindow
        : 200_000;
    this.windowMs =
      Number.isFinite(options.windowMs) && options.windowMs > 0 ? options.windowMs : 1000;
    this.maxKeys =
      Number.isInteger(options.maxKeys) && options.maxKeys > 0
        ? Math.min(options.maxKeys, MAX_KEYS)
        : MAX_KEYS;
    this.onAnomaly = typeof options.onAnomaly === "function" ? options.onAnomaly : null;
    /** @type {Map<string, { timestamps: number[], tokenEvents: Array<{ at: number, tokens: number }> }>} */
    this.buckets = new Map();
  }

  _touchBucket(keyHash) {
    let bucket = this.buckets.get(keyHash);
    if (bucket) {
      this.buckets.delete(keyHash);
      this.buckets.set(keyHash, bucket);
      return bucket;
    }
    if (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }
    bucket = { timestamps: [], tokenEvents: [] };
    this.buckets.set(keyHash, bucket);
    return bucket;
  }

  /**
   * @param {{ key: string, tokens?: number, nowMs?: number }} params
   * @returns {{ allowed: boolean, retryAfterSeconds: number, reason: string | null, remainingRps: number, remainingTokens: number }}
   */
  checkRequest({ key, tokens = 0, nowMs = Date.now() }) {
    const keyHash = hashKey(key);
    const bucket = this._touchBucket(keyHash);
    const cutoff = nowMs - this.windowMs;

    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    bucket.tokenEvents = bucket.tokenEvents.filter((e) => e.at > cutoff);

    const currentRps = bucket.timestamps.length;
    const currentTokens = bucket.tokenEvents.reduce((sum, e) => sum + e.tokens, 0);
    const safeTokens = Number.isFinite(tokens) && tokens > 0 ? Math.trunc(tokens) : 0;

    if (currentRps + 1 > this.maxRps) {
      const oldest = bucket.timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      if (this.onAnomaly) {
        this.onAnomaly({
          keyHash,
          reason: "rps_limit_exceeded",
          count: currentRps + 1,
          tokens: currentTokens,
          atMs: nowMs,
        });
      }
      return {
        allowed: false,
        retryAfterSeconds,
        reason: "rps_limit_exceeded",
        remainingRps: 0,
        remainingTokens: Math.max(0, this.maxTokensPerWindow - currentTokens),
      };
    }

    if (currentTokens + safeTokens > this.maxTokensPerWindow) {
      const oldestTok = bucket.tokenEvents[0]?.at ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTok + this.windowMs - nowMs) / 1000));
      if (this.onAnomaly) {
        this.onAnomaly({
          keyHash,
          reason: "token_budget_exceeded",
          count: currentRps + 1,
          tokens: currentTokens + safeTokens,
          atMs: nowMs,
        });
      }
      return {
        allowed: false,
        retryAfterSeconds,
        reason: "token_budget_exceeded",
        remainingRps: Math.max(0, this.maxRps - currentRps),
        remainingTokens: 0,
      };
    }

    bucket.timestamps.push(nowMs);
    if (safeTokens > 0) {
      bucket.tokenEvents.push({ at: nowMs, tokens: safeTokens });
    }

    return {
      allowed: true,
      retryAfterSeconds: 0,
      reason: null,
      remainingRps: Math.max(0, this.maxRps - (currentRps + 1)),
      remainingTokens: Math.max(0, this.maxTokensPerWindow - (currentTokens + safeTokens)),
    };
  }
}
