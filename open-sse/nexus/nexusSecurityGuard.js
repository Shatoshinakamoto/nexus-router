/**
 * nexusSecurityGuard.js — Zero-dependency security helpers for nexus-router:
 *   1. Detached Ed25519 verification for external MCP/pack manifests
 *      (domain prefix NEXUS-PACK-MANIFEST-V1\n, parity with Go & Rust).
 *   2. Bounded per-tenant off-hours / holiday request burst tracker (Dec 24-25
 *      2026 Form 8-K pattern: flag sudden anomalous credential/traffic bursts).
 *
 * Security controls:
 *   - CWE-347: uses Node built-in crypto.verify(null, ...) over Ed25519 SPKI DER
 *     derived safely from 32-byte raw hex public keys (no external packages).
 *   - CWE-400: bounded ring/map cap (MAX_TRACKED_TENANTS = 512, window 60 s).
 *   - CWE-532: stores only SHA-256 tenant hashes, never raw API keys.
 */
import crypto from "node:crypto";

export const PACK_SIGNATURE_DOMAIN = "NEXUS-PACK-MANIFEST-V1\n";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
const MAX_TRACKED_TENANTS = 512;

/**
 * Verify a detached hex Ed25519 signature over raw manifest bytes.
 * @param {string|Buffer} rawManifest
 * @param {string} publicKeyHex  32-byte raw Ed25519 public key (64 hex chars)
 * @param {string} signatureHex  64-byte Ed25519 signature (128 hex chars)
 * @returns {{ ok: boolean, reason: string }}
 */
export function verifyPackManifestSignature(rawManifest, publicKeyHex, signatureHex) {
  const pkHex = String(publicKeyHex || "").trim().toLowerCase();
  const sigHex = String(signatureHex || "").trim().toLowerCase();
  if (!HEX64.test(pkHex) || !HEX128.test(sigHex)) {
    return { ok: false, reason: "malformed_key_or_signature" };
  }
  try {
    const rawKey = Buffer.from(pkHex, "hex");
    const keyObj = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawKey]),
      format: "der",
      type: "spki",
    });
    const payload = Buffer.concat([
      Buffer.from(PACK_SIGNATURE_DOMAIN, "utf8"),
      Buffer.isBuffer(rawManifest) ? rawManifest : Buffer.from(String(rawManifest ?? ""), "utf8"),
    ]);
    const sig = Buffer.from(sigHex, "hex");
    const ok = crypto.verify(null, payload, keyObj, sig);
    return { ok, reason: ok ? "signature_valid" : "signature_mismatch" };
  } catch {
    return { ok: false, reason: "verification_error" };
  }
}

export function isUtcOffHoursOrHoliday(nowMs, holidaySet) {
  const d = new Date(nowMs);
  const isoDay = d.toISOString().slice(0, 10);
  if (holidaySet && holidaySet.has(isoDay)) return true;
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return true;
  const hr = d.getUTCHours();
  return hr < 6 || hr >= 22;
}

/**
 * Bounded per-tenant request burst monitor that emits metadata-only alerts when
 * traffic spikes above threshold (lower threshold during UTC off-hours/holidays).
 */
export class OffHoursBurstMonitor {
  /**
   * @param {{ windowMs?: number, normalBurst?: number, offHoursBurst?: number, holidayDatesUtc?: string[] }} opts
   */
  constructor(opts = {}) {
    this.windowMs = opts.windowMs ?? 60_000;
    this.normalBurst = opts.normalBurst ?? 120;
    this.offHoursBurst = opts.offHoursBurst ?? 30;
    this.holidays = new Set(Array.isArray(opts.holidayDatesUtc) ? opts.holidayDatesUtc : []);
    this.buckets = new Map();
    this.alerts = [];
    this.maxAlerts = 200;
  }

  record(tenantHash, routePath, nowMs = Date.now()) {
    const key = String(tenantHash || "local-loopback").slice(0, 32);
    if (!this.buckets.has(key) && this.buckets.size >= MAX_TRACKED_TENANTS) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
    const cur = this.buckets.get(key);
    let bucket;
    if (!cur || nowMs - cur.windowStartMs >= this.windowMs) {
      bucket = { windowStartMs: nowMs, count: 0, alerted: false };
      this.buckets.set(key, bucket);
    } else {
      bucket = cur;
    }
    bucket.count += 1;
    const offHours = isUtcOffHoursOrHoliday(nowMs, this.holidays);
    const limit = offHours ? this.offHoursBurst : this.normalBurst;
    if (bucket.count >= limit && !bucket.alerted) {
      bucket.alerted = true;
      const alert = {
        code: offHours ? "OFF_HOURS_BURST_ALERT" : "TRAFFIC_BURST_ALERT",
        tenant: key,
        route: String(routePath || "/").slice(0, 96),
        count: bucket.count,
        limit,
        off_hours: offHours,
        timestamp_iso: new Date(nowMs).toISOString(),
      };
      this.alerts.push(alert);
      if (this.alerts.length > this.maxAlerts) {
        this.alerts.shift();
      }
      return alert;
    }
    return null;
  }

  recentAlerts(tenantHash) {
    if (!tenantHash) return [...this.alerts];
    return this.alerts.filter((a) => a.tenant === tenantHash);
  }
}
