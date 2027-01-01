#!/usr/bin/env node
/**
 * NXR-27 headless core footprint measurement (zero external dependencies).
 * Measures exact disk bytes of `open-sse/nexus/` (headless router core),
 * cold/warm ESM import latency, and Node RSS / heapUsed after starting
 * a loopback proxy server. Honestly leaves Next.js full-UI build metrics as
 * `[UNMEASURED]` when `.next/` standalone output is absent.
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const coreDir = path.join(root, "open-sse", "nexus");

function dirBytes(dir) {
  let bytes = 0;
  let files = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const sub = dirBytes(full);
      bytes += sub.bytes;
      files += sub.files;
    } else if (ent.isFile()) {
      bytes += fs.statSync(full).size;
      files += 1;
    }
  }
  return { bytes, files };
}

const coreSize = dirBytes(coreDir);
const t0 = performance.now();
const mod = await import("../open-sse/nexus/index.js");
const coldImportMs = Number((performance.now() - t0).toFixed(2));
const t1 = performance.now();
await import("../open-sse/nexus/index.js");
const warmImportMs = Number((performance.now() - t1).toFixed(2));

const srv = mod.createNexusRouterServer({
  host: "127.0.0.1",
  port: 0,
  gatewayUrl: "http://127.0.0.1:9",
});
await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
const mem = process.memoryUsage();
await new Promise((resolve) => srv.close(resolve));

const nextStandaloneExists = fs.existsSync(path.join(root, ".next", "standalone"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

console.log(
  JSON.stringify(
    {
      schema: "nexus-router.footprint.v1",
      llm_agent_credit: "Antigravity (Google DeepMind) — Gemini session (NXR-27)",
      node_version: process.version,
      platform: process.platform,
      headless_core_dir: "open-sse/nexus",
      headless_core_files: coreSize.files,
      headless_core_bytes: coreSize.bytes,
      headless_core_kib: Number((coreSize.bytes / 1024).toFixed(2)),
      cold_import_ms: coldImportMs,
      warm_import_ms: warmImportMs,
      idle_rss_mib: Number((mem.rss / (1024 * 1024)).toFixed(2)),
      idle_heap_used_mib: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      full_ui_dependency_count: Object.keys(pkg.dependencies || {}).length,
      full_ui_standalone_status: nextStandaloneExists ? "present_run_separately" : "[UNMEASURED_NO_STANDALONE_BUILD]",
    },
    null,
    2,
  ),
);
