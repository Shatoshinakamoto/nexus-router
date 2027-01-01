// NXR-38..42: nexus.wait_state.v1 WaitDAG, nexus.physics_telemetry.v1, and Hybrid GUI View-Model.
// Pure structured output only (CWE-79, CWE-200, CWE-400, CCR-1 focus-free).
import { computeConcentrationHHI } from "./nexusFairEconomics.js";
import { checkMG1QueueWait } from "./nexusLoadBalancer.js";
import { MAX_EXCLUDE_HEADER_IDS, PUBLIC_PEER_ID_RE } from "./nexusPeerModeration.js";

export const WAIT_STATE_SCHEMA = "nexus.wait_state.v1";
export const WAIT_DAG_MAX_TIMER_SECS = 900;
export const WAIT_DAG_MAX_PARALLEL_TIMERS = 32;

export const PHYSICS_TELEMETRY_SCHEMA = "nexus.physics_telemetry.v1";
export const MG1_CS2_DEFAULT = 5.06;
export const RHO_LOAD_SHED_THRESHOLD = 0.8;
export const MIN_FREE_OS_RAM_MIB = 1024;
export const NVME_MIN_WRITE_BUFFER_GIB = 16;

export const HYBRID_LAYOUT_MODES = Object.freeze(["omniroute", "9router", "universal-hybrid"]);

const CCR1 = Object.freeze({ focusInterrupt: false, backgroundYield: true, modalFocusTrap: false, toastStealsFocus: false });
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);
const nonNeg = (k, v) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new RangeError(`${k} must be finite >= 0`);
  return v;
};

export function validateWaitTimer(timer) {
  if (!isObj(timer)) return { ok: false, error: "invalid_timer_object" };
  if (typeof timer.timer_id !== "string" || !timer.timer_id.trim()) return { ok: false, error: "timer_id_required" };
  const d = timer.duration_secs;
  if (!Number.isInteger(d) || d <= 0) return { ok: false, error: "duration_must_be_positive" };
  if (d > WAIT_DAG_MAX_TIMER_SECS) return { ok: false, error: "duration_exceeds_max_900s" };
  const r = timer.remaining_secs ?? d;
  if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r > d) return { ok: false, error: "invalid_remaining_secs" };
  if (timer.wake_on !== undefined && (!Array.isArray(timer.wake_on) || !timer.wake_on.every((e) => typeof e === "string"))) {
    return { ok: false, error: "invalid_wake_on" };
  }
  return { ok: true, error: null };
}

