import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  canBeEffortRefusal,
  createBoundedDecodeQueue,
  extractGeminiReply,
  extractGeminiUrlCitations,
  filterConnectionsByKeyScope,
  filterEmptyGeminiInlineData,
  formatKeyScopeRefusalMessage,
  geminiReplyHasOutput,
  inferGeminiFileMimeFromUrl,
  isAnthropicModelScopedRefusal,
  isCredentialHeaderName,
  isRetiredMediaOnlyTarget,
  lacksCitationPositions,
  maskSensitiveHeaders,
  matchesExactHost,
  normalizeContinuationDeltaInput,
  normalizeGemini4ThinkingLevel,
  normalizeGeminiFinishReason,
  normalizeUrlCitationPositions,
  openAiRefusalToGeminiParts,
  preserveErrorFinishForBufferedTools,
  providerKeyIfOwnAddress,
  resolveScopedBareModelProvider,
  stripReasoningEffortForRetry,
  unwrapRefreshedOAuthResult,
  usesCustomProviderAddress,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

describe("Wave N8: OmniRoute f9a33df4af81..7dcea8e60569 clean-room sync (src/lib/nexus)", () => {
  it("preserveErrorFinishForBufferedTools retains error and incomplete finish reasons (#25519)", () => {
    assert.equal(preserveErrorFinishForBufferedTools("error", true, true), "error");
    assert.equal(preserveErrorFinishForBufferedTools("length", true, true), "length");
    assert.equal(preserveErrorFinishForBufferedTools("continuation", true, true), "continuation");
    assert.equal(preserveErrorFinishForBufferedTools("stop", true, true), "tool_calls");
    assert.equal(preserveErrorFinishForBufferedTools("error", false, true), "tool_calls");
    assert.equal(preserveErrorFinishForBufferedTools("stop", true, false), "stop");
  });

  it("extractGeminiUrlCitations & normalizeUrlCitationPositions enforce safe URLs and required indices (#25423)", () => {
    const answer = "Hello world — café citation here.";
    const citations = extractGeminiUrlCitations(
      {
        groundingChunks: [
          { web: { uri: "https://example.org/doc", title: "Example Doc" } },
          { web: { uri: "https://example.net/no-support" } },
          { web: { uri: "javascript:alert(1)", title: "Blocked" } },
        ],
        groundingSupports: [
          {
            groundingChunkIndices: [0],
            segment: { text: "café citation", startIndex: 25 },
          },
        ],
      },
      answer
    );
    assert.equal(citations.length, 2);
    assert.equal(citations[0].url_citation.url, "https://example.org/doc");
    assert.equal(citations[0].url_citation.start_index, answer.indexOf("café citation"));
    assert.equal(
      citations[0].url_citation.end_index,
      answer.indexOf("café citation") + "café citation".length
    );
    assert.equal(lacksCitationPositions(citations), true);

    const normalized = normalizeUrlCitationPositions([
      ...citations,
      { type: "url_citation", url_citation: { url: "data:text/html,hi" } },
    ]);
    assert.equal(normalized.length, 2);
    assert.equal(normalized[1].url_citation.start_index, 0);
    assert.equal(normalized[1].url_citation.end_index, 0);
    assert.equal(lacksCitationPositions(normalized), false);
  });

  it("openAiRefusalToGeminiParts, Gemini 4 thinking/finish, inlineData & file MIME (#25479-#25482)", () => {
    assert.deepEqual(openAiRefusalToGeminiParts({ refusal: "Cannot comply." }), [
      { text: "Cannot comply." },
    ]);
    assert.deepEqual(openAiRefusalToGeminiParts({ refusal: "" }), []);

    assert.equal(normalizeGemini4ThinkingLevel("google/gemini-4-pro", "minimal"), "low");
    assert.equal(normalizeGemini4ThinkingLevel("gemini-3.8-flash-tiered", "minimal"), "low");
    assert.equal(normalizeGemini4ThinkingLevel("gemini-2.5-flash", "minimal"), "minimal");
    assert.equal(normalizeGeminiFinishReason("CONTINUATION", "openai"), "length");
    assert.equal(normalizeGeminiFinishReason("CONTINUATION", "claude"), "max_tokens");
    assert.equal(normalizeGeminiFinishReason("SAFETY", "openai"), "content_filter");
    assert.equal(normalizeGeminiFinishReason("SAFETY", "claude"), "refusal");

    const filtered = filterEmptyGeminiInlineData([
      { text: "ok" },
      { inlineData: { mimeType: "image/png", data: "" } },
      { inline_data: { mime_type: "image/png", data: "" } },
      { inlineData: { mimeType: "image/png", data: "AAAA" } },
    ]);
    assert.equal(filtered.length, 2);

    assert.equal(
      inferGeminiFileMimeFromUrl("https://cdn.example.com/notes.md?v=1", { isFilePart: true }),
      "text/plain"
    );
    assert.equal(inferGeminiFileMimeFromUrl("https://cdn.example.com/notes.md"), "");
    assert.equal(
      inferGeminiFileMimeFromUrl("https://cdn.example.com/blob", {
        isFilePart: true,
        fallback: "application/pdf",
      }),
      "application/pdf"
    );
    assert.equal(
      inferGeminiFileMimeFromUrl("file:///etc/passwd.txt", { isFilePart: true }),
      ""
    );
  });

  it("extractGeminiReply and geminiReplyHasOutput handle bare & Antigravity envelopes (#25536)", () => {
    const wrapped = { response: { candidates: [{ finishReason: "CONTINUATION", content: {} }] } };
    const reply = extractGeminiReply(wrapped);
    assert.ok(reply);
    assert.equal(geminiReplyHasOutput(reply), true);
    assert.equal(geminiReplyHasOutput({ promptFeedback: { blockReason: "SAFETY" } }), true);
    assert.equal(geminiReplyHasOutput({ candidates: [{ content: { parts: [{ text: "  " }] } }] }), false);
    assert.equal(extractGeminiReply({ unrelated: true }), null);
  });

  it("maskSensitiveHeaders redacts credential headers completely while keeping session fingerprints (#25522)", () => {
    assert.equal(isCredentialHeaderName("clientSecret"), true);
    assert.equal(isCredentialHeaderName("x-session-token"), true);
    assert.equal(isCredentialHeaderName("max_tokens"), false);
    assert.equal(isCredentialHeaderName("keyword"), false);

    const masked = maskSensitiveHeaders({
      authorization: "Bearer placeholder-alpha-beta-gamma",
      "x-omniroute-self-hop": "internal-hop-value-1234567890",
      "x-opencode-relay-proxy": "http://proxy.internal:8080",
      clientSecret: "placeholder-secret-value-12345",
      "x-session-id": "sess-1234567890-abcdef",
      "x-ratelimit-remaining": "42",
      "content-type": "application/json",
    });
    assert.equal(masked.authorization, "[REDACTED]");
    assert.equal(masked["x-omniroute-self-hop"], "[REDACTED]");
    assert.equal(masked["x-opencode-relay-proxy"], "[REDACTED]");
    assert.equal(masked.clientSecret, "[REDACTED]");
    assert.equal(masked["x-session-id"], "sess-12345...bcdef");
    assert.equal(masked["x-ratelimit-remaining"], "42");
    assert.equal(masked["content-type"], "application/json");
  });

  it("isAnthropicModelScopedRefusal keeps credential alive on single-model 403 (#25504)", () => {
    const body = JSON.stringify({
      error: { type: "permission_error", message: "model: claude-restricted-x is unavailable" },
    });
    assert.equal(isAnthropicModelScopedRefusal("anthropic", 403, [body]), true);
    assert.equal(
      isAnthropicModelScopedRefusal("claude", 403, [
        { error: { type: "permission_error", message: "Access to this model requires an access grant" } },
      ]),
      true
    );
    assert.equal(isAnthropicModelScopedRefusal("openai", 403, [body]), false);
    assert.equal(isAnthropicModelScopedRefusal("anthropic", 401, [body]), false);
    assert.equal(
      isAnthropicModelScopedRefusal("anthropic", 403, [
        { error: { type: "permission_error", message: "Invalid organization account" } },
      ]),
      false
    );
  });

  it("key-scoped bare model provider inference fails closed and hides out-of-scope details (#25202)", () => {
    const conns = [
      { id: "c1", provider: "fireworks", isActive: true },
      { id: "c2", provider: "openai", isActive: true },
      { id: "c3", provider: "deepseek", isActive: false },
    ];
    assert.equal(filterConnectionsByKeyScope(conns, []).length, 0);
    const scoped = resolveScopedBareModelProvider(["openai", "fireworks"], conns, ["c1"]);
    assert.equal(scoped.selectedProvider, "fireworks");
    assert.deepEqual(scoped.outsideScopeCandidates, ["openai"]);

    const msg = formatKeyScopeRefusalMessage();
    assert.equal(msg.includes("openai"), false);
    assert.equal(msg.includes("2 connection"), false);
  });

  it("createBoundedDecodeQueue caps concurrency, rejects overflow, aborts, and times out (#25119)", async () => {
    const q = createBoundedDecodeQueue({ maxConcurrent: 1, maxWaiters: 1, timeoutMs: 200 });
    const t1 = await q.acquire();
    assert.equal(t1.acquired, true);

    const p2 = q.acquire();
    const overflow = await q.acquire();
    assert.equal(overflow.acquired, false);
    assert.equal(overflow.reason, "queue_full");

    t1.release();
    t1.release(); // idempotent double release
    const t2 = await p2;
    assert.equal(t2.acquired, true);
    assert.equal(q.stats().active, 1);

    const ac = new AbortController();
    const abortedP = q.acquire({ signal: ac.signal });
    ac.abort();
    const aborted = await abortedP;
    assert.equal(aborted.acquired, false);
    assert.equal(aborted.reason, "aborted");

    const timedOut = await q.acquire({ timeoutMs: 25 });
    assert.equal(timedOut.acquired, false);
    assert.equal(timedOut.reason, "timeout");
    t2.release();
    assert.equal(q.stats().active, 0);
  });

  it("usesCustomProviderAddress prevents sending keys to wrong balance endpoints (#25527)", () => {
    const sites = ["https://api.example.com/v1"];
    assert.equal(usesCustomProviderAddress("https://console.example.com/usage", sites), false);
    assert.equal(usesCustomProviderAddress("https://gateway.other.co.uk/v1", sites), true);
    assert.equal(usesCustomProviderAddress("not-a-url", sites), true);
    assert.equal(providerKeyIfOwnAddress("val-1", "https://gateway.other.org", sites), undefined);
    assert.equal(providerKeyIfOwnAddress("val-1", "https://api.example.com", sites), "val-1");
    assert.equal(usesCustomProviderAddress("https://gateway.other.org", sites, { fixedAddress: true }), false);
  });

  it("canBeEffortRefusal, stripReasoningEffortForRetry, retired media, continuation, OAuth, exact host", () => {
    assert.equal(
      canBeEffortRefusal(400, JSON.stringify({ error: { message: "Unsupported reasoning.effort" } })),
      true
    );
    assert.equal(canBeEffortRefusal(400, "Invalid request"), true);
    assert.equal(
      canBeEffortRefusal(400, JSON.stringify({ error: { message: "Blocked by safety policy about reasoning" } })),
      false
    );
    assert.equal(
      canBeEffortRefusal(400, JSON.stringify({ error: { message: "context_length_exceeded", param: "messages" } })),
      false
    );
    assert.equal(
      canBeEffortRefusal(400, JSON.stringify({ error: { message: "bad input https://docs.example.com/reasoning", param: "temperature" } })),
      false
    );

    assert.deepEqual(
      stripReasoningEffortForRetry({ model: "m", reasoning: { effort: "high", summary: "auto" } }, "responses"),
      { model: "m", reasoning: { summary: "auto" } }
    );
    assert.deepEqual(
      stripReasoningEffortForRetry(
        { model: "c", output_config: { effort: "max" }, thinking: { type: "adaptive" } },
        "claude",
        { addsThinking: true }
      ),
      { model: "c" }
    );

    assert.equal(isRetiredMediaOnlyTarget("vendor/veo-closed-1", ["veo-closed-1"]), true);
    assert.equal(isRetiredMediaOnlyTarget("vendor/chat-1", ["veo-closed-1"]), false);
    assert.deepEqual(normalizeContinuationDeltaInput(""), []);
    assert.equal(normalizeContinuationDeltaInput("next"), "next");
    assert.equal(unwrapRefreshedOAuthResult({ error: "invalid_grant" }), null);
    assert.deepEqual(unwrapRefreshedOAuthResult({ accessToken: "at-1" }), { accessToken: "at-1" });

    assert.equal(matchesExactHost("https://api.fireworks.ai/v1/chat", ["api.fireworks.ai"]), true);
    assert.equal(matchesExactHost("https://api.fireworks.ai.evil.example/v1", ["api.fireworks.ai"]), false);
  });

  it("keeps NXR-26 core budget strictly below 255,000 B (CRLF/LF-safe)", () => {
    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(routerRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    assert.ok(totalBytes > 0, `expected non-empty core, got ${totalBytes} B`);
    assert.ok(totalBytes < 255_000, `expected < 255,000 B, got ${totalBytes} B`);
    assert.ok(fs.existsSync(path.join(routerRoot, "src/lib/nexus/upstreamSyncN8.mjs")));
    const ledger = fs.readFileSync(path.join(routerRoot, "docs/UPSTREAM-SYNC-LEDGER.md"), "utf8");
    assert.ok(ledger.includes("7dcea8e60569260e766ba9f4a1c7247e7a49e325"));
    assert.ok(ledger.includes("ae10bda68c6d09d4c2229e95bf378927754e5e7d"));
  });
});
