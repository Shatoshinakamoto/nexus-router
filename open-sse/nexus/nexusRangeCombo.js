/**
 * nexusRangeCombo.js — NXR-04 range-based combo rule validator, matcher, and cloud<->network fallback.
 *
 * Replaces clicking 50 duplicate peer-model rows with concise declarative ranges:
 *   tiers, min_score_floor (NBS-49), max_price_micro_usd (0 = free peers only!),
 *   min_eligible_peers, trust_min, engine_policy, and exclude_peer_ids.
 *
 * Security: strict allow-lists and finite numeric bounds (CWE-20, CWE-400).
 */
import { ENGINES } from "./nexusP2p.js";

const TRUST_RANK = Object.freeze({ public: 0, trusted: 1, private: 2 });
const ENGINE_SET = new Set(ENGINES);
const TIER_RE = /^[A-Za-z0-9_-]{1,32}$/;
const FALLBACK_STATUSES = new Set([402, 429, 502, 503, 504]);
const SPILL_MODE_SET = new Set(["none", "cpu_inplace", "nvme_direct", "os_paged_spill"]);

export function validateRangeComboRule(rule) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
    throw new Error("combo rule must be an object");
  }
  const tiers = rule.tiers == null ? [] : Array.isArray(rule.tiers) ? rule.tiers : null;
  if (!tiers || tiers.length > 8 || !tiers.every((t) => typeof t === "string" && TIER_RE.test(t))) {
    throw new Error("tiers must be an array of up to 8 valid tier names");
  }
  const minScore = rule.min_score_floor == null ? null : Number(rule.min_score_floor);
  if (minScore !== null && (!Number.isFinite(minScore) || minScore < 0 || minScore > 1000)) {
    throw new Error("min_score_floor must be in [0, 1000]");
  }
  const maxPrice = rule.max_price_micro_usd == null ? null : Number(rule.max_price_micro_usd);
  if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < 0)) {
    throw new Error("max_price_micro_usd must be >= 0");
  }
  const minEligible = rule.min_eligible_peers == null ? 1 : Number(rule.min_eligible_peers);
  if (!Number.isInteger(minEligible) || minEligible < 1 || minEligible > 500) {
    throw new Error("min_eligible_peers must be an integer in [1, 500]");
  }
  const trustMin = rule.trust_min == null ? "public" : String(rule.trust_min).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(TRUST_RANK, trustMin)) {
    throw new Error("trust_min must be public, trusted, or private");
  }
  const enginePolicy = rule.engine_policy == null ? "auto" : String(rule.engine_policy).toLowerCase();
  if (!ENGINE_SET.has(enginePolicy)) {
    throw new Error(`engine_policy must be one of ${ENGINES.join(", ")}`);
  }
  const excludeSpillModes =
    rule.exclude_spill_modes == null
      ? []
      : Array.isArray(rule.exclude_spill_modes)
        ? rule.exclude_spill_modes
        : null;
  if (
    !excludeSpillModes ||
    excludeSpillModes.length > 4 ||
    !excludeSpillModes.every((m) => typeof m === "string" && SPILL_MODE_SET.has(m))
  ) {
    throw new Error("exclude_spill_modes must contain valid spill mode strings");
  }
  const minFreeOsRamMiB = rule.min_free_os_ram_mib == null ? null : Number(rule.min_free_os_ram_mib);
  if (minFreeOsRamMiB !== null && (!Number.isFinite(minFreeOsRamMiB) || minFreeOsRamMiB < 0)) {
    throw new Error("min_free_os_ram_mib must be finite >= 0");
  }
  return {
    tiers: [...new Set(tiers)],
    min_score_floor: minScore,
    max_price_micro_usd: maxPrice,
    min_eligible_peers: minEligible,
    trust_min: trustMin,
    engine_policy: enginePolicy,
    exclude_spill_modes: [...new Set(excludeSpillModes)],
    min_free_os_ram_mib: minFreeOsRamMiB,
  };
}

/**
 * Filter deduplicated catalog entries matching a validated range-based combo rule.
 * @param {Array<object>} catalog - output from deduplicateNexusCatalog
 * @param {object} rawRule
 * @returns {Array<object>}
 */
export function filterCatalogByRangeRule(catalog, rawRule) {
  const rule = validateRangeComboRule(rawRule);
  const minTrustRank = TRUST_RANK[rule.trust_min];
  return (Array.isArray(catalog) ? catalog : []).filter((entry) => {
    if (!entry || entry.virtual) return false;
    const nx = entry.nexus || {};
    if ((nx.eligible_peer_count || 0) < rule.min_eligible_peers) return false;
    if (rule.tiers.length > 0) {
      const hasTier = Array.isArray(nx.tiers) && nx.tiers.some((t) => rule.tiers.includes(t));
      if (!hasTier) return false;
    }
    if (rule.engine_policy !== "auto" && Array.isArray(nx.engines) && nx.engines.length > 0) {
      if (!nx.engines.includes(rule.engine_policy)) return false;
    }
    if (minTrustRank > 0) {
      const levels = Array.isArray(nx.trust_levels) ? nx.trust_levels : [];
      if (!levels.some((l) => (TRUST_RANK[l] ?? -1) >= minTrustRank)) return false;
    }
    if (rule.max_price_micro_usd !== null && nx.price_micro_usd_range) {
      if (nx.price_micro_usd_range.min > rule.max_price_micro_usd) return false;
    }
    if (rule.min_score_floor !== null) {
      if (!nx.score_range || nx.score_range.max < rule.min_score_floor) return false;
    }
    if (rule.exclude_spill_modes.length > 0 && Array.isArray(nx.spill_modes) && nx.spill_modes.length > 0) {
      if (nx.spill_modes.every((m) => rule.exclude_spill_modes.includes(m))) return false;
    }
    if (rule.min_free_os_ram_mib !== null && typeof nx.min_free_os_ram_mib === "number") {
      if (nx.min_free_os_ram_mib < rule.min_free_os_ram_mib) return false;
    }
    return true;
  });
}

/**
 * Returns true when an upstream cloud HTTP status should fail over to `nexus/auto`.
 * Covers quota exhaustion (429), billing exhaustion (402), and transient gateway outages.
 * @param {number} status
 */
export function shouldFallbackToNetwork(status) {
  return FALLBACK_STATUSES.has(Number(status));
}
