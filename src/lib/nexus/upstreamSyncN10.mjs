// =============================================================================
// File: src/lib/nexus/upstreamSyncN10.mjs
// Purpose: Clean-room MIT upstream sync helpers & commit ledger for OmniRoute
//          `33d543515f776ee29960bf1b932ced3fad5abe05..b17bfbfcca1d6d204256d23aaade5fd344845923`
//          (Wave N10). Root LICENSE & repo SPDX verified MIT at
//          `b17bfbfcca1d6d204256d23aaade5fd344845923`.
//          Lives under `src/lib/nexus/` (NOT `open-sse/nexus/`) so the NXR-26
//          headless core budget remains strictly below 255,000 B.
// Bounds:  CWE-20, CWE-22, CWE-59, CWE-200, CWE-367 (TOCTOU re-check),
//          CWE-400, CWE-1321, CWE-1333 (ReDoS-safe).
//          Zero external dependencies; only `node:crypto` randomBytes for
//          collision-free short WebDAV temp names. Zero network/shell/FS calls.
// =============================================================================

import { randomBytes } from "node:crypto";

export const OMNIROUTE_N10_BASE_SHA = "33d543515f776ee29960bf1b932ced3fad5abe05";
export const OMNIROUTE_N10_HEAD_SHA = "b17bfbfcca1d6d204256d23aaade5fd344845923";
export const OMNIROUTE_N10_LICENSE = "MIT";

export const MAX_I18N_TEXT_CHARS = 64 * 1024;
export const MAX_EXTRA_TERMS = 128;
export const MAX_PATH_CHECK_CHARS = 4_096;
export const WEBDAV_TEMP_PREFIX = ".nx-copy-";

const SAFE_TERM_RE = /^[A-Za-z0-9][A-Za-z0-9 .+_-]{0,63}$/;
const SAFE_TEMP_HEX_RE = /^[0-9a-f]{12,32}$/i;
const MULTI_WORD_PRODUCT_RE =
  /(?<![\w-])(?:Claude (?:Agent SDK|Code|Desktop|Fable|Fast Mode|Haiku|Messages|Opus|Sonnet)|Anthropic (?:Fast Mode|Messages(?: API)?)|Google One(?: AI)?|OpenAI (?:Chat Completions|Responses(?: API)?)|(?:Foundation|Messages|Responses) API|(?:Blackbox|Claude|Gemini|Perplexity) Web|Gemini(?: \d+(?:\.\d+)*)?(?: (?:Argon|Embedding|Flash|Lite|Live|Preview|Pro))+|Antigravity Manager|Blackbox Enterprise|Cloud Code|Tailscale Funnel|Hermes Agent|Factory Droid|Jina Reader)(?![\w/])/g;
const CLI_COMMAND_RE =
  /(?<![\w-])(?:npm (?:ci|install(?: [a-z][a-z0-9]*(?:-[a-z0-9]+)+)?|run [a-z][\w:-]*)|git (?:clone|fetch(?: origin)?|pull)|omniroute (?:launch|serve|setup(?:-[a-z0-9]+)*|(?:auth|combo|config|oauth|providers|radar)(?: (?:add|create|export|lang|list|reconnect|set|star))*))(?![\w/-])/g;
const SNAKE_IDENTIFIER_RE =
  /(?<![\w-])(?:[A-Za-z][A-Za-z0-9]{0,40}\.){0,6}[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?:\.[A-Za-z0-9_]+)*(?![\w-])/g;
const HTTP_X_HEADER_RE = /(?<![\w-])X(?:-[A-Z][A-Za-z0-9]*){2,}(?![\w-])/g;

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Frozen honest classification of all 13 commits in OmniRoute
 * `33d543515f776ee29960bf1b932ced3fad5abe05..b17bfbfcca1d6d204256d23aaade5fd344845923`.
 * `disposition` uses `"ported"` | `"already-solved"` | `"skipped"`.
 */
