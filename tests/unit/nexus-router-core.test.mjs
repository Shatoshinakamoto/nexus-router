import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  deduplicateNexusCatalog,
  resolveGeneralizedRoute,
  GENERALIZED_ROUTES,
} from "../../open-sse/nexus/nexusCatalogDedup.js";
import { buildClientPresets } from "../../open-sse/nexus/nexusClientPresets.js";
import { createNexusRouterServer } from "../../open-sse/nexus/nexusHttpProxy.js";
import {
  NexusP2pSelectorError,
  parseSelector,
  resolveNexusP2pBaseUrl,
  resolveNexusP2pRequest,
} from "../../open-sse/nexus/nexusP2p.js";
import {
  MAX_EXCLUDE_HEADER_IDS,
  PeerModerationError,
  PeerModerationStore,
  buildAdminQuarantineRequest,
} from "../../open-sse/nexus/nexusPeerModeration.js";
import {
  filterCatalogByRangeRule,
  shouldFallbackToNetwork,
  validateRangeComboRule,
} from "../../open-sse/nexus/nexusRangeCombo.js";
import {
  OffHoursBurstMonitor,
  PACK_SIGNATURE_DOMAIN,
  verifyPackManifestSignature,
} from "../../open-sse/nexus/nexusSecurityGuard.js";
import {
  computeEvalCacheKey,
  listToolLoopPresets,
} from "../../open-sse/nexus/nexusToolLoopPreset.js";
import {
  listReviewComboPresets,
  listSmolSwarmRoles,
  validateCrossFamilyReview,
  parseRunBudgetHeader,
} from "../../open-sse/nexus/nexusReviewPresets.js";
import { computeMobiusImpedance, parseLoopPoolHeader } from "../../open-sse/nexus/nexusLoopPool.js";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const makePubPeer = (n) => `peer-${n.toString(16).padStart(24, "0")}`;

describe("NXR-02: security baseline & 9router selector port", () => {
  it("usageAnalytics and usageStats do not expose raw API keys in byApiKey buckets", () => {
    const ua = fs.readFileSync(path.join(REPO_ROOT, "src/lib/usageAnalytics.ts"), "utf8");
    const us = fs.readFileSync(path.join(REPO_ROOT, "src/lib/usage/usageStats.ts"), "utf8");
    assert.ok(ua.includes("getApiKeyAnalyticsKey(entry.apiKeyId, entry.apiKeyName)"));
    assert.ok(us.includes("getApiKeyStatsKey(apiKeyId, apiKeyName)"));
  });

  it("package.json keeps CVE-2026-119375 SQLite fixes", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    assert.equal(pkg.name, "nexus-router");
    assert.equal(pkg.bin["nexus-router"], "bin/nexus-router.mjs");
    assert.match(pkg.dependencies["sql.js"], /^\^1\.(1[7-9]|[2-9]\d)\./);
    assert.match(pkg.optionalDependencies["better-sqlite3"], /^\^(13\.[2-9]|1[4-9]\.)/);
  });

  it("parses selectors safely and blocks header injection / insecure remote HTTP", () => {
    const r = resolveNexusP2pRequest("qwen2.5:7b#tier=apex,engine=nexus-native,trust=trusted", {});
    assert.equal(r.model, "qwen2.5:7b");
    assert.equal(r.headers["X-P2P-Cluster"], "apex");
    assert.equal(r.headers["X-P2P-Engine-Policy"], "nexus-native");
    assert.equal(r.headers["X-P2P-Trust"], "trusted");

    assert.throws(() => parseSelector("tier=apex\r\nX-Evil:1"), NexusP2pSelectorError);
    assert.throws(() => resolveNexusP2pBaseUrl("http://remote.example.com:8080"), NexusP2pSelectorError);
    assert.throws(() => resolveNexusP2pBaseUrl("file:///etc/passwd"), NexusP2pSelectorError);
    assert.equal(resolveNexusP2pBaseUrl("http://127.0.0.1:8080/v1/"), "http://127.0.0.1:8080");
    assert.equal(resolveNexusP2pBaseUrl("https://gw.example.org/"), "https://gw.example.org");
  });
});

