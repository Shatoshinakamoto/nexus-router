/**
 * NexusHybridStudioViewModel.mjs — Pure UI view-model for the Next.js NEXUS Hybrid Studio.
 *
 * Lives strictly under `src/shared/components/` (0 B impact on `NXR-26` core budget).
 * Pure data only: zero DOM access, zero raw HTML generation (`CWE-79`), zero network calls,
 * picker-first defaults (`CCR-3`), focus-free non-interrupting state (`CCR-1`).
 */

export const STUDIO_THEMES = Object.freeze(["dark", "light"]);
export const STUDIO_LAYOUTS = Object.freeze(["omniroute", "9router", "universal-hybrid"]);
export const DEFAULT_ROUTE_ID = "nexus/auto";

export const WAIT_DAG_MIN_SECS = 15;
export const WAIT_DAG_MAX_SECS = 900;
export const WAIT_DAG_MAX_LANES = 32;
export const WAIT_DAG_DURATION_PRESETS = Object.freeze([
  { label: "15s", seconds: 15 },
  { label: "30s", seconds: 30 },
  { label: "1m", seconds: 60 },
  { label: "3m", seconds: 180 },
  { label: "5m", seconds: 300 },
  { label: "15m", seconds: 900 },
]);

export const OPENLIFE_MIN_WAKE_SECS = 60;
export const OPENLIFE_WAKE_PRESETS = Object.freeze([
  { label: "1m (min)", seconds: 60 },
  { label: "3m", seconds: 180 },
  { label: "5m (default)", seconds: 300 },
  { label: "15m", seconds: 900 },
]);

export const RHO_SATURATION_THRESHOLD = 0.8;
export const RHO_WARN_THRESHOLD = 0.65;
export const HHI_ALERT_THRESHOLD = 0.25;
export const HHI_WARN_THRESHOLD = 0.15;
export const MIN_FREE_OS_RAM_MIB = 1024;
export const NVME_MIN_WRITE_BUFFER_GIB = 16;

export const MAX_EXCLUDE_HEADER_IDS = 64;
export const PUBLIC_PEER_ID_RE = /^peer-[0-9a-f]{24}$/;
export const MODERATION_ACTIONS = Object.freeze(["block", "unblock", "pin", "deprioritize"]);

export const THEME_LAYOUT_PALETTES = Object.freeze({
  omniroute: Object.freeze({
    dark: Object.freeze({ bg: "#0b0f17", panel: "#131a26", border: "#253147", text: "#e6edf7", muted: "#93a4bd", accent: "#38bdf8", radiusPx: 10 }),
    light: Object.freeze({ bg: "#f5f7fb", panel: "#ffffff", border: "#d5deea", text: "#0f172a", muted: "#475569", accent: "#0284c7", radiusPx: 10 }),
  }),
  "9router": Object.freeze({
    dark: Object.freeze({ bg: "#1a1a1a", panel: "#262626", border: "#3d3d3d", text: "#ededed", muted: "#9ca3af", accent: "#e56a4a", radiusPx: 14 }),
    light: Object.freeze({ bg: "#fdfaf6", panel: "#ffffff", border: "#e2ddd5", text: "#0a0a0a", muted: "#6b7280", accent: "#e56a4a", radiusPx: 14 }),
  }),
  "universal-hybrid": Object.freeze({
    dark: Object.freeze({ bg: "#0c1220", panel: "#141d2e", border: "#283650", text: "#e6edf7", muted: "#93a4bd", accent: "#38bdf8", radiusPx: 12 }),
    light: Object.freeze({ bg: "#f6f8fc", panel: "#ffffff", border: "#d5deea", text: "#0f172a", muted: "#475569", accent: "#0284c7", radiusPx: 12 }),
  }),
});

export const DEFAULT_QUICK_STRIP_ITEMS = Object.freeze([
  { id: "models", label: "Models [N peers]" },
  { id: "moderation", label: "Peer Moderation" },
  { id: "wait-dag", label: "WaitDAG Lanes" },
  { id: "physics", label: "Black-Hole v7.1" },
  { id: "openlife", label: "OpenLife Guard" },
  { id: "cli", label: "CLI Quickstart" },
]);

