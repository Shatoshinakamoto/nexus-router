/**
 * nexusPeerModeration.js — NXR-06 tenant-scoped peer deny-list, pinning, and admin quarantine builder.
 *
 * Security controls (CWE-20, CWE-59, CWE-113, CWE-200, CWE-400, CWE-639):
 *   - Consumer blocks are keyed strictly by tenantId (API key id); cross-tenant views never mix.
 *   - Persisted atomically (write temp file mode 0600 + rename) and refuses symlinks.
 *   - X-P2P-Exclude-Peers emits strictly hashed public peer IDs (^peer-[0-9a-f]{24}$), capped at 64,
 *     matching merged nexus-p2p-network PR #845 (NXR-05).
 *   - Admin quarantine helper builds payloads ONLY for POST /v1/admin/nodes/state with 40-hex node IDs
 *     and never executes with consumer keys.
 */
import fs from "node:fs";
import path from "node:path";

export const PUBLIC_PEER_ID_RE = /^peer-[0-9a-f]{24}$/;
export const ADMIN_PEER_ID_RE = /^[0-9a-f]{40}$/;
export const MAX_EXCLUDE_HEADER_IDS = 64;
export const MAX_DENYLIST_PER_TENANT = 512;
export const MAX_STORE_BYTES = 1_048_576;

const TENANT_RE = /^[A-Za-z0-9._-]{1,128}$/;
const QUARANTINE_STATES = new Set(["active", "quarantined", "banned"]);

export class PeerModerationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "PeerModerationError";
    this.status = status;
  }
}

export function normalizeTenantId(raw) {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!TENANT_RE.test(t)) throw new PeerModerationError("invalid tenant id", 400);
  return t;
}

export function validatePeerId(raw) {
  const id = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!PUBLIC_PEER_ID_RE.test(id) && !ADMIN_PEER_ID_RE.test(id)) {
    throw new PeerModerationError("peer_id must be peer-<24-hex> or <40-hex>", 400);
  }
  return id;
}

function emptyBucket() {
  return { blocked: new Set(), pinned: new Set(), deprioritized: new Set() };
}

export class PeerModerationStore {
  /** @param {{ filePath?: string | null }} [opts] */
  constructor(opts = {}) {
    this.filePath = opts.filePath || null;
    this.tenants = new Map();
    if (this.filePath && fs.existsSync(this.filePath)) {
      this.load();
    }
  }

  _bucket(tenantId, create = false) {
    const t = normalizeTenantId(tenantId);
    let b = this.tenants.get(t);
    if (!b && create) {
      b = emptyBucket();
      this.tenants.set(t, b);
    }
    return b || emptyBucket();
  }

  block(tenantId, peerId) {
    const b = this._bucket(tenantId, true);
    const id = validatePeerId(peerId);
    if (!b.blocked.has(id) && b.blocked.size >= MAX_DENYLIST_PER_TENANT) {
      throw new PeerModerationError(`deny-list limit reached (${MAX_DENYLIST_PER_TENANT})`, 429);
    }
    b.pinned.delete(id);
    b.deprioritized.delete(id);
    b.blocked.add(id);
    this._saveIfConfigured();
    return this.summary(tenantId);
  }

  unblock(tenantId, peerId) {
    const b = this._bucket(tenantId, false);
    const id = validatePeerId(peerId);
    b.blocked.delete(id);
    this._saveIfConfigured();
    return this.summary(tenantId);
  }

  pin(tenantId, peerId) {
    const b = this._bucket(tenantId, true);
    const id = validatePeerId(peerId);
    b.blocked.delete(id);
    b.deprioritized.delete(id);
    b.pinned.add(id);
    this._saveIfConfigured();
    return this.summary(tenantId);
  }

  deprioritize(tenantId, peerId) {
    const b = this._bucket(tenantId, true);
    const id = validatePeerId(peerId);
    b.blocked.delete(id);
    b.pinned.delete(id);
    b.deprioritized.add(id);
    this._saveIfConfigured();
    return this.summary(tenantId);
  }

  isBlocked(tenantId, peerId) {
    const id = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
    if (!id) return false;
    return this._bucket(tenantId, false).blocked.has(id);
  }

  blockedSet(tenantId) {
    return new Set(this._bucket(tenantId, false).blocked);
  }

  summary(tenantId) {
    const b = this._bucket(tenantId, false);
    return {
      blocked: [...b.blocked].sort(),
      pinned: [...b.pinned].sort(),
      deprioritized: [...b.deprioritized].sort(),
    };
  }