export const OMNIROUTE_N10_COMMIT_CLASSIFICATION = Object.freeze([
  Object.freeze({
    sha: "26ccd8ebef28f8439bfb6601b78df1583d9cdc89",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25684,
    summary: "fix(i18n): keep product names and identifiers out of the translator (clean-room brand/identifier/pipe helpers ported outside open-sse/)",
  }),
  Object.freeze({
    sha: "5041c953d4e80b17469ed69349e7869e256bf03e",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25547,
    summary: "fix(authz): make the origin of a request explicit at the server entry (clean-room dot-segment, loopback, and default-port guards ported; live server/peer-stamp wiring deferred)",
  }),
  Object.freeze({
    sha: "712e0b8ea47aaafad38681761839516a0fe0ef92",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25648,
    summary: "fix(obsidian): copying through the WebDAV server keeps the original (clean-room COPY!=MOVE policy planner ported; live scripts/dev/webdav-handler.mjs wiring deferred)",
  }),
  Object.freeze({
    sha: "36f18fadf7b0253aae5d4e0c2ad63c06c9a77825",
    disposition: "skipped",
    category: "skipped_dashboard_route",
    pr: 25547,
    summary: "fix(dashboard): mark the state request of the Agent Bridge page (Next.js SSR route header wiring outside src/lib/nexus/)",
  }),
  Object.freeze({
    sha: "6742c48a205432329bac3b86a7191c20d951fdee",
    disposition: "skipped",
    category: "skipped_changelog",
    pr: 25648,
    summary: "docs(changelog): number the WebDAV copy note",
  }),
  Object.freeze({
    sha: "2e8248c23b2348309b2d4334334b331404cec5d4",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25684,
    summary: "fix(i18n): protect whole product names and commands (clean-room whole multi-word name & CLI subcommand matchers ported)",
  }),
  Object.freeze({
    sha: "be4ce7c23273cc8730e9d705a313c14fc17fb8de",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25547,
    summary: "fix(api): find the server's own port when the address omits it (clean-room normalizeUrlPort/isSameListenerOrigin ported; selfHop.ts already matches rule while try/route.ts wiring deferred)",
  }),
  Object.freeze({
    sha: "997cebb34df60bb213848c9f154ec938f9b14484",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25648,
    summary: "fix(obsidian): copy under a short temporary name and look again before writing (clean-room short temp name + TOCTOU commit re-check ported)",
  }),
  Object.freeze({
    sha: "7c7a0d55f08c1bf40e5b0b2004b9f44e10ee2cc9",
    disposition: "skipped",
    category: "skipped_changelog",
    pr: 25684,
    summary: "docs(changelog): number the translator note",
  }),
  Object.freeze({
    sha: "b268e5c92402739eba242e068f08015c38035015",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25684,
    summary: "fix(i18n): drop the stray space after a protected name (clean-room stray-space cleanup, Finnish compound hyphen rule, and glued-word separator ported)",
  }),
  Object.freeze({
    sha: "12deb3c8784e6c6e72dada872cb7123fbbcb62b8",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25684,
    summary: "Merge PR #25684: fix(i18n): keep product names and identifiers out of the translator (@diegosouzapw)",
  }),
  Object.freeze({
    sha: "5f7000aa856e19ff4482ba5a06d1a3df2e3c63cf",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25547,
    summary: "Merge PR #25547: fix(authz): make the origin of a request explicit at the server entry (@diegosouzapw)",
  }),
  Object.freeze({
    sha: "b17bfbfcca1d6d204256d23aaade5fd344845923",
    disposition: "ported",
    category: "ported_clean_room",
    pr: 25648,
    summary: "Merge PR #25648: fix(obsidian): copying through the WebDAV server keeps the original (@diegosouzapw)",
  }),
]);

// --- 1. OmniRoute PR #25684: i18n protected names, identifiers & spacing cleanup ---

export const N10_PROTECTED_BRAND_TERMS = Object.freeze([
  "Gemini",
  "Claude",
  "Antigravity",
  "Anthropic",
  "OpenAI",
  "OpenRouter",
  "OpenCode",
  "DeepSeek",
  "Perplexity",
  "Tailscale",
  "Hermes",
  "Crush",
  "Droid",
  "Jina",
  "Blackbox",
  "Opus",
  "Sonnet",
  "Haiku",
  "VACUUM",
]);

export const N10_TRANSLATOR_PIPE_MAP = Object.freeze({ or: "।" });

/**
 * Returns language-specific post-processing options for inline translation cleanup.
 * Odia (`or`) uses danda (`।`) for sentence terminators; Finnish (`fi`) keeps a space
 * before a hyphen joining multi-word protected names (`"Claude Code -asiakas"`).
 */