export const DEFAULT_CATALOG_SAMPLE = Object.freeze([
  {
    id: "nexus/qwen2.5:7b",
    virtual: false,
    nexus: {
      peer_count: 5,
      eligible_peer_count: 5,
      blocked_peer_count: 0,
      tiers: ["edge", "mid"],
      engines: ["ollama", "nexus-native"],
      trust_levels: ["public", "trusted"],
      price_micro_usd_range: { min: 0, max: 0 },
      score_range: { min: 64, max: 82 },
      licence_summary: "Apache-2.0",
    },
  },
  {
    id: "nexus/llama-3.3:70b",
    virtual: false,
    nexus: {
      peer_count: 3,
      eligible_peer_count: 3,
      blocked_peer_count: 0,
      tiers: ["apex"],
      engines: ["nexus-native"],
      trust_levels: ["trusted"],
      price_micro_usd_range: { min: 0, max: 1200 },
      score_range: { min: 80, max: 91 },
      licence_summary: "Llama-3.3",
    },
  },
]);

export const DEFAULT_CLI_QUICKSTART = Object.freeze({
  installCommand: "npm install -g nexus-router",
  commands: Object.freeze([
    "npm install -g nexus-router",
    "nexus-router version",
    "nexus-router start --host 127.0.0.1 --port 20128",
  ]),
  copyText: [
    "npm install -g nexus-router",
    "nexus-router version",
    "nexus-router start --host 127.0.0.1 --port 20128",
  ].join("\n"),
});

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const normPeers = (xs) =>
  Array.isArray(xs)
    ? [...new Set(xs.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))].sort()
    : [];
const nonNegFinite = (v, fallback = 0) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;

export function normalizeTheme(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return s === "light" ? "light" : "dark";
}

export function normalizeLayout(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "omniroute") return "omniroute";
  if (s === "9router") return "9router";
  return "universal-hybrid";
}

export function buildCliQuickstart(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const host = String(o.host || "127.0.0.1").replace(/[^A-Za-z0-9.:-]/g, "") || "127.0.0.1";
  const rawPort = Number(o.port ?? 20128);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 20128;
  const commands = [
    "npm install -g nexus-router",
    "nexus-router version",
    `nexus-router start --host ${host} --port ${port}`,
  ];
  return {
    installCommand: "npm install -g nexus-router",
    commands,
    copyText: commands.join("\n"),
    host,
    port,
  };
}

export function buildExcludePeersHeader(blockedIds) {
  return normPeers(blockedIds)
    .filter((id) => PUBLIC_PEER_ID_RE.test(id))
    .slice(0, MAX_EXCLUDE_HEADER_IDS)
    .join(",");
}

export function formatDurationLabel(secs) {
  const n = Math.max(0, Math.trunc(nonNegFinite(secs, 0)));
  if (n >= 60 && n % 60 === 0) return `${n / 60}m`;
  if (n > 60) return `${Math.floor(n / 60)}m ${n % 60}s`;
  return `${n}s`;
}

export function buildCatalogCards(catalog, blockedPeers = []) {
  const blockedSet = new Set(normPeers(blockedPeers));
  const rows = Array.isArray(catalog) ? catalog : [];
  return rows
    .filter((r) => isObj(r) && !r.virtual && typeof r.id === "string" && r.id.trim())
    .map((r) => {
      const nx = isObj(r.nexus) ? r.nexus : r;
      const peerIds = Array.isArray(nx.peer_ids) ? normPeers(nx.peer_ids) : null;
      const rawTotal = Math.max(0, Math.trunc(nonNegFinite(nx.peer_count, peerIds ? peerIds.length : 0)));
      const rawBlocked = peerIds
        ? peerIds.filter((id) => blockedSet.has(id)).length
        : Math.max(0, Math.trunc(nonNegFinite(nx.blocked_peer_count, 0)));
      const total = peerIds ? peerIds.length : rawTotal;
      const blockedCount = Math.min(total, rawBlocked);
      const eligible = peerIds
        ? Math.max(0, total - blockedCount)
        : Number.isFinite(nx.eligible_peer_count) && nx.eligible_peer_count >= 0
          ? Math.min(total, Math.trunc(nx.eligible_peer_count))
          : Math.max(0, total - blockedCount);
      const unit = `${eligible} ${eligible === 1 ? "peer" : "peers"}`;
      const peerBadge =
        blockedCount > 0
          ? `[${unit} · ${blockedCount} blocked]`
          : eligible !== total
            ? `[${eligible}/${total} peers]`
            : `[${unit}]`;
      const pr = isObj(nx.price_micro_usd_range) ? nx.price_micro_usd_range : null;
      const minUsd = pr ? nonNegFinite(pr.min, 0) : 0;
      const maxUsd = pr ? nonNegFinite(pr.max, minUsd) : 0;
      const priceLabel =
        minUsd === 0 && maxUsd === 0
          ? "free"
          : `${minUsd === 0 ? "free" : `$${(minUsd / 1_000_000).toFixed(4)}`}–$${(maxUsd / 1_000_000).toFixed(4)}`;
      const sc = isObj(nx.score_range) ? nx.score_range : null;
      const scoreLabel = sc ? `${Math.trunc(nonNegFinite(sc.min, 0))}–${Math.trunc(nonNegFinite(sc.max, 0))}` : "—";
      return {
        modelId: r.id.trim(),
        peerCount: total,
        eligiblePeerCount: eligible,
        blockedPeerCount: blockedCount,
        peerBadge,
        tiers: Array.isArray(nx.tiers) ? nx.tiers.map(String) : [],
        engines: Array.isArray(nx.engines) ? nx.engines.map(String) : [],
        trustLevels: Array.isArray(nx.trust_levels) ? nx.trust_levels.map(String) : [],
        priceLabel,
        scoreLabel,
        licenceSummary: typeof nx.licence_summary === "string" ? nx.licence_summary : "unknown",
      };
    });
}