export function planWaitDag(waitState, options = {}) {
  if (!isObj(waitState)) return { ok: false, schema: WAIT_STATE_SCHEMA, error: "invalid_wait_state" };
  const session_id = typeof waitState.session_id === "string" ? waitState.session_id : "default";
  const wakeSet = new Set([
    ...(typeof options.wakeEvent === "string" && options.wakeEvent.trim() ? [options.wakeEvent.trim()] : []),
    ...(Array.isArray(options.wakeEvents) ? options.wakeEvents.filter((e) => typeof e === "string" && e.trim()).map((e) => e.trim()) : []),
  ]);
  const seen = new Set();
  const activeIds = new Set();
  const woken_timer_ids = [];
  const timers = [];
  let activeBeforeWake = 0;

  for (const raw of Array.isArray(waitState.timers) ? waitState.timers : []) {
    const chk = validateWaitTimer(raw);
    if (!chk.ok) return { ok: false, schema: WAIT_STATE_SCHEMA, session_id, error: chk.error };
    if (seen.has(raw.timer_id)) return { ok: false, schema: WAIT_STATE_SCHEMA, session_id, error: "duplicate_timer_id" };
    seen.add(raw.timer_id);
    const wasActive = raw.active !== false;
    if (wasActive) activeBeforeWake += 1;
    const wake_on = Array.isArray(raw.wake_on) ? [...raw.wake_on] : [];
    const woken_by = wasActive ? wake_on.find((ev) => wakeSet.has(ev)) ?? null : null;
    const active = wasActive && woken_by === null && (raw.remaining_secs ?? raw.duration_secs) > 0;
    if (woken_by !== null) woken_timer_ids.push(raw.timer_id);
    if (active) activeIds.add(raw.timer_id);
    timers.push({ timer_id: raw.timer_id, duration_secs: raw.duration_secs, remaining_secs: active ? (raw.remaining_secs ?? raw.duration_secs) : 0, wake_on, active, woken_by });
  }
  if (activeBeforeWake > WAIT_DAG_MAX_PARALLEL_TIMERS) {
    return { ok: false, schema: WAIT_STATE_SCHEMA, session_id, active_timer_count: activeBeforeWake, error: "parallel_timer_limit_exceeded_32" };
  }

  const byId = new Map();
  for (const raw of Array.isArray(waitState.subtasks) ? waitState.subtasks : []) {
    if (!isObj(raw) || typeof raw.subtask_id !== "string" || !raw.subtask_id.trim()) return { ok: false, schema: WAIT_STATE_SCHEMA, session_id, error: "invalid_subtask" };
    if (byId.has(raw.subtask_id)) return { ok: false, schema: WAIT_STATE_SCHEMA, session_id, error: "duplicate_subtask_id" };
    byId.set(raw.subtask_id, raw);
  }

  let skipped_interrupting = 0;
  const blocked_subtask_ids = [];
  const ready = [];
  for (const sub of byId.values()) {
    if (sub.completed === true) continue;
    if (sub.interrupts_foreground === true) { skipped_interrupting += 1; continue; }
    const deps = Array.isArray(sub.depends_on) ? sub.depends_on : [];
    const bTimers = Array.isArray(sub.blocked_by_timers) ? sub.blocked_by_timers : [];
    if (!deps.every((id) => byId.get(id)?.completed === true) || bTimers.some((id) => activeIds.has(id))) {
      blocked_subtask_ids.push(sub.subtask_id);
      continue;
    }
    ready.push({
      subtask_id: sub.subtask_id,
      kind: typeof sub.kind === "string" ? sub.kind : "dag_route",
      depends_on: [...deps],
      blocked_by_timers: [...bTimers],
      priority: Number.isFinite(sub.priority) ? sub.priority : 0,
      interrupts_foreground: false,
      completed: false,
    });
  }
  ready.sort((a, b) => b.priority - a.priority || a.subtask_id.localeCompare(b.subtask_id));
  const selected = ready[0] ?? null;
  return {
    ok: true,
    schema: WAIT_STATE_SCHEMA,
    session_id,
    max_timer_secs: WAIT_DAG_MAX_TIMER_SECS,
    max_parallel_timers: WAIT_DAG_MAX_PARALLEL_TIMERS,
    timers,
    active_timer_count: activeIds.size,
    woken_timer_ids,
    selected_subtask_id: selected?.subtask_id ?? null,
    selected_subtask: selected,
    ready_subtask_ids: ready.map((r) => r.subtask_id),
    blocked_subtask_ids: blocked_subtask_ids.sort(),
    skipped_interrupting,
    error: null,
  };
}

