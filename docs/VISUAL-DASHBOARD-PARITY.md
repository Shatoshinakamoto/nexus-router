# Visual Dashboard Parity Matrix (OmniRoute + 9Router + NEXUS P2P)

`nexus-router` ships **two** visual web surfaces:

1. **Built-in Standalone Web Dashboard** (`GET /`, `GET /ui`, `GET /ui/app.js` in `open-sse/nexus/nexusHttpProxy.js` + `open-sse/nexus/nexusDashboardUi.js`) — zero Next.js build required, available immediately after `npm install -g git+https://github.com/Shatoshinakamoto/nexus-router.git && nexus-router start`.
   - Tabs: **Models & Tiers**, **Range Combos**, **Peers & Moderation**, **Network Wallet**, **Client Presets & CLI**.
   - Strict CSP (`default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`), DOM `createElement` + `textContent` only (zero `innerHTML`).
2. **Full Next.js Dashboard** (`npm install && npm run dev` or `npm run build && npm start`) — **61** route directories combining all **57** OmniRoute (`3.8.57`) dashboard pages + **4** ported/new pages (`nexus-models`, `network-peers`, `network-wallet`, `pxpipe`), registered in the `NEXUS P2P` sidebar section.

---

## 0. Dual Theme & 3-Way Layout / Appearance Switcher (Both Web Surfaces)

Both the **built-in standalone dashboard** (`GET /`) and the **full 61-page Next.js dashboard** (`Header` + `Settings → Appearance`) expose **independent** controls persisted in `localStorage`:

| Control | Options | Behavior |
|---|---|---|
| **View Style / Layout** | **`Hybrid` (Universal, default)** | OmniRoute (`3.8.57`) base UI & tokens + restores every dropped/renamed 9Router (`0.6.3`) view (`Basic Chat`, `Token Saver`, `Network Wallet`, `PXPIPE`, `Console Log`, `Proxy Pools`, `MITM Proxy`) and NEXUS P2P routes (`NEXUS Models`, `Network Peers`) in the top `Hybrid · 9Router Restored` quick bar |
| | **`OmniRoute`** | Pure OmniRoute (`3.8.57`) chrome & Editions/Classic palette (hides the restored 9Router quick bar) |
| | **`9Router`** | Warm terracotta 9Router (`0.6.3`) palette (`#e56a4a` accent, `#FDFAF6` cream light / `#1a1a1a` charcoal dark, frosted glass sidebar, generous corners) + full 17-item flat 9Router + NEXUS navigation bar |
| **Theme** | **`Dark` / `Light`** (+ `System` in Next.js) | Flips independently in every view style (`Hybrid`, `OmniRoute`, and `9Router`) |

Implementation:
- Next.js: `src/shared/constants/nexusViewMode.ts`, `src/shared/hooks/useNexusViewMode.ts`, `src/app/nexus-views.css`, `src/shared/components/NexusViewModeSwitch.tsx`, `src/shared/components/NexusRestoredBar.tsx`, wired into `src/app/layout.tsx`, `src/shared/components/Header.tsx`, `src/shared/components/layouts/DashboardShell.tsx`, and `src/app/(dashboard)/dashboard/settings/components/AppearanceTab.tsx`.
- Built-in CLI dashboard: `data-view` (`hybrid` / `omniroute` / `9router`) & `data-theme` (`dark` / `light`) in `open-sse/nexus/nexusDashboardUi.js`.

---

## 1. New NEXUS P2P & Ported Pages (4 Routes)

| Route | Source | Status | Backing APIs |
|---|---|---|---|
| `/dashboard/nexus-models` | New (NXR-03/04/07) | Implemented | `GET/POST /api/nexus/catalog`, `GET /api/nexus/presets` |
| `/dashboard/network-peers` | New (NXR-05/06) + 9Router `NexusP2pAuthModal.tsx` | Implemented | `GET /api/nexus/peers`, `POST /api/nexus/peers/moderate` |
| `/dashboard/network-wallet` | Ported from 9Router `network-wallet` (NSR-32) | Implemented (loopback-only key route, AES-256-GCM at rest, Always-Free default) | `GET/PATCH /api/network-wallet`, `POST/DELETE /api/network-wallet/key`, `POST/DELETE /api/network-wallet/pin` |
| `/dashboard/pxpipe` | Ported from 9Router `pxpipe` | Implemented (honest optional-companion status; links to `/dashboard/compression/studio`) | `GET /api/pxpipe/status`, `GET /api/pxpipe/stats`, `GET /api/pxpipe/logs`, `POST /api/pxpipe/health` |

