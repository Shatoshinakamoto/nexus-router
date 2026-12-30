/**
 * nexusDashboardUi.js — Built-in zero-dependency visual Web Dashboard for `nexus-router start`.
 *
 * Gives CLI users (`npm install -g ... && nexus-router start`) an immediate visual interface at
 * http://127.0.0.1:20128/ with ZERO Next.js build required, featuring:
 *   - 3-way Layout / Appearance Switch: Hybrid (Universal, default) | OmniRoute | 9Router (#e56a4a).
 *   - Dual Theme Switch: Dark | Light (persisted in localStorage independently of layout style).
 *   - Restored 9Router Quick Strip (visible in Hybrid & 9Router modes, hidden in pure OmniRoute mode).
 *   - 5 live tabs: Models & Tiers, Range Combos, Peers & Moderation, Network Wallet, Client Presets & CLI.
 *
 * Security controls (CWE-79, CWE-1021, CWE-306):
 *   - Strict CSP (`default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'`).
 *   - All API data rendered via DOM `createElement` + `textContent` ONLY (zero raw HTML sinks).
 *   - Bearer API key (when required) is held in memory only (optional password input, never persisted).
 */

export const DASHBOARD_CSP =
  "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en" data-theme="dark" data-view="hybrid">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>NEXUS Router — OmniRoute + 9Router Hybrid Dashboard</title>
<style>
  /* OmniRoute / Hybrid Dark (default) */
  :root, html[data-theme="dark"] {
    --bg: #0b0f17;
    --panel: #131a26;
    --panel-alt: #0e1420;
    --border: #253147;
    --text: #e6edf7;
    --muted: #93a4bd;
    --accent: #38bdf8;
    --accent-bg: #0369a1;
    --ok: #34d399;
    --warn: #fbbf24;
    --danger: #f87171;
    --radius: 10px;
  }
  /* OmniRoute / Hybrid Light */
  html[data-theme="light"] {
    --bg: #f5f7fb;
    --panel: #ffffff;
    --panel-alt: #edf1f7;
    --border: #d5deea;
    --text: #0f172a;
    --muted: #475569;
    --accent: #0284c7;
    --accent-bg: #0284c7;
    --ok: #047857;
    --warn: #b45309;
    --danger: #b91c1c;
    --radius: 10px;
  }
  /* 9Router Warm Terracotta Dark (#1a1a1a charcoal + #e56a4a brand) */
  html[data-view="9router"][data-theme="dark"] {
    --bg: #1a1a1a;
    --panel: #262626;
    --panel-alt: #1f1f1e;
    --border: rgba(255, 255, 255, 0.11);
    --text: #ededed;
    --muted: #9ca3af;
    --accent: #e56a4a;
    --accent-bg: #e56a4a;
    --ok: #22c55e;
    --warn: #fbbf24;
    --danger: #f87171;
    --radius: 14px;
  }
  /* 9Router Warm Terracotta Light (#FDFAF6 cream + #e56a4a brand) */
  html[data-view="9router"][data-theme="light"] {
    --bg: #fdfaf6;
    --panel: #ffffff;
    --panel-alt: #f4f1ec;
    --border: rgba(15, 23, 42, 0.1);
    --text: #0a0a0a;
    --muted: #6b7280;
    --accent: #e56a4a;
    --accent-bg: #e56a4a;
    --ok: #047857;
    --warn: #b45309;
    --danger: #b91c1c;
    --radius: 14px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: var(--bg); color: var(--text); }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; background: var(--panel); border-bottom: 1px solid var(--border); }
  .brand { font-weight: 700; font-size: 16px; letter-spacing: 0.01em; }
  .sub { color: var(--muted); font-size: 12px; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .seg { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel-alt); }
  .seg button { border: none; border-radius: 6px; padding: 4px 9px; font-size: 11px; background: transparent; color: var(--muted); }
  .seg button.active { background: var(--accent-bg); color: #ffffff; font-weight: 600; }
  input, select, button { font: inherit; color: var(--text); background: var(--panel-alt); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; }
  button { cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent-bg); border-color: var(--accent); color: #ffffff; }
  button.danger { border-color: rgba(248, 113, 113, 0.5); color: var(--danger); }
  .restored-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 20px; background: var(--panel-alt); border-bottom: 1px solid var(--border); font-size: 11px; }
  html[data-view="omniroute"] .restored-bar { display: none; }
  .restored-label { color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; margin-right: 4px; }
  .chip { padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--panel); color: var(--text); }
  .chip.active { border-color: var(--accent); color: var(--accent); }
  nav#tabs { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 20px 0; border-bottom: 1px solid var(--border); background: var(--panel-alt); }
  nav#tabs button { border-bottom: 2px solid transparent; border-radius: 6px 6px 0 0; background: transparent; }
  nav#tabs button.active { border-bottom-color: var(--accent); color: var(--accent); font-weight: 600; }
  main { max-width: 1180px; margin: 0 auto; padding: 20px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; margin-bottom: 16px; }
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; border: 1px solid var(--border); color: var(--accent); margin-right: 4px; margin-bottom: 2px; }
  pre { background: var(--panel-alt); border: 1px solid var(--border); border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 12px; color: var(--text); }
  .status { font-size: 12px; color: var(--muted); margin-bottom: 10px; }
  .hidden { display: none; }
