"use client";

/**
 * PXPIPE Dashboard — ported from 9Router `PxpipeClient.js`.
 * Shows live metrics when the optional external `pxpipe-proxy` companion is wired, and otherwise
 * guides operators to OmniRoute's built-in Compression Studio without erroring.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface PxpipeStatus {
  installed?: boolean;
  enabled?: boolean;
  running?: boolean;
  version?: string | null;
  uptimeMs?: number;
  note?: string;
}

interface PxpipeWindow {
  requests: number;
  compressed: number;
  bypassed: number;
  tokensBeforeEst: number;
  tokensAfterEst: number;
  tokensSavedEst: number;
  savedPct: number;
}

export default function PxpipePage() {
  const [status, setStatus] = useState<PxpipeStatus | null>(null);
  const [windowStats, setWindowStats] = useState<PxpipeWindow | null>(null);
  const [installLog, setInstallLog] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, statsRes, logsRes] = await Promise.all([
        fetch("/api/pxpipe/status", { cache: "no-store" }),
        fetch("/api/pxpipe/stats", { cache: "no-store" }),
        fetch("/api/pxpipe/logs", { cache: "no-store" }),
      ]);
      const st = (await statusRes.json().catch(() => ({}))) as PxpipeStatus;
      const sa = (await statsRes.json().catch(() => ({}))) as { windows?: { last7d?: PxpipeWindow } };
      const lg = (await logsRes.json().catch(() => ({}))) as { installLog?: string };
      setStatus(st);
      setWindowStats(sa.windows?.last7d || null);
      setInstallLog(lg.installLog || "");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-text-main">PXPIPE Dashboard (Optional 9Router Companion)</h1>
          <p className="text-sm text-text-muted">
            Optional image-based prompt compression telemetry from 9Router.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard/compression/studio"
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Built-in Compression Studio
          </Link>
          <button
            type="button"
            disabled={loading}
            onClick={() => void refresh()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-xs uppercase text-text-muted">Status</div>
          <div className="mt-1 text-lg font-semibold">
            {!status ? "—" : !status.installed ? "Not installed" : status.running ? "Running" : "Stopped"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-xs uppercase text-text-muted">Version</div>
          <div className="mt-1 text-lg font-semibold">{status?.version ? `v${status.version}` : "—"}</div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-xs uppercase text-text-muted">Requests (7d)</div>
          <div className="mt-1 text-lg font-semibold">{windowStats?.requests ?? 0}</div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-xs uppercase text-text-muted">Saved % (7d)</div>
          <div className="mt-1 text-lg font-semibold">{windowStats?.savedPct ?? 0}%</div>
        </div>
      </div>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Built-in Alternative</h2>
        <p className="text-sm text-text-muted">
          {status?.note ||
            "PXPIPE is not bundled in this build. OmniRoute includes built-in Caveman, RTK, Headroom, Session Dedup, CCR, LLMLingua, and OmniGlyph compression under Compression Studio."}
        </p>
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Install Log</h2>
        {installLog ? (
          <pre className="overflow-x-auto rounded bg-surface-secondary p-3 text-xs">{installLog}</pre>
        ) : (
          <p className="text-xs text-text-muted">No external PXPIPE install log yet.</p>
        )}
      </section>
    </div>
  );
}
