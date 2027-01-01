/**
 * nexusDualThemeContract.js — NXR-31 Dual-Theme & 3-Way Layout State Machine,
 * Peer Deduplication `[N peers]` Range Display, and Offhand Peer Moderation Drawer Contract.
 *
 * Mirrors:
 *   - src/shared/constants/nexusViewMode.ts (Next.js 61-page dashboard)
 *   - src/app/nexus-views.css (9Router warm terracotta #e56a4a, cream #fdfaf6, charcoal #1a1a1a)
 *   - open-sse/nexus/nexusDashboardUi.js (standalone CLI dashboard)
 *
 * Invariants:
 *   - CCR-1 focus-free: NO view switch, drawer toggle, or moderation update steals foreground focus.
 *   - CWE-79: zero raw HTML sinks; outputs pure structured view-model objects only.
 *   - CWE-639: moderation actions remain strictly tenant-scoped via PeerModerationStore.
 */
import {
  ADMIN_PEER_ID_RE,
  PUBLIC_PEER_ID_RE,
  PeerModerationError,
  buildAdminQuarantineRequest,
} from "../open-sse/nexus/nexusPeerModeration.js";

export const VIEW_MODES = Object.freeze(["hybrid", "omniroute", "9router"]);
export const THEME_MODES = Object.freeze(["dark", "light", "system"]);
export const DEFAULT_VIEW_MODE = "hybrid";
export const DEFAULT_THEME_MODE = "dark";
export const VIEW_MODE_STORAGE_KEY = "nexus-router-view-mode";
export const THEME_STORAGE_KEY = "nexus-router-theme";

export const CCR1_FOCUS_FREE_CONTRACT = Object.freeze({
  focusInterrupt: false,
  backgroundYield: true,
  modalFocusTrap: false,
  toastStealsFocus: false,
});

export const MODERATION_ACTIONS = Object.freeze([
  "block",
  "unblock",
  "pin",
  "deprioritize",
  "quarantine",
]);

export const VIEW_THEME_TOKENS = Object.freeze({
  hybrid: Object.freeze({
    dark: Object.freeze({ bg: "#0b0f17", panel: "#131a26", accent: "#38bdf8", text: "#e6edf7", radiusPx: 10, restoredBarVisible: true }),
    light: Object.freeze({ bg: "#f5f7fb", panel: "#ffffff", accent: "#0284c7", text: "#0f172a", radiusPx: 10, restoredBarVisible: true }),
  }),
  omniroute: Object.freeze({
    dark: Object.freeze({ bg: "#0b0f17", panel: "#131a26", accent: "#38bdf8", text: "#e6edf7", radiusPx: 10, restoredBarVisible: false }),
    light: Object.freeze({ bg: "#f5f7fb", panel: "#ffffff", accent: "#0284c7", text: "#0f172a", radiusPx: 10, restoredBarVisible: false }),
  }),
  "9router": Object.freeze({
    dark: Object.freeze({ bg: "#1a1a1a", panel: "#262626", accent: "#e56a4a", text: "#ededed", radiusPx: 14, restoredBarVisible: true }),
    light: Object.freeze({ bg: "#fdfaf6", panel: "#ffffff", accent: "#e56a4a", text: "#0a0a0a", radiusPx: 14, restoredBarVisible: true }),
  }),
});

