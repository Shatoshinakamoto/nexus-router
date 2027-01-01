import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("NXR-26: packages/nexus-router-core has zero heavy deps and stays under 250 KiB", async () => {
  const pkgPath = path.join(repoRoot, "packages/nexus-router-core/package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  assert.equal(pkg.name, "nexus-router-core");
  assert.equal(pkg.license, "MIT");

  const deps = Object.keys(pkg.dependencies || {});
  assert.equal(deps.length, 0);

  const forbidden = ["next", "monaco-editor", "playwright", "sharp", "@aws-sdk"];
  for (const name of forbidden) {
    assert.ok(!deps.includes(name), `unexpected heavy dep: ${name}`);
  }

  const coreMod = await import("../../packages/nexus-router-core/index.js");
  assert.equal(typeof coreMod.createNexusRouterServer, "function");
  assert.equal(typeof coreMod.NexusAbuseLimiter, "function");
  assert.equal(typeof coreMod.createOpsMetricsCollector, "function");
  assert.equal(typeof coreMod.clampPageValue, "function");

  let totalBytes = 0;
  for (const dir of [
    path.join(repoRoot, "open-sse/nexus"),
    path.join(repoRoot, "packages/nexus-router-core"),
  ]) {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (fs.statSync(full).isFile()) {
        totalBytes += fs.statSync(full).size;
      }
    }
  }
  assert.ok(totalBytes < 250 * 1024, `expected < 250 KiB, got ${totalBytes} bytes`);
});
