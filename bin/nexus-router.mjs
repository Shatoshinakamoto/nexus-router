#!/usr/bin/env node
/**
 * nexus-router CLI (NXR-07) — standalone decentralized AI router front-end.
 * Usage:
 *   nexus-router start [--host 127.0.0.1] [--port 20128] [--gateway http://127.0.0.1:8080]
 *   nexus-router models [--gateway http://127.0.0.1:8080]
 *   nexus-router peers list|block <peer_id>|unblock <peer_id> [--store FILE]
 *   nexus-router presets [--base-url http://127.0.0.1:20128]
 *   nexus-router doctor
 *   nexus-router version
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildClientPresets } from "../open-sse/nexus/nexusClientPresets.js";
import { createNexusRouterServer } from "../open-sse/nexus/nexusHttpProxy.js";
import { deduplicateNexusCatalog } from "../open-sse/nexus/nexusCatalogDedup.js";
import { resolveNexusP2pBaseUrl } from "../open-sse/nexus/nexusP2p.js";
import { PeerModerationStore } from "../open-sse/nexus/nexusPeerModeration.js";

const DEFAULT_STORE = path.join(os.homedir(), ".nexus-router", "moderation.json");

function flag(args, name, fallback = "") {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || "help";

  if (cmd === "version" || cmd === "--version") {
    const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    console.log(`nexus-router ${pkg.version}`);
    return;
  }

  if (cmd === "presets") {
    const baseUrl = flag(args, "--base-url", "http://127.0.0.1:20128");
    console.log(JSON.stringify(buildClientPresets(baseUrl), null, 2));
    return;
  }

  if (cmd === "doctor") {
    const gw = resolveNexusP2pBaseUrl(flag(args, "--gateway", process.env.NEXUS_GATEWAY_URL || "http://127.0.0.1:8080"));
    console.log(JSON.stringify({
      ok: true,
      node: process.version,
      gateway_url: gw,
      default_store: DEFAULT_STORE,
    }, null, 2));
    return;
  }

  if (cmd === "peers") {
    const sub = args[1] || "list";
    const storePath = flag(args, "--store", process.env.NEXUS_ROUTER_MODERATION_FILE || DEFAULT_STORE);
    const tenant = flag(args, "--tenant", "local-cli");
    const store = new PeerModerationStore({ filePath: storePath });
    if (sub === "list") {
      console.log(JSON.stringify(store.summary(tenant), null, 2));
      return;
    }
    if (sub === "block" && args[2]) {
      console.log(JSON.stringify(store.block(tenant, args[2]), null, 2));
      return;
    }
    if (sub === "unblock" && args[2]) {
      console.log(JSON.stringify(store.unblock(tenant, args[2]), null, 2));
      return;
    }
    console.error("usage: nexus-router peers list|block <peer_id>|unblock <peer_id> [--store FILE]");
    process.exit(2);
  }

  if (cmd === "models") {
    const gw = resolveNexusP2pBaseUrl(flag(args, "--gateway", process.env.NEXUS_GATEWAY_URL || "http://127.0.0.1:8080"));
    const headers = process.env.NEXUS_GATEWAY_KEY ? { Authorization: `Bearer ${process.env.NEXUS_GATEWAY_KEY}` } : {};
    const resp = await fetch(`${gw}/v1/models`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!resp.ok) {
      console.error(`gateway returned ${resp.status}`);
      process.exit(1);
    }
    console.log(JSON.stringify(deduplicateNexusCatalog(await resp.json()), null, 2));
    return;
  }

  if (cmd === "start") {
    const host = flag(args, "--host", process.env.NEXUS_ROUTER_HOST || "127.0.0.1");
    const port = Number(flag(args, "--port", process.env.NEXUS_ROUTER_PORT || "20128"));
    const gatewayUrl = flag(args, "--gateway", process.env.NEXUS_GATEWAY_URL || "http://127.0.0.1:8080");
    const storePath = flag(args, "--store", process.env.NEXUS_ROUTER_MODERATION_FILE || DEFAULT_STORE);
    const server = createNexusRouterServer({
      host,
      port,
      gatewayUrl,
      gatewayApiKey: process.env.NEXUS_GATEWAY_KEY || "",
      apiKey: process.env.NEXUS_ROUTER_API_KEY || "",
      moderationStore: new PeerModerationStore({ filePath: storePath }),
    });
    server.listen(port, host, () => {
      console.log(`nexus-router listening on http://${host}:${port} -> ${gatewayUrl}`);
    });
    return;
  }

  console.log("usage: nexus-router start|models|peers|presets|doctor|version");
}

main().catch((err) => {
  console.error(`nexus-router error: ${err.message}`);
  process.exit(1);
});
