# Upstream Sync Ledger (`nexus-router`)

Clean-room MIT-compatible feature synchronization ledger for `projects/nexus-router`.
All helpers below are implemented clean-room with zero copied `AGPL-3.0`, `GPL`, or non-commercial code.

## Sync Sources

| Upstream Repository | License | Sync Range | Status |
| --- | --- | --- | --- |
| `cheaper-inference/OmniRoute` | MIT | `v3.8.56 -> v3.8.58` | Synced (headless helpers in `open-sse/nexus/`) |
| `cheaper-inference/OmniRoute` | MIT | `cca4562deb8b..f9a33df4af81` (Wave N6) | Synced (clean-room helpers in `src/lib/nexus/upstreamSyncF9a33df.mjs`) |
| `decolua/9router` | MIT | `v0.6.3 -> v0.6.13` (`42a5751f63e9`) | Synced (unchanged in Wave N6) |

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

## Wave N6: `cheaper-inference/OmniRoute` `cca4562deb8b..f9a33df4af81` (`decolua/9router` unchanged at `42a5751f63e9`)

- **Placement & `NXR-26` Budget Rationale:** Current `open-sse/nexus` (`253,893 B`) + `packages/nexus-router-core` (`439 B`) = **`254,332 B`** (only **`668 B`** below the `< 255,000 B` `NXR-26` Wave N6 cap). Because the clean-room SSE/combo/cost/security fixes below exceed `668 B`, they are implemented in **`src/lib/nexus/upstreamSyncF9a33df.mjs`** (re-exported by `src/lib/nexus/index.mjs`, zero external dependencies, pure ESM, covered by `package.json` `files: ["src/lib/"]`) instead of `open-sse/nexus/nexusUpstreamSyncV3859.js`.
- **Commit Range Count:** `534` total commits (`37` first-parent PR merge commits, including `792d17c29a` JxnLexn train of `180` first-parent PR merges / `184` non-merge commits).

### Complete First-Parent Commit Classification (`37 / 37`)

