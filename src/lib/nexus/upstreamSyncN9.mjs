// =============================================================================
// File: src/lib/nexus/upstreamSyncN9.mjs
// Purpose: Clean-room MIT upstream sync helpers & commit ledger for OmniRoute
//          `7dcea8e60569260e766ba9f4a1c7247e7a49e325..33d543515f776ee29960bf1b932ced3fad5abe05`
//          (Wave N9-B). Root LICENSE verified MIT at 33d543515f776ee29960bf1b932ced3fad5abe05.
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget remains strictly below 255,000 B.
// Bounds:  CWE-20, CWE-200, CWE-400, CWE-532, CWE-1321, CWE-1333 (ReDoS-safe).
//          Zero external dependencies, zero network/shell calls.
// =============================================================================

export const OMNIROUTE_N9_BASE_SHA = "7dcea8e60569260e766ba9f4a1c7247e7a49e325";
export const OMNIROUTE_N9_HEAD_SHA = "33d543515f776ee29960bf1b932ced3fad5abe05";
export const OMNIROUTE_N9_LICENSE = "MIT";

export const MAX_REJECTION_ENTRIES = 10_000;
export const MAX_POLICY_LOG_ENTRIES = 256;
export const MAX_SCAN_TEXT_CHARS = 64 * 1024;
export const MAX_CCR_ENVELOPE_BYTES = 256 * 1024;
export const MAX_PROVIDER_LIST_LEN = 1_024;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_GITHUB_HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function sanitizeToken(value, maxLen = 64) {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS_RE, " ").trim().slice(0, maxLen);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Frozen classification of all 25 commits in OmniRoute
 * `7dcea8e60569260e766ba9f4a1c7247e7a49e325..33d543515f776ee29960bf1b932ced3fad5abe05`.
 */