export function evaluatePhysicsTelemetry(input) {
  if (!isObj(input)) throw new TypeError("input must be an object");
  const utilization_rho = nonNeg("utilization_rho", input.utilization_rho);
  const cs2 = input.cs2 === undefined ? MG1_CS2_DEFAULT : nonNeg("cs2", input.cs2);
  const svc = input.mean_service_time_sec === undefined ? 1.0 : input.mean_service_time_sec;
  if (typeof svc !== "number" || !Number.isFinite(svc) || svc <= 0) throw new RangeError("mean_service_time_sec must be finite > 0");
  const mg1 = checkMG1QueueWait({ rho: utilization_rho, meanServiceTimeSec: svc, squaredCoeffVar: cs2 });
  const load_shed_429 = utilization_rho >= RHO_LOAD_SHED_THRESHOLD;
  const retry_after_seconds = load_shed_429 ? (Number.isFinite(mg1.meanWaitSec) ? Math.min(60, Math.max(1, Math.ceil(mg1.meanWaitSec))) : 60) : 0;
  const free_os_ram_mib = input.free_os_ram_mib === undefined ? MIN_FREE_OS_RAM_MIB : nonNeg("free_os_ram_mib", input.free_os_ram_mib);
  const flm05_paused = free_os_ram_mib < MIN_FREE_OS_RAM_MIB;
  const nvme_free_gib = input.nvme_free_gib === undefined ? NVME_MIN_WRITE_BUFFER_GIB : nonNeg("nvme_free_gib", input.nvme_free_gib);
  const nvme_throttle = nvme_free_gib < NVME_MIN_WRITE_BUFFER_GIB;
  const loop_counts_in_batch = Array.isArray(input.loop_counts_in_batch) ? [...input.loop_counts_in_batch] : [];
  const k_pool_homogeneous = loop_counts_in_batch.length === 0 || (Number.isInteger(loop_counts_in_batch[0]) && loop_counts_in_batch[0] >= 1 && loop_counts_in_batch[0] <= 16 && loop_counts_in_batch.every((k) => k === loop_counts_in_batch[0]));
  const kv = isObj(input.kv_buckets_bytes) ? input.kv_buckets_bytes : {};
  const kv_buckets_bytes = {
    weights: kv.weights === undefined ? 0 : nonNeg("kv_buckets_bytes.weights", kv.weights),
    ssm: kv.ssm === undefined ? 0 : nonNeg("kv_buckets_bytes.ssm", kv.ssm),
    hot_kv: kv.hot_kv === undefined ? 0 : nonNeg("kv_buckets_bytes.hot_kv", kv.hot_kv),
    cold_ssd: kv.cold_ssd === undefined ? 0 : nonNeg("kv_buckets_bytes.cold_ssd", kv.cold_ssd),
  };
  const total_kv_bytes = kv_buckets_bytes.weights + kv_buckets_bytes.ssm + kv_buckets_bytes.hot_kv + kv_buckets_bytes.cold_ssd;
  let hhi = null;
  if (Array.isArray(input.operator_shares) && input.operator_shares.length > 0) {
    const r = computeConcentrationHHI(input.operator_shares);
    hhi = { ...r, alert: r.status !== "competitive" };
  }
  return {
    schema: PHYSICS_TELEMETRY_SCHEMA,
    utilization_rho,
    cs2,
    mg1,
    load_shed_429,
    retry_after_seconds,
    hhi,
    kv_buckets_bytes,
    total_kv_bytes,
    free_os_ram_mib,
    flm05_paused,
    nvme_free_gib,
    nvme_throttle,
    loop_counts_in_batch,
    k_pool_homogeneous,
    healthy: !load_shed_429 && !flm05_paused && !nvme_throttle && k_pool_homogeneous && hhi?.status !== "critical_concentration",
  };
}

const normList = (xs) =>
  Array.isArray(xs) ? [...new Set(xs.map((x) => String(x).trim().toLowerCase()).filter(Boolean))].sort() : [];