export const NINE_ROUTER_NAV_ITEMS = Object.freeze([
  Object.freeze({ id: "endpoint", label: "Endpoint & Key", href: "/dashboard/endpoint", origin: "9router" }),
  Object.freeze({ id: "providers", label: "Providers", href: "/dashboard/providers", origin: "9router" }),
  Object.freeze({ id: "basic-chat", label: "Basic Chat", href: "/dashboard/playground", origin: "9router", restored: true }),
  Object.freeze({ id: "combos", label: "Combos & Vision", href: "/dashboard/combos", origin: "9router" }),
  Object.freeze({ id: "nexus-models", label: "NEXUS Models", href: "/dashboard/nexus-models", origin: "nexus" }),
  Object.freeze({ id: "network-peers", label: "Network Peers", href: "/dashboard/network-peers", origin: "nexus" }),
  Object.freeze({ id: "usage", label: "Usage", href: "/dashboard/logs", origin: "9router" }),
  Object.freeze({ id: "quota", label: "Quota Tracker", href: "/dashboard/quota", origin: "9router" }),
  Object.freeze({ id: "token-saver", label: "Token Saver", href: "/dashboard/compression/studio", origin: "9router", restored: true }),
  Object.freeze({ id: "network-wallet", label: "Network Wallet", href: "/dashboard/network-wallet", origin: "9router", restored: true }),
  Object.freeze({ id: "pxpipe", label: "PXPIPE", href: "/dashboard/pxpipe", origin: "9router", restored: true }),
  Object.freeze({ id: "cli-tools", label: "CLI Tools", href: "/dashboard/cli-code", origin: "9router" }),
  Object.freeze({ id: "console-log", label: "Console Log", href: "/dashboard/logs/console", origin: "9router", restored: true }),
  Object.freeze({ id: "translator", label: "Translator", href: "/dashboard/translator", origin: "9router" }),
  Object.freeze({ id: "proxy-pools", label: "Proxy Pools", href: "/dashboard/system/proxy", origin: "9router", restored: true }),
  Object.freeze({ id: "mitm", label: "MITM Proxy", href: "/dashboard/system/mitm-proxy", origin: "9router", restored: true }),
  Object.freeze({ id: "skills", label: "Skills", href: "/dashboard/omni-skills", origin: "9router" }),
]);

export function normalizeViewMode(mode) {
  return VIEW_MODES.includes(mode) ? mode : DEFAULT_VIEW_MODE;
}

export function normalizeThemeMode(theme) {
  return THEME_MODES.includes(theme) ? theme : DEFAULT_THEME_MODE;
}

export function resolveTheme(themeMode, systemPrefersDark = true) {
  const norm = normalizeThemeMode(themeMode);
  if (norm === "system") return systemPrefersDark ? "dark" : "light";
  return norm;
}

export function shouldShowRestoredBar(viewMode) {
  return normalizeViewMode(viewMode) !== "omniroute";
}

export function createInitialDualThemeState(overrides = {}) {
  return {
    viewMode: normalizeViewMode(overrides.viewMode),
    themeMode: normalizeThemeMode(overrides.themeMode),
    systemPrefersDark: overrides.systemPrefersDark !== false,
    selectedModelId: typeof overrides.selectedModelId === "string" ? overrides.selectedModelId : null,
    drawer: {
      open: false,
      modelId: null,
      activeTab: "peers",
      lastAction: null,
    },
    ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
  };
}

/**
 * Pure deterministic reducer for the dual-theme / 3-way layout state machine
 * and offhand peer moderation drawer. Every transition preserves CCR-1 focus-free guarantees.
 */
