// =============================================================================
// File: src/lib/nexus/upstreamSyncN11.mjs
// Purpose: MIT upstream sync helpers & commit ledger for OmniRoute
//          `b17bfbfcca1d6d204256d23aaade5fd344845923..fad9261e20d1a79e4db01241c2182219adca4061`
//          (Wave N11 — PR #25595 unified proxy response redaction & PR #25678
//          account-proxy secret-at-rest parity).
// Attribution (MIT License):
//          Direct adaptation of pure helper logic from `cheaper-inference/OmniRoute`
//          (https://github.com/cheaper-inference/OmniRoute, MIT License, Copyright
//          Diego Souza & contributors) across commits:
//            - PR #25595: `6e41b2f699db`, `216aa50f104b`, `f6c7e0dfe092`, merge `531a2f5daefd`
//              (`src/shared/utils/proxySecrets.ts`, `src/lib/api/resolvedProxyResponse.ts`,
//               `src/lib/proxyLogger.ts`, `src/shared/components/NoAuthAccountCard.tsx`)
//            - PR #25678: `6539bbf8db99`, `e158cc3a8fe0`, `88f7f6ade1e4`, `b0d6811b4fdc`,
//               merge `fad9261e20d1`
//              (`src/lib/db/providers/providerSpecificDataSecrets.ts`,
//               `src/lib/db/providers/migrations.ts`)
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget remains strictly below 255,000 B.
// Bounds:  CWE-20, CWE-200, CWE-362 (CAS sweep guard), CWE-400, CWE-532,
//          CWE-1321 (prototype-key guard), CWE-1333 (linear-time regexes).
//          Zero external dependencies; zero network/shell/FS calls.
// =============================================================================

export const OMNIROUTE_N11_BASE_SHA = "b17bfbfcca1d6d204256d23aaade5fd344845923";
export const OMNIROUTE_N11_HEAD_SHA = "fad9261e20d1a79e4db01241c2182219adca4061";
export const OMNIROUTE_N11_LICENSE = "MIT";

export const PROXY_REDACTED_SECRET = "***";
export const PROXY_SECRET_FIELDS = Object.freeze(["username", "password", "relayAuth"]);
export const ACCOUNT_PROXIES_FIELD = "accountProxies";
export const ENCRYPTED_ENVELOPE_PREFIX = "enc:v1:";
export const MAX_ACCOUNT_PROXIES = 1_024;
export const MAX_PROXY_URL_CHARS = 4_096;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const PROXY_SCHEME_RE = /^\s*[a-z][a-z0-9+.-]*:\/\//i;
/** Matches a password that starts with `enc:v1:` but is NOT a full hex triple envelope. */
const PREFIX_ONLY_ENVELOPE_RE = /^enc:v1:(?![0-9a-f]+:[0-9a-f]+:[0-9a-f]+$)/;

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function cloneSafeRecord(obj) {
  const out = {};
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = obj[key];
  }
  return out;
}

/**
 * Frozen honest classification of all 10 commits in OmniRoute
 * `b17bfbfcca1d6d204256d23aaade5fd344845923..fad9261e20d1a79e4db01241c2182219adca4061`.
 * `disposition` uses `"ported"` | `"already-solved"` | `"skipped"`.
 */
