/**
 * nexusCatalogDedup.js — NXR-03 canonical deduplicated model catalog & generalized routing rows.
 *
 * Problem solved: naive peer-by-model expansion emits 500 dropdown rows for 10 models x 50 peers,
 * breaking pickers and combo editors. This module collapses peers serving the same canonical model
 * into ONE model row with peer counts, tier/engine/trust sets, price range, score range, and
 * licence summary — while exposing generalized `nexus/auto`, `nexus/tier/*`, and
 * `nexus/pool/distributed` virtual routes.
 *
 * Security controls (CWE-20, CWE-117, CWE-400, CWE-770):
 *   - Strict allow-list regexes on model IDs, tier names, engines, trust levels, and combo IDs.
 *   - Hard caps MAX_CATALOG_MODELS (2000), MAX_PEERS_PER_MODEL (500), MAX_COMBOS (200).
 *   - Peer IDs never leak raw admin 40-hex node IDs into consumer rows when public IDs are absent.
 */
import { ENGINES } from "./nexusP2p.js";

export const MAX_CATALOG_MODELS = 2000;
export const MAX_PEERS_PER_MODEL = 500;
export const MAX_COMBOS = 200;

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const TIER_RE = /^[A-Za-z0-9_-]{1,32}$/;
const COMBO_ID_RE = /^combo:[a-z0-9][a-z0-9-]{0,31}$/;
const LICENCE_RE = /^[A-Za-z0-9._:+() -]{1,64}$/;
const TRUST_LEVELS = new Set(["public", "trusted", "private"]);
const PUBLIC_PEER_ID_RE = /^peer-[0-9a-f]{24}$/;
const ENGINE_SET = new Set(ENGINES);

export const GENERALIZED_ROUTES = Object.freeze([
  { id: "nexus/auto", label: "Auto (gateway default routing)", headers: { "X-P2P-Engine-Policy": "auto" } },
  { id: "nexus/tier/edge", label: "Tier: edge (small, fast, low-cost/free)", headers: { "X-P2P-Cluster": "edge", "X-P2P-Route": "custom:edge" } },
  { id: "nexus/tier/mid", label: "Tier: mid (balanced coding & chat)", headers: { "X-P2P-Cluster": "mid", "X-P2P-Route": "custom:mid" } },
  { id: "nexus/tier/apex", label: "Tier: apex (large high-VRAM flagship)", headers: { "X-P2P-Cluster": "apex", "X-P2P-Route": "custom:apex" } },
  { id: "nexus/tier/climb-up", label: "Route: climb up tiers (small -> large)", headers: { "X-P2P-Route": "climb-up", "X-P2P-Mode": "climb" } },
  { id: "nexus/tier/climb-down", label: "Route: climb down tiers (large -> small)", headers: { "X-P2P-Route": "climb-down", "X-P2P-Mode": "climb" } },
  { id: "nexus/pool/distributed", label: "Pool: distributed split-model cluster", headers: { "X-P2P-Cluster": "distributed" } },
]);

/**
 * Strip an optional leading `nexus/` namespace prefix.
 * @param {string} id
 * @returns {string}
 */
export function stripNexusPrefix(id) {
  const s = typeof id === "string" ? id.trim() : "";
  return s.startsWith("nexus/") ? s.slice("nexus/".length) : s;
}

/**
 * Resolve a generalized route alias (e.g. `nexus/auto`, `nexus/tier/edge`, `nexus/combo:fast`)
 * into normalized gateway headers and bare model id. Returns null for ordinary models.
 * @param {string} modelId
 * @returns {{ model: string, headers: Record<string, string>, virtual: true } | null}
 */
export function resolveGeneralizedRoute(modelId) {
  const raw = typeof modelId === "string" ? modelId.trim() : "";
  const match = GENERALIZED_ROUTES.find((r) => r.id === raw || r.id === `nexus/${raw}`);
  if (match) {
    const bare = match.id === "nexus/auto" || match.id.startsWith("nexus/tier/") || match.id === "nexus/pool/distributed"
      ? "auto"
      : stripNexusPrefix(match.id);
    return { model: bare, headers: { ...match.headers }, virtual: true };
  }
  const stripped = stripNexusPrefix(raw);
  if (COMBO_ID_RE.test(stripped)) {
    return { model: stripped, headers: {}, virtual: true };
  }
  return null;
}