export function buildPhysicsPills(physics = {}) {
  const p = isObj(physics) ? physics : {};
  const rho = nonNegFinite(p.utilization_rho, 0);
  const hhiRaw =
    isObj(p.hhi) && typeof p.hhi.hhi === "number"
      ? p.hhi.hhi
      : typeof p.hhi === "number"
        ? p.hhi
        : null;
  const hhi = hhiRaw !== null && Number.isFinite(hhiRaw) && hhiRaw >= 0 ? Number(hhiRaw.toFixed(4)) : null;
  const freeRamMiB = Math.trunc(nonNegFinite(p.free_os_ram_mib, MIN_FREE_OS_RAM_MIB));
  const nvmeFreeGiB = nonNegFinite(p.nvme_free_gib, NVME_MIN_WRITE_BUFFER_GIB);
  const kv = isObj(p.kv_buckets_bytes) ? p.kv_buckets_bytes : {};
  const kvBuckets = {
    weights: Math.trunc(nonNegFinite(kv.weights, 0)),
    ssm: Math.trunc(nonNegFinite(kv.ssm, 0)),
    hot_kv: Math.trunc(nonNegFinite(kv.hot_kv, 0)),
    cold_ssd: Math.trunc(nonNegFinite(kv.cold_ssd, 0)),
  };
  const totalKvBytes = kvBuckets.weights + kvBuckets.ssm + kvBuckets.hot_kv + kvBuckets.cold_ssd;

  const rhoTone = rho >= RHO_SATURATION_THRESHOLD ? "danger" : rho >= RHO_WARN_THRESHOLD ? "warn" : "ok";
  const rhoLabel =
    rho >= RHO_SATURATION_THRESHOLD
      ? `rho ${rho.toFixed(2)} · 429 SHED`
      : rho >= RHO_WARN_THRESHOLD
        ? `rho ${rho.toFixed(2)} · WARN`
        : `rho ${rho.toFixed(2)} · OK`;

  const hhiTone =
    hhi === null ? "neutral" : hhi > HHI_ALERT_THRESHOLD ? "danger" : hhi > HHI_WARN_THRESHOLD ? "warn" : "ok";
  const hhiLabel =
    hhi === null
      ? "HHI —"
      : hhi > HHI_ALERT_THRESHOLD
        ? `HHI ${hhi.toFixed(2)} · ALERT`
        : `HHI ${hhi.toFixed(2)} · OK`;

  const ramTone = freeRamMiB < MIN_FREE_OS_RAM_MIB ? "danger" : "ok";
  const nvmeTone = nvmeFreeGiB < NVME_MIN_WRITE_BUFFER_GIB ? "warn" : "ok";

  return {
    schema: "nexus.physics_telemetry.v1",
    rho,
    hhi,
    freeRamMiB,
    nvmeFreeGiB,
    loadShed429: rho >= RHO_SATURATION_THRESHOLD,
    flm05Paused: freeRamMiB < MIN_FREE_OS_RAM_MIB,
    nvmeThrottle: nvmeFreeGiB < NVME_MIN_WRITE_BUFFER_GIB,
    kvBuckets,
    totalKvBytes,
    pills: [
      { id: "rho", label: rhoLabel, tone: rhoTone, threshold: `< ${RHO_SATURATION_THRESHOLD.toFixed(1)}` },
      { id: "hhi", label: hhiLabel, tone: hhiTone, threshold: `<= ${HHI_ALERT_THRESHOLD.toFixed(2)}` },
      {
        id: "ram",
        label: freeRamMiB < MIN_FREE_OS_RAM_MIB ? `FLM-05 ${freeRamMiB} MiB · PAUSED` : `RAM ${freeRamMiB} MiB · OK`,
        tone: ramTone,
        threshold: `>= ${MIN_FREE_OS_RAM_MIB} MiB`,
      },
      {
        id: "nvme",
        label: nvmeFreeGiB < NVME_MIN_WRITE_BUFFER_GIB ? `NVMe ${nvmeFreeGiB} GiB · THROTTLE` : `NVMe ${nvmeFreeGiB} GiB · OK`,
        tone: nvmeTone,
        threshold: `>= ${NVME_MIN_WRITE_BUFFER_GIB} GiB`,
      },
    ],
  };
}

