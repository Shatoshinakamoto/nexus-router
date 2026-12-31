/**
 * nexusLoopPool.js — NXR-12 homogeneous Dory 2.0 loop-count k-pool routing
 * (prevents 173 -> 67 tok/s mixed-batch slowdown), MaxxBot ephemeral unload
 * hint, and Smith Chart Möbius |Γ| impedance helper.
 *
 * Security controls: pure bounded numeric validation (CWE-20 / CWE-400).
 */

export const VALID_LOOP_K = Object.freeze([1, 2, 3, 4]);

/**
 * Parses X-Nexus-Loop-K header to isolate homogeneous k-pools (Dory 2.0).
 * @param {string | undefined | null} rawHeader
 * @returns {{ ok: boolean, loop_k: number | null, pool_tag: string | null, error?: string }}
 */
export function parseLoopPoolHeader(rawHeader) {
  if (rawHeader === undefined || rawHeader === null || String(rawHeader).trim() === "") {
    return { ok: true, loop_k: null, pool_tag: null };
  }
  const s = String(rawHeader).trim();
  if (!/^[1-4]$/.test(s)) {
    return { ok: false, loop_k: null, pool_tag: null, error: "X-Nexus-Loop-K must be an integer in 1..4" };
  }
  const k = Number(s);
  return { ok: true, loop_k: k, pool_tag: `loop-k-${k}` };
}

/**
 * Computes Smith Chart Möbius reflection Γ = (z - 1) / (z + 1) for real normalized
 * fetch/compute ratio z = tFetch / tCompute (z >= 0). |Γ| ≈ 0 => matched; |Γ| -> 1 => stalled.
 * @param {number} tFetchMs
 * @param {number} tComputeMs
 * @returns {{ z: number, gamma: number, abs_gamma: number, status: string }}
 */
export function computeMobiusImpedance(tFetchMs, tComputeMs) {
  if (!Number.isFinite(tFetchMs) || !Number.isFinite(tComputeMs) || tFetchMs < 0 || tComputeMs <= 0) {
    throw new RangeError("tFetchMs must be >= 0 and tComputeMs must be > 0");
  }
  const z = tFetchMs / tComputeMs;
  const gamma = (z - 1) / (z + 1);
  const absGamma = Math.abs(gamma);
  const status = absGamma <= 0.25 ? "matched" : absGamma <= 0.65 ? "moderate_mismatch" : "stalled_mismatch";
  return { z, gamma, abs_gamma: absGamma, status };
}