| Commit | PR | Upstream Summary | Classification | Target / Rationale |
| --- | --- | --- | --- | --- |
| `f9a33df4af` | `#25493` | `fix(api): resolve the base URL of custom video job presets` | **Ported** | `resolveVideoJobBaseUrl` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (never strips hostname `https://v1`). |
| `b952f6d2a9` | `#20563` | `feat(plugin): publish one provider per upstream canonical when opted in` | **Skipped** | OpenCode plugin v2 opt-in publisher; out of scope for router core/sync helpers. |
| `7d3a256989` | `#25212` | `fix(executors): base URL ending in /v2, /v3 or /v4 gets only /chat/completions` | **Ported** | `normalizeVersionedOpenAiChatUrl` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `648601dbd7` | `#25514` | `docs: fix environment reference Markdown tables` | **Skipped** | Upstream Markdown table formatting only. |
| `7579bd50e2` | `#25383` | `fix(codex): Codex app-server threads are ephemeral and have no execution env by default` | **Skipped** | Specific to OmniRoute `codex-app-server` CLI executor defaults; not wired into headless `nexus-router` core. |
| `d20321207d` | `#25224` | `fix(release): render notes from finalized tag` | **Skipped** | Upstream release-notes tooling only. |
| `47ddd68616` | `#25208` | `fix(proxy): read host:port proxy variables consistently in TLS transport and fallback` | **Ported** | `withProxyEnvScheme` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `884577e59b` | `#25246` | `fix(dashboard): handle unexpected input on the live connection` | **Ported** | `parseSafeCookieValue` & `parseLiveWsFrame` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (safe cookie decoding, object-only bounded WS frames). |
| `792fd949b0` | `#25222` | `docs(self-host): remove unsafe reset command and fix backup steps` | **Skipped** | Upstream self-host documentation only. |
| `792d17c29a` | `#25497` | `chore(release): JxnLexn train of 180 PRs for v3.8.58` | **Skipped** | Train of `180` first-parent PR merges (`184` non-merge commits): `178` strict-typing `refactor(...)` / `test(...)` commits plus `6` narrow non-security `fix` commits (`f105288358`, `dbe072dbfd`, `1426e670c9`, `c1dad99088`, `2ff01a88b6`, `d9c896a118`) specific to OmniRoute TS/dashboard internals. |
| `70347ddb1f` | `#25496` | `test(memory): order late Qdrant answers with manual clock` | **Skipped** | Test-only change for Qdrant memory backend. |
| `2ba025e2ea` | `#25492` | `fix(dashboard): stop Add webhook dialog from getting stuck` | **Skipped** | Upstream React dashboard UI dialog fix. |
| `a5d117d3eb` | `#25489` | `fix(pricing): match Gemini 3.1 Pro and Vertex prices to Google's price page` | **Skipped** | Upstream static frontier pricing table update (`nexus-router` uses live/peer pricing metadata). |
| `7b7fdd451a` | `#25487` | `fix(release): skip package scopes outside code in changelog totals` | **Skipped** | Upstream changelog script fix. |
| `9183d3b1eb` | `#25486` | `fix(sse): send an alternate API protocol to its own endpoint on a saved address` | **Skipped** | Depends on OmniRoute provider registry & Xiaomi regional presets (`open-sse/executors/default/alternateUrl.ts`). |
| `0131fb78a4` | `#25485` | `docs: give the Cloudflare read timeout as 125 s` | **Skipped** | Documentation only. |
| `dac2c4d664` | `#25253` | `feat(providers): add BeatAPI Responses and Anthropic Messages alternate formats` | **Skipped** | Provider-specific BeatAPI registry entry. |
| `c55beb3f3b` | `#25216` | `fix(combo): audit follow-ups — masked billing false positives, failure telemetry and attribution gate coverage` | **Ported** | `classifyMaskedBillingNotice` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (fixed diagnostic avoiding `CWE-532` assistant text leak, `512`-char cap, `completion_tokens <= 0` gate, direct vs conditional clause guard). |
| `6163e0917f` | `#25111` | `fix(usage): preserve archived summaries in getRawDataCutoffDate` | **Skipped** | Upstream SQLite `/api/usage/history` retention helper. |
| `6be995ba18` | `#25151` | `fix(sse): replay a message refusal as a delta.refusal chunk` | **Ported** | `extractRefusalText` & `synthesizeOpenAiSseWithRefusal` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `3f22505497` | `#25205` | `perf(bench): add reproducible local chat-entry baseline` | **Skipped** | Upstream benchmark harness only. |
| `9ff8f2007d` | `#25227` | `feat(budget): configure fail-closed rule store errors` | **Ported** | `evaluateBudgetRulesErrorPolicy`, `buildBudgetUnavailableVerdict`, and `isAllAccountsRateLimitedSafe` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (invalid explicit policy fails closed; local-policy 503 excluded from rate-limit classification). |
| `ad554d04e7` | `#25455` | `fix(codex): send bare GPT-6 Sol and Luna ids to an active Codex plan` | **Skipped** | Provider-specific Codex plan model alias change. |
| `a2ff648e82` | `#25454` | `fix(claude): keep safeguards when Claude Code sends a newer classifier beta` | **Ported** | `FORWARDABLE_CLAUDE_BETAS_ADDED` & `SAFEGUARDS_PAIRED_BETAS` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `84aa728c87` | `#25453` | `fix(claude): forward the titles and fine-grained streaming betas a client sends` | **Ported** | `FORWARDABLE_CLAUDE_BETAS_ADDED` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `478591db63` | `#25450` | `fix(sse): send spec-compliant ACP initialize in devin-cli executor` | **Skipped** | Specific to `devin-cli` ACP executor. |
| `3f789b2aff` | `#25457` | `docs(setup): add a table of reverse proxy idle limits` | **Skipped** | Documentation only. |
| `c5b8c8fd99` | `#25325` | `fix(domain): apply per-key budget changes made by another process` | **Skipped** | Upstream multi-process SQLite `domainState` cache invalidation (not part of stateless sync helpers). |
| `f8b109b643` | `#25324` | `fix(db): refuse restore and import while another process is using the database` | **Ported** | `isSqliteBusyError` helper in `src/lib/nexus/upstreamSyncF9a33df.mjs` (SQLite WAL locking flow itself deferred to DB backup routes). |
| `b607401eb0` | `#25358` | `fix(images): an image edit needs an images base URL` | **Skipped** | Image-editing route validation outside SSE/combo/cost/security scope. |
| `2224f66d2f` | `#25451` | `fix(translator): hold a think tag that is cut between stream deltas for Responses clients` | **Ported** | `createThinkTagStreamSplitter` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (holds only shortest tag-prefix tail; handles QwQ-style unopened `</think>`). |
| `1b7af41963` | `#25449` | `fix(translator): drop a tool call cut by the token limit instead of failing a Claude call` | **Ported** | `dropCutToolCallsForClaude` in `src/lib/nexus/upstreamSyncF9a33df.mjs`. |
| `4777a684f9` | `#25447` | `fix(translator): fail a Claude call when the Chat upstream ends with finish_reason error` | **Ported** | `evaluateChatErrorFinishForClaude` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (no connection cooldown). |
| `50c55538c6` | `#25411` | `fix(translator): keep tool-call text as text unless the request permits that tool` | **Ported** | `isTextualToolCallPermitted` & `filterPermittedToolCalls` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (fail-closed declaration + `tool_choice` gate). |
| `0b569ece93` | `#25443` | `fix(translator): keep a custom tool call in a non-stream Responses reply for Chat clients` | **Ported** | `convertCustomToolCallItem` in `src/lib/nexus/upstreamSyncF9a33df.mjs` (completed items only). |
| `a8b7591169` | `#25193` | `fix(providers): remove non-existent models` | **Skipped** | Upstream static provider catalog cleanup. |
| `b1f651593b` | `#25459` | `chore(release): sync the published v3.8.57 back into release/v3.8.58` | **Already-solved** | Prior sync wave already brought `nexus-router` to `v3.8.57 -> v3.8.58` baseline. |

Summary of first-parent commits (`37`): **15 Ported**, **1 Already-solved**, **21 Skipped** (of which `792d17c29a` bundles `180` JxnLexn train PR merges / `184` non-merge commits).

## Verification
- `npm run test:nexus`
- Test suites:
  - `tests/unit/nexus-upstream-v3858-gui-waitdag.test.mjs` (validates positive, negative, and `docs/standards/fixtures/cross-language-contracts-v1.json` invariants).
  - `tests/unit/nexus-upstream-f9a33df-sync.test.mjs` (validates Wave N6 clean-room helpers under `src/lib/nexus/` and confirms `NXR-26` core remains `< 255,000 B`).