export function buildWaitDagLanes(rawTimers = []) {
  const arr = Array.isArray(rawTimers) ? rawTimers : [];
  const lanes = [];
  const seen = new Set();
  for (const t of arr) {
    if (!isObj(t) || typeof t.timer_id !== "string" || !t.timer_id.trim()) continue;
    const id = t.timer_id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const durationSecs = Math.min(WAIT_DAG_MAX_SECS, Math.max(1, Math.trunc(nonNegFinite(t.duration_secs, 60))));
    const remainingSecs = Math.min(durationSecs, nonNegFinite(t.remaining_secs ?? durationSecs, durationSecs));
    const active = t.active !== false && remainingSecs > 0;
    const elapsedPct = Math.round(((durationSecs - remainingSecs) / durationSecs) * 100);
    lanes.push({
      timerId: id,
      durationSecs,
      remainingSecs,
      durationLabel: formatDurationLabel(durationSecs),
      remainingLabel: formatDurationLabel(remainingSecs),
      inPresetRange: durationSecs >= WAIT_DAG_MIN_SECS && durationSecs <= WAIT_DAG_MAX_SECS,
      elapsedPct,
      active,
      wakeOn: Array.isArray(t.wake_on) ? t.wake_on.map(String) : [],
      wokenBy: typeof t.woken_by === "string" ? t.woken_by : null,
      nonInterrupting: true,
    });
    if (lanes.length >= WAIT_DAG_MAX_LANES) break;
  }
  return {
    lanes,
    activeCount: lanes.filter((l) => l.active).length,
    maxParallelLanes: WAIT_DAG_MAX_LANES,
    minPresetSecs: WAIT_DAG_MIN_SECS,
    maxSecs: WAIT_DAG_MAX_SECS,
    presets: WAIT_DAG_DURATION_PRESETS,
  };
}

export function buildOpenLifeSwitchState(raw = {}) {
  const o = isObj(raw) ? raw : {};
  const userEnabled = o.userEnabled === true;
  const rawWake = nonNegFinite(o.wakeIntervalSecs, 300);
  const wakeIntervalSecs = Math.max(OPENLIFE_MIN_WAKE_SECS, Math.trunc(rawWake));
  const spentUsd = nonNegFinite(o.spentUsd, 0);
  const dailyCapUsd = nonNegFinite(o.dailyCapUsd, 0);
  const captchaRequired = o.captchaRequired === true;
  const outboundCount = Math.trunc(nonNegFinite(o.outboundCount, 0));
  const maxOutboundPerDay = Math.trunc(nonNegFinite(o.maxOutboundPerDay, 10));
  const killSwitch = o.killSwitch === true;

  const status = captchaRequired
    ? "PAUSED_NEEDS_HUMAN"
    : killSwitch
      ? "KILLED"
      : !userEnabled
        ? "DISABLED_BY_DEFAULT"
        : spentUsd > dailyCapUsd
          ? "PAUSED_SPEND_CAP"
          : outboundCount >= maxOutboundPerDay
            ? "RATE_LIMITED"
            : "RUNNING";

  return {
    default_enabled: false,
    userEnabled,
    status,
    canRun: status === "RUNNING",
    wakeIntervalSecs,
    wakeClamped: rawWake < OPENLIFE_MIN_WAKE_SECS,
    spentUsd,
    dailyCapUsd,
    captchaRequired,
    captchaBypassAllowed: false,
    autoClaimAllowed: false,
    outboundCount,
    maxOutboundPerDay,
    killSwitch,
  };
}

