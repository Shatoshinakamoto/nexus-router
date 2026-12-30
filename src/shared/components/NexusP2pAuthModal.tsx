"use client";

/**
 * NexusP2pAuthModal.tsx — Universal-account sign-in modal for nexus-p2p gateways (NSR-8).
 *
 * Adapted from 9Router `src/shared/components/NexusP2pAuthModal.js`.
 * Security controls:
 *   - CWE-441: always displays gatewayId + accountService for confirmation before opening sign-in.
 *   - CWE-1022: sets popup.opener = null before navigating to external auth URL.
 *   - CWE-79: renders all gateway strings as React text nodes (no raw HTML injection).
 */
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 1500;

interface SignInConnection {
  id?: string;
  providerSpecificData?: {
    baseUrl?: string;
    gatewayId?: string;
    accountService?: string;
  };
}

interface NexusP2pAuthModalProps {
  isOpen: boolean;
  connection?: SignInConnection | null;
  onSuccess?: () => void;
  onClose: () => void;
}

async function sendStep(step: string, fields: Record<string, unknown> = {}) {
  const res = await fetch("/api/oauth/nexus-p2p/sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ step, ...fields }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === "string" ? data.error : "The sign-in failed.");
  }
  return data;
}

export default function NexusP2pAuthModal({
  isOpen,
  connection,
  onSuccess,
  onClose,
}: NexusP2pAuthModalProps) {
  const saved = connection?.providerSpecificData || {};
  const [phase, setPhase] = useState<"address" | "confirm" | "browser">("address");
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl || "");
  const [gatewayId, setGatewayId] = useState(saved.gatewayId || "");
  const [service, setService] = useState(saved.accountService || "");
  const [services, setServices] = useState<string[]>([]);
  const [typed, setTyped] = useState(false);
  const [attempt, setAttempt] = useState<{ state: string; authUrl: string } | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attemptRef = useRef<string | null>(null);

  const settle = useCallback(
    (result: Record<string, unknown>) => {
      if (result.status === "pending") return;
      attemptRef.current = null;
      setAttempt(null);
      if (result.status === "done") {
        onSuccess?.();
        return;
      }
      setError(typeof result.error === "string" ? result.error : "The sign-in failed.");
      setPhase("confirm");
    },
    [onSuccess]
  );

  useEffect(() => {
    if (!attempt) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const result = await sendStep("status", { state: attempt.state });
        if (stopped) return;
        settle(result);
        if (result.status !== "pending") return;
      } catch (err) {
        if (stopped) return;
        settle({ status: "error", error: err instanceof Error ? err.message : "Sign-in failed." });
        return;
      }
      timer = setTimeout(ask, POLL_MS);
    };
    timer = setTimeout(ask, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [attempt, settle]);

  useEffect(
    () => () => {
      if (attemptRef.current) {
        void sendStep("cancel", { state: attemptRef.current }).catch(() => {});
      }
    },
    []
  );

  if (!isOpen) return null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  const lookUp = () =>
    run(async () => {
      try {
        const info = await sendStep("look-up", { baseUrl });
        const list = Array.isArray(info.accountServices) ? (info.accountServices as string[]) : [];
        setGatewayId(String(info.gatewayId || ""));
        setServices(list);
        setService(list[0] || "");
        setTyped(false);
      } catch (err) {
        setServices([]);
        setTyped(true);
        setError(err instanceof Error ? err.message : "Lookup failed; enter values manually.");
      }
      setPhase("confirm");
    });

  const start = () => {
    const popup = window.open("about:blank", "_blank", "width=600,height=760");
    return run(async () => {
      try {
        const next = await sendStep("start", {
          baseUrl,
          gatewayId,
          accountService: service,
          ...(connection?.id ? { reconnectConnectionId: connection.id } : {}),
        });
        const state = String(next.state || "");
        const authUrl = String(next.authUrl || "");
        attemptRef.current = state;
        setAttempt({ state, authUrl });
        setPhase("browser");
        if (popup) {
          popup.opener = null; // SECURITY: prevent opener access (CWE-1022).
          popup.location.replace(authUrl);
        }
      } catch (err) {
        popup?.close();
        throw err;
      }
    });
  };

  const back = () => {
    if (attemptRef.current) {
      void sendStep("cancel", { state: attemptRef.current }).catch(() => {});
    }
    attemptRef.current = null;
    setAttempt(null);
    setError("");
    setPhase(phase === "browser" ? "confirm" : "address");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in to a NEXUS P2P gateway"
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-surface p-6 text-text-main shadow-xl">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">Sign in to a NEXUS P2P gateway</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-text-muted hover:text-text-main"
          >
            Close
          </button>
        </div>

        <div className="flex flex-col gap-4">
          {phase === "address" && (
            <>
              <p className="text-sm text-text-muted">
                Use your universal account instead of an API key. NEXUS Router asks the gateway where
                to sign in.
              </p>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-text-muted">Gateway address</span>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://gateway.example.net"
                  className="rounded-md border border-border bg-surface-secondary px-3 py-2 text-sm text-text-main"
                />
              </label>
            </>
          )}

          {phase === "confirm" && (
            <>
              <p className="text-sm text-text-muted">
                {typed
                  ? "Enter the values the gateway operator provided."
                  : "Continue only if you recognize this gateway and trust the account service below."}
              </p>
              <p className="break-all text-sm">
                Gateway: <strong>{baseUrl}</strong>
              </p>
              {typed ? (
                <>
                  <input
                    value={gatewayId}
                    onChange={(e) => setGatewayId(e.target.value)}
                    placeholder="my-gateway"
                    className="rounded-md border border-border bg-surface-secondary px-3 py-2 text-sm"
                  />
                  <input
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                    placeholder="https://accounts.example.net"
                    className="rounded-md border border-border bg-surface-secondary px-3 py-2 text-sm"
                  />
                </>
              ) : (
                <>
                  <p className="break-all text-sm">
                    Gateway ID: <strong>{gatewayId}</strong>
                  </p>
                  {services.length > 1 ? (
                    <select
                      value={service}
                      onChange={(e) => setService(e.target.value)}
                      className="rounded-md border border-border bg-surface-secondary px-3 py-2 text-sm"
                    >
                      {services.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="break-all text-sm">
                      Account service: <strong>{service}</strong>
                    </p>
                  )}
                </>
              )}
              <p className="text-xs text-text-muted">
                This authorization allows model inference and agent runs on the chosen gateway only.
              </p>
            </>
          )}

          {phase === "browser" && (
            <>
              <p className="text-sm">
                Finish signing in inside the opened browser window. This dialog advances
                automatically.
              </p>
              {attempt?.authUrl && (
                <p className="text-xs text-text-muted">
                  No window?{" "}
                  <a
                    href={attempt.authUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline"
                  >
                    Open sign-in page
                  </a>
                </p>
              )}
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                <span>If redirected to an error page, paste the full browser URL here:</span>
                <input
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder="http://127.0.0.1:..."
                  className="rounded-md border border-border bg-surface-secondary px-3 py-2 text-sm text-text-main"
                />
              </label>
            </>
          )}

          {error && (
            <p className="text-sm text-red-500" role="alert">
              {error}
            </p>
          )}

          <div className="flex gap-2">
            {phase !== "address" && (
              <button
                type="button"
                onClick={back}
                disabled={busy}
                className="rounded-md border border-border px-3 py-2 text-sm hover:border-primary"
              >
                Back
              </button>
            )}
            {phase === "address" && (
              <button
                type="button"
                onClick={lookUp}
                disabled={busy || !baseUrl.trim()}
                className="flex-1 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? "Checking…" : "Continue"}
              </button>
            )}
            {phase === "confirm" && (
              <button
                type="button"
                onClick={start}
                disabled={busy || !gatewayId.trim() || !service.trim()}
                className="flex-1 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? "Opening…" : "Sign in"}
              </button>
            )}
            {phase === "browser" && attempt && (
              <button
                type="button"
                onClick={() =>
                  run(async () =>
                    settle(await sendStep("finish", { state: attempt.state, address: callbackUrl }))
                  )
                }
                disabled={busy || !callbackUrl.trim()}
                className="flex-1 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? "Finishing…" : "Finish"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