## 2. 9Router (`0.6.3`) Dashboard Parity — All 18 Routes Accounted For

| 9Router Route | `nexus-router` Route / Equivalent | Notes |
|---|---|---|
| `basic-chat` | `/dashboard/playground` (+ `/dashboard/conversations`) | OmniRoute Playground covers chat & model testing |
| `cli-tools` | `/dashboard/cli-code` & `/dashboard/cli-agents` | Superset CLI tool & agent setup |
| `combos` | `/dashboard/combos` (+ `/dashboard/nexus-models` Range Combo Builder) | Both OmniRoute combos and NEXUS range rules |
| `console-log` | `/dashboard/logs/console` | Built-in `ConsoleLogViewer` |
| `endpoint` | `/dashboard/endpoint` & `/dashboard/api-endpoints` | Superset endpoint configuration |
| `media-providers` | `/dashboard/media-providers` | Present verbatim from OmniRoute |
| `mitm` | `/dashboard/system/mitm-proxy` | Built-in MITM proxy controls |
| `network-wallet` | `/dashboard/network-wallet` | Ported to TypeScript + `resolveDataDir()` |
| `profile` | `/dashboard/profile` | Present verbatim from OmniRoute |
| `providers` | `/dashboard/providers` | Present verbatim from OmniRoute |
| `proxy-pools` | `/dashboard/system/proxy` (+ `/dashboard/system/1proxy`) | Includes `ProxyPoolTab` & `ProxyRegistryManager` |
| `pxpipe` | `/dashboard/pxpipe` | Ported UI + honest optional-companion status APIs |
| `quota` | `/dashboard/quota` | Present verbatim from OmniRoute |
| `settings` | `/dashboard/settings/*` (13 sub-sections) | Superset settings hierarchy |
| `skills` | `/dashboard/omni-skills` & `/dashboard/agent-skills` | Superset skills management |
| `token-saver` | `/dashboard/compression/studio` (+ `/dashboard/context/*`) | Caveman, RTK, Headroom, Session Dedup, CCR, LLMLingua, OmniGlyph |
| `translator` | `/dashboard/translator` | Present verbatim from OmniRoute |
| `usage` | `/dashboard/logs` & `/dashboard/costs` & `/dashboard/analytics` | Superset usage, cost, and analytics views |

Shared component ported: `src/shared/components/NexusP2pAuthModal.tsx` (universal-account sign-in modal with `gatewayId` / `accountService` confirmation and `popup.opener = null`).

## 3. OmniRoute (`3.8.57`) Dashboard Pages Preserved (57 Routes)

All 57 directories under `src/app/(dashboard)/dashboard/` are preserved intact:

`a2a`, `acp-agents`, `activity`, `agent-skills`, `analytics`, `api-endpoints`, `api-manager`, `audit`, `auto-combo`, `batch`, `cache`, `changelog`, `chaos`, `cli-agents`, `cli-code`, `cloud-agents`, `combos`, `compression`, `conductor`, `context`, `conversations`, `costs`, `discovery`, `endpoint`, `free-provider-rankings`, `free-tiers`, `gamification`, `health`, `leaderboard`, `limits`, `log-export`, `logs`, `mcp`, `media-providers`, `memory`, `models`, `omni-skills`, `onboarding`, `orchestration`, `playground`, `plugins`, `profile`, `providers`, `provider-stats`, `quota`, `radar`, `relay`, `resilience`, `runtime`, `search-tools`, `settings`, `system`, `tokens`, `tools`, `translator`, `usage`, `webhooks`.