export function createHybridStudioState(overrides = {}) {
  const o = isObj(overrides) ? overrides : {};
  const mod = isObj(o.moderation) ? o.moderation : {};
  return {
    theme: normalizeTheme(o.theme ?? "dark"),
    layout: normalizeLayout(o.layout ?? "universal-hybrid"),
    useAutoDefault: o.useAutoDefault !== false,
    selectedModel: typeof o.selectedModel === "string" && o.selectedModel.trim() ? o.selectedModel.trim() : DEFAULT_ROUTE_ID,
    catalog: Array.isArray(o.catalog) ? o.catalog : DEFAULT_CATALOG_SAMPLE,
    moderation: {
      blocked: normPeers(mod.blocked),
      pinned: normPeers(mod.pinned),
      deprioritized: normPeers(mod.deprioritized),
    },
    waitTimers: Array.isArray(o.waitTimers)
      ? o.waitTimers
      : [
          { timer_id: "t-build-check", duration_secs: 60, remaining_secs: 45, wake_on: ["ci_done"], active: true },
          { timer_id: "t-peer-probe", duration_secs: 300, remaining_secs: 240, wake_on: ["peer_ready"], active: true },
        ],
    physics: isObj(o.physics)
      ? o.physics
      : {
          utilization_rho: 0.42,
          hhi: 0.14,
          free_os_ram_mib: 4096,
          nvme_free_gib: 64,
          kv_buckets_bytes: { weights: 0, ssm: 0, hot_kv: 0, cold_ssd: 0 },
        },
    openLife: {
      userEnabled: false,
      wakeIntervalSecs: 300,
      dailyCapUsd: 5,
      spentUsd: 0,
      captchaRequired: false,
      outboundCount: 0,
      maxOutboundPerDay: 10,
      killSwitch: false,
      ...(isObj(o.openLife) ? o.openLife : {}),
    },
    cliHost: typeof o.cliHost === "string" ? o.cliHost : "127.0.0.1",
    cliPort: o.cliPort ?? 20128,
  };
}

