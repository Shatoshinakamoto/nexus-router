"use client";

/**
 * Network Wallet dashboard — ported from 9Router `NetworkWalletClient.js` (NSR-32).
 *
 * Security controls:
 *   - Free-peer routing works without any wallet; paid spending stays OFF by default.
 *   - Secret key input is password-masked, cleared immediately on submit, never echoed or logged.
 *   - Key creation/import/removal routes strictly enforce loopback-only access on the server.
 */
import { useCallback, useEffect, useState } from "react";

const MICRO = 1_000_000;
const toUsd = (micro: number | undefined) => (Number(micro || 0) / MICRO).toFixed(2);
const toMicro = (text: string): number | null => {
  const n = Number(String(text).trim());
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
  return Math.round(n * MICRO);
};
const dateText = (sec?: number) => (sec ? new Date(sec * 1000).toISOString().slice(0, 10) : "");

interface WalletStatus {
  address: string | null;
  solanaAddress: string | null;
  passport: {
    enabled: boolean;
    maxPerRequestMicroUsd: number;
    maxPerDayMicroUsd: number;
    expiresAt: number;
    chains: string[];
    sessionDepositMicroUsd: number;
  };
  walletChains: string[];
  pins: Record<string, string>;
  spentTodayMicroUsd: number;
  sessions: Record<string, { depositMicroUsd: number; balanceMicroUsd?: number; expiresAt: number }>;
  spends: Array<{ id: string; at: number; gateway?: string; micro: number; status: string; transaction?: string }>;
}

async function api(path: string, options: RequestInit = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
  return data;
}

