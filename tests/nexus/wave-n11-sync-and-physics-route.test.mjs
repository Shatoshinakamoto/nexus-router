import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  GET as physicsAdvisorGet,
  POST as physicsAdvisorPost,
} from "../../src/app/api/nexus/physics-advisor/route.ts";
import {
  AIRLLM_MODEL_PRESETS,
  DEFAULT_OFFLOAD_CONFIG,
  DRIVE_BANDWIDTH_PRESETS,
  ENCRYPTED_ENVELOPE_PREFIX,
  FLEXGEN_REF_SPEEDUP,
  LANE_FAST_SINGLE_CHAT,
  LANE_SHARED_PREFIX_SWARM,
  LLAMA_405B_SPLIT_DISK_TB,
  OMNIROUTE_N11_BASE_SHA,
  OMNIROUTE_N11_COMMIT_CLASSIFICATION,
  OMNIROUTE_N11_HEAD_SHA,
  OMNIROUTE_N11_LICENSE,
  PHYSICS_ADVISOR_ROUTE_PATH,
  PHYSICS_ADVISOR_SCHEMA,
  PROXY_REDACTED_SECRET,
  PhysicsValidationError,
  accountProxyKey,
  buildLoggedProxyInfo,
  buildPhysicsAdvisorRequest,
  buildResolvedProxyResponsePayload,
  evaluatePreDownloadPhysics,
  getAccountProxyFormSignIn,
  getPhysicsAdvisorDefaults,
  isPrefixOnlyEncryptedEnvelope,
  isSameProxyAddress,
  keepStoredAccountProxySecrets,
  keepUnreadableAccountProxyPasswords,
  mapAccountProxyPasswords,
  mapProviderSpecificDataSecretsWithProxies,
  planAccountProxySweepUpdate,
  planResearchAutoOffload,
  redactAccountProxies,
  redactProxyUrl,
  redactProxyValue,
  requestPhysicsAdvisorEvaluation,
  requestPhysicsAdvisorPresets,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

const SAMPLE_USER = "sample-user";
const SAMPLE_PASS = "sample-pass";
const SAMPLE_RELAY = "sample-relay";

const proxyOf = (name) => ({
  type: "socks5",
  host: `${name}.proxy.example`,
  port: 1080,
  username: `${name}-user`,
  password: `${name}-pass`,
});

describe("Wave N11: OmniRoute upstream sync (b17bfbfc..fad9261e, MIT)", () => {
  it("records MIT LICENSE and honestly classifies all 10 commits", () => {
    assert.equal(OMNIROUTE_N11_BASE_SHA, "b17bfbfcca1d6d204256d23aaade5fd344845923");
    assert.equal(OMNIROUTE_N11_HEAD_SHA, "fad9261e20d1a79e4db01241c2182219adca4061");
    assert.equal(OMNIROUTE_N11_LICENSE, "MIT");
    assert.equal(OMNIROUTE_N11_COMMIT_CLASSIFICATION.length, 10);

    const uniqueShas = new Set(OMNIROUTE_N11_COMMIT_CLASSIFICATION.map((c) => c.sha));
    assert.equal(uniqueShas.size, 10);

    const allowed = new Set(["ported", "already-solved", "skipped"]);
    for (const row of OMNIROUTE_N11_COMMIT_CLASSIFICATION) {
      assert.ok(allowed.has(row.disposition), `unexpected disposition: ${row.disposition}`);
      assert.ok(/^[0-9a-f]{40}$/.test(row.sha), `bad sha: ${row.sha}`);
    }

    const ported = OMNIROUTE_N11_COMMIT_CLASSIFICATION.filter((c) => c.disposition === "ported");
    const alreadySolved = OMNIROUTE_N11_COMMIT_CLASSIFICATION.filter(
      (c) => c.disposition === "already-solved"
    );
    const skipped = OMNIROUTE_N11_COMMIT_CLASSIFICATION.filter((c) => c.disposition === "skipped");
    assert.equal(ported.length, 9);
    assert.equal(alreadySolved.length, 0);
    assert.equal(skipped.length, 1);
    assert.ok(ported.some((c) => c.pr === 25595));
    assert.ok(ported.some((c) => c.pr === 25678));
    assert.equal(skipped[0].sha, "97689f7b5ceb4a94cb5ba7166e45ecfb3c2fc0b2");
  });

  it("redacts proxy URLs, objects, logs, account lists, and resolvedProxyResponse payloads (#25595)", () => {
    const cases = [
      ["http://user:pass@host.example:8080", "http://***:***@host.example:8080"],
      ["socks5://user@host.example:1080", "socks5://***@host.example:1080"],
      ["http://:pass@host.example:8080", "http://:***@host.example:8080"],
      ["http://user::pass@host.example:8080", "http://***:***@host.example:8080"],
      ["user:pass@host.example:8080", "***:***@host.example:8080"],
      ["http://us@er:p@ss/word@host.example:8080", "http://***:***@host.example:8080"],
      ["http://user:pass@2001:db8::1:8080", "http://***:***@2001:db8::1:8080"],
      ["user:x://pass@host.example:8080", "***:***@host.example:8080"],
      ["user:pass@http://host.example:8080", "***:***@http://host.example:8080"],
      ["http://host.example:8080", "http://host.example:8080"],
      ["host.example:8080", "host.example:8080"],
      ["unknown", "unknown"],
      ["", ""],
    ];
    for (const [address, expected] of cases) {
      assert.equal(redactProxyUrl(address), expected, `redactProxyUrl failed for ${address}`);
    }
    assert.equal(redactProxyUrl(null), "");

    const proxyObj = {
      type: "vercel",
      host: "relay.example",
      port: 443,
      name: "logged",
      username: "",
      password: SAMPLE_PASS,
      relayAuth: SAMPLE_RELAY,
    };
    assert.deepEqual(redactProxyValue(proxyObj), {
      ...proxyObj,
      password: PROXY_REDACTED_SECRET,
      relayAuth: PROXY_REDACTED_SECRET,
    });
    assert.equal(proxyObj.password, SAMPLE_PASS, "original proxy must not be mutated");
    assert.equal(proxyObj.relayAuth, SAMPLE_RELAY);

    assert.deepEqual(buildLoggedProxyInfo(proxyObj), {
      type: "vercel",
      host: "relay.example",
      port: 443,
      name: "logged",
    });

    const resolved = {
      level: "account",
      proxy: { type: "http", host: "127.0.0.1", port: 8080, username: SAMPLE_USER, password: SAMPLE_PASS },
    };
    const responsePayload = buildResolvedProxyResponsePayload(resolved);
    assert.equal(responsePayload.level, "account");
    assert.equal(responsePayload.proxy.username, "***");
    assert.equal(responsePayload.proxy.password, "***");
    assert.equal(resolved.proxy.username, SAMPLE_USER, "stored resolution stays unredacted");
    assert.equal(resolved.proxy.password, SAMPLE_PASS);
    assert.equal(buildResolvedProxyResponsePayload(null), null);

    const accounts = [
      { fingerprint: "one", proxy: proxyOf("one") },
      { fingerprint: "two", proxyId: "pool-1" },
      { fingerprint: "three", proxy: null },
    ];
    assert.deepEqual(redactAccountProxies(accounts), [
      { fingerprint: "one", proxy: { ...proxyOf("one"), username: "***", password: "***" } },
      { fingerprint: "two", proxyId: "pool-1" },
      { fingerprint: "three", proxy: null },
    ]);
  });

  it("preserves per-proxy sign-ins across reorders, duplicate accounts, and duplicate (account, address) entries (#25595)", () => {
    const accounts = [
      { fingerprint: "one", proxy: proxyOf("one") },
      { fingerprint: "two", proxy: proxyOf("two") },
      { fingerprint: "three", proxyId: "pool-1" },
    ];
    const hidden = { username: "***", password: "***" };
    const shown = accounts.map((a) => (a.proxy ? { ...a, proxy: { ...a.proxy, ...hidden } } : a));

    // Form helper: empties placeholder only while showing another address.
    assert.equal(isSameProxyAddress(accounts[0].proxy, { type: "SOCKS5", host: " one.proxy.example ", port: "1080" }), true);
    assert.deepEqual(
      getAccountProxyFormSignIn(accounts[0].proxy, {
        type: "socks5",
        host: "other.example",
        port: 1080,
        username: "***",
        password: "***",
      }),
      ["", ""]
    );
    assert.deepEqual(
      getAccountProxyFormSignIn(accounts[0].proxy, {
        type: "socks5",
        host: "one.proxy.example ",
        port: "1080",
        username: "***",
        password: "***",
      }),
      ["***", "***"]
    );

    // Same list returned unchanged preserves secrets.
    assert.deepEqual(keepStoredAccountProxySecrets(shown, accounts), accounts);

    // Reordered list + port as string keeps each sign-in with its own account.
    const reordered = [
      shown[2],
      shown[1],
      { ...shown[0], proxy: { ...shown[0].proxy, port: "1080" } },
    ];
    const keptReordered = keepStoredAccountProxySecrets(reordered, accounts);
    assert.equal(keptReordered[1].proxy.username, "two-user");
    assert.equal(keptReordered[2].proxy.username, "one-user");

    // Account listed twice with different addresses keeps each sign-in.
    const twiceDiff = [...accounts, { fingerprint: "one", proxy: proxyOf("six") }];
    const twiceDiffShown = [...shown, { fingerprint: "one", proxy: { ...proxyOf("six"), ...hidden } }];
    assert.deepEqual(keepStoredAccountProxySecrets(twiceDiffShown, twiceDiff), twiceDiff);

    // Account listed twice with ONE address distinguishes entries counted from last.
    const other = { ...proxyOf("one"), username: "another-user", password: "another-pass" };
    const again = { fingerprint: "one", proxy: other };
    const shownAgain = { fingerprint: "one", proxy: { ...other, ...hidden } };
    assert.deepEqual(
      keepStoredAccountProxySecrets([...shown, shownAgain], [...accounts, again]),
      [...accounts, again]
    );
    assert.deepEqual(keepStoredAccountProxySecrets([shownAgain], [accounts[0], again]), [again]);

    // Never leaks stored sign-in to another address or another account.
    const movedHost = keepStoredAccountProxySecrets(
      [{ ...shown[0], proxy: { ...shown[0].proxy, host: "other.example" } }],
      accounts
    );
    assert.deepEqual(movedHost[0].proxy, { type: "socks5", host: "other.example", port: 1080 });

    const otherAcct = keepStoredAccountProxySecrets(
      [{ fingerprint: "five", proxy: shown[0].proxy }],
      accounts
    );
    assert.deepEqual(otherAcct[0].proxy, { type: "socks5", host: "one.proxy.example", port: 1080 });

    // New password replaces stored password while untouched username stays.
    const newPass = keepStoredAccountProxySecrets(
      [{ ...shown[0], proxy: { ...shown[0].proxy, password: "typed-now" } }],
      accounts
    );
    assert.deepEqual(newPass[0].proxy, { ...proxyOf("one"), password: "typed-now" });
  });

  it("handles account-proxy secret-at-rest parity, unreadable preservation, duplicate order, prefix-only clear, and CAS sweep (#25678)", () => {
    const fakeEnv = (suffix) => `${ENCRYPTED_ENVELOPE_PREFIX}${suffix}`;
    const validEnvelope = fakeEnv("aabbcc:112233:ddeeff");
    const unreadable1 = fakeEnv("00:00:01");
    const unreadable2 = fakeEnv("00:00:02");

    assert.equal(isPrefixOnlyEncryptedEnvelope(ENCRYPTED_ENVELOPE_PREFIX), true);
    assert.equal(isPrefixOnlyEncryptedEnvelope(fakeEnv("my pass")), true);
    assert.equal(isPrefixOnlyEncryptedEnvelope(fakeEnv("aa:bb")), true);
    assert.equal(isPrefixOnlyEncryptedEnvelope(validEnvelope), false);
    assert.equal(isPrefixOnlyEncryptedEnvelope("plain-password"), false);

    assert.equal(
      accountProxyKey({ fingerprint: "fp1", proxy: { type: "http", host: "10.0.0.9", port: 8080 } }),
      JSON.stringify(["fp1", "http", "10.0.0.9", 8080])
    );

    const typedEntry = {
      fingerprint: "typed",
      proxy: { type: "http", host: "10.0.0.9", port: 8080, username: "someone", password: "a pass" },
    };
    const prefixEntry = {
      fingerprint: "pref",
      proxy: { type: "http", host: "10.0.0.9", port: 8080, password: fakeEnv("my pass") },
    };
    const encrypted = mapAccountProxyPasswords(
      [typedEntry, prefixEntry, { fingerprint: "pool", proxyId: "proxy-1" }],
      (pw) => `wrapped:${pw}`
    );
    assert.equal(encrypted[0].proxy.password, "wrapped:a pass");
    assert.equal(encrypted[1].proxy.password, fakeEnv("my pass"), "prefix-only stays verbatim");
    assert.deepEqual(encrypted[2], { fingerprint: "pool", proxyId: "proxy-1" });

    // Unreadable transform result produces empty string so proxy address is preserved.
    const unreadableMapped = mapAccountProxyPasswords([typedEntry], () => null);
    assert.deepEqual(unreadableMapped[0].proxy, { ...typedEntry.proxy, password: "" });

    // Combined providerSpecificData mapper transforms declared secret fields + accountProxies.
    const psdMapped = mapProviderSpecificDataSecretsWithProxies(
      { apiToken: "tok", accountProxies: [typedEntry] },
      (val) => `env:${val}`,
      ["apiToken"]
    );
    assert.equal(psdMapped.apiToken, "env:tok");
    assert.equal(psdMapped.accountProxies[0].proxy.password, "env:a pass");

    // Preserve unreadable password when incoming echoes empty string for same (account, address).
    const storedSingle = {
      accountProxies: [
        { fingerprint: "typed", proxy: { type: "http", host: "10.0.0.9", port: 8080, password: unreadable1 } },
      ],
    };
    const keptSingle = keepUnreadableAccountProxyPasswords(
      { accountProxies: [{ fingerprint: "typed", proxy: { type: "http", host: "10.0.0.9", port: 8080, password: "" } }] },
      storedSingle,
      (v) => v === unreadable1 || v === unreadable2
    );
    assert.equal(keptSingle.accountProxies[0].proxy.password, unreadable1);

    // Different host must NOT inherit unreadable password.
    const diffHost = keepUnreadableAccountProxyPasswords(
      { accountProxies: [{ fingerprint: "typed", proxy: { type: "http", host: "10.0.0.10", port: 8080, password: "" } }] },
      storedSingle,
      () => true
    );
    assert.equal(diffHost.accountProxies[0].proxy.password, "");

    // Duplicate (account, address) entries keep distinct unreadable passwords counted from last.
    const dupEntry = (password) => ({
      fingerprint: "typed",
      proxy: { type: "http", host: "10.0.0.9", port: 8080, password },
    });
    const storedDup = {
      accountProxies: [
        { fingerprint: "other", proxyId: "pool-1" },
        dupEntry(unreadable1),
        dupEntry(unreadable2),
      ],
    };
    const keptDup = keepUnreadableAccountProxyPasswords(
      { accountProxies: [dupEntry(""), dupEntry("")] },
      storedDup,
      (v) => v === unreadable1 || v === unreadable2
    );
    assert.deepEqual(keptDup.accountProxies, [dupEntry(unreadable1), dupEntry(unreadable2)]);
    const keptTailOnly = keepUnreadableAccountProxyPasswords(
      { accountProxies: [dupEntry("")] },
      storedDup,
      (v) => v === unreadable1 || v === unreadable2
    );
    assert.deepEqual(keptTailOnly.accountProxies, [dupEntry(unreadable2)]);

    // Empty string clears a typed password that only shares the enc:v1: prefix (b0d6811b).
    for (const prefixPw of [ENCRYPTED_ENVELOPE_PREFIX, fakeEnv("my pass"), fakeEnv("aa:bb")]) {
      const cleared = keepUnreadableAccountProxyPasswords(
        { accountProxies: [dupEntry("")] },
        { accountProxies: [dupEntry(prefixPw)] },
        () => true
      );
      assert.equal(cleared.accountProxies[0].proxy.password, "", `prefix password ${prefixPw} must clear`);
    }

    // CAS sweep predicate blocks concurrent overwrite.
    const oldRaw = JSON.stringify({ accountProxies: [typedEntry] });
    const concurrentRaw = JSON.stringify({ accountProxies: [], tags: ["other-process"] });
    const casConflict = planAccountProxySweepUpdate({
      rowId: "row-1",
      readRawPsdJson: oldRaw,
      currentRawPsdJson: concurrentRaw,
      nextPsd: { accountProxies: encrypted },
    });
    assert.equal(casConflict.apply, false);
    assert.equal(casConflict.reason, "concurrent_row_modified");

    const casReady = planAccountProxySweepUpdate({
      rowId: "row-1",
      readRawPsdJson: oldRaw,
      currentRawPsdJson: oldRaw,
      nextPsd: { accountProxies: encrypted },
    });
    assert.equal(casReady.apply, true);
    assert.equal(casReady.sqlParams.length, 3);
    assert.equal(casReady.sqlParams[1], "row-1");
    assert.equal(casReady.sqlParams[2], oldRaw);
  });
});

describe("Wave N11: preDownloadPhysicsAdvisor (NXH-W12-03 & NXH-W11-02)", () => {
  it("flags Llama-3.1-405B 55-232 s/tok and 1.62 TB 2x split disk footprint across PCIe 3/4/5", () => {
    const pcie5 = evaluatePreDownloadPhysics({
      modelBytesGB: 811,
      ssdBandwidthGBps: 14.7,
      ramBandwidthGBps: 89.6,
      pcieBandwidthGBps: 63.0,
      freeRamGB: 32,
      diskFreeGB: 1000,
      targetTokens: 500,
      mode: "interactive_chat",
    });
    assert.equal(pcie5.questions.q1_ramFit.fitsInFreeRam, false);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.bottleneck, "ssd");
    assert.ok(pcie5.questions.q2_bandwidthAndDisk.secPerTokFloor > 55 && pcie5.questions.q2_bandwidthAndDisk.secPerTokFloor < 56);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.splitDiskFootprintGB, 1622);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.splitDiskFootprintTB, 1.622);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.diskSpaceSufficient, false);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.airllm405bTrap, true);
    assert.equal(pcie5.questions.q2_bandwidthAndDisk.reference405b.splitDiskFootprintTB, LLAMA_405B_SPLIT_DISK_TB);
    assert.deepEqual([...pcie5.questions.q2_bandwidthAndDisk.reference405b.secPerTokRange], [55, 232]);
    assert.equal(pcie5.questions.q4_batchVsChat.flexGenApplied, false);
    assert.equal(pcie5.skipAirLlm, true);
    assert.ok(pcie5.warnings.some((w) => w.code === "LLAMA_405B_AIRLLM_TRAP"));
    assert.ok(pcie5.warnings.some((w) => w.code === "INSUFFICIENT_2X_SPLIT_DISK_SPACE"));
    assert.ok(pcie5.warnings.some((w) => w.code === "FLEXGEN_OFFLINE_ONLY"));

    const pcie3 = evaluatePreDownloadPhysics({
      modelBytesGB: 811,
      ssdBandwidthGBps: 3.5,
      ramBandwidthGBps: 89.6,
      pcieBandwidthGBps: 15.75,
      freeRamGB: 16,
      targetTokens: 500,
    });
    assert.ok(pcie3.questions.q2_bandwidthAndDisk.secPerTokFloor > 231 && pcie3.questions.q2_bandwidthAndDisk.secPerTokFloor < 232.5);
    assert.ok(pcie3.questions.q2_bandwidthAndDisk.streamingHoursForTargetTokens > 32);

    // PCIe-bound bottleneck selection (min(B_SSD, B_RAM, B_PCIe)).
    const pcieBound = evaluatePreDownloadPhysics({
      modelBytesGB: 100,
      ssdBandwidthGBps: 20,
      ramBandwidthGBps: 89.6,
      pcieBandwidthGBps: 10,
      freeRamGB: 16,
    });
    assert.equal(pcieBound.questions.q2_bandwidthAndDisk.bottleneck, "pcie");
    assert.equal(pcieBound.questions.q2_bandwidthAndDisk.secPerTokFloor, 10);
  });

  it("recommends RAM-fit bypass skipping GPU layer streaming (PR #324) and handles MoE + FlexGen 6.5x batch", () => {
    const ramFit = evaluatePreDownloadPhysics({
      modelBytesGB: 17.6,
      ssdBandwidthGBps: 3.5,
      ramBandwidthGBps: 89.6,
      pcieBandwidthGBps: 15.75,
      freeRamGB: 32,
      freeOsRamMiB: 4096,
      mode: "interactive_chat",
    });
    assert.equal(ramFit.questions.q1_ramFit.fitsInFreeRam, true);
    assert.equal(ramFit.questions.q1_ramFit.bypassGpuLayerStreaming, true);
    assert.equal(ramFit.questions.q1_ramFit.useAirLlm, false);
    assert.equal(ramFit.recommendedEngine, "llama_cpp_or_direct_ram");
    assert.equal(ramFit.skipAirLlm, true);
    assert.ok(ramFit.warnings.some((w) => w.code === "RAM_FIT_BYPASS_RECOMMENDED"));

    // DeepSeek V3 unsupported sparse MoE trap.
    const moeTrap = evaluatePreDownloadPhysics({
      modelBytesGB: 688,
      activeParamsBytesGB: 37,
      ssdBandwidthGBps: 7.45,
      ramBandwidthGBps: 89.6,
      pcieBandwidthGBps: 31.5,
      freeRamGB: 32,
      isMoE: true,
      sparseExpertEngineSupported: false,
    });
    assert.equal(moeTrap.questions.q3_sparseMoe.moeFullWeightTrap, true);
    assert.equal(moeTrap.questions.q3_sparseMoe.activeStreamBytesGB, 688);
    assert.equal(moeTrap.recommendedEngine, "deltafin_or_colibri_sparse_moe");
    assert.ok(moeTrap.warnings.some((w) => w.code === "MOE_FULL_WEIGHT_STREAMING_TRAP"));

    // FlexGen offline batch (6.5x @ B=50) vs interactive chat.
    const batch = evaluatePreDownloadPhysics({
      modelBytesGB: 68,
      ssdBandwidthGBps: 2.0,
      ramBandwidthGBps: 60.0,
      pcieBandwidthGBps: 15.75,
      freeRamGB: 16,
      mode: "offline_batch",
      batchSize: 50,
    });
    assert.equal(batch.questions.q4_batchVsChat.flexGenApplied, true);
    assert.equal(batch.questions.q4_batchVsChat.flexGenSpeedupFactor, FLEXGEN_REF_SPEEDUP);
    assert.equal(batch.questions.q4_batchVsChat.ccr1OfflineOnly, true);
    assert.ok(batch.questions.q4_batchVsChat.amortizedSecPerTokPerReq < batch.questions.q2_bandwidthAndDisk.secPerTokFloor / 6);
  });

  it("rejects invalid, non-positive, NaN, and Infinity physics inputs with PhysicsValidationError", () => {
    const badInputs = [
      null,
      {},
      { modelBytesGB: 0, ssdBandwidthGBps: 7.45, freeRamGB: 16 },
      { modelBytesGB: -10, ssdBandwidthGBps: 7.45, freeRamGB: 16 },
      { modelBytesGB: Number.NaN, ssdBandwidthGBps: 7.45, freeRamGB: 16 },
      { modelBytesGB: Number.POSITIVE_INFINITY, ssdBandwidthGBps: 7.45, freeRamGB: 16 },
      { modelBytesGB: 10, ssdBandwidthGBps: 0, freeRamGB: 16 },
      { modelBytesGB: 10, ssdBandwidthGBps: 7.45, freeRamGB: -1 },
      { modelBytesGB: 10, ssdBandwidthGBps: 7.45, freeRamGB: 16, pcieBandwidthGBps: -5 },
      { modelBytesGB: 10, ssdBandwidthGBps: 7.45, freeRamGB: 16, mode: "turbo_magic" },
      { modelBytesGB: 10, ssdBandwidthGBps: 7.45, freeRamGB: 16, targetTokens: 0 },
      { modelBytesGB: 10, ssdBandwidthGBps: 7.45, freeRamGB: 16, batchSize: 1.5 },
    ];
    for (const bad of badInputs) {
      assert.throws(
        () => evaluatePreDownloadPhysics(bad),
        (err) => err instanceof PhysicsValidationError && err.status === 400
      );
    }
  });

  it("plans NXH-W11-02 research auto-offload with default_enabled=false and crossover N*", () => {
    assert.equal(DEFAULT_OFFLOAD_CONFIG.default_enabled, false);
    assert.equal(DEFAULT_OFFLOAD_CONFIG.interrupts_foreground, false);
    assert.ok(AIRLLM_MODEL_PRESETS.length >= 4);
    assert.ok(DRIVE_BANDWIDTH_PRESETS.length >= 4);

    const defaults = getPhysicsAdvisorDefaults();
    assert.equal(defaults.defaultOffloadConfig.default_enabled, false);
    assert.equal(defaults.schema, PHYSICS_ADVISOR_SCHEMA);

    // Default stays on FastSingleChat.
    const staySingle = planResearchAutoOffload({
      parallelizableSubtasks: 8,
      taskType: "research",
      modelParamsB: 4,
      singleChatPerSubtaskMs: 2_000,
      swarmSetupOverheadMs: 2_500,
      swarmPerSubtaskParallelMs: 2_200,
      freeOsRamMiB: 8_192,
    });
    assert.equal(staySingle.default_enabled, false);
    assert.equal(staySingle.offload, false);
    assert.equal(staySingle.laneBadge, LANE_FAST_SINGLE_CHAT);
    assert.equal(staySingle.interrupts_foreground, false);
    assert.equal(staySingle.crossoverNStar, 4);

    // Below N* stays FastSingleChat even when opted in.
    const belowN = planResearchAutoOffload({
      autoOffloadEnabled: true,
      sharedPrefixSwarmEnabled: true,
      parallelizableSubtasks: 3,
      agentCount: 3,
      taskType: "web_browse",
      modelParamsB: 4,
      singleChatPerSubtaskMs: 2_000,
      swarmSetupOverheadMs: 5_000,
      swarmPerSubtaskParallelMs: 2_000,
      freeOsRamMiB: 8_192,
    });
    assert.equal(belowN.offload, false);
    assert.equal(belowN.crossoverNStar, 4);
    assert.equal(belowN.laneBadge, LANE_FAST_SINGLE_CHAT);

    // Opted in, >= N*, FLM-05 OK, 3B-8B -> SharedPrefixMultiAgentSwarm.
    const offloaded = planResearchAutoOffload({
      autoOffloadEnabled: true,
      sharedPrefixSwarmEnabled: true,
      parallelizableSubtasks: 8,
      agentCount: 8,
      taskType: "web_crawl",
      modelParamsB: 4,
      singleChatPerSubtaskMs: 2_000,
      swarmSetupOverheadMs: 2_500,
      swarmPerSubtaskParallelMs: 2_200,
      freeOsRamMiB: 8_192,
    });
    assert.equal(offloaded.offload, true);
    assert.equal(offloaded.laneBadge, LANE_SHARED_PREFIX_SWARM);
    assert.equal(offloaded.interrupts_foreground, false);
    assert.ok(offloaded.speedupRatio > 3);

    assert.throws(
      () => planResearchAutoOffload({ parallelizableSubtasks: -2 }),
      (err) => err instanceof PhysicsValidationError && err.status === 400
    );
  });
});