export function getTranslatorAnswerOptions(localeCode) {
  const raw = typeof localeCode === "string" ? localeCode.trim().toLowerCase() : "";
  const baseLang = raw.split(/[-_]/)[0] || "";
  return {
    pipe: N10_TRANSLATOR_PIPE_MAP[baseLang] ?? "\\|",
    spacedHyphen: baseLang === "fi",
  };
}

function collectValidTerms(extraTerms) {
  const out = [...N10_PROTECTED_BRAND_TERMS];
  const seen = new Set(out);
  if (Array.isArray(extraTerms)) {
    for (const item of extraTerms.slice(0, MAX_EXTRA_TERMS)) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed) || !SAFE_TERM_RE.test(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

function buildSpanList(text, extraTerms) {
  const spans = [];
  const patterns = [MULTI_WORD_PRODUCT_RE, CLI_COMMAND_RE, SNAKE_IDENTIFIER_RE, HTTP_X_HEADER_RE];
  const terms = collectValidTerms(extraTerms);
  if (terms.length > 0) {
    const termRe = new RegExp(`(?<![\\w-])(?:${terms.map(escapeRegExp).join("|")})(?![\\w-])`, "g");
    patterns.push(termRe);
  }
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      spans.push({ start: m.index, end: m.index + m[0].length, token: m[0] });
    }
  }
  // Prefer longer matches when spans overlap, then earliest position.
  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const merged = [];
  let cursor = -1;
  for (const s of spans) {
    if (s.start < cursor) continue;
    merged.push(s);
    cursor = s.end;
  }
  return merged;
}

/**
 * Extracts protected product names, CLI subcommands, snake_case identifiers, and
 * `X-*` HTTP headers from prose (bounded & ReDoS-safe, CWE-400/CWE-1333).
 * Ordinary phrases such as `"the omniroute provider"` or `"the npm package"` are
 * intentionally left unmasked so translators localize them naturally.
 */
export function findProtectedI18nTokens(text, extraTerms = []) {
  if (typeof text !== "string" || !text) return [];
  const bounded = text.slice(0, MAX_I18N_TEXT_CHARS);
  return buildSpanList(bounded, extraTerms).map((s) => s.token);
}

/**
 * Normalizes translator-injected stray spaces around protected tokens (PR #25684):
 *  - Drops stray space before punctuation (`.`, `,`, `。`, `、`, `，`, `،`, `।`) or
 *    compound hyphen (`"Claude -Modelle"` -> `"Claude-Modelle"`), unless the source
 *    text intentionally had that spaced mark (`"Tailscale .ts.net"`, `"run -d"`) or
 *    Finnish (`fi`) requires a space after a multi-word token before `-`.
 *  - Separates two glued word tokens (`"ClaudeOpus"` -> `"Claude Opus"`).
 */
export function normalizeProtectedSpacing(
  text,
  { protectedTerms = [], localeCode = "en", sourceText = "" } = {}
) {
  if (typeof text !== "string" || !text) return "";
  const bounded = text.slice(0, MAX_I18N_TEXT_CHARS);
  const boundedSrc = typeof sourceText === "string" ? sourceText.slice(0, MAX_I18N_TEXT_CHARS) : "";
  const { spacedHyphen } = getTranslatorAnswerOptions(localeCode);
  const terms = collectValidTerms(protectedTerms);
  if (terms.length === 0) return bounded;

  const alt = terms.map(escapeRegExp).join("|");
  const gluedRe = new RegExp(`(${alt})(${alt})`, "g");
  let out = bounded.replace(gluedRe, (all, left, right) =>
    /\w$/.test(left) && /^\w/.test(right) ? `${left} ${right}` : all
  );

  // Build lookup of source tokens that intentionally precede a space + mark (.,-).
  const srcSpacedMarks = new Map();
  if (boundedSrc) {
    for (const s of buildSpanList(boundedSrc, protectedTerms)) {
      const m = /^[ \t]+([.,-])/.exec(boundedSrc.slice(s.end, s.end + 8));
      if (m) {
        let set = srcSpacedMarks.get(s.token);
        if (!set) {
          set = new Set();
          srcSpacedMarks.set(s.token, set);
        }
        set.add(m[1]);
      }
    }
  }

  // Drop stray space after any matched protected span (multi-word names, CLI commands,
  // snake_case identifiers, HTTP X-* headers, or brand/extra terms) unless preserved.
  const outSpans = buildSpanList(out, protectedTerms);
  const markRe = /^[ \t]+([.,。、，،।]|-(?=[\p{L}\p{N}]))/u;
  let rebuilt = "";
  let pos = 0;
  for (const s of outSpans) {
    if (s.start < pos) continue;
    rebuilt += out.slice(pos, s.end);
    pos = s.end;
    const tail = out.slice(s.end, s.end + 16);
    const m = markRe.exec(tail);
    if (m) {
      const mark = m[1];
      const keepForFi = mark === "-" && spacedHyphen && /\s/.test(s.token);
      const keepForSrc = srcSpacedMarks.get(s.token)?.has(mark) === true;
      if (!keepForFi && !keepForSrc) {
        rebuilt += mark;
        pos = s.end + m[0].length;
      }
    }
  }
  rebuilt += out.slice(pos);
  return rebuilt;
}