export default function NetworkWalletPage() {
  const [state, setState] = useState<WalletStatus | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [importKey, setImportKey] = useState("");
  const [pinUrl, setPinUrl] = useState("");
  const [pinKey, setPinKey] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [caps, setCaps] = useState({
    perRequest: "",
    perDay: "",
    expires: "",
    deposit: "",
    chains: [] as string[],
  });

  const apply = useCallback((data: WalletStatus) => {
    setState(data);
    setCaps({
      perRequest: toUsd(data.passport.maxPerRequestMicroUsd),
      perDay: toUsd(data.passport.maxPerDayMicroUsd),
      expires: dateText(data.passport.expiresAt),
      deposit: toUsd(data.passport.sessionDepositMicroUsd),
      chains: data.passport.chains || [],
    });
  }, []);

  const load = useCallback(async () => {
    const data = (await api("/api/network-wallet")) as unknown as WalletStatus;
    apply(data);
  }, [apply]);

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Failed to load wallet."));
  }, [load]);

  const run = async (fn: () => Promise<unknown>, okText: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      setNotice(okText);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  const createWallet = () =>
    run(
      () => api("/api/network-wallet/key", { method: "POST", body: JSON.stringify({ action: "create" }) }),
      "New spending wallet created."
    );

  const importWallet = () => {
    const secretKeyHex = importKey;
    setImportKey(""); // Drop key from React state immediately before sending.
    return run(
      () =>
        api("/api/network-wallet/key", {
          method: "POST",
          body: JSON.stringify({ action: "import", secretKeyHex }),
        }),
      "Spending key imported."
    );
  };

  const removeWallet = () => {
    setConfirmRemove(false);
    return run(
      () => api("/api/network-wallet/key", { method: "DELETE" }),
      "Spending key removed."
    );
  };

  const saveCaps = () => {
    const maxPerRequestMicroUsd = toMicro(caps.perRequest);
    const maxPerDayMicroUsd = toMicro(caps.perDay);
    const sessionDepositMicroUsd = caps.deposit ? toMicro(caps.deposit) : 0;
    if (maxPerRequestMicroUsd === null || maxPerDayMicroUsd === null || sessionDepositMicroUsd === null) {
      setError("Caps must be dollar amounts like 0.05.");
      return;
    }
    let expiresAt = 0;
    if (caps.expires) {
      const t = Date.parse(`${caps.expires}T23:59:59Z`);
      if (!Number.isFinite(t)) {
        setError("Pick a valid expiry date.");
        return;
      }
      expiresAt = Math.floor(t / 1000);
    }
    void run(
      () =>
        api("/api/network-wallet", {
          method: "PATCH",
          body: JSON.stringify({
            maxPerRequestMicroUsd,
            maxPerDayMicroUsd,
            expiresAt,
            chains: caps.chains,
            sessionDepositMicroUsd,
          }),
        }),
      "Spending caps saved."
    );
  };

  const pinGateway = () =>
    run(
      () =>
        api("/api/network-wallet/pin", {
          method: "POST",
          body: JSON.stringify({ baseUrl: pinUrl, publicKeyHex: pinKey }),
        }),
      "Gateway quote key pinned."
    );

  const unpinGateway = (baseUrl: string) =>
    run(
      () => api("/api/network-wallet/pin", { method: "DELETE", body: JSON.stringify({ baseUrl }) }),
      "Gateway unpinned."
    );

  if (!state) {
    return (
      <div className="p-6 text-sm text-text-muted">
        {error ? <span className="text-red-500">{error}</span> : "Loading network wallet…"}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 p-6">
      <div>
        <h1 className="text-xl font-semibold text-text-main">Network Wallet (Optional)</h1>
        <p className="text-sm text-text-muted">
          Always-Free Core default: free peer routing (<code>max_price_micro_usd: 0</code>) never
          touches a wallet. Enable paid spending only with explicit caps and pinned gateway keys.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/10 p-3 text-sm text-green-500">
          {notice}
        </div>
      )}

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Spending Wallet</h2>
        {state.address ? (
          <div className="flex flex-col gap-2 text-sm">
            <div>
              <span className="text-text-muted">EVM address: </span>
              <code className="break-all">{state.address}</code>
            </div>
            {state.solanaAddress && (
              <div>
                <span className="text-text-muted">Solana address: </span>
                <code className="break-all">{state.solanaAddress}</code>
              </div>
            )}
            <p className="text-xs text-text-muted">
              Encrypted at rest with AES-256-GCM (mode 0600) outside SQLite. The private key can
              never be viewed again.
            </p>
            <div className="mt-1">
              {confirmRemove ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void removeWallet()}
                    className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    Confirm remove key
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemove(false)}
                    className="rounded-md border border-border px-3 py-1.5 text-xs"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmRemove(true)}
                  className="rounded-md border border-red-500/40 px-3 py-1.5 text-xs text-red-500"
                >
                  Remove key
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-text-muted">
              No spending key configured. Create or import a small dedicated key on localhost only.
            </p>
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void createWallet()}
                className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
              >
                Create wallet
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                autoComplete="off"
                value={importKey}
                onChange={(e) => setImportKey(e.target.value)}
                placeholder="Import 64-hex spending key"
                className="min-w-[280px] flex-1 rounded-md border border-border bg-surface-secondary px-3 py-1.5 text-sm"
              />
              <button
                type="button"
                disabled={busy || !importKey.trim()}
                onClick={() => void importWallet()}
                className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
              >
                Import
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">Spending Passport Caps</h2>
          <span className="text-xs text-text-muted">
            Spent today (UTC): ${toUsd(state.spentTodayMicroUsd)} / ${toUsd(state.passport.maxPerDayMicroUsd)}
          </span>
        </div>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={state.passport.enabled}
            disabled={busy || (!state.address && !state.passport.enabled)}
            onChange={(e) =>
              void run(
                () =>
                  api("/api/network-wallet", {
                    method: "PATCH",
                    body: JSON.stringify({ enabled: e.target.checked }),
                  }),
                e.target.checked ? "Paid use enabled." : "Paid use disabled."
              )
            }
          />
          <span>Allow paid jobs within the caps below (default off)</span>
        </label>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Max per request (USD)</span>
            <input
              value={caps.perRequest}
              onChange={(e) => setCaps({ ...caps, perRequest: e.target.value })}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Max per day (USD)</span>
            <input
              value={caps.perDay}
              onChange={(e) => setCaps({ ...caps, perDay: e.target.value })}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Expiry date (optional)</span>
            <input
              type="date"
              value={caps.expires}
              onChange={(e) => setCaps({ ...caps, expires: e.target.value })}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            <span>Session deposit (USD, 0 = off)</span>
            <input
              value={caps.deposit}
              onChange={(e) => setCaps({ ...caps, deposit: e.target.value })}
              className="rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text-main"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs">
          {state.walletChains.map((chain) => (
            <label key={chain} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={caps.chains.includes(chain)}
                onChange={() =>
                  setCaps((c) => ({
                    ...c,
                    chains: c.chains.includes(chain)
                      ? c.chains.filter((x) => x !== chain)
                      : [...c.chains, chain],
                  }))
                }
              />
              <span>{chain}</span>
            </label>
          ))}
        </div>
        <div className="mt-3">
          <button
            type="button"
            disabled={busy}
            onClick={saveCaps}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white"
          >
            Save caps
          </button>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Pinned Gateway Quote Keys</h2>
        <div className="mb-3 flex flex-wrap gap-2">
          <input
            value={pinUrl}
            onChange={(e) => setPinUrl(e.target.value)}
            placeholder="https://gateway.example.net"
            className="min-w-[240px] flex-1 rounded-md border border-border bg-surface-secondary px-3 py-1.5 text-sm"
          />
          <input
            value={pinKey}
            onChange={(e) => setPinKey(e.target.value)}
            placeholder="64-hex Ed25519 gateway pubkey"
            className="min-w-[260px] flex-1 rounded-md border border-border bg-surface-secondary px-3 py-1.5 font-mono text-sm"
          />
          <button
            type="button"
            disabled={busy || !pinUrl.trim() || !pinKey.trim()}
            onClick={() => void pinGateway()}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:border-primary"
          >
            Pin key
          </button>
        </div>
        {Object.entries(state.pins).length === 0 ? (
          <p className="text-xs text-text-muted">No pinned gateways yet.</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {Object.entries(state.pins).map(([gateway, key]) => (
              <li key={gateway} className="flex items-center justify-between gap-2">
                <span className="break-all font-mono">
                  {gateway} → {key.slice(0, 16)}…
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void unpinGateway(gateway)}
                  className="rounded border border-border px-2 py-0.5 hover:border-red-500/40"
                >
                  Unpin
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-4">
        <h2 className="mb-2 text-base font-medium">Recent Payments</h2>
        {state.spends.length === 0 ? (
          <p className="text-xs text-text-muted">No paid jobs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border text-text-muted">
                <tr>
                  <th className="py-1 pr-3">When (UTC)</th>
                  <th className="py-1 pr-3">Gateway</th>
                  <th className="py-1 pr-3">USD</th>
                  <th className="py-1 pr-3">Status</th>
                  <th className="py-1">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {state.spends.map((s) => (
                  <tr key={s.id} className="border-b border-border/50">
                    <td className="py-1 pr-3">{new Date((s.at || 0) * 1000).toISOString().replace("T", " ").slice(0, 19)}</td>
                    <td className="py-1 pr-3 break-all">{s.gateway || "—"}</td>
                    <td className="py-1 pr-3">${toUsd(s.micro)}</td>
                    <td className="py-1 pr-3">{s.status}</td>
                    <td className="py-1 break-all">{s.transaction || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