</style>
</head>
<body>
<header>
  <div>
    <div class="brand">NEXUS Router</div>
    <div class="sub" id="modeSubtitle">Hybrid Universal View · OmniRoute (3.8.57) base + 9Router (0.6.3) restored · Always-Free Core</div>
  </div>
  <div class="controls">
    <div class="seg" role="group" aria-label="Layout view style" id="viewSwitch">
      <button type="button" data-view="hybrid" class="active">Hybrid</button>
      <button type="button" data-view="omniroute">OmniRoute</button>
      <button type="button" data-view="9router">9Router</button>
    </div>
    <div class="seg" role="group" aria-label="Color theme" id="themeSwitch">
      <button type="button" data-theme="dark" class="active">Dark</button>
      <button type="button" data-theme="light">Light</button>
    </div>
    <input id="apiKeyInput" type="password" placeholder="Optional Router Bearer Key" />
    <button id="refreshBtn" class="primary" type="button">Refresh</button>
  </div>
</header>
<div class="restored-bar" id="restoredBar">
  <span class="restored-label" id="restoredLabel">Hybrid · 9Router Restored</span>
  <span class="chip">Basic Chat → /dashboard/playground</span>
  <span class="chip">Token Saver → /dashboard/compression/studio</span>
  <span class="chip">Network Wallet → /dashboard/network-wallet</span>
  <span class="chip">PXPIPE → /dashboard/pxpipe</span>
  <span class="chip">Console Log → /dashboard/logs/console</span>
  <span class="chip">Proxy Pools → /dashboard/system/proxy</span>
  <span class="chip">MITM → /dashboard/system/mitm-proxy</span>
  <span class="chip active">NEXUS Models &amp; Peers (live tabs below)</span>
</div>
<nav id="tabs">
  <button type="button" data-tab="models" class="active">Models &amp; Tiers</button>
  <button type="button" data-tab="combos">Range Combos</button>
  <button type="button" data-tab="peers">Peers &amp; Moderation</button>
  <button type="button" data-tab="wallet">Network Wallet</button>
  <button type="button" data-tab="presets">Client Presets &amp; CLI</button>