describe("Wave N11: live /api/nexus/physics-advisor route & dashboard client", () => {
  it("invokes real GET and POST handlers (200 presets, 200 eval, 400 invalid/negative, 413 oversized)", async () => {
    const getRes = await physicsAdvisorGet();
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getJson = await getRes.json();
    assert.equal(getJson.ok, true);
    assert.equal(getJson.defaultOffloadConfig.default_enabled, false);
    assert.equal(getJson.interrupts_foreground, false);
    assert.ok(getJson.modelPresets.some((p) => p.id === "llama-3.1-405b-bf16"));

    const postOkRes = await physicsAdvisorPost(
      new Request("http://127.0.0.1:20128/api/nexus/physics-advisor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          physics: {
            modelBytesGB: 811,
            ssdBandwidthGBps: 7.45,
            ramBandwidthGBps: 89.6,
            pcieBandwidthGBps: 31.5,
            freeRamGB: 32,
            diskFreeGB: 1200,
            targetTokens: 500,
          },
          offload: {
            autoOffloadEnabled: true,
            sharedPrefixSwarmEnabled: true,
            parallelizableSubtasks: 6,
            agentCount: 6,
            taskType: "research",
            modelParamsB: 4,
            singleChatPerSubtaskMs: 2_000,
            swarmSetupOverheadMs: 2_000,
            swarmPerSubtaskParallelMs: 2_000,
            freeOsRamMiB: 8_192,
          },
        }),
      })
    );
    assert.equal(postOkRes.status, 200);
    assert.equal(postOkRes.headers.get("cache-control"), "no-store");
    const postOkJson = await postOkRes.json();
    assert.equal(postOkJson.ok, true);
    assert.equal(postOkJson.physics.questions.q2_bandwidthAndDisk.airllm405bTrap, true);
    assert.equal(postOkJson.offload.offload, true);
    assert.equal(postOkJson.interrupts_foreground, false);

    // 400 negative / invalid bounds.
    for (const badBody of [
      "{bad json",
      "[]",
      JSON.stringify({ modelBytesGB: -5, ssdBandwidthGBps: 7.45, freeRamGB: 16 }),
      JSON.stringify({ modelBytesGB: 10, ssdBandwidthGBps: 0, freeRamGB: 16 }),
      JSON.stringify({ physics: { modelBytesGB: "not-a-number", ssdBandwidthGBps: 7.45, freeRamGB: 16 } }),
      JSON.stringify({ offload: { parallelizableSubtasks: -1 } }),
    ]) {
      const badRes = await physicsAdvisorPost(
        new Request("http://127.0.0.1:20128/api/nexus/physics-advisor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: badBody,
        })
      );
      assert.equal(badRes.status, 400, `expected 400 for body=${badBody}`);
      const badJson = await badRes.json();
      assert.equal(badJson.ok, false);
    }

    // 413 oversized payload (> 16 KiB).
    const bigRes = await physicsAdvisorPost(
      new Request("http://127.0.0.1:20128/api/nexus/physics-advisor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
      })
    );
    assert.equal(bigRes.status, 413);
  });

  it("wires hybridDashboardClient helpers directly to the real route and enforces loopback-only", async () => {
    const routeFetch = async (url, init) => {
      assert.equal(url, `http://127.0.0.1:20128${PHYSICS_ADVISOR_ROUTE_PATH}`);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      if (init.method === "GET") return physicsAdvisorGet();
      return physicsAdvisorPost(new Request(url, init));
    };

    const presetsRes = await requestPhysicsAdvisorPresets({ fetchImpl: routeFetch });
    assert.equal(presetsRes.ok, true);
    assert.equal(presetsRes.defaultOffloadConfig.default_enabled, false);

    const evalRes = await requestPhysicsAdvisorEvaluation({
      payload: {
        physics: {
          modelBytesGB: 17.6,
          ssdBandwidthGBps: 7.45,
          freeRamGB: 32,
        },
      },
      fetchImpl: routeFetch,
    });
    assert.equal(evalRes.ok, true);
    assert.equal(evalRes.physics.questions.q1_ramFit.bypassGpuLayerStreaming, true);

    const badReq = buildPhysicsAdvisorRequest({});
    assert.equal(badReq.ok, false);

    const nonLoopback = await requestPhysicsAdvisorPresets({
      baseUrl: "https://example.com",
      fetchImpl: routeFetch,
    });
    assert.equal(nonLoopback.ok, false);
    assert.equal(nonLoopback.error.code, "invalid_loopback_url");
  });

  it("keeps zero quarantined KV-helper references and NXR-26 core strictly < 255,000 B", () => {
    for (const rel of [
      "src/lib/nexus/upstreamSyncN11.mjs",
      "src/lib/nexus/preDownloadPhysicsAdvisor.mjs",
      "src/app/api/nexus/physics-advisor/route.ts",
    ]) {
      const src = fs.readFileSync(path.join(routerRoot, rel), "utf8");
      assert.ok(!/kvbits/i.test(src), `${rel} must contain zero quarantined KV-helper references`);
    }

    let totalBytes = 0;
    for (const rel of ["open-sse/nexus", "packages/nexus-router-core"]) {
      const dir = path.join(routerRoot, rel);
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isFile()) totalBytes += fs.statSync(full).size;
      }
    }
    // CRLF/LF-safe bound (Windows CRLF ~254,516 B vs Linux LF ~249,504 B; never assert exact bytes).
    assert.ok(totalBytes > 0 && totalBytes < 255_000, `expected 0 < bytes < 255,000, got ${totalBytes} B`);
  });
});