export const OMNIROUTE_N9_COMMIT_CLASSIFICATION = Object.freeze([
  Object.freeze({ sha: "9e19a4d88d8ebd71b0d61b151410791040814d13", disposition: "skipped_docs_docker", pr: 25326, summary: "feat(docker): add experimental same-host process failover example (superseded)" }),
  Object.freeze({ sha: "52a3edceee9ad4c3b1a958f622d3089a23736b13", disposition: "skipped_docs_docker", pr: 25326, summary: "docs(docker): distinguish the Compose image override from app settings" }),
  Object.freeze({ sha: "3391eeab8b206bf8ed12737297b03612b56fd774", disposition: "skipped_docs_docker", pr: 25326, summary: "fix(docker): preserve standby startup ordering across restarts (superseded)" }),
  Object.freeze({ sha: "e496555244da74763d84682cecfbaf9303ec563d", disposition: "skipped_docs_docker", pr: 25326, summary: "docs(docker): use the same health-gated standby startup after budget edits" }),
  Object.freeze({ sha: "3194db9c6930f932ceb5dd905562f3feaa4ef32e", disposition: "skipped_chore_lint", pr: 25249, summary: "chore(lint): remove stale compression DB suppression" }),
  Object.freeze({ sha: "63e54dbf61358088fb5ac7a4a6d8423eff9b84d7", disposition: "skipped_changelog", pr: 25326, summary: "docs(changelog): add fragment for #25326" }),
  Object.freeze({ sha: "ddf7de372d0feb906540e8496022cdba2b6985d7", disposition: "ported_clean_room", pr: 25698, summary: "fix(mcp): describe the answer format of omniroute_ccr_retrieve" }),
  Object.freeze({ sha: "ab81728191b26b5b9d4d738dbeebd4bac833e074", disposition: "ported_clean_room", pr: 25690, summary: "fix(release): credit an author whose login is a package scope" }),
  Object.freeze({ sha: "c6c196293e691fa82c235d32eb67c9ef442f70d4", disposition: "ported_clean_room", pr: 25690, summary: "chore(release): check that changelog entries name their authors (release-tooling-only check; handle matcher ported)" }),
  Object.freeze({ sha: "0202598cb1d0088b0635b95b4ad4487694f2685c", disposition: "ported_clean_room", pr: 25693, summary: "fix(providers): retire Empower" }),
  Object.freeze({ sha: "6dcc2845d71074c4244322fe19df0e63ec26a116", disposition: "skipped_test_hygiene", pr: 25683, summary: "test: keep temporary files out of tests/" }),
  Object.freeze({ sha: "0ae869e01139c910b3b70920829de4132c09fdcf", disposition: "ported_clean_room", pr: 25680, summary: "fix(sse): log pre-filtered accounts when the quota policy blocks the rest" }),
  Object.freeze({ sha: "338b59463711f2eac700fd7689424847df3fed48", disposition: "skipped_changelog", pr: 25680, summary: "chore(changelog): link pull request #25680 in the note" }),
  Object.freeze({ sha: "a70f1c8d0f0e43fb0ed1f575b728e86891dcba7f", disposition: "skipped_changelog", pr: 25690, summary: "docs(changelog): number the fragments (#25690)" }),
  Object.freeze({ sha: "ccc55125d962e7decf1eff50d6f5146d6c7b2e74", disposition: "skipped_branch_merge", pr: null, summary: "Merge release/v3.8.58 into this branch" }),
  Object.freeze({ sha: "c0b198f0138eda41f020541bca89db5623ffce7f", disposition: "skipped_changelog", pr: 25693, summary: "chore(changelog): number the Empower note" }),
  Object.freeze({ sha: "f86978d249bf12c32c95d20af194e264f37df80f", disposition: "ported_clean_room", pr: 25690, summary: "Merge PR #25690: package-scope author credit fix & check" }),
  Object.freeze({ sha: "754e495ea2233b628bc50502dda3f004052740e8", disposition: "ported_clean_room", pr: 25680, summary: "Merge PR #25680: pre-filtered account rejection summary on quota exhaustion" }),
  Object.freeze({ sha: "1ac4a657a9aad7192f3d871b2a8b442754a6bb8f", disposition: "ported_clean_room", pr: 25693, summary: "Merge PR #25693: retire Empower provider" }),
  Object.freeze({ sha: "8559c4f8babeeeb64e27499cb81335a77298f49b", disposition: "skipped_chore_lint", pr: 25249, summary: "Merge PR #25249: remove stale compression DB suppression" }),
  Object.freeze({ sha: "a4aa2a093a04ac5181729fab186153901e617932", disposition: "skipped_docs_docker", pr: 25326, summary: "docs(docker): keep only the shared SQLite and health check corrections" }),
  Object.freeze({ sha: "f5eb2dedc8c6c9a2e2e72e18c50e6edd79569a74", disposition: "skipped_test_hygiene", pr: 25683, summary: "Merge PR #25683: keep temporary files out of tests/" }),
  Object.freeze({ sha: "924b0ea7235efdd0bd937b452289b7becc1ea364", disposition: "skipped_changelog", pr: 25698, summary: "docs(changelog): number the note for #25698" }),
  Object.freeze({ sha: "0b81313dc0bff7370cd1e18e4106042b6dbe5a31", disposition: "skipped_docs_docker", pr: 25326, summary: "Merge PR #25326: Docker shared SQLite and health check guidance" }),
  Object.freeze({ sha: "33d543515f776ee29960bf1b932ced3fad5abe05", disposition: "ported_clean_room", pr: 25698, summary: "Merge PR #25698: describe omniroute_ccr_retrieve answer format" }),
]);

// --- 1. OmniRoute PR #25680 (0ae869e01139): rejection summary on quota exhaustion ---

/**
 * Counts credential filter rejection classes without exposing account IDs, keys, or state
 * (CWE-200 / CWE-532). Excludes `"available"`, guards unsafe object keys (CWE-1321), and
 * caps scanned entries at `MAX_REJECTION_ENTRIES` (CWE-400).
 */
