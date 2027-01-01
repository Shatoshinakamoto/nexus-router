# Upstream Sync Audit: OmniRoute v3.8.58 & 9Router v0.6.13

This document records the upstream commits audited from `cheaper-inference/OmniRoute` (MIT) and `decolua/9router` (MIT) and the corresponding headless compatibility helpers ported into `open-sse/nexus/nexusUpstreamCompat.js`.

## Inspected Commits

1. **`cheaper-inference/OmniRoute` `b4944bf5`** — `fix(api): list a huge limit or offset on keys, providers and call logs`
   - Introduced `clampPageValue(value)` capping `limit` and `offset` at `Number.MAX_SAFE_INTEGER` so 64-bit SQLite binds do not fail with `datatype mismatch` on values such as `99999999999999999999`.
   - **Ported to `open-sse/nexus/nexusUpstreamCompat.js`**: `clampPageValue(value)` and `parseBoundedPagination(source, options)`.

2. **`cheaper-inference/OmniRoute` `97eced89`** — `fix(api): read the thinking of Ollama chat history as reasoning_content`
   - Introduced `translateMessageThinking(message)` moving `thinking` from assistant messages into `reasoning_content` when `thinking` is a non-empty string and no readable `reasoning_content` or `reasoning` is already present, while stripping `thinking`.
   - **Ported to `open-sse/nexus/nexusUpstreamCompat.js`**: `normalizeOllamaThinkingMessage(message)` and `normalizeOllamaThinkingMessages(messages)`.

3. **`cheaper-inference/OmniRoute` `cca4562d`** — `fix(routing): send each combo step with an account of its provider`
   - Introduced `keepPreselectedOfProvider(credentials, provider)` in `src/sse/handlers/chatCredentialSelection.ts` so a combo step only reuses preselected credentials when they belong to the target provider's search pool.
   - **Status**: Audited; applies to the Next.js/SSE credential-selection layer (`src/sse/handlers/chatCredentialSelection.ts`), while the headless `open-sse/nexus` core delegates upstream credential selection to the configured gateway.

4. **`decolua/9router` `00cc8025`** — `fix(ollama): preserve OpenAI-compatible JSON and SSE replies`
   - Detects when an Ollama-compatible endpoint already returns an OpenAI Chat Completion (`Array.isArray(body.choices) && body.choices[0]?.message`) or `text/event-stream` SSE.
   - **Ported to `open-sse/nexus/nexusUpstreamCompat.js`**: `isOpenAiChatCompletionBody(body)`.

## Verification

Unit tests in `tests/unit/nexus-upstream-compat.test.mjs` verify pagination clamping, non-mutating Ollama `thinking` -> `reasoning_content` normalization, and OpenAI-compatible body detection.