</nav>
<main>
  <div id="statusBar" class="status">Loading…</div>

  <section id="tab-models">
    <div class="card">
      <h3>Generalized Routes (Zero-Config Defaults)</h3>
      <div id="routeGrid" class="grid"></div>
    </div>
    <div class="card">
      <h3>Deduplicated Model Catalog (1 row per model)</h3>
      <table>
        <thead>
          <tr><th>Model</th><th>Peers</th><th>Tiers</th><th>Engines</th><th>Trust</th><th>Price (µ$)</th><th>Score</th><th>Licence</th></tr>
        </thead>
        <tbody id="modelsBody"></tbody>
      </table>
    </div>
  </section>

  <section id="tab-combos" class="hidden">
    <div class="card">
      <h3>Range-Based Combo Filter</h3>
      <div class="grid">
        <label>Max Price (µUSD, 0 = Free Only)<br /><input id="fMaxPrice" type="number" min="0" placeholder="any" /></label>
        <label>Min Score Floor (NBS-49)<br /><input id="fMinScore" type="number" min="0" max="1000" placeholder="0" /></label>
        <label>Min Eligible Peers<br /><input id="fMinPeers" type="number" min="1" max="500" value="1" /></label>
        <label>Min Trust Level<br />
          <select id="fTrust"><option value="public">public</option><option value="trusted">trusted</option><option value="private">private</option></select>
        </label>
        <label>Engine Policy<br />
          <select id="fEngine">
            <option value="auto">auto</option><option value="ollama">ollama</option><option value="nexus-native">nexus-native</option><option value="nexus-slice">nexus-slice</option>
          </select>
        </label>
      </div>
      <div style="margin-top:12px;"><button id="applyFilterBtn" class="primary" type="button">Filter Catalog</button></div>
    </div>
    <div class="card">
      <h3>Matching Models</h3>
      <ul id="comboMatches"></ul>
    </div>
  </section>

  <section id="tab-peers" class="hidden">
    <div class="card">
      <h3>Consumer Peer Moderation (Tenant-Scoped Local Deny-List)</h3>
      <p class="sub">Blocks apply immediately to your requests and emit <code>X-P2P-Exclude-Peers</code> (max 64 hashed public IDs). Gateway-wide quarantine requires an admin key on the gateway (<code>POST /v1/admin/nodes/state</code>).</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <input id="peerIdInput" placeholder="peer-000000000000000000000001" style="min-width:290px;" />
        <button id="blockPeerBtn" class="danger" type="button">Block</button>
        <button id="unblockPeerBtn" type="button">Unblock</button>
        <button id="pinPeerBtn" type="button">Pin</button>
        <button id="deprioPeerBtn" type="button">Deprioritize</button>
      </div>
      <div class="sub">Active <code>X-P2P-Exclude-Peers</code> header:</div>
      <pre id="excludeHeaderBox">(empty)</pre>
      <div id="moderationSummary" class="grid"></div>
    </div>
    <div class="card">
      <h3>Discovered Online Peers</h3>
      <table>
        <thead><tr><th>Peer ID</th><th>Tier</th><th>Engine</th><th>Trust</th><th>Models</th><th>Action</th></tr></thead>
        <tbody id="peersBody"></tbody>
      </table>
    </div>
  </section>

  <section id="tab-wallet" class="hidden">
    <div class="card">
      <h3>Network Wallet (Optional — Free-Without-Wallet Is Always Default)</h3>
      <p class="sub">Free peer routing works out of the box with no wallet or payment setup. For optional paid x402 / Solana / prepaid session spending rules and key pinning, launch the full Next.js dashboard (<code>npm run dev</code> or <code>npm start</code>) and open <code>/dashboard/network-wallet</code>.</p>
      <pre>max_price_micro_usd: 0   # strictly free peers only
nexus/auto               # zero-config default routing</pre>
    </div>
  </section>

  <section id="tab-presets" class="hidden">
    <div class="card">
      <h3>Global npm CLI Install</h3>
      <pre>npm install -g git+https://github.com/Shatoshinakamoto/nexus-router.git
nexus-router version
nexus-router start --host 127.0.0.1 --port 20128</pre>
      <p class="sub">For the full 61-page OmniRoute + 9Router Next.js dashboard (with the same Hybrid / OmniRoute / 9Router view switcher and Light/Dark theme), clone the repo and run <code>npm install &amp;&amp; npm run dev</code>.</p>
    </div>
    <div class="card">
      <h3>Client Integration Snippets</h3>
      <div id="presetsBox" class="grid"></div>
    </div>
  </section>
