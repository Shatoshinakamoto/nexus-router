# `nexus-router-core` — Zero-UI Headless Proxy Profile (`HWOPT-19` / `NXR-23`)

The root `package.json` ships the full OmniRoute + 9Router + NEXUS visual dashboard (`Next.js`, `Monaco`, `Playwright`, `Mermaid`, `Sharp`, `@aws-sdk`, etc.) and sets `--max-old-space-size=8192` in dev/test scripts.

In contrast, the decentralized NEXUS proxy engine under `open-sse/nexus/*.js` requires **zero UI, browser, or database-engine packages** — only Node.js built-ins (`node:crypto`, `node:http`, `node:fs`, `node:path`) plus optional pure-JS `@noble/curves` / `@noble/hashes` for `nexusPay*.js`.

## Running Headlessly (Minimal Memory Footprint)
- **Runtime:** Node `>=22.22.2 <23 || >=24.0.0 <27`
- **No UI install needed:** `node --test tests/unit/nexus-*.test.mjs` runs `41/41` checks directly in `< 0.5 s`.
- **Enforced by CI/test:** `tests/unit/nexus-core-deps.test.mjs` fails if any `open-sse/nexus/*.js` module imports UI/browser/heavy packages (`next`, `react`, `monaco-editor`, `playwright`, `mermaid`, `sharp`, `@aws-sdk`, `ioredis`).
- **Actual headless idle/peak RSS:** `[UNMEASURED]` — measure on target host without competing builds before quoting RAM floors.
