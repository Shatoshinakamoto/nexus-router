"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface RangePair {
  min: number;
  max: number;
}

interface CatalogRow {
  id: string;
  virtual?: boolean;
  nexus?: {
    label?: string;
    peer_count?: number;
    eligible_peer_count?: number;
    blocked_peer_count?: number;
    tiers?: string[];
    engines?: string[];
    trust_levels?: string[];
    price_micro_usd_range?: RangePair;
    score_range?: RangePair;
    licence_summary?: string;
  };
}

interface PresetEntry {
  name: string;
  [key: string]: unknown;
}

export default function NexusModelsPage() {
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const [presets, setPresets] = useState<Record<string, PresetEntry>>({});
  const [gateway, setGateway] = useState("");
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [status, setStatus] = useState("Loading deduplicated catalog…");
  const [maxPrice, setMaxPrice] = useState("");
  const [minScore, setMinScore] = useState("");
  const [minPeers, setMinPeers] = useState("1");
  const [trustMin, setTrustMin] = useState("public");
  const [enginePolicy, setEnginePolicy] = useState("auto");
  const [matches, setMatches] = useState<CatalogRow[] | null>(null);
  const [filterError, setFilterError] = useState("");

  const refresh = useCallback(async () => {
    setStatus("Refreshing…");
    try {
      const [catRes, preRes] = await Promise.all([
        fetch("/api/nexus/catalog", { cache: "no-store" }),
        fetch("/api/nexus/presets", { cache: "no-store" }),
      ]);
      const catData = await catRes.json();
      const preData = await preRes.json();
      if (!catRes.ok) throw new Error(catData.error || `HTTP ${catRes.status}`);
      const rows = Array.isArray(catData.data) ? (catData.data as CatalogRow[]) : [];
      setCatalog(rows);
      setGateway(String(catData.gateway || ""));
      setReachable(Boolean(catData.gatewayReachable));
      setPresets((preData.presets as Record<string, PresetEntry>) || {});
      const modelCount = rows.filter((r) => !r.virtual).length;
      setStatus(
        catData.gatewayReachable
          ? `Connected · ${modelCount} canonical models across deduplicated peers.`
          : `Gateway unreachable (${catData.gateway || "default"}) · showing built-in virtual routes only.`
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to load catalog.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const applyFilter = async () => {
    setFilterError("");
    const body: Record<string, unknown> = {
      min_eligible_peers: Number(minPeers || 1),
      trust_min: trustMin,
      engine_policy: enginePolicy,
    };
    if (maxPrice.trim() !== "") body.max_price_micro_usd = Number(maxPrice);
    if (minScore.trim() !== "") body.min_score_floor = Number(minScore);
    try {
      const res = await fetch("/api/nexus/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setMatches(Array.isArray(data.matches) ? (data.matches as CatalogRow[]) : []);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : "Filter failed.");
    }
  };

  const virtualRoutes = catalog.filter((r) => r.virtual && r.nexus?.label);
  const canonicalModels = catalog.filter((r) => !r.virtual);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-text-main">NEXUS Models &amp; Range Combos</h1>
          <p className="text-sm text-text-muted">
            Deduplicated decentralized catalog (1 row per canonical model) · Always-Free Core default
            (<code>max_price_micro_usd: 0</code>)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard/network-peers"
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Network Peers
          </Link>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-surface px-4 py-2 text-xs text-text-muted">
        {status}
        {reachable === false && gateway ? ` · Start nexus-p2p-network at ${gateway} or set NEXUS_GATEWAY_URL.` : ""}
      </div>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-3 text-base font-medium">Generalized Routes (Zero-Config Defaults)</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {virtualRoutes.map((route) => (
            <div key={route.id} className="rounded-lg border border-border bg-surface-secondary p-3">
              <div className="font-mono text-xs font-semibold text-primary">{route.id}</div>
              <div className="mt-1 text-xs text-text-muted">{route.nexus?.label}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-3 text-base font-medium">Deduplicated Model Catalog</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-text-muted">
              <tr>
                <th className="py-2 pr-3">Model</th>
                <th className="py-2 pr-3">Peers (eligible / total)</th>
                <th className="py-2 pr-3">Tiers</th>
                <th className="py-2 pr-3">Engines</th>
                <th className="py-2 pr-3">Trust</th>
                <th className="py-2 pr-3">Price (µUSD)</th>
                <th className="py-2 pr-3">Score</th>
                <th className="py-2">Licence</th>
              </tr>
            </thead>
            <tbody>
              {canonicalModels.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-sm text-text-muted">
                    No upstream peer models discovered yet.
                  </td>
                </tr>
              ) : (
                canonicalModels.map((row) => {
                  const nx = row.nexus || {};
                  const pr = nx.price_micro_usd_range;
                  const sc = nx.score_range;
                  return (
                    <tr key={row.id} className="border-b border-border/60">
                      <td className="py-2 pr-3 font-mono text-xs">{row.id}</td>
                      <td className="py-2 pr-3 text-xs">
                        {nx.eligible_peer_count ?? 0} / {nx.peer_count ?? 0}
                        {nx.blocked_peer_count ? ` (${nx.blocked_peer_count} blocked)` : ""}
                      </td>
                      <td className="py-2 pr-3 text-xs">{(nx.tiers || []).join(", ") || "—"}</td>
                      <td className="py-2 pr-3 text-xs">{(nx.engines || []).join(", ") || "—"}</td>
                      <td className="py-2 pr-3 text-xs">{(nx.trust_levels || []).join(", ") || "—"}</td>
                      <td className="py-2 pr-3 font-mono text-xs">
                        {pr ? `${pr.min} - ${pr.max}` : "—"}
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs">
                        {sc ? `${sc.min} - ${sc.max}` : "—"}
                      </td>
                      <td className="py-2 text-xs">{nx.licence_summary || "unknown"}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-3 text-base font-medium">Range Combo Builder</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Max price (µUSD, 0 = free)</span>
            <input
              type="number"
              min="0"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="any"
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Min score floor (NBS-49)</span>
            <input
              type="number"
              min="0"
              max="1000"
              value={minScore}
              onChange={(e) => setMinScore(e.target.value)}
              placeholder="0"
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Min eligible peers</span>
            <input
              type="number"
              min="1"
              max="500"
              value={minPeers}
              onChange={(e) => setMinPeers(e.target.value)}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Min trust level</span>
            <select
              value={trustMin}
              onChange={(e) => setTrustMin(e.target.value)}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            >
              <option value="public">public</option>
              <option value="trusted">trusted</option>
              <option value="private">private</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Engine policy</span>
            <select
              value={enginePolicy}
              onChange={(e) => setEnginePolicy(e.target.value)}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            >
              <option value="auto">auto</option>
              <option value="ollama">ollama</option>
              <option value="nexus-native">nexus-native</option>
              <option value="nexus-slice">nexus-slice</option>
            </select>
          </label>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={() => void applyFilter()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
          >
            Preview matching models
          </button>
          {filterError && <span className="text-xs text-red-500">{filterError}</span>}
        </div>
        {matches !== null && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-xs">
            {matches.length === 0 ? (
              <li className="text-text-muted">No models match this range rule.</li>
            ) : (
              matches.map((m) => (
                <li key={m.id}>
                  <span className="font-mono">{m.id}</span> ({m.nexus?.eligible_peer_count ?? 0}{" "}
                  eligible peers)
                </li>
              ))
            )}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Global CLI Install &amp; Client Presets</h2>
        <pre className="mb-4 overflow-x-auto rounded-lg border border-border bg-surface-secondary p-3 text-xs">
{`npm install -g git+https://github.com/Shatoshinakamoto/nexus-router.git
nexus-router version
nexus-router start --host 127.0.0.1 --port 20128`}
        </pre>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {Object.values(presets).map((preset) => (
            <div key={preset.name} className="rounded-lg border border-border bg-surface-secondary p-3">
              <div className="mb-1 text-sm font-medium">{preset.name}</div>
              <pre className="overflow-x-auto text-xs">{JSON.stringify(preset, null, 2)}</pre>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
