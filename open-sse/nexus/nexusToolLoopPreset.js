/**
 * nexusToolLoopPreset.js — NXR-10 dual-loop routing presets & content-addressed
 * eval-cache key helper (BLOOD-FTLC-AGENT-WORKFLOW-AND-INTEGRATION-PLAN.md).
 *
 * Security controls:
 *   - Pure declarative presets + SHA-256 digest only (zero external deps).
 *   - Never hashes or echoes raw API keys (CWE-532); binds tenant hash only.
 */
import crypto from "node:crypto";

export const TOOL_LOOP_PRESETS = Object.freeze([
  Object.freeze({
    id: "inner-loop-fast",
    title: "Inner Edit-Check-Fix Loop (Fast)",
    role: "checker",
    preferred_tier: "fast",
    recommended_model: "nexus/auto",
    description:
      "Low-latency route for scoped edit-check-fix loops (cargo check -p, go vet, tsc --noEmit, optional dev-check ftlc or experimental blood check).",
    release_gate_eligible: false,
  }),
  Object.freeze({
    id: "architect-review",
    title: "Architect & Independent Release Review (Strong)",
    role: "reviewer",
    preferred_tier: "apex",
    recommended_model: "nexus/auto",
    description:
      "High-reasoning route for Bloom/SPEC2PROJ architecture, Anti-Goodhart shadow-parity audits, and final release review using Clang/GCC/MSVC/Rust.",
    release_gate_eligible: true,
  }),
  Object.freeze({
    id: "hybrid-dual-loop",
    title: "Hybrid Dual-Loop (Fast Inner + Strong Outer Gate)",
    role: "orchestrator",
    preferred_tier: "balanced",
    recommended_model: "nexus/auto",
    description:
      "Routes fast edit-check-fix iterations to inner-loop-fast and promotes final review / release verification to architect-review.",
    release_gate_eligible: true,
  }),
]);

/**
 * Computes a deterministic tenant-scoped SHA-256 eval-cache key for pure prompts.
 * @param {string} tenantHash
 * @param {string} modelId
 * @param {string} canonicalInput
 * @returns {string}
 */
export function computeEvalCacheKey(tenantHash, modelId, canonicalInput) {
  return crypto
    .createHash("sha256")
    .update("NEXUS-EVAL-CACHE-V1\n")
    .update(String(tenantHash || "local-loopback"))
    .update("\n")
    .update(String(modelId || ""))
    .update("\n")
    .update(String(canonicalInput || ""))
    .digest("hex");
}

export function listToolLoopPresets() {
  return TOOL_LOOP_PRESETS;
}
