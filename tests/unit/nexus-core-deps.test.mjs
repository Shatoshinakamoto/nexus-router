import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const NEXUS_DIR = path.resolve(process.cwd(), "open-sse", "nexus");
const IMPORT_RE = /^\s*import\s+(?:[^"']+from\s+)?["']([^"']+)["']/gm;

function isAllowedCoreSpecifier(spec) {
  if (spec.startsWith("./") || spec.startsWith("../")) return true;
  if (spec.startsWith("node:")) return true;
  if (spec.startsWith("@noble/")) return true;
  return false;
}

test("HWOPT-19: open-sse/nexus core stays free of UI, browser, and heavy SDK dependencies", () => {
  const files = fs
    .readdirSync(NEXUS_DIR)
    .filter((f) => f.endsWith(".js"))
    .sort();
  assert.ok(files.length >= 15, `expected >= 15 nexus modules, found ${files.length}`);

  const forbidden = [];
  for (const file of files) {
    const src = fs.readFileSync(path.join(NEXUS_DIR, file), "utf8");
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1];
      if (!isAllowedCoreSpecifier(spec)) {
        forbidden.push(`${file} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(forbidden, [], `unexpected heavy dependency imports: ${forbidden.join(", ")}`);
});
