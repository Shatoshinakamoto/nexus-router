#!/usr/bin/env node
// =============================================================================
// File: scripts/verify_npm_pack_release.mjs
// Purpose: NXH-W5-03 npm release pack auditor (Node stdlib only).
//          - Audits root `package.json` and `packages/nexus-router-core/package.json`
//            publish manifests (name, version, MIT license, `bin` entries on disk,
//            zero heavy dependencies in core).
//          - Verifies dual-MIT attribution files (`LICENSE` plus `CREDITS.md` or
//            `README.md` mentioning OmniRoute and 9Router).
//          - Scans publishable files (skipping `node_modules`, `.git`,
//            `HistoryTest`, `tests`) refusing `.env`, `.pem`, `.key`, `id_rsa`,
//            symlinks (CWE-59), path escapes (CWE-22), and high-confidence secret
//            patterns (CWE-532).
//          - Computes a deterministic SHA-512 SRI integrity digest (`sha512-<b64>`)
//            across the sorted publishable file manifest and verifies
//            `open-sse/nexus` + `packages/nexus-router-core` < 250 KiB.
// Dependencies: node:fs, node:path, node:crypto (zero external deps).
// =============================================================================

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CORE_SIZE_LIMIT_BYTES = 250 * 1024;
export const MAX_TEXT_SCAN_BYTES = 4 * 1024 * 1024;

const SKIP_DIRS = new Set(["node_modules", ".git", "HistoryTest", "tests", "__tests__"]);
const ROOT_SCAN_SKIP_DIRS = new Set(["node_modules", ".git", "HistoryTest", "tests"]);

const HEAVY_CORE_DEPS = [
  "next",
  "monaco-editor",
  "playwright",
  "playwright-core",
  "sharp",
  "@aws-sdk",
  "onnxruntime-node",
  "electron",
  "puppeteer",
  "typescript",
  "react",
  "react-dom",
  "jsdom",
  "mermaid",
  "better-sqlite3",
  "sql.js",
];

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ALLOWED_ENV_TEMPLATE_RE = /^\.env(?:\.[A-Za-z0-9_-]+)?\.example$/i;

