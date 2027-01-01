import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { deduplicateNexusCatalog } from "../../open-sse/nexus/nexusCatalogDedup.js";
import { PeerModerationError, PeerModerationStore } from "../../open-sse/nexus/nexusPeerModeration.js";
import {
  CCR1_FOCUS_FREE_CONTRACT,
  NINE_ROUTER_NAV_ITEMS,
  VIEW_THEME_TOKENS,
  applyDrawerModerationAction,
  buildDualThemeViewModel,
  createInitialDualThemeState,
  formatModelRangeRow,
  shouldShowRestoredBar,
  transitionDualThemeState,
} from "../../src/nexusDualThemeContract.js";

const makePubPeer = (n) => `peer-${n.toString(16).padStart(24, "0")}`;

describe("NXR-31: dual-theme 3-way layout state machine, [N peers] display & drawer contract", () => {
  it("transitions across Hybrid, OmniRoute, and 9Router views independently of theme while preserving CCR-1", () => {
    let state = createInitialDualThemeState();
    assert.equal(state.viewMode, "hybrid");
    assert.equal(state.themeMode, "dark");
    assert.equal(shouldShowRestoredBar("hybrid"), true);
    assert.deepEqual(state.ccr1, CCR1_FOCUS_FREE_CONTRACT);

    state = transitionDualThemeState(state, { type: "SET_VIEW", viewMode: "omniroute" });
    assert.equal(state.viewMode, "omniroute");
    assert.equal(shouldShowRestoredBar(state.viewMode), false);
    assert.equal(state.ccr1.focusInterrupt, false);

    state = transitionDualThemeState(state, { type: "CYCLE_VIEW" });
    assert.equal(state.viewMode, "9router");
    assert.equal(VIEW_THEME_TOKENS["9router"].light.accent, "#e56a4a");
    assert.equal(VIEW_THEME_TOKENS["9router"].light.bg, "#fdfaf6");
    assert.equal(VIEW_THEME_TOKENS["9router"].dark.bg, "#1a1a1a");
    assert.equal(NINE_ROUTER_NAV_ITEMS.length, 17);

    state = transitionDualThemeState(state, { type: "TOGGLE_THEME" });
    assert.equal(state.themeMode, "light");
    assert.equal(state.viewMode, "9router");
    assert.deepEqual(state.ccr1, CCR1_FOCUS_FREE_CONTRACT);

    state = transitionDualThemeState(state, { type: "SET_THEME", themeMode: "system", systemPrefersDark: false });
    const vm = buildDualThemeViewModel(state, []);
    assert.equal(vm.attributes["data-theme"], "light");
    assert.equal(vm.attributes["data-nexus-view"], "9router");
    assert.equal(vm.restoredBarVisible, true);
    assert.equal(vm.ccr1.modalFocusTrap, false);
    assert.equal(vm.ccr1.toastStealsFocus, false);
  });

  it("formats deduplicated [N peers] range display and executes tenant-scoped + admin-gated drawer moderation", () => {
    const store = new PeerModerationStore();
    const rawModels = {
      data: [
        { id: "qwen2.5:7b", p2p: { peer_id: makePubPeer(1), tier: "edge", engine: "ollama", trust: "public", price_micro_usd: 0, score: 61, licence: "Apache-2.0" } },
        { id: "qwen2.5:7b", p2p: { peer_id: makePubPeer(2), tier: "mid", engine: "nexus-native", trust: "trusted", price_micro_usd: 600, score: 75, licence: "Apache-2.0" } },
        { id: "qwen2.5:7b", p2p: { peer_id: makePubPeer(3), tier: "apex", engine: "nexus-native", trust: "trusted", price_micro_usd: 1200, score: 85, licence: "Apache-2.0" } },
      ],
    };

    const blockRes = applyDrawerModerationAction({
      tenantId: "tenant-alpha",
      peerId: makePubPeer(1),
      action: "block",
      moderationStore: store,
    });
    assert.equal(blockRes.ok, true);
    assert.equal(blockRes.scope, "tenant_local");
    assert.equal(blockRes.focusInterrupt, false);
    assert.equal(blockRes.excludePeersHeader, makePubPeer(1));

    const catalogAlpha = deduplicateNexusCatalog(rawModels, { blockedPeerIds: store.blockedSet("tenant-alpha") });
    const rowAlpha = formatModelRangeRow(catalogAlpha.find((m) => !m.virtual));
    assert.equal(rowAlpha.pillLabel, "[2 peers · 1 blocked]");
    assert.equal(rowAlpha.tiersLabel, "edge–apex");
    assert.equal(rowAlpha.priceLabel, "free–$0.0012");
    assert.equal(rowAlpha.scoreLabel, "score 61–85");

    // Tenant Beta sees all 3 peers unblocked (CWE-639 isolation).
    const catalogBeta = deduplicateNexusCatalog(rawModels, { blockedPeerIds: store.blockedSet("tenant-beta") });
    const rowBeta = formatModelRangeRow(catalogBeta.find((m) => !m.virtual));
    assert.equal(rowBeta.pillLabel, "[3 peers]");

    let state = createInitialDualThemeState();
    state = transitionDualThemeState(state, { type: "OPEN_PEER_DRAWER", modelId: "nexus/qwen2.5:7b", activeTab: "moderation" });
    state = transitionDualThemeState(state, { type: "RECORD_MODERATION", action: "block", peerId: makePubPeer(1) });
    const vm = buildDualThemeViewModel(state, catalogAlpha, "tenant-alpha", store);
    assert.equal(vm.drawer.open, true);
    assert.equal(vm.drawer.pillLabel, "[2 peers · 1 blocked]");
    assert.equal(vm.drawer.excludePeersHeader, makePubPeer(1));

    // Admin quarantine strictly refuses non-admin callers.
    const adminPeer = "f".repeat(40);
    assert.throws(
      () => applyDrawerModerationAction({ tenantId: "tenant-alpha", peerId: adminPeer, action: "quarantine", isAdmin: false }),
      PeerModerationError
    );
    const qRes = applyDrawerModerationAction({ tenantId: "tenant-alpha", peerId: adminPeer, action: "quarantine", isAdmin: true });
    assert.equal(qRes.scope, "gateway_admin");
    assert.equal(qRes.adminRequest.path, "/v1/admin/nodes/state");
    assert.deepEqual(qRes.adminRequest.body, { peer_id: adminPeer, state: "quarantined" });
  });
});
