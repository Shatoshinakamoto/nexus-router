// Route C (NXR-24) pure zero-dep helpers:
//   - Deduplicated SARIF/compiler diagnostic top-K slicer (shrinks Black-Hole C_loop D term)
//   - Retry-loop token cost estimator: C_loop = R * (H + D + P)
//   - Daemon RAM governor floor (25% of free OS RAM above 1024 MiB)
//   - OS-aware TS checker selector (Windows tsc --incremental vs Linux/macOS beta ftl-ts)

const MIN_FREE_OS_RAM_MIB = 1024;
const MAX_ERRORS_CAP = 64;
const MAX_LINES_CAP = 2000;
const WS_RUN_RE = /\s{2,}|\t|\r|\n/g;

/**
 * Deduplicates raw compiler diagnostic lines or SARIF result entries and returns
 * at most `maxErrors` unique root-cause items, cutting redundant token spew.
 */
export function sliceDiagnosticsTopK(items, maxErrors = 10) {
  const limit = Math.max(1, Math.min(MAX_ERRORS_CAP, Math.trunc(Number(maxErrors) || 10)));
  const src = Array.isArray(items) ? items : [];
  const cap = src.length < MAX_LINES_CAP ? src.length : MAX_LINES_CAP;
  const seen = new Set();
  const seenRaw = new Set();
  const kept = [];
  let droppedDuplicates = 0;

  for (let i = 0; i < cap; i++) {
    const raw = src[i];
    if (typeof raw === "string") {
      if (seenRaw.has(raw)) {
        if (raw.trim()) droppedDuplicates += 1;
        continue;
      }
      seenRaw.add(raw);
      const text = raw.trim();
      if (!text) continue;
      const head = text.length > 240 ? text.slice(0, 240) : text;
      const key = head.toLowerCase().replace(WS_RUN_RE, " ");
      if (seen.has(key)) {
        droppedDuplicates += 1;
        continue;
      }
      seen.add(key);
      if (kept.length < limit) {
        kept.push(text.length > 320 ? text.slice(0, 320) : text);
      }
    } else if (raw && typeof raw === "object") {
      const text = `${raw.ruleId || "rule"}:${raw.file || ""}:${raw.line || 0}:${String(raw.message || "").trim()}`;
      if (!text) continue;
      const head = text.length > 240 ? text.slice(0, 240) : text;
      const key = head.toLowerCase().replace(WS_RUN_RE, " ");
      if (seen.has(key)) {
        droppedDuplicates += 1;
        continue;
      }
      seen.add(key);
      if (kept.length < limit) {
        kept.push(text.length > 320 ? text.slice(0, 320) : text);
      }
    }
  }

  return {
    totalUnique: seen.size,
    droppedDuplicates,
    truncated: seen.size > limit,
    items: kept,
  };
}

/**
 * Computes Black-Hole retry-loop token cost: C_loop = R * (H + D + P).
 */
export function estimateLoopTokenCost({ retries = 1, contextTokens = 0, diagTokens = 0, patchTokens = 0 } = {}) {
  const r = Math.max(0, Math.trunc(Number(retries) || 0));
  const h = Math.max(0, Math.trunc(Number(contextTokens) || 0));
  const d = Math.max(0, Math.trunc(Number(diagTokens) || 0));
  const p = Math.max(0, Math.trunc(Number(patchTokens) || 0));
  const perTurn = h + d + p;
  const total = r * perTurn;
  return {
    retries: r,
    perTurnTokens: perTurn,
    totalTokens: total,
    diagShare: perTurn > 0 ? Number((d / perTurn).toFixed(4)) : 0,
    shouldSliceDiagnostics: d > 400,
  };
}

/**
 * Returns max resident check-daemon RAM (MiB) without crowding out the 1024 MiB OS floor.
 */
export function daemonRamBudgetMiB(freeOsRamMiB) {
  const free = Math.max(0, Math.floor(Number(freeOsRamMiB) || 0));
  if (free <= MIN_FREE_OS_RAM_MIB) return 0;
  return Math.floor(free / 4);
}

/**
 * Selects the fast TypeScript inner-loop checker per platform (Route C Q4 / R5).
 */
export function selectTsChecker(platform = process.platform) {
  const p = String(platform || "").toLowerCase();
  if (p.startsWith("win")) {
    return {
      command: "npx tsc --noEmit --incremental",
      devCheckOnly: false,
      note: "ftl-ts has no native Windows binary",
    };
  }
  return {
    command: "ftl-ts --noEmit --incremental",
    devCheckOnly: true,
    note: "beta fast checker; keep official tsc for release gate",
  };
}
