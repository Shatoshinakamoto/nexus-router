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

## Read-Only Workspace Diff Audit (2027-01-01)

Full SHA-1 tree comparison of `third_party/upstream/omniroute` and `third_party/upstream/9router` against `projects/nexus-router` (excluding `.git`, `node_modules`, `.next`, `dist`, `.cache`):

### `third_party/upstream/omniroute` (pinned `5872f8b33e16`, `package.json` `3.8.56`)
- **Tree counts:** `33,628` upstream files vs. `34,765` `nexus-router` files (`28,760` byte-identical, `4,753` changed, `115` upstream-only, `1,252` `nexus-router`-only).
- **Upstream-only (`115`):** predominantly `.github/workflows/*.yml` relocated to `.github/upstream-workflows/` in `nexus-router`.
- **Changed (`4,753`):** overwhelmingly translation/doc updates under `docs/i18n/*` (~70 files per locale).
- **Core runtime content diffs (`open-sse`, `src/sse/handlers`, `src/lib`):** `0` EOL-only diffs and only **`6`** real content diffs (plus root `package.json`):
  1. `open-sse/package.json`
  2. `src/sse/handlers/chat/comboTargetKeyPolicy.ts`
  3. `src/sse/handlers/chat/resolvedModelPolicy.ts`
  4. `src/lib/db/apiKeyGroups.ts`
  5. `src/lib/db/apiKeys.ts`
  6. `src/lib/usage/callLogArtifacts.ts`
- **`nexus-router`-only (`1,252`):** `open-sse/nexus/`, `HistoryTest/runs/*`, `src/app/api/nexus*`, ported 9Router/NEXUS dashboard pages, `benchmarks/nxr08_three_way_bench.mjs`, `src/nexusDualThemeContract.js`, and `src/nexusClientWireCompat.js`.

### `third_party/upstream/9router` (pinned `42a5751f63e9`, `package.json` `0.6.13`)
- **Tree counts:** `2,181` upstream files (`1` byte-identical, `22` path-colliding diffs including `package.json`, `README.md`, `LICENSE`, `CHANGELOG.md`, `next.config.mjs`, `eslint.config.mjs`, and `2,158` `9router`-only JS-layout paths reflecting OmniRoute's TS/ESM base in `nexus-router`).
- **Already ported headless helpers:** `isOpenAiChatCompletionBody` (`00cc8025`) plus selector, OAuth PKCE S256, agent-runs, wallet, and `byApiKey` redaction baseline.
- **Unported `v0.6.13` candidate items (audited read-only, not auto-copied to preserve zero-bloat core):**
  - `open-sse/providers/registry/upstage.js` (Solar Mini 4.5 / Solar Pro 4)
  - `open-sse/handlers/ttsProviders/deepgram.js` (Flux/Aura batch TTS)
  - `open-sse/handlers/chatCore.js` (OpenCode 2.7.0 / reasoning pass-through deltas)
  - Additional CLI tool setup presets noted in `CHANGELOG.md` (Mistral Vibe, Aider, Goose, Cursor Agent CLI, Zed)
- Note: `open-sse/executors/ollama.js`, `open-sse/services/ollama.js`, and `open-sse/providers/registry/voyage.js` are absent at those paths in the pinned `third_party/upstream/9router` snapshot.