const FORBIDDEN_FILE_NAMES = new Set(["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]);
const FORBIDDEN_EXTS = new Set([".pem", ".key", ".ppk", ".p12", ".pfx"]);

// Patterns are matched against file contents without embedding literal secrets.
const SECRET_PATTERNS = [
  { label: "private_key_block", re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { label: "aws_access_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { label: "provider_api_key", re: /\bsk-(?:proj-|ant-api03-)[A-Za-z0-9_-]{24,}\b/ },
  { label: "slack_token", re: /\bxox[baprs]-[0-9]{10,}-[A-Za-z0-9-]{16,}\b/ },
  { label: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

function cmpCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosixRel(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).split(path.sep).join("/");
}

function isInsideRoot(realRoot, candidate) {
  const rel = path.relative(realRoot, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeRelativeEntry(entry) {
  if (typeof entry !== "string" || entry.length === 0) return false;
  if (entry.includes("\0")) return false;
  if (path.isAbsolute(entry) || /^[A-Za-z]:/.test(entry)) return false;
  const parts = entry.replace(/\\/g, "/").split("/");
  return !parts.includes("..");
}

function isHeavyDep(name) {
  return HEAVY_CORE_DEPS.some((heavy) => name === heavy || name.startsWith(`${heavy}/`));
}

export function isForbiddenFileName(fileName) {
  const lower = fileName.toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.")) {
    return !ALLOWED_ENV_TEMPLATE_RE.test(fileName);
  }
  if (FORBIDDEN_FILE_NAMES.has(lower)) {
    return true;
  }
  const ext = path.extname(lower);
  if (FORBIDDEN_EXTS.has(ext)) {
    return true;
  }
  return false;
}

function readRegularFileNoSymlink(realRoot, relPath, errors, label) {
  if (!safeRelativeEntry(relPath)) {
    errors.push(`${label}: invalid or escaping relative path "${relPath}" (CWE-22)`);
    return null;
  }
  const full = path.join(realRoot, relPath);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    errors.push(`${label}: missing file "${relPath}"`);
    return null;
  }
  if (st.isSymbolicLink()) {
    errors.push(`${label}: symlink refused at "${relPath}" (CWE-59)`);
    return null;
  }
  if (!st.isFile()) {
    errors.push(`${label}: expected regular file at "${relPath}"`);
    return null;
  }
  const realFull = fs.realpathSync(full);
  if (!isInsideRoot(realRoot, realFull)) {
    errors.push(`${label}: resolved path escapes root "${relPath}" (CWE-22)`);
    return null;
  }
  return fs.readFileSync(realFull);
}

function parseJsonManifest(realRoot, relPath, errors, label) {
  const buf = readRegularFileNoSymlink(realRoot, relPath, errors, label);
  if (!buf) return null;
  let parsed;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch (err) {
    errors.push(`${label}: invalid JSON in "${relPath}": ${err.message}`);
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push(`${label}: manifest "${relPath}" must be a JSON object`);
    return null;
  }
  return parsed;
}

function auditRootManifest(realRoot, pkg, errors) {
  if (!pkg) return null;
  if (typeof pkg.name !== "string" || pkg.name.trim().length === 0) {
    errors.push("root manifest: missing or empty 'name'");
  }
  if (typeof pkg.version !== "string" || !SEMVER_RE.test(pkg.version)) {
    errors.push(`root manifest: invalid semver 'version' (${String(pkg.version)})`);
  }
  if (pkg.license !== "MIT") {
    errors.push(`root manifest: expected license "MIT", got ${JSON.stringify(pkg.license)}`);
  }

  const binEntries = [];
  if (typeof pkg.bin === "string") {
    binEntries.push([pkg.name || "default", pkg.bin]);
  } else if (pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin)) {
    for (const [cmd, target] of Object.entries(pkg.bin)) {
      binEntries.push([cmd, target]);
    }
  }
  if (binEntries.length === 0) {
    errors.push("root manifest: missing 'bin' CLI entries");
  }
  for (const [cmd, target] of binEntries) {
    const buf = readRegularFileNoSymlink(realRoot, target, errors, `bin[${cmd}]`);
    if (buf && buf.length === 0) {
      errors.push(`bin[${cmd}]: CLI entry "${target}" is empty`);
    }
  }

  return {
    name: pkg.name ?? null,
    version: pkg.version ?? null,
    license: pkg.license ?? null,
    binCount: binEntries.length,
    binTargets: binEntries.map(([, target]) => target).sort(cmpCodeUnit),
  };
}

function auditCoreManifest(realRoot, pkg, errors) {
  if (!pkg) return null;
  if (typeof pkg.name !== "string" || pkg.name.trim().length === 0) {
    errors.push("core manifest: missing or empty 'name'");
  }
  if (typeof pkg.version !== "string" || !SEMVER_RE.test(pkg.version)) {
    errors.push(`core manifest: invalid semver 'version' (${String(pkg.version)})`);
  }
  if (pkg.license !== "MIT") {
    errors.push(`core manifest: expected license "MIT", got ${JSON.stringify(pkg.license)}`);
  }

  const deps =
    pkg.dependencies && typeof pkg.dependencies === "object" && !Array.isArray(pkg.dependencies)
      ? Object.keys(pkg.dependencies)
      : [];
  const optDeps =
    pkg.optionalDependencies &&
    typeof pkg.optionalDependencies === "object" &&
    !Array.isArray(pkg.optionalDependencies)
      ? Object.keys(pkg.optionalDependencies)
      : [];
  const peerDeps =
    pkg.peerDependencies &&
    typeof pkg.peerDependencies === "object" &&
    !Array.isArray(pkg.peerDependencies)
      ? Object.keys(pkg.peerDependencies)
      : [];

  for (const dep of deps) {
    const kind = isHeavyDep(dep) ? "heavy dependency" : "dependency";
    errors.push(`core manifest: forbidden ${kind} "${dep}" in dependencies (core must have 0 deps)`);
  }
  for (const dep of [...optDeps, ...peerDeps]) {
    if (isHeavyDep(dep)) {
      errors.push(`core manifest: forbidden heavy dependency "${dep}"`);
    }
  }

  if (typeof pkg.main === "string") {
    const cleanMain = pkg.main.replace(/^\.\//, "");
    const mainRel = path.posix.join("packages/nexus-router-core", cleanMain);
    readRegularFileNoSymlink(realRoot, mainRel, errors, "core.main");
  } else {
    errors.push("core manifest: missing 'main' entry");
  }

  return {
    name: pkg.name ?? null,
    version: pkg.version ?? null,
    license: pkg.license ?? null,
    dependencyCount: deps.length,
    heavyDepHits: [...deps, ...optDeps, ...peerDeps].filter(isHeavyDep).sort(cmpCodeUnit),
  };
}

function auditDualMitAttribution(realRoot, errors) {
  const licenseBuf = readRegularFileNoSymlink(realRoot, "LICENSE", errors, "attribution");
  const licenseOk =
    Boolean(licenseBuf) &&
    /\bMIT License\b/i.test(licenseBuf.toString("utf8")) &&
    /Permission is hereby granted/i.test(licenseBuf.toString("utf8"));
  if (licenseBuf && !licenseOk) {
    errors.push("attribution: LICENSE must contain standard MIT License text");
  }

  let matchedNotice = null;
  for (const candidate of ["CREDITS.md", "README.md"]) {
    const full = path.join(realRoot, candidate);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      errors.push(`attribution: symlink refused at "${candidate}" (CWE-59)`);
      continue;
    }
    if (!st.isFile()) continue;
    const realFull = fs.realpathSync(full);
    if (!isInsideRoot(realRoot, realFull)) {
      errors.push(`attribution: resolved path escapes root "${candidate}" (CWE-22)`);
      continue;
    }
    const text = fs.readFileSync(realFull, "utf8");
    if (/omniroute/i.test(text) && /9router/i.test(text)) {
      matchedNotice = candidate;
      break;
    }
  }
  if (!matchedNotice) {
    errors.push("attribution: CREDITS.md or README.md must credit both OmniRoute and 9Router");
  }
  return { licenseOk, noticeFile: matchedNotice };
}

function shouldSkipPublishedRel(relPath) {
  if (/\.test\.[cm]?[jt]sx?$/i.test(relPath)) return true;
  if (relPath.endsWith(".nft.json")) return true;
  if (relPath.includes("/__tests__/") || relPath.startsWith("__tests__/")) return true;
  return false;
}

function scanTreeForForbiddenNames(realRoot, errors) {
  const stack = [realRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      errors.push(`scan: unreadable directory "${toPosixRel(realRoot, current)}"`);
      continue;
    }
    entries.sort((a, b) => cmpCodeUnit(a.name, b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = toPosixRel(realRoot, full);
      if (entry.isSymbolicLink()) {
        if (!ROOT_SCAN_SKIP_DIRS.has(entry.name)) {
          errors.push(`scan: symlink refused at "${rel}" (CWE-59)`);
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (!ROOT_SCAN_SKIP_DIRS.has(entry.name)) {
          stack.push(full);
        }
        continue;
      }
      if (entry.isFile() && isForbiddenFileName(entry.name)) {
        errors.push(`scan: forbidden sensitive file "${rel}" (CWE-532)`);
      }
    }
  }
}

function collectPublishableFiles(realRoot, rootPkg, errors) {
  const seen = new Set();
  const files = [];

  function addFile(full) {
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      errors.push(`publish: symlink refused at "${toPosixRel(realRoot, full)}" (CWE-59)`);
      return;
    }
    if (!st.isFile()) return;
    const realFull = fs.realpathSync(full);
    if (!isInsideRoot(realRoot, realFull)) {
      errors.push(`publish: path escapes root "${toPosixRel(realRoot, full)}" (CWE-22)`);
      return;
    }
    const rel = toPosixRel(realRoot, realFull);
    if (seen.has(rel) || shouldSkipPublishedRel(rel)) return;
    seen.add(rel);
    files.push({ rel, full: realFull, size: st.size });
  }

  function walkDir(dir) {
    const stack = [dir];
    while (stack.length > 0) {
      const current = stack.pop();
      const entries = fs.readdirSync(current, { withFileTypes: true });
      entries.sort((a, b) => cmpCodeUnit(a.name, b.name));
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isSymbolicLink()) {
          if (!SKIP_DIRS.has(entry.name)) {
            errors.push(`publish: symlink refused at "${toPosixRel(realRoot, full)}" (CWE-59)`);
          }
          continue;
        }
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) {
            stack.push(full);
          }
        } else if (entry.isFile()) {
          addFile(full);
        }
      }
    }
  }

  const declared = Array.isArray(rootPkg?.files) ? rootPkg.files : [];
  const seeds = [...declared, "package.json", "CREDITS.md", "packages/nexus-router-core"];

  for (const rawEntry of seeds) {
    if (typeof rawEntry !== "string" || rawEntry.startsWith("!")) continue;
    const cleaned = rawEntry.replace(/\/+$/, "");
    if (!safeRelativeEntry(cleaned)) {
      errors.push(`manifest.files: invalid or escaping entry "${rawEntry}" (CWE-22)`);
      continue;
    }
    const full = path.join(realRoot, cleaned);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      errors.push(`publish: symlink refused at "${cleaned}" (CWE-59)`);
      continue;
    }
    const realFull = fs.realpathSync(full);
    if (!isInsideRoot(realRoot, realFull)) {
      errors.push(`publish: resolved path escapes root "${cleaned}" (CWE-22)`);
      continue;
    }
    if (st.isDirectory()) {
      walkDir(realFull);
    } else if (st.isFile()) {
      addFile(realFull);
    }
  }

  files.sort((a, b) => cmpCodeUnit(a.rel, b.rel));
  return files;
}

