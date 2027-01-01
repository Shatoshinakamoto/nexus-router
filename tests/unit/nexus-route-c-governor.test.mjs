import assert from "node:assert/strict";
import test from "node:test";
import {
  daemonRamBudgetMiB,
  estimateLoopTokenCost,
  selectTsChecker,
  sliceDiagnosticsTopK,
} from "../../open-sse/nexus/index.js";

test("NXR-24: sliceDiagnosticsTopK deduplicates noisy errors and enforces top-K cap", () => {
  const lines = [
    "error[E0308]: mismatched types in src/a.rs:10",
    "error[E0308]:   mismatched types in src/a.rs:10",
    { ruleId: "TS2322", file: "src/App.tsx", line: 4, message: "Type string is not assignable" },
    "error[E0425]: cannot find value foo",
  ];
  const res = sliceDiagnosticsTopK(lines, 2);
  assert.equal(res.droppedDuplicates, 1);
  assert.equal(res.totalUnique, 3);
  assert.equal(res.truncated, true);
  assert.equal(res.items.length, 2);
});

test("NXR-24: estimateLoopTokenCost, daemonRamBudgetMiB & selectTsChecker", () => {
  const cost = estimateLoopTokenCost({ retries: 4, contextTokens: 1000, diagTokens: 1000, patchTokens: 500 });
  assert.equal(cost.perTurnTokens, 2500);
  assert.equal(cost.totalTokens, 10000);
  assert.equal(cost.shouldSliceDiagnostics, true);

  assert.equal(daemonRamBudgetMiB(1024), 0);
  assert.equal(daemonRamBudgetMiB(4096), 1024);

  assert.equal(selectTsChecker("win32").devCheckOnly, false);
  assert.match(selectTsChecker("linux").command, /^ftl-ts /);
  assert.equal(selectTsChecker("linux").devCheckOnly, true);
});