export const OMNIROUTE_N11_COMMIT_CLASSIFICATION = Object.freeze([
  Object.freeze({
    sha: "6e41b2f699dbe813ae35c3445c3689777107c654",
    disposition: "ported",
    category: "ported_mit",
    pr: 25595,
    summary: "fix(proxy): show a proxy the way the proxy list does (unified URL/object/resolvedProxyResponse/log redaction & secret preservation helpers ported)",
  }),
  Object.freeze({
    sha: "6539bbf8db994b7803646786bf33ddaf8e32d237",
    disposition: "ported",
    category: "ported_mit",
    pr: 25678,
    summary: "fix(db): store the password of an account proxy like a pool proxy (account-proxy password transform & CAS migration sweep predicate ported)",
  }),
  Object.freeze({
    sha: "216aa50f104bdd0d32ade4dcb01cd667e7976a7b",
    disposition: "ported",
    category: "ported_mit",
    pr: 25595,
    summary: "fix(proxy): keep the sign-in of each proxy when an account is listed twice (per-(account, address) matching ported)",
  }),
  Object.freeze({
    sha: "97689f7b5ceb4a94cb5ba7166e45ecfb3c2fc0b2",
    disposition: "skipped",
    category: "skipped_changelog",
    pr: 25678,
    summary: "docs(changelog): number the account proxy note",
  }),
  Object.freeze({
    sha: "e158cc3a8fe0903373dc34c0c75b12156d3f9cf0",
    disposition: "ported",
    category: "ported_mit",
    pr: 25678,
    summary: "fix(db): keep the proxy password of an account when it cannot be read (unreadable-password preservation & prefix-only envelope handling ported)",
  }),
  Object.freeze({
    sha: "88f7f6ade1e4c554363cc21b27854443ae483903",
    disposition: "ported",
    category: "ported_mit",
    pr: 25678,
    summary: "fix(db): tell two entries of one account and address apart when saving (tail-indexed order matching ported)",
  }),
  Object.freeze({
    sha: "f6c7e0dfe0925d6595cacf176f5493851fbba0d0",
    disposition: "ported",
    category: "ported_mit",
    pr: 25595,
    summary: "fix(proxy): keep a saved sign-in when the address is the same again (form sign-in helper, duplicate (account, address) ordering, colon-leading password redaction ported)",
  }),
  Object.freeze({
    sha: "b0d6811b4fdc2170c14f23dbb00897404f179c53",
    disposition: "ported",
    category: "ported_mit",
    pr: 25678,
    summary: "fix(db): let an empty value remove a password that only starts like a stored one (empty-string clear & extracted accountProxyKey ported)",
  }),
  Object.freeze({
    sha: "531a2f5daefd7981523fba6dd16e1e2e532ee018",
    disposition: "ported",
    category: "ported_mit",
    pr: 25595,
    summary: "Merge PR #25595: fix(proxy): show a proxy the way the proxy list does (@diegosouzapw)",
  }),
  Object.freeze({
    sha: "fad9261e20d1a79e4db01241c2182219adca4061",
    disposition: "ported",
    category: "ported_mit",
    pr: 25678,
    summary: "Merge PR #25678: fix(db): store the password of an account proxy like a pool proxy (@diegosouzapw)",
  }),
]);

// --- 1. OmniRoute PR #25595: unified proxy redaction & secret preservation ---

/**
 * Redacts the username and password portion of a proxy address as text so
 * non-URL strings (e.g., unbracketed IPv6 or scheme-less addresses) and
 * passwords beginning with `:` are masked identically to valid URLs (PR #25595).
 */
export function redactProxyUrl(value) {
  if (typeof value !== "string" || !value) return "";
  const bounded = value.slice(0, MAX_PROXY_URL_CHARS);
  const start = PROXY_SCHEME_RE.exec(bounded)?.[0].length ?? 0;
  const end = bounded.lastIndexOf("@");
  if (end < start) return bounded;
  const rawSignIn = bounded.slice(start, end);
  const colonIdx = rawSignIn.indexOf(":");
  let maskedSignIn;
  if (colonIdx === -1) {
    maskedSignIn = rawSignIn ? PROXY_REDACTED_SECRET : "";
  } else {
    const userPart = rawSignIn.slice(0, colonIdx);
    const passPart = rawSignIn.slice(colonIdx + 1);
    maskedSignIn = `${userPart ? PROXY_REDACTED_SECRET : ""}:${passPart ? PROXY_REDACTED_SECRET : ""}`;
  }
  return `${bounded.slice(0, start)}${maskedSignIn}${bounded.slice(end)}`;
}

/**
 * Returns a redacted copy of a proxy value (URL string or proxy object) without
 * mutating the stored record (PR #25595).
 */
export function redactProxyValue(proxy) {
  if (typeof proxy === "string") return redactProxyUrl(proxy);
  if (!isRecord(proxy)) return proxy;
  const out = cloneSafeRecord(proxy);
  for (const field of PROXY_SECRET_FIELDS) {
    if (out[field]) out[field] = PROXY_REDACTED_SECRET;
  }
  return out;
}

/**
 * Redacts inline proxy credentials inside `providerSpecificData.accountProxies`,
 * leaving `proxyId` references and `null` entries intact (PR #25595).
 */
export function redactAccountProxies(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.slice(0, MAX_ACCOUNT_PROXIES).map((entry) => {
    if (!isRecord(entry) || !entry.proxy) return entry;
    return { ...cloneSafeRecord(entry), proxy: redactProxyValue(entry.proxy) };
  });
}

/**
 * Projects a proxy object down to its non-secret log representation (`type`,
 * `host`, `port`, optional `name`), matching database log rows (PR #25595).
 */
export function buildLoggedProxyInfo(proxy, normalizeHostFn = null) {
  if (!isRecord(proxy)) return null;
  const rawHost = proxy.host;
  const normalizedHost =
    typeof normalizeHostFn === "function" && typeof rawHost === "string"
      ? (normalizeHostFn(rawHost) ?? rawHost)
      : rawHost;
  const out = {
    type: proxy.type,
    host: normalizedHost,
    port: proxy.port,
  };
  if (proxy.name) out.name = proxy.name;
  return out;
}

/**
 * Unified `resolvedProxyResponse` payload normalizer (PR #25595): returns a
 * shallow copy whose `proxy` field is redacted while leaving the caller's
 * stored resolution object untouched for outbound auth.
 */
