import assert from "node:assert/strict";
import { test } from "node:test";
import { filterCatalogByRangeRule, validateRangeComboRule } from "../../open-sse/nexus/index.js";

test("NXR-22: range combo excludes os_paged_spill and enforces min_free_os_ram_mib (FLM-04)", () => {
  const catalog = [
    {
      id: "nexus/paged-model",
      nexus: { eligible_peer_count: 2, tiers: ["fast"], spill_modes: ["os_paged_spill"], min_free_os_ram_mib: 512 },
    },
    {
      id: "nexus/clean-model",
      nexus: { eligible_peer_count: 2, tiers: ["fast"], spill_modes: ["cpu_inplace"], min_free_os_ram_mib: 5200 },
    },
    {
      id: "nexus/legacy-peer-no-field",
      nexus: { eligible_peer_count: 2, tiers: ["fast"] },
    },
  ];
  const filtered = filterCatalogByRangeRule(catalog, {
    tiers: ["fast"],
    exclude_spill_modes: ["os_paged_spill"],
    min_free_os_ram_mib: 1024,
  });
  assert.deepEqual(
    filtered.map((x) => x.id),
    ["nexus/clean-model", "nexus/legacy-peer-no-field"],
  );
  assert.throws(() => validateRangeComboRule({ exclude_spill_modes: ["bogus"] }));
  assert.throws(() => validateRangeComboRule({ min_free_os_ram_mib: -5 }));
});