function measureDirBytesNoSymlink(realRoot, relDir, errors) {
  const fullDir = path.join(realRoot, relDir);
  let st;
  try {
    st = fs.lstatSync(fullDir);
  } catch {
    errors.push(`core-budget: missing directory "${relDir}"`);
    return 0;
  }
  if (st.isSymbolicLink()) {
    errors.push(`core-budget: symlink refused at "${relDir}" (CWE-59)`);
    return 0;
  }
  if (!st.isDirectory()) {
    errors.push(`core-budget: expected directory "${relDir}"`);
    return 0;
  }
  let total = 0;
  const stack = [fs.realpathSync(fullDir)];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        errors.push(`core-budget: symlink refused at "${toPosixRel(realRoot, full)}" (CWE-59)`);
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        total += fs.lstatSync(full).size;
      }
    }
  }
  return total;
}

export function computeManifestSri(entries) {
  const sorted = [...entries].sort((a, b) => cmpCodeUnit(a.rel, b.rel));
  const hash = crypto.createHash("sha512");
  for (const item of sorted) {
    hash.update(`${item.rel}\0${item.sha256}\0${item.size}\n`, "utf8");
  }
  return `sha512-${hash.digest("base64")}`;
}

export function auditNpmPackRelease(rootDir, options = {}) {
  const sizeLimit = options.coreSizeLimitBytes ?? CORE_SIZE_LIMIT_BYTES;
  const errors = [];
  const realRoot = fs.realpathSync(path.resolve(rootDir));

  const rootPkg = parseJsonManifest(realRoot, "package.json", errors, "root manifest");
  const corePkg = parseJsonManifest(
    realRoot,
    "packages/nexus-router-core/package.json",
    errors,
    "core manifest",
  );

  const rootSummary = auditRootManifest(realRoot, rootPkg, errors);
  const coreSummary = auditCoreManifest(realRoot, corePkg, errors);
  const attribution = auditDualMitAttribution(realRoot, errors);

  scanTreeForForbiddenNames(realRoot, errors);

  const publishable = collectPublishableFiles(realRoot, rootPkg, errors);
  const manifestEntries = [];
  let totalBytes = 0;
  let skippedContentScans = 0;

  for (const file of publishable) {
    totalBytes += file.size;
    const buf = fs.readFileSync(file.full);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    manifestEntries.push({ rel: file.rel, size: file.size, sha256 });

    if (file.size > MAX_TEXT_SCAN_BYTES || buf.includes(0)) {
      skippedContentScans += 1;
      continue;
    }
    const text = buf.toString("utf8");
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.re.test(text)) {
        errors.push(`secret-scan: ${pattern.label} detected in "${file.rel}" (CWE-532)`);
      }
    }
  }

  const sriDigest = computeManifestSri(manifestEntries);

  const openSseNexusBytes = measureDirBytesNoSymlink(realRoot, "open-sse/nexus", errors);
  const corePkgBytes = measureDirBytesNoSymlink(realRoot, "packages/nexus-router-core", errors);
  const coreBudgetBytes = openSseNexusBytes + corePkgBytes;
  if (coreBudgetBytes >= sizeLimit) {
    errors.push(
      `core-budget: open-sse/nexus + packages/nexus-router-core is ${coreBudgetBytes} B (limit < ${sizeLimit} B)`,
    );
  }

  return {
    ok: errors.length === 0,
    rootDir: realRoot,
    manifests: {
      root: rootSummary,
      core: coreSummary,
    },
    attribution,
    scannedFiles: manifestEntries.length,
    skippedContentScans,
    totalPublishableBytes: totalBytes,
    openSseNexusBytes,
    corePackageBytes: corePkgBytes,
    coreBudgetBytes,
    coreSizeLimitBytes: sizeLimit,
    sriDigest,
    errors,
  };
}

function parseCliArgs(argv) {
  let rootDir = path.resolve(import.meta.dirname, "..");
  let jsonMode = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      jsonMode = true;
    } else if (arg === "--root" && i + 1 < argv.length) {
      rootDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--root=")) {
      rootDir = arg.slice("--root=".length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { rootDir, jsonMode };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const selfPath = path.join(import.meta.dirname, "verify_npm_pack_release.mjs");
  return path.resolve(process.argv[1]) === path.resolve(selfPath);
}

if (isMainModule()) {
  const { rootDir, jsonMode } = parseCliArgs(process.argv.slice(2));
  const result = auditNpmPackRelease(rootDir);
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      `OK: npm pack release audit passed (${result.scannedFiles} files, ${result.totalPublishableBytes} B publishable, core=${result.coreBudgetBytes} B / < ${result.coreSizeLimitBytes} B, attribution=${result.attribution.noticeFile}, integrity=${result.sriDigest})`,
    );
  } else {
    console.error(`FAIL: npm pack release audit found ${result.errors.length} issue(s):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}