</main>
<script src="/ui/app.js"></script>
</body>
</html>
`;

export const DASHBOARD_JS = `"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  let catalog = [];

  const VIEW_SUBTITLES = {
    hybrid: "Hybrid Universal View · OmniRoute (3.8.57) base + 9Router (0.6.3) restored · Always-Free Core",
    omniroute: "OmniRoute View · Clean OmniRoute (3.8.57) style · Always-Free Core",
    "9router": "9Router View · Warm terracotta (#e56a4a) 9Router (0.6.3) palette · Always-Free Core",
  };

  function applyView(mode) {
    const next = VIEW_SUBTITLES[mode] ? mode : "hybrid";
    document.documentElement.setAttribute("data-view", next);
    $("modeSubtitle").textContent = VIEW_SUBTITLES[next];
    $("restoredLabel").textContent = next === "9router" ? "9Router View" : "Hybrid · 9Router Restored";
    document.querySelectorAll("#viewSwitch button").forEach((b) => b.classList.toggle("active", b.dataset.view === next));
    try { localStorage.setItem("nexus-router-view-mode", next); } catch (_) {}
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    document.querySelectorAll("#themeSwitch button").forEach((b) => b.classList.toggle("active", b.dataset.theme === next));
    try { localStorage.setItem("nexus-router-theme", next); } catch (_) {}
  }

  function headers(extra) {
    const h = Object.assign({}, extra || {});
    const k = $("apiKeyInput").value.trim();
    if (k) h["Authorization"] = "Bearer " + k;
    return h;
  }

  async function api(path, opts) {
    const res = await fetch(path, Object.assign({}, opts || {}, { headers: headers(opts && opts.headers) }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data && data.error && data.error.message) || ("HTTP " + res.status));
    return data;
  }

  function setStatus(msg) { $("statusBar").textContent = msg; }

  function renderModels() {
    const rg = $("routeGrid");
    rg.replaceChildren();
    catalog.filter((m) => m.virtual && m.nexus && m.nexus.label).forEach((m) => {
      const c = el("div", "", "card");
      c.appendChild(el("div", m.id, "pill"));
      c.appendChild(el("div", m.nexus.label, "sub"));
      rg.appendChild(c);
    });
    const tb = $("modelsBody");
    tb.replaceChildren();
    const real = catalog.filter((m) => !m.virtual);
    if (!real.length) {
      const tr = el("tr");
      const td = el("td", "No upstream models discovered yet (start nexus-p2p-network gateway and click Refresh).");
      td.colSpan = 8;
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    real.forEach((m) => {
      const nx = m.nexus || {};
      const tr = el("tr");
      tr.appendChild(el("td", m.id));
      const peersText = String(nx.eligible_peer_count || 0) + " / " + String(nx.peer_count || 0) +
        (nx.blocked_peer_count ? " (" + nx.blocked_peer_count + " blocked)" : "");
      tr.appendChild(el("td", peersText));
      tr.appendChild(el("td", (nx.tiers || []).join(", ") || "-"));
      tr.appendChild(el("td", (nx.engines || []).join(", ") || "-"));
      tr.appendChild(el("td", (nx.trust_levels || []).join(", ") || "-"));
      const pr = nx.price_micro_usd_range;
      tr.appendChild(el("td", pr ? (pr.min + " - " + pr.max) : "-"));
      const sc = nx.score_range;
      tr.appendChild(el("td", sc ? (sc.min + " - " + sc.max) : "-"));
      tr.appendChild(el("td", nx.licence_summary || "unknown"));
      tb.appendChild(tr);
    });
  }

  async function applyFilter() {
    try {
      const body = {
        min_eligible_peers: Number($("fMinPeers").value || 1),
        trust_min: $("fTrust").value,
        engine_policy: $("fEngine").value,
      };
      if ($("fMaxPrice").value !== "") body.max_price_micro_usd = Number($("fMaxPrice").value);
      if ($("fMinScore").value !== "") body.min_score_floor = Number($("fMinScore").value);
      const data = await api("/v1/combos/filter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const ul = $("comboMatches");
      ul.replaceChildren();
      (data.matches || []).forEach((m) => ul.appendChild(el("li", m.id + " (" + m.nexus.eligible_peer_count + " eligible)")));
      if (!(data.matches || []).length) ul.appendChild(el("li", "No models match this rule."));
    } catch (e) {
      setStatus("Filter error: " + e.message);
    }
  }

  function renderPeers(data) {
    $("excludeHeaderBox").textContent = data.exclude_header || "(empty)";
    const ms = $("moderationSummary");
    ms.replaceChildren();
    ["blocked", "pinned", "deprioritized"].forEach((k) => {
      const c = el("div", "", "card");
      c.appendChild(el("div", k.toUpperCase(), "sub"));
      const list = (data.moderation && data.moderation[k]) || [];
      c.appendChild(el("div", list.length ? list.join(", ") : "(none)"));
      ms.appendChild(c);
    });
    const tb = $("peersBody");
    tb.replaceChildren();
    const peers = data.peers || [];
    if (!peers.length) {
      const tr = el("tr");
      const td = el("td", "No online peer capability rows returned by gateway.");
      td.colSpan = 6;
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    peers.forEach((p) => {
      const tr = el("tr");
      tr.appendChild(el("td", p.peer_id || "-"));
      tr.appendChild(el("td", p.tier || "-"));
      tr.appendChild(el("td", p.engine || "-"));
      tr.appendChild(el("td", p.trust || "-"));
      tr.appendChild(el("td", Array.isArray(p.models) ? p.models.join(", ") : "-"));
      const act = el("td");
      if (p.peer_id) {
        const b = el("button", "Block", "danger");
        b.type = "button";
        b.addEventListener("click", () => moderate("block", p.peer_id));
        act.appendChild(b);
      }
      tr.appendChild(act);
      tb.appendChild(tr);
    });
  }

  async function moderate(action, peerId) {
    const id = (peerId || $("peerIdInput").value).trim();
    if (!id) return;
    try {
      await api("/v1/peers/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ peer_id: id }),
      });
      setStatus("Updated moderation: " + action + " " + id);
      await refreshAll();
    } catch (e) {
      setStatus("Moderation refused: " + e.message);
    }
  }

  function renderPresets(data) {
    const box = $("presetsBox");
    box.replaceChildren();
    Object.values(data.presets || {}).forEach((p) => {
      const c = el("div", "", "card");
      c.appendChild(el("strong", p.name));
      c.appendChild(el("pre", JSON.stringify(p, null, 2)));
      box.appendChild(c);
    });
  }

  async function refreshAll() {
    setStatus("Refreshing…");
    try {
      const [m, peers, presets] = await Promise.all([api("/v1/models"), api("/v1/peers"), api("/v1/presets")]);
      catalog = m.data || [];
      renderModels();
      renderPeers(peers);
      renderPresets(presets);
      setStatus("Connected · " + catalog.filter((x) => !x.virtual).length + " canonical models loaded.");
    } catch (e) {
      setStatus("Status: " + e.message);
    }
  }

  document.querySelectorAll("#viewSwitch button").forEach((btn) => {
    btn.addEventListener("click", () => applyView(btn.dataset.view));
  });
  document.querySelectorAll("#themeSwitch button").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.theme));
  });
  document.querySelectorAll("#tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#tabs button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll("main > section").forEach((sec) => sec.classList.add("hidden"));
      $("tab-" + btn.dataset.tab).classList.remove("hidden");
    });
  });

  try {
    applyView(localStorage.getItem("nexus-router-view-mode") || "hybrid");
    applyTheme(localStorage.getItem("nexus-router-theme") || "dark");
  } catch (_) {
    applyView("hybrid");
    applyTheme("dark");
  }

  $("refreshBtn").addEventListener("click", refreshAll);
  $("applyFilterBtn").addEventListener("click", applyFilter);
  $("blockPeerBtn").addEventListener("click", () => moderate("block"));
  $("unblockPeerBtn").addEventListener("click", () => moderate("unblock"));
  $("pinPeerBtn").addEventListener("click", () => moderate("pin"));
  $("deprioPeerBtn").addEventListener("click", () => moderate("deprioritize"));
  refreshAll();
})();
`;
