"use client";

import { useCallback, useEffect, useState } from "react";
import NexusP2pAuthModal from "@/shared/components/NexusP2pAuthModal";

interface PeerRow {
  peer_id?: string;
  tier?: string;
  engine?: string;
  trust?: string;
  models?: string[];
}

interface ModerationSummary {
  blocked: string[];
  pinned: string[];
  deprioritized: string[];
}

export default function NetworkPeersPage() {
  const [peers, setPeers] = useState<PeerRow[]>([]);
  const [moderation, setModeration] = useState<ModerationSummary>({
    blocked: [],
    pinned: [],
    deprioritized: [],
  });
  const [excludeHeader, setExcludeHeader] = useState("");
  const [peerIdInput, setPeerIdInput] = useState("");
  const [status, setStatus] = useState("Loading peer state…");
  const [error, setError] = useState("");
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/nexus/peers", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setPeers(Array.isArray(data.peers) ? (data.peers as PeerRow[]) : []);
      setModeration(
        data.moderation || {
          blocked: [],
          pinned: [],
          deprioritized: [],
        }
      );
      setExcludeHeader(String(data.exclude_header || ""));
      setStatus(
        data.gatewayReachable
          ? `Connected to ${data.gateway}`
          : `Gateway unreachable (${data.gateway}) — local moderation lists remain active.`
      );
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load peers.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const moderate = async (
    action: "block" | "unblock" | "pin" | "deprioritize",
    explicitPeerId?: string
  ) => {
    const target = (explicitPeerId ?? peerIdInput).trim();
    if (!target) return;
    setError("");
    try {
      const res = await fetch("/api/nexus/peers/moderate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, peer_id: target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setModeration(data.moderation);
      setExcludeHeader(String(data.exclude_header || ""));
      setStatus(`Applied ${action} to ${target}`);
      if (!explicitPeerId) setPeerIdInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Moderation action refused.");
    }
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-text-main">Network Peers &amp; Moderation</h1>
          <p className="text-sm text-text-muted">
            Tenant-scoped consumer deny-list, pinning, and <code>X-P2P-Exclude-Peers</code> header
            preview (max 64 hashed public IDs).
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Sign in to Gateway
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-surface px-4 py-2 text-xs text-text-muted">
        {status}
      </div>
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-500">
          {error}
        </div>
      )}

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-1 text-base font-medium">Consumer Moderation Controls</h2>
        <p className="mb-3 text-xs text-text-muted">
          Local consumer blocks affect your tenant&apos;s routing immediately and never mutate
          other tenants. Gateway-wide quarantine requires an admin token on the gateway (
          <code>POST /v1/admin/nodes/state</code>).
        </p>
        <div className="mb-4 flex flex-wrap gap-2">
          <input
            value={peerIdInput}
            onChange={(e) => setPeerIdInput(e.target.value)}
            placeholder="peer-000000000000000000000001"
            className="min-w-[290px] flex-1 rounded-md border border-border bg-surface-secondary px-3 py-1.5 font-mono text-sm text-text-main"
          />
          <button
            type="button"
            onClick={() => void moderate("block")}
            className="rounded-md border border-red-500/40 px-3 py-1.5 text-sm text-red-500 hover:bg-red-500/10"
          >
            Block
          </button>
          <button
            type="button"
            onClick={() => void moderate("unblock")}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Unblock
          </button>
          <button
            type="button"
            onClick={() => void moderate("pin")}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Pin
          </button>
          <button
            type="button"
            onClick={() => void moderate("deprioritize")}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Deprioritize
          </button>
        </div>

        <div className="mb-4">
          <div className="mb-1 text-xs text-text-muted">
            Active <code>X-P2P-Exclude-Peers</code> header:
          </div>
          <pre className="overflow-x-auto rounded-lg border border-border bg-surface-secondary p-2 text-xs">
            {excludeHeader || "(empty)"}
          </pre>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(["blocked", "pinned", "deprioritized"] as const).map((key) => (
            <div key={key} className="rounded-lg border border-border bg-surface-secondary p-3">
              <div className="mb-1 text-xs font-semibold uppercase text-text-muted">{key}</div>
              <div className="break-all font-mono text-xs">
                {moderation[key]?.length ? moderation[key].join(", ") : "(none)"}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-3 text-base font-medium">Discovered Online Peers</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-text-muted">
              <tr>
                <th className="py-2 pr-3">Peer ID</th>
                <th className="py-2 pr-3">Tier</th>
                <th className="py-2 pr-3">Engine</th>
                <th className="py-2 pr-3">Trust</th>
                <th className="py-2 pr-3">Models</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {peers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-sm text-text-muted">
                    No online peer capability rows returned by gateway.
                  </td>
                </tr>
              ) : (
                peers.map((peer, idx) => (
                  <tr key={peer.peer_id || String(idx)} className="border-b border-border/60">
                    <td className="py-2 pr-3 font-mono text-xs">{peer.peer_id || "—"}</td>
                    <td className="py-2 pr-3 text-xs">{peer.tier || "—"}</td>
                    <td className="py-2 pr-3 text-xs">{peer.engine || "—"}</td>
                    <td className="py-2 pr-3 text-xs">{peer.trust || "—"}</td>
                    <td className="py-2 pr-3 text-xs">
                      {Array.isArray(peer.models) ? peer.models.join(", ") : "—"}
                    </td>
                    <td className="py-2">
                      {peer.peer_id && (
                        <button
                          type="button"
                          onClick={() => void moderate("block", peer.peer_id)}
                          className="rounded-md border border-red-500/40 px-2 py-1 text-xs text-red-500 hover:bg-red-500/10"
                        >
                          Block
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <NexusP2pAuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={() => {
          setAuthModalOpen(false);
          void load();
        }}
      />
    </div>
  );
}
