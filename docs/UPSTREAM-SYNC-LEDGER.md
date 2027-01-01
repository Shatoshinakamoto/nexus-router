# Upstream Sync Ledger (`nexus-router`)

Clean-room MIT-compatible feature synchronization ledger for `projects/nexus-router`.
All helpers below are implemented clean-room with zero copied `AGPL-3.0`, `GPL`, or non-commercial code.

## Sync Sources

| Upstream Repository | License | Sync Range | Status |
| --- | --- | --- | --- |
| `cheaper-inference/OmniRoute` | MIT | `v3.8.56 -> v3.8.58` | Synced (headless helpers in `open-sse/nexus/`) |
| `decolua/9router` | MIT | `v0.6.3 -> v0.6.13` | Synced (headless helpers in `open-sse/nexus/`) |

## Mapped Clean-Room Fixes & Helpers

### `open-sse/nexus/nexusUpstreamCompat.js` (prior baseline)
- `OmniRoute b4944bf5`: `clampPageValue`, `parseBoundedPagination` (safe SQLite integer bounds).
- `OmniRoute 97eced89`: `normalizeOllamaThinkingMessage`, `normalizeOllamaThinkingMessages` (`thinking` -> `reasoning_content` without mutation).
- `9router 00cc8025`: `isOpenAiChatCompletionBody` (OpenAI JSON detection on Ollama-compatible endpoints).

### `open-sse/nexus/nexusUpstreamSyncV3858.js` (`v3.8.56 -> v3.8.58` & `v0.6.3 -> v0.6.13`)
- `OmniRoute #25211`: `normalizeBufferedSseToolArguments(delta)` — preserves object `arguments` on buffered SSE tool deltas without double-stringifying or dropping sibling keys; safely unwraps double-encoded JSON object strings while leaving partial streaming fragments untouched.
- `OmniRoute #25206`, `#25214`: `preserveVerifiedUsdCostAndReasoning(envelope)` — preserves verified USD cost metadata in Responses envelopes (refusing negative/non-finite or explicitly unverified amounts) and maps Ollama chat history `thinking` -> `reasoning_content` across `messages`, `input`, `message`, and `choices[].message`.
- `9router #00cc8025ab0e`, `#58658ba12e47`: `detectOllamaReplyFramingAndFetchEnvelope(rawBody, contentType)` — preserves OpenAI JSON vs SSE framing and parses Ollama fetch/NDJSON/SSE envelopes MIME-independently (`16 MiB` scan cap, `10,000` SSE event cap).
- `OmniRoute #25239`, `#25237`: `selectComboStepAccount(step, accounts)` — prefers already-free/idle slots before waiting on rate-limited/cooldown slots and binds strictly to accounts owned by `step.provider`.
- `OmniRoute #25209`: `truncatePromptPreserveSurrogatesAndSystem(messages, maxChars)` — preserves distinct system/developer prompt blocks (exact-deduping identical repeats) and never splits UTF-16 surrogate pairs / emoji.
- `OmniRoute #25245`: `redactFineGrainedSecrets(text)` — redacts `github_pat_*` fine-grained tokens, classic `gh[pousr]_*` tokens, and secret-prefixed/suffixed env vars in assignments and JSON objects without leaking values.
- `OmniRoute #25207` (`CWE-400`): `clampPagination(limit, offset, options)` — hard bounds `maxLimit = 500`, `maxOffset = 100_000`, `defaultLimit = 50`.

## NXR-38..42 Accompanying Module
- `open-sse/nexus/nexusWaitDagPhysicsGui.js`: `nexus.wait_state.v1` parallel non-interrupting `WaitDAG` planner, `nexus.physics_telemetry.v1` Black-Hole v7.1 physics evaluator, and `buildHybridDashboardViewModel` (`omniroute` | `9router` | `universal-hybrid`, 0-wallet free-by-default `DualLedger`).

## Verification
- `npm run test:nexus`
- Test suite: `tests/unit/nexus-upstream-v3858-gui-waitdag.test.mjs` (validates positive, negative, and `docs/standards/fixtures/cross-language-contracts-v1.json` invariants).