  /**
   * Builds the validated `X-P2P-Exclude-Peers` header value for NXR-05 gateways.
   * Emits ONLY hashed public `peer-[0-9a-f]{24}` IDs (never raw 40-hex admin IDs, CWE-200).
   * Capped at MAX_EXCLUDE_HEADER_IDS (64).
   */
  buildExcludePeersHeader(tenantId) {
    const ids = [...this._bucket(tenantId, false).blocked]
      .filter((id) => PUBLIC_PEER_ID_RE.test(id))
      .sort()
      .slice(0, MAX_EXCLUDE_HEADER_IDS);
    return ids.join(",");
  }

  /**
   * Fail-closed guard refusing an explicit X-P2P-Peer targeting a consumer-blocked peer.
   */
  assertExplicitPeerAllowed(tenantId, rawPeerHeader) {
    const pid = typeof rawPeerHeader === "string" ? rawPeerHeader.trim().toLowerCase() : "";
    if (!pid) return;
    if (this.isBlocked(tenantId, pid)) {
      throw new PeerModerationError("requested peer is blocked by your deny-list", 403);
    }
  }

  load() {
    if (!this.filePath) return;
    const st = fs.lstatSync(this.filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new PeerModerationError("moderation store must be a regular file", 500);
    }
    if (st.size > MAX_STORE_BYTES) {
      throw new PeerModerationError("moderation store exceeds 1 MiB cap", 500);
    }
    const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    if (!parsed || parsed.schema !== "nexus-router.moderation.v1" || typeof parsed.tenants !== "object") {
      throw new PeerModerationError("unsupported moderation store schema", 500);
    }
    this.tenants.clear();
    for (const [tid, row] of Object.entries(parsed.tenants)) {
      if (!TENANT_RE.test(tid) || !row || typeof row !== "object") continue;
      const b = emptyBucket();
      for (const id of Array.isArray(row.blocked) ? row.blocked.slice(0, MAX_DENYLIST_PER_TENANT) : []) {
        if (PUBLIC_PEER_ID_RE.test(id) || ADMIN_PEER_ID_RE.test(id)) b.blocked.add(id);
      }
      for (const id of Array.isArray(row.pinned) ? row.pinned.slice(0, MAX_DENYLIST_PER_TENANT) : []) {
        if (PUBLIC_PEER_ID_RE.test(id) || ADMIN_PEER_ID_RE.test(id)) b.pinned.add(id);
      }
      for (const id of Array.isArray(row.deprioritized) ? row.deprioritized.slice(0, MAX_DENYLIST_PER_TENANT) : []) {
        if (PUBLIC_PEER_ID_RE.test(id) || ADMIN_PEER_ID_RE.test(id)) b.deprioritized.add(id);
      }
      this.tenants.set(tid, b);
    }
  }

  _saveIfConfigured() {
    if (!this.filePath) return;
    if (fs.existsSync(this.filePath)) {
      const st = fs.lstatSync(this.filePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new PeerModerationError("refusing to write symlink moderation store", 500);
      }
    }
    const tenantsObj = {};
    for (const [tid, b] of this.tenants.entries()) {
      tenantsObj[tid] = {
        blocked: [...b.blocked].sort(),
        pinned: [...b.pinned].sort(),
        deprioritized: [...b.deprioritized].sort(),
      };
    }
    const data = JSON.stringify({ schema: "nexus-router.moderation.v1", tenants: tenantsObj }, null, 2) + "\n";
    if (Buffer.byteLength(data, "utf8") > MAX_STORE_BYTES) {
      throw new PeerModerationError("moderation store exceeds 1 MiB cap", 500);
    }
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${path.basename(this.filePath)}.tmp.${process.pid}`);
    fs.writeFileSync(tmp, data, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }
}

/**
 * Builds the gateway admin quarantine payload (`POST /v1/admin/nodes/state`).
 * Requires an explicit admin caller flag and a 40-hex node ID.
 */
export function buildAdminQuarantineRequest({ peerId, state, isAdmin }) {
  if (isAdmin !== true) {
    throw new PeerModerationError("admin key required for gateway quarantine", 403);
  }
  const id = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
  if (!ADMIN_PEER_ID_RE.test(id)) {
    throw new PeerModerationError("gateway quarantine requires a 40-hex admin peer_id", 400);
  }
  const s = typeof state === "string" ? state.trim().toLowerCase() : "";
  if (!QUARANTINE_STATES.has(s)) {
    throw new PeerModerationError("state must be active, quarantined, or banned", 400);
  }
  return {
    method: "POST",
    path: "/v1/admin/nodes/state",
    body: { peer_id: id, state: s },
  };
}
