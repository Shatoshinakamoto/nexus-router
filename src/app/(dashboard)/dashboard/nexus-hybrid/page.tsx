"use client";

import { useMemo, useReducer, useState } from "react";
import {
  DEFAULT_ROUTE_ID,
  MODERATION_ACTIONS,
  OPENLIFE_WAKE_PRESETS,
  STUDIO_LAYOUTS,
  STUDIO_THEMES,
  WAIT_DAG_DURATION_PRESETS,
  buildHybridStudioViewModel,
  createHybridStudioState,
  reduceHybridStudioState,
} from "@/shared/components/NexusHybridStudioViewModel.mjs";

const TONE_CLASS = {
  ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-400",
  danger: "border-red-500/40 bg-red-500/10 text-red-400",
  neutral: "border-slate-500/40 bg-slate-500/10 text-slate-400",
} as const;

const LAYOUT_LABELS = {
  "universal-hybrid": "Universal Hybrid",
  omniroute: "OmniRoute",
  "9router": "9Router",
} as const;

const WAKE_EVENT_OPTIONS = ["ci_done", "peer_ready", "manual_wake", "build_ok"] as const;

export default function NexusHybridStudioPage() {
  const [state, dispatch] = useReducer(reduceHybridStudioState, undefined, () =>
    createHybridStudioState()
  );
  const [peerDraft, setPeerDraft] = useState("");
  const [modAction, setModAction] = useState<(typeof MODERATION_ACTIONS)[number]>("block");
  const [timerPresetSecs, setTimerPresetSecs] = useState<number>(60);
  const [wakeEventDraft, setWakeEventDraft] = useState<string>("ci_done");
  const [notice, setNotice] = useState("Ready — focus-free non-interrupting studio.");
  const [copied, setCopied] = useState(false);

  const vm = useMemo(() => buildHybridStudioViewModel(state), [state]);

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

  const applyModeration = () => {
    const trimmed = peerDraft.trim();
    if (!trimmed) {
      setNotice("Enter or select a public peer ID first.");
      return;
    }
    dispatch({ type: "MODERATE_PEER", action: modAction, peerId: trimmed });
    setNotice(`Applied ${modAction} to ${trimmed} (tenant-local).`);
    setPeerDraft("");
  };

  const syncLiveRoute = async (path: string, body: Record<string, unknown>, label: string) => {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (path.endsWith("/physics") && data.telemetry && typeof data.telemetry === "object") {
        dispatch({ type: "SET_PHYSICS", physics: data.telemetry as Record<string, unknown> });
      }
      setNotice(`${label}: HTTP ${res.status}${res.status === 429 ? " (load shed)" : ""}`);
    } catch {
      setNotice(`${label}: proxy endpoint offline — using local studio model.`);
    }
  };

  const copyQuickstart = async () => {
    try {
      await navigator.clipboard.writeText(vm.cliQuickstart.copyText);
      setCopied(true);
      setNotice("Copied CLI quickstart commands.");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setNotice("Clipboard unavailable — select text in the quickstart block.");
    }
  };

  return (
    <div
      data-theme={vm.theme}
      data-layout={vm.layout}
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
              Deduplicated P2P catalog · WaitDAG (15s–15m) · Black-Hole v7.1 physics · OpenLife guard
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Layout mode"
              className="flex gap-1 rounded-lg border p-1"
              style={{ borderColor: vm.palette.border }}
            >
              {STUDIO_LAYOUTS.map((layout) => {
                const active = vm.layout === layout;
                return (
                  <button
                    key={layout}
                    type="button"
                    aria-pressed={active}
                    onClick={() => dispatch({ type: "SET_LAYOUT", layout })}
                    style={active ? accentBtnStyle : { borderColor: "transparent", color: vm.palette.muted }}
                    className="rounded-md border px-2.5 py-1 text-xs font-medium"
                  >
                    {LAYOUT_LABELS[layout]}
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
                    onClick={() => dispatch({ type: "SET_THEME", theme })}
                    style={active ? accentBtnStyle : { borderColor: "transparent", color: vm.palette.muted }}
                    className="rounded-md border px-2.5 py-1 text-xs font-medium capitalize"
                  >
                    {theme}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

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
            <button
              type="button"
              onClick={() =>
                void syncLiveRoute(
                  "/v1/nexus/telemetry/physics",
                  {
                    utilization_rho: vm.physics.rho,
                    free_os_ram_mib: vm.physics.freeRamMiB,
                    nvme_free_gib: vm.physics.nvmeFreeGiB,
                    kv_buckets_bytes: vm.physics.kvBuckets,
                  },
                  "Physics sync"
                )
              }
              style={{ borderColor: vm.palette.border }}
              className="rounded-md border px-3 py-1 text-xs font-medium"
            >
              Sync Live Physics
            </button>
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
                    {lane.active ? `${lane.remainingLabel} / ${lane.durationLabel}` : `woken (${lane.wokenBy ?? "done"})`}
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
            <h2 className="mb-3 text-base font-semibold">OpenLife Safety Switch</h2>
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
              <button
                type="button"
                onClick={() =>
                  void syncLiveRoute(
                    "/v1/nexus/governance/evaluate",
                    { mode: "openlife", payload: vm.openLife },
                    "OpenLife check"
                  )
                }
                style={{ borderColor: vm.palette.border }}
                className="rounded-md border px-2.5 py-1"
              >
                Verify Gate
              </button>
            </div>
            <p className="mt-2 text-xs" style={mutedStyle}>
              default_enabled={String(vm.openLife.default_enabled)} · captchaBypassAllowed=false ·
              autoClaimAllowed=false
            </p>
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
