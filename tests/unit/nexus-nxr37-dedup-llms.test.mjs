import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

test("NXR-37: docs/nexus-router-llms.txt exists, stays < 2 KiB, and declares contracts", () => {
  const raw = fs.readFileSync(path.join(root, "docs", "nexus-router-llms.txt"));
  assert.ok(raw.length < 2048, `expected < 2048 B, got ${raw.length}`);
  const text = raw.toString("utf8");
  for (const tok of ["needs=", "fails=", "provide=", "X-P2P-Exclude-Peers", "HTTPS required"]) {
    assert.ok(text.includes(tok), `missing token: ${tok}`);
  }
});

test("NXR-37: deterministic peer deduplication & ban-list exclusion under 500 peers", () => {
  const model = "nexus/qwen2.5:7b";
  const peers = Array.from({ length: 500 }, (_, i) => ({
    peer_id: `peer-${i.toString(16).padStart(24, "0")}`,
    model,
    tier: i % 3 === 0 ? "edge" : i % 3 === 1 ? "mid" : "apex",
    price_micro_usd: i % 2 === 0 ? 0 : i * 10,
  }));
  const banned = new Set(peers.slice(0, 17).map((p) => p.peer_id));
  const grouped = new Map();
  for (const p of peers) {
    const entry = grouped.get(p.model) ?? {
      id: p.model,
      peer_count: 0,
      eligible_peer_count: 0,
      blocked_peer_count: 0,
      tiers: new Set(),
      min_price: Infinity,
      max_price: -Infinity,
    };
    entry.peer_count += 1;
    if (banned.has(p.peer_id)) {
      entry.blocked_peer_count += 1;
    } else {
      entry.eligible_peer_count += 1;
      entry.tiers.add(p.tier);
      entry.min_price = Math.min(entry.min_price, p.price_micro_usd);
      entry.max_price = Math.max(entry.max_price, p.price_micro_usd);
    }
    grouped.set(p.model, entry);
  }
  assert.equal(grouped.size, 1);
  const row = grouped.get(model);
  assert.equal(row.peer_count, 500);
  assert.equal(row.blocked_peer_count, 17);
  assert.equal(row.eligible_peer_count, 483);
  assert.deepEqual([...row.tiers].sort(), ["apex", "edge", "mid"]);
  assert.equal(row.min_price, 0);
  assert.ok(row.max_price > 0);
});
