/**
 * nexusPeerRuntime.ts — shared server-side helpers for /api/nexus/* Next.js routes.
 *
 * Security controls (CWE-20, CWE-319, CWE-532, CWE-639, CWE-918):
 *   - Upstream gateway URL validated via resolveNexusP2pBaseUrl (HTTPS off-loopback, no userinfo).
 *   - redirect: "error" + 10 s timeout on every upstream gateway fetch.
 *   - Caller tenant ID derived via SHA-256 prefix (never stores raw API keys or session cookies).
 *   - Peer deny-list persisted atomically at DATA_DIR/nexus-peer-moderation.json (0600, refuses symlinks).
 */
import crypto from "node:crypto";
import path from "node:path";
import { resolveDataDir } from "@/lib/dataPaths";
import {
  deduplicateNexusCatalog,
} from "@omniroute/open-sse/nexus/nexusCatalogDedup.js";
import {
  NEXUS_P2P_DEFAULT_BASE_URL,
  resolveNexusP2pBaseUrl,
} from "@omniroute/open-sse/nexus/nexusP2p.js";
import {
  PeerModerationStore,
} from "@omniroute/open-sse/nexus/nexusPeerModeration.js";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
export { NO_STORE_HEADERS };

let sharedStore: PeerModerationStore | null = null;
let sharedStorePath = "";

export function getModerationStore(): PeerModerationStore {
  const filePath = path.join(resolveDataDir(), "nexus-peer-moderation.json");
  if (!sharedStore || sharedStorePath !== filePath) {
    sharedStore = new PeerModerationStore({ filePath });
    sharedStorePath = filePath;
  }
  return sharedStore;
}

export function deriveTenantId(request: Request): string {
  const auth = request.headers.get("authorization") || "";
  const xKey = request.headers.get("x-api-key") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const token = bearer || xKey.trim();
  if (!token) return "local-loopback";
  return "key-" + crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
}

export function getConfiguredGatewayBase(): string {
  const raw = process.env.NEXUS_GATEWAY_URL || NEXUS_P2P_DEFAULT_BASE_URL;
  return resolveNexusP2pBaseUrl(raw);
}

export async function fetchGatewayJson(suffix: string): Promise<Record<string, unknown> | null> {
  const base = getConfiguredGatewayBase();
  const headers: Record<string, string> = {};
  const apiKey = process.env.NEXUS_GATEWAY_API_KEY || "";
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    const res = await fetch(`${base}${suffix}`, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function loadDeduplicatedCatalog(tenant: string) {
  const store = getModerationStore();
  const [modelsPayload, combosPayload, peersPayload] = await Promise.all([
    fetchGatewayJson("/v1/models"),
    fetchGatewayJson("/v1/combos"),
    fetchGatewayJson("/v1/peers/capabilities"),
  ]);
  const catalog = deduplicateNexusCatalog(modelsPayload || { data: [] }, {
    combosPayload,
    peersPayload,
    blockedPeerIds: store.blockedSet(tenant),
  });
  return { catalog, peersPayload, gatewayReachable: modelsPayload !== null };
}