export function buildHybridDashboardViewModel(state = {}) {
  const s = isObj(state) ? state : {};
  const rawLayout = String(s.layout ?? s.viewMode ?? "").trim().toLowerCase();
  const layout = rawLayout === "omniroute" ? "omniroute" : rawLayout === "9router" ? "9router" : "universal-hybrid";
  const rawTheme = String(s.theme ?? "dark").trim().toLowerCase();
  const theme_mode = rawTheme === "light" || rawTheme === "system" ? rawTheme : "dark";
  const resolved_theme = theme_mode === "system" ? (s.systemPrefersDark === false ? "light" : "dark") : theme_mode;

  const model_badges = (Array.isArray(s.catalog) ? s.catalog : [])
    .filter((r) => isObj(r) && !r.virtual && typeof r.id === "string" && r.id)
    .map((r) => {
      const nx = isObj(r.nexus) ? r.nexus : r;
      const peer_count = Math.max(0, Math.trunc(Number(nx.peer_count) || 0));
      const blocked_peer_count = Math.max(0, Math.trunc(Number(nx.blocked_peer_count) || 0));
      const eligible_peer_count = Number.isFinite(nx.eligible_peer_count) && nx.eligible_peer_count >= 0 ? Math.trunc(nx.eligible_peer_count) : Math.max(0, peer_count - blocked_peer_count);
      const unit = `${eligible_peer_count} ${eligible_peer_count === 1 ? "peer" : "peers"}`;
      const badge = blocked_peer_count > 0 ? `[${unit} · ${blocked_peer_count} blocked]` : eligible_peer_count !== peer_count ? `[${eligible_peer_count}/${peer_count} peers]` : `[${unit}]`;
      return { model_id: r.id, peer_count, eligible_peer_count, blocked_peer_count, badge };
    });

  const m = isObj(s.moderation) ? s.moderation : {};
  const sum = m.store && typeof m.store.summary === "function" && typeof m.tenantId === "string" ? m.store.summary(m.tenantId) : m;
  const blocked = normList(sum.blocked);
  const moderation = {
    scope: "tenant_local",
    blocked,
    pinned: normList(sum.pinned),
    deprioritized: normList(sum.deprioritized),
    exclude_header: blocked.filter((id) => PUBLIC_PEER_ID_RE.test(id)).slice(0, MAX_EXCLUDE_HEADER_IDS).join(","),
    actions: ["block", "unblock", "pin", "deprioritize"],
  };

  const wp = isObj(s.wait_state) ? planWaitDag(s.wait_state, { wakeEvent: s.wakeEvent ?? null }) : planWaitDag({ session_id: "idle", timers: [], subtasks: [] });
  const l = isObj(s.dual_ledger ?? s.ledger) ? (s.dual_ledger ?? s.ledger) : {};
  const paid_opt_in_enabled = l.paid_opt_in_enabled === true;
  const wallet_connected = paid_opt_in_enabled && l.wallet_connected === true;
  const max_price_micro_usd = paid_opt_in_enabled && Number.isFinite(l.max_price_micro_usd) && l.max_price_micro_usd >= 0 ? Math.trunc(l.max_price_micro_usd) : 0;

  return {
    layout,
    supported_layouts: [...HYBRID_LAYOUT_MODES],
    theme_mode,
    resolved_theme,
    restored_9router_strip_visible: layout !== "omniroute",
    accent_hex: layout === "9router" ? "#e56a4a" : resolved_theme === "light" ? "#0284c7" : "#38bdf8",
    ccr1: { ...CCR1 },
    model_badges,
    moderation,
    wait_dag: {
      ok: wp.ok,
      schema: WAIT_STATE_SCHEMA,
      active_timer_count: wp.active_timer_count ?? 0,
      max_parallel_timers: WAIT_DAG_MAX_PARALLEL_TIMERS,
      lanes: Array.isArray(wp.timers) ? wp.timers : [],
      selected_subtask_id: wp.selected_subtask_id ?? null,
      skipped_interrupting: wp.skipped_interrupting ?? 0,
      error: wp.error ?? null,
    },
    dual_ledger: {
      free_by_default: true,
      always_free_core: true,
      paid_opt_in_enabled,
      wallet_connected,
      wallet_count: wallet_connected && Number.isInteger(l.wallet_count) && l.wallet_count > 0 ? l.wallet_count : 0,
      mode: wallet_connected && max_price_micro_usd > 0 ? "dual_opt_in" : "free_only",
      max_price_micro_usd,
      balances: {
        free_quota_remaining: Number.isFinite(l.free_quota_remaining) && l.free_quota_remaining >= 0 ? Math.trunc(l.free_quota_remaining) : null,
        paid_balance_micro_usd: wallet_connected && Number.isFinite(l.paid_balance_micro_usd) && l.paid_balance_micro_usd >= 0 ? Math.trunc(l.paid_balance_micro_usd) : 0,
      },
    },
    physics: isObj(s.physics) ? evaluatePhysicsTelemetry(s.physics) : null,
  };
}
