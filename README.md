# nexus-router

**MIT-licensed decentralized AI inference router** built on **OmniRoute (`3.8.57`)** and **9Router (`0.6.3`)** NEXUS P2P features — giving **Hermes, OpenClaw, OpenCode, Claude Code, Cursor, Cline, and NEXUS Desktop** a single OpenAI/Anthropic-compatible endpoint with `nexus/auto`, tier routing, deduplicated peer counts, and consumer peer moderation.

> *"Powered by the people, profitable for the people and by the people, made for the people, free for the people."*
> Free-peer routing (`max_price_micro_usd: 0`) works out of the box with no wallet required.

## Quickstart

```bash
# Start loopback proxy (127.0.0.1:20128) pointing at a nexus-p2p-network gateway
NEXUS_GATEWAY_URL=http://127.0.0.1:8080 node bin/nexus-router.mjs start

# Non-loopback binding REQUIRES an explicit Bearer API key (CWE-306)
NEXUS_ROUTER_API_KEY=<strong-random-key> NEXUS_GATEWAY_URL=https://gw.example.org \
  node bin/nexus-router.mjs start --host 0.0.0.0 --port 20128

# Inspect deduplicated models & client presets
node bin/nexus-router.mjs models
node bin/nexus-router.mjs presets

# Manage consumer peer deny-list (emits X-P2P-Exclude-Peers to NXR-05 gateways)
node bin/nexus-router.mjs peers block peer-000000000000000000000001
node bin/nexus-router.mjs peers list
node bin/nexus-router.mjs peers unblock peer-000000000000000000000001

# Run NEXUS unit & proxy security suite
npm run test:nexus
```

## Routing Models

| Route | Behavior |
|---|---|
| `nexus/auto` | Gateway default routing across eligible non-blocked peers |
| `nexus/tier/edge`, `nexus/tier/mid`, `nexus/tier/apex` | Target specific VRAM tiers |
| `nexus/tier/climb-up`, `nexus/tier/climb-down` | Escalate or step down tiers on load/fit |
| `nexus/pool/distributed` | Split-model multi-peer inference pool |
| `nexus/combo:<id>` | Gateway-defined routing combo |
| `nexus/<model>#key=val` | Explicit selector override (`tier`, `engine`, `route`, `mode`, `trust`, `pool`) |

Architecture & security details: [docs/NEXUS-ROUTER-ARCHITECTURE.md](docs/NEXUS-ROUTER-ARCHITECTURE.md).
Dual MIT attribution & upstream notices: [LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