export function summarizeCredentialRejections(connectionFilterStatus) {
  const counts = new Map();
  let scanned = 0;
  let truncated = false;

  const entries =
    connectionFilterStatus instanceof Map
      ? connectionFilterStatus.values()
      : isRecord(connectionFilterStatus)
        ? Object.values(connectionFilterStatus)
        : null;

  if (entries) {
    for (const rawStatus of entries) {
      if (scanned >= MAX_REJECTION_ENTRIES) {
        truncated = true;
        break;
      }
      scanned += 1;
      const reason = sanitizeToken(rawStatus, 64);
      if (!reason || reason === "available" || UNSAFE_KEYS.has(reason)) continue;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  }

  const sorted = Array.from(counts.entries()).sort(([a], [b]) => a.localeCompare(b));
  const rejectReasons = Object.create(null);
  for (const [reason, count] of sorted) {
    rejectReasons[reason] = count;
  }
  const rejectSummary = sorted.map(([reason, count]) => `${reason}=${count}`).join(", ");
  return { rejectReasons, rejectSummary, scanned, truncated };
}

/**
 * Formats a bounded operator diagnostic line when quota policy blocks credentials.
 * Appends `| pre-filtered: <summary>` whenever `policyEligibleCount === 0` so operators
 * see why the remaining accounts never reached the quota policy check (PR #25680).
 * Truncates account IDs to 8 chars and strips control chars (CWE-532 / CWE-117).
 */
export function formatQuotaPolicyExhaustionLog({
  provider = "unknown",
  blockedByPolicy = [],
  policyEligibleCount = 0,
  connectionFilterStatus = null,
} = {}) {
  const safeProvider = sanitizeToken(provider, 64) || "unknown";
  const items = Array.isArray(blockedByPolicy) ? blockedByPolicy.slice(0, MAX_POLICY_LOG_ENTRIES) : [];
  if (items.length === 0) return "";

  const rendered = items.map((entry) => {
    const idPrefix = sanitizeToken(isRecord(entry) ? String(entry.id ?? "") : "", 8) || "unknown";
    const rawReasons = isRecord(entry) && Array.isArray(entry.reasons) ? entry.reasons : [];
    const safeReasons = rawReasons
      .slice(0, 8)
      .map((r) => sanitizeToken(String(r), 48))
      .filter(Boolean);
    return `${idPrefix}(${safeReasons.join(", ")})`;
  });

  const eligible = Number.isSafeInteger(policyEligibleCount) && policyEligibleCount >= 0
    ? policyEligibleCount
    : 0;
  const preFiltered =
    eligible === 0 ? summarizeCredentialRejections(connectionFilterStatus).rejectSummary : "";
  const extraCount =
    Array.isArray(blockedByPolicy) && blockedByPolicy.length > MAX_POLICY_LOG_ENTRIES
      ? ` (+${blockedByPolicy.length - MAX_POLICY_LOG_ENTRIES} more)`
      : "";

  return (
    `${safeProvider} | quota policy filtered ${items.length} account(s)${extraCount}: ` +
    `${rendered.join("; ")}${preFiltered ? ` | pre-filtered: ${preFiltered}` : ""}`
  );
}

// --- 2. OmniRoute PR #25693 (0202598cb1d0): retired Empower provider guard ---

/** Provider IDs retired in Wave N9 (OmniRoute PR #25693). */
export const N9_RETIRED_PROVIDER_IDS = Object.freeze(["empower"]);
const N9_RETIRED_PROVIDER_SET = new Set(N9_RETIRED_PROVIDER_IDS);

/** Returns `true` when `providerId` is retired in Wave N9 (or in `extraRetired`). */
export function isN9RetiredProvider(providerId, extraRetired = null) {
  if (typeof providerId !== "string") return false;
  const normalized = providerId.trim().toLowerCase();
  if (!normalized) return false;
  if (N9_RETIRED_PROVIDER_SET.has(normalized)) return true;
  if (extraRetired instanceof Set) {
    return extraRetired.has(normalized);
  }
  if (Array.isArray(extraRetired)) {
    return extraRetired.some(
      (id) => typeof id === "string" && id.trim().toLowerCase() === normalized
    );
  }
  return false;
}

/** Filters retired providers out of a bounded provider list without mutating the input. */
export function filterN9RetiredProviders(providers, extraRetired = null) {
  if (!Array.isArray(providers)) return [];
  const bounded = providers.slice(0, MAX_PROVIDER_LIST_LEN);
  const extraSet = new Set();
  if (extraRetired instanceof Set || Array.isArray(extraRetired)) {
    for (const id of extraRetired) {
      if (typeof id === "string" && id.trim()) extraSet.add(id.trim().toLowerCase());
    }
  }
  return bounded.filter((entry) => {
    const id = typeof entry === "string" ? entry : isRecord(entry) ? entry.id : "";
    return typeof id === "string" && id.trim() !== "" && !isN9RetiredProvider(id, extraSet);
  });
}

// --- 3. OmniRoute PR #25698 (ddf7de372d0f): CCR retrieve JSON envelope contract ---

export const CCR_RETRIEVE_ANSWER_CONTRACT = Object.freeze({
  toolName: "omniroute_ccr_retrieve",
  maxFullResponseBytes: MAX_CCR_ENVELOPE_BYTES,
  suggestedModes: Object.freeze(["head", "tail", "lines", "grep", "stats"]),
  responseFields: Object.freeze([
    "found",
    "content",
    "metadata",
    "tooLargeForFull",
    "suggestedModes",
    "error",
  ]),
  description:
    "Retrieve the verbatim caller-owned content block stored by the CCR compression engine. " +
    "The answer is a JSON object, not bare text: original text is in `content` (with `\\n` line breaks), " +
    "`metadata` describes the block, blocks above 256 KiB omit `content` and set `tooLargeForFull` with " +
    "`suggestedModes` (head/tail/lines/grep/stats), and `found: false` or invalid queries populate `error`.",
});

/**
 * Validates a parsed `omniroute_ccr_retrieve` JSON envelope (PR #25698) without throwing.
 * Distinguishes bare text (rejected), missing blocks, oversized `tooLargeForFull` slices,
 * and valid content replies capped at `MAX_CCR_ENVELOPE_BYTES`.
 */
export function classifyCcrRetrieveEnvelope(payload) {
  if (!isRecord(payload)) {
    return { valid: false, status: "invalid_not_object", error: "Expected JSON object envelope" };
  }
  if (payload.found === false) {
    return {
      valid: true,
      status: "not_found",
      error: typeof payload.error === "string" ? sanitizeToken(payload.error, 256) : "not found",
    };
  }
  if (payload.tooLargeForFull === true) {
    const modes = Array.isArray(payload.suggestedModes)
      ? payload.suggestedModes
          .filter((m) => typeof m === "string" && CCR_RETRIEVE_ANSWER_CONTRACT.suggestedModes.includes(m))
      : [...CCR_RETRIEVE_ANSWER_CONTRACT.suggestedModes];
    return {
      valid: typeof payload.content !== "string",
      status: "too_large_for_full",
      suggestedModes: modes.length > 0 ? modes : [...CCR_RETRIEVE_ANSWER_CONTRACT.suggestedModes],
    };
  }
  if (typeof payload.content !== "string") {
    return { valid: false, status: "missing_content", error: "Envelope missing string content" };
  }
  if (Buffer.byteLength(payload.content, "utf8") > MAX_CCR_ENVELOPE_BYTES) {
    return {
      valid: false,
      status: "content_exceeds_cap",
      suggestedModes: [...CCR_RETRIEVE_ANSWER_CONTRACT.suggestedModes],
    };
  }
  return { valid: true, status: "ok", contentLength: payload.content.length };
}

// --- 4. OmniRoute PR #25690 (ab81728191b2): handle mention guard for package-scope logins ---

/**
 * Checks whether `text` credits `@handle` while distinguishing npm package scopes
 * (`@opencode-ai/plugin` does NOT match `"opencode-ai"`) from slash-separated login lists
 * (`"@a/@b"` matches both `"a"` and `"b"`). Bounded & ReDoS-safe (CWE-400 / CWE-1333).
 */
export function mentionsAuthorHandle(text, handle) {
  if (typeof text !== "string" || typeof handle !== "string") return false;
  const trimmedHandle = handle.trim().replace(/^@/, "");
  if (!VALID_GITHUB_HANDLE_RE.test(trimmedHandle)) return false;
  const boundedText = text.slice(0, MAX_SCAN_TEXT_CHARS);
  const re = new RegExp(`@${escapeRegExp(trimmedHandle)}(?![A-Za-z0-9_-]|/[A-Za-z0-9_-])`, "i");
  return re.test(boundedText);
}
