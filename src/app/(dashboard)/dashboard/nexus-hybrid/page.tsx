"use client";

import { useMemo, useReducer, useState } from "react";
import {
  DEFAULT_ROUTE_ID,
  MODERATION_ACTIONS,
  OPENLIFE_WAKE_PRESETS,
  STUDIO_THEMES,
  WAIT_DAG_DURATION_PRESETS,
  buildHybridStudioViewModel,
  createHybridStudioState,
  reduceHybridStudioState,
} from "@/shared/components/NexusHybridStudioViewModel.mjs";
import {
  DEFAULT_LOOPBACK_BASE_URL,
  GOVERNANCE_MODES,
  LAYOUT_PRESETS,
  LOOPBACK_PRESET_ENDPOINTS,
  assertLoopbackBaseUrl,
  getLayoutPreset,
  requestGovernanceEvaluate,
  requestPhysicsTelemetry,
  requestWaitDagPlan,
} from "@/lib/nexus/hybridDashboardClient.mjs";

const TONE_CLASS = {
  ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-400",
  danger: "border-red-500/40 bg-red-500/10 text-red-400",
  neutral: "border-slate-500/40 bg-slate-500/10 text-slate-400",
} as const;

type ConnectionState = "disconnected" | "connected" | "load_shed" | "offline" | "error";

const CONNECTION_LABELS: Record<ConnectionState, { label: string; tone: keyof typeof TONE_CLASS }> = {
  disconnected: { label: "Disconnected (manual only)", tone: "neutral" },
  connected: { label: "Connected (loopback)", tone: "ok" },
  load_shed: { label: "429 Load Shed", tone: "warn" },
  offline: { label: "Offline / unreachable", tone: "danger" },
  error: { label: "Request refused", tone: "danger" },
};

const WAKE_EVENT_OPTIONS = ["ci_done", "peer_ready", "manual_wake", "build_ok"] as const;

const RHO_PRESETS = [
  { label: "0.42 (healthy)", value: 0.42 },
  { label: "0.68 (warm)", value: 0.68 },
  { label: "0.85 (429 shed)", value: 0.85 },
  { label: "1.05 (saturated)", value: 1.05 },
] as const;

const RAM_PRESETS = [
  { label: "4096 MiB (OK)", value: 4096 },
  { label: "1536 MiB (tight)", value: 1536 },
  { label: "900 MiB (FLM-05 pause)", value: 900 },
] as const;

const NVME_PRESETS = [
  { label: "64 GiB (OK)", value: 64 },
  { label: "24 GiB (OK)", value: 24 },
  { label: "12 GiB (throttle)", value: 12 },
] as const;

const K_POOL_PRESETS = [
  { id: "k4", label: "Homogeneous [4, 4]", counts: [4, 4] },
  { id: "k2", label: "Homogeneous [2, 2, 2]", counts: [2, 2, 2] },
  { id: "mixed", label: "Mixed [2, 4] (unisolated)", counts: [2, 4] },
] as const;

const GOVERNANCE_MODE_LABELS: Record<(typeof GOVERNANCE_MODES)[number], string> = {
  openlife: "OpenLife Safety Card",
  repro_capsule: "Redacted Repro Capsule",
  residency_hhi: "Residency & HHI Policy",
};

const RESIDENCY_OPTIONS = ["private", "trusted", "public"] as const;

interface PhysicsSummary {
  mg1WaitLabel: string;
  kPoolHomogeneous: boolean;
  flm05Paused: boolean;
  nvmeThrottle: boolean;
  totalKvBytes: number;
  healthy: boolean;
}

interface WaitDagSummary {
  activeCount: number;
  selectedSubtaskId: string | null;
  wokenTimerIds: string[];
  skippedInterrupting: number;
}

interface GovernanceSummary {
  mode: string;
  headline: string;
  detail: string;
}

