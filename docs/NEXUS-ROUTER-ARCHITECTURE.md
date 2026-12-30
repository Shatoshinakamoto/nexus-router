# NEXUS Router Architecture (`U38`, `NXR-01..08`)

`nexus-router` is an MIT-licensed decentralized AI inference router combining:

1. **OmniRoute (`3.8.57`)** — multi-provider router foundation, combos UI, `opencode-free-relay`, MIT License (*Cheaper Inference - Created by Diego Souza*).
2. **9Router (`0.6.3`)** — ported NEXUS P2P selector grammar, executor, OAuth PKCE S256 sign-in, owner-scoped agent runs, and optional x402 payment modules under `open-sse/nexus/`, MIT License (*decolua and contributors*).
3. **NEXUS Deduplication, Moderation & Public Proxy (`open-sse/nexus/`)**:
   - `nexusCatalogDedup.js` (`NXR-03`) — collapses 50+ peer entries into 1 canonical model row with `peer_count`, `eligible_peer_count`, `blocked_peer_count`, `tiers[]`, `engines[]`, `trust_levels[]`, `price_micro_usd_range`, `score_range`, and `licence_summary`, plus `nexus/auto`, `nexus/tier/{edge,mid,apex,climb-up,climb-down}`, `nexus/pool/distributed`, and `nexus/combo:<id>`.
   - `nexusRangeCombo.js` (`NXR-04`) — declarative range-based combo filters (`tiers`, `min_score_floor`, `max_price_micro_usd`, `min_eligible_peers`, `trust_min`, `engine_policy`) and `429`/`402`/`502`/`503`/`504` fallback.
   - `nexusPeerModeration.js` (`NXR-06`) — tenant-scoped (`CWE-639`) atomic `0600` local deny-list + pin/deprioritize store emitting validated `X-P2P-Exclude-Peers` (max 64 × `^peer-[0-9a-f]{24}$`, matching `nexus-p2p-network` `NXR-05` PR `#845`) plus admin-only `POST /v1/admin/nodes/state` quarantine payload builder.
   - `nexusHttpProxy.js` & `bin/nexus-router.mjs` (`NXR-07`) — loopback-by-default (`127.0.0.1:20128`) OpenAI/Anthropic/Hermes/OpenClaw endpoint refusing unauthenticated non-loopback binds (`CWE-306`), using `crypto.timingSafeEqual` (`CWE-208`) and `redirect: "error"` (`CWE-918`).
   - `nexusClientPresets.js` (`NXR-07`) — zero-secret integration presets for Hermes, OpenClaw, OpenCode, Claude Code, Cursor, Cline, and NEXUS Desktop.

## Always-Free Core Philosophy

Free/local-first operation is always the default. Paid x402 sessions and provider credits are strictly opt-in (`max_price_micro_usd: 0` limits routing to free peers only).

## Upstream Workflows

Upstream OmniRoute workflows that depend on upstream org secrets are preserved for reference in `.github/upstream-workflows/`. Active CI lives in `.github/workflows/ci.yml`.