export function buildResolvedProxyResponsePayload(resolved) {
  if (!resolved || !isRecord(resolved)) return resolved;
  return { ...cloneSafeRecord(resolved), proxy: redactProxyValue(resolved.proxy) };
}

/**
 * Whether two proxy objects refer to the same `(type, host, port)` address,
 * ignoring case, surrounding whitespace, and string-vs-number port formatting.
 */
export function isSameProxyAddress(one, other) {
  if (!isRecord(one) || !isRecord(other)) return false;
  const text = (value) => String(value ?? "").trim().toLowerCase();
  return (
    text(one.type) === text(other.type) &&
    text(one.host) === text(other.host) &&
    text(one.port) === text(other.port)
  );
}

/**
 * Computes form-shown `[username, password]` values for an account proxy editor
 * (PR #25595, `f6c7e0dfe092`). Empties `"***"` placeholders only while the form
 * displays a different address than `savedProxy`, so trailing spaces or undone
 * edits restore the saved placeholder without losing credentials.
 */
export function getAccountProxyFormSignIn(savedProxy, form) {
  const safeForm = isRecord(form) ? form : {};
  const keeps = !isRecord(savedProxy) || isSameProxyAddress(safeForm, savedProxy);
  return [String(safeForm.username ?? ""), String(safeForm.password ?? "")].map((value) =>
    !keeps && value === PROXY_REDACTED_SECRET ? "" : value
  );
}

/**
 * Reconciles redacted `accountProxies` returned by a client against stored rows
 * (PR #25595, `216aa50f104b` & `f6c7e0dfe092`):
 *  - Restores `"***"` placeholders only for the matching `(fingerprint, address)`.
 *  - Never carries a stored secret to another account or another address.
 *  - Distinguishes duplicate `(account, address)` entries by their order counted
 *    from the last entry (the one actively in use).
 */
export function keepStoredAccountProxySecrets(incoming, stored) {
  if (!Array.isArray(incoming)) return incoming;
  const boundedIncoming = incoming.slice(0, MAX_ACCOUNT_PROXIES);
  const accounts = Array.isArray(stored) ? stored.slice(0, MAX_ACCOUNT_PROXIES) : [];
  return boundedIncoming.map((entry, index) => {
    if (!isRecord(entry) || !isRecord(entry.proxy)) return entry;
    const proxy = entry.proxy;
    const isSameEntry = (item) =>
      isRecord(item) &&
      item.fingerprint === entry.fingerprint &&
      isRecord(item.proxy) &&
      isSameProxyAddress(proxy, item.proxy);
    const later = boundedIncoming.slice(index + 1).filter(isSameEntry).length;
    const knownMatch = accounts.filter(isSameEntry).at(-1 - later);
    const known = isRecord(knownMatch?.proxy) ? knownMatch.proxy : null;
    const kept = cloneSafeRecord(proxy);
    for (const field of PROXY_SECRET_FIELDS) {
      if (kept[field] !== PROXY_REDACTED_SECRET) continue;
      if (known && known[field]) kept[field] = known[field];
      else delete kept[field];
    }
    return { ...cloneSafeRecord(entry), proxy: kept };
  });
}

// --- 2. OmniRoute PR #25678: account-proxy secret-at-rest parity ---

/**
 * Returns `true` when `value` merely begins with `enc:v1:` and does NOT match a
 * complete three-segment hex envelope (PR #25678, `e158cc3a8fe0` & `b0d6811b4fdc`).
 * Such values are treated as ordinary user-typed passwords.
 */
export function isPrefixOnlyEncryptedEnvelope(value) {
  return typeof value === "string" && PREFIX_ONLY_ENVELOPE_RE.test(value);
}

/**
 * Canonical `(fingerprint, type, host, port)` key used when pairing stored and
 * incoming account-proxy entries (PR #25678, `b0d6811b4fdc`).
 */
export function accountProxyKey(entry) {
  const rec = isRecord(entry) ? entry : null;
  const proxy = isRecord(rec?.proxy) ? rec.proxy : null;
  return JSON.stringify([rec?.fingerprint, proxy?.type, proxy?.host, proxy?.port]);
}

function accountProxiesOf(data) {
  if (!isRecord(data)) return [];
  const entries = data[ACCOUNT_PROXIES_FIELD];
  return Array.isArray(entries) ? entries.slice(0, MAX_ACCOUNT_PROXIES) : [];
}

function storedPasswordOf(entries, index, stored) {
  const key = accountProxyKey(entries[index]);
  const isSame = (item) => accountProxyKey(item) === key;
  const later = entries.slice(index + 1).filter(isSame).length;
  const match = accountProxiesOf(stored).filter(isSame).at(-1 - later);
  return isRecord(match?.proxy) ? match.proxy.password : undefined;
}