export function transitionDualThemeState(state, action) {
  const base = state && typeof state === "object" ? state : createInitialDualThemeState();
  const act = action && typeof action === "object" ? action : { type: "" };

  switch (act.type) {
    case "SET_VIEW":
      return {
        ...base,
        viewMode: normalizeViewMode(act.viewMode),
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };

    case "CYCLE_VIEW": {
      const idx = VIEW_MODES.indexOf(normalizeViewMode(base.viewMode));
      return {
        ...base,
        viewMode: VIEW_MODES[(idx + 1) % VIEW_MODES.length],
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };
    }

    case "SET_THEME":
      return {
        ...base,
        themeMode: normalizeThemeMode(act.themeMode),
        ...(typeof act.systemPrefersDark === "boolean" ? { systemPrefersDark: act.systemPrefersDark } : {}),
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };

    case "TOGGLE_THEME": {
      const currentResolved = resolveTheme(base.themeMode, base.systemPrefersDark);
      return {
        ...base,
        themeMode: currentResolved === "dark" ? "light" : "dark",
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };
    }

    case "SELECT_MODEL":
      return {
        ...base,
        selectedModelId: typeof act.modelId === "string" && act.modelId.trim() ? act.modelId.trim() : null,
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };

    case "OPEN_PEER_DRAWER": {
      const modelId = typeof act.modelId === "string" && act.modelId.trim() ? act.modelId.trim() : base.selectedModelId;
      return {
        ...base,
        selectedModelId: modelId,
        drawer: {
          open: Boolean(modelId),
          modelId: modelId || null,
          activeTab: act.activeTab === "moderation" ? "moderation" : "peers",
          lastAction: base.drawer?.lastAction || null,
        },
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };
    }

    case "CLOSE_PEER_DRAWER":
      return {
        ...base,
        drawer: {
          open: false,
          modelId: null,
          activeTab: "peers",
          lastAction: base.drawer?.lastAction || null,
        },
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };

    case "RECORD_MODERATION":
      return {
        ...base,
        drawer: {
          ...base.drawer,
          lastAction: {
            action: MODERATION_ACTIONS.includes(act.action) ? act.action : "block",
            peerId: typeof act.peerId === "string" ? act.peerId : "",
            scope: act.action === "quarantine" ? "gateway_admin" : "tenant_local",
          },
        },
        ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
      };

    case "RESET":
      return createInitialDualThemeState();

    default:
      return { ...base, ccr1: { ...CCR1_FOCUS_FREE_CONTRACT } };
  }
}