export default function NexusHybridStudioPage() {
  const [state, dispatch] = useReducer(reduceHybridStudioState, undefined, () =>
    createHybridStudioState()
  );
  const [endpointPreset, setEndpointPreset] = useState<string>(DEFAULT_LOOPBACK_BASE_URL);
  const [customLoopbackDraft, setCustomLoopbackDraft] = useState<string>("");
  const [useCustomEndpoint, setUseCustomEndpoint] = useState<boolean>(false);
  const [apiKeyDraft, setApiKeyDraft] = useState<string>("");

  const [rhoPreset, setRhoPreset] = useState<number>(0.42);
  const [ramPreset, setRamPreset] = useState<number>(4096);
  const [nvmePreset, setNvmePreset] = useState<number>(64);
  const [kPoolPresetId, setKPoolPresetId] = useState<string>("k4");

  const [peerDraft, setPeerDraft] = useState<string>("");
  const [modAction, setModAction] = useState<(typeof MODERATION_ACTIONS)[number]>("block");
  const [timerPresetSecs, setTimerPresetSecs] = useState<number>(60);
  const [wakeEventDraft, setWakeEventDraft] = useState<string>("ci_done");
  const [govMode, setGovMode] = useState<(typeof GOVERNANCE_MODES)[number]>("openlife");
  const [residencyDraft, setResidencyDraft] = useState<(typeof RESIDENCY_OPTIONS)[number]>("private");

  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [physicsSummary, setPhysicsSummary] = useState<PhysicsSummary | null>(null);
  const [waitDagSummary, setWaitDagSummary] = useState<WaitDagSummary | null>(null);
  const [govSummary, setGovSummary] = useState<GovernanceSummary | null>(null);
  const [notice, setNotice] = useState<string>(
    "Disconnected — manual loopback checks only (zero background polling)."
  );
  const [copied, setCopied] = useState<boolean>(false);

  const vm = useMemo(() => buildHybridStudioViewModel(state), [state]);
  const activePreset = useMemo(() => getLayoutPreset(vm.layout), [vm.layout]);

  const activeBaseUrl = useCustomEndpoint ? customLoopbackDraft.trim() : endpointPreset;
  const endpointCheck = useMemo(() => assertLoopbackBaseUrl(activeBaseUrl), [activeBaseUrl]);
  const connBadge = CONNECTION_LABELS[connectionState];

  const rootStyle = {
    backgroundColor: vm.palette.bg,
    color: vm.palette.text,
  };
  const cardStyle = {
    backgroundColor: vm.palette.panel,
    borderColor: vm.palette.border,
    borderRadius: `${vm.palette.radiusPx}px`,
  };
  const mutedStyle = { color: vm.palette.muted };
  const accentBtnStyle = {
    backgroundColor: vm.palette.accent,
    borderColor: vm.palette.accent,
    color: "#ffffff",
  };

  const resetCopyFlag = () => {
    if (copied) setCopied(false);
  };

  const applyModeration = () => {
    resetCopyFlag();
    const trimmed = peerDraft.trim();
    if (!trimmed) {
      setNotice("Enter a public peer ID first.");
      return;
    }
    dispatch({ type: "MODERATE_PEER", action: modAction, peerId: trimmed });
    setNotice(`Applied ${modAction} to ${trimmed} (tenant-local).`);
    setPeerDraft("");
  };

  const handleFailure = (label: string, error: { code?: string; message?: string; retryAfterSeconds?: number | null }) => {
    const code = error?.code ?? "offline";
    if (code === "offline" || code === "timeout" || code === "aborted") {
      setConnectionState("offline");
    } else if (code === "rate_limited") {
      setConnectionState("load_shed");
    } else {
      setConnectionState("error");
    }
    const retrySuffix =
      typeof error?.retryAfterSeconds === "number" ? ` (Retry-After: ${error.retryAfterSeconds}s)` : "";
    setNotice(`${label}: ${error?.message ?? "Loopback endpoint is unreachable or offline."}${retrySuffix}`);
  };

  const runPhysicsCheck = async () => {
    resetCopyFlag();
    const selectedPool = K_POOL_PRESETS.find((item) => item.id === kPoolPresetId) ?? K_POOL_PRESETS[0];
    setBusyAction("physics");
    try {
      const res = await requestPhysicsTelemetry({
        baseUrl: activeBaseUrl,
        apiKey: apiKeyDraft,
        payload: {
          utilization_rho: rhoPreset,
          free_os_ram_mib: ramPreset,
          nvme_free_gib: nvmePreset,
          loop_counts_in_batch: [...selectedPool.counts],
          kv_buckets_bytes: vm.physics.kvBuckets,
        },
      });
      if (!res.ok) {
        handleFailure("Physics sync", res.error);
        return;
      }
      const t = res.telemetry;
      dispatch({ type: "SET_PHYSICS", physics: t });
      setPhysicsSummary({
        mg1WaitLabel: t.mg1.meanWaitSec === null ? "unbounded" : `${t.mg1.meanWaitSec.toFixed(3)}s`,
        kPoolHomogeneous: t.k_pool_homogeneous,
        flm05Paused: t.flm05_paused,
        nvmeThrottle: t.nvme_throttle,
        totalKvBytes: t.total_kv_bytes,
        healthy: t.healthy,
      });
      if (res.loadShed) {
        setConnectionState("load_shed");
        setNotice(
          `Physics sync: HTTP 429 load shed (Retry-After: ${res.retryAfterSeconds ?? t.retry_after_seconds}s).`
        );
      } else {
        setConnectionState("connected");
        setNotice(`Physics sync: HTTP 200 (${t.healthy ? "healthy" : "warning"}).`);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const runWaitDagPlan = async () => {
    resetCopyFlag();
    setBusyAction("waitdag");
    try {
      const waitTimers = vm.waitDag.lanes.map((lane) => ({
        timer_id: lane.timerId,
        duration_secs: lane.durationSecs,
        remaining_secs: lane.remainingSecs,
        wake_on: lane.wakeOn,
        active: lane.active,
      }));
      const res = await requestWaitDagPlan({
        baseUrl: activeBaseUrl,
        apiKey: apiKeyDraft,
        waitState: {
          session_id: "nexus-hybrid-studio",
          timers: waitTimers,
          subtasks: [
            { subtask_id: "s-route-check", priority: 10 },
            { subtask_id: "s-fg-probe", priority: 99, interrupts_foreground: true },
          ],
        },
        options: { wakeEvent: wakeEventDraft },
      });
      if (!res.ok) {
        handleFailure("WaitDAG plan", res.error);
        return;
      }
      const p = res.plan;
      setConnectionState("connected");
      setWaitDagSummary({
        activeCount: p.active_timer_count,
        selectedSubtaskId: p.selected_subtask_id,
        wokenTimerIds: p.woken_timer_ids,
        skippedInterrupting: p.skipped_interrupting,
      });
      setNotice(
        `WaitDAG plan: HTTP 200 (${p.active_timer_count} active, ${p.woken_timer_ids.length} woken, ${p.skipped_interrupting} interrupting skipped).`
      );
    } finally {
      setBusyAction(null);
    }
  };

  const runGovernanceCheck = async () => {
    resetCopyFlag();
    setBusyAction("governance");
    try {
      const input =
        govMode === "openlife"
          ? { mode: "openlife", payload: vm.openLife }
          : govMode === "repro_capsule"
            ? {
                mode: "repro_capsule",
                payload: { status: 502, reason: "manual studio check", force: true },
              }
            : {
                mode: "residency_hhi",
                policy: {
                  residency: residencyDraft,
                  providerShares: { local: 0.6, peer: 0.4 },
                },
                candidates: [
                  { id: "cand-private", provider: "local", trustLevel: "private", model: "nexus/qwen2.5:7b" },
                  { id: "cand-public", provider: "peer", trustLevel: "public", model: "nexus/llama-3.3:70b" },
                ],
              };

      const res = await requestGovernanceEvaluate({
        baseUrl: activeBaseUrl,
        apiKey: apiKeyDraft,
        input,
      });
      if (!res.ok) {
        handleFailure("Governance check", res.error);
        return;
      }
      setConnectionState("connected");
      if (res.mode === "openlife") {
        setGovSummary({
          mode: res.mode,
          headline: `status=${res.result.status}`,
          detail: `default_enabled=false · captchaBypassAllowed=false · autoClaimAllowed=false · quarantined=${res.result.quarantinedAssetCount}`,
        });
      } else if (res.mode === "repro_capsule") {
        setGovSummary({
          mode: res.mode,
          headline: `trigger=${res.result.trigger} (${res.result.extension})`,
          detail: `digest=${res.result.digest.slice(0, 16)}... · shouldCapture=${String(res.result.shouldCapture)}`,
        });
      } else {
        setGovSummary({
          mode: res.mode,
          headline: `residency=${res.result.residency} · hhi=${res.result.hhi.toFixed(4)}`,
          detail: `allowed=${res.result.allowedCount} · rejected=${res.result.rejectedCount} · hhiAlert=${String(res.result.hhiAlert)}`,
        });
      }
      setNotice(`Governance check (${res.mode}): HTTP 200.`);
    } finally {
      setBusyAction(null);
    }
  };

  const copyQuickstart = async () => {
    try {
      await navigator.clipboard.writeText(vm.cliQuickstart.copyText);
      setCopied(true);
      setNotice("Copied CLI quickstart commands.");
    } catch {
      setCopied(false);
      setNotice("Clipboard unavailable — select text in the quickstart block.");
    }
  };

  return (
    <div
      data-theme={vm.theme}
      data-layout={vm.layout}
      data-preset={activePreset.id}
      style={rootStyle}
      className="min-h-screen p-6 transition-colors"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-5">
        <header
          style={cardStyle}
          className="flex flex-wrap items-center justify-between gap-4 border p-4"
        >
          <div>
            <h1 className="text-xl font-semibold">NEXUS Hybrid Studio</h1>
            <p className="text-xs" style={mutedStyle}>
              {activePreset.description}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Layout preset"
              className="flex gap-1 rounded-lg border p-1"
              style={{ borderColor: vm.palette.border }}
            >
              {LAYOUT_PRESETS.map((preset) => {
                const active = activePreset.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      resetCopyFlag();
                      dispatch({ type: "SET_LAYOUT", layout: preset.viewModelLayout });
                    }}
                    style={
                      active
                        ? accentBtnStyle
                        : { borderColor: "transparent", color: vm.palette.muted }
                    }
                    className="rounded-md border px-2.5 py-1 text-xs font-medium"
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <div
              role="group"
              aria-label="Theme mode"
              className="flex gap-1 rounded-lg border p-1"
              style={{ borderColor: vm.palette.border }}
            >
              {STUDIO_THEMES.map((theme) => {
                const active = vm.theme === theme;
                return (
                  <button
                    key={theme}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      resetCopyFlag();
                      dispatch({ type: "SET_THEME", theme });
                    }}
                    style={
                      active
                        ? accentBtnStyle
                        : { borderColor: "transparent", color: vm.palette.muted }
                    }
                    className="rounded-md border px-2.5 py-1 text-xs font-medium capitalize"
                  >
                    {theme}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        <section style={cardStyle} className="border p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-2">
                <span style={mutedStyle}>Loopback Endpoint</span>
                <select
                  aria-label="Loopback endpoint preset"
                  value={useCustomEndpoint ? "custom" : endpointPreset}
                  onChange={(e) => {
                    resetCopyFlag();
                    if (e.target.value === "custom") {
                      setUseCustomEndpoint(true);
                    } else {
                      setUseCustomEndpoint(false);
                      setEndpointPreset(e.target.value);
                    }
                  }}
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="rounded-md border px-2 py-1"
                >
                  {LOOPBACK_PRESET_ENDPOINTS.map((ep) => (
                    <option key={ep.id} value={ep.baseUrl}>
                      {ep.label}
                    </option>
                  ))}
                  <option value="custom">Custom loopback URL...</option>
                </select>
              </label>
              {useCustomEndpoint && (
                <input
                  type="text"
                  aria-label="Custom loopback URL"
                  value={customLoopbackDraft}
                  onChange={(e) => setCustomLoopbackDraft(e.target.value)}
                  placeholder="http://127.0.0.1:20128"
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="rounded-md border px-2 py-1 font-mono"
                />
              )}
              <label className="flex items-center gap-2">
                <span style={mutedStyle}>Bearer (optional)</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder="Session only"
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="w-36 rounded-md border px-2 py-1 font-mono"
                />
              </label>
              {apiKeyDraft && (
                <button
                  type="button"
                  onClick={() => setApiKeyDraft("")}
                  style={{ borderColor: vm.palette.border }}
                  className="rounded-md border px-2 py-1"
                >
                  Clear Token
                </button>
              )}
            </div>
            <span
              className={`rounded-full border px-3 py-1 text-xs font-medium ${TONE_CLASS[connBadge.tone]}`}
            >
              {connBadge.label}
            </span>
          </div>
          {!endpointCheck.ok && (
            <p className="mt-2 text-xs text-red-400">{endpointCheck.error.message}</p>
          )}
        </section>

        {vm.restored9RouterStripVisible && (
          <div
            style={cardStyle}
            className="flex flex-wrap items-center gap-2 border px-4 py-2 text-xs"
          >
            <span className="font-semibold uppercase tracking-wide" style={mutedStyle}>
              9Router Quick Strip
            </span>
            {vm.quickStripItems.map((item) => (
              <span
                key={item.id}
                style={{ borderColor: vm.palette.border }}
                className="rounded-full border px-2.5 py-0.5"
              >
                {item.label}
              </span>
            ))}
          </div>
        )}

        <div style={cardStyle} className="border px-4 py-2 text-xs" role="status" aria-live="polite">
          {notice}
        </div>

        <section style={cardStyle} className="border p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Black-Hole v7.1 Physics Telemetry</h2>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Utilization rho preset"
                value={rhoPreset}
                onChange={(e) => setRhoPreset(Number(e.target.value))}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {RHO_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    rho {preset.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Free OS RAM preset"
                value={ramPreset}
                onChange={(e) => setRamPreset(Number(e.target.value))}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {RAM_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    RAM {preset.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="NVMe free space preset"
                value={nvmePreset}
                onChange={(e) => setNvmePreset(Number(e.target.value))}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {NVME_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    NVMe {preset.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Dory 2.0 loop k-pool preset"
                value={kPoolPresetId}
                onChange={(e) => setKPoolPresetId(e.target.value)}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {K_POOL_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    Dory k-pool: {preset.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busyAction !== null || !endpointCheck.ok}
                onClick={() => void runPhysicsCheck()}
                style={{ borderColor: vm.palette.border }}
                className="rounded-md border px-3 py-1 text-xs font-medium disabled:opacity-50"
              >
                {busyAction === "physics" ? "Checking..." : "Sync Live Physics"}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {vm.physics.pills.map((pill) => (
              <span
                key={pill.id}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${TONE_CLASS[pill.tone]}`}
              >
                {pill.label} ({pill.threshold})
              </span>
            ))}
          </div>
          <p className="mt-2 text-xs" style={mutedStyle}>
            KV buckets (B): weights={vm.physics.kvBuckets.weights} · ssm={vm.physics.kvBuckets.ssm} ·
            hot_kv={vm.physics.kvBuckets.hot_kv} · cold_ssd={vm.physics.kvBuckets.cold_ssd}
          </p>
          {physicsSummary && (
            <p className="mt-1 text-xs font-mono" style={mutedStyle}>
              Last validated probe: M/G/1 wait={physicsSummary.mg1WaitLabel} ·
              k_pool_homogeneous={String(physicsSummary.kPoolHomogeneous)} ·
              flm05_paused={String(physicsSummary.flm05Paused)} ·
              nvme_throttle={String(physicsSummary.nvmeThrottle)} ·
              total_kv_bytes={physicsSummary.totalKvBytes} ·
              healthy={String(physicsSummary.healthy)}
            </p>
          )}
        </section>

        <section style={cardStyle} className="border p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Default Route &amp; Deduplicated Catalog</h2>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={vm.routing.useAutoDefault}
                  onChange={(e) =>
                    dispatch({ type: "SET_AUTO_DEFAULT", enabled: e.target.checked })
                  }
                />
                <span>Use {DEFAULT_ROUTE_ID} default</span>
              </label>
              <label className="flex items-center gap-2">
                <span style={mutedStyle}>Route</span>
                <select
                  value={vm.routing.activeRoute}
                  onChange={(e) =>
                    dispatch({ type: "SELECT_MODEL", modelId: e.target.value })
                  }
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="rounded-md border px-2 py-1 text-xs"
                >
                  {vm.routing.routeOptions.map((routeId) => (
                    <option key={routeId} value={routeId}>
                      {routeId}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {vm.catalogCards.map((card) => (
              <div
                key={card.modelId}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-lg border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold">{card.modelId}</span>
                  <span
                    style={{ borderColor: vm.palette.accent, color: vm.palette.accent }}
                    className="rounded-full border px-2 py-0.5 text-xs font-medium"
                  >
                    {card.peerBadge}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" style={mutedStyle}>
                  <span>Tiers: {card.tiers.join(", ") || "—"}</span>
                  <span>Engines: {card.engines.join(", ") || "—"}</span>
                  <span>Price: {card.priceLabel}</span>
                  <span>Score: {card.scoreLabel}</span>
                  <span>Licence: {card.licenceSummary}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section style={cardStyle} className="border p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">
              Parallel WaitDAG Lanes ({vm.waitDag.activeCount}/{vm.waitDag.maxParallelLanes})
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Wait timer duration preset"
                value={timerPresetSecs}
                onChange={(e) => setTimerPresetSecs(Number(e.target.value))}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {WAIT_DAG_DURATION_PRESETS.map((preset) => (
                  <option key={preset.seconds} value={preset.seconds}>
                    {preset.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Wake event"
                value={wakeEventDraft}
                onChange={(e) => setWakeEventDraft(e.target.value)}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {WAKE_EVENT_OPTIONS.map((ev) => (
                  <option key={ev} value={ev}>
                    {ev}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  dispatch({
                    type: "ADD_WAIT_TIMER",
                    durationSecs: timerPresetSecs,
                    wakeOn: [wakeEventDraft],
                  })
                }
                style={accentBtnStyle}
                className="rounded-md border px-2.5 py-1 font-medium"
              >
                Add Lane
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "WAKE_WAIT_EVENT", event: wakeEventDraft })
                }
                style={{ borderColor: vm.palette.border }}
                className="rounded-md border px-2.5 py-1"
              >
                Wake {wakeEventDraft}
              </button>
              <button
                type="button"
                disabled={busyAction !== null || !endpointCheck.ok}
                onClick={() => void runWaitDagPlan()}
                style={{ borderColor: vm.palette.border }}
                className="rounded-md border px-2.5 py-1 disabled:opacity-50"
              >
                {busyAction === "waitdag" ? "Planning..." : "Plan WaitDAG"}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {vm.waitDag.lanes.map((lane) => (
              <div
                key={lane.timerId}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-lg border p-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-medium">{lane.timerId}</span>
                  <span>
                    {lane.active
                      ? `${lane.remainingLabel} / ${lane.durationLabel}`
                      : `woken (${lane.wokenBy ?? "done"})`}
                  </span>
                </div>
                <div
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: vm.palette.border }}
                >
                  <div
                    className="h-full"
                    style={{ width: `${lane.elapsedPct}%`, backgroundColor: vm.palette.accent }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between" style={mutedStyle}>
                  <span>wake_on: {lane.wakeOn.join(", ") || "timer"}</span>
                  <button
                    type="button"
                    onClick={() =>
                      dispatch({ type: "REMOVE_WAIT_TIMER", timerId: lane.timerId })
                    }
                    className="underline"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
          {waitDagSummary && (
            <p className="mt-2 text-xs font-mono" style={mutedStyle}>
              Last validated plan: active={waitDagSummary.activeCount} ·
              selected={waitDagSummary.selectedSubtaskId ?? "none"} ·
              woken={waitDagSummary.wokenTimerIds.join(", ") || "none"} ·
              skipped_interrupting={waitDagSummary.skippedInterrupting}
            </p>
          )}
        </section>

        <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <div style={cardStyle} className="border p-4">
            <h2 className="mb-3 text-base font-semibold">Peer Block / Ban Moderation</h2>
            <div className="flex flex-wrap gap-2 text-xs">
              <select
                aria-label="Moderation action"
                value={modAction}
                onChange={(e) =>
                  setModAction(e.target.value as (typeof MODERATION_ACTIONS)[number])
                }
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {MODERATION_ACTIONS.map((act) => (
                  <option key={act} value={act}>
                    {act}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={peerDraft}
                onChange={(e) => setPeerDraft(e.target.value)}
                placeholder="peer-000000000000000000000001"
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="min-w-0 flex-1 rounded-md border px-2 py-1 font-mono"
              />
              <button
                type="button"
                onClick={applyModeration}
                style={accentBtnStyle}
                className="rounded-md border px-3 py-1 font-medium"
              >
                Apply
              </button>
            </div>
            <div className="mt-3 space-y-1 text-xs" style={mutedStyle}>
              <div>Blocked ({vm.moderation.blocked.length}): {vm.moderation.blocked.join(", ") || "none"}</div>
              <div>Pinned ({vm.moderation.pinned.length}): {vm.moderation.pinned.join(", ") || "none"}</div>
              <div>Deprioritized ({vm.moderation.deprioritized.length}): {vm.moderation.deprioritized.join(", ") || "none"}</div>
              <div className="truncate font-mono">
                X-P2P-Exclude-Peers: {vm.moderation.excludeHeader || "(empty)"}
              </div>
            </div>
          </div>

          <div style={cardStyle} className="border p-4">
            <h2 className="mb-3 text-base font-semibold">OpenLife Safety &amp; Governance</h2>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={vm.openLife.userEnabled}
                  onChange={(e) =>
                    dispatch({ type: "UPDATE_OPENLIFE", patch: { userEnabled: e.target.checked } })
                  }
                />
                <span>Enable OpenLife (default OFF)</span>
              </label>
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono ${
                  vm.openLife.status === "RUNNING" ? TONE_CLASS.ok : TONE_CLASS.warn
                }`}
              >
                {vm.openLife.status}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-2">
                <span style={mutedStyle}>Wake interval</span>
                <select
                  value={vm.openLife.wakeIntervalSecs}
                  onChange={(e) =>
                    dispatch({
                      type: "UPDATE_OPENLIFE",
                      patch: { wakeIntervalSecs: Number(e.target.value) },
                    })
                  }
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="rounded-md border px-2 py-1"
                >
                  {OPENLIFE_WAKE_PRESETS.map((preset) => (
                    <option key={preset.seconds} value={preset.seconds}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={vm.openLife.captchaRequired}
                  onChange={(e) =>
                    dispatch({
                      type: "UPDATE_OPENLIFE",
                      patch: { captchaRequired: e.target.checked },
                    })
                  }
                />
                <span>CAPTCHA gate active</span>
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Governance evaluation mode"
                value={govMode}
                onChange={(e) => setGovMode(e.target.value as (typeof GOVERNANCE_MODES)[number])}
                style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                className="rounded-md border px-2 py-1"
              >
                {GOVERNANCE_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {GOVERNANCE_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
              {govMode === "residency_hhi" && (
                <select
                  aria-label="Residency policy tier"
                  value={residencyDraft}
                  onChange={(e) =>
                    setResidencyDraft(e.target.value as (typeof RESIDENCY_OPTIONS)[number])
                  }
                  style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
                  className="rounded-md border px-2 py-1"
                >
                  {RESIDENCY_OPTIONS.map((tier) => (
                    <option key={tier} value={tier}>
                      residency: {tier}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={busyAction !== null || !endpointCheck.ok}
                onClick={() => void runGovernanceCheck()}
                style={{ borderColor: vm.palette.border }}
                className="rounded-md border px-2.5 py-1 disabled:opacity-50"
              >
                {busyAction === "governance" ? "Verifying..." : "Verify Gate"}
              </button>
            </div>
            <p className="mt-2 text-xs" style={mutedStyle}>
              default_enabled={String(vm.openLife.default_enabled)} · captchaBypassAllowed=false ·
              autoClaimAllowed=false
            </p>
            {govSummary && (
              <p className="mt-1 text-xs font-mono" style={mutedStyle}>
                Last validated ({govSummary.mode}): {govSummary.headline} · {govSummary.detail}
              </p>
            )}
          </div>
        </section>

        <section style={cardStyle} className="border p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">CLI Quickstart</h2>
            <button
              type="button"
              onClick={() => void copyQuickstart()}
              style={{ borderColor: vm.palette.border }}
              className="rounded-md border px-3 py-1 text-xs font-medium"
            >
              {copied ? "Copied" : "Copy Commands"}
            </button>
          </div>
          <pre
            style={{ borderColor: vm.palette.border, backgroundColor: vm.palette.bg }}
            className="overflow-x-auto rounded-lg border p-3 font-mono text-xs"
          >
            {vm.cliQuickstart.copyText}
          </pre>
        </section>
      </div>
    </div>
  );
}