function cleanLicence(val) {
  if (typeof val !== "string") return "";
  const t = val.trim();
  return LICENCE_RE.test(t) ? t : "";
}

function pushRange(cur, val) {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return cur;
  if (!cur) return { min: val, max: val };
  return { min: Math.min(cur.min, val), max: Math.max(cur.max, val) };
}

/**
 * Deduplicate raw gateway `/v1/models` entries (and optional `/v1/peers/capabilities` rows)
 * into one canonical entry per model with accurate peer counts, blocked counts, and ranges.
 *
 * @param {{ data?: Array<object> }} modelsPayload - gateway `/v1/models` body
 * @param {{ combosPayload?: { data?: Array<object> } | null, peersPayload?: { data?: Array<object> } | null, blockedPeerIds?: Set<string> }} [opts]
 * @returns {Array<object>}
 */
export function deduplicateNexusCatalog(modelsPayload, opts = {}) {
  const blocked = opts.blockedPeerIds instanceof Set ? opts.blockedPeerIds : new Set();
  const buckets = new Map();

  const ensureBucket = (bareId) => {
    let b = buckets.get(bareId);
    if (!b) {
      b = {
        id: bareId,
        peerIds: new Set(),
        explicitCount: 0,
        blockedIds: new Set(),
        tiers: new Set(),
        engines: new Set(),
        trustLevels: new Set(),
        priceRange: null,
        scoreRange: null,
        licences: new Set(),
        embeddings: false,
      };
      buckets.set(bareId, b);
    }
    return b;
  };

  const rawModels = Array.isArray(modelsPayload?.data) ? modelsPayload.data : [];
  for (const row of rawModels) {
    if (buckets.size >= MAX_CATALOG_MODELS && !buckets.has(stripNexusPrefix(row?.id || ""))) break;
    const bare = stripNexusPrefix(row?.id || "");
    if (!MODEL_ID_RE.test(bare)) continue;
    const b = ensureBucket(bare);

    const p2p = row?.p2p && typeof row.p2p === "object" ? row.p2p : {};
    const peerId = typeof p2p.peer_id === "string" && PUBLIC_PEER_ID_RE.test(p2p.peer_id)
      ? p2p.peer_id
      : (typeof row?.peer_id === "string" && PUBLIC_PEER_ID_RE.test(row.peer_id) ? row.peer_id : "");

    if (peerId && b.peerIds.size < MAX_PEERS_PER_MODEL) {
      b.peerIds.add(peerId);
      if (blocked.has(peerId)) b.blockedIds.add(peerId);
    } else if (Number.isInteger(p2p.peer_count) && p2p.peer_count > 0) {
      b.explicitCount = Math.max(b.explicitCount, Math.min(p2p.peer_count, MAX_PEERS_PER_MODEL));
    } else if (b.peerIds.size === 0 && b.explicitCount === 0) {
      b.explicitCount = 1;
    }

    for (const t of Array.isArray(p2p.clusters) ? p2p.clusters : []) {
      if (typeof t === "string" && TIER_RE.test(t)) b.tiers.add(t);
    }
    if (typeof p2p.tier === "string" && TIER_RE.test(p2p.tier)) b.tiers.add(p2p.tier);

    for (const e of Array.isArray(p2p.engines) ? p2p.engines : []) {
      if (typeof e === "string" && ENGINE_SET.has(e)) b.engines.add(e);
    }
    if (typeof p2p.engine === "string" && ENGINE_SET.has(p2p.engine)) b.engines.add(p2p.engine);

    for (const tr of Array.isArray(p2p.trust_levels) ? p2p.trust_levels : []) {
      if (typeof tr === "string" && TRUST_LEVELS.has(tr)) b.trustLevels.add(tr);
    }
    if (typeof p2p.trust === "string" && TRUST_LEVELS.has(p2p.trust)) b.trustLevels.add(p2p.trust);

    b.priceRange = pushRange(b.priceRange, p2p.price_micro_usd);
    if (p2p.price_micro_usd_range && typeof p2p.price_micro_usd_range === "object") {
      b.priceRange = pushRange(b.priceRange, p2p.price_micro_usd_range.min);
      b.priceRange = pushRange(b.priceRange, p2p.price_micro_usd_range.max);
    }
    b.scoreRange = pushRange(b.scoreRange, p2p.score);
    if (p2p.score_range && typeof p2p.score_range === "object") {
      b.scoreRange = pushRange(b.scoreRange, p2p.score_range.min);
      b.scoreRange = pushRange(b.scoreRange, p2p.score_range.max);
    }
    const lic = cleanLicence(p2p.licence || p2p.license || "");
    if (lic) b.licences.add(lic);
    if (p2p.embeddings === true) b.embeddings = true;
  }

  // Enrich with peer capability rows when available.
  const peerRows = Array.isArray(opts.peersPayload?.data) ? opts.peersPayload.data : [];
  for (const peer of peerRows.slice(0, MAX_PEERS_PER_MODEL)) {
    const pid = typeof peer?.peer_id === "string" && PUBLIC_PEER_ID_RE.test(peer.peer_id) ? peer.peer_id : "";
    if (!pid) continue;
    for (const m of Array.isArray(peer?.models) ? peer.models : []) {
      const bare = stripNexusPrefix(m);
      const b = buckets.get(bare);
      if (!b || b.peerIds.size >= MAX_PEERS_PER_MODEL) continue;
      b.peerIds.add(pid);
      if (blocked.has(pid)) b.blockedIds.add(pid);
      if (typeof peer.tier === "string" && TIER_RE.test(peer.tier)) b.tiers.add(peer.tier);
      if (typeof peer.engine === "string" && ENGINE_SET.has(peer.engine)) b.engines.add(peer.engine);
      if (typeof peer.trust === "string" && TRUST_LEVELS.has(peer.trust)) b.trustLevels.add(peer.trust);
      b.priceRange = pushRange(b.priceRange, peer.price_micro_usd);
      b.scoreRange = pushRange(b.scoreRange, peer.score);
    }
  }

  const out = [];
  for (const r of GENERALIZED_ROUTES) {
    out.push({
      id: r.id,
      object: "model",
      owned_by: "nexus-p2p",
      virtual: true,
      nexus: { label: r.label, route_headers: { ...r.headers } },
    });
  }

  for (const c of (Array.isArray(opts.combosPayload?.data) ? opts.combosPayload.data : []).slice(0, MAX_COMBOS)) {
    const cid = typeof c?.id === "string" ? stripNexusPrefix(c.id) : "";
    if (!COMBO_ID_RE.test(cid)) continue;
    out.push({
      id: `nexus/${cid}`,
      object: "model",
      owned_by: "nexus-p2p",
      virtual: true,
      nexus: {
        combo_id: cid,
        model_count: Number.isInteger(c?.models) && c.models >= 0 ? c.models : 0,
      },
    });
  }

  for (const b of buckets.values()) {
    const peerCount = b.peerIds.size > 0 ? b.peerIds.size : b.explicitCount;
    const blockedCount = b.blockedIds.size;
    const eligibleCount = Math.max(0, peerCount - blockedCount);
    const licences = [...b.licences].sort();
    out.push({
      id: `nexus/${b.id}`,
      object: "model",
      owned_by: "nexus-p2p",
      ...(b.embeddings ? { kind: "embedding" } : {}),
      nexus: {
        peer_count: peerCount,
        eligible_peer_count: eligibleCount,
        blocked_peer_count: blockedCount,
        tiers: [...b.tiers].sort(),
        engines: [...b.engines].sort(),
        trust_levels: [...b.trustLevels].sort(),
        price_micro_usd_range: b.priceRange,
        score_range: b.scoreRange,
        licence_summary: licences.length === 0 ? "unknown" : licences.join(", "),
      },
    });
  }

  return out;
}
