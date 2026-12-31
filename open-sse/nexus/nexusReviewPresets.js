/**
 * nexusReviewPresets.js — NXR-11 cross-model hostile-judge presets, bounded
 * long-horizon run budget header parser, and SmolSwarm role hints
 * (AUTONOMOUS-LONG-HORIZON-KV-SWARM-PLAN.md).
 *
 * Security controls:
 *   - Pure declarative presets + bounded numeric validation (CWE-20 / CWE-400).
 *   - Enforces generator model family != reviewer model family so models never
 *     grade their own work (Lauren Tan / Anti-Goodhart invariant).
 */

export const MAX_RUN_BUDGET_MICRO_USD = 500_000_000; // $500 hard ceiling per run header

export const SMOLSWARM_ROLES = Object.freeze([
  Object.freeze({ id: "planner", requires_independent_actor: false, description: "Posts typed PLAN waves with disjoint file claims." }),
  Object.freeze({ id: "worker", requires_independent_actor: false, description: "Executes bounded slice and posts CLAIM with evidence hash." }),
  Object.freeze({ id: "verifier", requires_independent_actor: true, description: "Must be a different actor/peer; re-runs checks independently and posts VERIFY." }),
  Object.freeze({ id: "challenger", requires_independent_actor: true, description: "Challenges discrepancies via deterministic tool/fuzzer output or rival model family." }),
]);

export const REVIEW_COMBO_PRESETS = Object.freeze([
  Object.freeze({
    id: "hostile-cross-family-review",
    title: "Cross-Model Hostile Review (Generator != Judge)",
    generator_family: "local-open",
    reviewer_family: "independent-rival",
    requires_distinct_family: true,
    one_way_door_human_required: true,
    description: "Prevents self-grading bias: routes review to a different model family with binary checklist + Anti-Goodhart shadow gate.",
  }),
  Object.freeze({
    id: "long-horizon-40h-wave",
    title: "Long-Horizon Durable Wave (Checkpointed + Budget Cap)",
    generator_family: "balanced",
    reviewer_family: "independent-rival",
    requires_distinct_family: true,
    one_way_door_human_required: true,
    max_wall_hours: 48,
    description: "Designed for multi-day autonomous coding waves with WaitBoard checkpoints, adaptive wakes, and hard spend ceilings.",
  }),
  Object.freeze({
    id: "smolswarm-4-agent-board",
    title: "SmolSwarm 4-Agent Shared Board (No Manager)",
    generator_family: "compact-specialist",
    reviewer_family: "compact-specialist-distinct",
    requires_distinct_family: true,
    one_way_door_human_required: true,
    target_agent_count: 4,
    description: "Teamwork-distilled small-agent topology (plan -> claim -> independent verify -> challenge).",
  }),
]);

/**
 * Validates that generator and reviewer model families differ (prevents self-grading).
 * @param {string} generatorFamily
 * @param {string} reviewerFamily
 * @returns {{ ok: boolean, error?: string }}
 */
export function validateCrossFamilyReview(generatorFamily, reviewerFamily) {
  const g = String(generatorFamily || "").trim().toLowerCase();
  const r = String(reviewerFamily || "").trim().toLowerCase();
  if (!g || !r) return { ok: false, error: "generator_family and reviewer_family are required" };
  if (g === r) return { ok: false, error: "self-grading blocked: reviewer_family must differ from generator_family" };
  return { ok: true };
}

/**
 * Parses bounded X-Nexus-Run-Budget-Usd header into micro-USD safe integer.
 * Returns null if header absent.
 * @param {string | undefined | null} rawHeader
 * @returns {{ ok: boolean, micro_usd: number | null, error?: string }}
 */
export function parseRunBudgetHeader(rawHeader) {
  if (rawHeader === undefined || rawHeader === null || String(rawHeader).trim() === "") {
    return { ok: true, micro_usd: null };
  }
  const s = String(rawHeader).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(s)) {
    return { ok: false, micro_usd: null, error: "invalid X-Nexus-Run-Budget-Usd format" };
  }
  const [whole, frac = ""] = s.split(".");
  const micro = Number(whole) * 1_000_000 + Number(frac.padEnd(6, "0"));
  if (!Number.isSafeInteger(micro) || micro <= 0 || micro > MAX_RUN_BUDGET_MICRO_USD) {
    return { ok: false, micro_usd: null, error: "run budget out of bounds (must be > 0 and <= $500)" };
  }
  return { ok: true, micro_usd: micro };
}

export function listReviewComboPresets() {
  return REVIEW_COMBO_PRESETS;
}

export function listSmolSwarmRoles() {
  return SMOLSWARM_ROLES;
}