describe("NXR-03: deduplicated catalog & generalized routes", () => {
  it("collapses 50 peers serving 1 model into a single catalog row with accurate counts and ranges", () => {
    const data = [];
    for (let i = 1; i <= 50; i++) {
      data.push({
        id: "qwen2.5:7b",
        p2p: {
          peer_id: makePubPeer(i),
          tier: i <= 20 ? "edge" : i <= 40 ? "mid" : "apex",
          engine: i % 2 === 0 ? "nexus-native" : "ollama",
          trust: i <= 10 ? "trusted" : "public",
          price_micro_usd: i <= 25 ? 0 : i * 10,
          score: 50 + i,
          licence: "Apache-2.0",
        },
      });
    }
    const blocked = new Set([makePubPeer(1), makePubPeer(2), makePubPeer(3)]);
    const catalog = deduplicateNexusCatalog(
      { data },
      { combosPayload: { data: [{ id: "combo:fast", models: 4 }] }, blockedPeerIds: blocked }
    );
    const modelRows = catalog.filter((r) => !r.virtual);
    assert.equal(modelRows.length, 1);
    assert.equal(modelRows[0].id, "nexus/qwen2.5:7b");
    assert.deepEqual(modelRows[0].nexus, {
      peer_count: 50,
      eligible_peer_count: 47,
      blocked_peer_count: 3,
      tiers: ["apex", "edge", "mid"],
      engines: ["nexus-native", "ollama"],
      trust_levels: ["public", "trusted"],
      price_micro_usd_range: { min: 0, max: 500 },
      score_range: { min: 51, max: 100 },
      licence_summary: "Apache-2.0",
    });

    assert.equal(GENERALIZED_ROUTES.length, 7);
    const auto = resolveGeneralizedRoute("nexus/auto");
    assert.equal(auto.model, "auto");
    assert.equal(auto.headers["X-P2P-Engine-Policy"], "auto");
    const apex = resolveGeneralizedRoute("nexus/tier/apex");
    assert.equal(apex.headers["X-P2P-Cluster"], "apex");
  });
});

describe("NXR-04: range-based combo builder & fallback", () => {
  it("filters by tier, free-only price cap, score floor, and trust level", () => {
    const catalog = [
      {
        id: "nexus/free-small",
        nexus: {
          eligible_peer_count: 5,
          tiers: ["edge"],
          engines: ["ollama"],
          trust_levels: ["public"],
          price_micro_usd_range: { min: 0, max: 0 },
          score_range: { min: 60, max: 72 },
        },
      },
      {
        id: "nexus/paid-apex",
        nexus: {
          eligible_peer_count: 2,
          tiers: ["apex"],
          engines: ["nexus-native"],
          trust_levels: ["trusted"],
          price_micro_usd_range: { min: 200, max: 500 },
          score_range: { min: 82, max: 94 },
        },
      },
    ];
    assert.deepEqual(
      filterCatalogByRangeRule(catalog, { max_price_micro_usd: 0 }).map((r) => r.id),
      ["nexus/free-small"]
    );
    assert.deepEqual(
      filterCatalogByRangeRule(catalog, { min_score_floor: 85, trust_min: "trusted" }).map((r) => r.id),
      ["nexus/paid-apex"]
    );
    assert.throws(() => validateRangeComboRule({ max_price_micro_usd: -5 }));
    assert.equal(shouldFallbackToNetwork(429), true);
    assert.equal(shouldFallbackToNetwork(402), true);
    assert.equal(shouldFallbackToNetwork(400), false);
  });
});

