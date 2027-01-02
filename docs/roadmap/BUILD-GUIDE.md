---
title: Building the open NEXUS Router goals
---

# NEXUS Router: how to build the open roadmap goals

Written 2027-01-02 for Google Antigravity (which builds) and Claude (which audits). The `NXR` rows are in the monolithic
repository, `docs/roadmap/project-plans/NEXUS-ROUTER-PLAN.md`. Shared folder rules: `docs/WORKING-GUIDE.md` there
(`projects/nexus-router`). This page contains no checkboxes on purpose.

`NXR-08`, `30`, `31` and `34` were marked done in the shared folder on 2027-01-01. Treat that as a claim until an audit
has read the code and the evidence.

## How completion is checked

The row's acceptance text is met, a test fails without the change, the run is archived in `HistoryTest/`, the row names the
command, result and commit, and Claude's audit confirms it. Before a push:

```bash
npm ci
npm run test:nexus
npm run lint
npm run test:unit && npm run test:vitest   # both: they cover different files
npm run check:docs-all
```

Commits and pull requests carry no credit for AI tools (Hard Rule 16 in `AGENTS.md`).

## Open goals, in order

Checked against branch `main` on 2027-01-02. The server that ships is `open-sse/nexus/nexusHttpProxy.js`, started by
`bin/nexus-router.mjs`. Several parts exist in `open-sse/nexus/` but that server does not call them yet.

### 1. `NXR-26` headless core package: the packed package does not load

`packages/nexus-router-core/index.js` re-exports `../../open-sse/nexus/index.js`, and `files` lists only `index.js` and
`package.json`. A packed copy fails on import with `ERR_MODULE_NOT_FOUND` (reproduced 2027-01-02).

1. Add a test first: `npm pack` the package into an empty folder, unpack it, import `index.js`. It must fail today.
2. Copy `open-sse/nexus/` into the package at pack time (a `prepack` script) or move the source there and re-export it from
   the old path. One source only; no hand-kept copy. Check what those modules import outside their own folder.
3. Keep `dependencies` empty. Add the test to `security-and-sbom.yml`, which today checks only the dependency list.

Check: the new test passes; unpacked size under 25 MiB; `test:nexus` passes against the packed copy.

### 2. `NXR-35` abuse protection: connect the limiter

`NexusAbuseLimiter` (`nexusAbuseLimiter.js`) has no caller.

1. Read its methods and tests. Call it in the proxy after the key check and before any upstream request, keyed by the
   caller's key, or by the socket address when no key is set. Never by a forwarded-for header.
2. Refuse with `429` or `503` and `Retry-After`. Release the slot when the stream ends or the client goes away.
3. Limits come from settings, with safe defaults. Add the alert hook to a log line first, a webhook only when configured.

Check: flood and burst tests through the real server; a forged forwarded address does not reset the count.

### 3. `NXR-36` drain, reload, metrics: finish the wiring

`GET /v1/nexus/metrics` already answers from the proxy. `createDrainController` and `createAtomicConfigReloader`
(`nexusOpsMetrics.js`) have no caller, and `bin/nexus-router.mjs` handles no signal.

1. In `bin/`, on `SIGTERM` and `SIGINT`: stop taking new requests, wait for open streams up to a limit, then exit.
2. Track each request through the drain controller in the proxy.
3. Reload settings with the reloader; a bad file keeps the old settings and says why. `SIGHUP` does not exist on Windows,
   so also watch the file or offer a key-protected route.
4. Decide whether metrics need a key on loopback (the row says they are behind sign-in); write a test either way.

Check: a drain test with an open stream loses no token; a broken settings file changes nothing.

### 4. `NXR-33` supply chain CI

`security-and-sbom.yml` runs the nexus tests and writes a short component list of direct dependencies.

1. Add `npm audit --audit-level=high` and a `gitleaks` step.
2. Replace the hand-made list with a real SBOM of the locked tree (`npm sbom --sbom-format cyclonedx`).
3. Build the image from `Dockerfile` (it already runs as `node`), pin every `FROM` by digest, add provenance.
4. Pin actions by commit hash.

Check: a planted high finding turns the job red; two builds of one commit give the same digest, or the row records why not.

### 5. `NXR-32` TLS, sign-in, per-tenant quotas

The reverse proxy guide exists (`docs/PRODUCTION-TLS-AND-REVERSE-PROXY.md`), and the server refuses a non-loopback bind
without a key. Missing: sign-in per person and quotas per tenant in the headless server.

1. Write the threat model first. 2. Give each key a tenant id. 3. Store counts per tenant with an atomic write, and reuse
the limiter from step 2. 4. Add OIDC only after keys with tenants work.

Check: tenant A cannot read or spend tenant B's quota, including after a restart.

### 6. `NXR-27`, `NXR-08`, `NXR-25`

| Row | Steps | Check |
|---|---|---|
| `NXR-27` footprint | headless core is measured; measure the full interface: size, startup, idle and peak memory, cold and warm | archived on a named computer |
| `NXR-08` benchmark | same computer and model, against the engine's router and 9router (`docs/BENCHMARK-NXR08.md`) | latency, memory and throughput table, archived |
| `NXR-25` publish | after `NXR-26`; clean install smoke on Windows and Linux; **the owner approves the name and publishes** | smoke logs |

Screens: the dashboard pictures are under `docs/screenshots/`. None of these rows adds a screen.