/**
 * Applies `transform(password, "accountProxies")` to each inline account-proxy
 * password (PR #25678). Skips empty strings and prefix-only `enc:v1:...` passwords
 * so user-typed passwords keep working; converts null/undefined results to `""`
 * so unreadable rows keep their proxy address instead of going direct.
 */
export function mapAccountProxyPasswords(entries, transform) {
  if (!Array.isArray(entries) || typeof transform !== "function") return entries;
  const bounded = entries.slice(0, MAX_ACCOUNT_PROXIES);
  let changed = false;
  const next = bounded.map((entry) => {
    const password = isRecord(entry?.proxy) ? entry.proxy.password : undefined;
    if (typeof password !== "string" || !password) return entry;
    if (isPrefixOnlyEncryptedEnvelope(password)) return entry;
    const mapped = transform(password, ACCOUNT_PROXIES_FIELD);
    if (mapped === password) return entry;
    changed = true;
    return {
      ...cloneSafeRecord(entry),
      proxy: { ...cloneSafeRecord(entry.proxy), password: mapped ?? "" },
    };
  });
  return changed ? next : entries;
}

/**
 * Preserves unreadable encrypted account-proxy passwords when a save echoes
 * `""` for the same `(account, address)` (PR #25678, `e158cc3a8fe0`,
 * `88f7f6ade1e4`, `b0d6811b4fdc`):
 *  - Duplicate `(account, address)` entries are paired counted from the last.
 *  - A typed password that merely shares the `enc:v1:` prefix is readable, so
 *    an incoming `""` clears it rather than preserving it.
 */
export function keepUnreadableAccountProxyPasswords(data, stored, isUnreadable) {
  if (typeof isUnreadable !== "function") return data;
  const entries = accountProxiesOf(data);
  if (entries.length === 0) return data;
  let changed = false;
  const next = entries.map((entry, index) => {
    if (!isRecord(entry?.proxy) || entry.proxy.password !== "") return entry;
    const password = storedPasswordOf(entries, index, stored);
    if (typeof password !== "string" || isPrefixOnlyEncryptedEnvelope(password)) return entry;
    if (!isUnreadable(password)) return entry;
    changed = true;
    return {
      ...cloneSafeRecord(entry),
      proxy: { ...cloneSafeRecord(entry.proxy), password },
    };
  });
  return changed
    ? { ...cloneSafeRecord(data), [ACCOUNT_PROXIES_FIELD]: next }
    : data;
}

/**
 * Convenience mapper applying `transform` to both declared secret fields and
 * inline `accountProxies[].proxy.password` entries in `providerSpecificData`.
 */
export function mapProviderSpecificDataSecretsWithProxies(
  data,
  transform,
  secretFields = []
) {
  if (!isRecord(data) || typeof transform !== "function") return data;
  let updated = null;
  if (Array.isArray(secretFields)) {
    for (const field of secretFields) {
      if (typeof field !== "string" || UNSAFE_KEYS.has(field)) continue;
      if (!Object.hasOwn(data, field) || typeof data[field] !== "string" || !data[field]) continue;
      const mapped = transform(data[field], field);
      if (mapped !== data[field]) {
        updated = { ...(updated ?? cloneSafeRecord(data)), [field]: mapped ?? "" };
      }
    }
  }
  const accountProxies = mapAccountProxyPasswords(data[ACCOUNT_PROXIES_FIELD], transform);
  if (accountProxies !== data[ACCOUNT_PROXIES_FIELD]) {
    updated = { ...(updated ?? cloneSafeRecord(data)), [ACCOUNT_PROXIES_FIELD]: accountProxies };
  }
  return updated ?? data;
}

/**
 * Pure compare-and-swap migration sweep predicate mirroring `migrations.ts`
 * (`WHERE id = ? AND provider_specific_data = ?`, PR #25678, `6539bbf8db99`):
 * skips writing whenever another process modified the row after it was read.
 */
export function planAccountProxySweepUpdate({
  rowId,
  readRawPsdJson,
  currentRawPsdJson,
  nextPsd,
} = {}) {
  if (typeof rowId !== "string" || !rowId.trim()) {
    return { apply: false, reason: "invalid_row_id", sqlParams: null };
  }
  if (typeof readRawPsdJson !== "string" || typeof currentRawPsdJson !== "string") {
    return { apply: false, reason: "missing_raw_json", sqlParams: null };
  }
  if (readRawPsdJson !== currentRawPsdJson) {
    return { apply: false, reason: "concurrent_row_modified", sqlParams: null };
  }
  const serialized = JSON.stringify(nextPsd);
  if (serialized === readRawPsdJson) {
    return { apply: false, reason: "unchanged", sqlParams: null };
  }
  return {
    apply: true,
    reason: "cas_update_ready",
    sqlParams: [serialized, rowId, readRawPsdJson],
  };
}