export function formatPriceMicroUsd(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  if (value === 0) return "free";
  const usd = value / 1_000_000;
  return `$${usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

/**
 * Formats one deduplicated catalog row with `[N peers]` pill and range display
 * (zero duplicate per-peer rows).
 */
export function formatModelRangeRow(entry) {
  const nx = entry?.nexus || {};
  const peerCount = Number.isInteger(nx.peer_count) ? nx.peer_count : 0;
  const blockedCount = Number.isInteger(nx.blocked_peer_count) ? nx.blocked_peer_count : 0;
  const eligibleCount = Number.isInteger(nx.eligible_peer_count)
    ? nx.eligible_peer_count
    : Math.max(0, peerCount - blockedCount);
  const tiers = Array.isArray(nx.tiers) ? nx.tiers : [];
  const tierOrder = ["edge", "mid", "apex"];
  const orderedTiers = [...tiers].sort((a, b) => {
    const ia = tierOrder.indexOf(a);
    const ib = tierOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
  const tiersLabel =
    orderedTiers.length === 0
      ? "-"
      : orderedTiers.length === 1
        ? orderedTiers[0]
        : `${orderedTiers[0]}–${orderedTiers[orderedTiers.length - 1]}`;

  const pr = nx.price_micro_usd_range;
  const priceLabel = pr
    ? pr.min === pr.max
      ? formatPriceMicroUsd(pr.min)
      : `${formatPriceMicroUsd(pr.min)}–${formatPriceMicroUsd(pr.max)}`
    : "-";

  const sc = nx.score_range;
  const scoreLabel = sc
    ? sc.min === sc.max
      ? `score ${Math.round(sc.min)}`
      : `score ${Math.round(sc.min)}–${Math.round(sc.max)}`
    : "-";

  const noun = eligibleCount === 1 ? "peer" : "peers";
  const pillLabel = blockedCount > 0 ? `[${eligibleCount} ${noun} · ${blockedCount} blocked]` : `[${eligibleCount} ${noun}]`;
  const rangeSummary = [tiersLabel, priceLabel, scoreLabel].filter((x) => x !== "-").join(" · ");

  return {
    modelId: String(entry?.id || ""),
    virtual: entry?.virtual === true,
    peerCount,
    eligiblePeerCount: eligibleCount,
    blockedPeerCount: blockedCount,
    pillLabel,
    tiersLabel,
    priceLabel,
    scoreLabel,
    rangeSummary,
    licenceSummary: nx.licence_summary || "unknown",
    engines: Array.isArray(nx.engines) ? [...nx.engines] : [],
    trustLevels: Array.isArray(nx.trust_levels) ? [...nx.trust_levels] : [],
  };
}

/**
 * Executes an offhand peer moderation drawer action against `PeerModerationStore`
 * (consumer local deny-list / pin / deprioritize) or builds an admin-only
 * `POST /v1/admin/nodes/state` quarantine payload.
 */
export function applyDrawerModerationAction({ tenantId, peerId, action, isAdmin = false, quarantineState = "quarantined", moderationStore }) {
  if (!MODERATION_ACTIONS.includes(action)) {
    throw new PeerModerationError(`unsupported moderation action: ${String(action)}`, 400);
  }
  if (action === "quarantine") {
    const req = buildAdminQuarantineRequest({ peerId, state: quarantineState, isAdmin });
    return { ok: true, scope: "gateway_admin", action, adminRequest: req, focusInterrupt: false };
  }
  if (!moderationStore || typeof moderationStore[action] !== "function") {
    throw new PeerModerationError("moderationStore is required for local peer actions", 500);
  }
  const normalizedPeer = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
  if (!PUBLIC_PEER_ID_RE.test(normalizedPeer) && !ADMIN_PEER_ID_RE.test(normalizedPeer)) {
    throw new PeerModerationError("peer_id must be peer-<24-hex> or <40-hex>", 400);
  }
  const summary = moderationStore[action](tenantId, normalizedPeer);
  return {
    ok: true,
    scope: "tenant_local",
    action,
    peerId: normalizedPeer,
    moderation: summary,
    excludePeersHeader: moderationStore.buildExcludePeersHeader(tenantId),
    focusInterrupt: false,
  };
}

/**
 * Builds the pure-data dual-theme view model (zero HTML strings / zero DOM side effects).
 */
export function buildDualThemeViewModel(state, catalog = [], tenantId = "local-loopback", moderationStore = null) {
  const s = state || createInitialDualThemeState();
  const resolvedTheme = resolveTheme(s.themeMode, s.systemPrefersDark);
  const tokens = VIEW_THEME_TOKENS[normalizeViewMode(s.viewMode)][resolvedTheme];
  const rows = (Array.isArray(catalog) ? catalog : [])
    .filter((m) => m && !m.virtual)
    .map(formatModelRangeRow);
  const activeRow = s.drawer?.open ? rows.find((r) => r.modelId === s.drawer.modelId) || null : null;

  return {
    attributes: {
      "data-nexus-view": normalizeViewMode(s.viewMode),
      "data-theme": resolvedTheme,
    },
    tokens,
    restoredBarVisible: shouldShowRestoredBar(s.viewMode),
    navItems: s.viewMode === "9router"
      ? NINE_ROUTER_NAV_ITEMS
      : s.viewMode === "hybrid"
        ? NINE_ROUTER_NAV_ITEMS.filter((i) => i.restored || i.origin === "nexus")
        : [],
    rows,
    drawer: {
      open: Boolean(s.drawer?.open && activeRow),
      modelId: activeRow ? activeRow.modelId : null,
      pillLabel: activeRow ? activeRow.pillLabel : null,
      excludePeersHeader: moderationStore ? moderationStore.buildExcludePeersHeader(tenantId) : "",
      moderation: moderationStore ? moderationStore.summary(tenantId) : { blocked: [], pinned: [], deprioritized: [] },
      availableActions: [...MODERATION_ACTIONS],
    },
    ccr1: { ...CCR1_FOCUS_FREE_CONTRACT },
  };
}