export function reduceHybridStudioState(state, action) {
  const s = state || createHybridStudioState();
  if (!isObj(action) || typeof action.type !== "string") return s;

  if (action.type === "SET_THEME") return { ...s, theme: normalizeTheme(action.theme) };
  if (action.type === "TOGGLE_THEME") return { ...s, theme: s.theme === "dark" ? "light" : "dark" };
  if (action.type === "SET_LAYOUT") return { ...s, layout: normalizeLayout(action.layout) };
  if (action.type === "SET_AUTO_DEFAULT") {
    const enabled = action.enabled === true;
    return {
      ...s,
      useAutoDefault: enabled,
      selectedModel: enabled ? DEFAULT_ROUTE_ID : s.selectedModel === DEFAULT_ROUTE_ID ? "nexus/qwen2.5:7b" : s.selectedModel,
    };
  }
  if (action.type === "SELECT_MODEL") {
    const modelId = String(action.modelId || "").trim() || DEFAULT_ROUTE_ID;
    return { ...s, selectedModel: modelId, useAutoDefault: modelId === DEFAULT_ROUTE_ID };
  }
  if (action.type === "MODERATE_PEER") {
    const peerId = String(action.peerId || "").trim().toLowerCase();
    if (!peerId) return s;
    const act = String(action.action || "").trim().toLowerCase();
    const blocked = new Set(s.moderation.blocked);
    const pinned = new Set(s.moderation.pinned);
    const deprioritized = new Set(s.moderation.deprioritized);
    if (act === "block") {
      blocked.add(peerId);
      pinned.delete(peerId);
      deprioritized.delete(peerId);
    } else if (act === "unblock") {
      blocked.delete(peerId);
    } else if (act === "pin") {
      pinned.add(peerId);
      blocked.delete(peerId);
      deprioritized.delete(peerId);
    } else if (act === "deprioritize") {
      deprioritized.add(peerId);
      pinned.delete(peerId);
    } else {
      return s;
    }
    return {
      ...s,
      moderation: {
        blocked: [...blocked].sort(),
        pinned: [...pinned].sort(),
        deprioritized: [...deprioritized].sort(),
      },
    };
  }
  if (action.type === "ADD_WAIT_TIMER") {
    const cur = Array.isArray(s.waitTimers) ? s.waitTimers : [];
    if (cur.length >= WAIT_DAG_MAX_LANES) return s;
    const rawDur = Math.trunc(Number(action.durationSecs));
    if (!Number.isFinite(rawDur) || rawDur < WAIT_DAG_MIN_SECS || rawDur > WAIT_DAG_MAX_SECS) return s;
    const id = String(action.timerId || `t-${rawDur}s-${cur.length + 1}`).trim();
    if (!id || cur.some((t) => t.timer_id === id)) return s;
    const wakeOn = Array.isArray(action.wakeOn)
      ? action.wakeOn.map(String).filter(Boolean)
      : typeof action.wakeOn === "string" && action.wakeOn.trim()
        ? [action.wakeOn.trim()]
        : [];
    return {
      ...s,
      waitTimers: [...cur, { timer_id: id, duration_secs: rawDur, remaining_secs: rawDur, wake_on: wakeOn, active: true }],
    };
  }
  if (action.type === "WAKE_WAIT_EVENT") {
    const ev = String(action.event || "").trim();
    if (!ev) return s;
    return {
      ...s,
      waitTimers: (s.waitTimers || []).map((t) =>
        t.active !== false && Array.isArray(t.wake_on) && t.wake_on.includes(ev)
          ? { ...t, active: false, remaining_secs: 0, woken_by: ev }
          : t
      ),
    };
  }
  if (action.type === "REMOVE_WAIT_TIMER") {
    const id = String(action.timerId || "").trim();
    return { ...s, waitTimers: (s.waitTimers || []).filter((t) => t.timer_id !== id) };
  }
  if (action.type === "SET_PHYSICS") {
    return { ...s, physics: { ...s.physics, ...(isObj(action.physics) ? action.physics : {}) } };
  }
  if (action.type === "UPDATE_OPENLIFE") {
    return { ...s, openLife: { ...s.openLife, ...(isObj(action.patch) ? action.patch : {}) } };
  }
  return s;
}

export function buildHybridStudioViewModel(state) {
  const s = state || createHybridStudioState();
  const theme = normalizeTheme(s.theme);
  const layout = normalizeLayout(s.layout);
  const palette = THEME_LAYOUT_PALETTES[layout][theme];
  const blocked = normPeers(s.moderation?.blocked);
  const pinned = normPeers(s.moderation?.pinned);
  const deprioritized = normPeers(s.moderation?.deprioritized);
  const catalogCards = buildCatalogCards(s.catalog, blocked);
  const activeRoute = s.useAutoDefault ? DEFAULT_ROUTE_ID : s.selectedModel || DEFAULT_ROUTE_ID;
  const routeOptions = [
    DEFAULT_ROUTE_ID,
    ...catalogCards.map((c) => c.modelId).filter((id) => id !== DEFAULT_ROUTE_ID),
  ];

  return {
    theme,
    supportedThemes: STUDIO_THEMES,
    layout,
    supportedLayouts: STUDIO_LAYOUTS,
    restored9RouterStripVisible: layout !== "omniroute",
    quickStripItems: layout !== "omniroute" ? DEFAULT_QUICK_STRIP_ITEMS : [],
    palette,
    ccr1: { focusInterrupt: false, modalFocusTrap: false, toastStealsFocus: false, backgroundYield: true },
    routing: {
      defaultRouteId: DEFAULT_ROUTE_ID,
      useAutoDefault: s.useAutoDefault !== false,
      activeRoute,
      routeOptions,
    },
    catalogCards,
    moderation: {
      scope: "tenant_local",
      blocked,
      pinned,
      deprioritized,
      excludeHeader: buildExcludePeersHeader(blocked),
      actions: MODERATION_ACTIONS,
    },
    waitDag: buildWaitDagLanes(s.waitTimers),
    physics: buildPhysicsPills(s.physics),
    openLife: buildOpenLifeSwitchState(s.openLife),
    cliQuickstart: buildCliQuickstart({ host: s.cliHost, port: s.cliPort }),
  };
}
