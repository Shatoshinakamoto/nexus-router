import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CORE_SIZE_LIMIT_BYTES,
  auditNpmPackRelease,
  isForbiddenFileName,
} from "../../scripts/verify_npm_pack_release.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

function makeSyntheticRepo(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-pack-audit-"));
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "open-sse/nexus"), { recursive: true });
  fs.mkdirSync(path.join(dir, "packages/nexus-router-core"), { recursive: true });

  const rootPkg = {
    name: "nexus-router",
    version: "3.8.57",
    type: "module",
    license: "MIT",
    bin: { "nexus-router": "bin/nexus-router.mjs" },
    files: ["bin/", "open-sse/", "LICENSE", "README.md"],
    ...(overrides.rootPkg || {}),
  };
  const corePkg = {
    name: "nexus-router-core",
    version: "3.8.57",
    type: "module",
    license: "MIT",
    main: "./index.js",
    dependencies: {},
    ...(overrides.corePkg || {}),
  };

  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(rootPkg, null, 2));
  fs.writeFileSync(
    path.join(dir, "packages/nexus-router-core/package.json"),
    JSON.stringify(corePkg, null, 2),
  );
  fs.writeFileSync(path.join(dir, "packages/nexus-router-core/index.js"), "export const ok = true;\n");
  if (!overrides.skipBin) {
    fs.writeFileSync(path.join(dir, "bin/nexus-router.mjs"), "#!/usr/bin/env node\nconsole.log('ok');\n");
  }
  fs.writeFileSync(path.join(dir, "open-sse/nexus/index.js"), "export const core = 1;\n");
  fs.writeFileSync(
    path.join(dir, "LICENSE"),
    "MIT License\n\nPermission is hereby granted, free of charge.\n",
  );
  fs.writeFileSync(
    path.join(dir, "CREDITS.md"),
    "Credits: OmniRoute (MIT) and 9Router (MIT).\n",
  );
  fs.writeFileSync(path.join(dir, "README.md"), "# synthetic\n");
  return dir;
}

describe("NXH-W5-03: verify_npm_pack_release.mjs", () => {
  it("passes on the live nexus-router repository with deterministic SHA-512 SRI", () => {
    const first = auditNpmPackRelease(repoRoot);
    const second = auditNpmPackRelease(repoRoot);

    assert.equal(first.ok, true, `unexpected errors: ${first.errors.join("; ")}`);
    assert.equal(first.manifests.root.name, "nexus-router");
    assert.equal(first.manifests.root.license, "MIT");
    assert.equal(first.manifests.core.name, "nexus-router-core");
    assert.equal(first.manifests.core.dependencyCount, 0);
    assert.equal(first.attribution.licenseOk, true);
    assert.equal(first.attribution.noticeFile, "CREDITS.md");
    assert.ok(first.scannedFiles > 0);
    assert.ok(
      first.coreBudgetBytes < CORE_SIZE_LIMIT_BYTES,
      `expected < ${CORE_SIZE_LIMIT_BYTES}, got ${first.coreBudgetBytes}`,
    );
    assert.match(first.sriDigest, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
    assert.equal(first.sriDigest, second.sriDigest);
  });

  it("passes on a minimal synthetic repo and ignores .env.example", () => {
    const dir = makeSyntheticRepo();
    try {
      fs.writeFileSync(path.join(dir, ".env.example"), "PORT=20128\n");
      const res = auditNpmPackRelease(dir);
      assert.equal(res.ok, true, `unexpected errors: ${res.errors.join("; ")}`);
      assert.equal(isForbiddenFileName(".env.example"), false);
      assert.equal(isForbiddenFileName(".env"), true);
      assert.equal(isForbiddenFileName("server.pem"), true);
      assert.equal(isForbiddenFileName("priv.key"), true);
      assert.equal(isForbiddenFileName("id_rsa"), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects .env, .pem, .key, id_rsa, and high-confidence secret patterns", () => {
    const dir = makeSyntheticRepo();
    try {
      fs.writeFileSync(path.join(dir, ".env"), "PORT=20128\n");
      fs.writeFileSync(path.join(dir, "open-sse/nexus/cert.pem"), "stub\n");
      fs.writeFileSync(path.join(dir, "bin/dev.key"), "stub\n");
      fs.writeFileSync(path.join(dir, "id_rsa"), "stub\n");
      const dynAws = ["AK", "IA", "ABCDEFGHIJ123456"].join("");
      const dynPriv = ["-----BEGIN ", "RSA ", "PRIVATE KEY-----"].join("");
      fs.writeFileSync(
        path.join(dir, "open-sse/nexus/leak.js"),
        `export const a = "${dynAws}";\nexport const b = "${dynPriv}";\n`,
      );

      const res = auditNpmPackRelease(dir);
      assert.equal(res.ok, false);
      const joined = res.errors.join("\n");
      assert.match(joined, /\.env/);
      assert.match(joined, /cert\.pem/);
      assert.match(joined, /dev\.key/);
      assert.match(joined, /id_rsa/);
      assert.match(joined, /aws_access_key/);
      assert.match(joined, /private_key_block/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects missing bin entry and path-traversal bin target", () => {
    const missingBin = makeSyntheticRepo({ skipBin: true });
    const escapeBin = makeSyntheticRepo({
      rootPkg: { bin: { "nexus-router": "../outside.mjs" } },
    });
    try {
      const r1 = auditNpmPackRelease(missingBin);
      assert.equal(r1.ok, false);
      assert.match(r1.errors.join("\n"), /missing file "bin\/nexus-router\.mjs"/);

      const r2 = auditNpmPackRelease(escapeBin);
      assert.equal(r2.ok, false);
      assert.match(r2.errors.join("\n"), /CWE-22/);
    } finally {
      fs.rmSync(missingBin, { recursive: true, force: true });
      fs.rmSync(escapeBin, { recursive: true, force: true });
    }
  });

  it("rejects heavy dependencies in packages/nexus-router-core", () => {
    const dir = makeSyntheticRepo({
      corePkg: { dependencies: { playwright: "1.66.0", next: "16.5.3" } },
    });
    try {
      const res = auditNpmPackRelease(dir);
      assert.equal(res.ok, false);
      const joined = res.errors.join("\n");
      assert.match(joined, /heavy dependency "playwright"/);
      assert.match(joined, /heavy dependency "next"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects missing dual-MIT attribution and oversized core budget", () => {
    const dir = makeSyntheticRepo();
    try {
      fs.writeFileSync(path.join(dir, "CREDITS.md"), "Only one upstream named: OmniRoute.\n");
      const resAttr = auditNpmPackRelease(dir);
      assert.equal(resAttr.ok, false);
      assert.match(resAttr.errors.join("\n"), /OmniRoute and 9Router/);

      fs.writeFileSync(path.join(dir, "CREDITS.md"), "OmniRoute and 9Router (MIT).\n");
      const resBudget = auditNpmPackRelease(dir, { coreSizeLimitBytes: 10 });
      assert.equal(resBudget.ok, false);
      assert.match(resBudget.errors.join("\n"), /core-budget/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("changes SHA-512 SRI deterministically when publishable file content changes", () => {
    const dir = makeSyntheticRepo();
    try {
      const before = auditNpmPackRelease(dir);
      const repeat = auditNpmPackRelease(dir);
      assert.equal(before.sriDigest, repeat.sriDigest);

      fs.writeFileSync(path.join(dir, "open-sse/nexus/index.js"), "export const core = 2;\n");
      const after = auditNpmPackRelease(dir);
      assert.notEqual(before.sriDigest, after.sriDigest);
      assert.match(after.sriDigest, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
