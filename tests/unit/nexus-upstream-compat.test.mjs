import test from "node:test";
import assert from "node:assert/strict";
import {
  clampPageValue,
  parseBoundedPagination,
  normalizeOllamaThinkingMessage,
  normalizeOllamaThinkingMessages,
  isOpenAiChatCompletionBody,
} from "../../open-sse/nexus/index.js";

test("clampPageValue & parseBoundedPagination cap huge limit/offset (OmniRoute b4944bf5)", () => {
  assert.equal(clampPageValue(Number.parseInt("99999999999999999999", 10)), Number.MAX_SAFE_INTEGER);
  assert.equal(clampPageValue(-5), 0);
  assert.equal(clampPageValue(Number.NaN), 0);

  const params = new URLSearchParams("limit=99999999999999999999&offset=99999999999999999999");
  const paged = parseBoundedPagination(params);
  assert.equal(paged.limit, Number.MAX_SAFE_INTEGER);
  assert.equal(paged.offset, Number.MAX_SAFE_INTEGER);

  const capped = parseBoundedPagination(params, { maxLimit: 100 });
  assert.equal(capped.limit, 100);
});

test("normalizeOllamaThinkingMessage moves assistant thinking -> reasoning_content without mutating (OmniRoute 97eced89)", () => {
  const original = { role: "assistant", content: "Sunny.", thinking: "I need both tools." };
  const snapshot = structuredClone(original);
  const normalized = normalizeOllamaThinkingMessage(original);

  assert.deepEqual(original, snapshot);
  assert.deepEqual(normalized, {
    role: "assistant",
    content: "Sunny.",
    reasoning_content: "I need both tools.",
  });

  // Keeps existing reasoning_content / reasoning and drops thinking
  assert.deepEqual(
    normalizeOllamaThinkingMessage({
      role: "assistant",
      content: "Sunny.",
      thinking: "Hm.",
      reasoning_content: "Kept.",
    }),
    { role: "assistant", content: "Sunny.", reasoning_content: "Kept." }
  );

  // Drops empty thinking
  assert.deepEqual(
    normalizeOllamaThinkingMessage({ role: "assistant", content: "Sunny.", thinking: "" }),
    { role: "assistant", content: "Sunny." }
  );

  // Batch helper
  assert.equal(normalizeOllamaThinkingMessages([original]).length, 1);
});

test("isOpenAiChatCompletionBody detects OpenAI replies from Ollama-compatible endpoints (9router 00cc8025)", () => {
  assert.equal(
    isOpenAiChatCompletionBody({
      model: "qwen2.5-coder:latest",
      choices: [{ index: 0, message: { role: "assistant", content: "PONG" } }],
    }),
    true
  );
  assert.equal(
    isOpenAiChatCompletionBody({
      model: "qwen2.5-coder:latest",
      message: { role: "assistant", content: "PONG" },
      done: true,
    }),
    false
  );
});