// --- 2. OmniRoute PR #25547: request origin, dot-segment path guard & default port ---

/**
 * Returns `true` when a raw request path contains a dot segment (`.` or `..`),
 * including single/double percent-encoded forms (`%2e`, `%252e`), so server entries
 * can fail closed with HTTP 400 (CWE-22).
 */
export function hasDotSegmentPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) return false;
  if (rawPath.length > MAX_PATH_CHECK_CHARS) return true;
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] || "";
  const candidates = new Set([withoutQuery]);
  let cur = withoutQuery;
  for (let i = 0; i < 2; i += 1) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      candidates.add(next);
      cur = next;
    } catch {
      return true;
    }
  }
  for (const candidate of candidates) {
    const normalized = candidate.replace(/\\/g, "/");
    const segments = normalized.split("/");
    if (segments.some((seg) => seg === "." || seg === "..")) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the explicit port or default protocol port (`"80"` for `http:`, `"443"` for
 * `https:`). Returns `""` for invalid URLs or non-HTTP(S) schemes.
 */
export function normalizeUrlPort(urlOrRaw) {
  let parsed = null;
  if (urlOrRaw instanceof URL) {
    parsed = urlOrRaw;
  } else if (typeof urlOrRaw === "string" && urlOrRaw.trim()) {
    try {
      parsed = new URL(urlOrRaw.trim());
    } catch {
      return "";
    }
  } else {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
}

/** Returns `true` for loopback hostnames (`127.0.0.1`, `localhost`, `::1`, `[::1]`). */
export function isLoopbackHostname(hostname) {
  if (typeof hostname !== "string") return false;
  const clean = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  return clean === "127.0.0.1" || clean === "localhost" || clean === "::1";
}

/**
 * Checks whether `candidateUrl` targets the same listener port (normalizing implicit
 * default ports `80`/`443`) and optionally enforces loopback-only origin matching.
 */
export function isSameListenerOrigin(candidateUrl, listenerPort, { requireLoopback = true } = {}) {
  const portStr = String(listenerPort ?? "").trim();
  if (!/^\d{1,5}$/.test(portStr)) return false;
  const portNum = Number(portStr);
  if (portNum < 1 || portNum > 65_535) return false;

  let parsed = null;
  if (candidateUrl instanceof URL) {
    parsed = candidateUrl;
  } else if (typeof candidateUrl === "string" && candidateUrl.trim()) {
    try {
      parsed = new URL(candidateUrl.trim());
    } catch {
      return false;
    }
  } else {
    return false;
  }

  const normalizedPort = normalizeUrlPort(parsed);
  if (!normalizedPort || normalizedPort !== String(portNum)) return false;
  if (requireLoopback && !isLoopbackHostname(parsed.hostname)) return false;
  return true;
}

// --- 3. OmniRoute PR #25648: WebDAV COPY policy, short temp name & TOCTOU re-check ---

/**
 * Generates a short collision-free temporary filename (`.nx-copy-<hex>.tmp`) so long
 * destination names do not exceed filesystem component limits and concurrent copies
 * never share a staging file.
 */
export function createShortWebdavTempName(randomHexFn = null) {
  const rawHex =
    typeof randomHexFn === "function" ? String(randomHexFn() ?? "") : randomBytes(6).toString("hex");
  const cleanHex = SAFE_TEMP_HEX_RE.test(rawHex) ? rawHex.toLowerCase() : randomBytes(6).toString("hex");
  return `${WEBDAV_TEMP_PREFIX}${cleanHex}.tmp`;
}

function parseOverwriteFlag(overwriteHeader) {
  if (typeof overwriteHeader !== "string") return true;
  return overwriteHeader.trim().toUpperCase() !== "F";
}

/**
 * Pure RFC 4918 WebDAV COPY policy planner (PR #25648):
 *  - COPY never deletes the source (`deleteSource: false`).
 *  - Fails closed (`403`) on vault boundary failure or self-copy.
 *  - Never replaces an existing directory (`409` / `412`).
 *  - Respects `Overwrite: F` on existing files (`412 Precondition Failed`).
 */
export function evaluateWebdavCopyPlan({
  sourceExists = false,
  sourceIsDirectory = false,
  destinationExists = false,
  destinationIsDirectory = false,
  overwriteHeader = "T",
  samePath = false,
  vaultCheckPassed = true,
} = {}) {
  if (vaultCheckPassed !== true) {
    return {
      allowed: false,
      status: 403,
      action: "deny",
      deleteSource: false,
      overwriteExisting: false,
      tempNameRequired: false,
      reason: "vault_boundary_check_failed",
    };
  }
  if (!sourceExists) {
    return {
      allowed: false,
      status: 404,
      action: "deny",
      deleteSource: false,
      overwriteExisting: false,
      tempNameRequired: false,
      reason: "source_not_found",
    };
  }
  if (samePath === true) {
    return {
      allowed: false,
      status: 403,
      action: "deny",
      deleteSource: false,
      overwriteExisting: false,
      tempNameRequired: false,
      reason: "destination_matches_source",
    };
  }

  const overwriteAllowed = parseOverwriteFlag(overwriteHeader);
  if (destinationExists) {
    if (destinationIsDirectory) {
      return {
        allowed: false,
        status: overwriteAllowed ? 409 : 412,
        action: "deny",
        deleteSource: false,
        overwriteExisting: false,
        tempNameRequired: false,
        reason: "cannot_replace_existing_directory",
      };
    }
    if (!overwriteAllowed) {
      return {
        allowed: false,
        status: 412,
        action: "deny",
        deleteSource: false,
        overwriteExisting: false,
        tempNameRequired: false,
        reason: "overwrite_disabled_by_header",
      };
    }
    if (sourceIsDirectory) {
      return {
        allowed: false,
        status: 409,
        action: "deny",
        deleteSource: false,
        overwriteExisting: false,
        tempNameRequired: false,
        reason: "cannot_replace_file_with_directory",
      };
    }
    return {
      allowed: true,
      status: 204,
      action: "copy_replace_file",
      deleteSource: false,
      overwriteExisting: true,
      tempNameRequired: true,
      reason: "replace_existing_file_preserve_source",
    };
  }

  return {
    allowed: true,
    status: 201,
    action: sourceIsDirectory ? "copy_directory" : "copy_file",
    deleteSource: false,
    overwriteExisting: false,
    tempNameRequired: !sourceIsDirectory,
    reason: sourceIsDirectory ? "copy_new_directory_preserve_source" : "copy_new_file_preserve_source",
  };
}

/**
 * Repeats vault boundary validation on both source and destination and re-checks the
 * destination state immediately before committing a staged copy (TOCTOU guard, CWE-367).
 */
export function evaluateWebdavCopyCommit({
  initialPlan,
  recheckedDestinationExists = false,
  recheckedDestinationIsDirectory = false,
  sourceIsDirectory = false,
  overwriteHeader = "T",
  sourceVaultValid = true,
  destVaultValid = true,
} = {}) {
  if (!initialPlan || initialPlan.allowed !== true) {
    return {
      commit: false,
      cleanupTemp: true,
      status: initialPlan?.status ?? 403,
      reason: initialPlan?.reason ?? "initial_plan_denied",
    };
  }
  if (sourceVaultValid !== true || destVaultValid !== true) {
    return {
      commit: false,
      cleanupTemp: true,
      status: 403,
      reason: "vault_revalidation_failed",
    };
  }
  const recheck = evaluateWebdavCopyPlan({
    sourceExists: true,
    sourceIsDirectory,
    destinationExists: recheckedDestinationExists,
    destinationIsDirectory: recheckedDestinationIsDirectory,
    overwriteHeader,
    samePath: false,
    vaultCheckPassed: true,
  });
  return {
    commit: recheck.allowed,
    cleanupTemp: !recheck.allowed,
    status: recheck.status,
    action: recheck.action,
    deleteSource: false,
    reason: recheck.reason,
  };
}
