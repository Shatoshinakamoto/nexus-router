# nexus-router

**MIT-licensed decentralized AI inference router** merging **OmniRoute (`3.8.57`)** and **9Router (`0.6.3`)** visual dashboards and NEXUS P2P features — giving **Hermes, OpenClaw, OpenCode, Claude Code, Cursor, Cline, and NEXUS Desktop** a single OpenAI/Anthropic-compatible endpoint with `nexus/auto`, tier routing, deduplicated peer counts, consumer peer moderation, optional spending wallet controls, and **two** visual web dashboards.

> *"Powered by the people, profitable for the people and by the people, made for the people, free for the people."*
> Free-peer routing (`max_price_micro_usd: 0`) works out of the box with no wallet required.

---

## Global npm CLI Installation

Requires **Node.js `>=22.22.2 <23` or `>=24.0.0 <27`**.

### Option 1 — Install directly from GitHub (works today)

```bash
npm install -g git+https://github.com/Shatoshinakamoto/nexus-router.git
nexus-router version
nexus-router doctor
```

> **Registry note:** `nexus-router` is not yet published on `npmjs.org`, so bare `npm install -g nexus-router` is not available yet. Install from the GitHub URL above (or from a local clone below).

### Option 2 — Install from a local clone (recommended for full Next.js dashboard)

```bash
git clone https://github.com/Shatoshinakamoto/nexus-router.git
cd nexus-router
npm install -g .    # or: npm link
```

### Option 3 — Run once without global install (`npx`)

```bash
npx --from=git+https://github.com/Shatoshinakamoto/nexus-router.git nexus-router presets
```

### PATH Troubleshooting

If your shell reports `nexus-router: command not found`, add the global npm bin directory printed by `npm prefix -g` to your `PATH`:

- **Windows (PowerShell):** `%APPDATA%\npm` (check with `npm prefix -g`)
- **macOS / Linux:** `$(npm prefix -g)/bin` (for example `export PATH="$(npm prefix -g)/bin:$PATH"`)

---

## Visual Web Dashboards (Two Surfaces + Hybrid / OmniRoute / 9Router Switch)

See the full route-by-route parity breakdown in [docs/VISUAL-DASHBOARD-PARITY.md](docs/VISUAL-DASHBOARD-PARITY.md).

Both dashboards include an independent **3-way Layout / Appearance Switch** and **Dark / Light Theme Toggle** (persisted in `localStorage`):

- **Hybrid (Universal, default)** — Bases the UI on **OmniRoute (`3.8.57`)** and restores every dropped/renamed **9Router (`0.6.3`)** view (`Basic Chat`, `Token Saver`, `Network Wallet`, `PXPIPE`, `Console Log`, `Proxy Pools`, `MITM Proxy`) plus **NEXUS P2P** views (`NEXUS Models`, `Network Peers`) in a compact top quick bar.
- **OmniRoute View** — Pure OmniRoute (`3.8.57`) layout and Editions/Classic color palette (hides the restored 9Router quick bar).
- **9Router View** — Warm terracotta **9Router (`0.6.3`)** palette (`#e56a4a` accent, `#FDFAF6` cream light / `#1a1a1a` warm charcoal dark) with the full flat 9Router + NEXUS navigation bar.

### 1. Built-in Standalone Web Dashboard (Zero Build — Ships in Global CLI)

Included directly inside `nexus-router start` (`GET /`, `GET /ui`, `GET /ui/app.js`, strict CSP, zero `innerHTML`):

```bash
# Start loopback proxy + built-in visual dashboard at http://127.0.0.1:20128/
NEXUS_GATEWAY_URL=http://127.0.0.1:8080 nexus-router start
```

Tabs included out of the box: **Models & Tiers**, **Range Combos**, **Peers & Moderation**, **Network Wallet**, and **Client Presets & CLI**.

### 2. Full 61-Page Next.js Dashboard (All 57 OmniRoute + 9Router + NEXUS P2P Routes)

From a cloned checkout (all 57 OmniRoute pages plus `/dashboard/nexus-models`, `/dashboard/network-peers`, `/dashboard/network-wallet`, and `/dashboard/pxpipe`):

```bash
git clone https://github.com/Shatoshinakamoto/nexus-router.git
cd nexus-router
npm install
npm run dev
# Or production build:
# npm run build && npm start
```

Highlights inside the **NEXUS P2P** sidebar section:

- `/dashboard/nexus-models` — Deduplicated catalog (1 row per canonical model), `nexus/auto` & tier routes, Range Combo Builder, and client snippets.
- `/dashboard/network-peers` — Offhand peer inspector, Block/Unblock/Pin/Deprioritize controls, `X-P2P-Exclude-Peers` preview, and universal-account sign-in (`NexusP2pAuthModal`).
- `/dashboard/network-wallet` — Optional AES-256-GCM encrypted spending wallet (`NSR-32`, loopback-only key route, spending caps, chains, gateway quote-key pinning; free-without-wallet stays default).
- `/dashboard/pxpipe` — 9Router optional PXPIPE companion dashboard (links to built-in OmniRoute Compression Studio at `/dashboard/compression/studio`).

---

## CLI Quickstart

```bash
# Start loopback proxy (127.0.0.1:20128) pointing at a nexus-p2p-network gateway
NEXUS_GATEWAY_URL=http://127.0.0.1:8080 nexus-router start

# Non-loopback binding REQUIRES an explicit Bearer API key (CWE-306)
NEXUS_ROUTER_API_KEY=<strong-random-key> NEXUS_GATEWAY_URL=https://gw.example.org \
  nexus-router start --host 0.0.0.0 --port 20128

# Inspect deduplicated models & client presets
nexus-router models
nexus-router presets

# Manage consumer peer deny-list (emits X-P2P-Exclude-Peers to NXR-05 gateways)
nexus-router peers block peer-000000000000000000000001
nexus-router peers list
nexus-router peers unblock peer-000000000000000000000001

# Run NEXUS unit, proxy security & dashboard parity tests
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
Visual dashboard parity matrix: [docs/VISUAL-DASHBOARD-PARITY.md](docs/VISUAL-DASHBOARD-PARITY.md).
Dual MIT attribution & upstream notices: [LICENSE](LICENSE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