describe("NXR-06: tenant-scoped peer moderation & NXR-05 header", () => {
  it("persists atomically, isolates tenants, caps X-P2P-Exclude-Peers to 64 hashed IDs, and guards admin quarantine", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nxr-mod-"));
    const fp = path.join(dir, "moderation.json");
    try {
      const store = new PeerModerationStore({ filePath: fp });
      const adminNode = "a".repeat(40);
      store.block("tenant-a", adminNode);
      for (let i = 1; i <= 70; i++) store.block("tenant-a", makePubPeer(i));
      // Tenant B stays completely isolated (CWE-639).
      assert.equal(store.isBlocked("tenant-b", makePubPeer(1)), false);
      assert.equal(store.buildExcludePeersHeader("tenant-b"), "");
      // Header emits ONLY public hashed IDs (never raw 40-hex admin IDs), capped at 64.
      const hdr = store.buildExcludePeersHeader("tenant-a");
      const parts = hdr.split(",");
      assert.equal(parts.length, MAX_EXCLUDE_HEADER_IDS);
      assert.ok(parts.every((id) => /^peer-[0-9a-f]{24}$/.test(id)));
      assert.throws(() => store.assertExplicitPeerAllowed("tenant-a", makePubPeer(1)), PeerModerationError);
      // Persistence round-trip.
      const reloaded = new PeerModerationStore({ filePath: fp });
      assert.equal(reloaded.isBlocked("tenant-a", makePubPeer(1)), true);
      reloaded.unblock("tenant-a", makePubPeer(1));
      assert.equal(reloaded.isBlocked("tenant-a", makePubPeer(1)), false);
      // Admin quarantine strictly refuses non-admin callers.
      assert.throws(() => buildAdminQuarantineRequest({ peerId: adminNode, state: "quarantined", isAdmin: false }), PeerModerationError);
      const req = buildAdminQuarantineRequest({ peerId: adminNode, state: "quarantined", isAdmin: true });
      assert.equal(req.path, "/v1/admin/nodes/state");
      assert.deepEqual(req.body, { peer_id: adminNode, state: "quarantined" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("NXR-07: loopback HTTP proxy, non-loopback auth refusal & client presets", () => {
  it("refuses non-loopback bind without apiKey (CWE-306)", () => {
    assert.throws(() => createNexusRouterServer({ host: "0.0.0.0", gatewayUrl: "http://127.0.0.1:8080" }));
  });

  it("deduplicates /v1/models, enforces auth, applies peer block & X-P2P-Exclude-Peers, and serves presets", async () => {
    let seenHeaders = null;
    let seenBody = null;
    const mockFetch = async (url, init) => {
      const u = new URL(url);
      if (u.pathname === "/v1/models") {
        return new Response(JSON.stringify({
          data: [
            { id: "coder-7b", p2p: { peer_id: makePubPeer(1), tier: "mid", engine: "ollama", price_micro_usd: 0, score: 80 } },
            { id: "coder-7b", p2p: { peer_id: makePubPeer(2), tier: "mid", engine: "nexus-native", price_micro_usd: 100, score: 88 } },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.pathname === "/v1/combos") {
        return new Response(JSON.stringify({ data: [{ id: "combo:auto", models: 2 }] }), { status: 200 });
      }
      if (u.pathname === "/v1/peers/capabilities") {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (u.pathname === "/v1/chat/completions") {
        seenHeaders = init.headers;
        seenBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ id: "cmpl-1", choices: [{ message: { role: "assistant", content: "hi" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    };

    const server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      apiKey: "router-secret-test-key",
      gatewayUrl: "http://127.0.0.1:8080",
      fetchImpl: mockFetch,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    try {
      const req = (p, method = "GET", body = null, token = "router-secret-test-key", extra = {}) =>
        new Promise((resolve, reject) => {
          const r = http.request(`${base}${p}`, {
            method,
            headers: {
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              ...(body ? { "Content-Type": "application/json" } : {}),
              ...extra,
            },
          }, (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text || "{}") }));
          });
          r.on("error", reject);
          if (body) r.write(JSON.stringify(body));
          r.end();
        });

      assert.equal((await req("/health", "GET", null, "")).status, 200);
      assert.equal((await req("/v1/models", "GET", null, "")).status, 401);

      await req("/v1/peers/block", "POST", { peer_id: makePubPeer(1) });
      const models = await req("/v1/models");
      assert.equal(models.status, 200);
      const coder = models.json.data.find((x) => x.id === "nexus/coder-7b");
      assert.equal(coder.nexus.peer_count, 2);
      assert.equal(coder.nexus.blocked_peer_count, 1);
      assert.equal(coder.nexus.eligible_peer_count, 1);

      const blockedDirect = await req("/v1/chat/completions", "POST", { model: "nexus/auto", messages: [] }, "router-secret-test-key", { "X-P2P-Peer": makePubPeer(1) });
      assert.equal(blockedDirect.status, 403);

      const chat = await req("/v1/chat/completions", "POST", { model: "nexus/tier/apex", messages: [{ role: "user", content: "hi" }] });
      assert.equal(chat.status, 200);
      assert.equal(seenBody.model, "auto");
      assert.equal(seenHeaders["X-P2P-Cluster"], "apex");
      assert.equal(seenHeaders["X-P2P-Exclude-Peers"], makePubPeer(1));

      const presets = buildClientPresets(base);
      for (const name of ["hermes", "openclaw", "opencode", "claudeCode", "cursor", "cline", "nexusDesktop"]) {
        assert.ok(presets[name], `missing preset ${name}`);
      }

      // Pin & deprioritize endpoints work cleanly and malformed JSON returns 400.
      const pinRes = await req("/v1/peers/pin", "POST", { peer_id: makePubPeer(2) });
      assert.equal(pinRes.status, 200);
      assert.ok(pinRes.json.moderation.pinned.includes(makePubPeer(2)));

      const deprioRes = await req("/v1/peers/deprioritize", "POST", { peer_id: makePubPeer(3) });
      assert.equal(deprioRes.status, 200);
      assert.ok(deprioRes.json.moderation.deprioritized.includes(makePubPeer(3)));

      const badJsonStatus = await new Promise((resolve, reject) => {
        const r = http.request(`${base}/v1/combos/filter`, {
          method: "POST",
          headers: { Authorization: "Bearer router-secret-test-key", "Content-Type": "application/json" },
        }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
        r.on("error", reject);
        r.write("{not-json");
        r.end();
      });
      assert.equal(badJsonStatus, 400);

      // Range combo filter returns only free-tier-matching rows when max_price_micro_usd = 0.
      const freeFilter = await req("/v1/combos/filter", "POST", { max_price_micro_usd: 0 });
      assert.equal(freeFilter.status, 200);
      assert.ok(freeFilter.json.matches.some((x) => x.id === "nexus/coder-7b"));
      const paidFilter = await req("/v1/combos/filter", "POST", { min_score_floor: 999 });
      assert.equal(paidFilter.status, 200);
      assert.equal(paidFilter.json.count, 0);

      // Built-in standalone Web Dashboard (GET /, /ui, /ui/app.js) with strict CSP & zero innerHTML.
      const rawGet = (p) =>
        new Promise((resolve, reject) => {
          http.get(`${base}${p}`, (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
          }).on("error", reject);
        });
      for (const p of ["/", "/ui", "/ui/app.js"]) {
        const page = await rawGet(p);
        assert.equal(page.status, 200, `${p} must return 200`);
        assert.match(page.headers["content-security-policy"] || "", /default-src 'self'/);
        assert.equal(page.headers["x-content-type-options"], "nosniff");
        assert.ok(!/\.innerHTML\s*=/.test(page.text), `${p} must never assign innerHTML`);
        assert.ok(!/dangerouslySetInnerHTML/.test(page.text), `${p} must never use dangerouslySetInnerHTML`);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("NXR-08: OmniRoute + 9Router + NEXUS visual dashboard parity", () => {
  it("keeps all 57 OmniRoute pages plus 4 NEXUS/9Router pages (61 total) with safe rendering", () => {
    const dashRoot = path.join(REPO_ROOT, "src/app/(dashboard)/dashboard");
    const dirs = fs.readdirSync(dashRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    assert.ok(dirs.length >= 61, `expected >= 61 dashboard dirs, found ${dirs.length}`);
    for (const reqDir of ["nexus-models", "network-peers", "network-wallet", "pxpipe", "playground", "combos", "providers", "logs", "system", "compression"]) {
      assert.ok(dirs.includes(reqDir), `missing dashboard route ${reqDir}`);
    }
    const checkSafeFiles = [
      "src/app/(dashboard)/dashboard/nexus-models/page.tsx",
      "src/app/(dashboard)/dashboard/network-peers/page.tsx",
      "src/app/(dashboard)/dashboard/network-wallet/page.tsx",
      "src/app/(dashboard)/dashboard/pxpipe/page.tsx",
      "src/shared/components/NexusP2pAuthModal.tsx",
    ];
    for (const rel of checkSafeFiles) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.ok(!src.includes("dangerouslySetInnerHTML"), `${rel} must not use dangerouslySetInnerHTML`);
      assert.ok(!/\.innerHTML\s*=/.test(src), `${rel} must not assign innerHTML`);
    }
    const authModal = fs.readFileSync(path.join(REPO_ROOT, "src/shared/components/NexusP2pAuthModal.tsx"), "utf8");
    assert.ok(authModal.includes("popup.opener = null"), "NexusP2pAuthModal must clear popup.opener (CWE-1022)");
    const keyRoute = fs.readFileSync(path.join(REPO_ROOT, "src/app/api/network-wallet/key/route.ts"), "utf8");
    assert.ok(keyRoute.includes("isLoopbackRequest"), "wallet key route must restrict access to loopback");
    const sections = fs.readFileSync(path.join(REPO_ROOT, "src/shared/constants/sidebarVisibility/sections.ts"), "utf8");
    for (const id of ["nexus-p2p", "nexus-models", "network-peers", "network-wallet", "pxpipe"]) {
      assert.ok(sections.includes(`"${id}"`), `sidebar sections missing ${id}`);
    }

    // 3-way view mode switcher (Hybrid default / OmniRoute / 9Router) + Dual Theme toggle
    const viewConst = fs.readFileSync(path.join(REPO_ROOT, "src/shared/constants/nexusViewMode.ts"), "utf8");
    assert.ok(viewConst.includes('DEFAULT_NEXUS_VIEW_MODE: NexusViewMode = "hybrid"'));
    for (const mode of ['"hybrid"', '"omniroute"', '"9router"']) {
      assert.ok(viewConst.includes(mode), `nexusViewMode missing ${mode}`);
    }
    const viewCss = fs.readFileSync(path.join(REPO_ROOT, "src/app/nexus-views.css"), "utf8");
    assert.ok(viewCss.includes("#e56a4a"), "9Router view CSS must carry terracotta #e56a4a");
    assert.ok(viewCss.includes("#fdfaf6"), "9Router light view CSS must carry cream #fdfaf6");
    assert.ok(viewCss.includes("#1a1a1a"), "9Router dark view CSS must carry charcoal #1a1a1a");
    const globalsCss = fs.readFileSync(path.join(REPO_ROOT, "src/app/globals.css"), "utf8");
    assert.ok(globalsCss.includes('@import "./nexus-views.css";'));
    const header = fs.readFileSync(path.join(REPO_ROOT, "src/shared/components/Header.tsx"), "utf8");
    assert.ok(header.includes("NexusViewModeSwitch") && header.includes("ThemeToggle"));
    const shell = fs.readFileSync(path.join(REPO_ROOT, "src/shared/components/layouts/DashboardShell.tsx"), "utf8");
    assert.ok(shell.includes("NexusRestoredBar"));
    const standaloneUi = fs.readFileSync(path.join(REPO_ROOT, "open-sse/nexus/nexusDashboardUi.js"), "utf8");
    assert.ok(standaloneUi.includes('id="viewSwitch"') && standaloneUi.includes('id="themeSwitch"') && standaloneUi.includes("#e56a4a"));
  });
});

describe("NXR-09: Signed manifest verification and off-hours burst alerts", () => {
  it("verifies detached Ed25519 pack manifests and rejects tampered bytes", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const rawKeyHex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
    const manifest = '{"schema":"nexus.custom-domain-packs.v1","packs":[]}';
    const sigHex = crypto
      .sign(null, Buffer.from(PACK_SIGNATURE_DOMAIN + manifest, "utf8"), privateKey)
      .toString("hex");

    assert.deepEqual(verifyPackManifestSignature(manifest, rawKeyHex, sigHex), {
      ok: true,
      reason: "signature_valid",
    });
    assert.equal(verifyPackManifestSignature(manifest + " ", rawKeyHex, sigHex).ok, false);
    assert.equal(verifyPackManifestSignature(manifest, "bad-key", sigHex).ok, false);
  });

  it("triggers lower burst threshold during UTC holidays/off-hours and serves HTTP routes", async () => {
    const mon = new OffHoursBurstMonitor({
      windowMs: 60_000,
      normalBurst: 10,
      offHoursBurst: 3,
      holidayDatesUtc: ["2026-12-25"],
    });
    const holidayMs = Date.parse("2026-12-25T14:00:00Z");
    assert.equal(mon.record("key-abc", "/v1/chat/completions", holidayMs), null);
    assert.equal(mon.record("key-abc", "/v1/chat/completions", holidayMs), null);
    const alert = mon.record("key-abc", "/v1/chat/completions", holidayMs);
    assert.ok(alert && alert.code === "OFF_HOURS_BURST_ALERT" && alert.off_hours === true);
    assert.equal(mon.recentAlerts("key-other").length, 0);

    const server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      gatewayUrl: "http://127.0.0.1:19999",
      burstMonitor: mon,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const rawKeyHex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
      const manifest = '{"schema":"nexus.custom-domain-packs.v1","packs":[]}';
      const sigHex = crypto
        .sign(null, Buffer.from(PACK_SIGNATURE_DOMAIN + manifest, "utf8"), privateKey)
        .toString("hex");
      const post = (p, body) =>
        new Promise((resolve, reject) => {
          const data = JSON.stringify(body);
          const req = http.request(
            `http://127.0.0.1:${port}${p}`,
            { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } },
            (res) => {
              let text = "";
              res.on("data", (c) => (text += c));
              res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
            },
          );
          req.on("error", reject);
          req.end(data);
        });
      const okVer = await post("/v1/security/verify-manifest", {
        manifest_raw: manifest,
        public_key_hex: rawKeyHex,
        signature_hex: sigHex,
      });
      assert.equal(okVer.status, 200);
      assert.equal(okVer.json.ok, true);
      const badVer = await post("/v1/security/verify-manifest", {
        manifest_raw: manifest + "x",
        public_key_hex: rawKeyHex,
        signature_hex: sigHex,
      });
      assert.equal(badVer.status, 422);
      assert.equal(badVer.json.ok, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("NXR-10: Dual-loop routing presets and eval-cache keys", () => {
  it("exposes inner-loop/architect/hybrid presets and isolates tenant eval-cache keys", () => {
    const presets = listToolLoopPresets();
    assert.equal(presets.length, 3);
    assert.equal(presets.find((p) => p.id === "inner-loop-fast").release_gate_eligible, false);
    assert.equal(presets.find((p) => p.id === "architect-review").release_gate_eligible, true);
    const k1 = computeEvalCacheKey("key-a", "nexus/auto", "hi");
    const k2 = computeEvalCacheKey("key-b", "nexus/auto", "hi");
    assert.equal(k1.length, 64);
    assert.notEqual(k1, k2);
  });
});

describe("NXR-11: Cross-model hostile review presets, budget header & SmolSwarm roles", () => {
  it("blocks same-family self-grading and enforces bounded run budget headers", () => {
    const presets = listReviewComboPresets();
    assert.equal(presets.length, 3);
    assert.ok(presets.every((p) => p.requires_distinct_family && p.one_way_door_human_required));
    assert.equal(listSmolSwarmRoles().filter((r) => r.requires_independent_actor).length, 2);
    assert.equal(validateCrossFamilyReview("qwen", "qwen").ok, false);
    assert.equal(validateCrossFamilyReview("qwen", "claude").ok, true);
    assert.equal(parseRunBudgetHeader("12.50").micro_usd, 12_500_000);
    assert.equal(parseRunBudgetHeader("0").ok, false);
    assert.equal(parseRunBudgetHeader("999").ok, false);
    assert.equal(parseRunBudgetHeader("abc").ok, false);
    assert.equal(parseRunBudgetHeader("").micro_usd, null);
  });
});

describe("NXR-12: Dory 2.0 loop-count k-pool isolation & Möbius impedance", () => {
  it("isolates loop k in 1..4 and maps normalized fetch/compute ratio onto unit disk", () => {
    assert.equal(parseLoopPoolHeader("2").pool_tag, "loop-k-2");
    assert.equal(parseLoopPoolHeader("5").ok, false);
    assert.equal(parseLoopPoolHeader("").pool_tag, null);
    const matched = computeMobiusImpedance(10, 10);
    assert.equal(matched.abs_gamma, 0);
    assert.equal(matched.status, "matched");
    const stalled = computeMobiusImpedance(100, 5);
    assert.equal(stalled.status, "stalled_mismatch");
  });
});

describe("NXR-15: Black-Hole Whitepaper v3 planning HTTP routes", () => {
  it("enforces auth, 16 KiB body cap, RS(8,4)/roofline estimation, 300/30 load-balance plan, and 400 on bad input", async () => {
    const server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      apiKey: "nxr15-secret-key",
      gatewayUrl: "http://127.0.0.1:19999",
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const postRaw = (p, rawBody, token = "nxr15-secret-key") =>
      new Promise((resolve, reject) => {
        const headers = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        headers["Content-Length"] = Buffer.byteLength(rawBody);
        const r = http.request(`http://127.0.0.1:${port}${p}`, { method: "POST", headers }, (res) => {
          let text = "";
          res.on("data", (c) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text || "{}") }));
        });
        r.on("error", reject);
        r.end(rawBody);
      });
    const post = (p, body, token = "nxr15-secret-key") => postRaw(p, JSON.stringify(body), token);

    try {
      // Unauthenticated callers must get 401 when apiKey is configured.
      assert.equal((await post("/v1/nexus/storage-estimate", { baseGB: 510 }, "")).status, 401);
      assert.equal((await post("/v1/nexus/load-balance/plan", { downMbps: 300, upMbps: 30 }, "")).status, 401);
      assert.equal((await post("/v1/nexus/storage-estimate", { baseGB: 510 }, "wrong-key")).status, 401);

      // Valid RS(8,4) storage estimate (without and with roofline).
      const rsOnly = await post("/v1/nexus/storage-estimate", {
        baseGB: 510,
        deltasCount: 9,
        deltaGB: 2,
        kvSessions: 100,
        kvPerSessionGB: 11,
        kvDedupEta: 0.6,
        dataShards: 8,
        parityShards: 4,
        peerCount: 1000,
      });
      assert.equal(rsOnly.status, 200);
      assert.equal(rsOnly.json.ok, true);
      assert.equal(rsOnly.json.storage.logical_gb, 1188);
      assert.equal(rsOnly.json.storage.rs_network_gb, 1782);
      assert.equal(rsOnly.json.storage.rs_gb_per_peer, 1.782);
      assert.equal(rsOnly.json.roofline, undefined);

      const rsRoof = await post("/v1/nexus/storage-estimate", {
        baseGB: 510,
        dataShards: 8,
        parityShards: 4,
        peakGflops: 50000,
        memBandwidthGBs: 360,
        arithmeticIntensity: 2,
        activeBytesGB: 2.2,
      });
      assert.equal(rsRoof.status, 200);
      assert.equal(rsRoof.json.roofline.bottleneck, "memory_bandwidth");
      assert.ok(rsRoof.json.roofline.decode_tok_s_ceiling > 160 && rsRoof.json.roofline.decode_tok_s_ceiling < 170);

      // Valid 300/30 Mbps load-balance plan (network-only, plus queue + peers).
      const netOnly = await post("/v1/nexus/load-balance/plan", { downMbps: 300, upMbps: 30 });
      assert.equal(netOnly.status, 200);
      assert.equal(netOnly.json.ok, true);
      assert.equal(netOnly.json.network.tier, "consumer_asymmetric");
      assert.equal(netOnly.json.network.maxSafeUplinkMbps, 15);
      assert.equal(netOnly.json.network.allowMonolithicMirror, false);
      assert.equal(netOnly.json.queue, undefined);
      assert.equal(netOnly.json.selected_peer, undefined);

      const fullPlan = await post("/v1/nexus/load-balance/plan", {
        downMbps: 300,
        upMbps: 30,
        arrivalRatePerSec: 8,
        serviceRatePerSec: 2,
        concurrency: 5,
        peers: [
          { peer_id: "sat", saturated: true, inFlight: 0, ewmaMs: 1 },
          { peer_id: "pkl", serialization_safety: "pickle", inFlight: 0, ewmaMs: 1 },
          { peer_id: "safe", inFlight: 1, ewmaMs: 25 },
        ],
      });
      assert.equal(fullPlan.status, 200);
      assert.equal(fullPlan.json.queue.rho, 0.8);
      assert.equal(fullPlan.json.queue.saturated, true);
      assert.equal(fullPlan.json.queue.stable, true);
      assert.equal(fullPlan.json.selected_peer.peer_id, "safe");

      const noEligible = await post("/v1/nexus/load-balance/plan", {
        downMbps: 300,
        upMbps: 30,
        peers: [{ peer_id: "blk", blocked: true }],
      });
      assert.equal(noEligible.status, 200);
      assert.equal(noEligible.json.selected_peer, null);

      // Invalid inputs return 400 (RangeError, TypeError, malformed/non-object JSON, partial optional groups).
      assert.equal((await post("/v1/nexus/storage-estimate", { baseGB: -1 })).status, 400);
      assert.equal((await post("/v1/nexus/storage-estimate", { baseGB: 510, dataShards: 0 })).status, 400);
      assert.equal((await post("/v1/nexus/storage-estimate", { baseGB: 510, peakGflops: 50000 })).status, 400);
      assert.equal((await postRaw("/v1/nexus/storage-estimate", "{bad-json")).status, 400);
      assert.equal((await postRaw("/v1/nexus/storage-estimate", "[]")).status, 400);

      assert.equal((await post("/v1/nexus/load-balance/plan", { downMbps: 0, upMbps: 30 })).status, 400);
      assert.equal((await post("/v1/nexus/load-balance/plan", { downMbps: 300, upMbps: 30, concurrency: 0 })).status, 400);
      assert.equal((await post("/v1/nexus/load-balance/plan", { downMbps: 300, upMbps: 30, arrivalRatePerSec: 1 })).status, 400);
      assert.equal((await post("/v1/nexus/load-balance/plan", { downMbps: 300, upMbps: 30, peers: "bad" })).status, 400);
      assert.equal((await postRaw("/v1/nexus/load-balance/plan", "null")).status, 400);

      // Bodies exceeding 16 KiB cap return 413.
      const oversize = JSON.stringify({ baseGB: 510, pad: "x".repeat(17 * 1024) });
      assert.equal((await postRaw("/v1/nexus/storage-estimate", oversize)).status, 413);
      assert.equal((await postRaw("/v1/nexus/load-balance/plan", oversize)).status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("NXR-19: Whitepaper v5/v6 self-cost & fair-economics HTTP routes", () => {
  it("enforces auth, 16 KiB cap, stock/flow self-cost + MTTDL, corridor/HHI/trajectory, and 400 on bad input", async () => {
    const server = createNexusRouterServer({
      host: "127.0.0.1",
      port: 0,
      apiKey: "nxr19-secret-key",
      gatewayUrl: "http://127.0.0.1:19999",
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const postRaw = (p, rawBody, token = "nxr19-secret-key") =>
      new Promise((resolve, reject) => {
        const headers = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        headers["Content-Length"] = Buffer.byteLength(rawBody);
        const r = http.request(`http://127.0.0.1:${port}${p}`, { method: "POST", headers }, (res) => {
          let text = "";
          res.on("data", (c) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text || "{}") }));
        });
        r.on("error", reject);
        r.end(rawBody);
      });
    const post = (p, body, token = "nxr19-secret-key") => postRaw(p, JSON.stringify(body), token);

    try {
      assert.equal((await post("/v1/nexus/self-cost", { modelSizeGB: 510, peerCount: 1000 }, "")).status, 401);
      assert.equal((await post("/v1/nexus/fair-economics", { shares: [1, 1, 1, 1] }, "")).status, 401);

      const sc = await post("/v1/nexus/self-cost", {
        modelSizeGB: 510,
        peerCount: 1000,
        horizonDays: 30,
        mttdl: { mttfDays: 365, mttrDays: 1, dataShards: 8, parityShards: 4, stripeCount: 1000 },
      });
      assert.equal(sc.status, 200);
      assert.equal(sc.json.ok, true);
      assert.equal(sc.json.self_cost.isNetStorageWin, true);
      assert.ok(sc.json.self_cost.cumulativeNetGB > sc.json.self_cost.stockGB);
      assert.equal(sc.json.mttdl.pass1Year, true);

      const fe = await post("/v1/nexus/fair-economics", {
        unit_cost: {
          capexUSD: 2000,
          totalWatts: 400,
          electricityUSDPerKWh: 0.15,
          tokensPerSec: 120,
        },
        corridor: {
          priceUSDPer1M: 0.45,
          protocolTakeRate: 0.05,
          overageMultiplier: 1.0,
          alwaysFreeCoreAvailable: true,
        },
        trajectory: { initialUsers: 1000, priceFairRatio: 1.0 },
        shares: [25, 25, 25, 25],
      });
      assert.equal(fe.status, 200);
      assert.equal(fe.json.ok, true);
      assert.equal(typeof fe.json.unit_cost.unitCostUSDPer1M, "number");
      assert.equal(fe.json.concentration.status, "critical_concentration");
      assert.equal(fe.json.trajectory.status, "healthy_growth");
      assert.equal(typeof fe.json.corridor.inViableCorridor, "boolean");

      assert.equal((await post("/v1/nexus/self-cost", { modelSizeGB: 0, peerCount: 10 })).status, 400);
      assert.equal((await post("/v1/nexus/fair-economics", {})).status, 400);
      assert.equal((await post("/v1/nexus/fair-economics", { shares: [] })).status, 400);
      assert.equal((await post("/v1/nexus/fair-economics", { corridor: "bad" })).status, 400);

      const oversize = JSON.stringify({ modelSizeGB: 510, peerCount: 1000, pad: "x".repeat(17 * 1024) });
      assert.equal((await postRaw("/v1/nexus/self-cost", oversize)).status, 413);
      assert.equal((await postRaw("/v1/nexus/fair-economics", oversize)).status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
