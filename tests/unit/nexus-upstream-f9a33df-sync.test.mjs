import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  FORWARDABLE_CLAUDE_BETAS_ADDED,
  MASKED_BILLING_CONTENT_REASON,
  MASKED_BILLING_NOTICE_MAX,
  MAX_LIVE_WS_FRAME_BYTES,
  SAFEGUARDS_PAIRED_BETAS,
  buildBudgetUnavailableVerdict,
  classifyMaskedBillingNotice,
  convertCustomToolCallItem,
  createThinkTagStreamSplitter,
  dropCutToolCallsForClaude,
  evaluateBudgetRulesErrorPolicy,
  evaluateChatErrorFinishForClaude,
  extractRefusalText,
  filterPermittedToolCalls,
  isAllAccountsRateLimitedSafe,
  isSqliteBusyError,
  isTextualToolCallPermitted,
  normalizeVersionedOpenAiChatUrl,
  parseLiveWsFrame,
  parseSafeCookieValue,
  resolveVideoJobBaseUrl,
  synthesizeOpenAiSseWithRefusal,
  withProxyEnvScheme,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

describe("Wave N6: OmniRoute cca4562deb8b..f9a33df4af81 clean-room sync (src/lib/nexus)", () => {
  it("classifyMaskedBillingNotice distinguishes direct exhaustion, conditional advice, and prose (#25216)", () => {
    const direct = classifyMaskedBillingNotice({
      choices: [
        {
          message: {
            role: "assistant",
            content: "The account acct-secret-99 behind this key doesn't have enough credits to run.",
          },
        },
      ],
      usage: { completion_tokens: 0 },
    });
    assert.equal(direct.valid, false);
    assert.equal(direct.direct, true);
    assert.equal(direct.quotaExhausted, true);
    assert.equal(direct.reason, MASKED_BILLING_CONTENT_REASON);
    assert.equal(direct.upstreamFailure.status, 402);
    assert.equal(direct.upstreamFailure.code, "credits_exhausted");
    // Fixed diagnostic only: assistant text must never leak into reason or error message (CWE-532).
    assert.equal(direct.reason.includes("acct-secret-99"), false);
    assert.equal(direct.upstreamFailure.message.includes("acct-secret-99"), false);

    const conditional = classifyMaskedBillingNotice({
      text: "If you don't have enough credits, add a card in settings.",
      completionTokens: 0,
    });
    assert.equal(conditional.valid, false);
    assert.equal(conditional.maskedBilling, true);
    assert.equal(conditional.direct, false);
    assert.equal(conditional.quotaExhausted, false);
    assert.equal(conditional.upstreamFailure, null);

    // Positive completion usage must pass (anti-false-positive).
    const prose = classifyMaskedBillingNotice({
      text: "You don't have enough credits in this example scenario.",
      completionTokens: 24,
    });
    assert.equal(prose.valid, true);
    assert.equal(prose.maskedBilling, false);

    // Long text (>= 512 chars) must pass.
    const longText = classifyMaskedBillingNotice({
      text: `You don't have enough credits. ${"x".repeat(MASKED_BILLING_NOTICE_MAX)}`,
      completionTokens: 0,
    });
    assert.equal(longText.valid, true);

    // Action-only phrasing without explicit exhaustion statement must pass.
    const actionOnly = classifyMaskedBillingNotice({
      text: "Please top up or purchase credits for bonus features.",
      completionTokens: 0,
    });
    assert.equal(actionOnly.valid, true);
  });

  it("extractRefusalText and synthesizeOpenAiSseWithRefusal replay delta.refusal (#25151)", () => {
    assert.equal(extractRefusalText({ refusal: "I cannot assist with that." }), "I cannot assist with that.");
    assert.equal(extractRefusalText({ refusal: 42 }), "");
    assert.equal(extractRefusalText(null), "");

    const sse = synthesizeOpenAiSseWithRefusal({
      id: "chatcmpl-ref-1",
      model: "test-model",
      created: 1700000000,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "",
            refusal: "Policy refusal text.",
            tool_calls: [{ id: "call_1", type: "function", function: { name: "noop", arguments: "{}" } }],
          },
          finish_reason: "stop",
        },
      ],
    });
    assert.ok(sse.includes('"refusal":"Policy refusal text."'));
    assert.ok(sse.includes('"index":0'));
    assert.ok(sse.includes("data: [DONE]"));
    assert.throws(() => synthesizeOpenAiSseWithRefusal({}), TypeError);
  });

  it("createThinkTagStreamSplitter holds partial <think> / </think> tails and handles QwQ-style close (#25451)", () => {
    const splitter = createThinkTagStreamSplitter();
    const p1 = splitter.push("Hi <thi");
    assert.equal(p1.text, "Hi ");
    assert.equal(p1.reasoning, "");
    assert.equal(p1.held, true);

    const p2 = splitter.push("nk>step one</th");
    assert.equal(p2.text, "");
    assert.equal(p2.reasoning, "step one");
    assert.equal(p2.insideThink, true);
    assert.equal(p2.held, true);

    const p3 = splitter.push("ink>Done!");
    assert.equal(p3.reasoning, "");
    assert.equal(p3.text, "Done!");
    assert.equal(p3.closed, true);
    assert.equal(p3.insideThink, false);

    // QwQ-style unopened closing tag.
    const qwq = createThinkTagStreamSplitter();
    const q1 = qwq.push("implicit thought</think>answer");
    assert.equal(q1.reasoning, "implicit thought");
    assert.equal(q1.text, "answer");
    assert.equal(q1.insideThink, false);

    // Truncated stream releases held bytes on flush().
    const trunc = createThinkTagStreamSplitter();
    const t1 = trunc.push("end <th");
    assert.equal(t1.text, "end ");
    const t2 = trunc.flush();
    assert.equal(t2.text, "<th");
    assert.equal(t2.held, false);
  });

  it("isTextualToolCallPermitted & filterPermittedToolCalls gate by declaration and tool_choice (#25411)", () => {
    const req = {
      tools: [
        { type: "function", function: { name: "search" } },
        { namespace: "fs", name: "read" },
      ],
    };
    assert.equal(isTextualToolCallPermitted("search", req), true);
    assert.equal(isTextualToolCallPermitted("SEARCH", req), true);
    assert.equal(isTextualToolCallPermitted("shell_exec", req), false);
    assert.equal(isTextualToolCallPermitted("search", { tools: [] }), false);
    assert.equal(isTextualToolCallPermitted("search", { ...req, tool_choice: "none" }), false);

    const restricted = {
      ...req,
      tool_choice: { type: "function", function: { name: "fs.read" } },
    };
    assert.equal(isTextualToolCallPermitted("read", restricted), true);
    assert.equal(isTextualToolCallPermitted("search", restricted), false);

    // Deprecated functions/function_call support.
    const legacy = {
      functions: [{ name: "calc" }],
      function_call: { name: "calc" },
    };
    assert.equal(isTextualToolCallPermitted("calc", legacy), true);
    assert.equal(isTextualToolCallPermitted("other", legacy), false);

    const filtered = filterPermittedToolCalls([{ name: "read" }, { name: "search" }, { name: "rm" }], restricted);
    assert.equal(filtered.permitted.length, 1);
    assert.equal(filtered.permitted[0].name, "read");
    assert.deepEqual(filtered.keptAsText.map((c) => c.name), ["search", "rm"]);
  });

  it("convertCustomToolCallItem and dropCutToolCallsForClaude handle truncated calls safely (#25443, #25449)", () => {
    const done = convertCustomToolCallItem({
      type: "custom_tool_call",
      status: "completed",
      name: "apply_patch",
      input: "*** Begin Patch\n*** End Patch",
    });
    assert.equal(done.type, "function_call");
    assert.deepEqual(JSON.parse(done.arguments), { input: "*** Begin Patch\n*** End Patch" });

    // Incomplete custom call must stay untouched.
    const incomplete = { type: "custom_tool_call", status: "incomplete", input: "*** Begin" };
    assert.equal(convertCustomToolCallItem(incomplete), incomplete);

    // length cut with readable text drops only the malformed call.
    const cutOk = dropCutToolCallsForClaude({
      finish_reason: "length",
      message: {
        content: "Here is what I found.",
        tool_calls: [{ id: "tc1", function: { name: "lookup", arguments: '{"broken":' } }],
      },
    });
    assert.equal(cutOk.droppedCount, 1);
    assert.deepEqual(cutOk.content, [{ type: "text", text: "Here is what I found." }]);

    // length cut with NO readable text or valid tool_use still throws so combo retries.
    assert.throws(() =>
      dropCutToolCallsForClaude({
        finish_reason: "length",
        message: { content: "   ", tool_calls: [{ id: "tc1", function: { name: "lookup", arguments: "{" } }] },
      })
    );

    // Normal stop with malformed call always throws.
    assert.throws(() =>
      dropCutToolCallsForClaude({
        finish_reason: "stop",
        message: { content: "ok", tool_calls: [{ id: "tc1", function: { name: "lookup", arguments: "{" } }] },
      })
    );
  });

  it("evaluateChatErrorFinishForClaude fails without connection cooldown (#25447)", () => {
    const hit = evaluateChatErrorFinishForClaude({ choices: [{ finish_reason: "error" }] }, "claude");
    assert.equal(hit.failed, true);
    assert.equal(hit.status, 502);
    assert.equal(hit.code, "upstream_response_failed");
    assert.equal(hit.cooldownConnection, false);

    assert.equal(
      evaluateChatErrorFinishForClaude({ choices: [{ finish_reason: "error" }] }, "openai").failed,
      false
    );
  });

  it("budget rule store error policy fails closed on explicit or invalid values (#25227)", () => {
    assert.equal(evaluateBudgetRulesErrorPolicy({}), "fail_open");
    assert.equal(evaluateBudgetRulesErrorPolicy({ BUDGET_RULES_ERROR_POLICY: "fail_open" }), "fail_open");
    assert.equal(evaluateBudgetRulesErrorPolicy({ BUDGET_RULES_ERROR_POLICY: "fail_closed" }), "fail_closed");
    // Typo must fail closed rather than silently allowing spend.
    assert.equal(evaluateBudgetRulesErrorPolicy({ BUDGET_RULES_ERROR_POLICY: "fail_opne" }), "fail_closed");

    const blocked = buildBudgetUnavailableVerdict("enforce", { BUDGET_RULES_ERROR_POLICY: "strict" });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.code, "budget_unavailable");
    assert.equal(blocked.localPolicy, true);

    assert.equal(
      isAllAccountsRateLimitedSafe(503, "application/json", '{"error":"all accounts rate limited"}', {
        localPolicy: true,
      }),
      false
    );
    assert.equal(
      isAllAccountsRateLimitedSafe(503, "application/json", '{"error":"all accounts rate limited"}'),
      true
    );

    const shadow = buildBudgetUnavailableVerdict("shadow", { BUDGET_RULES_ERROR_POLICY: "fail_closed" });
    assert.equal(shadow.allowed, true);
  });

  it("normalizes versioned OpenAI URLs, proxy env schemes, and video base URLs (#25212, #25208, #25493)", () => {
    assert.equal(normalizeVersionedOpenAiChatUrl("https://api.example.com/v2"), "https://api.example.com/v2/chat/completions");
    assert.equal(normalizeVersionedOpenAiChatUrl("https://api.example.com/v3/"), "https://api.example.com/v3/chat/completions");
    assert.equal(normalizeVersionedOpenAiChatUrl("https://api.example.com/v4"), "https://api.example.com/v4/chat/completions");
    assert.equal(normalizeVersionedOpenAiChatUrl("https://v1"), "https://v1/v1/chat/completions");
    assert.equal(normalizeVersionedOpenAiChatUrl("https://api.example.com/v1/chat/completions"), "https://api.example.com/v1/chat/completions");
    assert.equal(normalizeVersionedOpenAiChatUrl("file:///etc/passwd"), "");

    assert.equal(withProxyEnvScheme("proxy.internal:3128"), "http://proxy.internal:3128");
    assert.equal(withProxyEnvScheme("https://proxy.internal:8443"), "https://proxy.internal:8443");
    assert.equal(withProxyEnvScheme("socks5://127.0.0.1:1080"), "socks5://127.0.0.1:1080");
    assert.equal(withProxyEnvScheme("bad\r\nheader"), "");

    // Host named `v1` must NOT be stripped; path `/v1` or `/api/v2` IS stripped.
    assert.equal(resolveVideoJobBaseUrl("https://v1", "/v1/videos", "https://fb.example"), "https://v1");
    assert.equal(resolveVideoJobBaseUrl("https://api.example.com/v1/", "/v1/videos", ""), "https://api.example.com");
    assert.equal(resolveVideoJobBaseUrl("https://api.example.com/api/v2", "/api/v2/jobs", ""), "https://api.example.com");
    assert.equal(resolveVideoJobBaseUrl("javascript:alert(1)", "/v1/videos", "https://fb.example"), "https://fb.example");
  });

  it("safely parses live WS cookies/frames, SQLite busy errors, and Claude beta allowlists (#25246, #25324, #25453, #25454)", () => {
    assert.equal(parseSafeCookieValue("a=1; tok=hello%20world; b=2", "tok"), "hello world");
    assert.equal(parseSafeCookieValue("tok=abc==", "tok"), "abc==");
    assert.equal(parseSafeCookieValue("tok=%E0%A4%A", "tok"), null);
    assert.equal(parseSafeCookieValue("a=1", "missing"), null);
    assert.equal(parseSafeCookieValue("a.b=1; axb=2", "a.b"), "1");

    assert.deepEqual(parseLiveWsFrame('{"type":"ping"}'), { ok: true, value: { type: "ping" } });
    assert.equal(parseLiveWsFrame("null").ok, false);
    assert.equal(parseLiveWsFrame("[1,2,3]").ok, false);
    assert.equal(parseLiveWsFrame('"str"').code, "PARSE_ERROR");
    assert.equal(parseLiveWsFrame("x".repeat(MAX_LIVE_WS_FRAME_BYTES + 1)).code, "FRAME_TOO_LARGE");

    assert.equal(isSqliteBusyError({ code: "SQLITE_BUSY" }), true);
    assert.equal(isSqliteBusyError({ code: "SQLITE_BUSY_SNAPSHOT" }), true);
    assert.equal(isSqliteBusyError({ errcode: 5 | (1 << 8) }), true);
    assert.equal(isSqliteBusyError({ code: "SQLITE_CONSTRAINT" }), false);

    assert.ok(FORWARDABLE_CLAUDE_BETAS_ADDED.includes("thinking-display-titles-2026-12-01"));
    assert.ok(FORWARDABLE_CLAUDE_BETAS_ADDED.includes("fine-grained-tool-streaming-2025-05-14"));
    assert.ok(SAFEGUARDS_PAIRED_BETAS.includes("auto-mode-classifier-2026-07-16"));
  });

  it("keeps NXR-26 core budget strictly below 255,000 B by placing Wave N6 under src/lib/nexus/", () => {
    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(routerRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    assert.ok(totalBytes < 255_000, `expected < 255,000 B, got ${totalBytes} B`);
    assert.ok(fs.existsSync(path.join(routerRoot, "src/lib/nexus/upstreamSyncF9a33df.mjs")));
    const ledger = fs.readFileSync(path.join(routerRoot, "docs/UPSTREAM-SYNC-LEDGER.md"), "utf8");
    assert.ok(ledger.includes("cca4562deb8b..f9a33df4af81"));
    assert.ok(ledger.includes("42a5751f63e9"));
  });
});
