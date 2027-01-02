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

| Row | Steps | Check |
|---|---|---|
| `NXR-26` headless core package | list what `nexus-router-core` needs; move UI, browser and cloud packages out of its dependencies; load optional tools only when asked | packed size under 25 MiB unpacked; `test:nexus` passes on the packed package alone |
| `NXR-27` footprint (partly done) | the headless core is measured; measure the full UI: install size, startup, idle and peak memory, cold and warm | numbers archived on a named computer; no `[UNMEASURED]` left |
| `NXR-32` TLS, sign-in, multi-tenant quotas | design first (threat model), then quota storage per tenant, then the reverse proxy guide | one tenant cannot read or use another's quota; TLS cannot be turned off by accident |
| `NXR-33` supply chain CI | `npm audit`, `gitleaks`, SBOM, provenance, non-root image pinned by digest | no critical or high finding; the same source gives the same image digest |
| `NXR-35` abuse protection | per-key request and token limits, alert hook, `429`/`503` with a retry time | flood and burst tests, including a forged client address header |
| `NXR-36` reload, drain, metrics | reload configuration without restart, finish running streams on `SIGTERM`, `/metrics` behind sign-in | drain test with active streams loses no token; metrics refuse a caller without a key |
| `NXR-25` publish to npm | prepare the package and a clean install smoke on Windows and Linux; **the owner approves the package name and presses publish** | smoke log for both systems |
| `NXR-08` three-way benchmark | same computer, same model, cold and warm, against the engine's router and 9router | latency, memory and throughput table, archived |

Screens: the dashboard pictures are under `docs/screenshots/`. None of the open rows adds a screen. If one does, keep
"pick instead of type", add a Playwright test, and put a new picture beside the old ones.
